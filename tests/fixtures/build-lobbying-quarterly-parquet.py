"""Regenerate the offline Explorer and reader fixtures with PyArrow 21.0.0.

Run python3 -B tests/fixtures/build-lobbying-quarterly-parquet.py.
The single-file publication and the two multipart reader members contain the
same eight profiles. A small filings archive backs the single-file cutoff
example. The raw integer fixture exercises a changed quarterly schema.
"""

import hashlib
import json
from datetime import date
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

FIXTURES = Path(__file__).resolve().parent
DEFINITIONS = FIXTURES.parent.parent / "content/coverage-definitions/regulation.json"
PROFILE = "lobbying_quarterly_profiles"
ARCHIVE_LOGICAL_ID = "urn:test:lobbying-filings:cutoff"


def sha256(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def write_fixture(name, table):
    path = FIXTURES / f"{name}.parquet"
    pq.write_table(table, path, compression="snappy")
    return path


def sort_row(key, quarter, income, expenses=None):
    return {
        "profile_id": key,
        "client_name": "Test-only client",
        "filing_year": 2025,
        "filing_period": quarter,
        "income": income,
        "expenses": expenses,
    }


def cutoff_row():
    selected = "test-only-original"
    excluded = "test-only-late-amendment"
    return {
        **sort_row("test-only-cutoff", "third_quarter", "9000.000000"),
        "registrant_name": "Test-only registrant",
        "period_start": "2025-07-01",
        "period_end": "2025-09-30",
        "selection_status": "selected",
        "selection_reason": "unique_original",
        "selected_filing_uuid": selected,
        "selected_filing_type": "Q3",
        "income_status": "reported_estimate",
        "expenses_status": "source_null",
        "cutoff": "2026-11-13T00:00:00Z",
        "coverage_status": "incomplete_retained_population",
        "amount_basis": "reported_estimate_usd",
        "selection_policy": "lda-quarterly-selection/1",
        "filing_count": 2,
        "amendment_count": 0,
        "excluded_filing_uuids_json": json.dumps([excluded]),
        "witnesses_json": json.dumps([
            {"filing_uuid": selected, "filing_type": "Q3", "dt_posted": "2025-10-20T00:00:00Z",
             "income": "9000.000000"},
            {"filing_uuid": excluded, "filing_type": "3A", "dt_posted": "2026-11-14T00:00:00Z",
             "income": "11000.000000"},
        ]),
    }


def main():
    definition = json.loads(DEFINITIONS.read_text())["tables"][PROFILE]
    types = {"VARCHAR": pa.string(), "INTEGER": pa.int32(), "DATE": pa.date32()}
    schema = pa.schema([(name, types[type_name]) for name, type_name in definition["schema"]])
    retained = json.loads((FIXTURES / "lobbying-quarterly-profiles.json").read_text())["rows"]
    cutoff = cutoff_row()
    members = [
        [
            retained[0],
            sort_row("test-only-high", "fourth_quarter", "9007199254740993.000001", "9000.000000"),
            retained[1],
            sort_row("test-only-negative", "second_quarter", "-9007199254740993.000001", "10000.000000"),
            cutoff,
        ],
        [
            sort_row("test-only-tie", "fourth_quarter", "09000.000", "-0.01"),
            retained[2],
            sort_row("test-only-adjacent", "second_quarter", "9007199254740992.999999", "9007199254740993.000001"),
        ],
    ]
    profiles = [row for member in members for row in member]
    for row in profiles:
        for column in ("period_start", "period_end"):
            if row.get(column):
                row[column] = date.fromisoformat(row[column])

    for index, rows in enumerate(members):
        write_fixture(f"lobbying-quarterly-profiles-part{index}", pa.Table.from_pylist(rows, schema=schema))

    witnesses = json.loads(cutoff["witnesses_json"])
    archive = write_fixture("lobbying-filings-cutoff", pa.table({
        "filing_uuid": [witness["filing_uuid"] for witness in witnesses],
    }))
    cutoff["source_table_generation"] = sha256(ARCHIVE_LOGICAL_ID.encode())
    cutoff["source_table_sha256"] = sha256(archive.read_bytes())
    write_fixture("lobbying-quarterly-profiles", pa.Table.from_pylist(profiles, schema=schema))
    write_fixture("lobbying-quarterly-integer-income", pa.table({"income": pa.array([10, 2], type=pa.int32())}))


if __name__ == "__main__":
    main()
