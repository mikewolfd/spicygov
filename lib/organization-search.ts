import { parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import type { Dataset, Row } from './catalog';
import { exactParsers } from './exact-parquet';
import {
  ORGANIZATION_ISSUER_LABELS,
  ORGANIZATION_LOOKUP_DATE,
  ORGANIZATION_RELEASE_ID,
  buildOrganizationProfileHref,
  entityLabels,
  entityRedirects,
  identifiers,
  isCorrectedHearingListing,
  isValidIsoDate,
  optionalCollectionStates,
  organizationId,
  organizations,
  pinnedEntityFile,
  searchEntitiesTable,
  type OptionalCollectionKey,
  type SourceState,
} from './organization-profiles';
import { memberFooter, remoteFile } from './reader';

// Strict allowlists keep private review leads, unapproved aliases, and internal
// candidates out of search results, page data, and copied SQL even if a fixture
// or caller injects unexpected rows.
export const ALLOWED_AUDIENCE = 'publishable';
export const ALLOWED_LABEL_KINDS = new Set(['canonical', 'dba', 'alias', 'former', 'short', 'matching_alias']);
export const ALLOWED_ORG_STATUSES = new Set(['active', 'inactive', 'merged', 'split', 'duplicate']);
export const ALLOWED_ISSUER_SYSTEMS = new Set(Object.keys(ORGANIZATION_ISSUER_LABELS));

export type OrganizationLookupScheme =
  | 'auto'
  | 'org_id'
  | 'name'
  | 'sam'
  | 'ein'
  | 'sec'
  | 'fec_committee'
  | 'lei'
  | 'ipeds_unitid'
  | 'opeid'
  | 'fdic_cert'
  | 'ror'
  | 'wikidata_org';

export type OrganizationRedirect = {
  currentId: string;
  since: string | null;
  reason: string | null;
};

export type OrganizationMatch = {
  orgId: string;
  href: string;
  canonicalName: string;
  summary: string;
  orgKind: string | null;
  state: string | null;
  status: string;
  exactMatch: boolean;
  matched: string;
  method: string;
  validFrom: string | null;
  validThrough: string | null;
  validity: 'current' | 'historical';
  redirect: OrganizationRedirect | null;
};

export type OrganizationSearchResult = {
  status: 'found' | 'ambiguous' | 'empty' | 'unavailable';
  query: string;
  detectedScheme: Exclude<OrganizationLookupScheme, 'auto'> | string;
  normalizedValue: string;
  lookupDate: string;
  matchedOn: string;
  releaseId: string;
  profileCount: number;
  historicalCount: number;
  nextOffset: number | null;
  matches: OrganizationMatch[];
  historicalMatches: OrganizationMatch[];
  components: Record<OptionalCollectionKey, SourceState>;
  message?: string;
};

export type SearchableOrganizationRecords = {
  organizations: Row[];
  labels?: Row[];
  identifiers?: Row[];
  redirects?: Row[];
  tables?: Map<string, Dataset | undefined>;
};

export type OrganizationSearchOptions = {
  scheme?: OrganizationLookupScheme;
  asOfDate?: string;
  includeHistorical?: boolean;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
};

export type AwardAttribution = {
  transactionKey: string;
  recipientUei: string | null;
  actionDate: string | null;
  lookupDate: string;
  snapshotOrgId: string | null;
  eventOrgId: string | null;
  assignment: 'event_match' | 'snapshot_match' | 'ambiguous' | 'date_conflict' | 'unassigned';
  orgId: string | null;
  actionTimeEvidence: 'bounded_match' | 'unconfirmed';
};

export type AwardOrganizationResolution = {
  status: 'found' | 'ambiguous' | 'empty' | 'unavailable';
  attribution: AwardAttribution;
  profiles: OrganizationMatch[];
  limitations: string[];
  message?: string;
};

export function normalizeSearchText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  return isValidIsoDate(trimmed) ? trimmed : null;
}

export function isDateEligible(validFrom: unknown, validThrough: unknown, on: string): boolean {
  const from = isoDate(validFrom);
  const through = isoDate(validThrough);
  if (from && from > on) return false;
  if (through && through < on) return false;
  return true;
}

