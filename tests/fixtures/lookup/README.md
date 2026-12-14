These tiny synthetic Parquet files exercise the existing bounded reader, not
publisher evidence. `groups` contains IDs `a,b,needle,m,x,z,zz,zzz` in two-row
groups; `late-duplicate` contains `a,b,needle,m`; `no-statistics` contains the
same rows as `groups` with statistics disabled. `empty` has the same schema
and no rows. Both columns (`id`, `literal`) are strings; `literal` is `row:N`.
PyArrow wrote them without compression using `row_group_size=2`.

They distinguish conservative candidate budgets from physical cursor positions,
including absent statistics, a duplicate in a later member and trailing empty
member validation. No large-table or source fixture is required.

`build-ordered.py` generates the ordered-lookup and key-index fixtures using PyArrow:
- `ordered-keys.parquet`: 1,024 rows across 4 row groups sorted in UTF-8 byte order (including non-ASCII `é-key`/`😀-key` and duplicate `dup-key`) with page indexes and `sorting_columns`.
- `ordered-composite.parquet`: 512 rows across 2 row groups with a constant leading column (`source_sha`) and sorted `line_num`.
- `ordered-claim-no-stats.parquet`: declares `sorting_columns` without statistics (must not bypass key map).
- `ordered-long-key.parquet`: includes a > 4 KiB key whose row-group statistics are dropped by PyArrow.
- `unsorted-multipart-0.parquet`, `unsorted-multipart-1.parquet`, `unsorted-multipart.key_index.parquet`: two overlapping unsorted members plus a sorted key-locator Parquet index bound to both members' SHA-256 digests (including cross-member duplicate `cross-dup`).
