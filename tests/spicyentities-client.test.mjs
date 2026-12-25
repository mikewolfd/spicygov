import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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

async function loadTsxModule(entryPoint) {
  const { outputFiles } = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react/jsx-runtime'],
    write: false,
    logLevel: 'silent',
  });
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputFiles[0].text)(
    createRequire(import.meta.url),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const client = await loadTsModule('lib/spicyentities-client.ts');
const graph = await loadTsModule('lib/spicyentities-graph.ts');
const { EvidenceReceiptList } = await loadTsxModule('components/entities/EvidenceReceiptList.tsx');
const { EntityDossierView } = await loadTsxModule('components/entities/EntityDossierView.tsx');
const { EgoNetworkPanel } = await loadTsxModule('components/entities/EgoNetworkPanel.tsx');
const { SixDegreesView } = await loadTsxModule('components/entities/SixDegreesView.tsx');
const { PowerDiffView } = await loadTsxModule('components/entities/PowerDiffView.tsx');

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const ORIGIN = 'https://data.spicygov.ai';
const MANIFEST_URL = `${ORIGIN}/spicyentities/publication.v2.json`;

function generateZstdParquetFixtures() {
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

def write_zstd(table):
    buf = io.BytesIO()
    pq.write_table(table, buf, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(buf.getvalue()).decode("ascii")

out = {}

orgs = pa.table({
    "org_id": pa.array(["org:acme_corp", "org:holding_shell", "org:apex_parent", "org:lobby_firm", "org:sanctioned_bank", "org:internal_only"], type=pa.string()),
    "canonical_name": pa.array(["Acme Corporation", "Acme Holding Shell LLC", "Apex Global Holdings", "Capitol Advocacy Partners", "Blocked Foreign Bank", "Internal Secret Org"], type=pa.string()),
    "status": pa.array(["active", "active", "active", "active", "active", "active"], type=pa.string()),
    "role_or_kind": pa.array(["corporation", "holding_company", "holding_company", "lobbying_firm", "bank", "private"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "publishable", "publishable", "publishable", "internal_evidence_only"], type=pa.string()),
})
out["organizations"] = {"b64": write_zstd(orgs), "rows": orgs.num_rows}

people = pa.table({
    "person_id": pa.array(["person:jane_doe", "person:private_member"], type=pa.string()),
    "canonical_name": pa.array(["Jane Doe", "Private LLC Member"], type=pa.string()),
    "status": pa.array(["active", "active"], type=pa.string()),
    "role_or_kind": pa.array(["public_official", "private_individual"], type=pa.string()),
    "audience": pa.array(["publishable", "internal_evidence_only"], type=pa.string()),
})
out["people"] = {"b64": write_zstd(people), "rows": people.num_rows}

redirects = pa.table({
    "superseded_id": pa.array(["ref_org:ct_0001234"], type=pa.string()),
    "current_id": pa.array(["org:acme_corp"], type=pa.string()),
    "reason": pa.array(["tier2_promotion"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["entity_redirects"] = {"b64": write_zstd(redirects), "rows": redirects.num_rows}

identifiers = pa.table({
    "org_id": pa.array(["org:acme_corp", "org:acme_corp", "org:acme_corp"], type=pa.string()),
    "entity_kind": pa.array(["organization", "organization", "organization"], type=pa.string()),
    "source_system": pa.array(["sec", "lei", "state_charter"], type=pa.string()),
    "source_identifier": pa.array(["0000123456", "5493001KJTIIGC8Y1R12", "US-CT|0001234"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "publishable"], type=pa.string()),
})
out["entity_identifiers"] = {"b64": write_zstd(identifiers), "rows": identifiers.num_rows}

resolution = pa.table({
    "entity_id": pa.array(["org:split_old", "ref_org:res_redirect_old"], type=pa.string()),
    "resolution_status": pa.array(["split", "redirected"], type=pa.string()),
    "current_entity_id": pa.array([None, "org:acme_corp"], type=pa.string()),
    "current_successor_entity_ids": pa.array([["org:acme_corp", "org:apex_parent"], None], type=pa.list_(pa.string())),
    "audience": pa.array(["publishable", "publishable"], type=pa.string()),
})
out["entity_resolution"] = {"b64": write_zstd(resolution), "rows": resolution.num_rows}

labels = pa.table({
    "entity_id": pa.array(["org:acme_corp"], type=pa.string()),
    "label": pa.array(["Acme Industrial Co."], type=pa.string()),
    "label_kind": pa.array(["former"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["entity_labels"] = {"b64": write_zstd(labels), "rows": labels.num_rows}

rels = pa.table({
    "relationship_key": pa.array(["rk_parent", "rk_lobby", "rk_board_strict", "rk_board_assumed", "rk_sanction", "rk_internal_edge"], type=pa.string()),
    "relationship_type": pa.array(["subsidiary_of", "lobbies_for", "director_of", "officer_of", "ofac_sdn", "director_of"], type=pa.string()),
    "subject_entity_id": pa.array(["org:acme_corp", "org:lobby_firm", "person:jane_doe", "person:jane_doe", "org:acme_corp", "person:private_member"], type=pa.string()),
    "object_entity_id": pa.array(["org:holding_shell", "org:acme_corp", "org:acme_corp", "org:acme_corp", "org:sanctioned_bank", "org:acme_corp"], type=pa.string()),
    "role_detail": pa.array([None, "Federal energy policy", "Board Director", "Inferred SEC Officer", "OFAC SDN List", "Private"], type=pa.string()),
    "valid_from": pa.array(["2023-01-01", "2025-01-15", "2024-05-01", "2022-03-01", "2026-01-10", "2024-01-01"], type=pa.string()),
    "valid_through": pa.array([None, None, None, None, None, None], type=pa.string()),
    "is_current": pa.array([True, True, True, True, True, True], type=pa.bool_()),
    "assumed_open": pa.array([False, False, False, True, False, False], type=pa.bool_()),
    "conflict": pa.array([False, False, False, False, False, False], type=pa.bool_()),
    "asserted_by": pa.array(["sec-ex21", "senate-lda", "sec-def14a", "sec-form4", "ofac", "internal"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "publishable", "publishable", "publishable", "internal_evidence_only"], type=pa.string()),
})
out["projected_relationships"] = {"b64": write_zstd(rels), "rows": rels.num_rows}

episodes = pa.table({
    "relationship_key": pa.array(["rk_parent", "rk_lobby", "rk_board_strict", "rk_sanction", "rk_internal_edge"], type=pa.string()),
    "evidence_locator": pa.array([
        "sec:0000123456-25-000042#ex21",
        "lda:11111111-2222-3333-4444-555555555555",
        "https://www.sec.gov/Archives/edgar/data/123456/proxy.htm",
        "ofac:SDN-99887",
        "sec:private-leak",
    ], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "publishable", "publishable", "internal_evidence_only"], type=pa.string()),
})
out["relationship_episodes"] = {"b64": write_zstd(episodes), "rows": episodes.num_rows}

duc = pa.table({
    "subject_entity_id": pa.array(["org:acme_corp"], type=pa.string()),
    "ultimate_controller_entity_id": pa.array(["org:apex_parent"], type=pa.string()),
    "assertion_basis": pa.array(["derived"], type=pa.string()),
    "method_version": pa.array(["alpha-icon@v1"], type=pa.string()),
    "alpha_threshold": pa.array([0.50], type=pa.float64()),
    "integrated_ownership_share": pa.array([0.642], type=pa.float64()),
    "control_status": pa.array(["cycle_solved_majority"], type=pa.string()),
    "hop_count": pa.array([2], type=pa.int32()),
    "crossed_cycle_scc": pa.array([True], type=pa.bool_()),
    "weights_normalized": pa.array([False], type=pa.bool_()),
    "conduit_entity_ids": pa.array([["org:holding_shell"]], type=pa.list_(pa.string())),
    "supporting_relationship_keys": pa.array([["rk_parent"]], type=pa.list_(pa.string())),
    "as_of": pa.array(["2026-12-20"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["derived_ultimate_controllers"] = {"b64": write_zstd(duc), "rows": duc.num_rows}

duc_bad_rel = pa.table({
    "subject_entity_id": pa.array(["org:acme_corp"], type=pa.string()),
    "ultimate_controller_entity_id": pa.array(["org:apex_parent"], type=pa.string()),
    "assertion_basis": pa.array(["derived"], type=pa.string()),
    "method_version": pa.array(["alpha-icon@v1"], type=pa.string()),
    "alpha_threshold": pa.array([0.50], type=pa.float64()),
    "integrated_ownership_share": pa.array([0.642], type=pa.float64()),
    "control_status": pa.array(["sole_majority"], type=pa.string()),
    "hop_count": pa.array([1], type=pa.int32()),
    "crossed_cycle_scc": pa.array([False], type=pa.bool_()),
    "weights_normalized": pa.array([False], type=pa.bool_()),
    "conduit_entity_ids": pa.array([[]], type=pa.list_(pa.string())),
    "supporting_relationship_keys": pa.array([["rk_internal_edge"]], type=pa.list_(pa.string())),
    "as_of": pa.array(["2026-12-20"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["duc_bad_rel"] = {"b64": write_zstd(duc_bad_rel), "rows": duc_bad_rel.num_rows}

duc_bad_controller = pa.table({
    "subject_entity_id": pa.array(["org:acme_corp"], type=pa.string()),
    "ultimate_controller_entity_id": pa.array(["org:internal_only"], type=pa.string()),
    "assertion_basis": pa.array(["derived"], type=pa.string()),
    "method_version": pa.array(["alpha-icon@v1"], type=pa.string()),
    "alpha_threshold": pa.array([0.50], type=pa.float64()),
    "integrated_ownership_share": pa.array([0.642], type=pa.float64()),
    "control_status": pa.array(["sole_majority"], type=pa.string()),
    "hop_count": pa.array([1], type=pa.int32()),
    "crossed_cycle_scc": pa.array([False], type=pa.bool_()),
    "weights_normalized": pa.array([False], type=pa.bool_()),
    "conduit_entity_ids": pa.array([[]], type=pa.list_(pa.string())),
    "supporting_relationship_keys": pa.array([["rk_parent"]], type=pa.list_(pa.string())),
    "as_of": pa.array(["2026-12-20"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["duc_bad_controller"] = {"b64": write_zstd(duc_bad_controller), "rows": duc_bad_controller.num_rows}

duc_bad_conduit = pa.table({
    "subject_entity_id": pa.array(["org:acme_corp"], type=pa.string()),
    "ultimate_controller_entity_id": pa.array(["org:apex_parent"], type=pa.string()),
    "assertion_basis": pa.array(["derived"], type=pa.string()),
    "method_version": pa.array(["alpha-icon@v1"], type=pa.string()),
    "alpha_threshold": pa.array([0.50], type=pa.float64()),
    "integrated_ownership_share": pa.array([0.642], type=pa.float64()),
    "control_status": pa.array(["sole_majority"], type=pa.string()),
    "hop_count": pa.array([2], type=pa.int32()),
    "crossed_cycle_scc": pa.array([False], type=pa.bool_()),
    "weights_normalized": pa.array([False], type=pa.bool_()),
    "conduit_entity_ids": pa.array([["org:internal_only"]], type=pa.list_(pa.string())),
    "supporting_relationship_keys": pa.array([["rk_parent"]], type=pa.list_(pa.string())),
    "as_of": pa.array(["2026-12-20"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})
out["duc_bad_conduit"] = {"b64": write_zstd(duc_bad_conduit), "rows": duc_bad_conduit.num_rows}

print(json.dumps(out))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  if (proc.status !== 0) {
    throw new Error(`PyArrow fixture generation failed: ${proc.stderr}`);
  }
  const parsed = JSON.parse(proc.stdout);
  const buffers = {};
  for (const [key, val] of Object.entries(parsed)) {
    const buf = Buffer.from(val.b64, 'base64');
    buffers[key] = { buf, bytes: buf.byteLength, sha256: sha256(buf), rows: val.rows };
  }
  return buffers;
}

const fixtures = generateZstdParquetFixtures();

function buildValidManifest(overrides = {}) {
  const tableNames = [
    'organizations',
    'people',
    'entity_redirects',
    'entity_resolution',
    'entity_identifiers',
    'entity_labels',
    'projected_relationships',
    'relationship_episodes',
  ];
  const tables = {};
  for (const name of tableNames) {
    const f = fixtures[name];
    const relPath = `releases/seed-v71/tables/${name}/part-0.parquet`;
    tables[name] = {
      audience: 'publishable',
      rows: f.rows,
      bytes: f.bytes,
      partitionKeys: [],
      parts: [
        {
          partId: 'part-0',
          path: relPath,
          url: `${ORIGIN}/spicyentities/${relPath}`,
          sha256: f.sha256,
          bytes: f.bytes,
          rows: f.rows,
          partitionValues: {},
        },
      ],
    };
  }
  const duc = fixtures.derived_ultimate_controllers;
  const ducPath = 'releases/seed-v71/derived_ultimate_controllers.parquet';
  return {
    schemaVersion: 'spicyentities.publication.v2',
    releaseId: 'seed-v71',
    lockSha256: 'a'.repeat(64),
    publishedAt: '2026-12-23T00:00:00Z',
    baseUrl: `${ORIGIN}/spicyentities`,
    privacyAudit: { passed: true },
    statutoryNotice: 'Publishable public release only.',
    tables,
    derivedTables: {
      audience: 'publishable',
      ultimate_controllers: {
        assertionBasis: 'derived',
        methodVersion: 'alpha-icon@v1',
        path: ducPath,
        url: `${ORIGIN}/spicyentities/${ducPath}`,
        sha256: duc.sha256,
        bytes: duc.bytes,
        rows: duc.rows,
      },
    },
    powerDiff: {
      audience: 'publishable',
      index: {
        path: 'power_diff/index.json',
        url: `${ORIGIN}/spicyentities/power_diff/index.json`,
      },
    },
    ...overrides,
  };
}

test('parsePublicationV2 enforces fail-closed privacyAudit, audience, same-origin, forbidden tables, and non-boolean counts', () => {
  const valid = client.parsePublicationV2(buildValidManifest(), MANIFEST_URL);
  assert.equal(valid.releaseId, 'seed-v71');
  assert.equal(valid.derivedTables.ultimate_controllers.assertionBasis, 'derived');

  // privacyAudit.passed MUST be strictly true
  for (const badAudit of [undefined, null, {}, { passed: false }, { passed: 'true' }, { passed: 1 }]) {
    assert.throws(
      () => client.parsePublicationV2(buildValidManifest({ privacyAudit: badAudit }), MANIFEST_URL),
      /privacyAudit\.passed === true/,
    );
  }

  // Non-publishable table audience refused
  const badAud = buildValidManifest();
  badAud.tables.organizations.audience = 'internal_evidence_only';
  assert.throws(() => client.parsePublicationV2(badAud, MANIFEST_URL), /audience/);

  // Forbidden internal table refused
  const forbidden = buildValidManifest();
  forbidden.tables.review_queue = structuredClone(forbidden.tables.organizations);
  assert.throws(() => client.parsePublicationV2(forbidden, MANIFEST_URL), /forbidden internal table/);

  // Cross-origin URL refused
  const crossOrigin = buildValidManifest();
  crossOrigin.tables.organizations.parts[0].url = 'https://evil.example/part-0.parquet';
  assert.throws(() => client.parsePublicationV2(crossOrigin, MANIFEST_URL), /cross-origin/);

  // Boolean / NaN / Infinity counts refused
  for (const badVal of [true, false, Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
    const badRows = buildValidManifest();
    badRows.tables.organizations.rows = badVal;
    assert.throws(() => client.parsePublicationV2(badRows, MANIFEST_URL), /invalid rows/);

    const badBytes = buildValidManifest();
    badBytes.tables.organizations.bytes = badVal;
    assert.throws(() => client.parsePublicationV2(badBytes, MANIFEST_URL), /invalid bytes/);
  }

  // Derived table must declare assertionBasis === 'derived'
  const badDerived = buildValidManifest();
  badDerived.derivedTables.ultimate_controllers.assertionBasis = 'primary';
  assert.throws(() => client.parsePublicationV2(badDerived, MANIFEST_URL), /assertionBasis must be "derived"/);
});

test('fetchStrictBytes & readVerifiedParquet enforce redirect:error, 20 MiB cap, and SHA-256 verification', async () => {
  const manifest = client.parsePublicationV2(buildValidManifest(), MANIFEST_URL);
  const orgPart = manifest.tables.organizations.parts[0];

  // Verify redirect: 'error' option is passed AND 302 / redirected response is rejected
  let seenRedirectOption;
  await assert.rejects(
    client.readVerifiedParquet(orgPart, ORIGIN, {
      fetchImpl: async (_url, init) => {
        seenRedirectOption = init.redirect;
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
      },
    }),
    /redirects are refused/,
  );
  assert.equal(seenRedirectOption, 'error');

  // Verify > 20 MiB artifact refused BEFORE network call
  const oversized = { ...orgPart, bytes: client.MAX_PARQUET_BYTES + 1 };
  await assert.rejects(
    client.readVerifiedParquet(oversized, ORIGIN, {
      fetchImpl: async () => {
        assert.fail('Oversized shard must fail closed before calling fetch');
      },
    }),
    /exceeds browser limit/,
  );

  // Verify streaming byte cap when Content-Length is omitted
  await assert.rejects(
    client.fetchStrictBytes(orgPart.url, {
      expectedOrigin: ORIGIN,
      maxBytes: 16,
      fetchImpl: async () => new Response(new Uint8Array(64)),
    }),
    /exceeded 16 byte limit/,
  );

  // Verify SHA-256 mismatch refused
  const tampered = Buffer.from(fixtures.organizations.buf);
  tampered[0] ^= 0xff;
  await assert.rejects(
    client.readVerifiedParquet(orgPart, ORIGIN, {
      fetchImpl: async () => new Response(tampered, { status: 200 }),
    }),
    /SHA-256 mismatch/,
  );

  // Verify cross-origin response.url is refused fail-closed (P1-5)
  await assert.rejects(
    client.fetchStrictBytes(orgPart.url, {
      expectedOrigin: ORIGIN,
      maxBytes: client.MAX_PARQUET_BYTES,
      fetchImpl: async () => {
        const res = new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        Object.defineProperty(res, 'url', { value: 'https://evil.example/hijacked.parquet' });
        return res;
      },
    }),
    /cross-origin URL refused/,
  );
});

test('entity ID validation and Tier-2 reference badge detection enforce exact grammar', () => {
  for (const ok of ['org:acme_corp', 'person:jane-doe.1', 'gov_unit:us_senate', 'ref_org:ct_0001234', 'ref_person:abc123']) {
    assert.equal(client.isValidEntityId(ok), true, ok);
  }
  for (const bad of ['', 'org:', 'unknown:123', 'org:../etc', 'org:has space', `org:${'x'.repeat(65)}`]) {
    assert.equal(client.isValidEntityId(bad), false, bad);
  }
  assert.equal(client.isTier2ReferenceId('ref_org:ct_0001234'), true);
  assert.equal(client.isTier2ReferenceId('ref_person:abc'), true);
  assert.equal(client.isTier2ReferenceId('org:acme_corp'), false);
});

test('loadEntityDossier decodes real ZSTD Parquet, follows 1-hop redirect, excludes internal rows, enforces strict_links vs assumed_open, and attaches Derived α-ICON v1 receipts', async () => {
  const manifest = client.parsePublicationV2(buildValidManifest(), MANIFEST_URL);

  const urlMap = new Map();
  for (const [name, table] of Object.entries(manifest.tables)) {
    urlMap.set(table.parts[0].url, fixtures[name].buf);
  }
  urlMap.set(
    manifest.derivedTables.ultimate_controllers.url,
    fixtures.derived_ultimate_controllers.buf,
  );

  const mockFetch = async (url, init) => {
    assert.equal(init.redirect, 'error');
    const body = urlMap.get(String(url));
    if (!body) return new Response('not found', { status: 404 });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Length': String(body.byteLength) },
    });
  };

  // Request superseded Tier-2 ID -> 1-hop redirect to org:acme_corp!
  const strictDossier = await client.loadEntityDossier(manifest, 'ref_org:ct_0001234', {
    fetchImpl: mockFetch,
  });

  assert.equal(strictDossier.found, true);
  assert.equal(strictDossier.requestedEntityId, 'ref_org:ct_0001234');
  assert.equal(strictDossier.resolvedEntityId, 'org:acme_corp');
  assert.equal(strictDossier.resolution.status, 'redirected');
  assert.equal(strictDossier.resolution.redirectReason, 'tier2_promotion');
  assert.deepEqual(strictDossier.resolution.redirectedFrom, ['ref_org:ct_0001234']);
  assert.equal(strictDossier.canonicalName, 'Acme Corporation');

  // Crosswalk chips include SEC CIK, LEI, and State Charter
  assert.ok(strictDossier.crosswalk.some(c => c.label === 'CIK' && c.value === '0000123456'));
  assert.ok(strictDossier.crosswalk.some(c => c.label === 'State Charter' && c.value === 'US-CT|0001234'));

  // Internal private person & internal edge MUST NOT leak!
  assert.equal(
    strictDossier.leadershipAndRoles.some(r => r.counterpartyId === 'person:private_member'),
    false,
  );
  // Default strict_links excludes assumed_open role (`rk_board_assumed`)
  assert.equal(strictDossier.leadershipAndRoles.length, 1);
  assert.equal(strictDossier.leadershipAndRoles[0].relationshipKey, 'rk_board_strict');
  assert.equal(strictDossier.leadershipAndRoles[0].assumedOpen, false);

  // Lobbying & Sanctions populated with verbatim filing receipts
  assert.equal(strictDossier.lobbyingAndFara.length, 1);
  assert.equal(strictDossier.lobbyingAndFara[0].receipts[0].sourceTag, 'Senate LDA');
  assert.equal(strictDossier.sanctionsAndExclusions.length, 1);
  assert.equal(strictDossier.sanctionsAndExclusions[0].receipts[0].sourceTag, 'OFAC SDN');

  // Derived (α-ICON v1) Ultimate Controller verified & linked to supporting primary filing receipts
  const uc = strictDossier.derivedUltimateController;
  assert.ok(uc);
  assert.equal(uc.assertionBasis, 'derived');
  assert.equal(uc.methodVersion, 'alpha-icon@v1');
  assert.equal(uc.ultimateControllerEntityId, 'org:apex_parent');
  assert.equal(uc.ultimateControllerName, 'Apex Global Holdings');
  assert.equal(uc.integratedOwnershipShare, 0.642);
  assert.equal(uc.controlStatus, 'cycle_solved_majority');
  assert.equal(uc.crossedCycleScc, true);
  assert.deepEqual(uc.conduitEntityIds, ['org:holding_shell']);
  assert.equal(uc.conduitNames['org:holding_shell'], 'Acme Holding Shell LLC');
  assert.equal(uc.supportingReceipts.length, 1);
  assert.equal(uc.supportingReceipts[0].sourceTag, 'SEC EDGAR');

  // Opt-in includeAssumedOpen reveals the inferred SEC role with assumedOpen: true
  const openDossier = await client.loadEntityDossier(manifest, 'org:acme_corp', {
    fetchImpl: mockFetch,
    includeAssumedOpen: true,
  });
  assert.equal(openDossier.leadershipAndRoles.length, 2);
  assert.ok(openDossier.leadershipAndRoles.some(r => r.relationshipKey === 'rk_board_assumed' && r.assumedOpen));

  // Verify live rendered EntityDossierView markup for redirect banner, Derived α-ICON card, Primary badges, and Sanctions
  const populatedHtml = renderToStaticMarkup(
    React.createElement(EntityDossierView, {
      manifest: null,
      manifestError: null,
      entityId: strictDossier.requestedEntityId,
      directory: [],
      initialDossier: strictDossier,
      onNavigateEntity: () => {},
      onOpenSixDegrees: () => {},
    }),
  );
  assert.match(populatedHtml, /Redirected \(1-hop canonical resolution\)/);
  assert.match(populatedHtml, /ref_org:ct_0001234/);
  assert.match(populatedHtml, /data-assertion-basis="derived"/);
  assert.match(populatedHtml, /Derived \(α-ICON v1\)/);
  assert.match(populatedHtml, /64\.2%/);
  assert.match(populatedHtml, /Cycle-solved majority/);
  assert.match(populatedHtml, /Acme Holding Shell LLC/);
  assert.match(populatedHtml, /Primary source/);
  assert.match(populatedHtml, /Sanction \/ Exclusion/);
  // NIT-3: dossier header uses <h2> so the page retains a single <h1>
  assert.match(populatedHtml, /<h2 class="se-entity-title">Acme Corporation<\/h2>/);
  assert.doesNotMatch(populatedHtml, /<h1 class="se-entity-title">/);

  // P1-3: entity_resolution handles current_successor_entity_ids (split) and current_entity_id (redirected)
  const splitDossier = await client.loadEntityDossier(manifest, 'org:split_old', { fetchImpl: mockFetch });
  assert.equal(splitDossier.found, false);
  assert.equal(splitDossier.resolution.status, 'split');
  assert.deepEqual(splitDossier.resolution.splitSuccessors, ['org:acme_corp', 'org:apex_parent']);

  const resRedirectDossier = await client.loadEntityDossier(manifest, 'ref_org:res_redirect_old', { fetchImpl: mockFetch });
  assert.equal(resRedirectDossier.found, true);
  assert.equal(resRedirectDossier.resolution.status, 'redirected');
  assert.equal(resRedirectDossier.resolvedEntityId, 'org:acme_corp');

  // P1-1: derivedTables.ultimate_controllers fails closed when supporting_relationship_keys,
  // ultimate_controller_entity_id, or conduit_entity_ids reference non-publishable/absent records
  for (const [fixtureKey, expectedPattern] of [
    ['duc_bad_rel', /supporting_relationship_key/],
    ['duc_bad_controller', /ultimate_controller_entity_id/],
    ['duc_bad_conduit', /conduit_entity_id/],
  ]) {
    const badDuc = fixtures[fixtureKey];
    const badManifestRaw = buildValidManifest();
    badManifestRaw.derivedTables.ultimate_controllers.sha256 = badDuc.sha256;
    badManifestRaw.derivedTables.ultimate_controllers.bytes = badDuc.bytes;
    badManifestRaw.derivedTables.ultimate_controllers.rows = badDuc.rows;
    const badManifest = client.parsePublicationV2(badManifestRaw, MANIFEST_URL);
    const badUrlMap = new Map(urlMap);
    badUrlMap.set(badManifest.derivedTables.ultimate_controllers.url, badDuc.buf);
    await assert.rejects(
      client.loadEntityDossier(badManifest, 'org:acme_corp', {
        fetchImpl: async url => {
          const body = badUrlMap.get(String(url));
          return body
            ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } })
            : new Response('not found', { status: 404 });
        },
      }),
      expectedPattern,
    );
  }

  // Verify Tier-2 Reference badge renders for ref_org:* dossier
  const tier2Html = renderToStaticMarkup(
    React.createElement(EntityDossierView, {
      manifest: null,
      manifestError: null,
      entityId: 'ref_org:ct_0009999',
      directory: [],
      initialDossier: {
        ...strictDossier,
        requestedEntityId: 'ref_org:ct_0009999',
        resolvedEntityId: 'ref_org:ct_0009999',
        isTier2Ref: true,
        resolution: { status: 'canonical', redirectedFrom: [], redirectReason: null, splitSuccessors: [] },
      },
      onNavigateEntity: () => {},
      onOpenSixDegrees: () => {},
    }),
  );
  assert.match(tier2Html, /Tier-2 Reference/);
});

test('parseDerivedUltimateControllerRow fails closed on assertion_basis, audience, self-controller, and missing receipts', () => {
  const baseRow = {
    subject_entity_id: 'org:acme_corp',
    ultimate_controller_entity_id: 'org:apex_parent',
    assertion_basis: 'derived',
    method_version: 'alpha-icon@v1',
    alpha_threshold: 0.5,
    integrated_ownership_share: 0.65,
    control_status: 'sole_majority',
    hop_count: 2,
    crossed_cycle_scc: false,
    weights_normalized: false,
    conduit_entity_ids: ['org:holding_shell'],
    supporting_relationship_keys: ['rk_1'],
    as_of: '2026-12-20',
    audience: 'publishable',
  };

  assert.equal(client.parseDerivedUltimateControllerRow(baseRow, 'org:acme_corp').assertionBasis, 'derived');

  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, assertion_basis: 'primary' }, 'org:acme_corp'),
    /assertion_basis="derived"/,
  );
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, audience: 'internal_evidence_only' }, 'org:acme_corp'),
    /audience/,
  );
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, ultimate_controller_entity_id: 'org:acme_corp' }, 'org:acme_corp'),
    /self-controller/,
  );
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, supporting_relationship_keys: [] }, 'org:acme_corp'),
    /supporting_relationship_keys/,
  );
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, integrated_ownership_share: Number.NaN }, 'org:acme_corp'),
    /integrated_ownership_share/,
  );
  // P1-1: missing or blank method_version fails closed (no silent fallback)
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, method_version: undefined }, 'org:acme_corp'),
    /missing method_version/,
  );
  assert.throws(
    () => client.parseDerivedUltimateControllerRow({ ...baseRow, method_version: '   ' }, 'org:acme_corp'),
    /missing method_version/,
  );
});

test('power_diff index and v1 changelog parser enforces same-origin, publishable privacy, and safe integer summaries', () => {
  const indexUrl = `${ORIGIN}/spicyentities/power_diff/index.json`;
  const idx = client.parsePowerDiffIndex(
    {
      schema_version: 'spicyentities.power_diff_index.v1',
      entries: [
        {
          prev_release_id: 'seed-v70',
          curr_release_id: 'seed-v71',
          path: 'seed-v70__to__seed-v71.v1.json',
        },
      ],
    },
    indexUrl,
  );
  assert.equal(idx.entries.length, 1);
  assert.equal(idx.entries[0].url, `${ORIGIN}/spicyentities/power_diff/seed-v70__to__seed-v71.v1.json`);

  assert.throws(
    () =>
      client.parsePowerDiffIndex(
        {
          entries: [
            {
              prev_release_id: 'seed-v70',
              curr_release_id: 'seed-v71',
              url: 'https://other-origin.example/diff.json',
            },
          ],
        },
        indexUrl,
      ),
    /cross-origin/,
  );

  const validDiff = {
    schema_version: 'spicyentities.power_diff.v1',
    diff_id: '0123456789abcdef',
    rollup_granularity: 'release',
    prev_release: { release_id: 'seed-v70' },
    curr_release: { release_id: 'seed-v71' },
    summary: {
      entities_added: 10,
      entities_redirected: 2,
      entities_split: 0,
      edges_added: 5,
      edges_ended: 1,
      edges_reopened: 0,
      edges_newly_conflicted: 0,
      leadership_changes: 1,
      ownership_changes: 2,
      lobbying_changes: 2,
      sanctions_exclusions_changes: 1,
    },
    entities_added: [],
    entities_redirected: [],
    entities_split: [],
    buckets: { ownership: [], leadership: [], lobbying: [], sanctions_exclusions: [] },
    locators: [],
    privacy: { audience: 'publishable', contains_private_individuals: false },
  };
  assert.equal(client.parsePowerDiffV1(validDiff).diff_id, '0123456789abcdef');

  // Privacy refusal when contains_private_individuals is true
  assert.throws(
    () =>
      client.parsePowerDiffV1({
        ...validDiff,
        privacy: { audience: 'publishable', contains_private_individuals: true },
      }),
    /privacy/,
  );

  // Reject boolean summary counts
  assert.throws(
    () =>
      client.parsePowerDiffV1({
        ...validDiff,
        summary: { ...validDiff.summary, ownership_changes: true },
      }),
    /invalid integer count/,
  );

  // P2: validate prev_release, curr_release, entities_redirected, entities_split
  assert.throws(
    () => client.parsePowerDiffV1({ ...validDiff, prev_release: {} }),
    /prev_release\.release_id/,
  );
  assert.throws(
    () => client.parsePowerDiffV1({ ...validDiff, curr_release: { release_id: '  ' } }),
    /curr_release\.release_id/,
  );
  assert.throws(
    () => client.parsePowerDiffV1({ ...validDiff, entities_redirected: [{ superseded_id: 'org:a' }] }),
    /entities_redirected\[0\]/,
  );
  assert.throws(
    () => client.parsePowerDiffV1({ ...validDiff, entities_split: [{ superseded_id: 'org:a', successor_ids: 'not-array' }] }),
    /entities_split\[0\]/,
  );

  // Wave 4 wire parity: canonical power_diff.v1 entities_split shape + legacy alias + fail-closed checks
  const canonicalSplitInput = {
    entity_id: 'org:legacy_parent',
    entity_kind: 'organization',
    split_successors: ['org:spinco_a', 'org:spinco_b'],
    reason: 'corporate spin-off',
    locators: ['sec:0000123456-25-000042'],
  };
  const legacySplitInput = {
    superseded_id: 'org:legacy_other',
    successor_ids: ['org:next_1', 'org:next_2'],
  };
  const dualAgreeingSplitInput = {
    entity_id: 'org:dual_ok',
    superseded_id: 'org:dual_ok',
    entity_kind: 'organization',
    split_successors: ['org:dual_a', 'org:dual_b'],
    successor_ids: ['org:dual_a', 'org:dual_b'],
  };
  const parsedSplitsDiff = client.parsePowerDiffV1({
    ...validDiff,
    summary: { ...validDiff.summary, entities_split: 3 },
    entities_split: [canonicalSplitInput, legacySplitInput, dualAgreeingSplitInput],
  });
  assert.equal(parsedSplitsDiff.entities_split.length, 3);
  assert.deepEqual(parsedSplitsDiff.entities_split[0], {
    entity_id: 'org:legacy_parent',
    superseded_id: 'org:legacy_parent',
    entity_kind: 'organization',
    split_successors: ['org:spinco_a', 'org:spinco_b'],
    successor_ids: ['org:spinco_a', 'org:spinco_b'],
    reason: 'corporate spin-off',
    locators: ['sec:0000123456-25-000042'],
  });
  assert.deepEqual(parsedSplitsDiff.entities_split[1], {
    entity_id: 'org:legacy_other',
    superseded_id: 'org:legacy_other',
    split_successors: ['org:next_1', 'org:next_2'],
    successor_ids: ['org:next_1', 'org:next_2'],
  });
  assert.deepEqual(parsedSplitsDiff.entities_split[2], {
    entity_id: 'org:dual_ok',
    superseded_id: 'org:dual_ok',
    entity_kind: 'organization',
    split_successors: ['org:dual_a', 'org:dual_b'],
    successor_ids: ['org:dual_a', 'org:dual_b'],
  });
  // Input object is not mutated during normalization
  assert.equal('superseded_id' in canonicalSplitInput, false);

  // Fail-closed rejections for malformed or conflicting entities_split entries
  for (const badSplit of [
    {},
    { entity_id: 'org:a', split_successors: [] },
    { superseded_id: 'org:a', successor_ids: [] },
    { entity_id: '  ', split_successors: ['org:b'] },
    { entity_id: 'org:a', split_successors: ['org:b', '  '] },
    { entity_id: 'org:a', entity_kind: '  ', split_successors: ['org:b'] },
    { entity_id: 'org:a', superseded_id: 'org:different', split_successors: ['org:b'] },
    {
      entity_id: 'org:a',
      split_successors: ['org:b', 'org:c'],
      successor_ids: ['org:b', 'org:d'],
    },
    {
      entity_id: 'org:a',
      split_successors: ['org:b'],
      successor_ids: ['org:b', 'org:c'],
    },
  ]) {
    assert.throws(
      () => client.parsePowerDiffV1({ ...validDiff, entities_split: [badSplit] }),
      /entities_split\[0\]/,
    );
  }

  // Wave 4 wire parity: parsePowerDiffIndex accepts full power_diff.py schema with
  // {schema_version, audience, latest, diffs, entries} and colon-delimited URN release IDs
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const latestUrnEntry = {
    diff_id: '1111222233334444',
    prev_release_id: 'urn:spicyentities:release:seed-v68:0123456789ab',
    curr_release_id: 'urn:spicyentities:release:seed-v69:fedcba987654',
    prevReleaseId: 'urn:spicyentities:release:seed-v68:0123456789ab',
    currReleaseId: 'urn:spicyentities:release:seed-v69:fedcba987654',
    published_at: '2026-12-24T00:00:00Z',
    path: 'power_diff/seed-v68-0123456789ab__to__seed-v69-fedcba987654.v1.json',
    url: `${ORIGIN}/spicyentities/power_diff/seed-v68-0123456789ab__to__seed-v69-fedcba987654.v1.json`,
    sha256: shaA,
    bytes: 4096,
  };
  const olderUrnEntry = {
    diff_id: '5555666677778888',
    prev_release_id: 'urn:spicyentities:release:seed-v67:111122223333',
    curr_release_id: 'urn:spicyentities:release:seed-v68:0123456789ab',
    prevReleaseId: 'urn:spicyentities:release:seed-v67:111122223333',
    currReleaseId: 'urn:spicyentities:release:seed-v68:0123456789ab',
    path: 'power_diff/seed-v67-111122223333__to__seed-v68-0123456789ab.v1.json',
    url: `${ORIGIN}/spicyentities/power_diff/seed-v67-111122223333__to__seed-v68-0123456789ab.v1.json`,
    sha256: shaB,
    bytes: 2048,
  };

  const fullIdx = client.parsePowerDiffIndex(
    {
      schema_version: 'spicyentities.power_diff_index.v1',
      audience: 'publishable',
      latest: latestUrnEntry,
      diffs: [latestUrnEntry, olderUrnEntry],
      entries: [latestUrnEntry, olderUrnEntry],
    },
    indexUrl,
  );
  assert.equal(fullIdx.schemaVersion, 'spicyentities.power_diff_index.v1');
  assert.equal(fullIdx.entries.length, 2);
  assert.equal(fullIdx.entries[0].prevReleaseId, 'urn:spicyentities:release:seed-v68:0123456789ab');
  assert.equal(fullIdx.entries[0].currReleaseId, 'urn:spicyentities:release:seed-v69:fedcba987654');
  assert.equal(fullIdx.entries[0].sha256, shaA);
  assert.equal(fullIdx.entries[1].prevReleaseId, 'urn:spicyentities:release:seed-v67:111122223333');

  // When latest is separate from diffs (historical-only diffs list), latest is prepended without loss
  const splitLatestIdx = client.parsePowerDiffIndex(
    {
      schema_version: 'spicyentities.power_diff_index.v1',
      audience: 'publishable',
      latest: latestUrnEntry,
      diffs: [olderUrnEntry],
    },
    indexUrl,
  );
  assert.equal(splitLatestIdx.entries.length, 2);
  assert.equal(splitLatestIdx.entries[0].currReleaseId, 'urn:spicyentities:release:seed-v69:fedcba987654');
  assert.equal(splitLatestIdx.entries[1].currReleaseId, 'urn:spicyentities:release:seed-v68:0123456789ab');

  // Fail-closed privacy & conflicting release ID checks on power_diff/index.json
  assert.throws(
    () =>
      client.parsePowerDiffIndex(
        { schema_version: 'spicyentities.power_diff_index.v1', audience: 'internal_evidence_only', entries: [] },
        indexUrl,
      ),
    /privacy/i,
  );
  assert.throws(
    () =>
      client.parsePowerDiffIndex(
        {
          entries: [
            {
              ...latestUrnEntry,
              prev_release_id: 'urn:spicyentities:release:seed-v67:conflict',
            },
          ],
        },
        indexUrl,
      ),
    /conflicting prev_release_id/,
  );
  assert.throws(
    () =>
      client.parsePowerDiffIndex(
        {
          entries: [
            {
              prev_release_id: false,
              curr_release_id: 'seed-v69',
              url: latestUrnEntry.url,
            },
          ],
        },
        indexUrl,
      ),
    /invalid prev_release_id/,
  );
});

test('parseEvidenceLocator and EvidenceReceiptList distinguish primary vs derived provenance and never emit unsafe URLs', () => {
  const sec = client.parseEvidenceLocator('sec:0000123456-25-000042');
  assert.equal(sec.sourceTag, 'SEC EDGAR');
  assert.equal(sec.href, 'https://www.sec.gov/edgar/search/#/q=0000123456-25-000042');

  const archive = client.parseEvidenceLocator('objects/sha256/aa/' + 'a'.repeat(64));
  assert.equal(archive.sourceTag, 'Archive');
  assert.ok(archive.href.startsWith('https://data.spicygov.ai/spicyregs/raw/'));

  const unsafeJs = client.parseEvidenceLocator('javascript:alert(1)');
  assert.equal(unsafeJs.href, undefined);

  // P1-5 & NIT-4: pre-built receipts[] with unsafe schemes never render <a href>, and duplicate locators deduplicate
  const sanitizedHtml = renderToStaticMarkup(
    React.createElement(EvidenceReceiptList, {
      receipts: [
        { rawLocator: 'bad-js', sourceTag: 'Bad', label: 'JS link', href: 'javascript:alert(1)' },
        { rawLocator: 'bad-data', sourceTag: 'Bad', label: 'Data link', href: 'data:text/html,<b>x</b>' },
        { rawLocator: 'bad-vbs', sourceTag: 'Bad', label: 'VBS link', href: 'vbscript:msgbox(1)' },
        { rawLocator: 'good-https', sourceTag: 'SEC', label: 'Good filing', href: 'https://www.sec.gov/edgar/search/' },
        { rawLocator: 'good-https', sourceTag: 'SEC', label: 'Duplicate filing', href: 'https://www.sec.gov/edgar/search/' },
      ],
      basis: 'primary',
      defaultOpen: true,
    }),
  );
  assert.doesNotMatch(sanitizedHtml, /href="javascript:/i);
  assert.doesNotMatch(sanitizedHtml, /href="data:/i);
  assert.doesNotMatch(sanitizedHtml, /href="vbscript:/i);
  assert.match(sanitizedHtml, /4 filing receipts/);
  assert.equal((sanitizedHtml.match(/good-https/g) ?? []).length, 2); // 1 rawLocator + 1 aria-label, not duplicated!

  const primaryHtml = renderToStaticMarkup(
    React.createElement(EvidenceReceiptList, {
      locators: ['sec:0000123456-25-000042'],
      basis: 'primary',
      defaultOpen: true,
    }),
  );
  assert.match(primaryHtml, /Primary source/);
  assert.match(primaryHtml, /SEC EDGAR/);

  const derivedHtml = renderToStaticMarkup(
    React.createElement(EvidenceReceiptList, {
      locators: ['sec:0000123456-25-000042'],
      basis: 'derived',
      defaultOpen: true,
    }),
  );
  assert.match(derivedHtml, /Supporting primary filings/);

  // Verify SixDegreesView renders all 6 family chips and defaults assumed_open unchecked
  const sixHtml = renderToStaticMarkup(
    React.createElement(SixDegreesView, {
      manifest: null,
      manifestError: null,
      srcEntityId: '',
      dstEntityId: '',
      directory: [],
      onUpdateQuery: () => {},
      onNavigateEntity: () => {},
    }),
  );
  for (const label of [
    'Lobbying &amp; FARA',
    'Boards &amp; Leadership',
    'Ownership &amp; Control',
    'Grants &amp; Payments',
    'Sanctions &amp; Exclusions',
    'Revolving Door &amp; Hearings',
  ]) {
    assert.ok(sixHtml.includes(label), `SixDegreesView missing family chip ${label}`);
  }
  assert.match(sixHtml, /Conflicts &amp; quarantined cycles never traversed/);
  assert.doesNotMatch(sixHtml, /type="checkbox"[^>]*checked=""/);

  // Verify EntityDossierView & PowerDiffView render cleanly via SSR
  const dossierHtml = renderToStaticMarkup(
    React.createElement(EntityDossierView, {
      manifest: null,
      manifestError: null,
      entityId: '',
      directory: [
        {
          entityId: 'ref_org:ct_0001234',
          canonicalName: 'Charter LLC',
          entityKind: 'organization',
          isTier2Ref: true,
          strictDegree: 0,
        },
      ],
      onNavigateEntity: () => {},
      onOpenSixDegrees: () => {},
    }),
  );
  assert.match(dossierHtml, /Instant Entity Dossier/);
  assert.match(dossierHtml, /derived α-ICON ultimate controller/);

  const diffHtml = renderToStaticMarkup(
    React.createElement(PowerDiffView, {
      manifest: null,
      onNavigateEntity: () => {},
    }),
  );
  assert.match(diffHtml, /Weekly Power-Diff/);
});

test('OWNERSHIP_PARENT_TO_CHILD (5) and OWNERSHIP_CHILD_TO_PARENT (14) match canonical spicyentities edge directions including v73 holding subsidiaries', async () => {
  const expectedParentToChild5 = [
    'parent_of',
    'cms_direct_owner_of',
    'cms_indirect_owner_of',
    'sec_adv_direct_owner_of',
    'sec_adv_indirect_owner_of',
  ];
  const expectedChildToParent14 = [
    'ultimate_parent',
    'subsidiary_of',
    'owned_by',
    'majority_owned_by',
    'gleif_direct_parent',
    'gleif_ultimate_parent',
    'gleif_subfund_of',
    'ror_parent_of',
    'pudl_ex21_subsidiary_of',
    'controlled_by_exempt_org',
    'cms_ma_parent_of',
    'epa_tri_parent_of',
    'bank_holding_subsidiary_of',
    'telecom_holding_subsidiary_of',
  ];
  assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.size, 5);
  for (const pred of expectedParentToChild5) {
    assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(pred), true, `Missing parent->child predicate ${pred}`);
  }
  assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.size, 14);
  for (const pred of expectedChildToParent14) {
    assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(pred), true, `Missing child->parent predicate ${pred}`);
  }
  for (const excluded of ['bank_holding_parent_of', 'telecom_holding_parent_of', 'cms_managing_control_of']) {
    assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(excluded), false, `${excluded} must stay out of child->parent`);
    assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(excluded), false, `${excluded} must stay out of parent->child`);
  }

  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

