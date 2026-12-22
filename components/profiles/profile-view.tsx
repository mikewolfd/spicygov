import {profileDetails} from '../../lib/profile-details';
import { VoteDetails, voteInfo } from './vote';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Check, Link2 } from 'lucide-react';
import { count, pretty, publicationDate, tableMetadataMessage, type Dataset, type Filter, type Row } from '../../lib/catalog';
import { validDate } from '../../lib/metadata';
import { dashboardListId } from '../../lib/prepared-lists';
import { isPreparedList } from '../../lib/prepared-tables';
import { requiresCatalogReload } from '../../lib/reader';
import { makeHref } from '../../lib/explorer-location';
import { CopyDuckdb, CopyDuckdbSql } from '../copy-duckdb';
import { pinnedOrganizationAwardDuckdbSql } from '../../lib/duckdb-query';
import {
  ORGANIZATION_LOOKUP_DATE,
  buildOrganizationProfileHref,
  identifiers as entityIdentifiersId,
  isCorrectedHearingListing,
  optionalCollectionStates,
  organizations,
  sectionSourceState,
  type SourceState,
} from '../../lib/organization-profiles';
import { OrganizationSummary } from './organization-summary';
import { CountySummary } from './county-summary';
import { measureReference, ProfileReferences } from './profile-references';
import { amendmentLabel, billLabel, isBillId } from '../../lib/measure-label';
import {displayFilter,legacyCboTable} from '../../lib/profile-key-rules';
import { profileForRow, profileRoute } from '../../lib/profile-keys';
import type { ProfileViewProps } from '../../lib/profile-types';
import { ScoreProvider, Scores, ScorecardSummary } from './scorecard-results';
import { scoreSections } from '../../lib/scorecard-results';
import { BillDashboard } from './bill-dashboard';
import { CommitteeDashboard } from './committee-dashboard';
import { MemberDashboard } from './member-dashboard';
import { opaqueIdentifier, chamber, committeeRole, joined, ProfileLink, RecordLink, recordTitle, relatedHref, technicalKey, text } from './record-links';

function publicationLabel(date: unknown) {
  return (validDate(date) ? 'Published ' : '') + publicationDate(date);
}

function CopyLink({href}: {href: string}) {
  const [result, setResult] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setResult('Copied');
    } catch {
      setResult('Copy the address from your browser');
    }
  }
  return <button type="button" onClick={copy} className="profile-btn" aria-live="polite">
    {result === 'Copied' ? <Check size={15}/> : <Link2 size={15}/>} {result || 'Copy link'}
  </button>;
}

function MemberSummary({row, sections, onNavigate}: ProfileViewProps & {row: Row}) {
  const current = row.roster === 'current';

  const ids = Array.isArray(row.fec_ids) ? row.fec_ids.filter(id => typeof id === 'string' && id.trim()) : [];
  return <>
    <h1>{text(row.name_official_full) || [row.name_first,row.name_middle,row.name_last,row.name_suffix].filter(Boolean).join(' ') || text(row.bioguide_id)}</h1>
    <p className="profile-byline">{joined(current ? 'Current roster' : row.roster === 'historical' ? 'Historical roster' : row.roster,
      chamber(row.current_term_type), row.current_term_state, row.current_term_party)}</p>
    <dl className="profile-facts">
      <div><dt>Bioguide ID</dt><dd>{text(row.bioguide_id)}</dd></div>
      <div><dt>First term began</dt><dd>{text(row.first_term_start) || 'Unknown'}</dd></div>
      <div><dt>{current ? 'Scheduled term end' : 'Last recorded term end'}</dt><dd>{text(row.last_term_end) || 'Unknown'}</dd></div>
      {ids.length > 0 && <div><dt>Reported FEC candidate IDs</dt><dd>{ids.map((id,i) => {
        // The section builder has already applied source guards and checked the forward direction.
        const candidate = sections.find(s => !s.unavailable && s.table.id === 'fec_candidate_history' &&
          s.filters.length === 1 && s.filters[0].column === 'candidate_id' && s.filters[0].value === id);
        const link = candidate && profileRoute(candidate.table, candidate.filters, 'collection');
        return <span key={i}>{i ? ', ' : ''}{link?.kind === 'collection' ? <ProfileLink href={link.href} onNavigate={onNavigate}>{id}</ProfileLink> : id}</span>;
      })}</dd></div>}
    </dl>
  </>;
}

