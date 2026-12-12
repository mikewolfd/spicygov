"""Reconcile the selected catalog with trusted verification receipts before serving a local build."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
LIB = HERE.parents[1] / "lib"
checker = runpy.run_path(str(HERE / "verify.py"))
Objects = checker["Objects"]


def read(path):
    return json.loads(path.read_bytes())


def check_files(store, name, root, expected, version):
    # Check the actual staged objects against trusted full verification receipts.
    descriptors = checker["descriptors"] if version == 6 else checker["base"]["descriptors"]
    rows = 0
    for _, node in descriptors(store, name, root):
        data = store.read(node["file"], ".parquet", 16 * 1024**2)
        if len(data) != node["bytes"]:
            raise ValueError(f"{name} wrong file size")
        rows += sum(group[3] for group in node["groups"])
    if rows != expected:
        raise ValueError(f"{name} staged row count differs from verification")


def reconcile(table, source, key, receipt):
    name = table["id"]
    if (table["family"] != source["family"] or table["bytes"] != source["bytes"]
            or table["metadataState"] not in ("current", "older-publication", "undocumented")
            or not table["members"] or len(table["members"]) != len(source["members"])
            or any(table[k] != source[k] for k in ("artifactDigest", "rows"))
            or any(any(m[k] != pin[k] for k in ("url", "rows", "sha256", "byteSize"))
                   or m.get("etag", pin["etag"]) != pin["etag"]
                   for m, pin in zip(table["members"], source["members"]))):
        raise ValueError(f"{name} source selection changed")
    if table["kind"] != "record" or [[c["name"], c["type"]] for c in table["key"]] != key:
        raise ValueError(f"{name} record metadata changed")
    rows = table["rows"]
    unique = receipt["unique"]
    invalid = receipt["invalidRows"]
    duplicates = receipt["duplicateRows"]
    groups = receipt.get("duplicateGroups", 0 if duplicates == 0 else None)
    if (any(type(n) is not int or n < 0 for n in (rows, unique, invalid, duplicates, groups))
            or unique + invalid + duplicates != rows or receipt["rows"] != rows
            or bool(groups) != bool(duplicates) or 2 * groups > duplicates):
        raise ValueError(f"{name} inconsistent verification counts")
    status = "empty" if not rows else "complete" if unique == rows else "partial" if unique else "no usable keys"
    return dict(status=status, rows=rows, indexed=unique, invalidRows=invalid,
                duplicateRows=duplicates, duplicateGroups=groups, artifactDigest=source["artifactDigest"],
                manifest=receipt["manifest"])


def coverage(inventory, site, members, tables, blocks, index, verified):
    catalog = {t["id"]: t for t in inventory["tables"]}
    if inventory["warnings"]:
        raise ValueError(f"Unresolved catalog warnings: {inventory['warnings']}")
    if len(catalog) != len(inventory["tables"]):
        raise ValueError("Duplicate catalog tables")
    results = {}
    roots = {}
    stores = {name: Objects(site / name) for name in ("prepared-profiles", "prepared-tables")}
    table_policy = read(LIB / "profile-table-policy.json")
    policy_hash = hashlib.sha256(json.dumps(table_policy, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    member_keys = {"members": [["bioguide_id", "VARCHAR"]], "congress_bills": [["bill_id", "VARCHAR"]]}
    for version, report, folder, policy in [(4, members, "prepared-profiles", "member-bill-1"),
                                             (5, tables, "prepared-tables", policy_hash)]:
        pin = roots[version] = report["candidate"]
        store = stores[folder]
        root = store.node(pin)
        names = member_keys if version == 4 else table_policy["tables"]
        if (root["version"] != version or root["policy"] != policy or
                {k for k in root["roots"] if "." not in k} != names.keys()):
            raise ValueError(f"Wrong v{version} table policy")
        if root["roots"].keys() != report["stats"].keys():
            raise ValueError(f"Wrong v{version} verification receipt")
        for name, digest in root["roots"].items():
            check_files(store, name, digest, report["stats"][name]["rows"], version)
        for name in names:
            src = root["sources"][name]
            family = ("members" if name == "members" else "bill-family") if version == 4 else names[name]["family"]
            source = dict(src, members=[src], family=family, bytes=src["byteSize"])
            unique = report["stats"][name]["rows"]
            if version == 4:
                key = member_keys[name]
                stats = dict(incomplete=0, duplicateRows=0)
            else:
                spec = names[name]
                key = [[c, spec["fields"][c]] for c in spec["key"]]
                stats = blocks["stats"][name]
                if blocks["manifest"] != report["manifest"] or stats["prepared"] != unique:
                    raise ValueError(f"{name} block verification mismatch")
            receipt = dict(stats, rows=src["rows"], unique=unique, invalidRows=stats["incomplete"], manifest=pin)
            results[name] = reconcile(catalog[name], source, key, receipt)
    store = stores["prepared-tables"]
    roots[6] = index["manifest"]
    root = store.node(roots[6])
    fields = read(LIB / "profile-index-fields.json")
    if root["version"] != 6 or root["tables"].keys() != fields.keys() or results.keys() & fields.keys():
        raise ValueError("Wrong v6 index selection")
    for name, pin in root["tables"].items():
        src = store.node(pin)
        report = read(verified / (name + ".json"))
        if (src["id"] != name or report["manifest"] != pin or
                any(src.get(k) != v for k, v in fields[name].items())):
            raise ValueError(f"{name} index or verification mismatch")
        results[name] = reconcile(catalog[name], src, src["key"], report)
    totals = {k: sum(results[name][field] for name in fields) for k, field in
              (("rows", "rows"), ("unique", "indexed"), ("duplicateRows", "duplicateRows"), ("invalidRows", "invalidRows"))}
    if index != dict(totals, manifest=roots[6], tables=len(fields)):
        raise ValueError("Inconsistent v6 assembly receipt")
    for name, pin in root["tables"].items():
        check_files(store, name, store.node(pin)["root"], results[name]["indexed"], 6)
    for store in stores.values():
        store.check_inventory()
    for name, table in catalog.items():
        if name not in results:
            if table["kind"] not in ("supporting", "unavailable"):
                raise ValueError(f"{name} has no verified index")
            results[name] = dict(status=table["kind"], reason=table["reason"])
    totals = {k: sum(row.get(k, 0) for row in results.values())
              for k in ("rows", "indexed", "invalidRows", "duplicateRows", "duplicateGroups")}
    statuses = Counter(row["status"] for row in results.values())
    return dict(collectionSha256=inventory["collectionSha256"], manifests=roots,
                totals=totals, statuses=statuses, tables=results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("inventory", "members", "tables", "blocks", "index"):
        parser.add_argument("--" + arg, type=Path, required=True)
    for arg in ("site", "verified"):
        parser.add_argument("--" + arg, type=Path, required=True)
    args = vars(parser.parse_args())
    try:
        result = coverage(**{k: p if k in ("site", "verified") else read(p) for k, p in args.items()})
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.error(f"Profile verification failed: {error}")
    print(json.dumps(result, indent=2))
    excluded = [name for name, row in result["tables"].items() if row["status"] in ("partial", "no usable keys")]
    if excluded:
        parser.error("Excluded rows in " + ", ".join(excluded))