def write_zstd(t):
    b = io.BytesIO()
    pq.write_table(t, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

orgs = pa.table({
    "org_id": pa.array([
        "org:root_co", "org:sub_cms_ind", "org:sub_epa_fac", "org:sub_adv_ind", "org:parent_cms_ma", "org:sub_cms_dir", "org:parent_epa",
    ], type=pa.string()),
    "canonical_name": pa.array([
        "Root Co", "CMS Indirect Sub", "EPA TRI Facility", "SEC ADV Indirect Sub", "CMS MA Parent Corp", "CMS Direct Sub", "EPA Parent Corp",
    ], type=pa.string()),
    "status": pa.array(["active"] * 7, type=pa.string()),
    "role_or_kind": pa.array(["corporation"] * 7, type=pa.string()),
    "audience": pa.array(["publishable"] * 7, type=pa.string()),
})

# Canonical directions:
# - parent->child: cms_direct_owner_of, cms_indirect_owner_of, sec_adv_indirect_owner_of (subject=owner/parent, object=child)
# - child->parent: epa_tri_parent_of, cms_ma_parent_of (subject=facility/MA plan child, object=parent org)
rels = pa.table({
    "relationship_key": pa.array(["rk_1", "rk_2", "rk_3", "rk_4", "rk_5", "rk_6"], type=pa.string()),
    "relationship_type": pa.array([
        "cms_indirect_owner_of",
        "epa_tri_parent_of",
        "sec_adv_indirect_owner_of",
        "cms_ma_parent_of",
        "cms_direct_owner_of",
        "epa_tri_parent_of",
    ], type=pa.string()),
    "subject_entity_id": pa.array([
        "org:root_co",      # parent -> child (sub_cms_ind)
        "org:sub_epa_fac",  # child facility -> parent (root_co)
        "org:root_co",      # parent -> child (sub_adv_ind)
        "org:root_co",      # child MA plan -> parent (parent_cms_ma)
        "org:root_co",      # parent -> child (sub_cms_dir)
        "org:root_co",      # child facility -> parent (parent_epa)
    ], type=pa.string()),
    "object_entity_id": pa.array([
        "org:sub_cms_ind",
        "org:root_co",
        "org:sub_adv_ind",
        "org:parent_cms_ma",
        "org:sub_cms_dir",
        "org:parent_epa",
    ], type=pa.string()),
    "role_detail": pa.array([None] * 6, type=pa.string()),
    "valid_from": pa.array(["2024-01-01"] * 6, type=pa.string()),
    "valid_through": pa.array([None] * 6, type=pa.string()),
    "is_current": pa.array([True] * 6, type=pa.bool_()),
    "assumed_open": pa.array([False] * 6, type=pa.bool_()),
    "conflict": pa.array([False] * 6, type=pa.bool_()),
    "asserted_by": pa.array(["cms", "epa-tri", "sec-adv", "cms-ma", "cms", "epa-tri"], type=pa.string()),
    "episode_count": pa.array([3, 1, 2, 4, 2, 1], type=pa.int32()),
    "date_precision": pa.array(["day", "year", "month", "day", "day", "year"], type=pa.string()),
    "audience": pa.array(["publishable"] * 6, type=pa.string()),
})

episodes = pa.table({
    "relationship_key": pa.array(["rk_1", "rk_2"], type=pa.string()),
    "asserted_by": pa.array(["cms-pecos", "epa-tri"], type=pa.string()),
    "episode_ordinal": pa.array([1, 1], type=pa.int32()),
    "valid_from": pa.array(["2024-01-01", "2024-01-01"], type=pa.string()),
    "valid_through": pa.array([None, None], type=pa.string()),
    "end_kind": pa.array(["open_reported", "reporting_year_only"], type=pa.string()),
    "date_precision": pa.array(["day", "year"], type=pa.string()),
    "date_basis": pa.array(["filing_effective_date", "reporting_year"], type=pa.string()),
    "observed_at": pa.array(["2026-12-15", "2026-11-30"], type=pa.string()),
    "evidence_locator": pa.array(["cms:PECOS-IND-1", "epa:TRI-9910"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable"], type=pa.string()),
})

print(json.dumps({
    "organizations": {"b64": write_zstd(orgs), "rows": orgs.num_rows},
    "projected_relationships": {"b64": write_zstd(rels), "rows": rels.num_rows},
    "relationship_episodes": {"b64": write_zstd(episodes), "rows": episodes.num_rows},
}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const raw = JSON.parse(proc.stdout);
  const tables = {};
  const urlMap = new Map();
  for (const [name, entry] of Object.entries(raw)) {
    const buf = Buffer.from(entry.b64, 'base64');
    const relPath = `releases/seed-v71/${name}.parquet`;
    const url = `${ORIGIN}/spicyentities/${relPath}`;
    urlMap.set(url, buf);
    tables[name] = {
      audience: 'publishable',
      rows: entry.rows,
      bytes: buf.byteLength,
      partitionKeys: [],
      parts: [{ partId: 'single', path: relPath, url, sha256: sha256(buf), bytes: buf.byteLength, rows: entry.rows, partitionValues: {} }],
    };
  }
  const manifest = client.parsePublicationV2(
    buildValidManifest({ tables, derivedTables: undefined }),
    MANIFEST_URL,
  );
  const mockFetch = async url => {
    const body = urlMap.get(String(url));
    return body ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } }) : new Response('404', { status: 404 });
  };
  const dossier = await client.loadEntityDossier(manifest, 'org:root_co', { fetchImpl: mockFetch });

  // Outgoing child->parent (`cms_ma_parent_of`, `epa_tri_parent_of`) land in root_co's parents!
  assert.deepEqual(
    dossier.ownershipTree.parents.map(p => [p.entityId, p.relationshipType]).sort(),
    [
      ['org:parent_cms_ma', 'cms_ma_parent_of'],
      ['org:parent_epa', 'epa_tri_parent_of'],
    ],
  );
  // Outgoing parent->child (`cms_indirect_owner_of`, `sec_adv_indirect_owner_of`, `cms_direct_owner_of`)
  // AND incoming child->parent (`sub_epa_fac --epa_tri_parent_of--> root_co`) land in root_co's subsidiaries!
  const subPairs = dossier.ownershipTree.subsidiaries.map(s => [s.entityId, s.relationshipType]).sort();
  assert.deepEqual(subPairs, [
    ['org:sub_adv_ind', 'sec_adv_indirect_owner_of'],
    ['org:sub_cms_dir', 'cms_direct_owner_of'],
    ['org:sub_cms_ind', 'cms_indirect_owner_of'],
    ['org:sub_epa_fac', 'epa_tri_parent_of'],
  ]);
  assert.equal(dossier.otherRelationships.length, 0);

  // Also check from the facility child's perspective: root_co appears in sub_epa_fac's parents!
  const facDossier = await client.loadEntityDossier(manifest, 'org:sub_epa_fac', { fetchImpl: mockFetch });
  assert.deepEqual(
    facDossier.ownershipTree.parents.map(p => [p.entityId, p.relationshipType]),
    [['org:root_co', 'epa_tri_parent_of']],
  );
  assert.equal(facDossier.ownershipTree.subsidiaries.length, 0);

  // Verify episode_count, datePrecision, dateBasis, endKind, observedAt hydrated on ownership edges & receipts
  const cmsInd = dossier.ownershipTree.subsidiaries.find(s => s.relationshipKey === 'rk_1');
  assert.ok(cmsInd);
  assert.equal(cmsInd.episodeCount, 3);
  assert.equal(cmsInd.datePrecision, 'day');
  assert.equal(cmsInd.dateBasis, 'filing_effective_date');
  assert.equal(cmsInd.endKind, 'open_reported');
  assert.equal(cmsInd.observedAt, '2026-12-15');
  assert.equal(cmsInd.receipts[0].dateBasis, 'filing_effective_date');
  assert.equal(cmsInd.receipts[0].observedAt, '2026-12-15');
});

