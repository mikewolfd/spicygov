"""Regenerate the offline Explorer fixture with PyArrow 21.0.0.

Run python3 -B tests/fixtures/build-lobbying-quarterly-parquet.py.
The two members contain the three retained JSON rows and five clearly marked
test-only rows for cutoff and sort edge cases. Node tests read the checked-in
Parquet files directly and do not require PyArrow or Python.
"""

import json
from datetime import date
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

FIXTURES = Path(__file__).resolve().parent
DEFINITIONS = FIXTURES.parent.parent / "content/coverage-definitions/regulation.json"
PROFILE = "lobbying_quarterly_profiles"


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
    members = [
        [
            retained[0],
            sort_row("test-only-high", "fourth_quarter", "9007199254740993.000001", "9000.000000"),
            retained[1],
            sort_row("test-only-negative", "second_quarter", "-9007199254740993.000001", "10000.000000"),
            cutoff_row(),
        ],
        [
            sort_row("test-only-tie", "fourth_quarter", "09000.000", "-0.01"),
            retained[2],
            sort_row("test-only-adjacent", "second_quarter", "9007199254740992.999999", "9007199254740993.000001"),
        ],
    ]
    for index, rows in enumerate(members):
        for row in rows:
            for column in ("period_start", "period_end"):
                if row.get(column):
                    row[column] = date.fromisoformat(row[column])
        pq.write_table(
            pa.Table.from_pylist(rows, schema=schema),
            FIXTURES / f"lobbying-quarterly-profiles-part{index}.parquet",
            compression="snappy",
        )


if __name__ == "__main__":
    main()
