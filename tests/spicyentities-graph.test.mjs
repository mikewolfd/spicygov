import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import {
  parseStrictRangeHeader,
  resolveAllowlistedKey,
  serveEntitiesGraph,
} from '../deploy/entities-graph/worker.js';

async function loadTsModule(entryPoint) {
  const { outputFiles } = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}

const graph = await loadTsModule('lib/spicyentities-graph.ts');
const workerMod = await loadTsModule('lib/spicyentities-worker.ts');

const STRICT = graph.FLAG_IS_CURRENT | graph.FLAG_IS_LINK | graph.FLAG_IS_STRICT_LINK; // 97
const ASSUMED_OPEN = graph.FLAG_IS_CURRENT | graph.FLAG_ASSUMED_OPEN | graph.FLAG_IS_LINK; // 35
const SOURCE_CONFLICT = graph.FLAG_IS_CURRENT | graph.FLAG_SOURCE_CONFLICT | graph.FLAG_CONFLICT; // 21
const CYCLE_QUARANTINED = graph.FLAG_IS_CURRENT | graph.FLAG_CYCLE_QUARANTINED | graph.FLAG_CONFLICT; // 25
const HISTORICAL = 0;

function makeNode(idx, id, name, strictDeg, linkDeg = strictDeg, kind = 1) {
  return {
    node_idx: idx,
    entity_id: id,
    entity_kind: kind,
    canonical_name: name,
    strict_degree: strictDeg,
    link_degree: linkDeg,
  };
}

test('bitmask validation enforces exact SpicyEntities flags and rejects reserved bit 7 or inconsistent conflict/link bits', () => {
  for (const ok of [STRICT, ASSUMED_OPEN, SOURCE_CONFLICT, CYCLE_QUARANTINED, HISTORICAL]) {
    assert.doesNotThrow(() => graph.validateEdgeFlags(ok));
  }

  // Reserved bit 7 is always refused
  assert.throws(() => graph.validateEdgeFlags(graph.FLAG_RESERVED_BIT7 | STRICT), /Reserved bit 7/);
  assert.throws(() => graph.validateEdgeFlags(graph.FLAG_RESERVED_BIT7), /Reserved bit 7/);

  // Inconsistent conflict/link/strict bits refused
  assert.throws(() => graph.validateEdgeFlags(graph.FLAG_CONFLICT | STRICT), /Bitmask invariant/);
  assert.throws(() => graph.validateEdgeFlags(graph.FLAG_CYCLE_QUARANTINED | graph.FLAG_IS_LINK), /Bitmask invariant/);
  assert.throws(() => graph.validateEdgeFlags(graph.FLAG_IS_CURRENT | graph.FLAG_ASSUMED_OPEN | graph.FLAG_IS_LINK | graph.FLAG_IS_STRICT_LINK), /Bitmask invariant/);

  // Defense-in-depth runtime predicate NEVER traverses conflict, cycle_quarantined, or reserved bit 7
  assert.equal(graph.isEdgeTraversable(STRICT, false), true);
  assert.equal(graph.isEdgeTraversable(ASSUMED_OPEN, false), false);
  assert.equal(graph.isEdgeTraversable(ASSUMED_OPEN, true), true);
  assert.equal(graph.isEdgeTraversable(SOURCE_CONFLICT, true), false);
  assert.equal(graph.isEdgeTraversable(CYCLE_QUARANTINED, true), false);
  assert.equal(graph.isEdgeTraversable(graph.FLAG_CONFLICT | STRICT, true), false);
  assert.equal(graph.isEdgeTraversable(graph.FLAG_CYCLE_QUARANTINED | STRICT, true), false);
  assert.equal(graph.isEdgeTraversable(graph.FLAG_RESERVED_BIT7 | STRICT, true), false);
});

test('BiBFS enforces strict_links default, assumed_open opt-in, and HARD NEVER-TRAVERSE on conflict and cycle_quarantined edges', () => {
  const vocab = ['lobbies_for', 'officer_of', 'subsidiary_of'];
  const nodes = [
    makeNode(0, 'org:src', 'Source Corp', 2, 3),
    makeNode(1, 'org:conflict_mid', 'Conflicted Node', 2, 2),
    makeNode(2, 'org:cycle_mid', 'Quarantined Cycle Node', 2, 2),
    makeNode(3, 'org:assumed_mid', 'Assumed Open Node', 1, 2),
    makeNode(4, 'org:dst', 'Target Corp', 2, 3),
  ];
  const edges = [
    // Conflict path (2 hops) — MUST NEVER be traversed
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 2, flags: SOURCE_CONFLICT },
    { edge_idx: 1, src_idx: 1, dst_idx: 4, rel_type_id: 2, flags: STRICT },
    // Cycle-quarantined path (2 hops) — MUST NEVER be traversed
    { edge_idx: 2, src_idx: 0, dst_idx: 2, rel_type_id: 2, flags: CYCLE_QUARANTINED },
    { edge_idx: 3, src_idx: 2, dst_idx: 4, rel_type_id: 2, flags: STRICT },
    // Assumed-open path (2 hops) — ONLY traversed when includeAssumedOpen = true
    { edge_idx: 4, src_idx: 0, dst_idx: 3, rel_type_id: 1, flags: ASSUMED_OPEN },
    { edge_idx: 5, src_idx: 3, dst_idx: 4, rel_type_id: 0, flags: STRICT },
  ];

  const csr = graph.buildCsrGraph(nodes, edges, vocab);

  // Default strict_links finds zero paths
  const strictRes = graph.findShortestPaths(csr, {
    srcEntityId: 'org:src',
    dstEntityId: 'org:dst',
  });
  assert.equal(strictRes.found, false);
  assert.equal(strictRes.mode, 'strict_links');
  assert.equal(strictRes.paths.length, 0);

  // Opt-in includeAssumedOpen finds ONLY the assumed_open path (never conflict or cycle!)
  const openRes = graph.findShortestPaths(csr, {
    srcEntityId: 'org:src',
    dstEntityId: 'org:dst',
    includeAssumedOpen: true,
  });
  assert.equal(openRes.found, true);
  assert.equal(openRes.mode, 'links_with_assumed_open');
  assert.equal(openRes.paths.length, 1);
  assert.deepEqual(openRes.paths[0].entityIds, ['org:src', 'org:assumed_mid', 'org:dst']);
  assert.equal(openRes.paths[0].hopsDetail[0].assumedOpen, true);
  assert.equal(openRes.paths[0].hopsDetail[1].assumedOpen, false);
});