test('CROSSWALK_SYSTEM_META covers all 77 canonical seed-v71 identifier schemes and key fixes', () => {
  const canonical77 = [
    'bioguide', 'fjc', 'fec_candidate', 'nppes', 'sam', 'sec', 'ein', 'fec_committee',
    'lda_registrant', 'lda_client', 'regulations_gov_agency', 'federal_agencies',
    'federal_register_agency', 'bioguide_previous', 'ballotpedia', 'bonica_rid', 'cspan',
    'google_entity_id', 'govtrack', 'house_history', 'icpsr', 'lis', 'maplight',
    'opensecrets', 'pictorial', 'thomas', 'votesmart', 'wikidata', 'wikipedia',
    'fdic_cert', 'ipeds_system', 'ipeds_unitid', 'ipeds_unitid_previous', 'lei', 'opeid',
    'ror', 'sec_series', 'wikidata_org', 'lda_lobbyist', 'federal_hierarchy_org',
    'fpds_agency', 'ecfr_agency', 'opm_subelement', 'lcnaf', 'house_committee',
    'thomas_committee', 'courtlistener_court', 'pacer_pcl_court', 'fjc_court_label',
    'sec_person', 'ct_witness_appearance', 'courtlistener_person', 'scdb_justice',
    'senate_nomination', 'congressional_institution', 'fara_reg', 'ofac_uid',
    'sam_exclusion_id', 'cms_pac_id', 'cms_ccn', 'npi', 'gleif_ra_entity', 'bic', 'mic',
    'pudl_ex21_sub', 'sec_crd', 'sec_adv_file', 'dotgov_domain', 'ocd_person',
    'ocd_organization', 'fcc_frn', 'epa_frs', 'epa_tri_facility', 'cisa_dotgov_org',
    'epa_tri_org', 'opm_plum_appointee', 'state_charter',
  ];
  assert.equal(canonical77.length, 77);
  for (const scheme of canonical77) {
    const meta = client.CROSSWALK_SYSTEM_META[scheme];
    assert.ok(meta && typeof meta.label === 'string' && meta.label.length > 0, `Missing CROSSWALK_SYSTEM_META entry for ${scheme}`);
  }
  // Key mismatch & URL hardening fixes specifically verified
  assert.equal(client.CROSSWALK_SYSTEM_META.fara_reg.label, 'FARA Reg');
  assert.equal(client.CROSSWALK_SYSTEM_META.ofac_uid.label, 'OFAC SDN UID');
  assert.equal(client.CROSSWALK_SYSTEM_META.pudl_ex21_sub.label, 'SEC Ex. 21 Sub');
  assert.equal(client.CROSSWALK_SYSTEM_META.fcc_frn.label, 'FCC FRN');
  assert.equal(client.CROSSWALK_SYSTEM_META.opm_plum_appointee.label, 'OPM Plum Appointee');
  // P1-1: ROR full URLs do not double-prefix, and dotgov_domain validates strict .gov hosts
  assert.equal(client.CROSSWALK_SYSTEM_META.ror.url('https://ror.org/03vek6s52'), 'https://ror.org/03vek6s52');
  assert.equal(client.CROSSWALK_SYSTEM_META.ror.url('03vek6s52'), 'https://ror.org/03vek6s52');
  assert.equal(client.CROSSWALK_SYSTEM_META.dotgov_domain.url('NASA.gov'), 'https://nasa.gov');
  assert.equal(client.CROSSWALK_SYSTEM_META.dotgov_domain.url('https://epa.gov/'), 'https://epa.gov');
  assert.equal(client.CROSSWALK_SYSTEM_META.dotgov_domain.url('evil.com/phish'), undefined);
  assert.equal(client.CROSSWALK_SYSTEM_META.dotgov_domain.url('bad host.gov'), undefined);
});

