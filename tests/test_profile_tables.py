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
    }
    tables = []
    with duckdb.connect() as db:
        for name, spec in policy["tables"].items():
            fields = dict(spec["fields"], private_field="VARCHAR")
            definitions = ", ".join(f"{k} {v}" for k, v in fields.items())
            db.execute(f"CREATE TABLE {name} ({definitions})")
            if rows[name]:
                values = [[*map(row.get, spec["fields"]), "NEVER-EXPOSE"] for row in rows[name]]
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
        self.assertEqual(receipt["stats"]["sam_entities"], dict(prepared=8, incomplete=1, duplicateRows=2))
        pages = entries("sam_entities.uei")
        first, last = [pages[f'["string:U","number:{i}"]'] for i in range(2)]
        self.assertEqual([first["count"], last["count"], len(first["rows"]), len(last["rows"])], [11, 11, 10, 1])
        items = first["rows"] + last["rows"]
        self.assertEqual([item["row"]["legal_business_name"] for item in items], [str(100-i) for i in range(11)])
        self.assertEqual([i for i, item in enumerate(items) if not item["linkable"]], [0, 3, 10])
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