function normalizeIssuerValue(system: string, raw: string): string {
  const trimmed = raw.trim();
  if (system === 'sec') {
    const digits = trimmed.replace(/^CIK\s*/i, '').replace(/\D/g, '');
    return digits.length >= 1 && digits.length <= 10 ? digits.padStart(10, '0') : trimmed;
  }
  if (system === 'ein') {
    const compact = trimmed.replace(/-/g, '');
    return /^\d{9}$/.test(compact) ? compact : trimmed;
  }
  if (system === 'sam' || system === 'fec_committee' || system === 'lei' || system === 'wikidata_org') {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

const PREFIX_SCHEME_MAP: Record<string, Exclude<OrganizationLookupScheme, 'auto'>> = {
  org: 'org_id',
  org_id: 'org_id',
  uei: 'sam',
  sam: 'sam',
  ein: 'ein',
  sec: 'sec',
  cik: 'sec',
  sec_cik: 'sec',
  fec: 'fec_committee',
  fec_committee: 'fec_committee',
  lei: 'lei',
  ipeds: 'ipeds_unitid',
  ipeds_unitid: 'ipeds_unitid',
  opeid: 'opeid',
  fdic: 'fdic_cert',
  fdic_cert: 'fdic_cert',
  ror: 'ror',
  wikidata: 'wikidata_org',
  wikidata_org: 'wikidata_org',
  name: 'name',
};

export function detectOrganizationQuery(
  rawQuery: string,
  scheme: OrganizationLookupScheme = 'auto',
): { scheme: Exclude<OrganizationLookupScheme, 'auto'> | string; value: string } {
  const trimmed = rawQuery.trim().replace(/\s+/g, ' ');
  if (!trimmed) return { scheme: 'name', value: '' };

  if (scheme !== 'auto') {
    if (scheme === 'org_id') return { scheme: 'org_id', value: trimmed.toLowerCase() };
    if (scheme === 'name') return { scheme: 'name', value: trimmed };
    return { scheme, value: normalizeIssuerValue(scheme, trimmed) };
  }

  if (organizationId.test(trimmed)) return { scheme: 'org_id', value: trimmed };

  const cikPrefixed = /^CIK[\s:#-]+(\d{1,10})$/i.exec(trimmed);
  if (cikPrefixed) return { scheme: 'sec', value: cikPrefixed[1].padStart(10, '0') };

  const explicit = /^([a-z_]{2,20}):\s*(.+)$/i.exec(trimmed);
  if (explicit) {
    const mapped = PREFIX_SCHEME_MAP[explicit[1].toLowerCase()];
    if (mapped) {
      return {
        scheme: mapped,
        value: mapped === 'name' ? explicit[2].trim() : mapped === 'org_id' ? explicit[2].trim().toLowerCase() : normalizeIssuerValue(mapped, explicit[2]),
      };
    }
  }

  const upper = trimmed.toUpperCase();
  if (/^C\d{8}$/.test(upper)) return { scheme: 'fec_committee', value: upper };
  if (/^\d{2}-\d{7}$/.test(trimmed)) return { scheme: 'ein', value: trimmed.replace(/-/g, '') };
  if (/^\d{9}$/.test(trimmed)) return { scheme: 'ein', value: trimmed };
  if (/^\d{10}$/.test(trimmed)) return { scheme: 'sec', value: trimmed };
  if (/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{12}$/.test(upper)) return { scheme: 'sam', value: upper };
  if (/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{18}\d{2}$/.test(upper)) return { scheme: 'lei', value: upper };
  return { scheme: 'name', value: trimmed };
}

function summarizeOrg(row: Row): string {
  const name = typeof row.canonical_name === 'string' && row.canonical_name.trim() ? row.canonical_name.trim() : String(row.org_id ?? 'Organization');
  const details = [row.org_kind, row.state].filter((v): v is string => typeof v === 'string' && !!v.trim());
  return details.length ? `${name} (${details.join(', ')})` : name;
}

function isPublishableOrgRow(row: Row): boolean {
  if (typeof row.org_id !== 'string' || !organizationId.test(row.org_id)) return false;
  if (row.audience !== ALLOWED_AUDIENCE) return false;
  if (typeof row.status === 'string' && !ALLOWED_ORG_STATUSES.has(row.status)) return false;
  return true;
}

function isAllowedLabelRow(row: Row): boolean {
  if (row.entity_kind !== 'organization') return false;
  if (typeof row.entity_id !== 'string' || !organizationId.test(row.entity_id)) return false;
  if (row.audience !== undefined && row.audience !== ALLOWED_AUDIENCE) return false;
  if (typeof row.label_kind !== 'string' || !ALLOWED_LABEL_KINDS.has(row.label_kind)) return false;
  if (typeof row.label !== 'string' || !row.label.trim()) return false;
  return true;
}

function isAllowedIdentifierRow(row: Row): boolean {
  if (row.entity_kind !== 'organization') return false;
  if (typeof row.org_id !== 'string' || !organizationId.test(row.org_id)) return false;
  if (row.audience !== undefined && row.audience !== ALLOWED_AUDIENCE) return false;
  if (typeof row.source_system !== 'string' || !ALLOWED_ISSUER_SYSTEMS.has(row.source_system)) return false;
  if (typeof row.source_identifier !== 'string' || !row.source_identifier.trim()) return false;
  return true;
}

function methodRank(method: string): number {
  switch (method) {
    case 'org_id': return 0;
    case 'sam':
    case 'ein':
    case 'sec':
    case 'fec_committee':
    case 'lei': return 1;
    case 'canonical': return 2;
    case 'dba': return 3;
    case 'former': return 4;
    case 'short': return 5;
    case 'alias': return 6;
    case 'matching_alias': return 7;
    default: return 3;
  }
}

function makeRedirectMap(rows: Row[] | undefined): Map<string, OrganizationRedirect> {
  const map = new Map<string, OrganizationRedirect>();
  for (const row of rows ?? []) {
    if (row.entity_kind !== 'organization') continue;
    if (typeof row.superseded_id !== 'string' || !organizationId.test(row.superseded_id)) continue;
    if (typeof row.current_id !== 'string' || !organizationId.test(row.current_id)) continue;
    if (row.audience !== undefined && row.audience !== ALLOWED_AUDIENCE) continue;
    map.set(row.superseded_id, {
      currentId: row.current_id,
      since: isoDate(row.since),
      reason: typeof row.reason === 'string' && row.reason.trim() ? row.reason.trim() : null,
    });
  }
  return map;
}

function sortMatches(matches: OrganizationMatch[]): OrganizationMatch[] {
  return [...matches].sort((a, b) =>
    Number(b.exactMatch) - Number(a.exactMatch) ||
    Number(a.validity === 'historical') - Number(b.validity === 'historical') ||
    Number(b.status === 'active') - Number(a.status === 'active') ||
    methodRank(a.method) - methodRank(b.method) ||
    a.canonicalName.localeCompare(b.canonicalName) ||
    a.orgId.localeCompare(b.orgId) ||
    a.matched.localeCompare(b.matched),
  );
}

/**
 * Search approved public organization records directly in memory. Enforces
 * publishable audience, allowed label kinds, allowed issuer systems, exact vs
 * prefix matching, date eligibility (distinguishing historical vs current),
 * and separate redirect links for retired IDs.
 */
export function searchOrganizationRecords(
  data: SearchableOrganizationRecords,
  rawQuery: string,
  options: OrganizationSearchOptions = {},
): OrganizationSearchResult {
  const components = optionalCollectionStates(data.tables ?? new Map());
  const matchedOn = isoDate(options.asOfDate) ?? ORGANIZATION_LOOKUP_DATE;
  const detected = detectOrganizationQuery(rawQuery, options.scheme ?? 'auto');
  const limit = Math.min(Math.max(Number.isSafeInteger(options.limit) ? options.limit! : 25, 1), 100);
  const offset = Math.max(Number.isSafeInteger(options.offset) ? options.offset! : 0, 0);

  if (!detected.value) {
    return {
      status: 'empty', query: rawQuery, detectedScheme: detected.scheme, normalizedValue: '',
      lookupDate: ORGANIZATION_LOOKUP_DATE, matchedOn, releaseId: ORGANIZATION_RELEASE_ID,
      profileCount: 0, historicalCount: 0, nextOffset: null, matches: [], historicalMatches: [],
      components, message: 'Enter an organization ID, name, former name, or supported issuer ID.',
    };
  }

  const orgById = new Map<string, Row>();
  for (const row of data.organizations) {
    if (isPublishableOrgRow(row)) orgById.set(String(row.org_id), row);
  }
  const redirects = makeRedirectMap(data.redirects);

  const currentMatches: OrganizationMatch[] = [];
  const historicalMatches: OrganizationMatch[] = [];
  const seenKey = new Set<string>();

  function pushMatch(
    orgId: string,
    exactMatch: boolean,
    matched: string,
    method: string,
    validFrom: unknown,
    validThrough: unknown,
  ) {
    const org = orgById.get(orgId);
    if (!org) return;
    const href = buildOrganizationProfileHref(orgId);
    if (!href) return;
    const from = isoDate(validFrom);
    const through = isoDate(validThrough);
    const eligible = isDateEligible(from, through, matchedOn);
    const dedupeKey = `${orgId}|${method}|${matched}|${from ?? ''}|${through ?? ''}|${eligible}`;
    if (seenKey.has(dedupeKey)) return;
    seenKey.add(dedupeKey);
    const entry: OrganizationMatch = {
      orgId,
      href,
      canonicalName: typeof org.canonical_name === 'string' && org.canonical_name.trim() ? org.canonical_name.trim() : orgId,
      summary: summarizeOrg(org),
      orgKind: typeof org.org_kind === 'string' ? org.org_kind : null,
      state: typeof org.state === 'string' ? org.state : null,
      status: typeof org.status === 'string' ? org.status : 'unknown',
      exactMatch,
      matched,
      method,
      validFrom: from,
      validThrough: through,
      validity: eligible ? 'current' : 'historical',
      redirect: org.status === 'active' ? null : (redirects.get(orgId) ?? null),
    };
    if (eligible) currentMatches.push(entry);
    else historicalMatches.push(entry);
  }

  if (detected.scheme === 'org_id') {
    if (orgById.has(detected.value)) {
      pushMatch(detected.value, true, detected.value, 'org_id', null, null);
    }
  } else if (detected.scheme !== 'name') {
    const wantSystem = detected.scheme;
    const wantId = detected.value;
    const wantNorm = wantId.toLowerCase();
    for (const row of data.identifiers ?? []) {
      if (!isAllowedIdentifierRow(row)) continue;
      if (row.source_system !== wantSystem) continue;
      const actual = String(row.source_identifier);
      const exact = normalizeIssuerValue(wantSystem, actual).toLowerCase() === wantNorm;
      if (!exact) continue;
      pushMatch(String(row.org_id), true, actual, wantSystem, row.valid_from, row.valid_through);
    }
    // Also check crosswalk direct fields if identifier rows weren't supplied for
    // the 4 crosswalked issuer columns (never substitutes for expired rows when
    // identifiers exist for the same org and scheme).
    const crosswalkField: Record<string, string> = {
      sam: 'uei', ein: 'ein', sec: 'sec_cik', fec_committee: 'fec_committee_id',
    };
    const col = crosswalkField[wantSystem];
    if (col && !(data.identifiers?.length)) {
      for (const org of orgById.values()) {
        const val = org[col];
        if (typeof val === 'string' && normalizeIssuerValue(wantSystem, val).toLowerCase() === wantNorm) {
          pushMatch(String(org.org_id), true, val, wantSystem, null, null);
        }
      }
    }
  } else {
    const needle = normalizeSearchText(detected.value);
    // Match labels when available; also check canonical_name from crosswalk so
    // organizations without label rows remain recoverable.
    const labelRows = data.labels ?? [];
    for (const row of labelRows) {
      if (!isAllowedLabelRow(row)) continue;
      const labelNorm = normalizeSearchText(String(row.label));
      if (labelNorm === needle || labelNorm.startsWith(needle)) {
        pushMatch(
          String(row.entity_id),
          labelNorm === needle,
          String(row.label),
          String(row.label_kind),
          row.valid_from,
          row.valid_through,
        );
      }
    }
    for (const org of orgById.values()) {
      const name = typeof org.canonical_name === 'string' ? org.canonical_name : '';
      const nameNorm = normalizeSearchText(name);
      if (nameNorm && (nameNorm === needle || nameNorm.startsWith(needle))) {
        pushMatch(String(org.org_id), nameNorm === needle, name, 'canonical', null, null);
      }
    }
  }

  const orderedCurrent = sortMatches(currentMatches);
  const orderedHistorical = sortMatches(historicalMatches);
  const activePool = options.includeHistorical
    ? sortMatches([...orderedCurrent, ...orderedHistorical])
    : orderedCurrent;

  const distinctIds: string[] = [];
  const seenOrg = new Set<string>();
  for (const m of activePool) {
    if (!seenOrg.has(m.orgId)) {
      seenOrg.add(m.orgId);
      distinctIds.push(m.orgId);
    }
  }
  const historicalOnlyIds = new Set(
    orderedHistorical.filter(m => !orderedCurrent.some(c => c.orgId === m.orgId)).map(m => m.orgId),
  );

  const pageIds = new Set(distinctIds.slice(offset, offset + limit));
  const pagedMatches = activePool.filter(m => pageIds.has(m.orgId));
  const nextOffset = offset + limit < distinctIds.length ? offset + limit : null;

  const status: OrganizationSearchResult['status'] =
    distinctIds.length === 0 ? 'empty' : distinctIds.length === 1 ? 'found' : 'ambiguous';

  return {
    status,
    query: rawQuery,
    detectedScheme: detected.scheme,
    normalizedValue: detected.value,
    lookupDate: ORGANIZATION_LOOKUP_DATE,
    matchedOn,
    releaseId: ORGANIZATION_RELEASE_ID,
    profileCount: distinctIds.length,
    historicalCount: historicalOnlyIds.size,
    nextOffset,
    matches: pagedMatches,
    historicalMatches: orderedHistorical,
    components,
    ...(status === 'empty'
      ? {
          message: historicalOnlyIds.size > 0
            ? `No current approved match on ${matchedOn}. ${historicalOnlyIds.size} historical ${historicalOnlyIds.size === 1 ? 'match exists' : 'matches exist'} outside that date.`
            : `No approved public organization matches "${rawQuery}" in ${ORGANIZATION_RELEASE_ID} on ${matchedOn}. This does not rule out private or unlinked records.`,
        }
      : status === 'ambiguous'
        ? { message: `${distinctIds.length} public organizations match "${rawQuery}". Choose a specific profile.` }
        : {}),
  };
}

/**
 * Exact JavaScript equivalent of the immutable award-to-organization SQL rule
 * from SpicyEntities v67 / ss-wzed. Keeps bounded event assignments separate
 * from unconfirmed snapshot assignments and leaves conflicts unassigned.
 */
export function resolveAwardAttribution(
  transactionRow: Row,
  identifierRows: Row[],
  lookupDate = ORGANIZATION_LOOKUP_DATE,
): AwardAttribution {
  const transactionKey = typeof transactionRow.transaction_key === 'string' ? transactionRow.transaction_key : '';
  const recipientUei = typeof transactionRow.recipient_uei === 'string' && transactionRow.recipient_uei.trim()
    ? transactionRow.recipient_uei.trim().toUpperCase()
    : null;
  const actionDate = isoDate(transactionRow.action_date);

  if (!recipientUei) {
    return {
      transactionKey, recipientUei: null, actionDate, lookupDate,
      snapshotOrgId: null, eventOrgId: null, assignment: 'unassigned',
      orgId: null, actionTimeEvidence: 'unconfirmed',
    };
  }

  const candidates = identifierRows.filter(row =>
    isAllowedIdentifierRow(row) &&
    row.source_system === 'sam' &&
    String(row.source_identifier).trim().toUpperCase() === recipientUei,
  );

  const snapshotOwners = new Set<string>();
  for (const row of candidates) {
    if (isDateEligible(row.valid_from, row.valid_through, lookupDate)) {
      snapshotOwners.add(String(row.org_id));
    }
  }
  const snapshotOrgId = snapshotOwners.size === 1 ? [...snapshotOwners][0] : null;

  const eventOwners = new Set<string>();
  const boundedEventOwners = new Set<string>();
  if (actionDate) {
    for (const row of candidates) {
      if (isDateEligible(row.valid_from, row.valid_through, actionDate)) {
        const oid = String(row.org_id);
        eventOwners.add(oid);
        if (isoDate(row.valid_from) && isoDate(row.valid_through)) {
          boundedEventOwners.add(oid);
        }
      }
    }
  }

  const eventOrgId = eventOwners.size === 1 && boundedEventOwners.size === 1 ? [...boundedEventOwners][0] : null;
  const eventCandidate = eventOwners.size >= 1 ? [...eventOwners].sort()[0] : null;

  let assignment: AwardAttribution['assignment'];
  if (eventOrgId !== null) {
    assignment = 'event_match';
  } else if (eventOwners.size > 1 || snapshotOwners.size > 1) {
    assignment = 'ambiguous';
  } else if (snapshotOrgId === null) {
    assignment = 'unassigned';
  } else if (actionDate !== null && eventCandidate !== snapshotOrgId) {
    assignment = 'date_conflict';
  } else {
    assignment = 'snapshot_match';
  }

  const orgId = assignment === 'event_match' ? eventOrgId
    : assignment === 'snapshot_match' ? snapshotOrgId : null;

  return {
    transactionKey,
    recipientUei,
    actionDate,
    lookupDate,
    snapshotOrgId,
    eventOrgId,
    assignment,
    orgId,
    actionTimeEvidence: eventOrgId !== null ? 'bounded_match' : 'unconfirmed',
  };
}

export function awardAttributionLimitations(): string[] {
  return [
    'Snapshot assignments do not establish who held the identifier on the action date.',
    'Empty results apply only to the selected transaction file and reporting window.',
  ];
}

export function shouldHideHearingPath(relationshipRow: Row): boolean {
  return relationshipRow.relationship_type === 'testified_representing' && isCorrectedHearingListing(relationshipRow);
}

// --- Browser Parquet reader using hyparquet + pinned ETag range requests ---

async function readPinnedRows(
  table: Dataset,
  columns: string[],
  filter: Record<string, unknown> | undefined,
  signal?: AbortSignal,
): Promise<Row[]> {
  if (!pinnedEntityFile(table)) throw new Error('Pinned SpicyEntities file verification failed.');
  const member = table.members[0];
  const file = await remoteFile(member, signal);
  const metadata = await memberFooter(member, file);
  if (Number(metadata.num_rows) !== member.rows) {
    throw new Error('The Parquet footer differs from the published row count.');
  }
  const rows = await parquetReadObjects({
    parsers: exactParsers,
    file,
    metadata,
    compressors,
    columns,
    filter: filter as never,
    useOffsetIndex: true,
    usePageIndex: true,
  });
  signal?.throwIfAborted();
  return rows as Row[];
}

async function readOrganizationsByIds(orgTable: Dataset, orgIds: string[], signal?: AbortSignal): Promise<Row[]> {
  if (!orgIds.length) return [];
  return readPinnedRows(
    orgTable,
    ['org_id', 'as_of', 'canonical_name', 'org_kind', 'status', 'audience', 'uei', 'ein', 'sec_cik', 'fec_committee_id', 'state', 'country'],
    { org_id: { $in: [...new Set(orgIds)] } },
    signal,
  );
}

async function readRedirectsMap(redirectsTable: Dataset | undefined, signal?: AbortSignal): Promise<Row[]> {
  if (!redirectsTable) return [];
  if (!pinnedEntityFile(redirectsTable)) {
    throw new Error('Pinned SpicyEntities redirect table verification failed.');
  }
  return readPinnedRows(redirectsTable, ['superseded_id', 'entity_kind', 'current_id', 'reason', 'since'], undefined, signal);
}

export async function searchOrganizationsWithReader(
  tables: Dataset[],
  rawQuery: string,
  options: OrganizationSearchOptions = {},
): Promise<OrganizationSearchResult> {
  const byId = new Map(tables.map(t => [t.id, t]));
  const components = optionalCollectionStates(byId);
  const matchedOn = isoDate(options.asOfDate) ?? ORGANIZATION_LOOKUP_DATE;
  const detected = detectOrganizationQuery(rawQuery, options.scheme ?? 'auto');
  const orgTable = byId.get(organizations);
  const idTable = byId.get(identifiers);
  const labelTable = byId.get(entityLabels);
  const redirectTable = byId.get(entityRedirects);

  const unavailable = (message: string): OrganizationSearchResult => ({
    status: 'unavailable', query: rawQuery, detectedScheme: detected.scheme, normalizedValue: detected.value,
    lookupDate: ORGANIZATION_LOOKUP_DATE, matchedOn, releaseId: ORGANIZATION_RELEASE_ID,
    profileCount: 0, historicalCount: 0, nextOffset: null, matches: [], historicalMatches: [],
    components, message,
  });

  if (!detected.value) {
    return searchOrganizationRecords({ organizations: [], tables: byId }, rawQuery, options);
  }
  if (!orgTable || !pinnedEntityFile(orgTable)) {
    return unavailable('The pinned SpicyEntities organization directory is unavailable for this release.');
  }

  try {
    let matchedOrgIds: string[] = [];
    let orgRows: Row[] = [];
    let identifierRows: Row[] = [];
    let labelRows: Row[] = [];

    if (detected.scheme === 'org_id') {
      if (!organizationId.test(detected.value)) {
        return searchOrganizationRecords({ organizations: [], tables: byId }, rawQuery, options);
      }
      orgRows = await readOrganizationsByIds(orgTable, [detected.value], options.signal);
    } else if (detected.scheme !== 'name') {
      if (!ALLOWED_ISSUER_SYSTEMS.has(detected.scheme)) {
        return unavailable(`Unsupported issuer scheme: ${detected.scheme}.`);
      }
      if (!idTable || !pinnedEntityFile(idTable)) {
        return unavailable('The pinned SpicyEntities identifier table is unavailable for this release.');
      }
      // Fast path: search_entities is sorted by (source_id, member_key), so
      // `organization@<system>@<id>` prunes to a single row group (~3 MB).
      const memberKey = `organization@${detected.scheme}@${detected.value}`;
      const hitRows = await readPinnedRows(
        searchEntitiesTable,
        ['source_id', 'member_key', 'entity_kind', 'org_id', 'source_system', 'source_identifier'],
        { $and: [{ source_id: { $in: ['entity_identifiers'] } }, { member_key: { $in: [memberKey] } }] },
        options.signal,
      );
      matchedOrgIds = [...new Set(
        hitRows
          .filter(r => r.source_id === 'entity_identifiers' && r.entity_kind === 'organization' && typeof r.org_id === 'string' && organizationId.test(r.org_id))
          .map(r => String(r.org_id)),
      )];
      if (matchedOrgIds.length) {
        // Read entity_identifiers pruned by org_id to recover valid_from / valid_through.
        identifierRows = await readPinnedRows(
          idTable,
          ['entity_kind', 'source_system', 'source_identifier', 'org_id', 'is_primary', 'valid_from', 'valid_through'],
          { $and: [{ entity_kind: { $in: ['organization'] } }, { org_id: { $in: matchedOrgIds } }] },
          options.signal,
        );
        orgRows = await readOrganizationsByIds(orgTable, matchedOrgIds, options.signal);
      }
    } else {
      if (!labelTable || !pinnedEntityFile(labelTable)) {
        return unavailable('The pinned SpicyEntities label table is unavailable for this release.');
      }
      const needle = normalizeSearchText(detected.value);
      const member = labelTable.members[0];
      const file = await remoteFile(member, options.signal);
      const metadata = await memberFooter(member, file);
      if (Number(metadata.num_rows) !== member.rows) {
        throw new Error('The Parquet footer differs from the published row count.');
      }
      // Stream in bounded batches so scanning 1.3M labels stays low-memory and
      // cancellable. Collect exact matches independently across the entire file
      // so capped prefix hits never drop later exact matches (e.g. NATIONAL/DELTA),
      // and bucket current vs historical prefix hits separately so historical
      // rows cannot starve current matches.
      const batchSize = 50_000;
      const maxPrefixHits = 500;
      const exactRows: Row[] = [];
      const prefixCurrentRows: Row[] = [];
      const prefixHistoricalRows: Row[] = [];
      let prefixTruncated = false;
      for (let start = 0; start < member.rows; start += batchSize) {
        options.signal?.throwIfAborted();
        const end = Math.min(member.rows, start + batchSize);
        const batch = await parquetReadObjects({
          parsers: exactParsers,
          file,
          metadata,
          compressors,
          columns: ['entity_id', 'label_kind', 'label', 'entity_kind', 'valid_from', 'valid_through'],
          rowStart: start,
          rowEnd: end,
          useOffsetIndex: true,
          usePageIndex: true,
        }) as Row[];
        for (const row of batch) {
          if (!isAllowedLabelRow(row)) continue;
          const norm = normalizeSearchText(String(row.label));
          if (norm === needle) {
            exactRows.push(row);
          } else if (norm.startsWith(needle)) {
            const eligible = isDateEligible(row.valid_from, row.valid_through, matchedOn);
            if (eligible) {
              if (prefixCurrentRows.length < maxPrefixHits) prefixCurrentRows.push(row);
              else prefixTruncated = true;
            } else if (prefixHistoricalRows.length < maxPrefixHits) {
              prefixHistoricalRows.push(row);
            } else {
              prefixTruncated = true;
            }
          }
        }
      }
      options.signal?.throwIfAborted();
      labelRows = [...exactRows, ...prefixCurrentRows, ...prefixHistoricalRows];
      const exactOrgIds = [...new Set(exactRows.map(r => String(r.entity_id)))];
      const exactSet = new Set(exactOrgIds);
      const prefixOrgIds = [...new Set([...prefixCurrentRows, ...prefixHistoricalRows].map(r => String(r.entity_id)))]
        .filter(id => !exactSet.has(id));
      const prefixBudget = Math.max(0, 250 - exactOrgIds.length);
      matchedOrgIds = [...exactOrgIds, ...prefixOrgIds.slice(0, prefixBudget)];
      if (matchedOrgIds.length) {
        orgRows = await readOrganizationsByIds(orgTable, matchedOrgIds, options.signal);
      }
      const redirectRows = await readRedirectsMap(redirectTable, options.signal);
      const res = searchOrganizationRecords(
        { organizations: orgRows, labels: labelRows, identifiers: identifierRows, redirects: redirectRows, tables: byId },
        rawQuery,
        options,
      );
      if (prefixTruncated && res.profileCount > 0) {
        return {
          ...res,
          message: `Showing all exact matches plus up to ${maxPrefixHits} prefix label rows (additional prefix matches omitted). Enter a more specific name or identifier.`,
        };
      }
      return res;
    }

    const redirectRows = await readRedirectsMap(redirectTable, options.signal);
    return searchOrganizationRecords(
      { organizations: orgRows, labels: labelRows, identifiers: identifierRows, redirects: redirectRows, tables: byId },
      rawQuery,
      options,
    );
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return unavailable('Organization search could not verify the pinned public SpicyEntities files.');
  }
}

export function buildAwardOrganizationResolution(
  transactionRow: Row,
  orgRows: Row[],
  idRows: Row[],
  redirectRows: Row[] | undefined,
  byId: Map<string, Dataset | undefined>,
  lookupDate = ORGANIZATION_LOOKUP_DATE,
): AwardOrganizationResolution {
  const limitations = awardAttributionLimitations();
  const attribution = resolveAwardAttribution(transactionRow, idRows, lookupDate);
  if (!attribution.recipientUei) {
    return { status: 'empty', attribution, profiles: [], limitations, message: 'This transaction has no recipient UEI.' };
  }
  const search = searchOrganizationRecords(
    { organizations: orgRows, identifiers: idRows, redirects: redirectRows, tables: byId },
    attribution.recipientUei,
    { scheme: 'sam', asOfDate: lookupDate, includeHistorical: true },
  );
  // Deduplicate by orgId so one organization with multiple dated identifier
  // rows is never mislabeled as ambiguous.
  const dedupedByOrg = new Map<string, OrganizationMatch>();
  for (const match of search.matches) {
    if (!dedupedByOrg.has(match.orgId)) dedupedByOrg.set(match.orgId, match);
  }
  const allProfiles = [...dedupedByOrg.values()];
  const profiles = attribution.orgId
    ? allProfiles.filter(m => m.orgId === attribution.orgId)
    : allProfiles;

  switch (attribution.assignment) {
    case 'ambiguous':
      return {
        status: 'ambiguous',
        attribution,
        profiles,
        limitations,
        message: `Multiple organizations match UEI ${attribution.recipientUei}. Review before attributing.`,
      };
    case 'date_conflict':
      return {
        status: 'empty',
        attribution,
        profiles,
        limitations,
        message: `Identifier owner conflicts with action date ${attribution.actionDate ?? 'unknown'}. Snapshot match (${attribution.snapshotOrgId ?? 'none'}) was withheld.`,
      };
    case 'unassigned':
      return {
        status: 'empty',
        attribution,
        profiles,
        limitations,
        message: profiles.length > 0
          ? `No approved organization holds UEI ${attribution.recipientUei} on ${lookupDate}; only historical or expired identifier records exist.`
          : `No approved public organization matches UEI ${attribution.recipientUei} in ${ORGANIZATION_RELEASE_ID} on ${lookupDate}.`,
      };
    case 'event_match':
    case 'snapshot_match':
      if (profiles.length === 1) {
        return { status: 'found', attribution, profiles, limitations };
      }
      if (profiles.length === 0) {
        return {
          status: 'empty',
          attribution,
          profiles,
          limitations,
          message: `Matched identifier ${attribution.recipientUei} (${attribution.orgId}), but no publishable organization profile was found in ${ORGANIZATION_RELEASE_ID}.`,
        };
      }
      return {
        status: 'ambiguous',
        attribution,
        profiles,
        limitations,
        message: `Multiple profiles matched UEI ${attribution.recipientUei}. Review before attributing.`,
      };
  }
}

export async function lookupOrganizationForAward(
  tables: Dataset[],
  transactionRow: Row,
  signal?: AbortSignal,
): Promise<AwardOrganizationResolution> {
  const byId = new Map(tables.map(t => [t.id, t]));
  const baseAttribution = resolveAwardAttribution(transactionRow, [], ORGANIZATION_LOOKUP_DATE);
  const limitations = awardAttributionLimitations();
  if (!baseAttribution.recipientUei) {
    return { status: 'empty', attribution: baseAttribution, profiles: [], limitations, message: 'This transaction has no recipient UEI.' };
  }
  const orgTable = byId.get(organizations);
  const idTable = byId.get(identifiers);
  if (!orgTable || !pinnedEntityFile(orgTable) || !idTable || !pinnedEntityFile(idTable)) {
    return {
      status: 'unavailable', attribution: baseAttribution, profiles: [], limitations,
      message: 'Pinned SpicyEntities organization files are unavailable to resolve this UEI.',
    };
  }
  try {
    const memberKey = `organization@sam@${baseAttribution.recipientUei}`;
    const hitRows = await readPinnedRows(
      searchEntitiesTable,
      ['source_id', 'member_key', 'entity_kind', 'org_id'],
      { $and: [{ source_id: { $in: ['entity_identifiers'] } }, { member_key: { $in: [memberKey] } }] },
      signal,
    );
    const candidateOrgIds = [...new Set(
      hitRows
        .filter(r => r.source_id === 'entity_identifiers' && r.entity_kind === 'organization' && typeof r.org_id === 'string' && organizationId.test(r.org_id))
        .map(r => String(r.org_id)),
    )];
    if (!candidateOrgIds.length) {
      return {
        status: 'empty', attribution: baseAttribution, profiles: [], limitations,
        message: `No approved public organization matches UEI ${baseAttribution.recipientUei} in ${ORGANIZATION_RELEASE_ID}.`,
      };
    }
    const idRows = await readPinnedRows(
      idTable,
      ['entity_kind', 'source_system', 'source_identifier', 'org_id', 'is_primary', 'valid_from', 'valid_through'],
      { $and: [{ entity_kind: { $in: ['organization'] } }, { org_id: { $in: candidateOrgIds } }] },
      signal,
    );
    const attribution = resolveAwardAttribution(transactionRow, idRows, ORGANIZATION_LOOKUP_DATE);
    const orgIdsToLoad = attribution.orgId ? [attribution.orgId] : candidateOrgIds;
    const orgRows = await readOrganizationsByIds(orgTable, orgIdsToLoad, signal);
    const redirectRows = await readRedirectsMap(byId.get(entityRedirects), signal);
    return buildAwardOrganizationResolution(transactionRow, orgRows, idRows, redirectRows, byId, ORGANIZATION_LOOKUP_DATE);
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      status: 'unavailable', attribution: baseAttribution, profiles: [], limitations,
      message: 'Could not verify the pinned SpicyEntities assignment for this award.',
    };
  }
}
