// Only offer tables reviewed for display on SpicyGov. DDK enforces its own allowlist.
export const referenceTables = [
  {
    alias: 'agency-stats',
    label: 'Agency totals',
    description: 'How many dockets, documents and comments SpicyRegs has collected for each agency.',
    fields: { agency_code: 'Agency', docket_count: 'Dockets', document_count: 'Documents', comment_count: 'Comments' },
  },
  {
    alias: 'agency-monthly-volume',
    label: 'Monthly documents by agency',
    description: 'Documents posted each month, grouped by agency and document type.',
    fields: { agency_code: 'Agency', year: 'Year', month: 'Month', document_type: 'Document type', document_count: 'Documents' },
  },
  {
    alias: 'discovery-signals',
    label: 'Recent jumps in agency activity',
    description: 'These agencies posted at least twice their usual monthly number of documents in the last 30 days. SpicyRegs uses the previous year’s average and requires 24 documents that year.',
    fields: { agency_code: 'Agency', recent_30d: 'Last 30 days', baseline: 'Monthly average', ratio: 'Multiple' },
  },
] as const;

export type ReferenceTable = typeof referenceTables[number];
export type ReferenceVersion = {
  catalogSha256: string;
  fileVersion: string;
  versionId: string;
  representationId: string;
  releaseId: string;
};
export type ReferencePage = {
  version: ReferenceVersion;
  rows: string[][];
  nextCursor?: string;
};

const server = 'https://ddk.spicygov.ai';
const invalid = 'SpicyRegs returned an unexpected table. Try opening it again.';
const changed = 'The SpicyRegs table changed. Start again to read the current version.';

export function sourceLink(table: ReferenceTable, version: ReferenceVersion) {
  const params = new URLSearchParams({
    catalog: 'spicyregs', dataset: 'urn:ddk:dataset:' + table.alias, tab: 'Data', snapshot: version.catalogSha256,
  });
  return `${server}/?${params}`;
}

// DDK wraps numbers in strings to preserve the exact digits, including large counts.
function cell(field: string, value: unknown): string {
  if (value === null) return '—';
  if (field === 'agency_code' || field === 'document_type') {
    if (typeof value !== 'string') throw new Error(invalid);
    return value;
  }
  if (value && typeof value === 'object' && Object.keys(value).length === 1 &&
      '$number' in value && typeof value.$number === 'string' && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value.$number)) {
    if (field !== 'baseline' && field !== 'ratio' && !/^\d+$/.test(value.$number)) throw new Error(invalid);
    if (!Number.isFinite(Number(value.$number))) throw new Error(invalid);
    return value.$number;
  }
  throw new Error(invalid);
}

export async function readReferencePage(
  table: ReferenceTable, signal: AbortSignal, previous?: ReferenceVersion, cursor?: string,
): Promise<ReferencePage> {
  if (!referenceTables.includes(table) || (cursor && !previous)) throw new Error(invalid);
  const datasetId = 'urn:ddk:dataset:' + table.alias;
  const params = new URLSearchParams({ datasetId });
  if (previous) {
    if (cursor) params.set('cursor', cursor);
    params.set('fileVersion', previous.fileVersion);
    params.set('catalogSha256', previous.catalogSha256);
  }
  const response = await fetch(`${server}/api/catalogs/spicyregs/reference?${params}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
  });
  if (response.status === 409 || response.status === 412) {
    const body = await response.json().catch(() => null);
    if (['file_version_mismatch', 'upstream_mutated', 'catalog_mismatch'].includes(body?.error?.code)) {
      throw new Error(changed);
    }
  }
  if (!response.ok) throw new Error('SpicyRegs could not load this table. Try again later.');
  const result = await response.json();
  if (result?.status !== 'ok') throw new Error('SpicyRegs could not finish reading this table.');
  const { catalogSha256, fileVersion, binding, release, rows, columns, outcome, hasMore, nextCursor } = result;
  const fields = Object.keys(table.fields);
  const validHash = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  const validId = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  if (result.catalogId !== 'spicyregs' || !validHash(catalogSha256) || !validHash(fileVersion) ||
      result.sourceMode !== 'live_external' || result.transport !== 'ddk-exact-json-v1' ||
      binding?.datasetId !== datasetId || ![binding.versionId, binding.representationId, binding.releaseId].every(validId) ||
      release?.id !== binding.releaseId || release.selected !== true || release.membership !== 'complete' ||
      !Array.isArray(rows) || rows.length !== result.returned || rows.length > 10 ||
      !Array.isArray(columns) || fields.some(key => !columns.includes(key)) ||
      typeof hasMore !== 'boolean' || outcome !== (rows.length ? hasMore ? 'more' : 'complete' : 'exhausted_empty') ||
      (hasMore && (!rows.length || typeof nextCursor !== 'string' || !nextCursor || nextCursor === cursor))) {
    throw new Error(invalid);
  }
  const { versionId, representationId, releaseId } = binding;
  if (previous && (previous.catalogSha256 !== catalogSha256 || previous.fileVersion !== fileVersion || previous.versionId !== versionId ||
      previous.representationId !== representationId || previous.releaseId !== releaseId)) throw new Error(changed);

  return {
    version: { catalogSha256, fileVersion, versionId, representationId, releaseId },
    rows: rows.map((row: Record<string, unknown>) => fields.map(key => cell(key, row?.[key]))),
    nextCursor: hasMore ? nextCursor : undefined,
  };
}
