# SpicyGov Entities Graph Proxy Worker (Canonical Location)

The canonical `spicygov-entities-graph` Cloudflare Worker, Wrangler config, and allowlist unit tests live in `spicydash` at `deploy/entities-graph/worker.js` (`deploy/entities-graph/wrangler.jsonc` and `src/utils/spicyEntitiesGraph.test.ts`).

The duplicate copy in `spicygov` was removed to prevent allowlist drift; edit, test, and deploy the Worker from `spicydash`.
