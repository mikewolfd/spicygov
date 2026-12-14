import { Fragment, useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { count, uniqueTables, type Dataset, type Row } from '../../lib/catalog';
import {
  congressGovBillUrl,
  congressYears,
  daysBetween,
  formatShortDate,
  partyAbbr,
  partyTone,
  stripLeadingTitle,
  stripPartyState,
  versionLabel,
  type BillSummaryData,
} from '../../lib/dashboard-summaries';
import { billShortCitation, ordinal } from '../../lib/entity-search';
import { makeHref } from '../../lib/explorer-location';
import { billLabel, isBillId } from '../../lib/measure-label';
import { profileRoute } from '../../lib/profile-keys';
import type { ProfileViewProps } from '../../lib/profile-types';
import {
  CopyChip,
  DashboardBrowsePanel,
  DashboardEvidence,
  FigureBar,
  PartySplitBar,
  SectionCard,
  TabBar,
  type FigureItem,
} from './dashboard-chrome';
import { ProfileLink, relatedHref, text } from './record-links';

function findSectionId(props: ProfileViewProps, tableId: string): string | undefined {
  return props.sections.find(s => !s.unavailable && (s.id === tableId || s.table.id === tableId))?.id;
}

export function BillDashboard(props: ProfileViewProps & { row: Row; table: Dataset }) {
  const { row, table, collection, onNavigate, onSelect } = props;
  const summary: BillSummaryData | undefined =
    props.dashboardSummary?.kind === 'congress_bills' ? props.dashboardSummary.data : undefined;

  const tables = useMemo(() => uniqueTables(collection.tables), [collection.tables]);
  const membersTable = tables.get('members');
  const commsTable = tables.get('committees');

  const billId = text(row.bill_id);
  const cited = billShortCitation(billId);
  const citation = cited ? cited.short : isBillId(billId) ? billLabel(billId) : billId;
  const title = text(row.title) || citation;
  const origin = text(row.origin_chamber);
  const policyArea = text(row.policy_area);
  const introDate = text(row.introduced_date);
  const sponsorName = text(row.sponsor_full_name) || text(row.sponsor_bioguide_id);
  const sponsorHref = relatedHref(collection, table, row, 'members', 'sponsor_bioguide_id');
  const congressUrl = congressGovBillUrl(billId);

  const cosponSecId = findSectionId(props, 'bill_cosponsors');
  const actionsSecId = findSectionId(props, 'bill_actions');
  const commsSecId = findSectionId(props, 'bill_committees');
  const versionsSecId = findSectionId(props, 'bill_versions');
  const sectionsSecId = findSectionId(props, 'bill_sections');
  const summariesSecId = findSectionId(props, 'bill_publisher_summaries');
  const votesSecId = findSectionId(props, 'roll_call_votes');
  const amendSecId = findSectionId(props, 'amendments');

  const stages = summary?.stages ?? [];
  const latestStage = stages[stages.length - 1]?.[0];
  const isLaw = Boolean(summary?.law) || latestStage === 'Became law';

  const figures: FigureItem[] = useMemo(() => {
    const pre = props.previews;
    const list: FigureItem[] = [];
    const cospons = summary?.counts.cosponsors ?? pre?.bill_cosponsors?.count;
    const actions = summary?.counts.actions ?? pre?.bill_actions?.count;
    const distinctActions = summary?.counts.distinctActions;
    const committees = summary?.counts.committees ?? pre?.bill_committees?.count;
    const versions = summary?.counts.versions ?? pre?.bill_versions?.count;
    const votes = summary?.counts.votes ?? pre?.roll_call_votes?.count;
    const amends = summary?.counts.amendments ?? pre?.amendments?.count;

    if (cospons !== undefined) {
      list.push({
        id: 'cosponsors',
        label: 'Cosponsors',
        value: cospons,
        sub: summary?.counts.withdrawn ? `${summary.counts.withdrawn} withdrawn` : undefined,
        sectionId: cosponSecId,
        active: Boolean(cosponSecId && props.page?.id === cosponSecId),
      });
    }
    if (actions !== undefined) {
      list.push({
        id: 'actions',
        label: 'Actions',
        // The figure matches the Actions tab; repeats of one action are the smaller number.
        value: actions,
        sub: distinctActions && distinctActions < actions ? `${count(distinctActions)} distinct` : undefined,
        sectionId: actionsSecId,
        active: Boolean(actionsSecId && props.page?.id === actionsSecId),
      });
    }
    if (committees !== undefined) {
      list.push({
        id: 'committees',
        label: 'Committees',
        value: committees,
        sectionId: commsSecId,
        active: Boolean(commsSecId && props.page?.id === commsSecId),
      });
    }
    if (versions !== undefined) {
      list.push({
        id: 'versions',
        label: 'Text versions',
        value: versions,
        sectionId: versionsSecId,
        active: Boolean(versionsSecId && props.page?.id === versionsSecId),
      });
    }
    if (votes !== undefined && votes > 0) {
      list.push({
        id: 'votes',
        label: 'Roll-call votes',
        value: votes,
        sectionId: votesSecId,
        active: Boolean(votesSecId && props.page?.id === votesSecId),
      });
    }
    if (amends !== undefined && amends > 0) {
      list.push({
        id: 'amendments',
        label: 'Amendments',
        value: amends,
        sectionId: amendSecId,
        active: Boolean(amendSecId && props.page?.id === amendSecId),
      });
    }
    return list;
  }, [summary, props.previews, props.page?.id, cosponSecId, actionsSecId, commsSecId, versionsSecId, votesSecId, amendSecId]);

  const tabCounts: Record<string, number | undefined> = summary
    ? {
        bill_actions: summary.counts.actions,
        bill_cosponsors: summary.counts.cosponsors,
        bill_committees: summary.counts.committees,
        bill_versions: summary.counts.versions,
        roll_call_votes: summary.counts.votes,
        amendments: summary.counts.amendments,
      }
    : {};

  const detailHref = makeHref({
    id: table.id,
    view: 'records',
    cursor: 0,
    detail: true,
    filters: 'filters' in props.route ? props.route.filters : [],
  });

  const activeCosponsors = summary ? summary.counts.cosponsors - summary.counts.withdrawn : 0;

  return (
    <article className="dr-dash">
      <header className="dr-head">
        <div className="dr-eyebrow-row">
          <span className={`dr-status-pill${isLaw ? ' is-live' : ''}`}>
            <span className="dr-status-dot" aria-hidden="true" />
            {summary?.law ? `Became law · Public Law ${summary.law}` : latestStage || 'Bill record'}
          </span>
          {origin && <span className="dr-tag">{origin}</span>}
          {cited && (
            <span className="dr-tag">
              {ordinal(cited.congress)} Congress ({congressYears(cited.congress)})
            </span>
          )}
          {policyArea && <span className="dr-tag">{policyArea}</span>}
        </div>

        <h1 className="is-bill-title">{title}</h1>

        <p className="dr-lede">
          <strong>{citation}</strong>
          {sponsorName && (
            <>
              {' · Sponsored by '}
              {sponsorHref ? (
                <ProfileLink href={sponsorHref} onNavigate={onNavigate}>
                  {sponsorName}
                </ProfileLink>
              ) : (
                sponsorName
              )}
            </>
          )}
          {introDate && ` · Introduced ${formatShortDate(introDate)}`}
        </p>

        <div className="dr-meta-row">
          {billId && <CopyChip label="Bill ID" value={billId} />}
          {summary?.law && <CopyChip label="Public Law" value={summary.law} />}
          {congressUrl && (
            <a href={congressUrl} target="_blank" rel="noopener noreferrer" className="dr-ext-link">
              Read on Congress.gov <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      <FigureBar items={figures} onSelect={onSelect} />

      <TabBar
        sections={props.sections}
        activeId={props.page?.id}
        primaryIds={[
          'bill_actions',
          'bill_cosponsors',
          'bill_committees',
          'bill_versions',
          'bill_sections',
          'bill_publisher_summaries',
          'roll_call_votes',
          'amendments',
        ]}
        counts={tabCounts}
        onSelect={onSelect}
      />

      {props.page ? (
        <DashboardBrowsePanel {...props} />
      ) : summary ? (
        <div className="dr-grid">
          {stages.length > 0 && (
            <SectionCard
              fullWidth
              title="Legislative progress"
              meta={
                stages.length > 1
                  ? (() => {
                      const span = daysBetween(stages[0][1], stages[stages.length - 1][1]);
                      return span !== undefined
                        ? `${stages.length} recorded milestones across ${count(span)} ${span === 1 ? 'day' : 'days'}`
                        : `${stages.length} recorded milestones`;
                    })()
                  : 'Recorded milestone'
              }
            >
              <div className="dr-track" role="list" aria-label="Legislative milestones">
                {stages.map(([stageName, stageDate], idx) => {
                  const prevDate = idx > 0 ? stages[idx - 1][1] : undefined;
                  const gap = daysBetween(prevDate, stageDate);
                  const terminal = stageName === 'Became law' || stageName === 'Vetoed' || stageName === 'Failed';
                  return (
                    <Fragment key={`${stageName}-${idx}`}>
                      {idx > 0 && (
                        <div className="dr-stage-gap" aria-hidden="true">
                          <span className="dr-gap-line" />
                          {gap !== undefined && (
                            <span className="dr-gap-days">
                              {gap === 0 ? 'same day' : `${count(gap)}d`}
                            </span>
                          )}
                        </div>
                      )}
                      <div className={`dr-stage${terminal ? ' is-terminal' : ''}`} role="listitem">
                        <span className="dr-stage-name">{stageName}</span>
                        <span className="dr-stage-date">{formatShortDate(stageDate)}</span>
                      </div>
                    </Fragment>
                  );
                })}
              </div>
            </SectionCard>
          )}

          {summary.summary && (
            <SectionCard
              fullWidth
              title="Official CRS summary"
              meta={[summary.summary.desc, formatShortDate(summary.summary.d)].filter(Boolean).join(' · ')}
              footerLabel={
                summariesSecId && summary.summary.tr ? 'Read full publisher summary versions' : undefined
              }
              onFooterClick={summariesSecId ? () => onSelect(summariesSecId) : undefined}
            >
              <p className="dr-summary-text">{stripLeadingTitle(summary.summary.t, text(row.title))}</p>
            </SectionCard>
          )}

          <SectionCard
            title="Recent actions"
            meta={
              summary.counts.distinctActions > 0 && summary.counts.distinctActions < summary.counts.actions
                ? `${count(summary.counts.distinctActions)} distinct actions across ${count(summary.counts.actions)} published records · newest first`
                : `${count(summary.counts.actions)} recorded ${summary.counts.actions === 1 ? 'action' : 'actions'} · newest first`
            }
            footerLabel={actionsSecId && summary.counts.actions > summary.actions.length ? `Browse all ${count(summary.counts.actions)} actions` : undefined}
            onFooterClick={actionsSecId ? () => onSelect(actionsSecId) : undefined}
          >
            {summary.actions.length === 0 ? (
              <p className="dr-empty">No legislative actions published for this bill.</p>
            ) : (
              <ol className="dr-timeline">
                {summary.actions.slice(0, 8).map(([date, actionText], idx) => (
                  <li key={`${date}-${idx}`}>
                    <span className="dr-tl-date">{formatShortDate(date)}</span>
                    <span className="dr-tl-text">{actionText}</span>
                  </li>
                ))}
              </ol>
            )}
          </SectionCard>

          <SectionCard
            title="Cosponsors"
            meta={
              summary.counts.cosponsors > 0
                ? `${count(activeCosponsors)} active${summary.counts.withdrawn ? ` · ${count(summary.counts.withdrawn)} withdrawn` : ''}`
                : 'No cosponsors recorded'
            }
            footerLabel={cosponSecId && summary.counts.cosponsors > summary.cosponsors.length ? `Browse all ${count(summary.counts.cosponsors)} cosponsors` : undefined}
            onFooterClick={cosponSecId ? () => onSelect(cosponSecId) : undefined}
          >
            {summary.counts.cosponsors === 0 ? (
              <p className="dr-empty">This bill has no recorded cosponsors.</p>
            ) : (
              <>
                <PartySplitBar parties={summary.parties} total={activeCosponsors} />
                <ul className="dr-list">
                  {summary.cosponsors.map(([bioId, fullName, party, st, sDate], idx) => {
                    const route =
                      bioId && membersTable ? profileRoute(membersTable, [{ column: 'bioguide_id', value: bioId }]) : undefined;
                    const href = route?.kind === 'profile' ? route.href : undefined;
                    const ps = [partyAbbr(party), st].filter(Boolean).join('-');
                    const name = (ps ? stripPartyState(fullName) : fullName) || bioId;
                    return (
                      <li key={bioId || idx}>
                        <div className="dr-item-top">
                          <span className="dr-item-title">
                            {href ? (
                              <ProfileLink href={href} onNavigate={onNavigate}>
                                {name}
                              </ProfileLink>
                            ) : (
                              name
                            )}
                          </span>
                          {ps && <span className={`dr-ps-badge is-${partyTone(party)}`}>{ps}</span>}
                          {sDate && <span className="dr-date">{formatShortDate(sDate)}</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </SectionCard>

          <SectionCard
            title="Committees"
            meta={`${count(summary.counts.committees)} ${summary.counts.committees === 1 ? 'referral' : 'referrals'}`}
            footerLabel={commsSecId && summary.counts.committees > summary.committees.length ? `Browse all ${count(summary.counts.committees)} committees` : undefined}
            onFooterClick={commsSecId ? () => onSelect(commsSecId) : undefined}
          >
            {summary.committees.length === 0 ? (
              <p className="dr-empty">No committee referrals recorded.</p>
            ) : (
              <ul className="dr-list">
                {summary.committees.map(([code, name, ch, isSub], idx) => {
                  const route =
                    code && commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: code }]) : undefined;
                  const href = route?.kind === 'profile' ? route.href : undefined;
                  return (
                    <li key={code || idx}>
                      <div className="dr-item-top">
                        <span className="dr-item-title">
                          {href ? (
                            <ProfileLink href={href} onNavigate={onNavigate}>
                              {name}
                            </ProfileLink>
                          ) : (
                            name
                          )}
                        </span>
                        {ch && <span className="dr-tag">{ch}</span>}
                        {isSub && <span className="dr-tag">Subcommittee</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          <SectionCard
            title="Text versions"
            meta={`${count(summary.counts.versions)} published ${summary.counts.versions === 1 ? 'version' : 'versions'}`}
            footerLabel={
              sectionsSecId
                ? 'Browse parsed bill sections'
                : versionsSecId && summary.counts.versions > summary.versions.length
                  ? `Browse all ${count(summary.counts.versions)} versions`
                  : undefined
            }
            onFooterClick={
              sectionsSecId
                ? () => onSelect(sectionsSecId)
                : versionsSecId
                  ? () => onSelect(versionsSecId)
                  : undefined
            }
          >
            {summary.versions.length === 0 ? (
              <p className="dr-empty">No published text versions recorded.</p>
            ) : (
              <ul className="dr-list">
                {summary.versions.map(([label, vDate, vCode], idx) => (
                  <li key={`${vCode}-${idx}`}>
                    <div className="dr-item-top">
                      <span className="dr-item-title">{versionLabel(label, vCode)}</span>
                      <span className="dr-date">{(vDate && formatShortDate(vDate)) || 'Date unavailable'}</span>
                      {vCode && <span className="dr-version-code">{vCode.toUpperCase()}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      ) : (
        <p className="dr-empty" role="status">Loading bill summary…</p>
      )}

      <DashboardEvidence
        table={table}
        keys={'filters' in props.route ? props.route.filters : []}
        detail={detailHref}
        onNavigate={onNavigate}
      />
    </article>
  );
}