test('Two-Tier Progressive Hub-Capped BiBFS allows hub arrival/departure, blocks hub transit in Tier 1, and falls back to Tier 2', () => {
  const vocab = ['lobbies_for'];
  const nodes = [
    // Source endpoint itself is a megahub (deg 900) — departure MUST STILL BE ALLOWED in Tier 1!
    makeNode(0, 'org:mega_src', 'Mega Source Hub', 900),
    // Intermediate hub exceeding Tier 1 cap (deg 400 > 250, <= 5000)
    makeNode(1, 'org:mid_hub', 'Intermediate Megahub', 400),
    // Tight low-degree institutional intermediaries (deg 4)
    makeNode(2, 'org:tight_a', 'Tight Institution A', 4),
    makeNode(3, 'org:tight_b', 'Tight Institution B', 4),
    // Target endpoint is ALSO a megahub (deg 800) — arrival MUST STILL BE ALLOWED in Tier 1!
    makeNode(4, 'org:mega_dst', 'Mega Target Hub', 800),
    // Isolated destination reachable ONLY through mid_hub
    makeNode(5, 'org:tier2_only_dst', 'Tier-2 Target', 3),
    // Super-hub exceeding Tier 2 cap (deg 9000 > 5000)
    makeNode(6, 'org:super_hub', 'Super Hub 9000', 9000),
    makeNode(7, 'org:blocked_dst', 'Blocked Behind Super Hub', 2),
  ];

  const edges = [
    // 2-hop path through mid_hub (blocked in Tier 1)
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: STRICT },
    { edge_idx: 1, src_idx: 1, dst_idx: 4, rel_type_id: 0, flags: STRICT },
    // 3-hop path through tight nodes (allowed in Tier 1!)
    { edge_idx: 2, src_idx: 0, dst_idx: 2, rel_type_id: 0, flags: STRICT },
    { edge_idx: 3, src_idx: 2, dst_idx: 3, rel_type_id: 0, flags: STRICT },
    { edge_idx: 4, src_idx: 3, dst_idx: 4, rel_type_id: 0, flags: STRICT },
    // Tier-2-only path via mid_hub (deg 400)
    { edge_idx: 5, src_idx: 1, dst_idx: 5, rel_type_id: 0, flags: STRICT },
    // Blocked-even-in-Tier-2 path via super_hub (deg 9000)
    { edge_idx: 6, src_idx: 0, dst_idx: 6, rel_type_id: 0, flags: STRICT },
    { edge_idx: 7, src_idx: 6, dst_idx: 7, rel_type_id: 0, flags: STRICT },
  ];

  const csr = graph.buildCsrGraph(nodes, edges, vocab);

  // Query 1: mega_src -> mega_dst uses Tier 1 tight 3-hop path and skips mid_hub!
  const tier1Res = graph.findShortestPaths(csr, {
    srcEntityId: 'org:mega_src',
    dstEntityId: 'org:mega_dst',
  });
  assert.equal(tier1Res.found, true);
  assert.equal(tier1Res.tierUsed, 1);
  assert.equal(tier1Res.hubCapUsed, 250);
  assert.ok(tier1Res.hubNodesSkipped >= 1);
  assert.deepEqual(tier1Res.paths[0].entityIds, ['org:mega_src', 'org:tight_a', 'org:tight_b', 'org:mega_dst']);

  // Query 2: mega_src -> tier2_only_dst falls back automatically to Tier 2 (hub cap 5000)
  const tier2Res = graph.findShortestPaths(csr, {
    srcEntityId: 'org:mega_src',
    dstEntityId: 'org:tier2_only_dst',
  });
  assert.equal(tier2Res.found, true);
  assert.equal(tier2Res.tierUsed, 2);
  assert.equal(tier2Res.hubCapUsed, 5000);
  assert.deepEqual(tier2Res.paths[0].entityIds, ['org:mega_src', 'org:mid_hub', 'org:tier2_only_dst']);

  // Query 3: mega_src -> blocked_dst cannot cross deg 9000 super_hub
  const blockedRes = graph.findShortestPaths(csr, {
    srcEntityId: 'org:mega_src',
    dstEntityId: 'org:blocked_dst',
  });
  assert.equal(blockedRes.found, false);
  assert.equal(blockedRes.paths.length, 0);
});

