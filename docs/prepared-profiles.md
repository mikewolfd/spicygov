# Prepared profiles

This opt-in build puts a verified summary, related counts and dated records on the first screen of an Explorer profile. An ordinary build keeps the existing exact reader. A prepared member or bill supplies only the fields in [the public field list](../lib/prepared-fields.json). The drawer and expanded member and bill lists still use the original Parquet files.

## Build a local candidate for every member and bill

From a clean SpicyGov worktree with the usual Node dependencies installed, use a fresh working directory outside the checkout. The selector reads the public catalog and checks file versions with HEAD. The builder runs offline with Python 3.11 or later and DuckDB 2.0.1.

1. Run `node scripts/select-profile-inputs.mjs > "$WORK/selected.json"`. Review any warnings. The selection records file URLs, byte lengths, SHA-256 hashes, strong ETags, keys and joins.
2. Set `INPUT` to a directory containing the matching selected Parquet files named after their tables. Reuse verified local files or symlinks. The builder needs every source in the field list. Leave raw archives and publication files unchanged.
3. Run the following in the same shell. Keep the input directory, snapshot and build receipt outside the served tree.

```sh
python3 scripts/build-prepared-profiles.py --snapshot "$WORK/selected.json" \
  --input "$INPUT" --output "$WORK/objects" \
  --all \
  > "$WORK/receipt.json" &&
manifest=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).manifest' "$WORK/receipt.json") &&
VITE_PREPARED_PROFILES_SHA256="$manifest" npm run build &&
cp -R "$WORK/objects" dist/prepared-profiles &&
npm run preview
```

The version 2 builder checks every parent and child key across the selected
files. It reads sorted rows and retains one hash partition at a time. DuckDB
uses two threads, a 1 GiB database memory limit and private temporary space
beside the output. Allow additional memory for Python and space for temporary
sorts. The builder writes the descriptor last and renames the staged directory
when complete. If interrupted before the rename, leave any private staging
files out of the preview and restart with the same verified inputs.

To produce the smaller version 1 pilot, replace `--all` with
`--member E000295 --bill 119-s-4952`. Do not mix these modes.

The output directory must be new. Only the immutable JSON objects belong under `dist/prepared-profiles`. The build pins the manifest by SHA-256. Keep these pilot artifacts local. To disable the pilot, rebuild without the environment variable and omit the objects.

## What to verify

Search for a selected member ID and follow that same sponsor from a selected bill. Both should open one URL. The overview should use a manifest and a bounded path through the index, plus version checks against the contributing files. Compare the facts with View record. Follow a term and an action to check both parts of their keys. Check that `30-hr-260½` and `30-hr-260` open distinct records. Remove a block in a disposable copy to verify fallback to exact lookup.

The builder checks source sizes, hashes, schema, record counts, key uniqueness and reverse joins. It selects up to three rows per section, ordered by date descending with the record key breaking ties. Counts cover matching rows in the selected publication. Zero published action rows can coexist with a latest action date reported by the bill itself. The site keeps source coverage and earlier-publication warnings visible.

The browser rejects invalid hashes, changed files, missing keys and unqualified relationships. A failed or timed-out overview falls back to exact lookup. Stop cancels the request. After a hit, opening an expanded section keeps its checked file version and requests a catalog reload if the file changes.

Version 1 accepts selected ASCII keys. Version 2 includes historical bill IDs containing fractions. Each decoded object is capped at 256 KiB. A larger rollout needs a measured directory size, hosting limits and a decision on release ownership. No production workflow selects or ships this pilot.

Run `python3 -B tests/test_prepared_profiles.py` for the producer and `npm test` for browser reader and component checks.

## Version 2 lookup

The offline Python producer in `scripts/profile_blocks.py` and the reader in
`lib/profile-blocks.ts` implement one table index. The selector is a SHA-256 digest of the manifest.
It pins the table roots and source versions. The `member-bill-1` policy fixes
the builder format, approved fields and key order in `lib/prepared-fields.json`,
the exact reverse joins and the preview ordering above. Change this identifier
on both sides if the policy changes. Keep the application switch off until the
whole generated set has been independently checked against the selected files.

- Use the declared key order and literal strings. Each component uses the same
  typed equality as `filterKey`. Encode the resulting array as compact UTF-8
  JSON. Preserve text exactly, including the fraction in `30-hr-260½`.
