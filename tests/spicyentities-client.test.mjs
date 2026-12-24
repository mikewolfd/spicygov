import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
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
const { EvidenceReceiptList } = await loadTsxModule('components/entities/EvidenceReceiptList.tsx');
const { EntityDossierView } = await loadTsxModule('components/entities/EntityDossierView.tsx');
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

  // Verify SixDegreesView renders all 5 family chips and defaults assumed_open unchecked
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
