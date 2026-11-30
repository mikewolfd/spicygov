import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import graph from "../deploy/atlas-data/graph.json" with { type: "json" };
import { serveAtlasData } from "../deploy/atlas-data/worker.js";

const base = `https://spicygov.example/data/${graph.pin}/`;
const object = "facets.json";
const [etag, size, contentType] = graph.objects[object];
const request = (options, path = object) => new Request(base + path, options);
const fullHeaders = { ETag: etag, "Content-Length": String(size) };

test("the graph pin covers the object inventory and captured basis digests", () => {
  const { pin, ...inventory } = graph;
  assert.equal(pin, createHash("sha256").update(JSON.stringify(inventory)).digest("hex"));
});

test("the graph bridge forwards the exact bounded Range and exposes response headers", async () => {
  const response = await serveAtlasData(request({ headers: { Range: "bytes=100-119", Cookie: "browser-session=example" } }),
    async (url, options) => {
      assert.equal(url.href, graph.upstream + object);
      assert.equal(options.method, "GET");
      assert.equal(options.headers.get("Range"), "bytes=100-119");
      assert.equal(options.headers.get("Cookie"), null);
      assert.equal(options.redirect, "manual");
      return new Response("01234567890123456789", {
        status: 206,
        headers: { ETag: etag, "Content-Length": "20", "Content-Range": `bytes 100-119/${size}` },
      });
    });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(response.headers.get("Content-Range"), `bytes 100-119/${size}`);
  assert.equal(response.headers.get("Content-Type"), contentType);
  assert.equal(response.headers.get("X-Atlas-Graph-Pin"), graph.pin);
  assert.equal(await response.text(), "01234567890123456789");
});

test("a changed or missing source object cannot satisfy a cached or ranged request", async () => {
  for (const origin of [
    new Response(null, { status: 302, headers: { Location: "https://unverified.example/" } }),
    new Response(null, { status: 404 }),
    new Response(null, { headers: { ...fullHeaders, ETag: '"changed"' } }),
    new Response(null, { headers: { ...fullHeaders, "Content-Length": String(size - 1) } }),
  ]) {
    const response = await serveAtlasData(request({ headers: { "If-None-Match": etag } }), async () => origin);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  const fullForRange = await serveAtlasData(request({ headers: { Range: "bytes=0-9" } }),
    async () => new Response(null, { headers: fullHeaders }));
  assert.equal(fullForRange.status, 502);
});

test("preflight, ranged HEAD, If-None-Match and stale If-Range keep their HTTP meanings", async () => {
  const preflight = await serveAtlasData(request({ method: "OPTIONS" }));
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /Range/);

  const rangedHead = await serveAtlasData(request({ method: "HEAD", headers: { Range: "bytes=-10" } }),
    async (_url, options) => {
      assert.equal(options.method, "HEAD");
      assert.equal(options.headers.get("Range"), `bytes=${size - 10}-${size - 1}`);
      return new Response(null, {
        status: 206,
        headers: { ETag: etag, "Content-Length": "10", "Content-Range": `bytes ${size - 10}-${size - 1}/${size}` },
      });
    });
  assert.equal(rangedHead.status, 206);
  assert.equal(rangedHead.body, null);

  const cachedResponse = await serveAtlasData(request({ headers: { "If-None-Match": `W/${etag}` } }),
    async (_url, options) => {
      assert.equal(options.method, "HEAD");
      assert.equal(options.headers.get("Range"), null);
      return new Response(null, { headers: fullHeaders });
    });
  assert.equal(cachedResponse.status, 304);
  assert.equal(cachedResponse.body, null);

  const freshResponse = await serveAtlasData(request({ method: "HEAD", headers: { Range: "bytes=0-3", "If-Range": '"stale"' } }),
    async (_url, options) => {
      assert.equal(options.headers.get("Range"), null);
      return new Response(null, { headers: fullHeaders });
    });
  assert.equal(freshResponse.status, 200);
  assert.equal(freshResponse.headers.get("Content-Length"), String(size));
});

test("unknown pins, objects, methods and unsatisfiable ranges never reach upstream", async () => {
  const unexpected = () => assert.fail("unexpected network request");
  for (const [input, status] of [
    [new Request("https://spicygov.example/data/unknown/facets.json"), 404],
    [request({}, "unlisted.json"), 404],
    [request({ method: "POST" }), 405],
    [request({ headers: { Range: `bytes=${size}-` } }), 416],
  ]) {
    assert.equal((await serveAtlasData(input, unexpected)).status, status);
  }
});