- The root digest identifies one block. The first directory routes by the first
  byte of the key's SHA-256 digest. Partitions over 128 KiB split again using
  one more hex digit, or two digits if needed to fit. The application reads
  at most four objects including the manifest and checks the complete key
  in the leaf. A block is limited to 256 KiB decoded.
- For reproducible hashes the producer emits compact JSON with recursively
  sorted payload fields. Readers verify the digest of the original bytes,
  the directory format, the block header, the prefix and strict key order.
  Whitespace inside a leaf payload and the order of its object fields have
  no meaning to the reader. It validates JSON safety and leaves application
  field checks to the caller.
- Callers must bound the response while reading, pin the trusted root to the
  selected table and all its dependencies, and verify public fields before
  displaying a result. An undefined result provides no evidence of absence.
  Respect cancellation and use exact lookup for unresolved requests.

Run `python3 -B tests/test_profile_blocks.py` and
`node --test tests/profile-blocks*.test.mjs` from the project root.
The integration test passes Python-generated blocks through the browser
bundle under Node.

## Prepare individual records and lists for other tables

Version 3 adds an independent local switch for the [table policy](../lib/profile-table-policy.json).
The policy names the approved fields, key order, groups and committee relationships.
Both switches default to off. The member and bill switch continues to use its own files.

Use the same tools and a separate working directory. Review the selected files and
match them to local Parquet inputs as described above. Keep the selection and
receipt private. Serve only the generated objects under the indicated path.

```sh
node scripts/profile_tables/select.mjs > "$WORK/tables.json" &&
python3 -B scripts/profile_tables/generate.py --snapshot "$WORK/tables.json" \
  --input "$INPUT" --output "$WORK/table-objects" > "$WORK/tables-receipt.json" &&
manifest=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).manifest' "$WORK/tables-receipt.json") &&
python3 -B scripts/profile_batches/reconcile.py --snapshot "$WORK/tables.json" \
  --input "$INPUT" --objects "$WORK/table-objects" --manifest "$manifest" &&
node tests/profile-release/verify.mjs "$manifest" "$WORK/tables.json" "$WORK/table-objects" &&
VITE_PREPARED_TABLES_SHA256="$manifest" npm run build &&
cp -R "$WORK/table-objects" dist/prepared-tables &&
npm run preview
```

Use a new output directory for each run. The builder requires a single verified
file per table and checks the approved relationships. The manifest ties the
version 2 block indexes to the exact policy and file versions. Changing the
policy requires rebuilding the objects and the app. Rebuild with the variable
unset to return to ordinary lookup.

Check individual keys, grouped results and linked rows against the selected files
before using a candidate. The private receipt separates unique complete records,
duplicates and incomplete keys. Counts include every matching row in publication
order. Committee lists cover only uniquely identified committees. Candidate
history groups by candidate ID. Registrations group by unique entity identifier.
A registration without an electronic funds transfer indicator has its own
profile. Supplying only the entity identifier still opens the group.

### Exact key values

[Key rules](../lib/profile-key-rules.json) list the only fields that may
use an explicit null, empty string or embedded unit separator. Preserve the
declared column order. A null filter uses `value: ""` and `isNull: true`,
encoded as `null:v1` in the prepared key. An empty string uses `string:`.
The text `null` uses `string:null`. A missing filter never stands for a null.
Encode unit separators in JSON as `\u001f` and URL-encode the resulting JSON.
The table policy digest and affected version 6 manifests bind key encoding
version 1. Rebuild affected indexes and the reader together. See
[shared examples](../tests/profile-key-vectors.json).

Use **View record** for the full source row. A missing or damaged page restarts
the ordinary reader from the beginning. A detected version change after a hit
requires a catalog reload. An empty index alone cannot establish a missing record.
Test the build with `python3 -B tests/test_profile_tables.py` and `npm test`.

### Check Congressional Budget Office observations

The selected budget and economic series use the published `source_record_id`.
The overview shows the source text in `value_raw`, with its unit, observation
period and data vintage. Keep `file_type` visible to distinguish fiscal and
calendar years or rates and levels. The publication date describes the dataset
release and can differ from the vintage of the estimate.

Before the app builds, `reconcile.py` compares each selected observation
with the prepared records, including the text of each value and the fields
allowed by the policy. The release verifier then checks all indexes in
the manifest. Run the Python tests with
`python3 -B -m unittest discover -s tests -p 'test_*profile*.py'` from the project root.