function BillSummary({row, table, collection, onNavigate}: ProfileViewProps & {row: Row; table: Dataset}) {
  const href = relatedHref(collection, table, row, 'members', 'sponsor_bioguide_id');
  const sponsor = text(row.sponsor_full_name) || text(row.sponsor_bioguide_id);
  const id = text(row.bill_id);
  const citation = isBillId(id) ? billLabel(id) : id;
  return <>
    <h1 className="profile-long-title">{text(row.title) || citation}</h1>
    <p className="profile-byline">{joined(row.title ? citation : '', row.origin_chamber, row.policy_area)}</p>
    <dl className="profile-facts">
      <div><dt>Sponsor</dt><dd>{href ? <ProfileLink href={href} onNavigate={onNavigate}>{sponsor}</ProfileLink> : sponsor || 'Not listed'}</dd></div>
      <div><dt>Introduced</dt><dd>{text(row.introduced_date) || 'Unknown'}</dd></div>
      {Boolean(row.latest_action_date || row.latest_action_text) && <div><dt>Latest reported action</dt><dd>{joined(row.latest_action_date, row.latest_action_text)}</dd></div>}
    </dl>
  </>;
}

function CboObservation({table, row}: {table: Dataset; row: Row}) {
  const dimensions = [
    ['Estimate type', row.estimate_type], ['Sex', row.sex], ['Age group', row.age_group],
    ['Category', row.category], ['Section', row.section], ['Variable', row.variable],
    ['Series type', row.file_type], ['Note', row.variable_note],
  ] as const;
  return <>
    <h1>{text(row.series_description) || text(row.variable) || table.label}</h1>
    <dl className="profile-facts">
      <div><dt>Reported value</dt><dd>{text(row.value_raw) || 'Not reported'}</dd></div>
      <div><dt>Unit</dt><dd>{text(row.unit) || 'Not reported'}</dd></div>
      <div><dt>Period</dt><dd>{text(row.date) || 'Not reported'}</dd></div>
      <div><dt>Data vintage</dt><dd>{text(row.vintage) || 'Not reported'}</dd></div>
      {dimensions.map(([label,value]) => text(value) &&
        <div key={label}><dt>{label}</dt><dd>{text(value)}</dd></div>)}
    </dl>
  </>;
}

function VetoSummary({table, row}: {table: Dataset; row: Row}) {
  const snapshot = table.id === 'historical_veto_snapshots';
  const observed = validDate(row.observed_at);
  const tally = (value: unknown) => typeof value === 'bigint' || typeof value === 'number'
    ? value.toLocaleString('en-US') : text(value) || 'Not reported';
  return <>
    <h1>{(snapshot ? text(row.title) : joined(row.president, row.years_raw)) || table.label}</h1>
    <p className="profile-byline">{observed ? 'Senate counts as of ' + publicationDate(observed) : 'Observation date unavailable'}</p>
    <dl className="profile-facts">
      <div><dt>Total vetoes</dt><dd>{tally(row.total_vetoes)}</dd></div>
      <div><dt>Regular vetoes</dt><dd>{tally(row.regular_vetoes)}</dd></div>
      <div><dt>Pocket vetoes</dt><dd>{tally(row.pocket_vetoes)}</dd></div>
      <div><dt>Overridden</dt><dd>{tally(row.overridden_vetoes)}</dd></div>
      {snapshot ? <div><dt>Administrations</dt><dd>{tally(row.administration_rows)}</dd></div> :
        <div><dt>Congresses as listed</dt><dd>{text(row.coinciding_congresses_raw) || 'Not reported'}</dd></div>}
    </dl>
    <p>{snapshot ? text(row.scope) :
      'An administration can span several terms. Counts for an administration still in office on the observation date are provisional.'}</p>
    <p className="profile-muted">Overrides are included in regular vetoes. View record includes any Senate footnotes explaining which vetoes were counted.</p>
  </>;
}

function Overview({sections, previews, collection, table, onNavigate, onSelect}: ProfileViewProps) {
  return <div className="profile-overview">
    {sections.map(section => {
      const sample = previews?.[section.id];
      if (!sample || section.unavailable) return null;
      const isRelationships = section.table.id === 'spicyentities_relationships';
      const rows = isRelationships ? sample.rows.filter(r => !isCorrectedHearingListing(r)) : sample.rows;
      const withheld = sample.rows.length - rows.length;
      const adjustedCount = Math.max(0, sample.count - withheld);
      const links = visibleLinks(section.table, rows);
      return <section key={section.id} className="profile-section">
        <h2>{section.label}</h2>
        <p className="profile-muted">{sample.rows.length < sample.count ? 'Latest ' + rows.length + ' of ' : ''}
          {count(adjustedCount)} {adjustedCount === 1 ? 'record' : 'records'} · {publicationDate(section.table.published)}</p>
        {section.table.metadataState !== table?.metadataState &&
          <p className="profile-muted">{tableMetadataMessage(section.table.metadataState)}</p>}
        <ul>{rows.map((row,i) => <RecordLink key={i} row={row} table={section.table} linkable={links[i]} origin={table?.id}
          collection={collection} onNavigate={onNavigate}/>)}</ul>
        {withheld > 0 && <p role="status" className="profile-muted">
          {withheld} corrected hearing {withheld === 1 ? 'listing was' : 'listings were'} withheld after oath review (no recipient path).</p>}
        {rows.length < adjustedCount && <button type="button" className="profile-btn"
          onClick={() => onSelect(section.id)}>Browse all {section.label.toLowerCase()}</button>}
      </section>;
    })}
  </div>;
}

