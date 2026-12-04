import type { Dataset, Filter, Row } from '../lib/catalog';
import { display, pretty } from '../lib/catalog';
import { currency } from '../lib/exact-currency';
import { parseExact } from '../lib/exact-json';
import { makeHref } from '../lib/explorer-location';
import { digest } from '../lib/publication-evidence';

function stated(value: unknown): string {
  if (value === undefined) return 'Field unavailable';
  if (value === null) return 'Not stated (null)';
  if (value === '') return 'Empty source text';
  return display(value);
}
const witnessAmount = (value: unknown): string =>
  typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? `${value} USD` : stated(value);
const label = (labels: Record<string, string>, value: unknown): string | undefined =>
  typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value] : undefined;

const amountStatuses: Record<string, string> = {
  reported_estimate: 'Source-reported estimate',
  source_null: 'Not stated by the source',
  source_empty: 'Empty source field',
  below_threshold_or_zero_unresolved: 'Below-threshold or zero amount is unresolved',
  invalid_amount: 'Invalid reported amount',
  unsupported_amount: 'Reported amount could not be read',
  unsupported_number: 'Unsupported source value type',
  both_measures_reported_unresolved: 'Income and expense fields both contain source values. Both estimates are unresolved',
  unresolved_selection: 'No filing selected',
  reporting_method_unresolved: 'Expense reporting method is unresolved',
};

const reasons: Record<string, string> = {
  unique_original: 'One original quarterly report is selected.',
  unique_amendment_restatement: 'One amendment restates the original quarter.',
  competing_amendments_no_predecessor_link: 'Several amendments compete. The source supplies no predecessor link to resolve them.',
  competing_originals: 'Several original reports compete for this native client and quarter.',
  missing_original: 'No eligible original was available by this cutoff.',
  amendment_order_unresolved: 'The amendment’s posting time is at or before the original’s.',
  unresolved_posting_time: 'A missing or anomalous posting date prevents selection.',
  missing_native_identity: 'A native registrant or client identifier is missing.',
  unsupported_quarterly_type: 'At least one filing considered for this decision has an unsupported quarterly type.',
  no_filing_before_cutoff: 'Every retained filing was posted after this cutoff.',
};

function httpsUrl(value: unknown, allowedHosts?: readonly string[]): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const hostAllowed = allowedHosts ? allowedHosts.includes(url.hostname) : Boolean(url.hostname);
    return url.protocol === 'https:' && hostAllowed && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

const sourceUrl = (value: unknown): string | undefined => httpsUrl(value, ['lda.gov', 'lda.senate.gov']);

function evidenceArray<T>(value: unknown, valid: (item: unknown) => item is T): T[] | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const items = parseExact(value);
    return Array.isArray(items) && items.every(valid) ? items : undefined;
  } catch {
    return undefined;
  }
}

const isWitness = (item: unknown): item is Row =>
  item !== null && typeof item === 'object' && !Array.isArray(item);
const isString = (item: unknown): item is string => typeof item === 'string';
const sameDigest = (a: unknown, b: unknown): boolean =>
  digest(a) && digest(b) && a.replace(/^sha256:/, '') === b.replace(/^sha256:/, '');