Check a conflicting revenue ID through ordinary lookup as well. Different
source files can assign the same ID to different observations. Keep `source_file`
in both the revenue detail and distribution snapshot keys. For old links
without the filename, check uniqueness against the selected source and
report ambiguity when the old key identifies multiple observations.

### Check the Senate veto summary

Keep each administration’s snapshot ID, president and original years together.
For example, open both Grover Cleveland spans in **Find by ID** and check that
their URLs and **View record** links identify different rows. Preserve shortened
year labels. The observation date tells readers how current the counts are.
The last year in a span can still be in the future.

The source check requires the selected Senate summary and its administration
rows to share the same observation and publication. It compares each count with
the source and sums every category against the footer. Add regular and pocket
vetoes to get the total. Overrides are already included in regular vetoes.
Check disputed cases in the snapshot footnotes. A change to the Senate title
or scope requires review before accepting a new snapshot.

### Check county survey estimates

In **Find by ID**, select the Census American Community Survey county table.
Use the five-year period’s final year, the five-digit county ID, and either
`population` or `median_household_income`. For example, enter `2024`, `01001`
and `population` for Autauga County, Alabama. Check that changing the measure
preserves the leading zero and opens a different URL.

Keep the estimate and its 90% margin of error together. Check their separate
statuses before reading either number. A controlled estimate can have no
reported margin. An unavailable estimate can have too few observations for a
margin. Neither case establishes a zero. **View record** retains the source
codes and annotations. Income uses dollars adjusted to the survey vintage.

## Size a candidate before expanding coverage

The version 3 builder and the estimator share a 64 MiB limit for DuckDB
temporary files. The builder sets this limit after connecting so DuckDB
enforces it. The independent row check disables temporary writes by DuckDB.
If a sort exceeds its budget, keep the previous selection and resize the
batch before rebuilding. The estimate includes temporary space, both output
sets, staged inputs and a 25% margin. Allow separately for app previews.


Run the following from the SpicyGov root with Node dependencies, Python 3.11+
and PyArrow installed. Use a private working directory. Start with a saved
`loadCollection()` result, such as the `catalog.json` from an existing column
audit. Check its selection date and warnings. The inventory uses both listed
bytes and row count to flag larger tables. The browser has separate memory
limits for its key map.

```sh
node scripts/profile_batches/inventory.mjs "$WORK/catalog.json" > "$WORK/inventory.json"
python3 -B scripts/profile_batches/sample.py --inventory "$WORK/inventory.json" \
  --local "$WORK/local.json" > "$WORK/samples.json"
python3 -B scripts/profile_batches/estimate.py --inventory "$WORK/inventory.json" \
  --samples "$WORK/samples.json" > "$WORK/estimate.json"
```

Use a JSON object in `local.json` mapping each selected `sha256:<hex>` file
digest to its retained local path. The sampler hashes the file before use.
After checking local holdings, add `--allow-ranges` for missing files to read
bounded portions of public Parquet files. This checks file versions, byte
ranges and the selected footer. Only full-file hashing verifies every byte.
Use an external process and disk monitor. The decoded batch limit applies
after Arrow has allocated memory.

The sampler reads five keys from a low-cost row group per large table. It
reports a nonzero exit on any missing sample. Retain the error log. For a
specific refusal, retry with `--table TABLE` after reviewing the cause. A large
footer can require a higher `--file-mib` budget. Combine successful samples
once per table from the same inventory. Review incomplete keys separately.
Keep the sample files private.

The default scenario adds 128 hypothetical bytes for display fields to each
serialized key and key row. Use `--extra-bytes` to explore another width.
The estimate assumes the widest sampled entry for every source row. Check
actual uniqueness, payload tails, skew, list sizes, scratch use and delivery
costs before sizing a build. A failed uniform capacity check requires a
smaller verified population, smaller rows or a different directory layout.
No scenario authorizes a release. Keep multipart tables on ordinary lookup
until the release owner can verify the entire ordered file set, including
access changes and empty files, within the browser budget.

## Rehearse selection and rollback locally

For a change to the field policy, verify each manifest separately with its
matching code and selection. Keep the prior app and objects together. Test
rollback by opening a previously supported ID and an ID added by the new
app. The prior app should still resolve the added ID through ordinary lookup.

When both versions use the same policy, use two independently pinned
version 3 manifest digests and their matching private selections. Give
each version its own object directory containing
only reachable files. Verify row and page parity against the source files
independently. The verifier checks internal consistency and cannot establish
that the builder used the correct source values or preserved their order.

