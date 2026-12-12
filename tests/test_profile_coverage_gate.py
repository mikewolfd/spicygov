"""Coverage must be supported by verified rows and the selected, staged files."""
from hashlib import sha256
import json
from pathlib import Path
import runpy
import tempfile
import unittest

gate = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_index/coverage.py"))
check = gate["reconcile"]


class CoverageGate(unittest.TestCase):
    def fixture(self, n):
        member = dict(url="local.parquet", sha256="original", etag='"v1"', rows=n, byteSize=12)
        table = dict(id="fixture", kind="record", metadataState="current", family="bills", artifactDigest="A",
                     bytes=12, members=[member], rows=n, key=[dict(name="bill_id", type="VARCHAR")])
        return table, table.copy(), [["bill_id", "VARCHAR"]], dict(rows=n, unique=n, invalidRows=0,
                                                                 duplicateRows=0, manifest="verified")

    def test_empty_and_growth(self):
        for n in (0, 5, 500):
            self.assertEqual(check(*self.fixture(n))["status"], "empty" if not n else "complete")

    def test_incomplete_and_ambiguous_are_disjoint(self):
        table, src, key, receipt = self.fixture(7)
        receipt.update(unique=1, duplicateRows=5, duplicateGroups=2, invalidRows=1)
        result = check(table, src, key, receipt)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["duplicateGroups"], 2)
        for field, value in [("unique", 2), ("invalidRows", -1), ("duplicateGroups", 3)]:
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "inconsistent"):
                check(table, src, key, dict(receipt, **{field: value}))

    def test_drift_and_missing_input_refuse_even_for_empty_source(self):
        table, src, key, receipt = self.fixture(0)
        for change in [dict(metadataState="unavailable"), dict(members=[]), dict(key=[]),
                       dict(family="foreign"), dict(artifactDigest="B"), dict(bytes=0)]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                check(dict(table, **change), src, key, receipt)

    def test_staged_body_must_match_its_pin(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            data = b"verified"
            digest = sha256(data).hexdigest()
            node = json.dumps(dict(file=digest, bytes=len(data), groups=[["key", 0, "hash", 1]]),
                              separators=(",", ":")).encode()
            root = sha256(node).hexdigest()
            (folder / (root + ".json")).write_bytes(node)
            body = folder / (digest + ".parquet")
            for payload in (None, b"tampered", data):
                if payload:
                    body.write_bytes(payload)
                args = (gate["Objects"](folder), "fixture", root, 1, 6)
                if payload == data:
                    gate["check_files"](*args)
                else:
                    with self.assertRaises(ValueError):
                        gate["check_files"](*args)
