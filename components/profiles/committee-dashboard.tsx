import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { count, publicationDate, uniqueTables, type Dataset, type Row } from '../../lib/catalog';
import {
  congressYears,
  formatShortDate,
  partyAbbr,
  partyTone,
  type CommitteeSummaryData,
} from '../../lib/dashboard-summaries';
import { billShortCitation, ordinal } from '../../lib/entity-search';
import { makeHref } from '../../lib/explorer-location';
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
import { ProfileLink, text } from './record-links';

function findSectionId(props: ProfileViewProps, tableId: string): string | undefined {
  return props.sections.find(s => !s.unavailable && (s.id === tableId || s.table.id === tableId))?.id;
}

export function CommitteeDashboard(props: ProfileViewProps & { row: Row; table: Dataset }) {
  const { row, table, collection, onNavigate, onSelect } = props;
  const summary: CommitteeSummaryData | undefined =
    props.dashboardSummary?.kind === 'committees' ? props.dashboardSummary.data : undefined;

  const tables = useMemo(() => uniqueTables(collection.tables), [collection.tables]);
  const membersTable = tables.get('members');
  const billsTable = tables.get('congress_bills');
  const commsTable = tables.get('committees');

  const code = text(row.system_code);
  const name = text(row.name) || code;
  const chamber = text(row.chamber);
  const isCurrent = row.is_current === true;
  const isSub = row.is_subcommittee === true;
  const parentName = text(row.parent_name);
  const parentCode = text(row.parent_system_code);
  const parentRoute =
    parentCode && commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: parentCode }]) : undefined;
  const parentHref = parentRoute?.kind === 'profile' ? parentRoute.href : undefined;

  const displayName =
    !isSub && chamber && !name.toLowerCase().includes(chamber.toLowerCase()) ? `${chamber} ${name}` : name;

  const assignSecId =
    props.sections.find(s => !s.unavailable && s.table.id === 'committee_assignments' && s.label === 'Committee assignments')?.id ??
    findSectionId(props, 'committee_assignments');
  const billsSecId = findSectionId(props, 'bill_committees');
  const meetingsSecId = findSectionId(props, 'committee_meetings') ?? findSectionId(props, 'meeting_committees');
  const reportsSecId = findSectionId(props, 'house_activity_reports');

  const currentSubs = useMemo(() => summary?.subcommittees.filter(s => s.cur) ?? [], [summary]);
  const historicalSubs = useMemo(() => summary?.subcommittees.filter(s => !s.cur) ?? [], [summary]);

  const figures: FigureItem[] = useMemo(() => {
    const pre = props.previews;
    const list: FigureItem[] = [];
    const memCount = summary?.counts.members;
    const refCount = summary?.counts.referrals ?? pre?.bill_committees?.count;

    if (memCount !== undefined && memCount > 0) {
      list.push({
        id: 'members',
        label: summary?.rosterCongress ? `Members (${ordinal(summary.rosterCongress)})` : 'Roster members',
        value: memCount,
        sectionId: assignSecId,
        active: Boolean(assignSecId && props.page?.id === assignSecId),
      });
    }
    if (summary && summary.subcommittees.length > 0) {
      list.push({
        id: 'subcommittees',
        label: currentSubs.length > 0 ? 'Current subcommittees' : 'Subcommittees',
        value: currentSubs.length > 0 ? currentSubs.length : summary.subcommittees.length,
        sub: historicalSubs.length > 0 && currentSubs.length > 0 ? `+${historicalSubs.length} historical` : undefined,
        onClick: () => {
          if (props.page) onSelect('');
          window.setTimeout(() => {
            document.getElementById('dr-subcommittees')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 20);
        },
      });
    }
    if (refCount !== undefined) {
      list.push({
        id: 'referrals',
        label: 'Bill referrals',
        value: refCount,
        sectionId: billsSecId,
        active: Boolean(billsSecId && props.page?.id === billsSecId),
      });
    }
    // Without a count this is not a figure; meetings stay reachable from the tab strip.
    const mCount = meetingsSecId ? pre?.[meetingsSecId]?.count : undefined;
    if (meetingsSecId && typeof mCount === 'number') {
      list.push({
        id: 'meetings',
        label: 'Committee meetings',
        value: mCount,
        sectionId: meetingsSecId,
        active: props.page?.id === meetingsSecId,
      });
    }
    return list;
  }, [summary, currentSubs.length, historicalSubs.length, props.previews, props.page, assignSecId, billsSecId, meetingsSecId, onSelect]);

  const tabCounts: Record<string, number | undefined> = summary
    ? {
        bill_committees: summary.counts.referrals,
      }
    : {};

  const detailHref = makeHref({
    id: table.id,
    view: 'records',
    cursor: 0,
    detail: true,
    filters: 'filters' in props.route ? props.route.filters : [],
  });

  const rosterFreshness = summary?.updated
    ? formatShortDate(summary.updated)
    : table.published
      ? publicationDate(table.published)
      : '';

  return (
    <article className="dr-dash">
      <header className="dr-head">
        <div className="dr-eyebrow-row">
          <span className={`dr-status-pill${isCurrent ? ' is-live' : ''}`}>
            <span className="dr-status-dot" aria-hidden="true" />
            {isCurrent ? 'Current committee' : 'Former committee'}
          </span>
          {chamber && <span className="dr-tag">{chamber}</span>}
          {isSub && <span className="dr-tag">Subcommittee</span>}
        </div>

        <h1>{displayName}</h1>

        <p className="dr-lede">
          {isSub && parentName ? (
            <>
              Subcommittee of{' '}
              {parentHref ? (
                <ProfileLink href={parentHref} onNavigate={onNavigate}>
                  {parentName}
                </ProfileLink>
              ) : (
                parentName
              )}
            </>
          ) : (
            [chamber, text(row.committee_type) ? `${text(row.committee_type)} committee` : 'Congressional committee']
              .filter(Boolean)
              .join(' · ')
          )}
          {summary?.rosterCongress ? ` · Latest published roster: ${ordinal(summary.rosterCongress)} Congress (${congressYears(summary.rosterCongress)})` : ''}
        </p>

        <div className="dr-meta-row">
          {code && <CopyChip label="Code" value={code} />}
          {summary?.web && (
            <a href={summary.web} target="_blank" rel="noopener noreferrer" className="dr-ext-link">
              Official committee site <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      <FigureBar items={figures} onSelect={onSelect} />

      <TabBar
        sections={props.sections}
        activeId={props.page?.id}
        primaryIds={[
          assignSecId ?? 'committee_assignments',
          'bill_committees',
          meetingsSecId ?? 'committee_meetings',
          reportsSecId ?? 'house_activity_reports',
        ]}
        counts={tabCounts}
        onSelect={onSelect}
      />

      {props.page ? (
        <DashboardBrowsePanel {...props} />
      ) : summary ? (
        <>
          {summary.leaders.length > 0 && (
            <div className="dr-leaders" aria-label="Committee leadership">
              {summary.leaders.map((leader, idx) => {
                const route =
                  leader.id && membersTable ? profileRoute(membersTable, [{ column: 'bioguide_id', value: leader.id }]) : undefined;
                const href = route?.kind === 'profile' ? route.href : undefined;
                const ps = [partyAbbr(leader.p), leader.st].filter(Boolean).join('-');
                return (
                  <div key={leader.id || idx} className="dr-leader-card">
                    <div className="dr-leader-role">{leader.r || 'Leadership'}</div>
                    <div className="dr-leader-name">
                      {href ? (
                        <ProfileLink href={href} onNavigate={onNavigate}>
                          {leader.n}
                        </ProfileLink>
                      ) : (
                        leader.n
                      )}
                    </div>
                    {ps && <span className={`dr-ps-badge is-${partyTone(leader.p)}`}>{ps}</span>}
                  </div>
                );
              })}
            </div>
          )}

          <div className="dr-grid">
            {summary.members.length > 0 && (
              <SectionCard
                fullWidth
                title={summary.rosterCongress ? `${ordinal(summary.rosterCongress)} Congress roster` : 'Published roster'}
                meta={
                  <>
                    {count(summary.members.length)} {summary.members.length === 1 ? 'member' : 'members'}
                    {rosterFreshness ? ` · Roster updated ${rosterFreshness}` : ''}
                  </>
                }
                footerLabel={assignSecId ? 'Browse full historical assignments' : undefined}
                onFooterClick={assignSecId ? () => onSelect(assignSecId) : undefined}
              >
                <PartySplitBar parties={summary.parties} total={summary.members.length} />
                <ul className="dr-roster-grid">
                  {summary.members.map((m, idx) => {
                    const route =
                      m.id && membersTable ? profileRoute(membersTable, [{ column: 'bioguide_id', value: m.id }]) : undefined;
                    const href = route?.kind === 'profile' ? route.href : undefined;
                    const ps = [partyAbbr(m.p), m.st].filter(Boolean).join('-');
                    return (
                      <li key={m.id || idx} className="dr-roster-item">
                        <div className="dr-roster-name">
                          {href ? (
                            <ProfileLink href={href} onNavigate={onNavigate}>
                              {m.n}
                            </ProfileLink>
                          ) : (
                            m.n
                          )}
                          {m.r && <span className="dr-roster-role">{m.r}</span>}
                        </div>
                        {ps && <span className={`dr-ps-badge is-${partyTone(m.p)}`}>{ps}</span>}
                      </li>
                    );
                  })}
                </ul>
              </SectionCard>
            )}

            {summary.subcommittees.length > 0 && (
              <SectionCard
                id="dr-subcommittees"
                title="Subcommittees"
                meta={
                  currentSubs.length > 0
                    ? `${currentSubs.length} current${historicalSubs.length > 0 ? ` · ${historicalSubs.length} historical` : ''}`
                    : `${summary.subcommittees.length} recorded`
                }
              >
                {currentSubs.length > 0 ? (
                  <ul className="dr-list">
                    {currentSubs.map(sub => {
                      const route = commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: sub.id }]) : undefined;
                      const href = route?.kind === 'profile' ? route.href : undefined;
                      return (
                        <li key={sub.id}>
                          <div className="dr-item-top">
                            <span className="dr-item-title">
                              {href ? (
                                <ProfileLink href={href} onNavigate={onNavigate}>
                                  {sub.n}
                                </ProfileLink>
                              ) : (
                                sub.n
                              )}
                            </span>
                            <span className="dr-cite">{sub.id}</span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="dr-empty">No current subcommittees listed.</p>
                )}

                {historicalSubs.length > 0 && (
                  <details className="dr-sub-details">
                    <summary>Historical subcommittees ({historicalSubs.length})</summary>
                    <ul className="dr-list">
                      {historicalSubs.map(sub => {
                        const route = commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: sub.id }]) : undefined;
                        const href = route?.kind === 'profile' ? route.href : undefined;
                        return (
                          <li key={sub.id}>
                            <div className="dr-item-top">
                              <span>
                                {href ? (
                                  <ProfileLink href={href} onNavigate={onNavigate}>
                                    {sub.n}
                                  </ProfileLink>
                                ) : (
                                  sub.n
                                )}
                              </span>
                              <span className="dr-cite">{sub.id}</span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                )}
              </SectionCard>
            )}

            <SectionCard
              title="Recent bill referrals"
              meta={`${count(summary.counts.referrals)} referred ${summary.counts.referrals === 1 ? 'bill' : 'bills'}`}
              fullWidth={summary.subcommittees.length === 0}
              footerLabel={billsSecId && summary.counts.referrals > summary.referrals.length ? `Browse all ${count(summary.counts.referrals)} bill referrals` : undefined}
              onFooterClick={billsSecId ? () => onSelect(billsSecId) : undefined}
            >
              {summary.referrals.length === 0 ? (
                <p className="dr-empty">No referred bills recorded for this committee.</p>
              ) : (
                <ul className="dr-list">
                  {summary.referrals.map(b => {
                    const cite = billShortCitation(b.id);
                    const route = billsTable ? profileRoute(billsTable, [{ column: 'bill_id', value: b.id }]) : undefined;
                    const href = route?.kind === 'profile' ? route.href : undefined;
                    return (
                      <li key={b.id}>
                        <div className="dr-item-top">
                          <span className="dr-cite">{cite ? cite.short : b.id}</span>
                          {b.c > 0 && <span className="dr-date">{ordinal(b.c)}</span>}
                          {b.d && <span className="dr-date">{formatShortDate(b.d)}</span>}
                        </div>
                        <span className="dr-item-title">
                          {href ? (
                            <ProfileLink href={href} onNavigate={onNavigate}>
                              {b.t || b.id}
                            </ProfileLink>
                          ) : (
                            b.t || b.id
                          )}
                        </span>
                        {b.sp && <p className="dr-item-sub">Sponsor: {b.sp}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </SectionCard>
          </div>
        </>
      ) : (
        <p className="dr-empty" role="status">Loading committee summary…</p>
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