```sh
node tests/profile-release/verify.mjs \
  "$OLD_DIGEST" "$OLD/selected.json" "$OLD/objects" \
  "$NEW_DIGEST" "$NEW/selected.json" "$NEW/objects"
node --test tests/profile-release.test.mjs
```

The command checks object hashes, sizes, routing, source declarations,
approved fields, counts and links. It exercises a switch and rollback with an
in-memory selector. The tests simulate competing writers, lost acknowledgements,
revoked access and damaged or stale inputs. Reading the active revision must
remain possible when the selected data is unavailable. A rollback also needs
a verified target. Disable prepared reads if neither version qualifies.
These checks make no remote writes and provide no evidence of hosted cache
behavior or current access. Keep the trusted digest and source checks separate
from the files being evaluated.

## Local Parquet comparison

Use this optional step only after verifying the existing JSON build against its
selected sources. It takes the complete version 2 or 3 object directory and its
independently pinned manifest. The conversion keeps the selected fields, source
versions and related pages. It produces version 4 for members and bills or
version 5 for the other tables. The ordinary build and existing JSON pins still
work. The release selector above does not publish these versions.

With PyArrow 23.0.0, set `WORK` to the original build directory and `manifest`
to its verified SHA-256 digest. Set `OBJECTS="$WORK/objects"` for version 2
or `OBJECTS="$WORK/table-objects"` for version 3. Use a new output directory. Run all
three checks before using the candidate.

```sh
python3 -B scripts/profile_parquet/build.py --objects "$OBJECTS" \
  --manifest "$manifest" --output "$WORK/packed" > "$WORK/packed.json" &&
packed=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).manifest' "$WORK/packed.json") &&
python3 -B scripts/profile_parquet/verify.py --objects "$OBJECTS" \
  --manifest "$manifest" --candidate "$packed" --output "$WORK/packed" &&
node tests/profile-release/check-parquet.mjs "$packed" "$WORK/packed"
```

The writer sorts each index by its exact UTF-8 key and writes two required
string columns, `key` and `payload`, with Zstandard level 6. The payload holds
the existing compact JSON, including nested sections. The Python verifier
checks every key and payload against the original, including empty indexes.
The last command requests the first key of every group through the browser
decoder with simulated local range responses. This exercises whole-group
decoding and footer checks such as the declared compressed group size.

Use the new digest in the corresponding build variable and copy only the
packed objects to the matching directory after building.

| Original | Build variable | Directory |
| --- | --- | --- |
| Version 2 | `VITE_PREPARED_PROFILES_SHA256` | `dist/prepared-profiles` |
| Version 3 | `VITE_PREPARED_TABLES_SHA256` | `dist/prepared-tables` |

The browser reads a manifest and one or two JSON directory objects. It then
requests the footer and one row group in parallel and checks both SHA-256
hashes. Each JSON object and each range has a 256 KiB limit. Enable gzip for
JSON and serve Parquet unchanged with HTTP 206 and exact `Content-Range`
headers. Test the actual server separately. A missing or invalid range
before a hit sends the browser back to ordinary lookup. To roll back,
rebuild with the previous JSON digests and matching object directories.

## Additional tables with single or multipart sources

The version 6 index covers the tables in [the public field list](../lib/profile-index-fields.json).
Each entry fixes the complete ordered key and the other fields permitted in the
overview. The browser loads this list only when the additional index is enabled.
The selected columns supply the title, short facts and scalar links. A value
longer than 220 UTF-16 units stays in the original record. Large text, arrays
and other fields remain under View record. Use the existing related lists for
child records. This index supplies no new counts or claims of absence.

### Build and verify locally

Use Python 3.11 or later with DuckDB 2.0.1 and PyArrow 23.0.0. Start in the
SpicyGov checkout with its Node dependencies installed. Set `WORK` to a new
private directory outside the served site. The selection command reads the
catalog and checks file sizes and strong ETags. Inspect warnings and retain
the selection with the build receipts.

```sh
node scripts/profile_index/select.mjs "$WORK" &&
mkdir "$WORK/paths"
```

For every `$WORK/manifests/<table>.json`, supply a matching
`$WORK/paths/<table>.json` containing the ordered JSON array of absolute local
Parquet paths, one for each selected member. Reuse retained public files.
The batch command checks their lengths and SHA-256 digests before building,
then compares every key and payload with a separate DuckDB query. Duplicate
groups lose all their candidates. Invalid keys and duplicate rows are
accounted for separately in the private verification receipts. An empty table
has an empty directory. Neither a refused row nor an empty directory can
prove that a record is absent.

