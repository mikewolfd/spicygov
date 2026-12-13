# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0", "numpy==2.4.1"]
# ///
"""Build and independently verify selected profile tables from local public files."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import runpy

import duckdb

HERE = Path(__file__).resolve().parent
build = runpy.run_path(str(HERE / "build.py"))["build"]
verify = runpy.run_path(str(HERE / "verify.py"))["verify"]
policy = json.loads((HERE.parents[1] / "lib/profile-index-fields.json").read_bytes())


def process(work, name):
    if duckdb.__version__ != "2.0.1":
        raise RuntimeError("Use DuckDB 2.0.1 for reproducible builds")
    if name not in policy:
        raise ValueError(f"Unapproved table {name}")
    file = name + ".json"
    manifest = json.loads((work / "manifests" / file).read_bytes())
    if manifest["id"] != name or any(manifest[k] != v for k, v in policy[name].items()):
        raise ValueError(f"Field selection changed for {name}")
    paths = json.loads((work / "paths" / file).read_bytes())
    stamps = []
    for path, member in zip(paths, manifest["members"], strict=True):
        source = Path(path)
        stamp = source.stat()
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if member["byteSize"] != stamp.st_size or member["sha256"] != "sha256:" + digest:
            raise ValueError(f"Wrong input for {name}")
        stamps.append(stamp)
    output = work / "out" / name
    report = build(manifest, paths, output)
    checked = verify(manifest, paths, output, report["manifest"])
    for key in ("rows", "unique", "invalidRows", "duplicateRows", "objects", "bytes"):
        if checked[key] != report[key]:
            raise ValueError(f"Verification mismatch for {name} on {key}")
    if stamps != [Path(path).stat() for path in paths]:
        raise ValueError(f"Input changed during build for {name}")
    with (work / "verified" / file).open("x") as stream:
        json.dump(checked, stream)
    return name, checked["manifest"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("tables", nargs="*")
    args = parser.parse_args()
    names = args.tables or list(policy)
    if len(set(names)) != len(names) or not set(names) <= policy.keys():
        parser.error("Expected distinct approved tables")
    for directory in ("out", "verified"):
        (args.work / directory).mkdir(exist_ok=True)
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        for table, pin in pool.map(process, [args.work]*len(names), names):
            print(table, pin, flush=True)