/** Display Regs' published decisions; never select amendments or sum money in the browser. */
export function LobbyingQuarterlyProfile({ table, row, catalog, onOpen }: {
  table: Dataset; row: Row; catalog: Dataset[]; onOpen: (id: string, filters: Filter[]) => void;
}) {
  if (table.id !== 'lobbying_quarterly_profiles') return null;

  const unavailable = table.metadataState !== 'current'
    ? 'Current matching table metadata is unavailable for this publication.'
    : row.selection_policy !== 'lda-quarterly-selection/1' ||
      row.amount_basis !== 'reported_estimate_usd' ||
      row.coverage_status !== 'incomplete_retained_population'
      ? 'The record’s selection policy, amount basis, or coverage status is missing or unsupported by this reader.'
      : undefined;

  if (unavailable) {
    return (
      <section className="financial-profile" aria-label="Quarterly lobbying profile">
        <h2>Quarterly lobbying profile</h2>
        <p role="status">The quarterly interpretation is unavailable for this publication. {unavailable} See the raw fields below.</p>
      </section>
    );
  }

  const selected = row.selection_status === 'selected';
  const restatement = selected && row.selection_reason === 'unique_amendment_restatement';
  const selectionHeading = selected
    ? 'Filing selected.'
    : row.selection_status === 'unresolved'
      ? 'Selection unresolved.'
      : `Unrecognized selection status: ${stated(row.selection_status)}.`;
  const records = evidenceArray(row.witnesses_json, isWitness);
  const evidenceCountMatches = typeof row.filing_count === 'number' &&
    Number.isSafeInteger(row.filing_count) && records?.length === row.filing_count;
  const excludedIds = evidenceArray(row.excluded_filing_uuids_json, isString);
  const excluded = excludedIds && new Set(excludedIds);
  const selectedUrl = sourceUrl(row.selected_source_url);
  const publicationUrl = httpsUrl(table.publication?.recordUrl);
  const filingsTarget = catalog.find(item => item.id === 'lobbying_filings');
  const canOpenFilings = Boolean(
    filingsTarget &&
    filingsTarget.metadataState === 'current' &&
    filingsTarget.recordsAvailable !== false &&
    filingsTarget.columns.some(column => column.name === 'filing_uuid'),
  );
  // The producer pins one whole source table file. One matching part of a multipart archive is insufficient.
  const sourcePinsMatch = filingsTarget?.members?.length === 1 &&
    sameDigest(row.source_table_generation, filingsTarget.artifactDigest) &&
    sameDigest(row.source_table_sha256, filingsTarget.members[0].sha256);
  const archiveLabel = sourcePinsMatch ? 'Find in current archive (source pins match)' : 'Find in current archive';

  function filingLink(id: unknown) {
    if (typeof id !== 'string' || !id || !canOpenFilings || !filingsTarget) {
      return <span>Filing {stated(id)}</span>;
    }
    const filters = [{ column: 'filing_uuid', value: id }];
    return (
      <>
        Filing {id} ·{' '}
        <a
          href={makeHref({ id: filingsTarget.id, filters, cursor: 0, view: 'records' })}
          aria-label={`${archiveLabel} for filing ${id}`}
          onClick={event => {
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              onOpen(filingsTarget.id, filters);
            }
          }}
        >
          {archiveLabel}
        </a>
      </>
    );
  }

  return (
    <section className="financial-profile" aria-label="Quarterly lobbying profile">
      <h2>Quarterly lobbying income and expenses</h2>
      <p>
        <strong>{row.client_name == null ? 'Client name unavailable for this selection' : stated(row.client_name)}</strong>
        {' · '}{row.registrant_name == null ? 'Registrant name unavailable for this selection' : `Registrant: ${stated(row.registrant_name)}`}
      </p>
      <p>
        Reported quarter: {stated(row.filing_year)}{' '}
        {typeof row.filing_period === 'string' && row.filing_period ? pretty(row.filing_period) : stated(row.filing_period)}
      </p>
      <p>As of posting cutoff: {stated(row.cutoff)}</p>
      <p role="status">
        {selectionHeading}{' '}
        {label(reasons, row.selection_reason) ?? `Unrecognized decision: ${stated(row.selection_reason)}`}
      </p>
      <p>
        <strong>Incomplete retained window.</strong> This dated selection may omit filings or later amendments. It does not establish a national total.
      </p>
      {(['income', 'expenses'] as const).map(measure => {
        const status = row[`${measure}_status`];
        const qualifiedAmount = selected && status === 'reported_estimate' ? currency(row[measure]) : undefined;
        const originalEstimate = row[`original_${measure}`];
        const originalAmount = currency(originalEstimate);
        const amendmentChange = restatement && qualifiedAmount && originalAmount
          ? currency(row[`${measure}_amendment_change`])
          : undefined;
        return (
          <section key={measure} aria-label={measure === 'income' ? 'Registrant income' : 'In-house expenses'}>
            <h3>{measure === 'income' ? 'Registrant income' : 'In-house expenses'}</h3>
            <p>{qualifiedAmount ?? 'No qualified amount'}{qualifiedAmount && restatement && ' (reported estimate)'}</p>
            <p className="financial-profile-note">
              {label(amountStatuses, status) ?? `Unrecognized amount status: ${stated(status)}`}. Missing, below-threshold, and zero entries yield no qualified estimate.
            </p>
            {restatement && (originalEstimate != null || status === 'reported_estimate') && (
              <p>
                Original estimate: {originalAmount ?? 'No qualified amount'}.{' '}
                {amendmentChange
                  ? `Amendment change in the reported estimate: ${amendmentChange}.`
                  : 'No comparable amendment change is available.'}
              </p>
            )}
          </section>
        );
      })}
      <p className="financial-profile-note">
        Expense reporting method as filed: {!selected && row.expenses_method == null ? 'No filing selected' : stated(row.expenses_method)}. A uses Lobbying Disclosure Act definitions. B and C use different tax-law definitions.
      </p>
      <p className="financial-profile-note">
        Expenses may include outside lobbying firm fees reported separately as income. Keep these measures separate. Activity, issue and lobbyist records do not allocate filing amounts.
      </p>
      {row.termination_date != null && (
        <p>Reported termination date: {stated(row.termination_date)}.</p>
      )}
      {selected && (
        <p>
          Selected {filingLink(row.selected_filing_uuid)} · Type: {stated(row.selected_filing_type)}
          {selectedUrl && (
            <>
              {' · '}
              <a href={selectedUrl} target="_blank" rel="noreferrer">View publisher filing</a>
            </>
          )}
        </p>
      )}
      {excluded ? (
        <p>Filings excluded after cutoff: {excluded.size}</p>
      ) : (
        <p role="status">Cutoff exclusions could not be read. See excluded_filing_uuids_json in the raw fields.</p>
      )}
      <details>
        <summary>Originals, amendments and source scope</summary>
        <p className="financial-profile-note">
          Registrant ID: {stated(row.registrant_id)} · Client record ID: {stated(row.client_id)}. Client IDs stay within their registrant; names do not merge organizations across firms.
        </p>
        <p>Source generation: {stated(row.source_table_generation)} · Selection scope digest: {stated(row.selection_sha256)}</p>
        <p>Retained filings: {stated(row.filing_count)} · Amendments considered in this decision: {stated(row.amendment_count)}</p>
        {!records ? (
          <p>Filing evidence could not be read. See witnesses_json in the raw fields.</p>
        ) : !evidenceCountMatches ? (
          <p role="status">Filing evidence list is incomplete ({records.length} of {stated(row.filing_count)} retained filings shown). See witnesses_json in the raw fields.</p>
        ) : records.length === 0 ? (
          <p>No retained filing witnesses.</p>
        ) : null}
        {records && records.length > 0 && (
          <ol>
            {records.map((record, index) => {
              const witnessUrl = sourceUrl(record.url);
              const id = record.filing_uuid;
              const role = !excluded || typeof id !== 'string' || !id ? 'Cutoff role unavailable'
                : excluded.has(id) ? 'Excluded after cutoff'
                : selected && id === row.selected_filing_uuid ? 'Selected filing'
                : 'Retained filing — not selected';
              return (
                <li key={index}>
                  <p><strong>{role}</strong> · {filingLink(id)} · Type: {stated(record.filing_type)} · Posted: {stated(record.dt_posted)}</p>
                  {(record.client_name !== undefined || record.registrant_name !== undefined) && (
                    <p>Client: {stated(record.client_name)} · Registrant: {stated(record.registrant_name)}</p>
                  )}
                  <p>
                    Income as reported: {witnessAmount(record.income)} · Expenses as reported: {witnessAmount(record.expenses)} · Expense method: {stated(record.expenses_method)}
                  </p>
                  {witnessUrl && (
                    <a href={witnessUrl} target="_blank" rel="noreferrer">View publisher filing</a>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {publicationUrl && (
          <a href={publicationUrl} target="_blank" rel="noreferrer">Selected publication evidence</a>
        )}
        <p className="financial-profile-note">{table.coverage || 'Population completeness is not established.'}</p>
      </details>
    </section>
  );
}
