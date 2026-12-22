import type { Dataset, Filter } from './catalog';
import { effectiveFilterValues, exactTimestamp, keyType, validFilter, validateFilterValue } from './filter-values';
import { ORGANIZATION_LOOKUP_DATE, isValidIsoDate, organizationId, pinnedEntityFile } from './organization-profiles';
import { DATA_BASE, dataUrl, digest } from './publication-evidence';

function pinnedFiles(table: Dataset) {
  const {members, prefix, artifactDigest, publication} = table;
  if (!members?.length || table.recordsAvailable === false || table.fecCompatibility ||
      (table.memberCount !== undefined && table.memberCount !== members.length) ||
      new Set(members.map(m => m.url)).size !== members.length ||
      members.reduce((n, m) => n + m.rows, 0) !== table.rows ||
      members.reduce((n, m) => n + m.byteSize, 0) !== table.bytes) return false;
  if (table.family === 'spicyentities') return pinnedEntityFile(table);
  if (publication?.kind === 'rulemaking') {
    const id = publication.snapshotId;
    return id && /^snapshot_[a-zA-Z0-9]+$/.test(id) && members.length === 1 && digest(publication.sha256) &&
      members[0].url === dataUrl('materialized/rulemaking/snapshots/' + id + '/' + table.id + '.parquet');
  }
  if (!prefix || !/^generations\/[a-zA-Z0-9_-]+\/[0-9a-f]{64}$/.test(prefix) ||
      prefix !== 'generations/' + table.family + '/' + artifactDigest?.slice(7) || !artifactDigest?.startsWith('sha256:')) return false;
  const root = DATA_BASE + '/' + prefix + '/' + table.id;
  return members.every(m => digest(m.sha256) && dataUrl(m.url.slice(DATA_BASE.length + 1)) === m.url &&
    (m.url === root + '.parquet' || (m.url.startsWith(root + '/') && m.url.endsWith('.parquet'))));
}

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const rawSha = (value: string) => value.startsWith('sha256:') ? value.slice(7) : value;

function predicate(table: Dataset, filter: Filter) {
  if (!validFilter(filter)) return;
  const matches = table.columns.filter(c => c.name.toLowerCase() === filter.column.toLowerCase());
  if (matches.length !== 1 || matches[0].name !== filter.column || /[\0\ud800-\udfff]/u.test(filter.column)) return;
  const field = '"' + filter.column.replaceAll('"', '""') + '"';
  if (filter.isNull) return field + ' IS NULL';
  const type = matches[0].type, values = effectiveFilterValues(filter);
  if (!keyType(type) || values.some(v => /[\0\ud800-\udfff]/u.test(v) || !validateFilterValue(v,type).ok)) return;
  // Compare timestamps at the same precision as the browser's exact matcher.
  const time = type.startsWith('TIMESTAMP'), numeric = type === 'FLOAT' || type === 'DOUBLE';
  const column = time ? 'epoch_ns(' + field + ')' : numeric ? 'CAST(' + field + ' AS DOUBLE)' : field;
  const args = values.map(v => time ? String(exactTimestamp(v)) : literal(numeric ? String(Number(v)) : v));
  return column + (args.length === 1 ? ' = ' + args[0] : ' IN (' + args.join(', ') + ')');
}

/** The catalog has already expanded and checked member manifests. Never
 * substitute a glob, a mutable pointer or an unfiltered query on failure. */
export function pinnedDuckdbSql(table: Dataset, filters: Filter[]) {
  if (!pinnedFiles(table)) return;
  const clauses = filters.map(f => predicate(table, f));
  if (clauses.some(c => !c)) return;
  const files = table.members.map(m => literal(m.url)).join(',\n  ');
  return 'INSTALL httpfs;\nLOAD httpfs;\nSELECT * FROM read_parquet([\n  ' + files +
    '\n], hive_partitioning = false)' + (clauses.length ? '\nWHERE ' + clauses.join('\n  AND ') : '') + ';';
}

export type OrganizationAwardSqlParams = {
  transactionsTable: Dataset;
  identifiersTable: Dataset;
  lookupDate?: string;
  orgId?: string;
  recipientUei?: string;
  transactionKey?: string;
};

/**
 * Emit immutable, digest-guarded DuckDB httpfs SQL reproducing the verified
 * organization-to-award and award-to-organization attribution join. Rejects
 * unpinned files, missing SHA-256 digests, mutable pointers, and malformed IDs.
 */