test('dark seed-v71 tables (entity_judgements, entity_lifecycle_events, full entity_labels) load fail-closed and render on EntityDossierView', async () => {
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

def write_zstd(t):
    b = io.BytesIO()
    pq.write_table(t, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

orgs = pa.table({
    "org_id": pa.array(["org:target_agency", "org:successor_agency", "org:hidden_internal"], type=pa.string()),
    "canonical_name": pa.array(["Bureau of Public Energy", "Department of Clean Energy", "Hidden Internal Org"], type=pa.string()),
    "status": pa.array(["active", "active", "active"], type=pa.string()),
    "role_or_kind": pa.array(["agency", "agency", "private"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "internal_evidence_only"], type=pa.string()),
})

identifiers = pa.table({
    "org_id": pa.array(["org:target_agency", "org:target_agency", "org:target_agency"], type=pa.string()),
    "entity_kind": pa.array(["organization"] * 3, type=pa.string()),
    "source_system": pa.array(["sec", "fara_reg", "ofac_uid"], type=pa.string()),
    "source_identifier": pa.array(["0000999888", "6543", "OFAC-4411"], type=pa.string()),
    "is_primary": pa.array([True, False, False], type=pa.bool_()),
    "valid_from": pa.array(["2015-01-01", "2020-06-01", "2022-03-01"], type=pa.string()),
    "valid_through": pa.array([None, None, None], type=pa.string()),
    "audience": pa.array(["publishable"] * 3, type=pa.string()),
})

judgements = pa.table({
    "judgement_id": pa.array([
        "jdg-1111111111111111", "jdg-2222222222222222", "jdg-3333333333333333",
        "jdg-4444444444444444", "jdg-5555555555555555", "jdg-6666666666666666",
        "jdg-7777777777777777", "jdg-8888888888888888",
    ], type=pa.string()),
    "entity_kind": pa.array([
        "organization", "organization", "organization", "organization",
        "organization", "organization", "person", "organization",
    ], type=pa.string()),
    "left_source_system": pa.array(["sec"] * 7 + ["org_mention"], type=pa.string()),
    "left_source_identifier": pa.array(["0000999888"] * 7 + ["m:abcdef0123456789"], type=pa.string()),
    "right_source_system": pa.array([
        "fara_reg", "ofac_uid", "ofac_uid", "fara_reg",
        "fara_reg", "fara_reg", "fara_reg", "sec",
    ], type=pa.string()),
    "right_source_identifier": pa.array([
        "6543", "OFAC-4411", "OFAC-4411", "6543",
        "6543", "6543", "6543", "0000999888",
    ], type=pa.string()),
    "judgement": pa.array([
        "positive", "positive", "negative", "positive",
        None, "", "positive", "positive",
    ], type=pa.string()),
    "evidence_grade": pa.array(["E1", "E3", "E2", "E4", "E1", "E1", "E1", "E2"], type=pa.string()),
    "method_version": pa.array([
        "anchor:direct@v1", "gleif-crosswalk@v2", "neg-test@v1", "retracted@v1",
        "null-verdict@v1", "blank-verdict@v1", "wrong-kind@v1", "mention-link@v1",
    ], type=pa.string()),
    "actor": pa.array(["pipeline"] * 8, type=pa.string()),
    "created_at": pa.array(["2026-10-01T00:00:00Z"] * 8, type=pa.string()),
    "retracted_at": pa.array([None, None, None, "2026-11-01T00:00:00Z", None, None, None, None], type=pa.string()),
    "rationale": pa.array([
        "Direct publisher CIK-FARA registration crosswalk",
        "Pinned third-party OFAC match",
        "MUST NOT LEAK negative judgement",
        "MUST NOT LEAK retracted judgement",
        "MUST NOT LEAK null verdict",
        "MUST NOT LEAK empty verdict",
        "MUST NOT LEAK wrong entity_kind",
        "MUST NOT LEAK org_mention system",
    ], type=pa.string()),
    "audience": pa.array(["publishable"] * 8, type=pa.string()),
})

org_cw = pa.table({
    "org_id": pa.array(["org:target_agency"], type=pa.string()),
    "canonical_name": pa.array(["Bureau of Public Energy"], type=pa.string()),
    "status": pa.array(["active"], type=pa.string()),
    "state": pa.array(["DC"], type=pa.string()),
    "country": pa.array(["US"], type=pa.string()),
    "parent_org_id": pa.array(["org:successor_agency"], type=pa.string()),
    "identifier_count": pa.array([3], type=pa.int32()),
    "affiliated_person_count": pa.array([12], type=pa.int32()),
    "uei": pa.array(["ABC123456789"], type=pa.string()),
    "audience": pa.array(["publishable"], type=pa.string()),
})

lifecycle = pa.table({
    "event_id": pa.array(["ev-1", "ev-2", "ev-3"], type=pa.string()),
    "entity_id": pa.array(["org:target_agency", "org:target_agency", "org:target_agency"], type=pa.string()),
    "entity_kind": pa.array(["organization"] * 3, type=pa.string()),
    "event_kind": pa.array(["renamed", "merged", "merged"], type=pa.string()),
    "effective_on": pa.array(["2018-04-01", "2024-09-15", "2025-01-01"], type=pa.string()),
    "related_entity_id": pa.array([None, "org:successor_agency", "org:hidden_internal"], type=pa.string()),
    "evidence": pa.array([
        "Federal Register rename notice 83 FR 14001",
        "sec:0000999888-24-000010",
        "Internal merge check",
    ], type=pa.string()),
})

# 10 displayable labels (>8!) + 1 matching_alias that MUST be excluded per P5 D6
label_names = [f"Historical Alias {i}" for i in range(1, 11)] + ["secret_matching_token"]
label_kinds = ["former", "dba", "short", "alias", "former", "dba", "alias", "former", "dba", "alias", "matching_alias"]
labels = pa.table({
    "entity_id": pa.array(["org:target_agency"] * 11, type=pa.string()),
    "entity_kind": pa.array(["organization"] * 11, type=pa.string()),
    "label": pa.array(label_names, type=pa.string()),
    "label_kind": pa.array(label_kinds, type=pa.string()),
    "tenure": pa.array([0] * 11, type=pa.int64()),
    "valid_from": pa.array(["2010-01-01"] * 11, type=pa.string()),
    "valid_through": pa.array(["2018-03-31", None, None, None, "2019-12-31", None, None, "2020-06-30", None, None, None], type=pa.string()),
})

print(json.dumps({
    "organizations": {"b64": write_zstd(orgs), "rows": orgs.num_rows},
    "organization_crosswalk": {"b64": write_zstd(org_cw), "rows": org_cw.num_rows},
    "entity_identifiers": {"b64": write_zstd(identifiers), "rows": identifiers.num_rows},
    "entity_judgements": {"b64": write_zstd(judgements), "rows": judgements.num_rows},
    "entity_lifecycle_events": {"b64": write_zstd(lifecycle), "rows": lifecycle.num_rows},
    "entity_labels": {"b64": write_zstd(labels), "rows": labels.num_rows},
}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const raw = JSON.parse(proc.stdout);
  const tables = {};
  const urlMap = new Map();
  for (const [name, entry] of Object.entries(raw)) {
    const buf = Buffer.from(entry.b64, 'base64');
    const relPath = `releases/seed-v71/${name}.parquet`;
    const url = `${ORIGIN}/spicyentities/${relPath}`;
    urlMap.set(url, buf);
    tables[name] = {
      audience: 'publishable',
      rows: entry.rows,
      bytes: buf.byteLength,
      partitionKeys: [],
      parts: [{ partId: 'single', path: relPath, url, sha256: sha256(buf), bytes: buf.byteLength, rows: entry.rows, partitionValues: {} }],
    };
  }
  const manifest = client.parsePublicationV2(
    buildValidManifest({ tables, derivedTables: undefined }),
    MANIFEST_URL,
  );
  const dossier = await client.loadEntityDossier(manifest, 'org:target_agency', {
    fetchImpl: async url => {
      const body = urlMap.get(String(url));
      return body ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } }) : new Response('404', { status: 404 });
    },
  });

  // Judgements: ONLY explicit positive, unretracted, kind-matched, non-mention rows kept; grades attached to crosswalk chips
  assert.equal(dossier.judgements.length, 2);
  assert.deepEqual(dossier.judgements.map(j => j.evidenceGrade), ['E1', 'E3']);
  assert.equal(dossier.judgements.some(j => j.rationale?.includes('MUST NOT LEAK')), false);
  const faraChip = dossier.crosswalk.find(c => c.system === 'fara_reg');
  assert.equal(faraChip?.evidenceGrade, 'E1');
  assert.equal(faraChip?.methodVersion, 'anchor:direct@v1');
  const ofacChip = dossier.crosswalk.find(c => c.system === 'ofac_uid');
  assert.equal(ofacChip?.evidenceGrade, 'E3');

  // P2-4: organization_crosswalk metadata columns (status, state, country, parent_org_id, identifier_count, affiliated_person_count) never emit spurious chips; uei maps to sam
  assert.ok(dossier.crosswalk.some(c => c.system === 'sam' && c.value === 'ABC123456789'));
  for (const metaCol of ['status', 'state', 'country', 'parent_org', 'identifier_count', 'affiliated_person_count']) {
    assert.equal(dossier.crosswalk.some(c => c.system === metaCol), false, `Unexpected metadata chip ${metaCol}`);
  }

  // Lifecycle events: sorted chronologically, internal related entity omitted fail-closed
  assert.equal(dossier.lifecycleEvents.length, 3);
  assert.equal(dossier.lifecycleEvents[0].eventKind, 'renamed');
  assert.equal(dossier.lifecycleEvents[0].effectiveOn, '2018-04-01');
  assert.equal(dossier.lifecycleEvents[1].relatedEntityId, 'org:successor_agency');
  assert.equal(dossier.lifecycleEvents[1].relatedEntityName, 'Department of Clean Energy');
  assert.equal(dossier.lifecycleEvents[1].receipt?.sourceTag, 'SEC EDGAR');
  assert.equal(dossier.lifecycleEvents[2].relatedEntityId, null); // org:hidden_internal blocked!

  // Labels: ALL 10 displayable labels retained (no 8-chip truncation!), matching_alias excluded!
  assert.equal(dossier.labels.length, 10);
  assert.equal(dossier.labels.some(l => l.label === 'secret_matching_token'), false);
  assert.ok(dossier.labels.some(l => l.label === 'Historical Alias 10' && l.validFrom === '2010-01-01'));

  // SSR render check: judgements badges, lifecycle timeline, all 10 labels with dates, and EgoNetworkPanel!
  const html = renderToStaticMarkup(
    React.createElement(EntityDossierView, {
      manifest: null,
      manifestError: null,
      entityId: 'org:target_agency',
      directory: [],
      initialDossier: dossier,
      initialEgoNetwork: {
        found: true,
        centerEntityId: 'org:target_agency',
        centerName: 'Bureau of Public Energy',
        centerKind: 'organization',
        totalDirectNeighbors: 2,
        hubCap: 250,
        hubNeighborsSkippedForShared: 0,
        sharedPeersTruncated: false,
        mode: 'strict_links',
        relationshipFamilies: [],
        elapsedMs: 1.2,
        clusters: [
          {
            family: 'ownership_control',
            label: 'Ownership & Control',
            totalCount: 1,
            neighbors: [
              {
                entityId: 'org:successor_agency',
                canonicalName: 'Department of Clean Energy',
                entityKind: 'organization',
                isTier2Ref: false,
                relationshipTypes: ['parent_of'],
                families: ['ownership_control'],
                direction: 'outgoing',
                degree: 4,
                assumedOpenOnly: false,
              },
            ],
          },
        ],
        sharedPeers: [
          {
            entityId: 'org:peer_corp',
            canonicalName: 'Grid Oversight Corp',
            entityKind: 'organization',
            isTier2Ref: false,
            sharedCount: 2,
            adamicAdarScore: 1.5,
            isDirectNeighbor: false,
            degree: 3,
            sharedConnectors: [
              { entityId: 'org:successor_agency', canonicalName: 'Department of Clean Energy', degree: 4 },
            ],
            sharedFamilies: ['ownership_control'],
          },
        ],
      },
      onNavigateEntity: () => {},
      onOpenSixDegrees: () => {},
      onOpenSixDegreesPair: () => {},
    }),
  );
  assert.match(html, /se-grade-badge is-e1/);
  assert.match(html, /anchor:direct@v1/);
  assert.match(html, /Direct publisher CIK-FARA registration crosswalk/);
  assert.match(html, /Lifecycle Timeline/);
  assert.match(html, /2018-04-01/);
  assert.match(html, /Department of Clean Energy/);
  assert.match(html, /Historical Alias 10/);
  assert.match(html, /2010-01-01 – 2018-03-31/);
  assert.doesNotMatch(html, /secret_matching_token/);
  assert.match(html, /Ego Network &amp; Shared Neighbors/);
  assert.match(html, /Grid Oversight Corp/);
  assert.match(html, /2 shared/);

  // P1-1: EntityDossierView sanitizes unsafe crosswalk chip hrefs through isSafeHttpsHref
  const unsafeChipHtml = renderToStaticMarkup(
    React.createElement(EntityDossierView, {
      manifest: null,
      manifestError: null,
      entityId: 'org:target_agency',
      directory: [],
      initialDossier: {
        ...dossier,
        crosswalk: [
          { system: 'dotgov_domain', label: '.gov Domain', value: 'bad', href: 'javascript:alert(1)' },
          { system: 'ror', label: 'ROR', value: '03vek6s52', href: 'https://ror.org/03vek6s52' },
        ],
      },
      onNavigateEntity: () => {},
      onOpenSixDegrees: () => {},
    }),
  );
  assert.doesNotMatch(unsafeChipHtml, /href="javascript:/i);
  assert.match(unsafeChipHtml, /href="https:\/\/ror\.org\/03vek6s52"/);

  // Standalone EgoNetworkPanel smoke render
  const egoHtml = renderToStaticMarkup(
    React.createElement(EgoNetworkPanel, {
      manifest: null,
      entityId: 'org:target_agency',
      includeAssumedOpen: false,
      initialEgoNetwork: null,
      onNavigateEntity: () => {},
    }),
  );
  assert.equal(egoHtml, '');
});

test('sharded v2 searchEntities gracefully loads via bounded HTTP Byte-Range reads even when shards exceed maxParquetBytes', async () => {
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

def write_zstd(t):
    b = io.BytesIO()
    pq.write_table(t, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

org_shard = pa.table({
    "source_id": pa.array(["organizations"] * 3, type=pa.string()),
    "entity_id": pa.array(["org:solar_grid", "org:wind_power", "org:internal_skip"], type=pa.string()),
    "canonical_name": pa.array(["Solar Grid Holdings", "Wind Power Alliance", "Hidden Private Co"], type=pa.string()),
    "title": pa.array(["Solar Grid Holdings", "Wind Power Alliance", "Hidden Private Co"], type=pa.string()),
    "entity_kind": pa.array(["organization"] * 3, type=pa.string()),
    "label_kind": pa.array([None, None, None], type=pa.string()),
    "audience": pa.array(["publishable", "publishable", "internal_evidence_only"], type=pa.string()),
})

label_shard = pa.table({
    "source_id": pa.array(["entity_labels"] * 2, type=pa.string()),
    "entity_id": pa.array(["org:solar_grid", "org:wind_power"], type=pa.string()),
    "canonical_name": pa.array(["Solar Grid Holdings", "Wind Power Alliance"], type=pa.string()),
    "title": pa.array(["Solar Grid Holdings", "Wind Power Alliance"], type=pa.string()),
    "label": pa.array(["SunGrid DBA", "hidden_matching_token_xyz"], type=pa.string()),
    "label_kind": pa.array(["dba", "matching_alias"], type=pa.string()),
    "source_identifier": pa.array([None, None], type=pa.string()),
    "entity_kind": pa.array(["organization", "organization"], type=pa.string()),
    "audience": pa.array(["publishable", "publishable"], type=pa.string()),
})

print(json.dumps({
    "org": {"b64": write_zstd(org_shard), "rows": org_shard.num_rows},
    "lbl": {"b64": write_zstd(label_shard), "rows": label_shard.num_rows},
}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const parsed = JSON.parse(proc.stdout);
  const orgBuf = Buffer.from(parsed.org.b64, 'base64');
  const lblBuf = Buffer.from(parsed.lbl.b64, 'base64');

  const orgPath = 'releases/seed-v71/search_entities/source_id=organizations/shard_bucket=00/part-0.parquet';
  const lblPath = 'releases/seed-v71/search_entities/source_id=entity_labels/shard_bucket=00/part-0.parquet';
  const orgUrl = `${ORIGIN}/spicyentities/${orgPath}`;
  const lblUrl = `${ORIGIN}/spicyentities/${lblPath}`;

  const manifest = client.parsePublicationV2(
    buildValidManifest({
      searchEntities: {
        audience: 'publishable',
        rows: parsed.org.rows + parsed.lbl.rows,
        bytes: orgBuf.byteLength + lblBuf.byteLength,
        partitionKeys: ['source_id', 'shard_bucket'],
        parts: [
          {
            partId: 'source_id=organizations/shard_bucket=00',
            path: orgPath,
            url: orgUrl,
            sha256: sha256(orgBuf),
            bytes: orgBuf.byteLength,
            rows: parsed.org.rows,
            partitionValues: { source_id: 'organizations', shard_bucket: '00' },
          },
          {
            partId: 'source_id=entity_labels/shard_bucket=00',
            path: lblPath,
            url: lblUrl,
            sha256: sha256(lblBuf),
            bytes: lblBuf.byteLength,
            rows: parsed.lbl.rows,
            partitionValues: { source_id: 'entity_labels', shard_bucket: '00' },
          },
        ],
      },
    }),
    MANIFEST_URL,
  );

  const rangeBuffers = new Map([
    [orgUrl, orgBuf],
    [lblUrl, lblBuf],
  ]);
  let rangeCalls = 0;
  const rangeFetch = async (url, init) => {
    assert.equal(init.redirect, 'error');
    const buf = rangeBuffers.get(String(url));
    if (!buf) return new Response('not found', { status: 404 });
    const rangeHdr = init.headers?.Range ?? init.headers?.range;
    if (rangeHdr) {
      rangeCalls++;
      const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHdr);
      assert.ok(m, `Unexpected Range header ${rangeHdr}`);
      const start = Number(m[1]);
      const end = Math.min(buf.byteLength - 1, Number(m[2]));
      const slice = buf.subarray(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          'Content-Length': String(slice.byteLength),
          'Content-Range': `bytes ${start}-${end}/${buf.byteLength}`,
        },
      });
    }
    return new Response(buf, { status: 200, headers: { 'Content-Length': String(buf.byteLength) } });
  };

  // Force maxParquetBytes BELOW shard size so BOTH shards exceed the full-download cap!
  const directory = await client.loadEntityDirectory(manifest, {
    fetchImpl: rangeFetch,
    maxParquetBytes: 512,
  });
  assert.ok(rangeCalls > 0, 'Expected bounded HTTP Range requests on oversized search_entities shards');
  assert.deepEqual(
    directory.map(d => d.entityId),
    ['org:solar_grid', 'org:wind_power'],
  );
  assert.equal(directory.some(d => d.entityId === 'org:internal_skip'), false);

  // On-demand shard search finds alias match across sharded entity_labels even over Range!
  const callsBeforeSearch = rangeCalls;
  const hits = await client.searchEntityShards(manifest, 'SunGrid', {
    fetchImpl: rangeFetch,
    maxParquetBytes: 512,
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].entityId, 'org:solar_grid');
  assert.equal(hits[0].matchedLabel, 'SunGrid DBA');
  assert.ok(rangeCalls > callsBeforeSearch);

  // P0-2: matching_alias row in search_entities MUST NEVER surface in autocomplete results!
  const callsBeforeCachedSearch = rangeCalls;
  const aliasLeakHits = await client.searchEntityShards(manifest, 'hidden_matching_token_xyz', {
    fetchImpl: rangeFetch,
    maxParquetBytes: 512,
  });
  assert.equal(aliasLeakHits.length, 0);
  // P1-3: repeated query hits bounded LRU cache with zero extra network range requests!
  assert.equal(rangeCalls, callsBeforeCachedSearch);

  // P1-3: concurrent slice() calls on createBoundedRangeAsyncBuffer cannot race past maxRangeBudgetBytes
  const fakePin = {
    path: orgPath,
    url: orgUrl,
    sha256: sha256(orgBuf),
    bytes: 200 * 1024,
    rows: 3,
  };
  const tightBuf = client.createBoundedRangeAsyncBuffer(fakePin, ORIGIN, {
    maxRangeBudgetBytes: 64 * 1024, // min clamp is 64 KiB
    fetchImpl: async (_url, init) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      const start = Number(m[1]);
      const end = Number(m[2]);
      const len = end - start + 1;
      return new Response(new Uint8Array(len), {
        status: 206,
        headers: {
          'Content-Length': String(len),
          'Content-Range': `bytes ${start}-${end}/${fakePin.bytes}`,
        },
      });
    },
  });
  const [r1, r2] = await Promise.allSettled([
    tightBuf.slice(0, 40 * 1024),
    tightBuf.slice(40 * 1024, 80 * 1024),
  ]);
  assert.equal(r1.status, 'fulfilled');
  assert.equal(r2.status, 'rejected');
  assert.match(String(r2.reason), /budget/);
});