test('deterministic path ranking orders by hops ASC, log2(deg) weight ASC, nodeIndices ASC, and lowest parallel edge_idx', () => {
  const vocab = ['lobbies_for', 'subsidiary_of'];
  const nodes = [
    makeNode(0, 'org:a', 'A', 5),
    makeNode(1, 'org:mid_high_deg', 'High Deg Mid', 64), // log2(64) = 6
    makeNode(2, 'org:mid_tie_low_idx', 'Tie Mid Low Idx', 8), // log2(8) = 3
    makeNode(3, 'org:mid_tie_high_idx', 'Tie Mid High Idx', 8), // log2(8) = 3
    makeNode(4, 'org:z', 'Z', 5),
  ];
  const edges = [
    // Parallel edges between 0 and 2: edge_idx 10 and 2 — must deterministically choose edge_idx 2!
    { edge_idx: 10, src_idx: 0, dst_idx: 2, rel_type_id: 0, flags: STRICT },
    { edge_idx: 2, src_idx: 0, dst_idx: 2, rel_type_id: 0, flags: STRICT },
    { edge_idx: 3, src_idx: 2, dst_idx: 4, rel_type_id: 0, flags: STRICT },

    // Equal weight tie via node 3 (higher node_idx than 2 -> must rank AFTER node 2)
    { edge_idx: 4, src_idx: 0, dst_idx: 3, rel_type_id: 0, flags: STRICT },
    { edge_idx: 5, src_idx: 3, dst_idx: 4, rel_type_id: 0, flags: STRICT },

    // Heavier hub weight via node 1 (log2(64) = 6 > 3 -> must rank LAST)
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: STRICT },
    { edge_idx: 1, src_idx: 1, dst_idx: 4, rel_type_id: 1, flags: STRICT },
  ];

  const csr = graph.buildCsrGraph(nodes, edges, vocab);
  const res = graph.findShortestPaths(csr, {
    srcEntityId: 'org:a',
    dstEntityId: 'org:z',
    maxPaths: 5,
  });

  assert.equal(res.paths.length, 3);
  assert.deepEqual(res.paths[0].nodeIndices, [0, 2, 4]);
  assert.deepEqual(res.paths[0].edgeIndices, [2, 3]); // lowest parallel edge_idx = 2!
  assert.equal(res.paths[0].pathWeight, 3);

  assert.deepEqual(res.paths[1].nodeIndices, [0, 3, 4]);
  assert.equal(res.paths[1].pathWeight, 3);

  assert.deepEqual(res.paths[2].nodeIndices, [0, 1, 4]);
  assert.equal(res.paths[2].pathWeight, 6);

  // Family filter: selecting strictly lobbying_fara drops node 1's subsidiary_of edge!
  const lobbyingOnly = graph.findShortestPaths(csr, {
    srcEntityId: 'org:a',
    dstEntityId: 'org:z',
    relationshipFamilies: ['lobbying_fara'],
  });
  assert.equal(lobbyingOnly.paths.length, 2);
  assert.equal(lobbyingOnly.paths.some(p => p.nodeIndices.includes(1)), false);

  // Stage 2 multi-length enumeration + exact edge direction parity (`dir` relative to src -> dst)
  const multiNodes = [
    makeNode(0, 'org:s', 'S', 2),
    makeNode(1, 'org:m1', 'M1', 2),
    makeNode(2, 'org:m2', 'M2', 2),
    makeNode(3, 'org:m3', 'M3', 2),
    makeNode(4, 'org:t', 'T', 2),
  ];
  const multiEdges = [
    // 2-hop path: 0 -> 1 <- 4  (dirs should be [+1, -1])
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: STRICT },
    { edge_idx: 1, src_idx: 4, dst_idx: 1, rel_type_id: 0, flags: STRICT },
    // 3-hop path: 0 -> 2 -> 3 <- 4 (dirs should be [+1, +1, -1])
    { edge_idx: 2, src_idx: 0, dst_idx: 2, rel_type_id: 0, flags: STRICT },
    { edge_idx: 3, src_idx: 2, dst_idx: 3, rel_type_id: 0, flags: STRICT },
    { edge_idx: 4, src_idx: 4, dst_idx: 3, rel_type_id: 0, flags: STRICT },
  ];
  const multiCsr = graph.buildCsrGraph(multiNodes, multiEdges, vocab);
  const multiRes = graph.findShortestPaths(multiCsr, {
    srcEntityId: 'org:s',
    dstEntityId: 'org:t',
    maxPaths: 5,
    maxHops: 4,
  });
  assert.equal(multiRes.paths.length, 2);
  assert.deepEqual(multiRes.paths[0].nodeIndices, [0, 1, 4]);
  assert.deepEqual(multiRes.paths[0].edgeDirs, [1, -1]);
  assert.deepEqual(multiRes.paths[1].nodeIndices, [0, 2, 3, 4]);
  assert.deepEqual(multiRes.paths[1].edgeDirs, [1, 1, -1]);
});