```sh
python3 -B scripts/profile_index/batch.py --work "$WORK" --jobs 2 &&
python3 -B scripts/profile_index/assemble.py --work "$WORK" --output "$WORK/objects" \
  > "$WORK/receipt.json"
```

To control resources, pass table names after the batch options and run the
assembly once all tables have verified. Each worker has its own DuckDB limits.
For a large table use one worker and set `PROFILE_INDEX_MEMORY_LIMIT`,
`PROFILE_INDEX_THREADS`, `PROFILE_INDEX_TEMP_DIRECTORY` and
`PROFILE_INDEX_TEMP_LIMIT` for the machine. Set `PROFILE_INDEX_PARTITIONS`
to a positive integer up to 256 to trade extra source scans for smaller sorts.
For example, the FEC source records build used six partitions with an 8 GiB
DuckDB memory limit and three threads. Partitioning may change file hashes.
A failed table needs a fresh output location. Keep partial runs private.

The lower-level build and verification commands also accept independently
authenticated, row-preserving Parquet files containing only the selected
columns. The caller must verify the original bytes and preserve member order.
Use only trusted local selections and verification receipts for assembly.
The assembler rechecks the policy, hashes, row totals and reachable files,
then hard-links the immutable objects on the same filesystem. Never edit
linked files in place.

### Use in the app

Set `VITE_PREPARED_INDEX_SHA256` to the receipt's manifest digest when building.
Place the contents of `$WORK/objects` in `dist/prepared-tables/` alongside the
version 5 objects. Keep the existing members and bills variable and directory.
Omitting the new variable disables this index independently. Serve the JSON
and Parquet files as described above. Directory nodes can have up to three
levels above a file descriptor. The browser checks every source member,
including empty members, with at most eight concurrent HEAD requests.
A failed check, miss or timeout returns to ordinary lookup. Related scans
retain the versions checked for the overview. No hosted workflow selects
this local index.

### Check combined coverage before using the local build

The table generator and version 6 assembler stop on invalid or ambiguous
record keys. Inspect the failing table and the private verification receipts.
Preserve all rows that share an ambiguous key until the identity is resolved.

After staging the three verified Parquet indexes, run the combined check.
Use the same selected collection for inventory and the browser. Set
`MEMBERS_CHECK` and `TABLES_CHECK` to the JSON outputs from
`scripts/profile_parquet/verify.py` for versions 4 and 5. Set `BLOCKS` to
the JSON receipt from `scripts/profile_tables/generate.py`. Use `WORK` for
the version 6 selection and `SITE` for the built directory containing
`prepared-profiles` and `prepared-tables`.

```sh
node scripts/profile_batches/inventory.mjs "$WORK/current.json" > "$WORK/inventory.json" &&
python3 -B scripts/profile_index/coverage.py --inventory "$WORK/inventory.json" \
  --site "$SITE" --members "$MEMBERS_CHECK" --tables "$TABLES_CHECK" \
  --blocks "$BLOCKS" --index "$WORK/receipt.json" --verified "$WORK/verified" \
  > "$WORK/coverage.json"
```

The check hashes staged files, compares the catalog and ordered keys with the
verified selection, and accounts for each eligible source row once. Any
exclusion, missing verification, catalog warning or mismatched file fails
the command. Verified empty tables, supporting tables and unavailable tables
have separate outcomes. Use the exit status before consuming the report.

### Publish with the retained site

The production selection in `content/profile-release.json` pins the three
root digests. Run `node scripts/build-profile-assets.mjs` for the UI portion
of a retained release. The build enables `VITE_PREPARED_REMOTE=true`, which
resolves both profile directories at `https://data.spicygov.ai/`. Other
builds continue to read local objects by default.

Before deploying the site, stage the verified JSON and Parquet objects under
their digest filenames in the matching R2 directories. Use create-only writes
and check any existing content. Verify the public response hashes, range
requests and source versions. Keep all previous roots and their objects
available for rollback. Use the retained Pages process in the
[release runbook](release-runbook.md) to carry forward the reviewed coverage
and catalog bytes. A metadata update can change keys independently of a
published file, so check the live Explorer key order for every indexed table.

## Optional scorecard results

