# SpicyGov Entities Graph Proxy Worker

Stateless Cloudflare Worker byte-range proxy for public SpicyEntities Parquet shards and Power-Diff snapshots. Mirrors the pinned read-only pattern in `deploy/atlas-data/`.

## Architecture & Guardrails

- **Zero always-on graph database:** Streams byte ranges directly from public R2/CDN objects (`https://data.spicygov.ai/spicyentities/`) without buffering full files in Worker memory.
- **Strict path allowlist:** Serves only `publication.v2.json`, `power_diff/{index,<prev>__to__<curr>.v1}.json`, `releases/<release>/graph_{nodes,topology,topology_<family>}.parquet`, `releases/<release>/derived_ultimate_controllers.parquet`, and allowlisted publishable Parquet table parts. Internal or quarantined table paths are rejected with HTTP 404 before any upstream request is sent.
- **Strict Range & ETag validation:** Accepts only single-span `Range: bytes=start-end` requests capped at `20 MiB`, enforces strong `ETag` presence on upstream responses, refuses upstream `3xx` redirects (`redirect: "manual"`) and `Content-Encoding` transforms, and strips browser `Cookie`/`Authorization` headers.
- **Strict public fetch boundary:** Uses `compatibility_flags: ["global_fetch_strictly_public"]` and structured JSON observability logs with trace sampling enabled.

## Local Testing & Deployment

Run the unit tests covering path allowlist, `Range`/`ETag`, and redirect/fail-closed invariants:

```bash
node --test tests/spicyentities-graph.test.mjs
```

Deploy with Wrangler from the repository root:

```bash
npx wrangler deploy --config deploy/entities-graph/wrangler.jsonc
```