export function pinnedOrganizationAwardDuckdbSql(params: OrganizationAwardSqlParams): string | undefined {
  const { transactionsTable, identifiersTable } = params;
  const lookupDate = params.lookupDate ?? ORGANIZATION_LOOKUP_DATE;
  if (!isValidIsoDate(lookupDate)) return;
  if (!pinnedFiles(transactionsTable) || !pinnedFiles(identifiersTable)) return;
  if (transactionsTable.id !== 'usaspending_transactions' || identifiersTable.id !== 'spicyentities_identifiers') return;
  if (transactionsTable.members.length !== 1 || identifiersTable.members.length !== 1) return;
  const tx = transactionsTable.members[0];
  const ids = identifiersTable.members[0];
  if (!digest(tx.sha256) || !digest(ids.sha256)) return;

  const filters: string[] = [];
  if (params.orgId !== undefined) {
    if (!organizationId.test(params.orgId)) return;
    filters.push(`org_id = ${literal(params.orgId)}`);
  }
  if (params.recipientUei !== undefined) {
    if (!/^[A-Z0-9]{12}$/.test(params.recipientUei)) return;
    filters.push(`recipient_uei = ${literal(params.recipientUei)}`);
  }
  if (params.transactionKey !== undefined) {
    if (!params.transactionKey.trim() || /[\0\ud800-\udfff]/u.test(params.transactionKey)) return;
    filters.push(`transaction_key = ${literal(params.transactionKey)}`);
  }
  if (!filters.length) return;

  const txSha = rawSha(tx.sha256);
  const idsSha = rawSha(ids.sha256);
  const txUrl = literal(tx.url);
  const idsUrl = literal(ids.url);
  const dateLit = literal(lookupDate);

  return [
    'INSTALL httpfs;',
    'LOAD httpfs;',
    `SELECT IF(sha256(content)=${literal(txSha)}, true, error('File digest mismatch')) FROM read_blob(${txUrl});`,
    `SELECT IF(sha256(content)=${literal(idsSha)}, true, error('File digest mismatch')) FROM read_blob(${idsUrl});`,
    `SELECT * FROM (with facts as (`,
    `  select transaction_key, award_key, action_date, recipient_uei, recipient_name,`,
    `      federal_action_obligation, fiscal_year, awarding_agency_code, award_family,`,
    `      correction_delete_indicator_code, archive_url, archive_sha256, archive_version,`,
    `      source_member, source_member_sha256, record_number, line_start, line_end`,
    `  from read_parquet(${txUrl})`,
    `), parties as (`,
    `  select distinct recipient_uei uei from facts where nullif(trim(recipient_uei),'') is not null`,
    `), candidates as (`,
    `  select source_identifier uei, org_id, valid_from, valid_through`,
    `  from read_parquet(${idsUrl})`,
    `  where entity_kind='organization' and source_system='sam'`,
    `    and nullif(trim(org_id),'') is not null`,
    `    and source_identifier in (select uei from parties)`,
    `), owners as (`,
    `  select uei, count(distinct org_id) as owner_count,`,
    `         case when count(distinct org_id)=1 then min(org_id) end as org_id`,
    `  from candidates`,
    `  where (valid_from is null or valid_from <= date ${dateLit})`,
    `    and (valid_through is null or valid_through >= date ${dateLit})`,
    `  group by uei`,
    `), at_event as (`,
    `  select f.transaction_key, count(distinct c.org_id) as possible,`,
    `      min(c.org_id) as candidate,`,
    `      case when count(distinct c.org_id)=1 then`,
    `          min(c.org_id) filter(where valid_from is not null and valid_through is not null)`,
    `      end as event_org_id`,
    `  from facts f join candidates c on c.uei=f.recipient_uei`,
    `  where (valid_from is null or valid_from <= f.action_date)`,
    `    and (valid_through is null or valid_through >= f.action_date)`,
    `  group by f.transaction_key`,
    `), attributed as (`,
    `  select f.*, date ${dateLit} as lookup_date, o.org_id as snapshot_org_id, d.event_org_id,`,
    `      case when d.event_org_id is not null then 'event_match'`,
    `           when d.possible>1 or o.owner_count>1 then 'ambiguous'`,
    `           when o.org_id is null then 'unassigned'`,
    `           when f.action_date is not null and d.candidate is distinct from o.org_id`,
    `               then 'date_conflict'`,
    `           else 'snapshot_match' end as assignment`,
    `  from facts f`,
    `  left join owners o on o.uei=f.recipient_uei`,
    `  left join at_event d on d.transaction_key=f.transaction_key`,
    `)`,
    `select f.*,`,
    `    case when assignment='event_match' then event_org_id`,
    `         when assignment='snapshot_match' then snapshot_org_id end as org_id,`,
    `    case when event_org_id is not null then 'bounded_match'`,
    `         else 'unconfirmed' end as action_time_evidence`,
    `from attributed f`,
    `order by f.transaction_key) WHERE ${filters.join(' AND ')} ORDER BY transaction_key;`,
  ].join('\n');
}
