import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { parquetReadColumn } from "hyparquet/src/read.js";
import { compressors } from "hyparquet-compressors";

const upstream = "https://refspec-atlas-explorer.hotgap.workers.dev/data/";
const fixedPaths = [
  "agencies.json",
  "browse-first-page.json",
  "facets.json",
  "overview-active.json",
  "overview-all.json",
  "release-index.json",
  "search/fts-dict.parquet",
  "search/fts-docs.parquet",
  "search/fts-meta.json",
  "search/fts-terms.parquet",
  "tables/browse-order.parquet",
  "tables/resource-detail-index.parquet",
  "tables/resources.parquet",
  "vendor/duckdb-wasm/duckdb-browser-eh.worker.js",
  "vendor/duckdb-wasm/duckdb-browser-mvp.worker.js",
  "vendor/duckdb-wasm/duckdb-eh.wasm",
  "vendor/duckdb-wasm/duckdb-engine.mjs",
  "vendor/duckdb-wasm/duckdb-mvp.wasm",
];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function read(objectPath, method) {
  const response = await fetch(new URL(objectPath, upstream), {
    method,
    headers: { "Accept-Encoding": "identity" },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const etag = response.headers.get("etag");
  const byteLength = Number(response.headers.get("content-length"));
  const contentType = response.headers.get("content-type");
  if (response.status !== 200 || response.headers.has("content-encoding") ||
      !/^"[a-f\d]{32}(?:-\d+)?"$/.test(etag) || !Number.isSafeInteger(byteLength) || byteLength < 1 ||
      !contentType || response.headers.get("accept-ranges") !== "bytes") {
    throw new Error(`${objectPath}: unusable ${method} metadata (${response.status})`);
  }
  const entry = [etag, byteLength, contentType];
  if (method === "HEAD") return entry;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== byteLength) throw new Error(`${objectPath}: size mismatch`);
  return { entry, bytes, sha256: sha256(Buffer.from(bytes)) };
}

const basisPaths = ["facets.json", "release-index.json", "tables/resource-detail-index.parquet"];
const basis = await Promise.all(basisPaths.map((objectPath) => read(objectPath, "GET")));
const slugs = [...new Set(Object.values(JSON.parse(Buffer.from(basis[1].bytes))))];
if (!slugs.length || slugs.some((value) => typeof value !== "string" || !/^[a-z\d-]+$/.test(value))) {
  throw new Error("Unexpected Atlas release index");
}
const shards = [...new Set(await parquetReadColumn({ file: basis[2].bytes, columns: ["shard"], compressors }))];
if (!shards.length || shards.some((value) => !["number", "bigint"].includes(typeof value) ||
    !Number.isSafeInteger(Number(value)) || value < 0)) {
  throw new Error("Unexpected Atlas detail shard index");
}

const objectPaths = [
  ...fixedPaths,
  ...slugs.flatMap((slug) => ["active", "all"].map((status) => `release-graph/${slug}-${status}.json`)),
  ...shards.map((shard) => `tables/resource-detail/${String(shard).padStart(3, "0")}.ndjson`),
].sort();
const objects = {};
for (let offset = 0; offset < objectPaths.length; offset += 16) {
  const batch = objectPaths.slice(offset, offset + 16);
  const entries = await Promise.all(batch.map((objectPath) => read(objectPath, "HEAD")));
  batch.forEach((objectPath, index) => { objects[objectPath] = entries[index]; });
}
for (const [index, objectPath] of basisPaths.entries()) {
  if (JSON.stringify(objects[objectPath]) !== JSON.stringify(basis[index].entry)) {
    throw new Error(`${objectPath}: changed during inventory capture`);
  }
}
const inventory = {
  upstream,
  basisSha256: Object.fromEntries(basisPaths.map((objectPath, index) => [objectPath, basis[index].sha256])),
  objects,
};
const pin = sha256(JSON.stringify(inventory));
const output = process.argv[2] || new URL("./graph.json", import.meta.url);
await writeFile(output, `${JSON.stringify({ pin, ...inventory }, null, 2)}\n`);
console.log(`${pin} ${objectPaths.length} objects`);
