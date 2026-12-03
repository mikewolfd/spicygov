import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

async function loadModule(entryPoint) {
  const { outputFiles } = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
  );
}

const catalog = await loadModule("lib/catalog.ts");
const reader = await loadModule("lib/reader.ts");
const sourceCatalog = await loadModule("lib/source-catalog.ts");

const partFiles = [0, 1].map((n) =>
  readFileSync(new URL(`./fixtures/part${n}.parquet`, import.meta.url)),
);
const sha256 = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");

function makeManifestBytes(members) {
  return Buffer.from(
    JSON.stringify({
      format: "spicy-artifact-members",
      formatVersion: "1.0",
      members,
    }),
    "utf8",
  );
}

test("loadCatalog resolves legacy inline and externalized member manifests side by side with manifest deduplication", async () => {
  const inlineDigest = "sha256:" + "1".repeat(64);
  const inlinePrefix = `generations/inline-family/${"1".repeat(64)}`;
  const extDigest = "sha256:" + "2".repeat(64);
  const extPrefix = `generations/ext-family/${"2".repeat(64)}`;
  const singleDigest = "sha256:" + "3".repeat(64);
  const singlePrefix = `generations/single-family/${"3".repeat(64)}`;

  const extManifestBytes = makeManifestBytes([
    {
      objectKey: "ext_primary/group=a/part-000000.parquet",
      role: "table",
      sha256: sha256(partFiles[0]),
      byteSize: partFiles[0].length,
      recordCount: 70,
    },
    {
      objectKey: "ext_primary/group=b/part-000000.parquet",
      role: "table",
      sha256: sha256(partFiles[1]),
      byteSize: partFiles[1].length,
      recordCount: 70,
    },
    {
      objectKey: "ext_secondary/group=a/part-000000.parquet",
      role: "table",
      sha256: sha256(partFiles[0]),
      byteSize: partFiles[0].length,
      recordCount: 70,
    },
    {
      objectKey: "etl_receipts.parquet",
      role: "table",
      sha256: "sha256:" + "e".repeat(64),
      byteSize: 123,
      recordCount: 1,
    },
    {
      objectKey: "checkpoints/state.parquet",
      role: "checkpoint",
      sha256: "sha256:" + "f".repeat(64),
      byteSize: 45,
      recordCount: 1,
    },
  ]);

  const manifestRef = {
    key: "members.json",
    sha256: sha256(extManifestBytes),
    byteSize: extManifestBytes.length,
  };

  const columns = [
    ["id", "VARCHAR"],
    ["group", "VARCHAR"],
    ["key", "VARCHAR"],
    ["large", "BIGINT"],
  ];

  const pubIndex = {
    format: "spicy-regs-publication",
    version: 2,
    families: {
      "single-family": {
        prefix: singlePrefix,
        logicalId: "urn:spicy-regs:family:single-family",
        artifactDigest: singleDigest,
        tables: {
          "single_table.parquet": {
            sha256: sha256(partFiles[0]),
            byteSize: partFiles[0].length,
            rows: 70,
            columns,
          },
        },
      },
      "inline-family": {
        prefix: inlinePrefix,
        logicalId: "urn:spicy-regs:family:inline-family",
        artifactDigest: inlineDigest,
        tables: {
          "inline_split.parquet": {
            byteSize: partFiles[0].length + partFiles[1].length,
            rows: 140,
            columns,
            partitionColumns: ["group"],
            members: [
              {
                key: "inline_split/group=a/part-000000.parquet",
                sha256: sha256(partFiles[0]),
                byteSize: partFiles[0].length,
                rows: 70,
                partition: { group: "a" },
              },
              {
                key: "inline_split/group=b/part-000000.parquet",
                sha256: sha256(partFiles[1]),
                byteSize: partFiles[1].length,
                rows: 70,
                partition: { group: "b" },
              },
            ],
          },
        },
      },
      "ext-family": {
        prefix: extPrefix,
        logicalId: "urn:spicy-regs:family:ext-family",
        artifactDigest: extDigest,
        tables: {
          "ext_primary.parquet": {
            byteSize: partFiles[0].length + partFiles[1].length,
            rows: 140,
            columns,
            partitionColumns: ["group"],
            memberCount: 2,
            memberManifest: manifestRef,
          },
          "ext_secondary.parquet": {
            byteSize: partFiles[0].length,
            rows: 70,
            columns,
            partitionColumns: ["group"],
            memberCount: 1,
            memberManifest: manifestRef,
          },
        },
      },
    },
  };

  const fetchedUrls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    fetchedUrls.push(s);
    if (s.endsWith("/publication.v2.json")) {
      return new Response(JSON.stringify(pubIndex), { status: 200 });
    }
    if (s.endsWith(`/${extPrefix}/members.json`)) {
      return new Response(extManifestBytes, {
        status: 200,
        headers: { "content-length": String(extManifestBytes.length) },
      });
    }
    return new Response("Not Found", { status: 404 });
  };
  try {
    const datasets = await catalog.loadCatalog();
    const byId = Object.fromEntries(datasets.map((d) => [d.id, d]));
    assert.deepEqual(Object.keys(byId).sort(), [
      "ext_primary",
      "ext_secondary",
      "inline_split",
      "single_table",
    ]);
    assert.equal(byId.single_table.members.length, 1);
    assert.equal(byId.inline_split.members.length, 2);
    assert.equal(byId.ext_primary.members.length, 2);
    assert.equal(byId.ext_secondary.members.length, 1);
    assert.equal(byId.ext_primary.memberCount, 2);
    assert.deepEqual(byId.ext_primary.partitionColumns, ["group"]);
    assert.deepEqual(
      byId.ext_primary.members.map((m) => [m.rows, m.byteSize, m.sha256]),
      byId.inline_split.members.map((m) => [m.rows, m.byteSize, m.sha256]),
    );
    // Multi-table externalized family fetches members.json exactly ONCE.
    const manifestFetches = fetchedUrls.filter((u) => u.endsWith("/members.json"));
    assert.equal(manifestFetches.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Hyparquet reader reads real multi-part Parquet rows from externalized manifest datasets (eager and lazy)", async () => {
  const familyDigest = "sha256:" + "4".repeat(64);
  const prefix = `generations/ext-family/${"4".repeat(64)}`;
  const manifestBytes = makeManifestBytes([
    {
      objectKey: "ext_parts/group=a/part-000000.parquet",
      role: "table",
      sha256: sha256(partFiles[0]),
      byteSize: partFiles[0].length,
      recordCount: 70,
    },
    {
      objectKey: "ext_parts/group=b/part-000000.parquet",
      role: "table",
      sha256: sha256(partFiles[1]),
      byteSize: partFiles[1].length,
      recordCount: 70,
    },
  ]);
  const manifestRef = {
    key: "members.json",
    sha256: sha256(manifestBytes),
    byteSize: manifestBytes.length,
  };

  const server = createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === `/${prefix}/members.json`) {
      res.writeHead(200, { "Content-Length": manifestBytes.length, "Content-Type": "application/json" });
      res.end(manifestBytes);
      return;
    }
    const file = pathname.includes("group=a")
      ? partFiles[0]
      : pathname.includes("group=b")
        ? partFiles[1]
        : null;
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    const match = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
    if (match) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${file.length}`,
        "Content-Length": end - start + 1,
      });
      res.end(file.subarray(start, end + 1));
    } else {
      res.writeHead(200, { "Content-Length": file.length });
      res.end(file);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const localBase = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Eagerly populated members
    const members = await catalog.parseExternalTableMembers(
      "ext_parts.parquet",
      {
        rows: 140,
        byteSize: partFiles[0].length + partFiles[1].length,
        columns: [
          ["id", "VARCHAR"],
          ["group", "VARCHAR"],
          ["key", "VARCHAR"],
          ["large", "BIGINT"],
        ],
        partitionColumns: ["group"],
        memberCount: 2,
        memberManifest: manifestRef,
      },
      prefix,
      manifestBytes.buffer.slice(manifestBytes.byteOffset, manifestBytes.byteOffset + manifestBytes.byteLength),
      localBase,
    );
    const eagerDataset = {
      id: "ext_parts",
      family: "ext-family",
      artifactDigest: familyDigest,
      prefix,
      rows: 140,
      bytes: partFiles[0].length + partFiles[1].length,
      columns: [
        { name: "id", type: "VARCHAR" },
        { name: "group", type: "VARCHAR" },
        { name: "key", type: "VARCHAR" },
        { name: "large", type: "BIGINT" },
      ],
      members,
    };
    const eagerPage = await reader.readPage({ table: eagerDataset, columns: ["id", "group"], filters: [], cursor: 0, limit: 5 });
    assert.equal(eagerPage.rows.length, 5);
    assert.equal(eagerPage.rows[0].id, "0");

    // 2. Truly lazy dataset (members: []) resolves via ensureTableMembers() across readPage, readColumnBatches, and renewTableVersion!
    const lazyDataset = {
      id: "ext_parts",
      family: "ext-family",
      artifactDigest: familyDigest,
      prefix,
      rows: 140,
      bytes: partFiles[0].length + partFiles[1].length,
      columns: [
        { name: "id", type: "VARCHAR" },
        { name: "group", type: "VARCHAR" },
        { name: "key", type: "VARCHAR" },
        { name: "large", type: "BIGINT" },
      ],
      partitionColumns: ["group"],
      memberCount: 2,
      memberManifest: manifestRef,
      members: [],
    };
    const origFetch = globalThis.fetch;
    let lazyManifestFetches = 0;
    globalThis.fetch = async (input, init) => {
      const u = String(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (u.startsWith(`${catalog.DATA_BASE}/`)) {
        const rel = u.slice(catalog.DATA_BASE.length);
        if (rel === `/${prefix}/members.json`) lazyManifestFetches += 1;
        return origFetch(`${localBase}${rel}`, init);
      }
      return origFetch(input, init);
    };
    try {
      const lazyPage = await reader.readPage({ table: lazyDataset, columns: ["id", "group"], filters: [], cursor: 0, limit: 5 });
      assert.equal(lazyPage.rows.length, 5);
      assert.equal(lazyPage.rows[0].id, "0");
      assert.equal(lazyManifestFetches, 1);

      const allIds = [];
      const batchRes = await reader.readColumnBatches(lazyDataset, ["id"], 140, (rows) => {
        for (const row of rows) allIds.push(row.id);
      });
      assert.deepEqual(batchRes, { rows: 140, complete: true });
      assert.equal(allIds[0], "0");
      assert.equal(allIds[139], "139");
      assert.equal(lazyManifestFetches, 2);

      await assert.rejects(reader.renewTableVersion(lazyDataset), /no checked file version/);
      assert.equal(lazyManifestFetches, 3);
    } finally {
      globalThis.fetch = origFetch;
    }
  } finally {
    server.close();
  }
});

test("Blocker 4 hardening: prefix validation, streaming overflow abort, exact key sets, falsy memberManifest, dual declarations, and stray single-file manifest entry", async () => {
  const digestHex = "6".repeat(64);
  const digest = `sha256:${digestHex}`;
  const validPrefix = `generations/ext-family/${digestHex}`;
  const validManifest = makeManifestBytes([
    {
      objectKey: "items/year=2024/part-000000.parquet",
      role: "table",
      sha256: "sha256:" + "a".repeat(64),
      byteSize: 100,
      recordCount: 10,
    },
  ]);
  const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const validRef = {
    key: "members.json",
    sha256: sha256(validManifest),
    byteSize: validManifest.length,
  };
  const validTable = {
    rows: 10,
    byteSize: 100,
    columns: [["id", "VARCHAR"], ["year", "VARCHAR"]],
    partitionColumns: ["year"],
    memberCount: 1,
    memberManifest: validRef,
  };

  // 1. parseExternalTableMembers & ensureTableMembers reject bad prefixes
  for (const badPrefix of ["../escape", "generations/ext-family/short", "generations/BAD/" + digestHex]) {
    await assert.rejects(
      catalog.parseExternalTableMembers("items.parquet", validTable, badPrefix, toAb(validManifest)),
      /Invalid generation prefix/,
    );
    await assert.rejects(
      catalog.ensureTableMembers({
        id: "items",
        family: "ext-family",
        artifactDigest: digest,
        prefix: badPrefix,
        rows: 10,
        bytes: 100,
        columns: [{ name: "id", type: "VARCHAR" }, { name: "year", type: "VARCHAR" }],
        partitionColumns: ["year"],
        memberCount: 1,
        memberManifest: validRef,
        members: [],
      }),
      /Invalid generation prefix/,
    );
  }

  // 2. isSafeManifestRef rejects extra keys
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      { ...validTable, memberManifest: { ...validRef, extra: "nope" } },
      validPrefix,
      toAb(validManifest),
    ),
    /Invalid memberManifest/,
  );

  // 3. Stray single-file items.parquet inside split manifest is matched and rejected
  const strayManifest = makeManifestBytes([
    {
      objectKey: "items.parquet",
      role: "table",
      sha256: "sha256:" + "b".repeat(64),
      byteSize: 50,
      recordCount: 5,
    },
    {
      objectKey: "items/year=2024/part-000000.parquet",
      role: "table",
      sha256: "sha256:" + "a".repeat(64),
      byteSize: 100,
      recordCount: 10,
    },
  ]);
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      {
        ...validTable,
        memberManifest: { key: "members.json", sha256: sha256(strayManifest), byteSize: strayManifest.length },
      },
      validPrefix,
      toAb(strayManifest),
    ),
    /count differs|partitionColumns/,
  );

  // 4. loadCatalog rejects invalid familyId/artifactDigest/prefix, falsy memberManifest: null, and members+sha256
  const runLoad = async (pubIndex, manifestHandler) => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.endsWith("/publication.v2.json")) return new Response(JSON.stringify(pubIndex), { status: 200 });
      if (manifestHandler) return manifestHandler(s);
      return new Response(validManifest, { status: 200 });
    };
    try {
      return await catalog.loadCatalog();
    } finally {
      globalThis.fetch = origFetch;
    }
  };

  // Bad prefix mismatch in loadCatalog
  await assert.rejects(
    runLoad({
      version: 2,
      families: {
        "ext-family": {
          prefix: "generations/other-family/" + digestHex,
          artifactDigest: digest,
          tables: { "items.parquet": validTable },
        },
      },
    }),
    /invalid family entry/,
  );

  // Falsy null memberManifest rejected (never falls through to single-file)
  await assert.rejects(
    runLoad({
      version: 2,
      families: {
        "ext-family": {
          prefix: validPrefix,
          artifactDigest: digest,
          tables: { "items.parquet": { ...validTable, memberManifest: null } },
        },
      },
    }),
    /invalid memberManifest/,
  );

  // Ambiguous members + sha256 rejected
  await assert.rejects(
    runLoad({
      version: 2,
      families: {
        "ext-family": {
          prefix: validPrefix,
          artifactDigest: digest,
          tables: {
            "items.parquet": {
              rows: 10,
              byteSize: 100,
              sha256: "sha256:" + "a".repeat(64),
              columns: [["id", "VARCHAR"], ["year", "VARCHAR"]],
              partitionColumns: ["year"],
              members: [{ key: "items/year=2024/part-000000.parquet", sha256: "sha256:" + "a".repeat(64), byteSize: 100, rows: 10 }],
            },
          },
        },
      },
    }),
    /ambiguous member declaration/,
  );

  // 5. Streaming overflow abort: a chunked ReadableStream producing more bytes than ref.byteSize is cancelled early!
  let pulledChunks = 0;
  let cancelled = false;
  await assert.rejects(
    runLoad(
      {
        version: 2,
        families: {
          "ext-family": {
            prefix: validPrefix,
            artifactDigest: digest,
            tables: { "items.parquet": validTable },
          },
        },
      },
      () => {
        const stream = new ReadableStream(
          {
            pull(controller) {
              pulledChunks += 1;
              controller.enqueue(new Uint8Array(validRef.byteSize));
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stream, { status: 200 });
      },
    ),
    /exceeds its byte limit/,
  );
  assert.equal(cancelled, true);
  assert.equal(pulledChunks, 2);
});

test("parseExternalTableMembers fails closed on tampered digest, size, count, totals, or bad paths", async () => {
  const prefix = `generations/ext-family/${"5".repeat(64)}`;
  const validManifest = makeManifestBytes([
    {
      objectKey: "items/year=2024/part-000000.parquet",
      role: "table",
      sha256: "sha256:" + "a".repeat(64),
      byteSize: 100,
      recordCount: 10,
    },
  ]);
  const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const baseTable = {
    rows: 10,
    byteSize: 100,
    columns: [["id", "VARCHAR"], ["year", "VARCHAR"]],
    partitionColumns: ["year"],
    memberCount: 1,
    memberManifest: {
      key: "members.json",
      sha256: sha256(validManifest),
      byteSize: validManifest.length,
    },
  };

  // Wrong digest
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      { ...baseTable, memberManifest: { ...baseTable.memberManifest, sha256: "sha256:" + "0".repeat(64) } },
      prefix,
      toAb(validManifest),
    ),
    /digest mismatch/,
  );

  // Wrong byteSize
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      { ...baseTable, memberManifest: { ...baseTable.memberManifest, byteSize: validManifest.length + 1 } },
      prefix,
      toAb(validManifest),
    ),
    /byteSize mismatch/,
  );

  // Wrong memberCount
  await assert.rejects(
    catalog.parseExternalTableMembers("items.parquet", { ...baseTable, memberCount: 2 }, prefix, toAb(validManifest)),
    /count differs/,
  );

  // Row total mismatch
  await assert.rejects(
    catalog.parseExternalTableMembers("items.parquet", { ...baseTable, rows: 11 }, prefix, toAb(validManifest)),
    /totals differ/,
  );

  // Unsafe traversal key
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      { ...baseTable, memberManifest: { ...baseTable.memberManifest, key: "../members.json" } },
      prefix,
      toAb(validManifest),
    ),
    /Invalid memberManifest/,
  );

  // Dot-segment partition value rejected
  const dotManifest = makeManifestBytes([
    {
      objectKey: "items/year=../part-000000.parquet",
      role: "table",
      sha256: "sha256:" + "a".repeat(64),
      byteSize: 100,
      recordCount: 10,
    },
  ]);
  await assert.rejects(
    catalog.parseExternalTableMembers(
      "items.parquet",
      {
        ...baseTable,
        memberManifest: { key: "members.json", sha256: sha256(dotManifest), byteSize: dotManifest.length },
      },
      prefix,
      toAb(dotManifest),
    ),
    /declared partition/,
  );
});

test("source-catalog detail reader accepts externalized memberManifest publication observations alongside legacy inline", () => {
  const generation = "sha256:" + "a".repeat(64);
  const item = {
    id: "bills",
    title: "Bills",
    statuses: ["published"],
    families: ["bill-family"],
    tables: ["bill_sections"],
    routeCount: 0,
    holdings: { aliases: 1, objects: 1, decodedBytes: 10, missing: 0 },
    periods: [],
    detailPath: "generations/a/collections/bills.json",
  };
  const baseDetail = {
    format: "spicy-source-collection",
    version: 1,
    generation,
    collection: item,
    routes: [],
    tables: [],
    files: { pages: [], total: 0 },
    planned: [],
    observations: [],
    relationships: [],
    publicationObservations: [
      {
        id: "obs-bill-family-1",
        family: "bill-family",
        captureAt: "2026-12-01T00:00:00Z",
        familyPublishedAt: "2026-12-01T00:00:00Z",
        serverDate: "2026-12-01T00:00:00Z",
        responseSha256: "sha256:" + "9".repeat(64),
        artifactDigest: generation,
        artifactPrefix: `generations/bill-family/${"a".repeat(64)}`,
        associationStatus: "exact-family",
        tables: [
          {
            table: "bill_sections.parquet",
            bytes: 2048,
            rows: 100,
            memberCount: 12,
            partitionColumns: ["congress"],
            memberManifest: {
              key: "members.json",
              sha256: "sha256:" + "b".repeat(64),
              byteSize: 4096,
            },
          },
        ],
      },
    ],
  };
  const parsed = sourceCatalog.parseCatalogDetail(baseDetail, generation, "bills");
  assert.equal(parsed.publicationObservations[0].tables[0].memberCount, 12);
  assert.equal(parsed.publicationObservations[0].tables[0].memberManifest.key, "members.json");

  // Rejects ambiguous table declaring both inline members and externalized memberManifest
  const ambiguous = structuredClone(baseDetail);
  ambiguous.publicationObservations[0].tables[0].members = [
    { key: "bill_sections/congress=118/part-000000.parquet", sha256: "sha256:" + "c".repeat(64), bytes: 2048, rows: 100 },
  ];
  assert.throws(() => sourceCatalog.parseCatalogDetail(ambiguous, generation, "bills"));
});
