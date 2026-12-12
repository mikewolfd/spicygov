# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0"]
# ///
"""Assemble a local immutable preview from trusted per-table verification receipts."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import tempfile

HERE = Path(__file__).resolve().parent
POLICY = json.loads((HERE.parents[1] / "lib/profile-index-fields.json").read_bytes())
checker = runpy.run_path(str(HERE / "verify.py"))
Objects, descriptors, same, require = (checker[k] for k in ("Objects", "descriptors", "same", "require"))


def assemble(work: Path, output: Path, policy=POLICY, *, strict=False):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    root = {"version": 6, "tables": {}}
    stats = dict(rows=0, unique=0, invalidRows=0, duplicateRows=0)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()
        for name, fields in sorted(policy.items()):
            selection = json.loads((work / "manifests" / (name + ".json")).read_bytes())
            report = json.loads((work / "verified" / (name + ".json")).read_bytes())
            digest = report["manifest"]
            store = Objects(work / "out" / name)
            manifest = store.node(digest)
            require(selection["version"] == 6 and selection["id"] == name and
                    all(same(selection[k], v) for k, v in fields.items()) and
                    same(manifest, dict(selection, root=manifest["root"])), f"selection mismatch for {name}")
            require(all(type(report[k]) is int and report[k] >= 0 for k in stats) and
                    selection["rows"] == report["rows"] ==
                    report["unique"] + report["duplicateRows"] + report["invalidRows"],
                    f"unchecked rows for {name}")
            if strict:
                require(report["unique"] == selection["rows"],
                        f"{name} lost coverage: {report['invalidRows']} invalid rows, "
                        f"{report['duplicateRows']} ambiguous rows in {report.get('duplicateGroups', 'unknown')} groups")
            count = 0
            for _, node in descriptors(store, name, manifest["root"]):
                store.read(node["file"], ".parquet", 16 * 1024**2)
                count += sum(group[3] for group in node["groups"])
            store.check_inventory()
            require(count == report["unique"] and len(store.names) == report["objects"]
                    and store.bytes == report["bytes"], f"inventory mismatch for {name}")
            for file in store.names:
                if not (stage / file).exists():
                    os.link(store.folder / file, stage / file)
            root["tables"][name] = digest
            for key in stats:
                stats[key] += report[key]
        data = json.dumps(root, separators=(",", ":")).encode()
        require(len(data) <= checker["LIMIT"], "oversized root")
        pin = hashlib.sha256(data).hexdigest()
        (stage / (pin + ".json")).write_bytes(data)
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        stage.rename(output)
    return dict(manifest=pin, tables=len(policy), **stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    print(json.dumps(assemble(**vars(parser.parse_args()), strict=True)))