test('parsePublicationV2 & loadCsrGraphShard support 6 families (including grants_payments + sanctions_exclusions), optional graphArtifacts.active, hub_class without node, and bit-7 refusal', async () => {
  const script = `
import base64, io, json
import pyarrow as pa
import pyarrow.parquet as pq

def enc(tbl):
    b = io.BytesIO()
    pq.write_table(tbl, b, compression="zstd", compression_level=3, data_page_version="1.0")
    return base64.b64encode(b.getvalue()).decode("ascii")

# Legacy graph_nodes with redundant node column and no hub_class
full_nodes = pa.table({
    "node_idx": pa.array([0, 1], type=pa.int32()),
    "node": pa.array(["org:donor", "org:grantee"], type=pa.string()),
    "entity_id": pa.array(["org:donor", "org:grantee"], type=pa.string()),
    "entity_kind": pa.array([1, 1], type=pa.int8()),
    "canonical_name": pa.array(["Civic Donor", "Public Grantee"], type=pa.string()),
    "strict_degree": pa.array([1, 1], type=pa.int32()),
    "link_degree": pa.array([1, 1], type=pa.int32()),
})
full_topo = pa.table({
    "edge_idx": pa.array([0], type=pa.int32()),
    "src_idx": pa.array([0], type=pa.int32()),
    "dst_idx": pa.array([1], type=pa.int32()),
    "rel_type_id": pa.array([0], type=pa.int16()),
    "flags": pa.array([97], type=pa.uint8()),
}).replace_schema_metadata({
    b"spicyentities.rel_type_vocab": json.dumps(["granted_to"]).encode("utf-8"),
})

# Active graph_nodes_active omits redundant node column and carries hub_class
active_nodes = pa.table({
    "node_idx": pa.array([0, 1], type=pa.int32()),
    "entity_id": pa.array(["org:donor", "org:grantee"], type=pa.string()),
    "entity_kind": pa.array([1, 1], type=pa.int8()),
    "canonical_name": pa.array(["Civic Donor", "Public Grantee"], type=pa.string()),
    "strict_degree": pa.array([1, 1], type=pa.int32()),
    "link_degree": pa.array([1, 1], type=pa.int32()),
    "hub_class": pa.array(["normal", "tier1_hub"], type=pa.string()),
})
active_topo = pa.table({
    "edge_idx": pa.array([0], type=pa.int32()),
    "src_idx": pa.array([0], type=pa.int32()),
    "dst_idx": pa.array([1], type=pa.int32()),
    "rel_type_id": pa.array([0], type=pa.int16()),
    "flags": pa.array([97], type=pa.uint8()),
}).replace_schema_metadata({
    b"spicyentities.rel_type_vocab": json.dumps(["granted_to"]).encode("utf-8"),
})

# Malicious topology with reserved bit 7 (128 | 97 = 225)
bad_bit7_topo = pa.table({
    "edge_idx": pa.array([0], type=pa.int32()),
    "src_idx": pa.array([0], type=pa.int32()),
    "dst_idx": pa.array([1], type=pa.int32()),
    "rel_type_id": pa.array([0], type=pa.int16()),
    "flags": pa.array([225], type=pa.uint8()),
}).replace_schema_metadata({
    b"spicyentities.rel_type_vocab": json.dumps(["granted_to"]).encode("utf-8"),
})

print(json.dumps({
    "full_nodes": {"b64": enc(full_nodes), "rows": full_nodes.num_rows},
    "full_topo": {"b64": enc(full_topo), "rows": full_topo.num_rows},
    "active_nodes": {"b64": enc(active_nodes), "rows": active_nodes.num_rows},
    "active_topo": {"b64": enc(active_topo), "rows": active_topo.num_rows},
    "bad_bit7_topo": {"b64": enc(bad_bit7_topo), "rows": bad_bit7_topo.num_rows},
}))
`;
  const proc = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  const raw = JSON.parse(proc.stdout);
  const makePin = (entry, relPath) => {
    const buf = Buffer.from(entry.b64, 'base64');
    return {
      buf,
      pin: {
        path: relPath,
        url: `${ORIGIN}/spicyentities/${relPath}`,
        sha256: sha256(buf),
        bytes: buf.byteLength,
        rows: entry.rows,
      },
    };
  };

  const fullNodes = makePin(raw.full_nodes, 'releases/seed-v73/graph_nodes.parquet');
  const fullTopo = makePin(raw.full_topo, 'releases/seed-v73/graph_topology.parquet');
  const activeNodes = makePin(raw.active_nodes, 'releases/seed-v73/graph_nodes_active.parquet');
  const activeTopo = makePin(raw.active_topo, 'releases/seed-v73/graph_topology_active.parquet');
  const grantsShard = makePin(raw.full_topo, 'releases/seed-v73/graph/graph_topology_grants_payments.parquet');
  const sanctionsShard = makePin(raw.full_topo, 'releases/seed-v73/graph/graph_topology_sanctions_exclusions.parquet');
  const badBit7 = makePin(raw.bad_bit7_topo, 'releases/seed-v73/graph_topology_active.parquet');

  // 1. Legacy seed-v71/v72 manifest omitting graphArtifacts.active still parses cleanly
  const legacyManifest = client.parsePublicationV2(
    buildValidManifest({
      releaseId: 'seed-v72',
      graphArtifacts: {
        audience: 'publishable',
        topology: fullTopo.pin,
        nodes: fullNodes.pin,
        familyShards: {
          sanctions_exclusions: { audience: 'publishable', ...sanctionsShard.pin },
        },
      },
    }),
    MANIFEST_URL,
  );
  assert.equal(legacyManifest.graphArtifacts.active, undefined);
  assert.ok(legacyManifest.graphArtifacts.familyShards.sanctions_exclusions);
  await assert.rejects(
    client.loadCsrGraphShard(legacyManifest, 'active'),
    /does not include active CSR graphArtifacts/,
  );

  // 2. seed-v73 manifest with all 6 familyShards (including grants_payments + sanctions_exclusions) + graphArtifacts.active
  const v73Manifest = client.parsePublicationV2(
    buildValidManifest({
      releaseId: 'seed-v73',
      graphArtifacts: {
        audience: 'publishable',
        topology: fullTopo.pin,
        nodes: fullNodes.pin,
        active: {
          audience: 'publishable',
          topology: activeTopo.pin,
          nodes: activeNodes.pin,
        },
        familyShards: {
          lobbying_fara: { audience: 'publishable', ...grantsShard.pin },
          boards_leadership: { audience: 'publishable', ...grantsShard.pin },
          ownership_control: { audience: 'publishable', ...grantsShard.pin },
          grants_payments: { audience: 'publishable', ...grantsShard.pin },
          sanctions_exclusions: { audience: 'publishable', ...sanctionsShard.pin },
          revolving_door_hearings: { audience: 'publishable', ...grantsShard.pin },
        },
      },
    }),
    MANIFEST_URL,
  );
  assert.equal(Object.keys(v73Manifest.graphArtifacts.familyShards).length, 6);
  assert.equal(v73Manifest.graphArtifacts.active.topology.path, 'releases/seed-v73/graph_topology_active.parquet');
  assert.equal(v73Manifest.graphArtifacts.active.nodes.path, 'releases/seed-v73/graph_nodes_active.parquet');

  // Active without explicit audience inherits publishable from parent graphArtifacts
  const inheritedAudManifest = client.parsePublicationV2(
    buildValidManifest({
      releaseId: 'seed-v73',
      graphArtifacts: {
        audience: 'publishable',
        topology: fullTopo.pin,
        nodes: fullNodes.pin,
        active: {
          topology: activeTopo.pin,
          nodes: activeNodes.pin,
        },
      },
    }),
    MANIFEST_URL,
  );
  assert.equal(inheritedAudManifest.graphArtifacts.active.audience, 'publishable');

  // 3. Fail-closed rejections on malformed graphArtifacts.active & unknown familyShards
  for (const [label, mutator, expectedErr] of [
    ['null active', g => { g.active = null; }, /graphArtifacts\.active must be an object/],
    ['bad active audience', g => { g.active.audience = 'internal_evidence_only'; }, /privacy refusal/],
    ['missing active nodes', g => { delete g.active.nodes; }, /graphArtifacts\.active\.nodes/],
    ['cross-origin active topology', g => { g.active.topology.url = 'https://evil.example/graph_topology_active.parquet'; }, /cross-origin/],
    ['traversal in active nodes path', g => { g.active.nodes.path = 'releases/../secret.parquet'; }, /invalid path segment/],
    ['unknown family shard key', g => { g.familyShards.bogus_family = { ...grantsShard.pin }; }, /Unknown relationship family shard/],
  ]) {
    const bad = buildValidManifest({
      releaseId: 'seed-v73',
      graphArtifacts: {
        audience: 'publishable',
        topology: structuredClone(fullTopo.pin),
        nodes: structuredClone(fullNodes.pin),
        active: {
          audience: 'publishable',
          topology: structuredClone(activeTopo.pin),
          nodes: structuredClone(activeNodes.pin),
        },
        familyShards: {
          grants_payments: { audience: 'publishable', ...structuredClone(grantsShard.pin) },
        },
      },
    });
    mutator(bad.graphArtifacts);
    assert.throws(() => client.parsePublicationV2(bad, MANIFEST_URL), expectedErr, label);
  }

  // 4. End-to-end loadCsrGraphShard over active CSR (hub_class present, no node col) & grants_payments shard
  const urlMap = new Map([
    [fullNodes.pin.url, fullNodes.buf],
    [fullTopo.pin.url, fullTopo.buf],
    [activeNodes.pin.url, activeNodes.buf],
    [activeTopo.pin.url, activeTopo.buf],
    [grantsShard.pin.url, grantsShard.buf],
  ]);
  const mockFetch = async url => {
    const body = urlMap.get(String(url));
    return body
      ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } })
      : new Response('not found', { status: 404 });
  };

  const activeCsr = await client.loadCsrGraphShard(v73Manifest, 'active', { fetchImpl: mockFetch });
  assert.equal(activeCsr.numNodes, 2);
  assert.deepEqual(activeCsr.hubClasses, ['normal', 'tier1_hub']);

  const grantsCsr = await client.loadCsrGraphShard(v73Manifest, 'grants_payments', { fetchImpl: mockFetch });
  assert.equal(grantsCsr.numNodes, 2);
  assert.equal(grantsCsr.hubClasses, undefined);

  // Oversized full topology automatically falls back to graphArtifacts.active when family === 'all'
  const oversizedFullManifest = {
    ...v73Manifest,
    graphArtifacts: {
      ...v73Manifest.graphArtifacts,
      topology: { ...v73Manifest.graphArtifacts.topology, bytes: client.MAX_PARQUET_BYTES + 1024 },
    },
  };
  const fallbackActiveCsr = await client.loadCsrGraphShard(oversizedFullManifest, 'all', { fetchImpl: mockFetch });
  assert.deepEqual(fallbackActiveCsr.hubClasses, ['normal', 'tier1_hub']);

  // Reserved bit 7 in active topology fails closed on loadCsrGraphShard
  const badBit7Manifest = client.parsePublicationV2(
    buildValidManifest({
      releaseId: 'seed-v73',
      graphArtifacts: {
        audience: 'publishable',
        topology: fullTopo.pin,
        nodes: fullNodes.pin,
        active: {
          audience: 'publishable',
          topology: badBit7.pin,
          nodes: activeNodes.pin,
        },
      },
    }),
    MANIFEST_URL,
  );
  const badUrlMap = new Map(urlMap);
  badUrlMap.set(badBit7.pin.url, badBit7.buf);
  await assert.rejects(
    client.loadCsrGraphShard(badBit7Manifest, 'active', {
      fetchImpl: async url => {
        const body = badUrlMap.get(String(url));
        return body
          ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } })
          : new Response('not found', { status: 404 });
      },
    }),
    /Reserved bit 7/,
  );
});

