"""Forecast a v2 record index from bounded samples. Never authorizes a build.

Supply the inventory.mjs output and a JSON array of {id, artifactDigest, member, rows}.
The member is the sha256:<hex> digest of one file in the selected table. All
rows must come from that file and fit the reported groupRows when supplied.
Each sample row contains only key (ordered strings or nulls) and extraBytes (incremental
UTF-8 JSON bytes for non-key display fields, including their names and syntax).
Only record blocks are modeled. Relationships and lists require separate sizing.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import runpy

blocks = runpy.run_path(str(Path(__file__).resolve().parents[1] / "profile_blocks.py"))
MAX_BYTES = blocks["MAX_BYTES"]
MIB = 1024**2
SPILL = 600 * MIB  # profile_tables/generate.py DuckDB cap, not measured scratch.
WORKSPACE = 2048 * MIB
FREE_FLOOR = 8192 * MIB


def valid_digest(value):
    return isinstance(value, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", value) is not None


def sample_rows(table, sample):
    digest = sample.get("member")
    matches = [m for m in table["members"] if m.get("sha256") == digest]
    if not valid_digest(digest) or len(matches) != 1:
        raise ValueError(f"Missing, stale or ambiguous sample member for {table['id']}")
    file_rows = matches[0].get("rows")
    group_rows = sample.get("groupRows", file_rows)
    rows = sample.get("rows")
    if (not isinstance(rows, list) or type(file_rows) is not int or type(group_rows) is not int
            or not len(rows) <= group_rows <= file_rows <= table["rows"]):
        raise ValueError(f"Inconsistent sample row count for {table['id']}")
    return rows


def measure(table, rows):
    names = [c["name"] for c in table["key"]]
    types = [c["type"] for c in table["key"]]
    sizes, prefixes, keys = [], Counter(), Counter()
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"key", "extraBytes"}:
            raise ValueError(f"Invalid sample row for {table['id']}")
        values, extra = row["key"], row["extraBytes"]
        if (type(extra) is not int or extra < 0 or not isinstance(values, list)
                or len(values) != len(names) or any(v is not None and type(v) is not str for v in values)):
            raise ValueError(f"Invalid sample row for {table['id']}")
        try:
            key = blocks["canonical_key"](types, values)
        except ValueError:
            continue
        keys[key] += 1
        prefixes[hashlib.sha256(key.encode()).hexdigest()[:4]] += 1
        # Charge the escaped typed key AND its named row fields. Quoting numeric
        # literals is conservative relative to the writer's integer representation.
        pair = [key, {"row": dict(zip(names, values, strict=True)), "counts": {}}]
        sizes.append(len(blocks["_compact"](pair).encode()) + extra + 1)  # include separator
    return dict(sampleRows=len(rows), invalidKeys=len(rows) - len(sizes),
                duplicateRows=sum(n for n in keys.values() if n > 1),
                busiestFourDigitPrefixRows=max(prefixes.values(), default=0),
                maxRecordBytes=max(sizes, default=None))


def capacity(table, width):
    """Upper bounds conditional on the assumed width and a successful build_partitioned."""
    name, n = table["id"], table["rows"]
    payload = width * n
    header = len(blocks["_header"](name, "ffff"))
    # Each first-byte partition over 128 KiB gets a directory with up to
    # 256 children. Skew can cause this even when the average is tiny.
    split_at = 128 * 1024 - len(blocks["_header"](name, "ff")) + 1
    splits = min(256, payload // split_at)
    leaves = min(n, 256 + 255 * splits)
    directories = 1 + splits
    # Bound every directory edge by a two-digit label, SHA-256 and comma.
    base = dict(version=2, table=name, prefix="ff", children={})
    directory_bytes = (directories * len(blocks["_compact"](base).encode())
                       + (leaves + splits) * len('"ff":"' + "0" * 64 + '",'))
    output = payload + leaves * header + directory_bytes + MAX_BYTES  # one manifest
    objects = directories + leaves + 1
    reserve = ((output * 2 + table["bytes"] + SPILL) * 5 + 3) // 4
    # No deeper split fits three block reads plus the manifest. Test both
    # uniform assignment and a hypothetical twofold concentration in one leaf.
    per_leaf = (MAX_BYTES - header + 1) // width
    balanced = (n + 65535) // 65536
    return dict(recordPayloadBytes=payload, maxLeaves=leaves, maxDirectories=directories,
                maxDirectoryBytes=directory_bytes, maxObjects=objects, outputBytes=output,
                rebuildReserveBytes=reserve, minimumFreeBytes=FREE_FLOOR + reserve,
                exceedsLocalWorkspace=reserve > WORKSPACE, recordsPerFinalLeaf=per_leaf,
                uniformOverflow=balanced > per_leaf, doubleLoadOverflow=min(n, balanced * 2) > per_leaf)


def estimate(inventory, samples):
    tables = {t["id"]: t for t in inventory["tables"]}
    if inventory["version"] != 1 or not tables or len(tables) != len(inventory["tables"]):
        raise ValueError("Invalid inventory")
    if not isinstance(samples, list):
        raise ValueError("Expected an array of table samples")
    by_id = {}
    for sample in samples:
        name = sample["id"]
        table = tables.get(name)
        if (not table or name in by_id or table["kind"] != "record"
                or not valid_digest(table["artifactDigest"])
                or sample.get("artifactDigest") != table["artifactDigest"]):
            raise ValueError(f"Unknown, duplicate, ineligible, stale or invalid sample for {name}")
        by_id[name] = sample_rows(table, sample)

    results = []
    for name, table in tables.items():
        members = len(table["members"])
        if not members or table["multipart"] != (members > 1):
            raise ValueError(f"Inconsistent member count for {name}")
        result = {k: table[k] for k in ("id", "family", "artifactDigest", "rows", "bytes", "metadataState",
                                        "kind", "reason", "large", "multipart")}
        results.append(result)
        if table["kind"] != "record":
            result["status"] = "ineligible"
            continue
        result["requiredMemberChecks"] = members
        result["route"] = "exact-only-multipart" if members > 1 else "no-change"
        result["forecast"] = None
        if table["rows"] == 0:
            result["status"] = "empty-verify-footer"
        elif not by_id.get(name):
            result["status"] = "unsampled"
        else:
            stats = measure(table, by_id[name])
            result["sample"] = stats
            if stats["maxRecordBytes"] is None:
                result["status"] = "no-valid-sample-key"
            else:
                result["status"] = "scenario-only"
                result["forecast"] = capacity(table, stats["maxRecordBytes"])

    return dict(collectionSha256=inventory["collectionSha256"], warnings=inventory.get("warnings", []),
                approved=False,
                assumptions=[
                    "Every input row costs the largest valid sampled record. Unsampled widths and skew are unknown.",
                    "Uncompressed record index plus one full manifest allowance. No reuse or compression credit.",
                    "One full rebuild writes up to maxObjects PUTs and requires as many verification GETs.",
                    "One lookup uses up to four JSON reads plus member checks and any dependency checks.",
                    "Reserve includes two outputs, source staging, DuckDB spill cap and 25% margin.",
                    "Multipart stays on exact lookup. No shortcut for version checks or revocation.",
                ],
                unmeasured=["field and relationship policy", "counts and paged lists", "dependent sources",
                            "unique and routable population", "scratch, file allocation and peak memory",
                            "elapsed time, recovery and actual rewrite volume", "browser budgets and hosted costs"],
                limits=dict(maxObjectBytes=MAX_BYTES, maxPreparedJsonRequests=4, spillBytes=SPILL,
                            workspaceBytes=WORKSPACE, freeFloorBytes=FREE_FLOOR),
                tables=results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, required=True)
    parser.add_argument("--samples", type=Path, required=True)
    args = parser.parse_args()
    try:
        inventory_data, sample_data = args.inventory.read_bytes(), args.samples.read_bytes()
        report = estimate(json.loads(inventory_data), json.loads(sample_data))
        report["inventorySha256"] = hashlib.sha256(inventory_data).hexdigest()
        report["samplesSha256"] = hashlib.sha256(sample_data).hexdigest()
        print(json.dumps(report, indent=2))
    except (KeyError, ValueError, TypeError, OSError) as error:
        parser.error(str(error))
