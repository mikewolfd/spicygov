# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Compare CBO, Senate veto and Census county profiles with local Parquet. Also run
tests/profile-release/verify.mjs for whole-release inventory and reader compatibility.
"""
import argparse
from collections import Counter
from datetime import datetime
import hashlib
from itertools import groupby
import json
from pathlib import Path
import re
from urllib.parse import quote_plus

import duckdb


POLICY = Path(__file__).resolve().parents[2] / "lib/profile-table-policy.json"
# Freeze this batch independently. Neither a narrower policy nor extra columns
# in a newly hashed manifest should change which rows and fields we check.
BASE = ("source_record_id", "variable", "date", "vintage", "file_type", "value_raw", "unit",
        "category", "series_description")
DIMENSIONS = {
    "cbo_automatic_stabilizers": (),
    "cbo_economic_projections": ("estimate_type",),
    "cbo_historical_budget": (),
    "cbo_historical_economic": (),
    "cbo_long_term_budget": (),
    "cbo_long_term_economic": ("sex", "age_group"),
    "cbo_potential_gdp": (),
    "cbo_revenue_detail": ("estimate_type", "section", "variable_note", "source_file"),
    "cbo_tax_parameters": (),
    "cbo_ten_year_budget": (),
    "cbo_trust_fund": (),
}
ADMIN = "historical_veto_administrations"
SNAPSHOT = "historical_veto_snapshots"
CATEGORIES = ("regular_vetoes", "pocket_vetoes", "total_vetoes", "overridden_vetoes")
# Keep captures readable by lib/metadata.ts validDate. Python alone accepts
# other separators and normalizes invalid offset minutes.
OBSERVED_AT = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", re.ASCII
)
# The selected publication covers one capture, including its scope and exclusions.
SCOPE = ("Senate Summary of Bills Vetoed, 1789 to Present, as captured; rows are publisher administration "
         "spans, which may cover several terms. Current administration counts are provisional at observation "
         "time. Total = regular + pocket; overridden is a subset of regular. Disputed exclusions follow "
         "retained footnotes. No per-bill population, per-term subdivision, line-item cancellations or "
         "detail-document coverage is inferred.")
COUNTY = "census_acs_county_observations"
POPULATION = "population"
INCOME = "median_household_income"
SERIES = {POPULATION: ("persons", "B01003"), INCOME: ("USD; inflation-adjusted to vintage", "B19013")}
# These fields corroborate the displayed cells. Keep them out of profile objects.
COUNTY_EVIDENCE = dict.fromkeys(("dataset", "geography", "state_code", "county_code", "source_geo_id",
                                 "variable_metadata_json"), "VARCHAR") | {
    "estimate": "DECIMAL(38,6)", "margin_of_error": "DECIMAL(38,6)",
}
BATCH = {
    **{name: dict(family="cbo-data", fields=dict.fromkeys(BASE + extra, "VARCHAR"),
                  key=["source_record_id", "source_file"] if name == "cbo_revenue_detail" else ["source_record_id"])
       for name, extra in DIMENSIONS.items()},
    COUNTY: dict(family="census-acs", key=["vintage", "county_geoid", "measure"],
                 fields={"vintage": "INTEGER"} | dict.fromkeys((
                     "county_geoid", "measure", "name", "unit", "estimate_status", "margin_status",
                     "estimate_raw", "margin_raw", "estimate_annotation", "margin_annotation"), "VARCHAR")),
    ADMIN: dict(family="historical-vetoes", key=["snapshot_id", "president", "years_raw"],
                fields=dict.fromkeys(("snapshot_id", "president", "years_raw", "observed_at",
                                      "coinciding_congresses_raw", "administration_label_raw"), "VARCHAR")
                | dict.fromkeys(CATEGORIES, "BIGINT")),
    SNAPSHOT: dict(family="historical-vetoes", key=["snapshot_id"],
                   fields=dict.fromkeys(("snapshot_id", "observed_at", "title", "scope"), "VARCHAR")
                   | dict.fromkeys(("administration_rows", *CATEGORIES), "BIGINT")),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def decode(data):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Duplicate JSON field")
        return result

    return json.loads(data.decode("utf-8"), object_pairs_hook=unique)


def load(objects, digest):
    if not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("Invalid object digest")
    path = objects / f"{digest}.json"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 262144:
        raise ValueError(f"Missing or invalid object {digest}")
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError(f"Object digest mismatch {digest}")
    return decode(data), len(data)


def records(objects, digest, name, stats, prefix=""):
    node, size = load(objects, digest)
    stats["objects"] += 1
    stats["bytes"] += size
    if (node["version"], node["table"], node["prefix"]) != (2, name, prefix):
        raise ValueError(f"Wrong block for {name}/{prefix}")
    if node.keys() == {"version", "table", "prefix", "children"}:
        children = node["children"]
        labels = list(children)
        widths = {len(label) for label in labels}
        if (len(prefix) not in (0, 2) or not labels or labels != sorted(labels)
                or (widths != {2} and not (prefix and widths == {1}))
                or not all(re.fullmatch("[a-f0-9]+", label) for label in labels)):
            raise ValueError(f"Malformed directory for {name}")
        for label, child in children.items():
            yield from records(objects, child, name, stats, prefix + label)
        return
    if (node.keys() != {"version", "table", "prefix", "records"}
            or not isinstance(node["records"], list) or (prefix and not node["records"])):
        raise ValueError(f"Malformed leaf for {name}")
    last = b""
    for key, body in node["records"]:
        raw = key.encode()
        if raw <= last or not sha(raw).startswith(prefix):
            raise ValueError(f"Duplicate, unordered or misrouted key in {name}")
        last = raw
        yield key, body


# ECMAScript trim excludes U+0085 and includes U+FEFF. Reject ASCII controls
# anywhere in the ID, and preserve the original text when forming the key.
TRIM = (" \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"
        "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")


def usable(name, values):
    if name == COUNTY:
        values = tuple(str(v) if type(v) is int else v for v in values)
    if any(v is None or not v.strip(TRIM) or re.search(r"[\x00-\x1f\x7f]", v) for v in values):
        return False
    if sum(map(len, values)) <= 1000:
        return True
    filters = compact([{"column": k, "value": v} for k, v in zip(BATCH[name]["key"], values, strict=True)])
    query = quote_plus(filters, safe="*").replace("~", "%7E")
    return (all(len(v.encode("utf-16-le")) <= 4096 for v in values)
            and len(f"/?table={name}&where={query}&view=profile") <= 16384)


def county_observation(row):
    geoid, measure = row["county_geoid"], row["measure"]
    if (row["dataset"] != "acs/acs5" or row["vintage"] != 2024 or row["geography"] != "county"
            or not re.fullmatch("[0-9]{5}", geoid) or row["state_code"] != geoid[:2]
            or row["county_code"] != geoid[2:] or row["source_geo_id"] != "0500000US" + geoid
            or not (row["name"] or "").strip() or measure not in SERIES):
        raise ValueError(f"Unexpected ACS county or series for {geoid} {measure}")
    unit, group = SERIES[measure]
    metadata = decode((row["variable_metadata_json"] or "").encode())
    if (row["unit"] != unit or not isinstance(metadata, dict)
            or metadata.keys() != {group + "_001" + suffix for suffix in ("E", "EA", "M", "MA")}
            or any(v["group"] != group for v in metadata.values())):
        raise ValueError(f"Unexpected ACS unit or variables for {geoid} {measure}")

    # No other combinations are approved for this five-year vintage.
    status = (measure, row["estimate_status"], row["margin_status"])
    if status not in {(POPULATION, "numeric", "numeric"), (POPULATION, "numeric", "controlled_estimate"),
                      (INCOME, "numeric", "numeric"), (INCOME, "unavailable", "insufficient_observations")}:
        raise ValueError(f"Unexpected ACS status for {geoid} {status}")
    sentinels = {"controlled_estimate": ("-555555555", "*****"), "unavailable": ("-666666666", "-"),
                 "insufficient_observations": ("-222222222", "**")}
    for field, value in (("estimate", row["estimate"]), ("margin", row["margin_of_error"])):
        kind = row[field + "_status"]
        raw, annotation = row[field + "_raw"], row[field + "_annotation"]
        if kind == "numeric":
            valid = annotation is None and re.fullmatch("[0-9]+", raw or "") and int(raw) == value
        else:
            valid = value is None and (raw, annotation) == sentinels[kind]
        if not valid:
            raise ValueError(f"Invalid ACS {field} for {geoid} {measure}")
    return " ".join(status)


def veto_totals(name, fields, counts, expected):
    if not expected or (name == SNAPSHOT and len(expected) != 1):
        raise ValueError(f"Expected one snapshot and its administration spans in {name}")
    totals = dict.fromkeys(CATEGORIES, 0)
    totals["administration_rows"] = len(expected)
    for values in expected.values():
        row = dict(zip(fields, values, strict=True))
        for key in counts:
            value = row[key]
            if type(value) is not int or not 0 <= value < 2**53:
                raise ValueError(f"Invalid veto count {name}.{key}")
        for key in ("snapshot_id", "observed_at"):
            if totals.setdefault(key, row[key]) != row[key]:
                raise ValueError(f"Mixed veto observations in {name}")
        if (row["total_vetoes"] != row["regular_vetoes"] + row["pocket_vetoes"]
                or row["overridden_vetoes"] > row["regular_vetoes"]):
            raise ValueError(f"Invalid veto arithmetic in {name}")
        for key in CATEGORIES:
            totals[key] += row[key]
        if name == SNAPSHOT:
            if (row["title"] != "Vetoes, 1789 to Present" or row["scope"] != SCOPE
                    or not re.fullmatch(r"sha256:[0-9a-f]{64}", row["snapshot_id"])
                    or not OBSERVED_AT.fullmatch(row["observed_at"] or "")):
                raise ValueError("Unexpected veto snapshot or scope")
            datetime.fromisoformat(row["observed_at"])  # Validate calendar date and clock time.
            totals["administration_rows"] = row["administration_rows"]
    return totals


def stamp(path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def compare(db, table, spec, root, path, objects):
    name = table["id"]
    schema = BATCH[name]["fields"]
    keys = BATCH[name]["key"]
    fields = [*keys, *(k for k in schema if k not in keys)]
    integers = [k for k, kind in schema.items() if kind in ("INTEGER", "BIGINT")]
    evidence = COUNTY_EVIDENCE if name == COUNTY else {}
    required = schema | evidence
    veto = name in (ADMIN, SNAPSHOT)
    strict = "veto" if veto else "county" if name == COUNTY else None
    declared = {c["name"]: c["type"] for c in table["columns"]}
    if (spec != BATCH[name]
            or table["family"] != spec["family"] or table["recordIdentity"]["columns"] != spec["key"]
            or table["recordIdentity"]["basis"] != "declared_main_key"
            or len(declared) != len(table["columns"]) or not required.items() <= declared.items()):
        raise ValueError(f"Wrong key or public fields for {name}")

    member, = table["members"]
    source = dict(artifactDigest=table["artifactDigest"], **{k: member[k] for k in
                  ("url", "sha256", "etag", "byteSize", "rows")})
    prefix = f"generations/{table['family']}/{table['artifactDigest'][7:]}"
    member_count = table.get("memberCount", 1)
    if ("memberManifest" in table or type(member_count) is not int or member_count != 1
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", table["artifactDigest"]) or table["prefix"] != prefix
            or member["url"] != f"https://data.spicygov.ai/{prefix}/{name}.parquet"
            or not re.fullmatch(r'"[!#-~]+"', member["etag"]) or table.get("recordsAvailable", True) is not True
            or any(type(v) is not int for v in (table["rows"], member["rows"], table["bytes"], member["byteSize"],
                                                 root["sources"][name]["rows"], root["sources"][name]["byteSize"]))
            or root["sources"][name] != source or table["rows"] != member["rows"]
            or not table["bytes"] == member["byteSize"] == path.stat().st_size
            or any(c in str(path) for c in "*?[")):
        raise ValueError(f"Source selection mismatch for {name}")
    with path.open("rb") as stream:
        if member["sha256"] != "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest():
            raise ValueError(f"Parquet checksum mismatch for {name}")
    data = db.read_parquet(str(path), hive_partitioning=False, file_row_number=True)
    if not required.items() <= dict(zip(data.columns, map(str, data.types))).items():
        raise ValueError(f"Wrong Parquet field types for {name}")

    # Compare unique rows one table at a time. Sorting actual file rows by
    # native ID makes every duplicate visible before inspecting any output.
    columns = ", ".join((*fields, *evidence, "file_row_number"))
    order = ", ".join((*keys, "file_row_number"))
    rows = db.execute(f"SELECT {columns} FROM read_parquet(?, hive_partitioning=false, "
                      f"file_row_number=true) ORDER BY {order}", [str(path)])
    stats = dict(rows=0, distinct=0, prepared=0, duplicateRows=0, duplicateGroups=0, incomplete=0,
                 objects=0, bytes=0, sha256=member["sha256"], fields=fields)
    expected = {}
    counties = {}
    statuses = Counter()
    stream = (row for batch in iter(lambda: rows.fetchmany(1024), []) for row in batch)
    for values, group in groupby(stream, lambda row: row[:len(keys)]):
        first = next(group)
        second = next(group, None)
        count = 1 if second is None else 2 + sum(1 for _ in group)
        stats["rows"] += count
        if not usable(name, values):
            if strict:
                raise ValueError(f"Incomplete {strict} key in {name}")
            stats["incomplete"] += count
            continue
        stats["distinct"] += 1
        if second is not None:
            if strict:
                raise ValueError(f"Duplicate {strict} key in {name} at rows {first[-1]}, {second[-1]}")
            stats["duplicateRows"] += count
            stats["duplicateGroups"] += 1
            stats.setdefault("firstDuplicate", dict(value=values[0], positions=[first[-1], second[-1]], rows=count))
        else:
            if name == COUNTY:
                row = dict(zip((*fields, *evidence), first[:-1], strict=True))
                statuses[county_observation(row)] += 1
                counties.setdefault(row["county_geoid"], {})[row["measure"]] = row["name"]
            key = compact([f"number:{v}" if type(v) is int else "string:" + v for v in values])
            expected[key] = first[:len(fields)]
    if stats["rows"] != table["rows"]:
        raise ValueError(f"Parquet row count mismatch for {name}")
    if veto:
        stats["vetoTotals"] = veto_totals(name, fields, integers, expected)
    if name == COUNTY:
        if not counties or any(pair.keys() != SERIES.keys() or pair[POPULATION] != pair[INCOME]
                               for pair in counties.values()):
            raise ValueError("Expected matching ACS population and household income observations for each county")
        stats.update(counties=len(counties), statuses=dict(statuses))
    for key, body in records(objects, root["roots"][name], name, stats):
        if key not in expected:
            raise ValueError(f"Unexpected or ambiguous key {name} {key}")
        row = dict(zip(fields, expected.pop(key), strict=True))
        # Python equality alone accepts e.g. true or 1.0 for a published integer 1.
        if body != {"row": row, "counts": {}} or any(type(body["row"][k]) is not int for k in integers):
            raise ValueError(f"Public row mismatch {name} {key}")
        stats["prepared"] += 1
    if expected:
        raise ValueError(f"Missing {len(expected)} records for {name}, including {next(iter(expected))}")
    return stats


def reconcile(snapshot, folder, objects, manifest, policy_path=POLICY):
    policy = decode(policy_path.read_bytes())
    selected = snapshot.read_bytes()
    catalog = decode(selected)
    tables = {t["id"]: t for t in catalog["tables"]}
    root, _ = load(objects, manifest)
    if (root.keys() != {"version", "policy", "sources", "roots"}
            or root["version"] != 3 or root["policy"] != sha(compact(policy).encode())
            or len(tables) != len(catalog["tables"]) or tables.keys() != policy["tables"].keys()
            or root["sources"].keys() != tables.keys() or not tables.keys() <= root["roots"].keys()
            or {n for n, t in tables.items() if t["family"] == "cbo-data"} != DIMENSIONS.keys()
            or {n for n, t in tables.items() if t["family"] == "historical-vetoes"} != {ADMIN, SNAPSHOT}
            or COUNTY not in tables
            or tables[ADMIN]["artifactDigest"] != tables[SNAPSHOT]["artifactDigest"]
            or BATCH.keys() & policy["groups"].keys()
            or any(n.partition(".")[0] in BATCH for n in root["roots"].keys() - tables.keys())
            or any(j["parent"] in BATCH or j["child"] in BATCH for j in catalog["joins"] + policy["relations"])):
        raise ValueError("Manifest, policy or selected batch mismatch")
    paths = {name: folder / f"{name}.parquet" for name in BATCH}
    before = {name: stamp(path) for name, path in paths.items()}
    with duckdb.connect(config={"threads": 2, "memory_limit": "512MB"}) as db:
        # DuckDB 1.5.5 can still spill when this limit is supplied at connection time.
        db.execute("SET max_temp_directory_size = '0B'")
        stats = {name: compare(db, tables[name], policy["tables"][name], root, path, objects)
                 for name, path in paths.items()}
    if stats[ADMIN]["vetoTotals"] != stats[SNAPSHOT]["vetoTotals"]:
        raise ValueError("Administration observation, row count or category sums differ from the veto footer")
    if snapshot.read_bytes() != selected or any(before[n] != stamp(p) for n, p in paths.items()):
        raise ValueError("Selection changed during reconciliation")
    return dict(manifest=manifest, selectedSha256=sha(selected), stats=stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("snapshot", "input", "objects"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--manifest", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(reconcile(args.snapshot, args.input, args.objects, args.manifest), indent=2))
    except (ValueError, OSError, AttributeError, KeyError, TypeError, duckdb.Error) as exc:
        parser.error(str(exc))
