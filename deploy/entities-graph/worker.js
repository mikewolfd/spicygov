/**
 * Stateless Byte-Range Proxy Worker for SpicyEntities public Parquet & JSON artifacts.
 *
 * Mirrors `deploy/atlas-data/worker.js`:
 * - Zero always-on graph database, zero buffered full-body reads (streams `origin.body`).
 * - Strict path allowlist (public SpicyEntities manifests, CSR shards, derived α-ICON
 *   tables, publishable table parts, and precomputed Power-Diff JSON only).
 * - Strict `Range` (<= 20 MiB single byte-range span), `ETag` / `If-None-Match` / `If-Range`,
 *   anti-redirect (`redirect: "manual"`), and `Content-Range` / `Content-Encoding` verification.
 */

const ROUTE_PREFIX = "/entities-graph/";
const DEFAULT_UPSTREAM = "https://data.spicygov.ai/spicyentities/";
const MAX_RANGE_BYTES = 20 * 1024 * 1024; // 20 MiB max single range span
const WORKER_USER_AGENT = "SpicyGov-EntitiesGraph-Worker/1.0 (+https://spicygov.ai)";

const ALLOWLISTED_FAMILIES = new Set([
  "lobbying_fara",
  "boards_leadership",
  "ownership_control",
  "sanctions_exclusions",
  "revolving_door_hearings",
  "grants_payments",
]);

const ALLOWLISTED_PUBLISHABLE_TABLES = new Set([
  "organizations",
  "people",
  "government_units",
  "government_unit_codes",
  "government_unit_events",
  "entity_resolution",
  "entity_redirects",
  "entity_identifiers",
  "entity_labels",
  "entity_judgements",
  "entity_lifecycle_events",
  "organization_crosswalk",
  "person_crosswalk",
  "projected_relationships",
  "relationship_episodes",
  "witness_appearance_decisions",
  "search_entities",
]);

const SAFE_RELEASE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._=-]{1,128}$/;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers":
    "Accept-Ranges, Content-Length, Content-Range, ETag, X-SpicyEntities-Object",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

function failure(request, status, message, headers = {}) {
  return new Response(request.method === "HEAD" ? null : message, {
    status,
    headers: {
      ...CORS_HEADERS,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

/**
 * Validate and normalize an object key against the strict public SpicyEntities allowlist.
 * Returns `{ key, contentType }` or `null` if rejected.
 */
export function resolveAllowlistedKey(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.startsWith(ROUTE_PREFIX)) return null;
  const key = rawPath.slice(ROUTE_PREFIX.length);
  if (!key || key.includes("\\") || key.includes("\0") || key.startsWith("/") || key.endsWith("/")) {
    return null;
  }
  // Reject encoded traversal attempts before splitting.
  if (/%2e|%2f|%5c|%00/i.test(key)) return null;

  const segments = key.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !SAFE_SEGMENT_RE.test(seg)) return null;
  }

  // 1. Top-level publication.v2.json
  if (key === "publication.v2.json") {
    return { key, contentType: "application/json; charset=utf-8" };
  }

  // 2. Power-Diff index & versioned JSON snapshots
  if (segments[0] === "power_diff" && segments.length === 2) {
    const file = segments[1];
    if (file === "index.json") {
      return { key, contentType: "application/json; charset=utf-8" };
    }
    const diffMatch = /^([A-Za-z0-9._-]{1,64})__to__([A-Za-z0-9._-]{1,64})\.v1\.json$/.exec(file);
    if (diffMatch) {
      return { key, contentType: "application/json; charset=utf-8" };
    }
    return null;
  }

  // 3. Release-scoped Parquet artifacts
  if (segments[0] === "releases" && segments.length >= 3) {
    const releaseId = segments[1];
    if (!SAFE_RELEASE_RE.test(releaseId)) return null;

    if (segments.length === 3) {
      const file = segments[2];
      if (
        file === "graph_nodes.parquet" ||
        file === "graph_topology.parquet" ||
        file === "graph_nodes_active.parquet" ||
        file === "graph_topology_active.parquet" ||
        file === "derived_ultimate_controllers.parquet"
      ) {
        return { key, contentType: "application/vnd.apache.parquet" };
      }
      const famMatch = /^graph_(?:topology|nodes)_([a-z_]+)\.parquet$/.exec(file);
      if (famMatch && ALLOWLISTED_FAMILIES.has(famMatch[1])) {
        return { key, contentType: "application/vnd.apache.parquet" };
      }
      if (file.endsWith(".parquet")) {
        const tableName = file.slice(0, -".parquet".length);
        if (ALLOWLISTED_PUBLISHABLE_TABLES.has(tableName)) {
          return { key, contentType: "application/vnd.apache.parquet" };
        }
      }
      return null;
    }

    // Real publish_public.py v2 family & active CSR shard layout under releases/<release>/graph/:
    // - graph/graph_topology_<family>.parquet & optional graph/graph_nodes_<family>.parquet
    // - optional graph/graph_topology_active.parquet & graph/graph_nodes_active.parquet
    if (segments.length === 4 && segments[2] === "graph") {
      const file = segments[3];
      if (file === "graph_topology_active.parquet" || file === "graph_nodes_active.parquet") {
        return { key, contentType: "application/vnd.apache.parquet" };
      }
      const famMatch = /^graph_(?:topology|nodes)_([a-z_]+)\.parquet$/.exec(file);
      if (famMatch && ALLOWLISTED_FAMILIES.has(famMatch[1])) {
        return { key, contentType: "application/vnd.apache.parquet" };
      }
      return null;
    }

    if (segments[2] === "tables" && segments.length >= 5 && segments.length <= 7) {
      const tableName = segments[3];
      const leaf = segments[segments.length - 1];
      if (!ALLOWLISTED_PUBLISHABLE_TABLES.has(tableName)) return null;
      if (!leaf.endsWith(".parquet")) return null;
      return { key, contentType: "application/vnd.apache.parquet" };
    }

    // Real publish_public.py v2 sharded path layout: releases/<release>/<tableName>/<partition...>/<file>.parquet
    if (segments.length >= 4 && segments.length <= 7) {
      const tableName = segments[2];
      const leaf = segments[segments.length - 1];
      if (!ALLOWLISTED_PUBLISHABLE_TABLES.has(tableName)) return null;
      if (!leaf.endsWith(".parquet")) return null;
      return { key, contentType: "application/vnd.apache.parquet" };
    }
  }

  return null;
}

/**
 * Parse a strict single-span HTTP `Range: bytes=start-end` or bounded suffix `Range: bytes=-N` header.
 * Rejects multi-ranges, invalid bounds, and spans exceeding `MAX_RANGE_BYTES`.
 */
export function parseStrictRangeHeader(value) {
  const trimmed = value.trim();
  const explicit = /^bytes=(\d+)-(\d+)$/i.exec(trimmed);
  if (explicit) {
    const start = Number(explicit[1]);
    const end = Number(explicit[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return null;
    }
    const span = end - start + 1;
    if (span <= 0 || span > MAX_RANGE_BYTES) return null;
    return { kind: "explicit", start, end, span, header: `bytes=${start}-${end}` };
  }
  const suffix = /^bytes=-(\d+)$/i.exec(trimmed);
  if (suffix) {
    const length = Number(suffix[1]);
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_RANGE_BYTES) return null;
    return { kind: "suffix", length, span: length, header: `bytes=-${length}` };
  }
  return null;
}

function isStrongEtag(value) {
  return typeof value === "string" && /^"[^"\r\n\s]+"$/.test(value.trim());
}