// Prepared pages carry table-wide uniqueness checks. On a worker page we can
// still rule out keys that occur more than once among the visible records.
function visibleLinks(table: Dataset, rows: Row[]) {
  const counts = new Map<string,number>();
  const keys = rows.map(row => {
    const route = profileForRow(table,row);
    if (route.kind !== 'profile') return;
    counts.set(route.href,(counts.get(route.href) ?? 0) + 1);
    return route.href;
  });
  return keys.map(key => key === undefined || counts.get(key) === 1);
}

const scanMessages = {
  list: 'The prepared list was unavailable. Checking source records in publication order.',
  page: 'The requested page was unavailable. Checking from the first record.',
  saved: 'The saved page was unavailable. Checking from the first record.',
};

const SOURCE_STATE_LABEL: Record<SourceState, string> = {
  current: 'Current',
  historical: 'Historical',
  'verified-empty': 'Verified empty',
  unavailable: 'Unavailable',
};

function AwardAttributionPanel({
  row, table, collection, organizationReturn, awardResolution, onNavigate,
}: Pick<ProfileViewProps, 'collection' | 'organizationReturn' | 'awardResolution' | 'onNavigate'> & {
  row: Row; table: Dataset;
}) {
  const txUei = typeof row.recipient_uei === 'string' && row.recipient_uei.trim()
    ? row.recipient_uei.trim().toUpperCase() : undefined;
  const txKey = typeof row.transaction_key === 'string' ? row.transaction_key : undefined;
  const validReturn = organizationReturn && (!txUei || !organizationReturn.recipientUei || organizationReturn.recipientUei === txUei)
    ? organizationReturn : undefined;
  const resolvedProfile = awardResolution?.status === 'found' ? awardResolution.profiles[0] : undefined;
  const targetHref = resolvedProfile?.href ?? validReturn?.href;
  const targetName = resolvedProfile?.canonicalName ?? validReturn?.canonicalName;
  const targetId = resolvedProfile?.orgId ?? validReturn?.orgId;
  const lookupDate = awardResolution?.attribution.lookupDate ?? validReturn?.lookupDate ?? ORGANIZATION_LOOKUP_DATE;
  const idsTable = collection.tables.find(t => t.id === entityIdentifiersId);
  const roundTripSql = idsTable && txKey
    ? pinnedOrganizationAwardDuckdbSql({transactionsTable: table, identifiersTable: idsTable, lookupDate, transactionKey: txKey})
    : undefined;
  const recordNum = text(row.record_number);
  const lineStart = text(row.line_start);
  const lineEnd = text(row.line_end);
  const locator = joined(
    row.archive_version ? 'Archive ' + text(row.archive_version) : '',
    row.source_member ? text(row.source_member) : '',
    recordNum ? 'Record ' + recordNum : '',
    lineStart ? (lineEnd && lineEnd !== lineStart ? `Lines ${lineStart}–${lineEnd}` : `Line ${lineStart}`) : '',
  );
  return <section className="profile-section award-attribution" aria-label="Organization attribution and round trip">
    <h2>Organization attribution</h2>
    <dl className="profile-facts">
      <div><dt>Reported recipient</dt><dd>{text(row.recipient_name) || 'Not reported'}</dd></div>
      <div><dt>Recipient UEI</dt><dd>{txUei || 'Not reported'}</dd></div>
      <div><dt>Action date</dt><dd>{text(row.action_date) || 'Not reported'}</dd></div>
      <div><dt>Federal action obligation</dt><dd>{row.federal_action_obligation != null ? '$' + text(row.federal_action_obligation) : 'Not reported'}</dd></div>
      <div><dt>Assignment</dt><dd>{awardResolution ? pretty(awardResolution.attribution.assignment) : validReturn ? 'Linked from profile' : 'Checking…'}</dd></div>
      <div><dt>Action-time evidence</dt><dd>{awardResolution ? pretty(awardResolution.attribution.actionTimeEvidence) : 'Unconfirmed'}</dd></div>
      {locator && <div><dt>Original source locator</dt><dd>{locator}</dd></div>}
    </dl>
    {targetHref && targetId && <p className="award-return-link">
      <ProfileLink href={targetHref} onNavigate={onNavigate}>
        Back to {targetName} ({targetId} · {awardResolution?.status === 'found' ? '' : 'referring profile · '}as of {lookupDate})
      </ProfileLink>
    </p>}
    {awardResolution?.status === 'ambiguous' ? <p role="status">
      Multiple organizations match this UEI. Review before attributing: {awardResolution.profiles.map((p, i) =>
        <span key={p.orgId}>{i > 0 ? ', ' : ''}<ProfileLink href={p.href} onNavigate={onNavigate}>{p.canonicalName} ({p.orgId})</ProfileLink></span>)}
    </p> : awardResolution && awardResolution.status !== 'found' && awardResolution.message ?
      <p role="status" className="profile-muted">{awardResolution.message}</p> : null}
    <p className="profile-muted">Snapshot assignments do not establish who held the identifier on the action date.
      Empty results apply only to the selected transaction file and reporting window.</p>
    {roundTripSql && <div className="organization-records">
      <CopyDuckdbSql sql={roundTripSql} text="Copy round-trip DuckDB SQL"
        label="Copy immutable round-trip DuckDB SQL with SHA-256 guards"
        title="Verifies SHA-256 digests and reproduces this award-to-organization attribution in DuckDB"/>
    </div>}
  </section>;
}