A member’s Scorecards section can show the publisher’s grades directly. Bills
and votes can name the items that cite them and quote the publisher’s position
on each item. Each member, bill and vote file holds that subject’s complete
resolved list, so the section opens without scanning the link tables. Links to
an older snapshot of their edition stay listed as stale, without results. A
subject missing from a current manifest has no resolved links. Each edition
carries the Congress it covers and how that was decided: a Congress the
publisher states, or an edition year that no stated span or period
contradicts. The page groups the list by Congress, newest first. If the
supplement is stale or unavailable, the reader scans the links in pages of
ten. The member and bill overviews do not need it.

Use DuckDB 2.0.1 with a saved explorer catalog and its checksum-matched local
Parquet files. Set WORK to a new private staging directory. The input directory
can use table names or SHA-256 filenames. Keep the catalog and inputs outside
the served tree. Review the build counts before selecting a manifest: editions placed by the
publisher, by edition year and unplaced, and results and stale links per kind.
The build refuses to finish unless every resolved link appears exactly once.

```sh
python3 -B scripts/profile_index/scorecard_results.py "$WORK/current.json" "$INPUT" \
  --output "$WORK/scorecard-results" > "$WORK/scorecard-pin.json"
python3 -B -m unittest discover -s tests -p test_profile_scorecard_results.py
node --test tests/profile-scorecard-results.test.mjs
```

For a fresh local UI build, set the root hash and include the generated
directory on the same origin. Preserve the existing profile and catalog
packaging steps. The files are immutable by digest and suitable for HTTP
compression. Do not include the raw inputs or select only part of the output.

```sh
pin=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).sha256' "$WORK/scorecard-pin.json") &&
VITE_SCORECARD_RELEASE="$pin" node scripts/build-profile-assets.mjs &&
test ! -e dist/scorecard-results &&
cp -R "$WORK/scorecard-results" dist/
```

Verify a zero, a missing rating, a publisher qualification and a scored action
against the original edition. A matching scorecard ID alone cannot identify
a person or verify the edition. The reader checks the configured manifest,
current source checksums and selected file digest. A stale or unavailable
supplement leaves the original evidence accessible. Omit VITE_SCORECARD_RELEASE
and rebuild to disable the supplement. No exact profile key or existing
profile index changes.

## Optional dashboard lists and facts

The dashboard uses two independent manifests. A list contains ordered pages for
a selected parent or the details for one roll call. A facts lookup uses the
complete identity of a single record. Keep both sets of immutable objects under
`prepared-tables/` alongside the existing exact indexes.

Use the Python environment specified in `scripts/profile_context/build.py`.
Select a single publication, resolve its member manifests, and keep the following
inputs in a private work directory.

- `current.json` contains the selected Explorer catalog with ordered members,
  column types and declared record identities.
- `paths.json` maps each contributing table ID to its ordered local Parquet
  paths. Use the full files named in the catalog. The builders verify their
  lengths, checksums and row counts.
- `lists.json` has `paths` and `sources` entries keyed by the table names in
  `scripts/profile_lists/build.py` under `SOURCES`. Each path is a single local
  filename. Each source has `artifactDigest`, `url`, `sha256`, `byteSize`, `rows`
  and the strong `etag` from that file. Use the catalog's original digest
  strings including their prefixes. Verify each ETag with a HEAD request.

Use fresh output directories. The final output line of each command contains
the manifest SHA-256 and row accounting. Keep logs outside the served tree.

```sh
python3 -B scripts/profile_lists/build.py "$WORK/lists.json" "$WORK/lists" > "$WORK/lists.log"
python3 -B scripts/profile_context/build.py "$WORK/current.json" "$WORK/paths.json" \
  "$WORK/facts" --with-fields > "$WORK/facts.log"
```

Set `VITE_DASHBOARD_LISTS` and `VITE_DASHBOARD_FACTS` to the respective
`sha256` values when building the UI. The list builder's `--sample` mode
produces a distinct policy that the UI refuses. Keep the calendar fixture,
scorecard release and base profile indexes aligned with the selected sources.
A changed court caption policy requires a refreshed opinion cluster index.

Check a known empty list, a withdrawn cosponsorship, a nomination without a
bill, a disputed measure, and a page boundary with tied dates. Open an exact
vote from the second page, return and reload. Compare a publisher mark with
the official position and confirm both retain their own labels. Confirm the
same election worksheet ID cannot attach another person's candidate history.
The full source record remains available when context cannot be verified.

To disable either supplement, omit its environment variable and rebuild.
The list fallback starts from the first row of the selected publication.
It cannot resume a prepared page number as a physical offset. A confirmed
version change requires a catalog reload.
