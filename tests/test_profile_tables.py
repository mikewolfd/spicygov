"""Small local publication fixtures for the prepared table producer."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import duckdb

writer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_tables/generate.py"))
policy = writer["POLICY"]
build = writer["build"]

# Keep the expected CBO public rows independent of the policy under test.
CBO_DIMENSIONS = {
    "cbo_ten_year_budget": {},
    "cbo_economic_projections": dict(estimate_type="Projection"),
    "cbo_automatic_stabilizers": {},
    "cbo_revenue_detail": dict(estimate_type="Actual", section="Taxes", variable_note="See note 1",
                               source_file="annual_cy.csv"),
    "cbo_trust_fund": {},
    "cbo_historical_budget": {},
    "cbo_historical_economic": {},
    "cbo_long_term_budget": {},
    "cbo_long_term_economic": dict(sex="Female", age_group="25–54"),
    "cbo_potential_gdp": {},
    "cbo_tax_parameters": {},
}
CBO_ROW = dict(source_record_id="0007", variable="Rate", date="2026Q3", vintage="2026-02", file_type="rates",
               value_raw="-1.2500", unit="Percent", category="Economic", series_description=None)

# Selected administration examples with a synthetic snapshot covering just these rows.
VETO_SOURCE = dict(snapshot_id="sha256:" + "a" * 64, observed_at="2026-11-13T11:38:03.756571+00:00")
VETO_ROWS = {
    "historical_veto_administrations": [
        dict(VETO_SOURCE, president="Grover Cleveland", administration_label_raw="\n\nGrover Cleveland (1893-1897)\n",
             years_raw="1893-1897", coinciding_congresses_raw="54-53",
             regular_vetoes=42, pocket_vetoes=128, total_vetoes=170, overridden_vetoes=5),
        dict(VETO_SOURCE, president="Grover Cleveland", administration_label_raw="\n\nGrover Cleveland (1885-1889)\n",
             years_raw="1885-1889", coinciding_congresses_raw="50-49",
             regular_vetoes=304, pocket_vetoes=110, total_vetoes=414, overridden_vetoes=2),
        dict(VETO_SOURCE, president="John Adams", administration_label_raw="\n\nJohn Adams (1797-1801)\n",
             years_raw="1797-1801", coinciding_congresses_raw="6-5",
             regular_vetoes=0, pocket_vetoes=0, total_vetoes=0, overridden_vetoes=0),
    ],
    "historical_veto_snapshots": [
        dict(VETO_SOURCE, title="Vetoes", scope="Selected administrations", administration_rows=3,
             regular_vetoes=346, pocket_vetoes=238, total_vetoes=584, overridden_vetoes=7),
    ],
}


# One selected example per measure and status combination, keyed as the reader expects.
COUNTY = "census_acs_county_observations"
COUNTY_ROWS = {
    '["number:2024","string:01001","string:population"]':
        dict(vintage=2024, county_geoid="01001", measure="population", name="Autauga County, Alabama",
             unit="persons", estimate_status="numeric", margin_status="controlled_estimate",
             estimate_raw="59947", margin_raw="-555555555", estimate_annotation=None, margin_annotation="*****"),
    '["number:2024","string:01001","string:median_household_income"]':
        dict(vintage=2024, county_geoid="01001", measure="median_household_income", name="Autauga County, Alabama",
             unit="USD; inflation-adjusted to vintage", estimate_status="numeric", margin_status="numeric",
             estimate_raw="72481", margin_raw="5640", estimate_annotation=None, margin_annotation=None),
    '["number:2024","string:02060","string:population"]':
        dict(vintage=2024, county_geoid="02060", measure="population", name="Bristol Bay Borough, Alaska",
             unit="persons", estimate_status="numeric", margin_status="numeric",
             estimate_raw="918", margin_raw="88", estimate_annotation=None, margin_annotation=None),
    '["number:2024","string:35011","string:median_household_income"]':
        dict(vintage=2024, county_geoid="35011", measure="median_household_income", name="De Baca County, New Mexico",
             unit="USD; inflation-adjusted to vintage", estimate_status="unavailable",
             margin_status="insufficient_observations", estimate_raw="-666666666", margin_raw="-222222222",
             estimate_annotation="-", margin_annotation="**"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def publication(folder):
    oversized = "甲" * 2048  # A valid literal whose encoded profile URL exceeds the limit.
    rows = {
        "committees": [
            dict(system_code="A", is_current=True),
            dict(system_code="B", parent_system_code="A"),
            dict(system_code="D"), dict(system_code="D"), dict(system_code=oversized),
        ],
        "committee_assignments": [
            dict(congress="119", system_code="A", bioguide_id="P"),
            dict(congress="119", system_code="B", bioguide_id="Q", parent_system_code="A"),
            dict(congress="119", system_code="B", bioguide_id="Q", parent_system_code="D"),
            dict(congress="119", system_code="C", bioguide_id="R"),
            dict(congress="119", system_code=oversized, bioguide_id="S"),
        ],
        "member_terms": [dict(bioguide_id="P", term_index=0)],
        "fec_candidate_history": [dict(candidate_id='P"é', cycle=2026), dict(candidate_id="", cycle=2024),
                                  dict(candidate_id=oversized, cycle=2022)],
        "sam_entities": [
            dict(uei="U", entity_eft_indicator=None if i == 3 else str(i % 10),
                 legal_business_name=str(100-i), registration_date="2024-02-29")
            for i in range(11)
        ],
        "bill_summaries": [],
        COUNTY: [row.copy() for row in COUNTY_ROWS.values()],
        **{name: [row.copy() for row in examples] for name, examples in VETO_ROWS.items()},
        **{name: [dict(CBO_ROW, **dimensions)] for name, dimensions in CBO_DIMENSIONS.items()},
    }
    economics = rows["cbo_long_term_economic"]
    economics.extend([dict(economics[0], source_record_id="0008", file_type="lfp_rates"),
                      dict(economics[0], source_record_id="0009", file_type="levels")])
    # Conflicting observations share a source ID in the published revenue data.
    revenue = rows["cbo_revenue_detail"]
    revenue.append(dict(revenue[0], source_file="annual_cy_iit.csv", value_raw="2.00"))
    revenue.extend([dict(revenue[0], source_record_id="0008", value_raw=value) for value in ("1.00", "2.00")])
    tables = []
    with duckdb.connect() as db:
        for name, spec in policy["tables"].items():
            fields = spec["fields"].copy()
            if name in CBO_DIMENSIONS:
                fields = dict.fromkeys(rows[name][0], "VARCHAR")
                fields.update(value="DOUBLE", metadata_json="VARCHAR", source_file="VARCHAR")
                for row in rows[name]:
                    row.update(value=float(row["value_raw"]), metadata_json='{"note":"NEVER-EXPOSE"}',
                               source_file=row.get("source_file", "NEVER-EXPOSE"))
            if name in VETO_ROWS:
                fields = {k: "BIGINT" if isinstance(v, int) else "VARCHAR" for k, v in rows[name][0].items()}
                excluded = ["source_url", "footnotes_json", "source_locator_json", "metadata_json"]
                excluded += ["raw_row_json"] if name.endswith("administrations") else ["headers_json", "raw_total_json"]
                fields.update(dict.fromkeys(excluded, "VARCHAR"))
                for row in rows[name]:
                    row.update(dict.fromkeys(excluded, "NEVER-EXPOSE"))
            if name == COUNTY:
                fields = dict.fromkeys(rows[name][0], "VARCHAR")
                fields.update(vintage="INTEGER", estimate="DECIMAL(38,6)", margin_of_error="DECIMAL(38,6)")
                excluded = ["variable_metadata_json", "value_sources_json", "metadata_sources_json"]
                fields.update(dict.fromkeys(excluded, "VARCHAR"))
                for row in rows[name]:
                    row.update(dict.fromkeys(excluded, "NEVER-EXPOSE"))
            fields["private_field"] = "VARCHAR"
            definitions = ", ".join(f"{k} {v}" for k, v in fields.items())
            db.execute(f"CREATE TABLE {name} ({definitions})")
            if rows[name]:
                for row in rows[name]:
                    row["private_field"] = "NEVER-EXPOSE"
                values = [[row.get(k) for k in fields] for row in rows[name]]
                db.executemany(f"INSERT INTO {name} VALUES ({','.join('?' * len(fields))})", values)
            path = folder / (name + ".parquet")
            db.execute(f"COPY {name} TO ? (FORMAT PARQUET)", [str(path)])
            data = path.read_bytes()
            family = spec["family"]
            artifact = "a" * 64
            prefix = f"generations/{family}/{artifact}"
            url = f"https://data.spicygov.ai/{prefix}/{name}.parquet"
            tables.append(dict(
                id=name, family=family, prefix=prefix, artifactDigest="sha256:" + artifact, metadataState="older-publication",
                recordIdentity=dict(basis="declared_main_key", columns=spec["key"]),
                rows=len(rows[name]), bytes=len(data), columns=[dict(name=k, type=v) for k, v in fields.items()],
                members=[dict(url=url, sha256="sha256:" + digest(data), rows=len(rows[name]),
                              byteSize=len(data), etag='"abc"')],
            ))
    joins = [dict(child=r["child"], child_columns=[r["field"]], parent=r["parent"],
                  parent_columns=policy["tables"][r["parent"]]["key"], completeKey=dict(parent=True),
                  directions=dict(forward=dict(available=True), reverse=dict(available=True)))
             for r in policy["relations"]]
    return dict(tables=tables, joins=joins)


class TableProfiles(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.snapshot = self.folder / "snapshot.json"
        self.output = self.folder / "objects"
        self.catalog = publication(self.folder)

    def generate(self):
        self.snapshot.write_text(json.dumps(self.catalog))
        return build(self.snapshot, self.folder, self.output)

    def test_strict_build_refuses_exclusions_before_writing_the_manifest(self):
        self.snapshot.write_text(json.dumps(self.catalog))
        with self.assertRaisesRegex(ValueError, "lost coverage"):
            build(self.snapshot, self.folder, self.output, strict=True)
        self.assertFalse(self.output.exists())

    def test_records_and_pages(self):
        self.catalog["tables"][0]["memberCount"] = 1
        receipt = self.generate()
        files = list(self.output.iterdir())
        self.assertEqual(receipt["objects"], len(files))
        self.assertEqual(receipt["bytes"], sum(p.stat().st_size for p in files))
        blocks = {}
        for path in files:
            data = path.read_bytes()
            self.assertNotIn(b"NEVER-EXPOSE", data)
            self.assertNotIn(b"private_field", data)
            self.assertEqual(path.name, digest(data) + ".json")
            blocks[path.stem] = json.loads(data)
        descriptor = blocks[receipt["manifest"]]
        self.assertEqual(descriptor["version"], 3)
        self.assertEqual(descriptor["policy"], digest(writer["compact"](policy)))

        def entries(name):
            root = blocks[descriptor["roots"][name]]
            if "records" in root:
                return dict(root["records"])
            return {k: v for child in root["children"].values() for k, v in blocks[child]["records"]}

        self.assertEqual({n for n in descriptor["roots"] if n.startswith("cbo_")}, set(CBO_DIMENSIONS))
        for name, dimensions in CBO_DIMENSIONS.items():
            with self.subTest(table=name):
                self.assertEqual(policy["tables"][name]["family"], "cbo-data")
                key = ["source_record_id", "source_file"] if name == "cbo_revenue_detail" else ["source_record_id"]
                self.assertEqual(policy["tables"][name]["key"], key)
                row = dict(CBO_ROW, **dimensions)
                expected = {'["string:0007"]': {"row": row, "counts": {}}}
                if name == "cbo_revenue_detail":
                    second = dict(row, source_file="annual_cy_iit.csv", value_raw="2.00")
                    expected = {'["string:0007","string:annual_cy.csv"]': {"row": row, "counts": {}},
                                '["string:0007","string:annual_cy_iit.csv"]': {"row": second, "counts": {}}}
                if name == "cbo_long_term_economic":
                    for key, kind in (("0008", "lfp_rates"), ("0009", "levels")):
                        expected[f'["string:{key}"]'] = {"row": dict(row, source_record_id=key, file_type=kind),
                                                        "counts": {}}
                self.assertEqual(entries(name), expected)
                duplicates = 2 if name == "cbo_revenue_detail" else 0
                self.assertEqual(receipt["stats"][name], dict(prepared=len(expected), incomplete=0, duplicateRows=duplicates,
                                                             duplicateGroups=int(duplicates > 0)))

        for name, examples in VETO_ROWS.items():
            with self.subTest(table=name):
                key = ["snapshot_id", "president", "years_raw"] if name.endswith("administrations") else ["snapshot_id"]
                self.assertEqual(policy["tables"][name]["family"], "historical-vetoes")
                self.assertEqual(policy["tables"][name]["key"], key)
                expected = {json.dumps(["string:" + row[k] for k in key], separators=(",", ":")):
                            {"row": row, "counts": {}} for row in examples}
                actual = entries(name)
                self.assertEqual(actual, expected)
                for record in actual.values():
                    for field, value in record["row"].items():
                        self.assertIs(type(value), type(examples[0][field]))
                self.assertEqual(receipt["stats"][name], dict(prepared=len(examples), incomplete=0, duplicateRows=0, duplicateGroups=0))

        self.assertEqual(policy["tables"][COUNTY]["family"], "census-acs")
        self.assertEqual(policy["tables"][COUNTY]["key"], ["vintage", "county_geoid", "measure"])
        self.assertEqual(entries(COUNTY), {k: {"row": row, "counts": {}} for k, row in COUNTY_ROWS.items()})
        self.assertEqual(receipt["stats"][COUNTY], dict(prepared=len(COUNTY_ROWS), incomplete=0, duplicateRows=0, duplicateGroups=0))

        committees = entries("committees")
        self.assertEqual(set(committees), {'["string:A"]', '["string:B"]'})
        a = committees['["string:A"]']
        self.assertIs(a["row"]["is_current"], True)
        self.assertIsNone(a["row"]["name"])
        self.assertEqual(a["counts"], {"committee_assignments.system_code": 1,
                                       "committee_assignments.parent_system_code": 1,
                                       "committees.parent_system_code": 1})
        self.assertEqual(committees['["string:B"]']["counts"]["committees.parent_system_code"], 0)
        parents = entries("committee_assignments.parent_system_code")
        self.assertEqual(list(parents), ['["string:A","number:0"]'])
        self.assertFalse(next(iter(parents.values()))["rows"][0]["linkable"])
        self.assertEqual(receipt["stats"]["committees"]["incomplete"], 1)
        self.assertEqual(set(entries("committee_assignments.system_code")),
                         {'["string:A","number:0"]', '["string:B","number:0"]'})
        self.assertIn('["string:P","bigint:0"]', entries("member_terms"))
        self.assertIn('["string:P\\"é","number:2026"]', entries("fec_candidate_history"))
        self.assertEqual(len(entries("fec_candidate_history.candidate_id")), 1)
        self.assertEqual(entries("bill_summaries"), {})
        self.assertEqual(receipt["stats"]["sam_entities"], dict(prepared=9, incomplete=0, duplicateRows=2, duplicateGroups=1))
        self.assertIsNone(entries("sam_entities")['["string:U","null:v1"]']["row"]["entity_eft_indicator"])
        pages = entries("sam_entities.uei")
        first, last = [pages[f'["string:U","number:{i}"]'] for i in range(2)]
        self.assertEqual([first["count"], last["count"], len(first["rows"]), len(last["rows"])], [11, 11, 10, 1])
        items = first["rows"] + last["rows"]
        self.assertEqual([item["row"]["legal_business_name"] for item in items], [str(100-i) for i in range(11)])
        self.assertEqual([i for i, item in enumerate(items) if not item["linkable"]], [0, 10])
        self.assertEqual(items[0]["row"]["registration_date"], "2024-02-29")
        with self.assertRaises(FileExistsError):
            self.generate()

    def test_unrepresentable_dates_refuse(self):
        with duckdb.connect() as db:
            db.read_parquet(str(self.folder / "sam_entities.parquet")).create_view("sample")
            fields = writer["projection"]("sam_entities")
            for value in ("10000-01-01", "infinity"):
                with self.assertRaisesRegex(duckdb.Error, "Invalid registration_date"):
                    db.execute(f"SELECT {fields} FROM (SELECT * REPLACE "
                               "(?::DATE AS registration_date) FROM sample)", [value]).fetchall()

    def test_refusals_never_publish(self):
        table = self.catalog["tables"][0]
        join = self.catalog["joins"][0]
        supporting = ("processing_evidence", "diagnostics", "source_evidence", "reference_data")
        for obj, field, bad in [
            *((table, "category", category) for category in supporting),
            (table, "memberCount", 2), (table, "memberCount", True),
            (table, "memberManifest", {"key": "manifest.json"}),
            (table, "prefix", table["prefix"].replace("committee-rosters", "members")),
            (table, "prefix", table["prefix"][:-1] + "b"), (table, "prefix", None),
            (table, "members", table["members"] * 2), (table, "columns", table["columns"][1:]),
            (table, "rows", 0), (table, "bytes", 10), (table["members"][0], "sha256", "sha256:" + "a"*64),
            (table["members"][0], "etag", 'W/"weak"'), (table["members"][0], "url", "https://example.net"),
            (join["directions"]["reverse"], "available", False), (join, "parent_columns", ["other"]),
            (join["completeKey"], "parent", False), (join, "normalization", "lower"),
            (join, "child_filter", "anything"),
        ]:
            with self.subTest(field=field, bad=bad):
                original = obj.copy()
                obj[field] = bad
                with self.assertRaises(ValueError):
                    self.generate()
                self.assertFalse(self.output.exists())
                obj.clear()
                obj.update(original)


if __name__ == "__main__":
    unittest.main()