export async function serveEntitiesGraph(
  request,
  env = {},
  fetchObject = (url, options) => fetch(url.href, options),
) {
  const parsedUrl = new URL(request.url);
  const resolved = resolveAllowlistedKey(parsedUrl.pathname);
  if (!resolved) {
    return failure(request, 404, "Unknown or disallowed SpicyEntities object");
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS_HEADERS,
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, If-Range, If-None-Match",
        "Access-Control-Max-Age": "600",
      },
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return failure(request, 405, "Method not allowed", { Allow: "GET, HEAD, OPTIONS" });
  }

  const upstreamBase =
    typeof env?.UPSTREAM_BASE === "string" && env.UPSTREAM_BASE.trim()
      ? env.UPSTREAM_BASE.trim()
      : DEFAULT_UPSTREAM;

  let upstreamUrl;
  try {
    const baseUrl = new URL(upstreamBase.endsWith("/") ? upstreamBase : `${upstreamBase}/`);
    if (baseUrl.protocol !== "https:") {
      return failure(request, 500, "Invalid upstream configuration");
    }
    upstreamUrl = new URL(resolved.key, baseUrl);
    if (upstreamUrl.origin !== baseUrl.origin || !upstreamUrl.pathname.startsWith(baseUrl.pathname)) {
      return failure(request, 404, "Disallowed object path");
    }
  } catch {
    return failure(request, 500, "Invalid upstream configuration");
  }

  const rangeHeader = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  const ifNoneMatch = request.headers.get("If-None-Match");

  let parsedRange = null;
  if (rangeHeader !== null) {
    parsedRange = parseStrictRangeHeader(rangeHeader);
    if (!parsedRange) {
      return failure(request, 416, "Invalid or oversized Range header (max 20 MiB single span)");
    }
    if (ifRange !== null && !isStrongEtag(ifRange)) {
      return failure(request, 400, "If-Range must be a strong ETag");
    }
  }

  const originHeaders = new Headers({
    "Accept-Encoding": "identity",
    "User-Agent": WORKER_USER_AGENT,
  });
  if (parsedRange) {
    originHeaders.set("Range", parsedRange.header);
    if (ifRange) originHeaders.set("If-Range", ifRange.trim());
  } else if (ifNoneMatch) {
    originHeaders.set("If-None-Match", ifNoneMatch);
  }

  let origin;
  try {
    origin = await fetchObject(upstreamUrl, {
      method: request.method,
      headers: originHeaders,
      redirect: "manual",
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "entities_graph_upstream_unavailable",
        key: resolved.key,
        reason: String(error),
      }),
    );
    return failure(request, 502, "SpicyEntities upstream unavailable");
  }

  // Fail closed on redirects, upstream errors, or unexpected Content-Encoding transforms.
  if (
    (origin.status >= 300 && origin.status < 400 && origin.status !== 304) ||
    origin.headers.has("Content-Encoding")
  ) {
    console.warn(
      JSON.stringify({
        event: "entities_graph_upstream_refused",
        key: resolved.key,
        status: origin.status,
      }),
    );
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Unexpected upstream response");
  }

  const etag = origin.headers.get("ETag");
  if (origin.status === 304) {
    const headers = new Headers({
      ...CORS_HEADERS,
      "Cache-Control": "public, max-age=300, must-revalidate, no-transform",
      "X-Content-Type-Options": "nosniff",
      "X-SpicyEntities-Object": resolved.key,
    });
    if (etag) headers.set("ETag", etag);
    return new Response(null, { status: 304, headers });
  }

  if (origin.status === 404 || origin.status === 416) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, origin.status, origin.status === 404 ? "Object not found" : "Range not satisfiable");
  }

  if (origin.status !== 200 && origin.status !== 206) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "SpicyEntities upstream error");
  }

  if (!isStrongEtag(etag)) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Upstream object missing strong ETag");
  }

  // Enforce exact status-vs-Range semantics:
  // - Reject unsolicited 206 when no Range was requested.
  // - Reject 200 when an unconditional Range (no If-Range) was requested.
  if (origin.status === 206 && !parsedRange) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Unexpected partial response without Range request");
  }
  if (origin.status === 200 && parsedRange && !ifRange) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Upstream ignored unconditional Range request");
  }

  // Require exact numeric Content-Length on both 200 and 206 so unbounded chunked bodies are never streamed.
  const clHeader = origin.headers.get("Content-Length");
  if (clHeader === null || !/^\d+$/.test(clHeader.trim())) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Upstream response missing valid Content-Length");
  }
  const declaredLength = Number(clHeader.trim());
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
    if (origin.body) await origin.body.cancel().catch(() => {});
    return failure(request, 502, "Upstream Content-Length out of safe range");
  }

  if (parsedRange && origin.status === 206) {
    const contentRange = origin.headers.get("Content-Range") ?? "";
    const crMatch = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
    if (!crMatch) {
      if (origin.body) await origin.body.cancel().catch(() => {});
      return failure(request, 502, "Malformed upstream Content-Range");
    }
    const rStart = Number(crMatch[1]);
    const rEnd = Number(crMatch[2]);
    const rTotal = Number(crMatch[3]);
    const rLen = rEnd - rStart + 1;
    const validBounds =
      Number.isSafeInteger(rTotal) &&
      rTotal > 0 &&
      rStart >= 0 &&
      rEnd >= rStart &&
      rEnd < rTotal &&
      rLen > 0 &&
      rLen <= MAX_RANGE_BYTES;
    const validExplicit =
      validBounds &&
      parsedRange.kind === "explicit" &&
      rStart === parsedRange.start &&
      rEnd <= parsedRange.end;
    const validSuffix =
      validBounds &&
      parsedRange.kind === "suffix" &&
      rEnd === rTotal - 1 &&
      rStart === Math.max(0, rTotal - parsedRange.length);
    if (!validExplicit && !validSuffix) {
      if (origin.body) await origin.body.cancel().catch(() => {});
      return failure(request, 502, "Upstream Content-Range disagreed with requested span");
    }
    if (declaredLength !== rLen) {
      if (origin.body) await origin.body.cancel().catch(() => {});
      return failure(request, 502, "Upstream Content-Length mismatch");
    }
  } else if (origin.status === 200) {
    if (declaredLength > MAX_RANGE_BYTES) {
      if (origin.body) await origin.body.cancel().catch(() => {});
      return failure(request, 413, "Full object exceeds 20 MiB ceiling; issue a bounded Range request");
    }
  }

  const responseHeaders = new Headers({
    ...CORS_HEADERS,
    "Cache-Control": "public, max-age=300, must-revalidate, no-transform",
    "Content-Type": resolved.contentType,
    "Accept-Ranges": "bytes",
    "ETag": etag,
    "X-SpicyEntities-Object": resolved.key,
    "X-Content-Type-Options": "nosniff",
  });

  const contentRange = origin.headers.get("Content-Range");
  if (origin.status === 206 && contentRange) {
    responseHeaders.set("Content-Range", contentRange);
  }
  const contentLength = origin.headers.get("Content-Length");
  if (contentLength) {
    responseHeaders.set("Content-Length", contentLength);
  }

  return new Response(request.method === "HEAD" ? null : origin.body, {
    status: origin.status,
    headers: responseHeaders,
  });
}

export default {
  fetch(request, env) {
    return serveEntitiesGraph(request, env);
  },
};