test('schema_contract.v1.json offline drift gate (and live sibling parity when available)', () => {
  assert.deepEqual(
    graph.RELATIONSHIP_FAMILIES.map(f => f.id),
    [
      'lobbying_fara',
      'boards_leadership',
      'ownership_control',
      'grants_payments',
      'sanctions_exclusions',
      'revolving_door_hearings',
    ],
  );
  assert.equal(graph.CONFLICT_MASK, 28);
  assert.equal(graph.FLAG_RESERVED_BIT7, 128);
  assert.equal(graph.HARD_NEVER_TRAVERSE_MASK, 156);
  assert.deepEqual([...graph.HUB_CLASSES], ['none', 'daf_conduit', 'gov_chamber', 'registered_agent', 'fund_custodian']);
  assert.deepEqual([...graph.CONDUIT_HUB_CLASSES], ['daf_conduit', 'gov_chamber', 'registered_agent', 'fund_custodian']);
  assert.equal(client.FORBIDDEN_INTERNAL_TABLES.size, 26);
  assert.deepEqual([...client.FORBIDDEN_TABLE_PREFIXES], ['quarantine']);
  assert.deepEqual([...client.OWNERSHIP_PREDECESSOR_TO_SUCCESSOR].sort(), ['ror_successor_of', 'state_charter_merged_into']);
  assert.deepEqual([...client.OWNERSHIP_SUCCESSOR_TO_PREDECESSOR].sort(), ['cms_chow_successor_of']);

  for (const retired of ['bank_holding_parent_of', 'telecom_holding_parent_of']) {
    for (const [fam, set] of Object.entries(graph.RELATIONSHIP_FAMILY_PREDICATES)) {
      assert.equal(set.has(retired), false, `Retired predicate ${retired} leaked into ${fam}`);
    }
    assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(retired), false);
    assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(retired), false);
  }
  assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has('cms_managing_control_of'), false);
  assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has('cms_managing_control_of'), false);

  const canonicalChildToParent = [
    'bank_holding_subsidiary_of',
    'cms_ma_parent_of',
    'controlled_by_exempt_org',
    'epa_tri_parent_of',
    'gleif_direct_parent',
    'gleif_subfund_of',
    'gleif_ultimate_parent',
    'pudl_ex21_subsidiary_of',
    'ror_parent_of',
    'telecom_holding_subsidiary_of',
    'ultimate_parent',
  ];
  const canonicalParentToChild = [
    'cms_direct_owner_of',
    'cms_indirect_owner_of',
    'sec_adv_direct_owner_of',
    'sec_adv_indirect_owner_of',
  ];
  for (const p of canonicalChildToParent) assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(p), true, p);
  for (const p of canonicalParentToChild) assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(p), true, p);

  const candidatePaths = [
    path.resolve(process.cwd(), '../../spicyentities/src/spicyentities/data/schema_contract.v1.json'),
    path.resolve(process.cwd(), '../../../spicyentities/src/spicyentities/data/schema_contract.v1.json'),
  ];
  const contractPath = candidatePaths.find(candidate => existsSync(candidate));
  if (contractPath) {
    const contract = JSON.parse(readFileSync(contractPath, 'utf8'));
    assert.equal(contract.schemaVersion, 'spicyentities.schema_contract.v1');
    assert.deepEqual(graph.RELATIONSHIP_FAMILIES.map(f => f.id), Object.keys(contract.relationshipFamilies));
    assert.equal(Object.keys(contract.predicates).length, 99);
    const livePredToSucc = [];
    const liveSuccToPred = [];
    for (const [pred, meta] of Object.entries(contract.predicates)) {
      assert.equal(
        graph.RELATIONSHIP_FAMILY_PREDICATES[meta.family].has(pred),
        true,
        `Live contract drift: ${pred} missing from ${meta.family}`,
      );
      for (const alias of meta.deprecatedAliases ?? []) {
        for (const set of Object.values(graph.RELATIONSHIP_FAMILY_PREDICATES)) {
          assert.equal(set.has(alias), false);
        }
        assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(alias), false);
        assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(alias), false);
      }
      if (meta.ownershipOrientation === 'child_to_parent') {
        assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(pred), true, pred);
      } else {
        assert.equal(client.OWNERSHIP_CHILD_TO_PARENT.has(pred), false, pred);
      }
      if (meta.ownershipOrientation === 'parent_to_child') {
        assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(pred), true, pred);
      } else {
        assert.equal(client.OWNERSHIP_PARENT_TO_CHILD.has(pred), false, pred);
      }
      if (meta.ownershipOrientation === 'predecessor_to_successor') livePredToSucc.push(pred);
      if (meta.ownershipOrientation === 'successor_to_predecessor') liveSuccToPred.push(pred);
    }
    assert.deepEqual([...client.OWNERSHIP_PREDECESSOR_TO_SUCCESSOR].sort(), livePredToSucc.sort());
    assert.deepEqual([...client.OWNERSHIP_SUCCESSOR_TO_PREDECESSOR].sort(), liveSuccToPred.sort());
    assert.deepEqual([...graph.HUB_CLASSES], contract.hubClasses);
    assert.deepEqual([...graph.CONDUIT_HUB_CLASSES], contract.conduitHubClasses);
    assert.equal(graph.CONFLICT_MASK, contract.edgeFlags.conflictMask);
    assert.equal(graph.FLAG_RESERVED_BIT7, contract.edgeFlags.reservedBit7Mask);
    assert.equal(graph.HARD_NEVER_TRAVERSE_MASK, contract.edgeFlags.hardNeverTraverseMask);
    assert.deepEqual([...client.FORBIDDEN_INTERNAL_TABLES].sort(), [...contract.forbiddenInternalTables].sort());
    assert.deepEqual([...client.FORBIDDEN_TABLE_PREFIXES], contract.forbiddenTablePrefixes);
  }
});
