"""Bounded record-only sizing scenarios, independent of public files."""
import hashlib
from pathlib import Path
import runpy
import unittest

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_batches/estimate.py"))
blocks = module["blocks"]
estimate = module["estimate"]
digest = "sha256:" + "a" * 64
first = dict(url="one.parquet", rows=1, byteSize=100, sha256="sha256:" + "c" * 64)
second = dict(url="two.parquet", rows=3, byteSize=300, sha256="sha256:" + "d" * 64)
table = dict(id="events", family="test", rows=4, bytes=400, artifactDigest=digest, metadataState="current",
             members=[first, second], kind="record", reason="test", large=False, multipart=True,
             key=[dict(name="name", type="VARCHAR"), dict(name="seq", type="BIGINT")])
inventory = dict(version=1, collectionSha256="b" * 64, tables=[table])
row = dict(key=['"甲½', "0"], extraBytes=17)
sample = dict(id="events", artifactDigest=digest, member=second["sha256"], rows=[row])


class ProfileSizing(unittest.TestCase):
    def test_double_encoding_and_rollback(self):
        report = estimate(inventory, [dict(sample, rows=[row, row, dict(row, key=[None, "0"])])])
        self.assertFalse(report["approved"])
        item, = report["tables"]
        self.assertEqual(item["route"], "exact-only-multipart")
        self.assertEqual(item["requiredMemberChecks"], 2)
        self.assertEqual(item["sample"]["invalidKeys"], 1)
        self.assertEqual(item["sample"]["duplicateRows"], 2)
        key = blocks["canonical_key"](["VARCHAR", "BIGINT"], row["key"])
        payload = dict(row=dict(name=row["key"][0], seq="0"), counts={})
        width = len(blocks["_encode_entries"]([(key, payload)])[key]) + 17 + 1
        forecast = item["forecast"]
        self.assertEqual(forecast["recordPayloadBytes"], 4 * width)
        base = 2 * forecast["outputBytes"] + 400 + report["limits"]["spillBytes"]
        self.assertEqual(forecast["rebuildReserveBytes"], (base * 5 + 3) // 4)

    def test_estimate_bounds_real_directory_split(self):
        entries = []
        for i in range(10000):
            key = blocks["canonical_key"](["VARCHAR", "BIGINT"], ["item", str(i)])
            if hashlib.sha256(key.encode()).hexdigest()[:2] == "00":
                entries.append((key, dict(row=dict(name="item", seq=i, text="e" * 70000), counts={})))
                if len(entries) == 2:
                    break
        self.assertEqual(len(entries), 2)
        sizes = []
        blocks["build_partitioned"]("events", entries, lambda _, data: sizes.append(len(data)))
        self.assertEqual(len(sizes), 4)
        scenario = dict(sample, rows=[dict(key=["item", "9999"], extraBytes=70010)])
        result = estimate(inventory, [scenario])["tables"][0]["forecast"]
        self.assertGreaterEqual(result["maxObjects"], len(sizes) + 1)
        self.assertGreaterEqual(result["outputBytes"], sum(sizes) + blocks["MAX_BYTES"])
        self.assertEqual(result["maxDirectories"], 3)

    def test_skew_and_capacity(self):
        forecast = module["capacity"](dict(table, rows=65536), 140000)
        self.assertTrue(forecast["exceedsLocalWorkspace"])
        self.assertFalse(forecast["uniformOverflow"])
        self.assertTrue(forecast["doubleLoadOverflow"])
        self.assertTrue(module["capacity"](dict(table, rows=65537), 140000)["uniformOverflow"])

    def test_preserve_unknown_empty_ineligible_and_invalid(self):
        other = [dict(table, id="empty", rows=0), dict(table, id="support", kind="supporting"),
                 dict(table, id="unavailable", kind="unavailable"), dict(table, id="missing")]
        report = estimate(dict(inventory, tables=[table, *other]), [dict(sample, rows=[dict(row, key=["k", None])])])
        self.assertEqual([t["status"] for t in report["tables"]],
                         ["no-valid-sample-key", "empty-verify-footer", "ineligible", "ineligible", "unsampled"])
        self.assertFalse(any(t.get("forecast") for t in report["tables"]))

    def test_reject_relabelled_sample_in_same_publication(self):
        other = dict(table, id="expenses", members=[
            dict(first, url="expenses1.parquet", sha256="sha256:" + "e" * 64),
            dict(second, url="expenses2.parquet", sha256="sha256:" + "f" * 64),
        ])
        with self.assertRaisesRegex(ValueError, "expenses"):
            estimate(dict(inventory, tables=[table, other]), [dict(sample, id="expenses")])

    def test_bind_sample_to_one_file(self):
        missing = sample.copy()
        del missing["member"]
        for invalid in (missing, dict(sample, member=None), dict(sample, member=digest),
                        dict(sample, member=first["sha256"], rows=[row, row]),
                        dict(sample, groupRows=4), dict(sample, groupRows=0),
                        dict(sample, rows=[dict(row, member=first["sha256"])])):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                estimate(inventory, [invalid])
        for invalid in ("invalid", first["sha256"]):
            members = [first, dict(second, sha256=invalid)]
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                estimate(dict(inventory, tables=[dict(table, members=members)]), [dict(sample, member=invalid)])

    def test_reject_mismatched_samples(self):
        for samples in ([sample, sample], [dict(sample, artifactDigest="stale")], [dict(sample, id="unknown")],
                        [dict(sample, rows=[dict(row, extraBytes=-1)])], [dict(sample, rows=[dict(row, key=["k"])])]):
            with self.assertRaises(ValueError):
                estimate(inventory, samples)
        with self.assertRaises(ValueError):
            estimate(dict(inventory, tables=[dict(table, multipart=False)]), [sample])


if __name__ == "__main__":
    unittest.main()