test('Web Worker handler decodes real ZSTD CSR Parquet shards and serves BiBFS + node search', async () => {
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

nodes = pa.table({
    "node_idx": pa.array([0, 1, 2], type=pa.int32()),
    "entity_id": pa.array(["org:alpha", "person:bridge", "org:omega"], type=pa.string()),
    "entity_kind": pa.array([1, 0, 1], type=pa.int8()),
    "canonical_name": pa.array(["Alpha Energy", "Jordan Bridge", "Omega Grid"], type=pa.string()),
    "strict_degree": pa.array([1, 2, 1], type=pa.int32()),
    "link_degree": pa.array([1, 2, 1], type=pa.int32()),
})
topo = pa.table({
    "edge_idx": pa.array([0, 1], type=pa.int32()),
    "src_idx": pa.array([1, 1], type=pa.int32()),
    "dst_idx": pa.array([0, 2], type=pa.int32()),
    "rel_type_id": pa.array([0, 1], type=pa.int16()),
    "flags": pa.array([97, 97], type=pa.uint8()),
}).replace_schema_metadata({
    b"spicyentities.rel_type_vocab": json.dumps(["director_of", "lobbies_for"]).encode("utf-8"),
})

def encode(tbl):
    b = io.BytesIO()
    pq.write_table(tbl, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

print(json.dumps({"nodes": encode(nodes), "topo": encode(topo)}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const { nodes: nodesB64, topo: topoB64 } = JSON.parse(proc.stdout);

  const nodesBuf = Buffer.from(nodesB64, 'base64');
  const topoBuf = Buffer.from(topoB64, 'base64');

  const loadRes = await workerMod.handleWorkerRequest({
    type: 'load-buffers',
    requestId: 'req-1',
    shardKey: 'test:all',
    nodesBuffer: nodesBuf.buffer.slice(nodesBuf.byteOffset, nodesBuf.byteOffset + nodesBuf.byteLength),
    topologyBuffer: topoBuf.buffer.slice(topoBuf.byteOffset, topoBuf.byteOffset + topoBuf.byteLength),
  });
  assert.equal(loadRes.type, 'shard-ready');
  assert.equal(loadRes.numNodes, 3);
  assert.equal(loadRes.numEdges, 2);

  const searchRes = await workerMod.handleWorkerRequest({
    type: 'search-paths',
    requestId: 'req-2',
    shardKey: 'test:all',
    options: { srcEntityId: 'org:alpha', dstEntityId: 'org:omega' },
  });
  assert.equal(searchRes.type, 'paths-result');
  assert.equal(searchRes.result.found, true);
  assert.deepEqual(searchRes.result.paths[0].entityIds, ['org:alpha', 'person:bridge', 'org:omega']);
  assert.equal(searchRes.result.paths[0].hopsDetail[0].relationshipType, 'director_of');
  assert.equal(searchRes.result.paths[0].hopsDetail[1].relationshipType, 'lobbies_for');

  const acRes = await workerMod.handleWorkerRequest({
    type: 'search-nodes',
    requestId: 'req-3',
    shardKey: 'test:all',
    query: 'jordan',
  });
  assert.equal(acRes.type, 'nodes-result');
  assert.equal(acRes.hits[0].entityId, 'person:bridge');

  const egoRes = await workerMod.handleWorkerRequest({
    type: 'ego-network',
    requestId: 'req-ego',
    shardKey: 'test:all',
    options: { entityId: 'org:alpha' },
  });
  assert.equal(egoRes.type, 'ego-network-result');
  assert.equal(egoRes.result.found, true);
  assert.equal(egoRes.result.totalDirectNeighbors, 1);
  assert.equal(egoRes.result.clusters[0].family, 'boards_leadership');
  assert.equal(egoRes.result.sharedPeers.length, 1);
  assert.equal(egoRes.result.sharedPeers[0].entityId, 'org:omega');
  assert.equal(egoRes.result.sharedPeers[0].sharedCount, 1);
  assert.equal(egoRes.result.sharedPeers[0].sharedConnectors[0].entityId, 'person:bridge');

  // P1-4: unknown and malformed worker requests return structured error responses instead of hanging
  const unknownRes = await workerMod.handleWorkerRequest({
    type: 'unsupported-op',
    requestId: 'req-unknown',
  });
  assert.equal(unknownRes.type, 'error');
  assert.equal(unknownRes.requestId, 'req-unknown');
  assert.match(unknownRes.message, /Unsupported worker request type/);

  const malformedRes = await workerMod.handleWorkerRequest(null);
  assert.equal(malformedRes.type, 'error');
  assert.equal(malformedRes.requestId, '');
});

test('deploy/entities-graph worker enforces strict path allowlist, bounded Range/ETag, and fail-closed redirect refusal', async () => {
  // Path allowlist checks
  assert.equal(resolveAllowlistedKey('/entities-graph/publication.v2.json')?.key, 'publication.v2.json');
  assert.equal(
    resolveAllowlistedKey('/entities-graph/power_diff/seed-v70__to__seed-v71.v1.json')?.key,
    'power_diff/seed-v70__to__seed-v71.v1.json',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/graph_topology_lobbying_fara.parquet')?.key,
    'releases/seed-v71/graph_topology_lobbying_fara.parquet',
  );
  // Real publish_public.py v2 nested graph/ family shard layout + judgements & lifecycle tables
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/graph/graph_topology_ownership_control.parquet')?.key,
    'releases/seed-v71/graph/graph_topology_ownership_control.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/entity_judgements.parquet')?.key,
    'releases/seed-v71/entity_judgements.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/entity_lifecycle_events.parquet')?.key,
    'releases/seed-v71/entity_lifecycle_events.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/witness_appearance_decisions.parquet')?.key,
    'releases/seed-v71/witness_appearance_decisions.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/derived_ultimate_controllers.parquet')?.key,
    'releases/seed-v71/derived_ultimate_controllers.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/tables/organizations/part-0.parquet')?.key,
    'releases/seed-v71/tables/organizations/part-0.parquet',
  );
  // P1-2: real publish_public.py flat and Hive-sharded layouts
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/organizations.parquet')?.key,
    'releases/seed-v71/organizations.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/projected_relationships/relationship_type=lobbies_for/part-0.parquet')?.key,
    'releases/seed-v71/projected_relationships/relationship_type=lobbies_for/part-0.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v71/search_entities/shard_bucket=0/part-0.parquet')?.key,
    'releases/seed-v71/search_entities/shard_bucket=0/part-0.parquet',
  );

  // Active CSR & 6th family (grants_payments) + optional per-family nodes allowlist checks
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph_topology_active.parquet')?.key,
    'releases/seed-v73/graph_topology_active.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph_nodes_active.parquet')?.key,
    'releases/seed-v73/graph_nodes_active.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph/graph_topology_active.parquet')?.key,
    'releases/seed-v73/graph/graph_topology_active.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph/graph_nodes_active.parquet')?.key,
    'releases/seed-v73/graph/graph_nodes_active.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph/graph_topology_grants_payments.parquet')?.key,
    'releases/seed-v73/graph/graph_topology_grants_payments.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph/graph_nodes_grants_payments.parquet')?.key,
    'releases/seed-v73/graph/graph_nodes_grants_payments.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph_topology_grants_payments.parquet')?.key,
    'releases/seed-v73/graph_topology_grants_payments.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph_nodes_grants_payments.parquet')?.key,
    'releases/seed-v73/graph_nodes_grants_payments.parquet',
  );
  assert.equal(
    resolveAllowlistedKey('/entities-graph/releases/seed-v73/graph/graph_topology_sanctions_exclusions.parquet')?.key,
    'releases/seed-v73/graph/graph_topology_sanctions_exclusions.parquet',
  );

  // Forbidden paths rejected before upstream
  for (const badPath of [
    '/entities-graph/../secret.json',
    '/entities-graph/%2e%2e/secret.json',
    '/entities-graph/releases/../seed-v73/graph_topology_active.parquet',
    '/entities-graph/releases/seed-v73/%2e%2e/graph_nodes_active.parquet',
    '/entities-graph/releases/bad slug/graph_nodes_active.parquet',
    '/entities-graph/releases/seed-v71/review_queue.parquet',
    '/entities-graph/releases/seed-v71/review_queue/part-0.parquet',
    '/entities-graph/releases/seed-v71/tables/review_queue/part-0.parquet',
    '/entities-graph/releases/seed-v71/tables/entity_relationships/part-0.parquet',
    '/entities-graph/releases/seed-v71/graph_topology_unknown_family.parquet',
    '/entities-graph/releases/seed-v73/graph_nodes_unknown_family.parquet',
    '/entities-graph/releases/seed-v71/graph/graph_topology_unknown.parquet',
    '/entities-graph/releases/seed-v73/graph/graph_nodes_unknown.parquet',
    '/entities-graph/releases/seed-v73/graph/graph_topology_active_evil.parquet',
    '/entities-graph/releases/seed-v73/graph_nodes_active.json',
    '/entities-graph/releases/seed-v71/graph/evil.parquet',
    '/entities-graph/releases/seed-v71/graph/sub/graph_topology_lobbying_fara.parquet',
    '/entities-graph/releases/seed-v73/graph/sub/graph_topology_grants_payments.parquet',
    '/other-prefix/publication.v2.json',
  ]) {
    assert.equal(resolveAllowlistedKey(badPath), null, badPath);
  }

  // Range parser bounds (<= 20 MiB single explicit or suffix span)
  assert.deepEqual(parseStrictRangeHeader('bytes=0-1023'), {
    kind: 'explicit',
    start: 0,
    end: 1023,
    span: 1024,
    header: 'bytes=0-1023',
  });
  assert.deepEqual(parseStrictRangeHeader('bytes=-64'), {
    kind: 'suffix',
    length: 64,
    span: 64,
    header: 'bytes=-64',
  });
  assert.equal(parseStrictRangeHeader('bytes=0-10, 20-30'), null);
  assert.equal(parseStrictRangeHeader(`bytes=0-${25 * 1024 * 1024}`), null);
  assert.equal(parseStrictRangeHeader(`bytes=-${25 * 1024 * 1024}`), null);

  // Successful bounded 206 Range proxy strips cookies and preserves ETag/CORS
  const reqUrl = 'https://worker.example/entities-graph/releases/seed-v71/graph_topology_lobbying_fara.parquet';
  const ok206 = await serveEntitiesGraph(
    new Request(reqUrl, {
      headers: {
        Range: 'bytes=0-9',
        'If-Range': '"abc123"',
        Cookie: 'session=secret',
      },
    }),
    { UPSTREAM_BASE: 'https://data.spicygov.ai/spicyentities/' },
    async (url, opts) => {
      assert.equal(url.href, 'https://data.spicygov.ai/spicyentities/releases/seed-v71/graph_topology_lobbying_fara.parquet');
      assert.equal(opts.redirect, 'manual');
      assert.equal(opts.headers.get('Cookie'), null);
      assert.equal(opts.headers.get('Range'), 'bytes=0-9');
      assert.equal(opts.headers.get('If-Range'), '"abc123"');
      return new Response('0123456789', {
        status: 206,
        headers: {
          ETag: '"abc123"',
          'Content-Length': '10',
          'Content-Range': 'bytes 0-9/100',
        },
      });
    },
  );
  assert.equal(ok206.status, 206);
  assert.equal(ok206.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(ok206.headers.get('ETag'), '"abc123"');
  assert.equal(await ok206.text(), '0123456789');

  // Refuses upstream redirect (502), missing ETag (502), disallowed path (404), invalid method (405), oversized Range (416)
  const redir502 = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=0-9' } }),
    {},
    async () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
  );
  assert.equal(redir502.status, 502);

  const noEtag502 = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=0-9' } }),
    {},
    async () => new Response('0123456789', { status: 206, headers: { 'Content-Length': '10', 'Content-Range': 'bytes 0-9/100' } }),
  );
  assert.equal(noEtag502.status, 502);

  // P1-2: reject unsolicited 206 without Range, 200 on unconditional Range, missing Content-Length,
  // rEnd >= rTotal on explicit range, and truncated suffix range!
  const unsolicited206 = await serveEntitiesGraph(
    new Request(reqUrl),
    {},
    async () => new Response('0123456789', { status: 206, headers: { ETag: '"abc123"', 'Content-Length': '10', 'Content-Range': 'bytes 0-9/100' } }),
  );
  assert.equal(unsolicited206.status, 502);

  const ignoredRange200 = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=0-9' } }),
    {},
    async () => new Response('full-body', { status: 200, headers: { ETag: '"abc123"', 'Content-Length': '9' } }),
  );
  assert.equal(ignoredRange200.status, 502);

  const missingCl200 = await serveEntitiesGraph(
    new Request(reqUrl),
    {},
    async () => new Response('chunked-body', { status: 200, headers: { ETag: '"abc123"' } }),
  );
  assert.equal(missingCl200.status, 502);

  const missingCl206 = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=0-9' } }),
    {},
    async () => new Response('0123456789', { status: 206, headers: { ETag: '"abc123"', 'Content-Range': 'bytes 0-9/100' } }),
  );
  assert.equal(missingCl206.status, 502);

  const outOfTotalRange = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=0-99' } }),
    {},
    async () => new Response('x'.repeat(100), { status: 206, headers: { ETag: '"abc123"', 'Content-Length': '100', 'Content-Range': 'bytes 0-99/50' } }),
  );
  assert.equal(outOfTotalRange.status, 502);

  const shortSuffixRange = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=-64' } }),
    {},
    async () => new Response('x'.repeat(10), { status: 206, headers: { ETag: '"abc123"', 'Content-Length': '10', 'Content-Range': 'bytes 990-999/1000' } }),
  );
  assert.equal(shortSuffixRange.status, 502);

  const okSuffixRange = await serveEntitiesGraph(
    new Request(reqUrl, { headers: { Range: 'bytes=-64' } }),
    {},
    async () => new Response('x'.repeat(64), { status: 206, headers: { ETag: '"abc123"', 'Content-Length': '64', 'Content-Range': 'bytes 936-999/1000' } }),
  );
  assert.equal(okSuffixRange.status, 206);

  // Verify 200 full-object proxy on active CSR + grants_payments family shards and 404 on unknown/traversal
  for (const relKey of [
    'releases/seed-v73/graph_topology_active.parquet',
    'releases/seed-v73/graph_nodes_active.parquet',
    'releases/seed-v73/graph/graph_topology_grants_payments.parquet',
    'releases/seed-v73/graph/graph_nodes_grants_payments.parquet',
  ]) {
    const res200 = await serveEntitiesGraph(
      new Request(`https://worker.example/entities-graph/${relKey}`),
      { UPSTREAM_BASE: 'https://data.spicygov.ai/spicyentities/' },
      async (url, opts) => {
        assert.equal(url.href, `https://data.spicygov.ai/spicyentities/${relKey}`);
        assert.equal(opts.redirect, 'manual');
        return new Response('PAR1', {
          status: 200,
          headers: {
            ETag: '"v73etag"',
            'Content-Length': '4',
          },
        });
      },
    );
    assert.equal(res200.status, 200, relKey);
    assert.equal(res200.headers.get('Content-Type'), 'application/vnd.apache.parquet');
    assert.equal(res200.headers.get('X-SpicyEntities-Object'), relKey);
    assert.equal(res200.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(await res200.text(), 'PAR1');
  }

  const unexpected = () => assert.fail('must not call upstream');
  assert.equal(
    (await serveEntitiesGraph(new Request('https://worker.example/entities-graph/releases/seed-v71/tables/review_queue/part-0.parquet'), {}, unexpected)).status,
    404,
  );
  assert.equal(
    (await serveEntitiesGraph(new Request('https://worker.example/entities-graph/releases/seed-v73/graph/graph_nodes_unknown.parquet'), {}, unexpected)).status,
    404,
  );
  assert.equal(
    (await serveEntitiesGraph(new Request('https://worker.example/entities-graph/releases/%2e%2e/graph_nodes_active.parquet'), {}, unexpected)).status,
    404,
  );
  assert.equal((await serveEntitiesGraph(new Request(reqUrl, { method: 'POST' }), {}, unexpected)).status, 405);
  assert.equal(
    (await serveEntitiesGraph(new Request(reqUrl, { headers: { Range: `bytes=0-${30 * 1024 * 1024}` } }), {}, unexpected)).status,
    416,
  );
});