function Connections(props: ProfileViewProps) {
  const {sections, page, onSelect, onStopSection, onPrevious, onNext, onRetrySection, collection, onNavigate} = props;
  const active = sections.find(s => s.id === page?.id);
  const heading = useRef<HTMLHeadingElement>(null);
  const paging = useRef<string | undefined>(undefined);
  function turnPage(move: () => void) {
    paging.current = page?.id;
    move();
  }
  // Paging unmounts the button while loading. Leave initial reads and section choices alone.
  useLayoutEffect(() => {
    if (!paging.current || page?.status === 'loading') return;
    if (page?.status === 'ready' && page.id === paging.current) {
      heading.current?.focus({preventScroll:true});
      heading.current?.scrollIntoView({block:'start'});
    }
    paging.current = undefined;
  }, [page]);
  // A list built from the release carries its own results, so the two always agree.
  const context = useContext(Scores);
  const scores = page?.scores ?? context;
  if (!sections.length) return null;
  const reload = requiresCatalogReload(page?.error);
  // A lone open section needs no tab strip: its heading already says the same thing.
  const lone = !props.previews && sections.length === 1 && page?.id === sections[0].id && !sections[0].unavailable;
  const showChoices = props.route.kind !== 'collection' && !(props.preparedTable && reload) && !lone;
  // A worker window cannot rule out another occurrence outside that window.
  // Filtering by a non-key field can also hide a duplicate under a different parent.
  // Reverse-only and conditional joins have filters even when no prepared index applies.
  const unverified = active && page && !page.linkable &&
    ((props.route.kind === 'profile' && props.table && dashboardListId(props.table,active)) ||
      (props.tableManifest && active.filters.some(f => isPreparedList(props.route,active.table.id + '.' + f.column)))) &&
    (!page.done || page.hasPrevious || active.filters.length !== 1 ||
      !active.table.recordIdentity?.columns.includes(active.filters[0].column));
  const isOrgProfile = props.table?.id === organizations;
  const keptIndices = active && page
    ? page.rows.reduce<number[]>((acc, r, idx) => {
        if (active.table.id !== 'spicyentities_relationships' || !isCorrectedHearingListing(r)) acc.push(idx);
        return acc;
      }, [])
    : [];
  const visibleRows = active && page ? keptIndices.map(i => page.rows[i]) : [];
  const filteredOutCorrected = active && page ? page.rows.length - visibleRows.length : 0;
  const filteredLinkable = active && page && page.linkable
    ? keptIndices.map(i => page.linkable![i])
    : undefined;
  const links = active && page && !unverified ? filteredLinkable ?? visibleLinks(active.table, visibleRows) : [];
  const groups = active && scoreSections(active.table.id, page, scores);
  const record = (row: Row, i: number) => active && page && <RecordLink key={i} row={row} table={active.table}
    dashboard={page.dashboard} linkable={links[i] ?? false} origin={props.table?.id} collection={collection} onNavigate={onNavigate}/>;
  const activeState = active ? sectionSourceState(active, page) : undefined;
  const idsTable = isOrgProfile ? collection.tables.find(t => t.id === entityIdentifiersId) : undefined;
  const orgIdValue = isOrgProfile && typeof props.row?.org_id === 'string' ? props.row.org_id : undefined;
  const awardRoundTripSql = isOrgProfile && active?.table.id === 'usaspending_transactions' && !active.unavailable && idsTable && orgIdValue
    ? pinnedOrganizationAwardDuckdbSql({transactionsTable: active.table, identifiersTable: idsTable, orgId: orgIdValue})
    : undefined;
  const hasTotal = (section: typeof sections[number]) => Number(!section.unavailable && !!section.preparedIndex &&
    props.preparedTable?.counts[section.preparedIndex] !== undefined);
  const ordered = props.preparedTable ? [...sections].sort((a,b) => hasTotal(b) - hasTotal(a)) : sections;
  const choices = ordered.map(section => {
    const total = section.preparedIndex && !section.unavailable &&
      (page?.id !== section.id || page.count !== undefined)
      ? props.preparedTable?.counts[section.preparedIndex] : undefined;
    return <div key={section.id}>
      <button type="button" disabled={!!section.unavailable} aria-pressed={section.id === page?.id}
        onClick={() => onSelect(section.id)}>{section.label}{total !== undefined && ' (' + count(total) + ')'}</button>
      {section.unavailable && <p>{section.unavailable}</p>}
    </div>;
  });
  const visible = props.table?.id==='members' && ordered[6]?.table.id==='scorecard_member_links' ? 7 : 6;
  return <section className="profile-related" aria-label="Related records">
    {showChoices && <div className="profile-choices">
      {props.previews && <button type="button" aria-pressed={!page} onClick={() => onSelect('')}>Overview</button>}
      {choices.slice(0, visible)}
    </div>}
    {showChoices && choices.length > visible && <details className="profile-more">
      <summary>More connections ({choices.length - visible})</summary>
      <div className="profile-choices">{choices.slice(visible)}</div>
    </details>}
    {active && page ? <div className="profile-section">
      <h2 ref={heading} tabIndex={-1}>
        {props.route.kind === 'collection' ? (active.table.id === 'sam_entities' ? 'Registrations' : 'Election cycles') : active.label}
        {isOrgProfile && activeState && <> <span className={`source-state-badge source-state-${activeState}`}>{SOURCE_STATE_LABEL[activeState]}</span></>}
      </h2>
      <p className="profile-muted">{groups ? count(page.rows.length) + (page.rows.length === 1 ? ' match' : ' matches') + ' by Congress, newest first · ' :
        page.count === undefined && 'In publication order · '}{publicationLabel(active.table.published)}</p>
      {props.route.kind !== 'collection' && tableMetadataMessage(active.table.metadataState) && <p className="profile-muted">{tableMetadataMessage(active.table.metadataState)}</p>}
      {props.table?.id === organizations && !active.unavailable && <div className="organization-records">
        <ProfileLink onNavigate={onNavigate}
          href={makeHref({id:active.table.id,view:'records',cursor:0,filters:active.filters,bounded:true})}>
          View matching records in Explorer</ProfileLink>
        <CopyDuckdb table={active.table} filters={active.filters}/>
        {awardRoundTripSql && <CopyDuckdbSql sql={awardRoundTripSql} text="Copy award round-trip SQL"
          label="Copy immutable award attribution DuckDB SQL with SHA-256 guards"
          title="Verifies SHA-256 digests and reproduces award attribution for this organization in DuckDB"/>}
        {active.table.id === 'spicyentities_relationships' && filteredOutCorrected > 0 &&
          <p className="profile-muted">Note: Explorer and single-table SQL query the raw published file without applying the House event 118599 oath correction filter.</p>}
      </div>}
      {page.fallback && !reload && <p role="status">{scanMessages[page.fallback]}</p>}
      {page.count !== undefined && page.offset !== undefined && page.rows.length > 0 && <p className="profile-muted">
        {count(page.offset + 1)}–{count(page.offset + page.rows.length)} of {count(page.count)} {page.count === 1 ? 'record' : 'records'}
      </p>}
      {page.status === 'loading' ? <div role="status">Checking records · {count(page.progress)} rows scanned <button className="profile-btn" onClick={onStopSection}>Stop</button></div>
        : page.status !== 'ready' ? <div role="status">{page.error || (page.status === 'stopped' ? 'Read stopped.' : 'Records could not be loaded.')}{' '}
          {reload
            ? <button className="profile-btn" onClick={() => window.location.reload()}>Reload catalog</button>
            : <button className="profile-btn" onClick={onRetrySection}>Retry</button>}</div>
        : <>
          {unverified && page.rows.length > 0 && <p className="profile-muted">
            This scan cannot verify individual links. <ProfileLink onNavigate={onNavigate}
              href={makeHref({id:active.table.id,view:'records',cursor:0,filters:active.filters})}>
              View matching source records</ProfileLink>
          </p>}
          <Scores.Provider value={scores}>{groups ? groups.map((group,n) => <details key={group.key} className="profile-group" open={n === 0}>
            <summary>{group.title} ({count(group.items.length)})</summary>
            <ul>{group.items.map(i => record(visibleRows[i],i))}</ul>
          </details>) : <ul>{visibleRows.map(record)}</ul>}</Scores.Provider>
          {filteredOutCorrected > 0 && <p role="status" className="profile-muted">
            {filteredOutCorrected} corrected hearing {filteredOutCorrected === 1 ? 'listing was' : 'listings were'} withheld after oath review (no recipient path).</p>}
          {!visibleRows.length && <p role="status">{!page.done ? 'No matches in this part of the publication.' :
            page.hasPrevious ? 'No matches on this last page.' :
            isOrgProfile ? 'No approved evidence in this publication.' : 'No matching records in this publication.'}</p>}
          {(page.hasPrevious || !page.done) && <div className="profile-pages">
            {page.hasPrevious && <button className="profile-btn" onClick={() => turnPage(onPrevious)}>Previous</button>}
            {!page.done && <button className="profile-btn" onClick={() => turnPage(onNext)}>{page.rows.length ? 'Next' : 'Continue checking'}</button>}
          </div>}
        </>}
    </div> : props.previews ? <Overview {...props}/> : null}
  </section>;
}

