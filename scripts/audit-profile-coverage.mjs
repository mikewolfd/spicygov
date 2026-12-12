/**
 * From the repository root: node scripts/audit-profile-coverage.mjs > /tmp/profile-coverage.json
 * Exit 2 preserves a partial inventory when Explorer could not load all inputs.
 * This is a schema audit. It neither reads records nor certifies unique matches.
 */
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const {outputFiles} = await build({
  stdin: {resolveDir: process.cwd(), contents: `
    export {loadCollection, applyMetadata, DATA_BASE, supportingSection} from './lib/catalog';
    export {parseMetadata} from './lib/metadata';
    export {navigationColumns} from './lib/navigation';
    export {browseFields} from './lib/shared-browse';
    export {profileDisposition, profileScopes} from './lib/profile-keys';
  `},
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const {loadCollection, applyMetadata, DATA_BASE, parseMetadata, supportingSection, navigationColumns,
  browseFields, profileDisposition, profileScopes} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

function describe(table) {
  const disposition = profileDisposition(table);
  const keys = table.recordIdentity?.columns ?? [];
  return {
    table: table.id, family: table.family, role: table.category ?? null,
    supportingSection: supportingSection(table) ?? null,
    publication: table.publication?.kind, identity: table.publicationIdentity ?? table.artifactDigest,
    metadata: table.metadataState, recordsAvailable: table.recordsAvailable !== false,
    rows: table.rows, files: table.members.length,
    key: keys.map(column => ({column, type: table.columns.find(c => c.name === column)?.type})),
    disposition,
    // This row limit is the cache ceiling in lib/subject-key-cache.ts. Bytes can also force continuation.
    lookup: disposition.kind !== 'record' ? null :
      table.rows > 500000 ? 'bounded-scan' : 'key-cache-or-bounded-scan',
    groupColumns: profileScopes(table),
    sharedFields: browseFields(table).map(({axis, column}) =>
      ({axis, column, requires: axis === 'session' ? ['congress'] : []})),
    joinAudit: table.joinAudit, notes: table.connectionNotes,
  };
}

// One row per declaration, including self-links. Reverse means looking up source rows by target.
function directions(target, blocked = target?.available === false) {
  const describe = name => {
    const route = target?.directions?.[name];
    return {
      available: blocked ? false : route?.available ?? null,
      declaredAvailable: blocked ? route?.available : undefined,
      lookup: route?.lookup?.status ?? null,
    };
  };
  return {forward: describe('forward'), reverse: describe('reverse')};
}

const role = entry => entry?.role ?? entry?.semanticRole ?? entry?.semantic_role ??
  entry?.citationRole ?? entry?.citation_role;

function relationships(collection, bundle) {
  function rejection(join) {
    // Replay just this declaration to get the catalog's specific rejection, not unrelated table notes.
    const endpoints = collection.tables.filter(t => t.id === join?.child || t.id === join?.parent);
    const {tables} = applyMetadata(endpoints, {...bundle, joins: [join], omittedJoins: [], navigation: []});
    return tables[0]?.connectionNotes[0] ?? 'No published endpoint for this declaration.';
  }
  const scalar = join => ({
    source: join?.child, sourceColumns: join?.child_columns,
    target: join?.parent, targetColumns: join?.parent_columns,
    role: role(join), completeKey: join?.completeKey,
  });
  const accepted = new Set(collection.joins.map(j => JSON.stringify(scalar(j))));
  const recipes = collection.navigation ?? [];
  const included = new Set(recipes.map(s => s.id));
  return {
    joins: collection.joins.map(j => ({...scalar(j), ...directions(j), meaning: j.reason})),
    rejected: (bundle?.joins ?? []).filter(j => !accepted.has(JSON.stringify(scalar(j))))
      .map(j => ({...scalar(j), ...directions(j, true), reason: rejection(j)})),
    omitted: bundle?.omittedJoins ?? [],
    navigation: recipes.flatMap(spec => spec.targets.map((target, index) => ({
      id: spec.id, index, mode: spec.mode, source: spec.source,
      sourceColumns: navigationColumns({...spec, targets: [target]}),
      target: target.table, targetColumns: target.columns,
      role: role(target) ?? role(spec), completeKey: target.completeKey,
      ...directions(target), reason: target.unavailableReason ?? spec.unavailableReason ??
        (target.available === false ? 'Required fields or endpoint unavailable.' : undefined),
    }))),
    excludedNavigation: (bundle?.navigation ?? []).filter(spec => !included.has(spec.id))
      .map(spec => ({
        id: spec.id, source: spec.source, role: role(spec),
        sourceMetadata: collection.tables.find(t => t.id === spec.source)?.metadataState ?? 'unpublished',
        reason: spec.unavailableReason ?? 'Source unavailable to the selected Explorer collection.',
        targets: spec.targets.map(t => ({
          target: t.table, targetColumns: t.columns, role: role(t), completeKey: t.completeKey,
          reason: t.unavailableReason, ...directions(t, true),
        })),
      })),
  };
}

export async function auditProfiles() {
  // Observe the same metadata response as loadCollection, including declarations it rejects.
  const original = globalThis.fetch;
  const inputs = [];
  let bundle;
  globalThis.fetch = async (url, init) => {
    if (!url.startsWith(DATA_BASE + '/') || !url.endsWith('.json')) throw new Error('Expected public JSON only.');
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', 'SpicyGov-profile-coverage/1.0');
    const input = {url};
    inputs.push(input);
    try {
      const response = await original(url, {...init, headers, redirect: 'error'});
      input.status = response.status;
      // Leave byte-limited member manifests and optional filing descriptors to their own readers.
      if (response.ok && !url.includes('/generations/') && !url.includes('/fec-compatibility/')) {
        const bytes = await response.clone().arrayBuffer();
        input.sha256 = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
        if (url === DATA_BASE + '/explorer-metadata.v1.json') {
          bundle = parseMetadata(JSON.parse(new TextDecoder().decode(bytes)));
        }
      }
      return response;
    } catch (error) {
      input.error = error.message;
      throw error;
    }
  };
  let collection;
  try {
    collection = await loadCollection(AbortSignal.timeout(30000));
  } finally {
    globalThis.fetch = original;
  }

  const {metadata, warnings = []} = collection;
  const tables = collection.tables.map(describe).sort((a,b) => a.table.localeCompare(b.table));
  const relationshipsByKind = relationships(collection, bundle);
  return {
    format: 'spicygov-profile-coverage/1',
    semantics: 'Availability describes catalog navigation only. A record disposition permits an exact key check, which must still prove uniqueness. Null direction availability means undeclared.',
    inputsLoaded: Boolean(bundle) && !warnings.length && !collection.publicationsPending &&
      metadata.state !== 'unavailable' && metadata.state !== 'loading',
    inputs: inputs.sort((a,b) => a.url.localeCompare(b.url)), warnings, metadata,
    tables, relationships: relationshipsByKind,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await auditProfiles();
  console.log(JSON.stringify(report, null, 2));
  if (!report.inputsLoaded) process.exitCode = 2;
}
