"""Rehash deliberately wrong candidates so checksum checks alone cannot pass these tests."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import duckdb


check = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_batches/reconcile.py"))
NAME = "cbo_revenue_detail"
ADMIN, SNAPSHOT = check["ADMIN"], check["SNAPSHOT"]
COUNTY = "census_acs_county_observations"


def county_pair(geoid, name):
    def metadata(group):
        return json.dumps({group + "_001" + suffix: {"group": group} for suffix in ("E", "EA", "M", "MA")})

    common = dict(dataset="acs/acs5", geography="county", vintage=2024, name=name, county_geoid=geoid,
                  state_code=geoid[:2], county_code=geoid[2:], source_geo_id="0500000US" + geoid,
                  estimate_status="numeric", margin_status="numeric", estimate_annotation=None, margin_annotation=None)
    return [
        dict(common, measure="population", unit="persons", variable_metadata_json=metadata("B01003"),
             estimate_raw="918", estimate=918, margin_raw="88", margin_of_error=88),
        dict(common, measure="median_household_income", unit="USD; inflation-adjusted to vintage",
             variable_metadata_json=metadata("B19013"), estimate_raw="72481", estimate=72481,
             margin_raw="5640", margin_of_error=5640),
    ]


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def entry(value):
    row = dict(source_record_id=value, variable="Rate", date="2026Q1", vintage="2026-01",
               file_type="annual", value_raw="0.0100", unit="%", category="Tax", series_description=None,
               estimate_type="Actual", section="Taxes", variable_note=None, source_file="annual_cy.csv")
    return [encode(["string:" + value, "string:annual_cy.csv"]).decode(), dict(row=row, counts={})]


class Reconciliation(unittest.TestCase):
    def put(self, node):
        data = encode(node)
        key = digest(data)
        (self.folder / f"{key}.json").write_bytes(data)
        return key

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.snapshot = self.folder / "selected.json"
        self.policy = self.folder / "policy.json"
        self.entries = [entry("0007"), entry("甲½")]
        self.root = dict(version=3, sources={}, roots={})
        self.db = duckdb.connect(config={"threads": 2, "memory_limit": "512MB"})
        self.addCleanup(self.db.close)
        self.tables = {}
        values = ["甲½", "duplicate", None, "0007", "duplicate", "", "甲" * 2048]
        for name in check["DIMENSIONS"]:
            rows = [entry(v or "")[1]["row"] | {"source_record_id": v} for v in values] if name == NAME else []
            self.write_table(name, rows)

        shared = dict(snapshot_id="sha256:" + "f"*64, observed_at="2026-11-13T11:38:03.756571+00:00")
        span = dict(**shared, president="A. Test", years_raw="1901-05", coinciding_congresses_raw="58-57",
                    administration_label_raw="\nA. Test (1901-05)¹\n",
                    regular_vetoes=1, pocket_vetoes=2, total_vetoes=3, overridden_vetoes=1)
        self.spans = [span, dict(span, years_raw="1909", coinciding_congresses_raw=None,
                                 administration_label_raw="A. Test (1909)", regular_vetoes=0,
                                 pocket_vetoes=0, total_vetoes=0, overridden_vetoes=0)]
        self.footer = dict(**shared, title="Vetoes, 1789 to Present", scope=check["SCOPE"], administration_rows=2,
                           regular_vetoes=1, pocket_vetoes=2, total_vetoes=3, overridden_vetoes=1)
        self.write_table(ADMIN, self.spans)
        self.write_table(SNAPSHOT, [self.footer])
        self.counties = county_pair("01001", "Test County") + county_pair("35011", "Other County")
        self.counties[0].update(margin_status="controlled_estimate", margin_raw="-555555555",
                                margin_annotation="*****", margin_of_error=None)
        self.counties[3].update(estimate_status="unavailable", estimate_raw="-666666666", estimate_annotation="-",
                                margin_status="insufficient_observations", margin_raw="-222222222",
                                margin_annotation="**", estimate=None, margin_of_error=None)
        self.write_table(COUNTY, self.counties)
        self.policy.write_bytes(encode(dict(tables=check["BATCH"], groups={}, relations=[])))
        self.root["policy"] = digest(self.policy.read_bytes())

    def write_table(self, name, rows, **types):
        spec = check["BATCH"][name]
        declared = spec["fields"] | (check["COUNTY_EVIDENCE"] if name == COUNTY else {})
        fields = declared | types
        self.db.execute("CREATE OR REPLACE TABLE records (" + ", ".join(f"{k} {t}" for k, t in fields.items()) + ")")
        for row in rows:
            self.db.execute("INSERT INTO records VALUES (" + ",".join("?" for k in fields) + ")",
                            [row[k] for k in fields])
        path = self.folder / f"{name}.parquet"
        self.db.table("records").write_parquet(str(path))
        artifact = "sha256:" + "a"*64
        prefix = f"generations/{spec['family']}/{artifact[7:]}"
        member = dict(url=f"https://data.spicygov.ai/{prefix}/{name}.parquet", rows=len(rows),
                      byteSize=path.stat().st_size, etag='"test"', sha256="sha256:" + digest(path.read_bytes()))
        self.tables[name] = dict(id=name, family=spec["family"], prefix=prefix, artifactDigest=artifact,
                                 members=[member], columns=[dict(name=k, type=t) for k, t in declared.items()],
                                 recordIdentity=dict(basis="declared_main_key", columns=spec["key"]),
                                 rows=len(rows), bytes=member["byteSize"])
        self.snapshot.write_bytes(encode(dict(tables=list(self.tables.values()), joins=[])))
        self.root["sources"][name] = dict(artifactDigest=artifact, **member)
        entries = []
        if name in (ADMIN, SNAPSHOT, COUNTY):
            for row in rows:
                key = encode([("number:" if k == "vintage" else "string:") + str(row[k]) for k in spec["key"]])
                entries.append([key.decode(), dict(row={k: row[k] for k in spec["fields"]}, counts={})])
            entries.sort(key=lambda entry: entry[0])
        self.root["roots"][name] = self.put(dict(version=2, table=name, prefix="", records=entries))

    def verify(self, entries=None):
        self.root["roots"][NAME] = self.put(dict(version=2, table=NAME, prefix="",
                                                 records=self.entries if entries is None else entries))
        return check["reconcile"](self.snapshot, self.folder, self.folder, self.put(self.root), self.policy)["stats"]

    def test_unique_duplicate_missing_and_empty(self):
        result = self.verify(self.entries)
        row = result[NAME]
        self.assertEqual([row[k] for k in ("rows", "distinct", "prepared", "duplicateGroups",
                                           "duplicateRows", "incomplete")], [7, 3, 2, 1, 2, 3])
        self.assertEqual(row["firstDuplicate"]["positions"], [1, 4])
        self.assertEqual(result["cbo_tax_parameters"]["prepared"], 0)

    def test_javascript_key_boundaries(self):
        for value, valid in [("\u0085", True), ("\ufeff", False), ("\u2000\ufeff\u3000", False),
                             ("\ufeffx\ufeff", True), ("x\x1f", False), ("x\x7f", False),
                             ("😀" * 1024, True), ("😀" * 1024 + "x", False)]:
            with self.subTest(value=value[:8], length=len(value)):
                self.assertEqual(check["usable"](NAME, (value, "annual_cy.csv")), valid)
        self.assertFalse(check["usable"](ADMIN, ("s", "甲" * 1000, "甲" * 1000)))

    def test_county_pairs_and_statuses(self):
        result = self.verify()[COUNTY]
        self.assertEqual(result["prepared"], 4)
        self.assertEqual(result["counties"], 2)
        self.assertEqual(result["statuses"], {
            "population numeric controlled_estimate": 1, "population numeric numeric": 1,
            "median_household_income numeric numeric": 1,
            "median_household_income unavailable insufficient_observations": 1,
        })

    def test_county_rehashed_keys_and_profiles(self):
        original = self.root["roots"][COUNTY]
        for index, change in [
                (0, dict(vintage=2024.0)), (0, dict(vintage="2024")), (0, dict(county_geoid="1001")),
                (0, dict(estimate_raw=72481)), (0, dict(margin_annotation="")), (0, dict(estimate=72481)),
                (1, dict(margin_raw="0")), (1, dict(margin_annotation=None)), (1, dict(margin_status="numeric")),
                (2, dict(estimate_raw=None)), (2, dict(estimate_annotation="**")), (2, dict(margin_raw="-666666666")),
                (2, dict(estimate_status="numeric")), (3, dict(variable_metadata_json="{}"))]:
            node, _ = check["load"](self.folder, original)
            node["records"][index][1]["row"].update(change)
            self.root["roots"][COUNTY] = self.put(node)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "row mismatch"):
                self.verify()
        node, _ = check["load"](self.folder, original)
        key, body = node["records"][0]
        for wrong in [key.replace("number:", "string:"), key.replace("01001", "1001"),
                      key.replace("string:01001", "number:1001")]:
            self.root["roots"][COUNTY] = self.put(dict(node, records=[[wrong, body]]))
            with self.subTest(key=wrong), self.assertRaisesRegex(ValueError, "Unexpected"):
                self.verify()

    def test_county_invalid_parquet_even_if_profiles_match(self):
        population, income = self.counties[:2]
        for changes in [dict(vintage=2023), dict(county_geoid="1001"), dict(dataset="acs/acs1"),
                        dict(geography="state"), dict(state_code="11"), dict(source_geo_id="01001"),
                        dict(unit="households"), dict(measure="households"), dict(margin_raw="0"),
                        dict(margin_of_error=0), dict(margin_annotation=None), dict(estimate_annotation="-"),
                        dict(estimate_raw="-666666666"), dict(estimate=919), dict(estimate_status="unknown"),
                        dict(margin_status="unavailable"), dict(variable_metadata_json=income["variable_metadata_json"])]:
            self.write_table(COUNTY, [dict(population, **changes), income])
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, "ACS"):
                self.verify()
        for rows, reason in [
                ([], "matching"), ([population], "matching"), ([population, dict(income, name="Wrong")], "matching"),
                ([population, income, income], "Duplicate county"), ([dict(population, vintage=None)], "Incomplete"),
                ([population, dict(income, estimate_status="unavailable")], "status"),
                ([population, dict(income, margin_raw="0")], "margin")]:
            self.write_table(COUNTY, rows)
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.verify()
        self.write_table(COUNTY, self.counties, vintage="VARCHAR")
        with self.assertRaisesRegex(ValueError, "Parquet field types"):
            self.verify()

    def test_county_requires_approved_fields_and_no_joins(self):
        original = json.loads(self.snapshot.read_bytes())
        for parent, child in [(COUNTY, NAME), (NAME, COUNTY)]:
            self.snapshot.write_bytes(encode(dict(original, joins=[dict(parent=parent, child=child)])))
            with self.assertRaisesRegex(ValueError, "batch mismatch"):
                self.verify()
        self.snapshot.write_bytes(encode(original))
        policy = json.loads(self.policy.read_bytes())
        del policy["tables"][COUNTY]["fields"]["margin_annotation"]
        self.policy.write_bytes(encode(policy))
        self.root["policy"] = digest(self.policy.read_bytes())
        with self.assertRaisesRegex(ValueError, "public fields"):
            self.verify()

    def test_veto_exact_spans_and_snapshot(self):
        result = self.verify()
        self.assertEqual(result[ADMIN]["prepared"], 2)
        self.assertEqual(result[SNAPSHOT]["prepared"], 1)
        totals = {k: v for k, v in self.footer.items() if k not in ("title", "scope")}
        self.assertEqual(result[ADMIN]["vetoTotals"], totals)
        self.assertEqual(result[SNAPSHOT]["vetoTotals"], totals)

    def test_veto_rehashed_profiles(self):
        for name, index, change in [
                (ADMIN, 0, dict(regular_vetoes=True)), (ADMIN, 0, dict(overridden_vetoes=1.0)),
                (ADMIN, 0, dict(administration_label_raw="A. Test (1901-05)¹")),
                (ADMIN, 0, dict(coinciding_congresses_raw="57-58")), (ADMIN, 0, dict(raw_row_json="{}")),
                (ADMIN, 1, dict(total_vetoes=None)), (ADMIN, 1, dict(coinciding_congresses_raw="")),
                (SNAPSHOT, 0, dict(administration_rows="2")), (SNAPSHOT, 0, dict(scope="per bill")),
                (SNAPSHOT, 0, dict(source_url="https://example.org/"))]:
            previous = self.root["roots"][name]
            node, _ = check["load"](self.folder, previous)
            node["records"][index][1]["row"].update(change)
            self.root["roots"][name] = self.put(node)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "row mismatch"):
                self.verify()
            self.root["roots"][name] = previous

    def test_veto_composite_keys(self):
        node, _ = check["load"](self.folder, self.root["roots"][ADMIN])
        a, b = node["records"]
        digest_id = "string:" + self.footer["snapshot_id"]
        swapped = encode([digest_id, "string:1901-05", "string:A. Test"]).decode()
        for entries, reason in [([a], "Missing"), ([a, a], "Duplicate"), ([[swapped, a[1]], b], "Unexpected")]:
            self.root["roots"][ADMIN] = self.put(dict(node, records=entries))
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.verify()

    def test_veto_invalid_parquet_even_if_profiles_match(self):
        a, b = self.spans
        for rows, reason in [
                ([], "one snapshot"), ([a, a], "Duplicate veto"), ([dict(a, years_raw=None), b], "Incomplete"),
                ([dict(a, observed_at=None), b], "Mixed veto"), ([dict(a, pocket_vetoes=None), b], "count"),
                ([dict(a, total_vetoes=4), b], "arithmetic"), ([dict(a, overridden_vetoes=2), b], "arithmetic"),
                ([dict(a, regular_vetoes=-1), b], "count"), ([dict(a, regular_vetoes=2**53), b], "count")]:
            self.write_table(ADMIN, rows)
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, reason):
                self.verify()
        self.write_table(ADMIN, self.spans, regular_vetoes="INTEGER")
        with self.assertRaisesRegex(ValueError, "Parquet field types"):
            self.verify()

    def test_veto_footer_from_wrong_observation_or_with_wrong_totals(self):
        other = dict(self.footer, snapshot_id="sha256:" + "0"*64)
        for rows, reason in [
                ([], "one snapshot"), ([other, self.footer], "one snapshot"), ([other], "footer"),
                ([dict(self.footer, observed_at="2026-11-12T12:00:00Z")], "footer"),
                ([dict(self.footer, scope="per term")], "scope"), ([dict(self.footer, administration_rows=3)], "footer"),
                ([dict(self.footer, regular_vetoes=2, pocket_vetoes=1)], "footer"),
                ([dict(self.footer, overridden_vetoes=0)], "footer")]:
            self.write_table(SNAPSHOT, rows)
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, reason):
                self.verify()

    def test_veto_observation_requires_a_browser_timestamp(self):
        # Rehash both sources and both indexes so only timestamp validity can reject them.
        for observed in ("2026-11-13 11:38:03+00:00", "2026-02-30T11:38:03Z", "2026-11-13T11:38Z",
                         "2026-11-13T11:38:03", "2026-11-13T11:38:03+0000", "2026-11-13T11:38:03+01:60"):
            self.write_table(ADMIN, [dict(row, observed_at=observed) for row in self.spans])
            self.write_table(SNAPSHOT, [dict(self.footer, observed_at=observed)])
            with self.subTest(observed=observed), self.assertRaises(ValueError):
                self.verify()

    def test_veto_selection(self):
        original = json.loads(self.snapshot.read_bytes())
        relation = dict(parent=SNAPSHOT, child=ADMIN, field="snapshot_id")
        self.snapshot.write_bytes(encode(dict(original, joins=[relation])))
        with self.assertRaisesRegex(ValueError, "batch mismatch"):
            self.verify()
        self.snapshot.write_bytes(encode(original))
        policy = json.loads(self.policy.read_bytes())
        for change in [dict(groups={ADMIN: "president"}), dict(relations=[relation])]:
            self.policy.write_bytes(encode(policy | change))
            self.root["policy"] = digest(self.policy.read_bytes())
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "batch mismatch"):
                self.verify()
        policy["tables"][ADMIN]["fields"]["footnotes_json"] = "VARCHAR"
        self.policy.write_bytes(encode(policy))
        self.root["policy"] = digest(self.policy.read_bytes())
        with self.assertRaisesRegex(ValueError, "public fields"):
            self.verify()

    def test_veto_sources_share_one_artifact(self):
        self.tables[SNAPSHOT]["artifactDigest"] = "sha256:" + "b"*64
        self.snapshot.write_bytes(encode(dict(tables=list(self.tables.values()), joins=[])))
        with self.assertRaisesRegex(ValueError, "batch mismatch"):
            self.verify()

    def test_reject_wrong_coverage(self):
        a, b = self.entries
        for broken, reason in [([a], "Missing"), ([b, a], "unordered"), ([a, a], "Duplicate"),
                               ([a, entry("duplicate"), b], "ambiguous"), ([a, entry("extra"), b], "Unexpected"),
                               ([['["number:7"]', a[1]], b], "Unexpected")]:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.verify(broken)

    def test_reject_wrong_values_or_fields(self):
        for changed in [dict(variable_note=""), dict(value_raw="0.01"), dict(value=0.01),
                        dict(file_type="monthly"), dict(source_record_id="7")]:
            first = entry("0007")
            first[1]["row"].update(changed)
            with self.subTest(change=changed), self.assertRaisesRegex(ValueError, "row mismatch"):
                self.verify([first, self.entries[1]])
        del self.entries[0][1]["row"]["series_description"]
        with self.assertRaisesRegex(ValueError, "row mismatch"):
            self.verify(self.entries)

    def test_reject_wrong_digests(self):
        self.root["policy"] = "f"*64
        with self.assertRaisesRegex(ValueError, "policy"):
            self.verify(self.entries)
        self.root["policy"] = digest(self.policy.read_bytes())
        target = self.folder / (self.root["roots"]["cbo_tax_parameters"] + ".json")
        target.write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "digest"):
            self.verify(self.entries)
        path = self.folder / f"{NAME}.parquet"
        path.write_bytes(b"x" * path.stat().st_size)
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.verify(self.entries)

    def test_directory_routing_and_duplicate_fields(self):
        key = self.entries[0][0]
        prefix = digest(key.encode())[:2]
        child = self.put(dict(version=2, table=NAME, prefix=prefix, records=self.entries[:1]))
        root = self.put(dict(version=2, table=NAME, prefix="", children={prefix: child}))
        self.assertEqual(list(check["records"](self.folder, root, NAME, dict(objects=0, bytes=0))),
                         [tuple(self.entries[0])])
        wrong = self.put(dict(version=2, table=NAME, prefix=prefix, records=[entry("other")]))
        with self.assertRaisesRegex(ValueError, "misrouted"):
            list(check["records"](self.folder, wrong, NAME, dict(objects=0, bytes=0), prefix))
        with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
            check["decode"](b'{"row":{},"row":{}}')