function Evidence({table, keys, detail, onNavigate}: {table: Dataset; keys: Filter[]; detail?: string; onNavigate: ProfileViewProps['onNavigate']}) {
  return <details className="profile-evidence">
    <summary>Sources and coverage</summary>
    <p>{table.label} · {publicationLabel(table.published)}</p>
    {detail && <p>This overview shows selected fields. <ProfileLink href={detail}
      onNavigate={onNavigate}>Open the full record for all source references</ProfileLink></p>}
    {table.coverage && <p>{table.coverage}</p>}
    {table.sources.map(source => <p key={source.id}>{source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.name} ↗</a> : source.name}</p>)}
    {keys.map(f => <code key={f.column}>{pretty(f.column)} {displayFilter(f)}</code>)}
    {(table.artifactDigest || table.publicationIdentity) && <code>{table.artifactDigest || table.publicationIdentity}</code>}
    {table.connectionNotes.map(note => <p key={note}>{note}</p>)}
  </details>;
}

function facts(table: Dataset, row: Row): Row | undefined {
  if (table.id === 'committee_assignments') return {
    committee: row.committee_name, chamber: row.chamber, position: committeeRole(row),
  };
  if (table.id === 'committees') return {
    chamber: row.chamber, type: row.committee_type, parent_committee: row.parent_name,
    current_committee: row.is_current, subcommittee: row.is_subcommittee, updated: row.update_date,
  };
  if (table.id === 'member_terms') return {
    party: row.term_party, district: row.term_district, term_end: row.term_end,
  };
  if (table.id === 'committee_meetings') return {
    status: row.meeting_status, date: row.meeting_date, location: row.location_building, type: row.meeting_type,
  };
  if (table.id === 'member_votes') return {
    state: row.state, party: row.party,
  };
}

