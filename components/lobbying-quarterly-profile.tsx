import type { Dataset, Filter, Row } from '../lib/catalog';
import { display, pretty } from '../lib/catalog';
import { currency } from '../lib/exact-currency';
import { parseExact } from '../lib/exact-json';
import { makeHref } from '../lib/explorer-location';

const stated = (value: unknown) =>
  value == null ? 'Not stated (null)' : value === '' ? 'Empty source text' : display(value);
const dollars = (value: unknown): string => currency(value) ?? 'No qualified amount';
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
  unsupported_number: 'Reported precision could not be preserved',
  both_measures_reported_unresolved: 'Both income and expenses were reported; neither amount is selected',
  unresolved_selection: 'No filing selected',
  reporting_method_unresolved: 'Expense reporting method is unresolved',
};

const reasons: Record<string, string> = {
  unique_original: 'One original quarterly report is selected.',
  unique_amendment_restatement: 'One amendment restates the original quarter; the two amounts are not added.',
  competing_amendments_no_predecessor_link: 'Several amendments compete. The source supplies no predecessor link to resolve them.',
  competing_originals: 'Several original reports compete for this native client and quarter.',
  missing_original: 'An amendment is retained without its original report.',
  amendment_order_unresolved: 'Posting dates do not establish the original and amendment order.',
  unresolved_posting_time: 'A missing or anomalous posting date prevents selection.',
  missing_native_identity: 'A native registrant or client identifier is missing.',
  unsupported_quarterly_type: 'The retained filing type does not support this quarterly decision.',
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

function witnesses(value: unknown): Row[] | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const rows: unknown = parseExact(value);
    return Array.isArray(rows) &&
      rows.every(row => row !== null && typeof row === 'object' && !Array.isArray(row))
      ? (rows as Row[])
      : undefined;
  } catch {
    return undefined;
  }
}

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
  const selectionHeading = selected
    ? 'Filing selected.'
    : row.selection_status === 'unresolved'
      ? 'Selection unresolved.'
      : `Unrecognized selection status: ${stated(row.selection_status)}.`;
  const records = witnesses(row.witnesses_json);
  const selectedUrl = sourceUrl(row.selected_source_url);
  const publicationUrl = httpsUrl(table.publication?.recordUrl);
  const filingsTarget = catalog.find(item => item.id === 'lobbying_filings');
  const canOpenFilings = Boolean(
    filingsTarget &&
    filingsTarget.metadataState === 'current' &&
    filingsTarget.recordsAvailable !== false &&
    filingsTarget.columns.some(column => column.name === 'filing_uuid'),
  );

  function filingLink(id: unknown) {
    if (typeof id !== 'string' || !id || !canOpenFilings || !filingsTarget) {
      return <span>Filing {stated(id)}</span>;
    }
    const filters = [{ column: 'filing_uuid', value: id }];
    return (
      <a
        href={makeHref({ id: filingsTarget.id, filters, cursor: 0, view: 'records' })}
        onClick={event => {
          if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            onOpen(filingsTarget.id, filters);
          }
        }}
      >
        Filing {id}
      </a>
    );
  }

  return (
    <section className="financial-profile" aria-label="Quarterly lobbying profile">
      <h2>Quarterly lobbying income and expenses</h2>
      <p><strong>{stated(row.client_name)}</strong> · Registrant: {stated(row.registrant_name)}</p>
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
        const amendmentChange = row[`${measure}_amendment_change`];
        return (
          <section key={measure} aria-label={measure === 'income' ? 'Registrant income' : 'In-house expenses'}>
            <h3>{measure === 'income' ? 'Registrant income' : 'In-house expenses'}</h3>
            <p>{qualifiedAmount ? `${qualifiedAmount} (reported estimate)` : 'No qualified amount'}</p>
            <p className="financial-profile-note">
              {label(amountStatuses, status) ?? `Unrecognized amount status: ${stated(status)}`}. A missing or below-threshold amount is not zero.
            </p>
            {selected && status === 'reported_estimate' && amendmentChange != null && (
              <p>
                Amendment change in the reported estimate: {dollars(amendmentChange)}.
                {' '}Original estimate: {dollars(row[`original_${measure}`])}.
              </p>
            )}
          </section>
        );
      })}
      <p className="financial-profile-note">
        Expense reporting method as filed: {stated(row.expenses_method)}. A uses LDA definitions; B and C use different tax-law definitions.
      </p>
      <p className="financial-profile-note">
        Expenses may include outside lobbying firm fees reported separately as income. Keep these measures separate. Activity, issue and lobbyist records do not allocate filing amounts.
      </p>
      {row.termination_date != null && (
        <p>Reported termination date: {stated(row.termination_date)}. The quarter’s report still applies.</p>
      )}
      {selected && (
        <p>
          Selected {filingLink(row.selected_filing_uuid)} · Type: {stated(row.selected_filing_type)}
          {selectedUrl && (
            <>
              {' · '}
              <a href={selectedUrl} target="_blank" rel="noreferrer">Original publisher filing</a>
            </>
          )}
        </p>
      )}
      <details>
        <summary>Originals, amendments and source scope</summary>
        <p className="financial-profile-note">
          Registrant ID: {stated(row.registrant_id)} · Client record ID: {stated(row.client_id)}. Client IDs stay within their registrant; names do not merge organizations across firms.
        </p>
        <p>Source generation: {stated(row.source_table_generation)} · Selection: {stated(row.selection_sha256)}</p>
        <p>Retained filings: {stated(row.filing_count)} · Amendments at cutoff: {stated(row.amendment_count)}</p>
        <p>Filings excluded after cutoff: {stated(row.excluded_filing_uuids_json)}</p>
        {!records ? (
          <p>Filing evidence could not be read. See witnesses_json in the raw fields.</p>
        ) : records.length === 0 ? (
          <p>No retained filing witnesses.</p>
        ) : (
          <ol>
            {records.map((record, index) => {
              const witnessUrl = sourceUrl(record.url);
              return (
                <li key={index}>
                  <p>{filingLink(record.filing_uuid)} · Type: {stated(record.filing_type)} · Posted: {stated(record.dt_posted)}</p>
                  <p>
                    Income as reported: {witnessAmount(record.income)} · Expenses as reported: {witnessAmount(record.expenses)} · Expense method: {stated(record.expenses_method)}
                  </p>
                  {witnessUrl && (
                    <a href={witnessUrl} target="_blank" rel="noreferrer">Original publisher filing</a>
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
