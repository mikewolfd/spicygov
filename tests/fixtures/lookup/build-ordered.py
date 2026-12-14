#!/usr/bin/env python3
"""Generate tiny synthetic Parquet fixtures for ordered-lookup and key-index tests."""
import hashlib
import json
from pathlib import Path
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

OUT = Path(__file__).resolve().parent


def sha256_file(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def build_ordered_keys() -> None:
    # 4 row groups x 256 rows = 1,024 rows; sorted UTF-8 byte order; includes non-ASCII and one duplicate.
    rows = []
    for i in range(1020):
        rows.append((f"k-{i:04d}", f"val-{i}"))
    rows.append(("dup-key", "first-dup"))
    rows.append(("dup-key", "second-dup"))
    rows.append(("é-key", "accented"))
    rows.append(("😀-key", "emoji"))
    tbl = pa.table({"id": [r[0] for r in rows], "payload": [r[1] for r in rows]})
    tbl = tbl.take(pc.sort_indices(tbl, sort_keys=[("id", "ascending")], null_placement="at_end"))
    sorting = pq.SortingColumn.from_ordering(tbl.schema, [("id", "ascending")], null_placement="at_end")
    with pq.ParquetWriter(
        OUT / "ordered-keys.parquet",
        tbl.schema,
        compression="zstd",
        write_page_index=True,
        max_rows_per_page=64,
        sorting_columns=sorting,
        use_dictionary=False,
    ) as w:
        w.write_table(tbl, row_group_size=256)


def build_ordered_composite() -> None:
    # Constant leading column + sorted second column across 2 row groups.
    n = 512
    tbl = pa.table({
        "source_sha": ["sha-const"] * n,
        "line_num": pa.array(range(n), type=pa.int32()),
        "payload": [f"line-{i}" for i in range(n)],
    })
    sorting = pq.SortingColumn.from_ordering(
        tbl.schema, [("source_sha", "ascending"), ("line_num", "ascending")], null_placement="at_end"
    )
    with pq.ParquetWriter(
        OUT / "ordered-composite.parquet",
        tbl.schema,
        compression="zstd",
        write_page_index=True,
        max_rows_per_page=64,
        sorting_columns=sorting,
    ) as w:
        w.write_table(tbl, row_group_size=256)


def build_ordered_claim_no_stats() -> None:
    # Claims sorting_columns but omits statistics — browser must refuse the claim route.
    n = 512
    tbl = pa.table({"id": [f"k-{i:04d}" for i in range(n)], "payload": [f"v-{i}" for i in range(n)]})
    sorting = pq.SortingColumn.from_ordering(tbl.schema, [("id", "ascending")], null_placement="at_end")
    with pq.ParquetWriter(
        OUT / "ordered-claim-no-stats.parquet",
        tbl.schema,
        compression="zstd",
        write_statistics=False,
        write_page_index=False,
        sorting_columns=sorting,
    ) as w:
        w.write_table(tbl, row_group_size=256)


def build_ordered_long_key() -> None:
    # Contains a > 4 KiB key so PyArrow drops chunk min/max for that row group; verifies graceful fallback.
    ids = [f"k-{i:04d}" for i in range(255)] + ["z-" + ("x" * 5000)] + [f"m-{i:04d}" for i in range(256)]
    tbl = pa.table({"id": ids, "payload": [f"v-{i}" for i in range(len(ids))]})
    tbl = tbl.take(pc.sort_indices(tbl, sort_keys=[("id", "ascending")], null_placement="at_end"))
    sorting = pq.SortingColumn.from_ordering(tbl.schema, [("id", "ascending")], null_placement="at_end")
    with pq.ParquetWriter(
        OUT / "ordered-long-key.parquet",
        tbl.schema,
        compression="zstd",
        write_page_index=True,
        max_rows_per_page=64,
        sorting_columns=sorting,
    ) as w:
        w.write_table(tbl, row_group_size=256)


def build_multipart_with_key_index() -> None:
    # Two unsorted members in reverse/interleaved order (overlapping ranges) + one sorted key-locator index.
    # Includes a duplicate key ('cross-dup') appearing once in member 0 and once in member 1.
    m0_rows = [(f"rec-{999 - i:04d}", f"m0-row-{i}") for i in range(511)] + [("cross-dup", "m0-dup")]
    m1_rows = [(f"rec-{488 - i:04d}" if i < 489 else f"rec-extra-{i}", f"m1-row-{i}") for i in range(511)] + [("cross-dup", "m1-dup")]
    # Make sure member 0 and member 1 ranges overlap heavily and are unsorted internally.
    m0_rows[0], m0_rows[250] = ("rec-0001-hi", "m0-swap-0"), ("rec-9999-hi", "m0-swap-250")
    m1_rows[0], m1_rows[250] = ("rec-0002-hi", "m1-swap-0"), ("rec-9998-hi", "m1-swap-250")

    paths = [OUT / "unsorted-multipart-0.parquet", OUT / "unsorted-multipart-1.parquet"]
    members_meta = []
    all_ids, all_pos = [], []
    offset = 0
    for path, rows in zip(paths, [m0_rows, m1_rows]):
        tbl = pa.table({"id": [r[0] for r in rows], "payload": [r[1] for r in rows]})
        with pq.ParquetWriter(path, tbl.schema, compression="zstd", write_page_index=True) as w:
            w.write_table(tbl, row_group_size=256)
        members_meta.append({"sha256": sha256_file(path), "rows": len(rows), "byteSize": path.stat().st_size})
        all_ids.extend(r[0] for r in rows)
        all_pos.extend(range(offset, offset + len(rows)))
        offset += len(rows)

    idx_tbl = pa.table({"id": all_ids, "__row_pos": pa.array(all_pos, type=pa.int64())})
    idx_tbl = idx_tbl.take(pc.sort_indices(idx_tbl, sort_keys=[("id", "ascending")], null_placement="at_end"))
    sorting = pq.SortingColumn.from_ordering(idx_tbl.schema, [("id", "ascending")], null_placement="at_end")
    footer_meta = json.dumps({
        "version": 1,
        "table": "multipart-indexed",
        "identity": ["id"],
        "rows": offset,
        "null_keys": 0,
        "duplicate_keys": 1,
        "members": members_meta,
    }, separators=(",", ":")).encode()
    with pq.ParquetWriter(
        OUT / "unsorted-multipart.key_index.parquet",
        idx_tbl.schema,
        compression="zstd",
        write_page_index=True,
        max_rows_per_page=64,
        write_statistics=["id"],
        sorting_columns=sorting,
        use_dictionary=False,
    ) as w:
        w.add_key_value_metadata({b"spicy_regs.key_index.v1": footer_meta})
        w.write_table(idx_tbl, row_group_size=256)


if __name__ == "__main__":
    build_ordered_keys()
    build_ordered_composite()
    build_ordered_claim_no_stats()
    build_ordered_long_key()
    build_multipart_with_key_index()
    print("Wrote ordered lookup fixtures to", OUT)