// A narrow prepared row may describe a measurement without containing its value.
const missingOutcomes:Record<string,[string,string]> = {
  fec_election_results:['votes','Vote totals and election details'],
  fec_outside_spending_profiles:['total','Spending totals and the reporting period'],
  census_acs_congressional_district_observations:['estimate','Estimate and margin of error'],
  cms_medicaid_drug_spending:['total_spending_usd','Spending and claims'],
  cbo_projection_errors:['projected_value_billions','Projected and actual amounts'],
  sec_reported_facts:['value_text','Reported value and reporting status'],
};

function ProfileFacts({table,row,heading}: {table: Dataset; row: Row; heading: string}) {
  const custom=facts(table,row);
  if (!custom) {
    const details=profileDetails(table,row).filter(f=>f.value!==heading).slice(0,6);
    return details.length ? <dl className="profile-facts">{details.map(({label,value})=>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
  }
  const items = Object.entries(custom).filter(([k,v]) => v != null && v !== heading && v !== '' &&
    !table.recordIdentity?.columns.includes(k) && typeof v !== 'object' && String(v).length <= 220 &&
    (!/(?:_id|_code)$/.test(k) || !opaqueIdentifier(String(v)))).slice(0,6);
  if (!items.length) return null;
  return <dl className="profile-facts">{items.map(([key,v]) =>
    <div key={key}><dt>{pretty(key).replace(/ id$/, ' ID')}</dt><dd>{typeof v === 'boolean' ? v ? 'Yes' : 'No' : text(v)}</dd></div>)}</dl>;
}

export function ProfileView(props: ProfileViewProps) {
  const {table,row,route,busy,lookup,progress,error,onNavigate,onRetry,onContinue,onStop} = props;
  const grouped = route.kind === 'collection';
  const legacy = table && route.kind === 'profile' && legacyCboTable(table,route.filters);
  if (busy || error || !table || !('href' in route) || (!grouped && (!row || (!props.preparedTable && !props.previews && lookup?.status !== 'found')))) {
    const incomplete = lookup?.status === 'incomplete';
    const message = error || ('reason' in route ? route.reason :
      lookup?.status === 'missing' ? 'No record matches this ID in the current publication.' :
      lookup?.status === 'ambiguous' ? 'Multiple records match. No single profile was selected.' :
      incomplete ? 'The identity check is incomplete.' : 'Waiting for an exact match.');
    return <div className="profile-screen" role="status">
      <h1>{busy ? 'Checking profile…' : 'Profile unavailable'}</h1>
      <p>{busy ? count(progress) + ' rows checked' : message}</p>
      {busy && table && <button className="profile-btn" onClick={onStop}>Stop</button>}
      {!busy && legacy && lookup?.status === 'ambiguous' && 'href' in route
        ? <ProfileLink href={makeHref({id:route.id,view:'records',cursor:0,filters:route.filters})}
            onNavigate={onNavigate}>Choose a record by source file</ProfileLink>
        : !busy && <button className="profile-btn" onClick={incomplete ? onContinue : onRetry}>{incomplete ? 'Continue checking' : 'Retry'}</button>}
    </div>;
  }
  const isScore = ['scorecards','scorecard_members','scorecard_items','scorecard_member_ratings',
    'scorecard_member_item_results'].includes(table.id);
  const session = row && !grouped && table.id === 'congress_sessions' && row.congress != null && row.session != null;
  const datedStatus = !grouped && row && ((table.id === 'members' && row.roster === 'current') ||
    (table.id === 'committees' && row.is_current != null));
  const vote=row && !grouped && (table.id==='roll_call_votes' || table.id==='member_votes') ? voteInfo(row,props.roll) : undefined;
  const subjects=['Budget item','Judge','Subject','Recipient','Primary names on list','Ballot entry','Election','Office','Appropriation','Allowance','Statement line','Item','Docket','Publisher','Bill','Component'];
  const contextTitle=subjects.map(label=>props.contextFacts?.find(f=>f.label===label)?.value)
    .find(value=>value && !/^(n\/?a|not available)( · |$)/i.test(value));
  const compared=props.contextFacts && ['scorecard_member_item_results','scorecard_action_comparisons'].includes(table.id);
  const fact=(label:string)=>props.contextFacts?.find(f=>f.label===label)?.value;
  const comparisonTitle=compared ? joined(fact('Member'),fact('Item')) : '';
  const contextFacts=props.contextFacts?.filter(f=>!comparisonTitle || !['Member','Item','Scorecard'].includes(f.label));
  const heading = comparisonTitle || contextTitle || (vote && table.id==='roll_call_votes' ? vote.action : session ? 'Congress ' + text(row.congress) + ' · Session ' + text(row.session) :
    row && !grouped ? recordTitle(table,row) : table.label);
  const resolved = legacy && row && profileForRow(table,row);
  const exact = resolved && resolved.kind === 'profile' ? resolved : route;
  const correctedHearing = !grouped && !!row && table.id === 'spicyentities_relationships' && isCorrectedHearingListing(row);
  const byline = correctedHearing || (comparisonTitle && fact('Scorecard')) ? (comparisonTitle && fact('Scorecard') ? [fact('Scorecard')] : []) : session || table.id==='agency_lifecycle_stats' || props.contextFacts?.length ? [] : exact.filters.flatMap(f => {
    if (technicalKey(f.column) || opaqueIdentifier(f.value) || /_(index|key)$/.test(f.column)) return [];
    if (!grouped && table.id === 'amendments' && f.column === 'amendment_id') {
      const label = amendmentLabel(f.value);
      return label === f.value || heading === label || heading.startsWith(label + ' to ') ? [] : [label];
    }
    const citation = measureReference(f);
    if (citation) return heading===citation ? [] : [citation];
    if (!grouped && ['event_id','system_code','bioguide_id','amendment_id','source_record_id'].includes(f.column)) return [];
    const label = pretty(f.column).replace(/ id$/, ' ID') + ' ' + displayFilter(f);
    return heading.toLowerCase().includes(label.toLowerCase()) ? [] : [label];
  });
  const detail = makeHref({id:table.id, view:'records', cursor:0, detail:true, filters:exact.filters});
  const outcome=missingOutcomes[table.id];
  const section=props.sections.find(s=>s.id===props.page?.id && !s.unavailable);
  const scoreSection=section?.table.id ?? (props.dashboardSummary?.kind==='members' ? 'scorecard_member_links' : undefined);
  const redesigned = !grouped && row && props.dashboardSummary && props.dashboardSummary.kind === table.id;
  if (redesigned) {
    return <ScoreProvider collection={props.collection} table={table.id} row={row} section={scoreSection}>
      <div className="profile-screen" key={route.href}>
        {!props.hideToolbar && <div className="profile-toolbar">
          <span><BookOpen size={15}/> {table.id === 'members' ? 'Member of Congress' : table.id === 'congress_bills' ? 'Congressional bill' : table.label}</span>
          <ProfileLink href={detail} onNavigate={onNavigate}>View record <ArrowUpRight size={15}/></ProfileLink>
          <CopyLink href={exact.href}/>
          <CopyDuckdb table={table} filters={exact.filters}/>
        </div>}
        {props.dashboardSummary?.kind === 'members' ? <MemberDashboard {...props} row={row} table={table}/> :
          props.dashboardSummary?.kind === 'congress_bills' ? <BillDashboard {...props} row={row} table={table}/> :
          <CommitteeDashboard {...props} row={row} table={table}/>}
      </div>
    </ScoreProvider>;
  }
  return <ScoreProvider collection={props.collection} table={table.id} row={row} section={section?.table.id}>
    <article className="profile-screen" key={route.href}>
    {!props.hideToolbar && <div className="profile-toolbar">
      <span><BookOpen size={15}/> {grouped ? 'Collection' : table.id === 'members' ? 'Member of Congress' : table.id === 'congress_bills' ? 'Congressional bill' : table.label}</span>
      {!grouped && <ProfileLink href={detail} onNavigate={onNavigate}>View record <ArrowUpRight size={15}/></ProfileLink>}
      <CopyLink href={exact.href}/>
      <CopyDuckdb table={table} filters={exact.filters}/>
    </div>}
    {row && !grouped && isScore && !comparisonTitle ? <ScorecardSummary table={table} row={row}/> :
      row && !grouped && table.id === organizations ? <OrganizationSummary table={table} row={row}
        optionalStates={optionalCollectionStates(new Map(props.collection.tables.map(t => [t.id, t])))}
        redirect={props.organizationRedirect} onNavigate={onNavigate}/> :
      row && !grouped && table.id === 'members' ? <MemberSummary {...props} row={row}/> :
      row && !grouped && table.id === 'congress_bills' ? <BillSummary {...props} table={table} row={row}/> :
      row && !grouped && table.id === 'census_acs_county_observations' ? <CountySummary row={row}/> :
      row && !grouped && (table.id === 'historical_veto_administrations' || table.id === 'historical_veto_snapshots') ?
        <VetoSummary table={table} row={row}/> :
      row && !grouped && table.family === 'cbo-data' && 'variable' in row && 'value_raw' in row ?
        <CboObservation table={table} row={row}/> :
      <><h1 className={heading.length > 80 ? "profile-long-title" : undefined}>{heading}</h1>
        {byline.length > 0 && <p className="profile-byline">{byline.join(' · ')}</p>}
        {row && !grouped && !correctedHearing && !props.contextFacts?.length && table.id!=='roll_call_votes' && <ProfileFacts table={table} row={row} heading={heading}/>}
      </>}
    {row && table.id === 'spicyentities_relationships' && row.relationship_type === 'testified_representing' &&
      (isCorrectedHearingListing(row)
        ? <p className="org-status-banner" role="status">This House hearing listing (event 118599) was corrected after oath review (“No, but took Oath”). No recipient or organization path is exposed.</p>
        : <p className="profile-muted">A hearing listing can reflect a name match. Verify the organization and testimony independently.
            Some records provide only a year and use January 1 as a placeholder.</p>)}
    {row && table.id === 'spicyentities_redirects' && typeof row.current_id === 'string' && buildOrganizationProfileHref(row.current_id) &&
      <p className="org-status-banner" role="status">Superseded ID. Successor profile:{' '}
        <ProfileLink href={buildOrganizationProfileHref(row.current_id)!} onNavigate={onNavigate}>{row.current_id}</ProfileLink>
        {row.since ? ` · since ${text(row.since)}` : ''}{row.reason ? ` · ${text(row.reason)}` : ''}
      </p>}
    {row && !grouped && table.id === 'usaspending_transactions' &&
      <AwardAttributionPanel row={row} table={table} collection={props.collection}
        organizationReturn={props.organizationReturn} awardResolution={props.awardResolution} onNavigate={onNavigate}/>}
    {row && vote && <>
      {table.id==='member_votes' && vote.action!==vote.reference && <h2>{vote.action}</h2>}
      <VoteDetails collection={props.collection} row={row} roll={props.roll} onNavigate={onNavigate} showReference={false}/>
    </>}
    {props.supplementError && <p role="status">{props.supplementError}</p>}
    {!!contextFacts?.length && <dl className="profile-facts">{contextFacts.filter(f=>f.value!==heading).map(({label,value},i)=>
      <div key={i}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {row && !grouped && !props.contextFacts?.length && outcome && !Object.hasOwn(row,outcome[0]) && table.columns.some(c=>c.name===outcome[0]) &&
      <p className="profile-muted"><ProfileLink href={detail} onNavigate={onNavigate}>{outcome[1]} in the full record</ProfileLink></p>}
    {datedStatus && <p className="profile-muted">{publicationLabel(table.published)}</p>}
    {tableMetadataMessage(table.metadataState) && <p className="profile-muted">{tableMetadataMessage(table.metadataState)}</p>}
    {isScore && <Connections {...props}/>}
    {row && !grouped && !correctedHearing && <ProfileReferences collection={props.collection} table={table} row={row}
      current={route.href} onNavigate={onNavigate}/>}
    {!isScore && <Connections {...props}/>}
    <Evidence table={table} keys={exact.filters} onNavigate={onNavigate}
      detail={!grouped && (props.previews || props.preparedTable) ? detail : undefined}/>
  </article></ScoreProvider>;
}
