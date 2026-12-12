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


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def entry(value):
    row = dict(source_record_id=value, variable="Rate", date="2026Q1", vintage="2026-01",
               file_type="annual", value_raw="0.0100", unit="%", category="Tax", series_description=None,
               estimate_type="Actual", section="Taxes", variable_note=None)
    return [encode(["string:" + value]).decode(), dict(row=row, counts={})]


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
        tables, rules = [], {}
        with duckdb.connect(config={"threads": 2, "memory_limit": "512MB"}) as db:
            for name, extra in check["DIMENSIONS"].items():
                fields = dict.fromkeys(check["BASE"] + extra, "VARCHAR")
                rules[name] = dict(family="cbo-data", key=["source_record_id"], fields=fields)
                db.execute("CREATE OR REPLACE TABLE records (" + ", ".join(k + " VARCHAR" for k in fields) + ")")
                rows = 0
                if name == NAME:
                    values = ["甲½", "duplicate", None, "0007", "duplicate", "", "甲" * 2048]
                    rows = len(values)
                    for value in values:
                        row = entry(value or "")[1]["row"] | {"source_record_id": value}
                        db.execute("INSERT INTO records VALUES (" + ",".join("?" for k in fields) + ")",
                                   [row[k] for k in fields])
                path = self.folder / f"{name}.parquet"
                db.table("records").write_parquet(str(path))
                artifact = "sha256:" + "a"*64
                member = dict(url=f"https://data.spicygov.ai/generations/cbo-data/{artifact[7:]}/{name}.parquet",
                              rows=rows, byteSize=path.stat().st_size, etag='"test"',
                              sha256="sha256:" + digest(path.read_bytes()))
                tables.append(dict(id=name, family="cbo-data", artifactDigest=artifact, members=[member],
                                   columns=[dict(name=k, type=t) for k, t in fields.items()],
                                   recordIdentity=dict(basis="declared_main_key", columns=["source_record_id"]),
                                   rows=rows, bytes=member["byteSize"]))
                self.root["sources"][name] = dict(artifactDigest=artifact, **member)
                self.root["roots"][name] = self.put(dict(version=2, table=name, prefix="", records=[]))
        self.snapshot.write_bytes(encode(dict(tables=tables, joins=[])))
        self.policy.write_bytes(encode(dict(tables=rules, groups={}, relations=[])))
        self.root["policy"] = digest(self.policy.read_bytes())

    def verify(self, entries):
        self.root["roots"][NAME] = self.put(dict(version=2, table=NAME, prefix="", records=entries))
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
                self.assertEqual(check["usable"](NAME, value), valid)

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
