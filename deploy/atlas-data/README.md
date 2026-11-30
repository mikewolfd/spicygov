# SpicyGov Atlas data

The SpicyGov Atlas page loads the selected RefSpec graph through a dedicated read-only Worker. The static site stays on GitHub Pages. The Worker streams public RefSpec data and supplies browser cross-origin access and byte ranges for DuckDB-Wasm and the term inspector.

`graph.json` records the observed strong `ETag`, byte length and media type for each object the explorer can request. It also records SHA-256 digests for the facets, release index and detail index used to select those objects. The URL pin hashes the inventory. This identifies the observed serving snapshot using the upstream object validators. The inventory capture does not download the detail shards or act as an upstream release seal.

Run `node deploy/atlas-data/capture.mjs /tmp/atlas-graph.json` from a checkout with `npm ci` complete to capture a candidate inventory. Verify changes before updating `graph.json` and the graph URL in the site. An unavailable or changed object returns HTTP 502 for the selected pin. The browser continues to use the selected pin until the site is updated.

Run `node --test tests/atlas-data.test.mjs` and use Wrangler `4.123.0` with `--config deploy/atlas-data/wrangler.jsonc` for deployment. After deployment, open EuroVoc’s “drinking water” from the SpicyGov Atlas page and confirm a detail-shard HTTP 206, the relation evidence, and the expected `X-Atlas-Graph-Pin` response header.
