import graph from "./graph.json" with { type: "json" };

const route = `/data/${graph.pin}/`;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, ETag, X-Atlas-Graph-Pin",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

function failure(request, status, message, headers = {}) {
  return new Response(request.method === "HEAD" ? null : message, {
    status,
    headers: { ...cors, "Cache-Control": "no-store", ...headers },
  });
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(size - 1, Number(last)) : size - 1;
  return start <= end ? [start, end] : null;
}

export async function serveAtlasData(request, fetchObject = (url, options) => fetch(url.href, options)) {
  const path = new URL(request.url).pathname;
  const key = path.slice(route.length);
  if (!path.startsWith(route) || !Object.hasOwn(graph.objects, key)) {
    return failure(request, 404, "Unknown Atlas data object");
  }
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, If-Range, If-None-Match",
        "Access-Control-Max-Age": "600",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return failure(request, 405, "Method not allowed", { Allow: "GET, HEAD, OPTIONS" });
  }

  const [etag, size, contentType] = graph.objects[key];
  const validators = request.headers.get("If-None-Match")?.split(",") || [];
  const revalidate = validators.some((value) => ["*", etag].includes(value.trim().replace(/^W\//, "")));
  const range = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  let part = null;
  if (range && !revalidate && (!ifRange || ifRange === etag)) {
    part = byteRange(range, size);
    if (!part) return failure(request, 416, "Range not satisfiable", { "Content-Range": `bytes */${size}` });
  }

  const expectedStatus = part ? 206 : 200;
  const expectedLength = part ? part[1] - part[0] + 1 : size;
  const expectedRange = part ? `bytes ${part[0]}-${part[1]}/${size}` : null;
  const originHeaders = new Headers({ "Accept-Encoding": "identity" });
  if (part) originHeaders.set("Range", `bytes=${part[0]}-${part[1]}`);
  let origin;
  try {
    origin = await fetchObject(new URL(key, graph.upstream), {
      method: revalidate ? "HEAD" : request.method,
      headers: originHeaders,
      redirect: "manual",
    });
  } catch (error) {
    console.warn("atlas_upstream_unavailable", { key, reason: String(error) });
    return failure(request, 502, "Atlas upstream unavailable");
  }
  if (origin.status !== expectedStatus || origin.headers.get("ETag") !== etag ||
      origin.headers.get("Content-Length") !== String(expectedLength) ||
      origin.headers.get("Content-Range") !== expectedRange || origin.headers.has("Content-Encoding")) {
    console.warn("atlas_upstream_pin_mismatch", { key, expectedStatus, actualStatus: origin.status });
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Atlas upstream differs from the pinned data");
  }

  const headers = new Headers({
    ...cors,
    "Cache-Control": "public, max-age=300, must-revalidate, no-transform",
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "ETag": etag,
    "X-Atlas-Graph-Pin": graph.pin,
    "X-Content-Type-Options": "nosniff",
  });
  if (revalidate) return new Response(null, { status: 304, headers });
  if (expectedRange) headers.set("Content-Range", expectedRange);
  headers.set("Content-Length", String(expectedLength));
  return new Response(origin.body, { status: expectedStatus, headers });
}

export default {
  fetch(request) {
    return serveAtlasData(request);
  },
};
