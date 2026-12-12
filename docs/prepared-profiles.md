# Prepared member and bill profiles

This opt-in pilot puts a verified summary, related counts and dated records on the first screen of an Explorer profile. An ordinary build keeps the existing exact reader. A prepared hit supplies only the fields in [the public field list](../lib/prepared-fields.json). The drawer and full lists still use the original Parquet files.

## Build a local candidate

From a clean SpicyGov worktree with the usual Node dependencies installed, use a fresh working directory outside the checkout. The selector reads the public catalog and checks file versions with HEAD. The builder runs offline with Python 3.11 or later and DuckDB 1.5.5.

1. Run `node scripts/select-profile-inputs.mjs > "$WORK/selected.json"`. Review any warnings. The selection records file URLs, byte lengths, SHA-256 hashes, strong ETags, keys and joins.
2. Set `INPUT` to a directory containing the matching selected Parquet files named after their tables. Reuse verified local files or symlinks. The builder needs every source in the field list. Leave raw archives and publication files unchanged.
3. Run the following in the same shell. Keep the input directory, snapshot and build receipt outside the served tree.

```sh
python3 scripts/build-prepared-profiles.py --snapshot "$WORK/selected.json" \
  --input "$INPUT" --output "$WORK/objects" \
  --member E000295 --member A000001 --bill 119-s-4952 --bill 119-s-3727 \
  > "$WORK/receipt.json" &&
manifest=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).manifest' "$WORK/receipt.json") &&
VITE_PREPARED_PROFILES_SHA256="$manifest" npm run build &&
cp -R "$WORK/objects" dist/prepared-profiles &&
npm run preview
```

The output directory must be new. Only the immutable JSON objects belong under `dist/prepared-profiles`. The build pins the manifest by SHA-256. Keep these pilot artifacts local. To disable the pilot, rebuild without the environment variable and omit the objects.

## What to verify

Search for a selected member ID and follow that same sponsor from a selected bill. Both should open one URL. The overview should use a manifest and one key range, plus version checks against the contributing files. Compare the facts with View record. Follow a term and an action to check both parts of their keys. Try an unselected ID and confirm that the usual exact lookup still works.

The builder checks source sizes, hashes, schema, record counts, key uniqueness and reverse joins. It selects up to three rows per section, ordered by date descending with the record key breaking ties. Counts cover matching rows in the selected publication. Zero published action rows can coexist with a latest action date reported by the bill itself. The site keeps source coverage and earlier-publication warnings visible.

The browser rejects invalid hashes, changed files, missing keys and unqualified relationships. A failed or timed-out overview falls back to exact lookup. Stop cancels the request. After a hit, opening an expanded section keeps its checked file version and requests a catalog reload if the file changes.

The pilot accepts explicit ASCII member and bill keys. Other keys keep the ordinary reader, including historical IDs containing fractions. Each decoded object is capped at 256 KiB. A larger rollout needs a measured directory size, hosting limits and a decision on release ownership. No production workflow selects or ships this pilot.

Run `python3 -B tests/test_prepared_profiles.py` for the producer and `npm test` for browser reader and component checks.

## Version 2 block format under test

The offline Python producer in `scripts/profile_blocks.py` and the reader in
`lib/profile-blocks.ts` implement one table index. The application still reads
the version 1 pilot described above. A version 2 root alone cannot establish
which publication is current, whether a table is complete or whether its
fields are public.

- Use the declared key order and literal strings. Each component uses the same
  typed equality as `filterKey`. Encode the resulting array as compact UTF-8
  JSON. Preserve text exactly, including the fraction in `30-hr-260½`.
- The root digest identifies one block. A directory routes by the next byte
  of the key's SHA-256 digest. Follow at most three directories, then check
  the complete key in the leaf. A block is limited to 256 KiB decoded.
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