test('classifyRelationshipFamily pins all 6 families and canonical seed-v73 predicate map with 0 other fallthroughs', () => {
  assert.deepEqual(
    Array.from(graph.RELATIONSHIP_FAMILY_IDS).sort(),
    [
      'boards_leadership',
      'grants_payments',
      'lobbying_fara',
      'ownership_control',
      'revolving_door_hearings',
      'sanctions_exclusions',
    ],
  );

  // Complete canonical seed-v73 predicate map (99 canonical + 25 legacy aliases = 124 entries across 6 families).
  const expectedAll = {
    // lobbying_fara (25)
    affiliated_organization: 'lobbying_fara',
    commented_on_agency: 'lobbying_fara',
    fara_agent_at: 'lobbying_fara',
    fara_agent_for: 'lobbying_fara',
    fara_foreign_principal: 'lobbying_fara',
    fara_registered_for: 'lobbying_fara',
    fara_represents_principal: 'lobbying_fara',
    filed_at_fcc: 'lobbying_fara',
    foreign_entity_interest: 'lobbying_fara',
    lobbied_agency: 'lobbying_fara',
    lobbied_bill_sponsored_by: 'lobbying_fara',
    lobbied_for: 'lobbying_fara',
    lobbies_for: 'lobbying_fara',
    lobbyist_at: 'lobbying_fara',
    lobbyist_connected_pac: 'lobbying_fara',
    lobbyist_conviction_recorded: 'lobbying_fara',
    oira_meeting_with: 'lobbying_fara',
    represented_before_fcc: 'lobbying_fara',
    represented_commenter: 'lobbying_fara',
    represents_foreign_principal: 'lobbying_fara',
    sponsored_official_travel: 'lobbying_fara',
    state_lobbied_bill: 'lobbying_fara',
    state_lobbies_for: 'lobbying_fara',
    state_lobbyist_at: 'lobbying_fara',
    union_persuader_for: 'lobbying_fara',

    // boards_leadership (32)
    affiliated_committee: 'boards_leadership',
    audited_by: 'boards_leadership',
    authorized_committee: 'boards_leadership',
    board_member_of: 'boards_leadership',
    chair_of: 'boards_leadership',
    cms_managing_control_of: 'boards_leadership',
    connected_organization: 'boards_leadership',
    director_of: 'boards_leadership',
    electioneering_about_candidate: 'boards_leadership',
    employed_by: 'boards_leadership',
    executive_of: 'boards_leadership',
    fed_reserve_director_of: 'boards_leadership',
    fiduciary_of: 'boards_leadership',
    former_insider_role_of: 'boards_leadership',
    insider_other_role_of: 'boards_leadership',
    joint_fundraising_participant: 'boards_leadership',
    leadership_pac_sponsor: 'boards_leadership',
    linked_candidate_committee: 'boards_leadership',
    member_of: 'boards_leadership',
    nonprofit_officer_or_director_of: 'boards_leadership',
    officer_of: 'boards_leadership',
    opposes_candidate: 'boards_leadership',
    plan_service_provider_for: 'boards_leadership',
    political_org_director_of: 'boards_leadership',
    principal_campaign_committee: 'boards_leadership',
    sec_13f_manager_of: 'boards_leadership',
    sec_ncen_adviser_of: 'boards_leadership',
    state_corporate_manager_of: 'boards_leadership',
    supports_candidate: 'boards_leadership',
    trustee_of: 'boards_leadership',
    university_president_of: 'boards_leadership',
    utility_interlock_director_of: 'boards_leadership',

    // ownership_control (30)
    affiliated_exempt_org: 'ownership_control',
    bank_holding_parent_of: 'ownership_control',
    beneficial_owner_of: 'ownership_control',
    broadcast_licensee_of: 'ownership_control',
    cms_chow_successor_of: 'ownership_control',
    cms_direct_owner_of: 'ownership_control',
    cms_indirect_owner_of: 'ownership_control',
    cms_ma_parent_of: 'ownership_control',
    controlled_by_exempt_org: 'ownership_control',
    epa_tri_parent_of: 'ownership_control',
    fiscally_sponsored_by: 'ownership_control',
    gleif_direct_parent: 'ownership_control',
    gleif_fund_managed_by: 'ownership_control',
    gleif_subfund_of: 'ownership_control',
    gleif_ultimate_parent: 'ownership_control',
    majority_owned_by: 'ownership_control',
    nuclear_licensee_of: 'ownership_control',
    owned_by: 'ownership_control',
    parent_of: 'ownership_control',
    pudl_ex21_subsidiary_of: 'ownership_control',
    related_taxable_org: 'ownership_control',
    ror_parent_of: 'ownership_control',
    ror_successor_of: 'ownership_control',
    sec_adv_direct_owner_of: 'ownership_control',
    sec_adv_indirect_owner_of: 'ownership_control',
    state_charter_merged_into: 'ownership_control',
    subsidiary_of: 'ownership_control',
    telecom_holding_parent_of: 'ownership_control',
    ten_percent_owner_of: 'ownership_control',
    ultimate_parent: 'ownership_control',

    // grants_payments (5)
    election_vendor_paid_by: 'grants_payments',
    granted_to: 'grants_payments',
    manufactures_covered_drug: 'grants_payments',
    paid_vendor: 'grants_payments',
    pharma_payment_to_hospital: 'grants_payments',

    // sanctions_exclusions (12)
    blocked_by: 'sanctions_exclusions',
    debarred_by: 'sanctions_exclusions',
    designated_by: 'sanctions_exclusions',
    enforcement_action_against: 'sanctions_exclusions',
    excluded_by: 'sanctions_exclusions',
    excluded_by_agency: 'sanctions_exclusions',
    fec_enforcement_respondent: 'sanctions_exclusions',
    ofac_related_to: 'sanctions_exclusions',
    ofac_sdn: 'sanctions_exclusions',
    protested_procurement_at: 'sanctions_exclusions',
    sam_exclusion: 'sanctions_exclusions',
    sanctioned_by: 'sanctions_exclusions',

    // revolving_door_hearings (20)
    appointed_by: 'revolving_door_hearings',
    appointed_to: 'revolving_door_hearings',
    committee_member: 'revolving_door_hearings',
    educated_at: 'revolving_door_hearings',
    employed_by_government_unit: 'revolving_door_hearings',
    faca_committee_member_of: 'revolving_door_hearings',
    former_official_of: 'revolving_door_hearings',
    judge_of: 'revolving_door_hearings',
    law_firm_appeared_in_court: 'revolving_door_hearings',
    leases_facility_from: 'revolving_door_hearings',
    listed_affiliation_at_hearing: 'revolving_door_hearings',
    litigated_in_court: 'revolving_door_hearings',
    panel_colleague_of: 'revolving_door_hearings',
    represented_at_hearing: 'revolving_door_hearings',
    state_chamber_of: 'revolving_door_hearings',
    state_legislator_in: 'revolving_door_hearings',
    state_official_dual_employment: 'revolving_door_hearings',
    testified_before: 'revolving_door_hearings',
    testified_representing: 'revolving_door_hearings',
    witness_at: 'revolving_door_hearings',
  };

  const predicates = Object.keys(expectedAll);
  assert.equal(predicates.length, 124);

  for (const [predicate, expectedFamily] of Object.entries(expectedAll)) {
    const actual = graph.classifyRelationshipFamily(predicate);
    assert.notEqual(actual, 'other', `${predicate} must not fall through to 'other'`);
    assert.equal(actual, expectedFamily, `${predicate}: expected ${expectedFamily}, got ${actual}`);
    assert.equal(
      graph.classifyRelationshipFamily(`  ${predicate.toUpperCase()}  `),
      expectedFamily,
      `${predicate} case/whitespace normalization mismatch`,
    );
    assert.equal(
      graph.RELATIONSHIP_FAMILY_PREDICATES[expectedFamily].has(predicate),
      true,
      `${predicate} must be explicitly registered in RELATIONSHIP_FAMILY_PREDICATES.${expectedFamily}`,
    );
  }

  // Verify the 5 moved grants_payments predicates are no longer in ownership_control
  for (const moved of [
    'granted_to',
    'paid_vendor',
    'pharma_payment_to_hospital',
    'manufactures_covered_drug',
    'election_vendor_paid_by',
  ]) {
    assert.equal(graph.RELATIONSHIP_FAMILY_PREDICATES.ownership_control.has(moved), false, moved);
    assert.equal(graph.RELATIONSHIP_FAMILY_PREDICATES.grants_payments.has(moved), true, moved);
  }

  // Ensure all 6 explicit family sets are pairwise disjoint and cover exact expectedAll
  const seen = new Map();
  for (const [family, set] of Object.entries(graph.RELATIONSHIP_FAMILY_PREDICATES)) {
    for (const pred of set) {
      assert.equal(seen.has(pred), false, `duplicate predicate ${pred} in ${seen.get(pred)} and ${family}`);
      seen.set(pred, family);
    }
  }
  assert.equal(seen.size, predicates.length);

  assert.equal(graph.classifyRelationshipFamily('unrecognized_custom_edge'), 'other');
});

test('graph_nodes_active supports optional hub_class without redundant node column and strictly refuses bit 7', async () => {
  // Active node rows omit `node` and carry optional `hub_class` (string, numeric, or null)
  const nodes = [
    { ...makeNode(0, 'org:grantor', 'Civic Foundation', 2), hub_class: 'normal' },
    { ...makeNode(1, 'org:recipient', 'Community Clinic', 3), hub_class: 'tier1_hub' },
    { ...makeNode(2, 'org:vendor', 'Ballot Systems Inc', 1), hub_class: null },
  ];
  const edges = [
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: STRICT },
    { edge_idx: 1, src_idx: 1, dst_idx: 2, rel_type_id: 1, flags: STRICT },
  ];
  const vocab = ['granted_to', 'paid_vendor'];

  const csr = graph.buildCsrGraph(nodes, edges, vocab);
  assert.deepEqual(csr.hubClasses, ['normal', 'tier1_hub', null]);

  const hits = graph.searchCsrNodes(csr, 'Community');
  assert.equal(hits[0].entityId, 'org:recipient');
  assert.equal(hits[0].hubClass, 'tier1_hub');

  const pathRes = graph.findShortestPaths(csr, {
    srcEntityId: 'org:grantor',
    dstEntityId: 'org:vendor',
    relationshipFamilies: ['grants_payments'],
  });
  assert.equal(pathRes.found, true);
  assert.deepEqual(pathRes.paths[0].entityIds, ['org:grantor', 'org:recipient', 'org:vendor']);
  assert.equal(pathRes.paths[0].hopsDetail[0].family, 'grants_payments');

  // Legacy nodes without hub_class keep hubClasses undefined
  const legacyCsr = graph.buildCsrGraph([makeNode(0, 'org:a', 'A', 1), makeNode(1, 'org:b', 'B', 1)], [
    { edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: STRICT },
  ], ['granted_to']);
  assert.equal(legacyCsr.hubClasses, undefined);

  // Invalid hub_class type fails closed
  assert.throws(
    () => graph.buildCsrGraph([{ ...makeNode(0, 'org:a', 'A', 0), hub_class: true }], [], vocab),
    /hub_class/,
  );

  // Reserved bit 7 is rejected in buildCsrGraph even with strictValidation: false
  assert.throws(
    () =>
      graph.buildCsrGraph(
        nodes,
        [{ edge_idx: 0, src_idx: 0, dst_idx: 1, rel_type_id: 0, flags: graph.FLAG_RESERVED_BIT7 | STRICT }],
        vocab,
        { strictValidation: false },
      ),
    /Reserved bit 7/,
  );

  // Real ZSTD Parquet decode in Web Worker handler with hub_class and NO redundant `node` column
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

nodes_active = pa.table({
    "node_idx": pa.array([0, 1], type=pa.int32()),
    "entity_id": pa.array(["org:bank_parent", "org:bank_sub"], type=pa.string()),
    "entity_kind": pa.array([1, 1], type=pa.int8()),
    "canonical_name": pa.array(["Apex Bank Holding", "Apex Regional Bank"], type=pa.string()),
    "strict_degree": pa.array([1, 1], type=pa.int32()),
    "link_degree": pa.array([1, 1], type=pa.int32()),
    "hub_class": pa.array(["tier1_hub", "normal"], type=pa.string()),
})
topo_active = pa.table({
    "edge_idx": pa.array([0], type=pa.int32()),
    "src_idx": pa.array([0], type=pa.int32()),
    "dst_idx": pa.array([1], type=pa.int32()),
    "rel_type_id": pa.array([0], type=pa.int16()),
    "flags": pa.array([97], type=pa.uint8()),
}).replace_schema_metadata({
    b"spicyentities.rel_type_vocab": json.dumps(["bank_holding_parent_of"]).encode("utf-8"),
})

def encode(tbl):
    b = io.BytesIO()
    pq.write_table(tbl, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

print(json.dumps({"nodes": encode(nodes_active), "topo": encode(topo_active)}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const { nodes: nodesB64, topo: topoB64 } = JSON.parse(proc.stdout);
  const nodesBuf = Buffer.from(nodesB64, 'base64');
  const topoBuf = Buffer.from(topoB64, 'base64');

  const ready = await workerMod.handleWorkerRequest({
    type: 'load-buffers',
    requestId: 'req-active-1',
    shardKey: 'test:active',
    nodesBuffer: nodesBuf.buffer.slice(nodesBuf.byteOffset, nodesBuf.byteOffset + nodesBuf.byteLength),
    topologyBuffer: topoBuf.buffer.slice(topoBuf.byteOffset, topoBuf.byteOffset + topoBuf.byteLength),
  });
  assert.equal(ready.type, 'shard-ready');
  const nodeSearch = await workerMod.handleWorkerRequest({
    type: 'search-nodes',
    requestId: 'req-active-2',
    shardKey: 'test:active',
    query: 'Apex Bank Holding',
  });
  assert.equal(nodeSearch.type, 'nodes-result');
  assert.equal(nodeSearch.hits[0].hubClass, 'tier1_hub');
});

test('extractEgoNetwork builds 1-hop family clusters, ranks 2-hop shared neighbors with hub capping, and never traverses conflicts/cycles', () => {
  const vocab = ['lobbies_for', 'director_of', 'subsidiary_of'];
  const nodes = [
    makeNode(0, 'org:center', 'Center Corp', 4, 5),
    makeNode(1, 'person:conn_a', 'Connector Alice', 3),
    makeNode(2, 'person:conn_b', 'Connector Bob', 4),
    makeNode(3, 'org:megahub', 'Megahub Agency', 600),
    makeNode(4, 'org:top_peer', 'Top Shared Peer', 4),
    makeNode(5, 'org:hub_only_peer', 'Hub-Only Peer', 2),
    makeNode(6, 'org:conflict_nb', 'Conflicted Neighbor', 2),
    makeNode(7, 'org:assumed_nb', 'Assumed Open Neighbor', 1, 2),
  ];
  const edges = [
    // Valid 1-hop edges from center
    { edge_idx: 0, src_idx: 1, dst_idx: 0, rel_type_id: 1, flags: STRICT }, // Alice director_of Center
    { edge_idx: 1, src_idx: 2, dst_idx: 0, rel_type_id: 0, flags: STRICT }, // Bob lobbies_for Center
    { edge_idx: 2, src_idx: 0, dst_idx: 3, rel_type_id: 0, flags: STRICT }, // Center -> Megahub (deg 600)
    // Shared connections to Top Shared Peer via BOTH Alice and Bob (sharedCount = 2)
    { edge_idx: 3, src_idx: 1, dst_idx: 4, rel_type_id: 1, flags: STRICT },
    { edge_idx: 4, src_idx: 2, dst_idx: 4, rel_type_id: 0, flags: STRICT },
    // Peer reachable ONLY via Megahub (must be skipped at hubCap = 250)
    { edge_idx: 5, src_idx: 3, dst_idx: 5, rel_type_id: 0, flags: STRICT },
    // Conflict & assumed_open edges
    { edge_idx: 6, src_idx: 0, dst_idx: 6, rel_type_id: 2, flags: SOURCE_CONFLICT },
    { edge_idx: 7, src_idx: 7, dst_idx: 0, rel_type_id: 1, flags: ASSUMED_OPEN },
  ];

  const csr = graph.buildCsrGraph(nodes, edges, vocab);
  const strictEgo = graph.extractEgoNetwork(csr, { entityId: 'org:center' });

  assert.equal(strictEgo.found, true);
  assert.equal(strictEgo.totalDirectNeighbors, 3); // Alice, Bob, Megahub (conflict & assumed_open excluded!)
  assert.equal(strictEgo.hubNeighborsSkippedForShared, 1); // Megahub skipped for 2-hop shared peers
  assert.equal(strictEgo.clusters.some(c => c.neighbors.some(n => n.entityId === 'org:conflict_nb')), false);
  assert.equal(strictEgo.clusters.some(c => c.neighbors.some(n => n.entityId === 'org:assumed_nb')), false);

  assert.equal(strictEgo.sharedPeers.length, 1);
  assert.equal(strictEgo.sharedPeers[0].entityId, 'org:top_peer');
  assert.equal(strictEgo.sharedPeers[0].sharedCount, 2);
  assert.deepEqual(
    strictEgo.sharedPeers[0].sharedConnectors.map(c => c.entityId),
    ['person:conn_a', 'person:conn_b'],
  );

  // Opt-in assumed_open includes org:assumed_nb while still excluding org:conflict_nb!
  const openEgo = graph.extractEgoNetwork(csr, { entityId: 'org:center', includeAssumedOpen: true });
  assert.equal(openEgo.totalDirectNeighbors, 4);
  assert.equal(openEgo.clusters.some(c => c.neighbors.some(n => n.entityId === 'org:assumed_nb' && n.assumedOpenOnly)), true);
  assert.equal(openEgo.clusters.some(c => c.neighbors.some(n => n.entityId === 'org:conflict_nb')), false);

  // P1-4: connector & 2-hop visit caps sort connectors by ascending degree and report sharedPeersTruncated
  const cappedEgo = graph.extractEgoNetwork(csr, {
    entityId: 'org:center',
    maxConnectorsForShared: 1,
  });
  assert.equal(cappedEgo.sharedPeersTruncated, true);
  assert.equal(cappedEgo.sharedPeers.length, 1);
  assert.equal(cappedEgo.sharedPeers[0].sharedCount, 1);
  // Lowest-degree connector (Alice, deg 3) expands before Bob (deg 4)!
  assert.deepEqual(cappedEgo.sharedPeers[0].sharedConnectors.map(c => c.entityId), ['person:conn_a']);
});
