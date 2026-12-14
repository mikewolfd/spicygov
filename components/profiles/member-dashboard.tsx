import { useContext, useMemo, useState } from 'react';
import { ArrowUpRight, BarChart3, Table2 } from 'lucide-react';
import { count, publicationDate, uniqueTables, type Dataset, type Row } from '../../lib/catalog';
import {
  computeTenureYears,
  congressYears,
  formatShortDate,
  partyTone,
  stateName,
  type MemberCongressRollup,
  type MemberSummaryData,
  type PublisherMap,
} from '../../lib/dashboard-summaries';
import { billShortCitation, ordinal } from '../../lib/entity-search';
import { makeHref } from '../../lib/explorer-location';
import { profileLinks } from '../../lib/profile-links';
import { profileRoute } from '../../lib/profile-keys';
import type { ProfileViewProps } from '../../lib/profile-types';
import { metricName, ratingValue, type ScoreData } from '../../lib/scorecard-results';
import {
  CongressFilterBanner,
  CopyChip,
  DashboardBrowsePanel,
  DashboardEvidence,
  FigureBar,
  SectionCard,
  TabBar,
  type FigureItem,
} from './dashboard-chrome';
import { ProfileLink, text } from './record-links';
import { Scores } from './scorecard-results';

function memberLede(row: Row): string {
  const current = row.roster === 'current';
  // The roster names the party as a noun; the lede needs its adjective.
  const party = text(row.current_term_party).replace(/^Democrat$/, 'Democratic');
  const type = text(row.current_term_type);
  const st = stateName(text(row.current_term_state));
  const dist = text(row.current_term_district);
  const role =
    type === 'sen'
      ? current
        ? 'U.S. Senator'
        : 'Former U.S. Senator'
      : type === 'rep'
        ? current
          ? 'U.S. Representative'
          : 'Former U.S. Representative'
        : current
          ? 'Member of Congress'
          : 'Former Member of Congress';
  let place = st;
  if (type === 'rep' && st && dist) {
    if (dist === '0') place = `${st} (at-large)`;
    else {
      const n = Number(dist);
      if (Number.isInteger(n) && n > 0) place = `${st}’s ${ordinal(n)} district`;
    }
  }
  const intro = [party, role, place ? `from ${place}` : ''].filter(Boolean).join(' ');
  const firstStart = text(row.first_term_start);
  const lastEnd = text(row.last_term_end);
  const years = computeTenureYears(firstStart, lastEnd, current);
  const firstYear = firstStart.slice(0, 4);
  const lastYear = lastEnd.slice(0, 4);
  let tenure = '';
  if (current && firstStart) {
    const startFmt = formatShortDate(firstStart);
    tenure = `serving since ${startFmt}${years !== undefined ? ` (${years} ${years === 1 ? 'year' : 'years'})` : ''}`;
  } else if (firstYear && lastYear) {
    tenure = `served ${firstYear}–${lastYear}${years !== undefined ? ` (${years} ${years === 1 ? 'year' : 'years'})` : ''}`;
  }
  return [intro, tenure].filter(Boolean).join(' · ');
}

function findSectionId(props: ProfileViewProps, tableId: string): string | undefined {
  return props.sections.find(s => !s.unavailable && (s.id === tableId || s.table.id === tableId))?.id;
}

function Th({ long, short }: { long: string; short: string }) {
  return (
    <th>
      <span className="dr-wide-only">{long}</span>
      <span className="dr-narrow-only">{short}</span>
    </th>
  );
}

const shortYears = (congress: number) => congressYears(congress).replace(/^\d{2}(\d{2})–\d{2}(\d{2})$/, '$1–$2');
const MOBILE_CONGRESSES = 8;

function CongressRuler({
  congresses,
  selectedCongress,
  onSelectCongress,
}: {
  congresses: MemberCongressRollup[];
  selectedCongress?: number;
  onSelectCongress?: (c?: number) => void;
}) {
  const [asTable, setAsTable] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const newestFirst = useMemo(() => [...congresses].reverse(), [congresses]);
  // A selected Congress is never left hidden behind the "show all" fold.
  const selectedFolded = newestFirst.findIndex(c => c.n === selectedCongress) >= MOBILE_CONGRESSES;
  const mobileRows = showAll || selectedFolded ? newestFirst : newestFirst.slice(0, MOBILE_CONGRESSES);

  const maxBills = Math.max(1, ...congresses.map(c => c.b));
  const maxVotes = Math.max(1, ...congresses.map(c => c.y + c.na + c.nv + c.o));

  // Light factual annotation: note any Congress with >= 15% and >= 25 not-voting records.
  const missedSpikes = useMemo(
    () =>
      congresses
        .map(c => {
          const total = c.y + c.na + c.nv + c.o;
          const pct = total > 0 ? Math.round((c.nv / total) * 100) : 0;
          return { n: c.n, nv: c.nv, total, pct };
        })
        .filter(x => x.nv >= 25 && x.pct >= 15)
        .sort((a, b) => b.pct - a.pct),
    [congresses],
  );

  const toggle = (c: number) => {
    if (!onSelectCongress) return;
    onSelectCongress(selectedCongress === c ? undefined : c);
  };

  return (
    <SectionCard
      fullWidth
      title="Record by Congress"
      meta={
        selectedCongress
          ? `Filtered to the ${ordinal(selectedCongress)} Congress (${congressYears(selectedCongress)}) · click again to show all`
          : 'Click any Congress to filter bills, votes, committees, and scorecards'
      }
      action={
        <button
          type="button"
          className="dr-small-btn"
          aria-pressed={asTable}
          onClick={() => setAsTable(v => !v)}
        >
          {asTable ? <BarChart3 size={14} aria-hidden="true" /> : <Table2 size={14} aria-hidden="true" />}
          {asTable ? 'Show as chart' : 'Show as table'}
        </button>
      }
    >
      {asTable ? (
        <div className="dr-table-wrap">
          <table className="dr-table">
            <thead>
              <tr>
                <th>Congress</th>
                <th className="dr-wide-only">Years</th>
                <Th long="Sponsored" short="Bills" />
                <Th long="Became law" short="Law" />
                <Th long="Recorded votes" short="Votes" />
                <th>Yea</th>
                <th>Nay</th>
                <Th long="Not voting" short="NV" />
              </tr>
            </thead>
            <tbody>
              {newestFirst.map(c => {
                const total = c.y + c.na + c.nv + c.o;
                const active = selectedCongress === c.n;
                return (
                  <tr key={c.n} className={active ? 'is-selected' : undefined}>
                    <td>
                      <button
                        type="button"
                        className="dr-table-pick"
                        aria-pressed={active}
                        onClick={() => toggle(c.n)}
                      >
                        {ordinal(c.n)}
                      </button>
                      <span className="dr-table-yrs dr-narrow-only">{shortYears(c.n)}</span>
                    </td>
                    <td className="dr-wide-only">{congressYears(c.n)}</td>
                    <td>{count(c.b)}</td>
                    <td>{count(c.en)}</td>
                    <td>{count(total)}</td>
                    <td>{count(c.y)}</td>
                    <td>{count(c.na)}</td>
                    <td>{count(c.nv + c.o)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="dr-ruler-legend" aria-hidden="true">
            <span className="dr-leg-item">
              <span className="dr-swatch is-bills" /> Bills sponsored
            </span>
            <span className="dr-leg-item">
              <span className="dr-swatch is-law" /> Became law
            </span>
            <span className="dr-leg-item">
              <span className="dr-swatch is-yea" /> Yea
            </span>
            <span className="dr-leg-item">
              <span className="dr-swatch is-nay" /> Nay
            </span>
            <span className="dr-leg-item">
              <span className="dr-swatch is-nv" /> Not voting / other
            </span>
          </div>

          {/* Narrow screens: one full-width row per Congress, newest first. CSS shows this or the columns. */}
          <div className="dr-cong-rows" role="group" aria-label="Activity by Congress, newest first">
            {mobileRows.map(c => {
              const totalVotes = c.y + c.na + c.nv + c.o;
              const nvOther = c.nv + c.o;
              const selected = selectedCongress === c.n;
              const dimmed = selectedCongress !== undefined && !selected;
              return (
                <button
                  key={c.n}
                  type="button"
                  className={`dr-cong-row${selected ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}`}
                  aria-pressed={selected}
                  aria-label={`${ordinal(c.n)} Congress (${congressYears(c.n)}): ${c.b} bills sponsored${
                    c.en ? `, ${c.en} became law` : ''
                  }; ${totalVotes} recorded votes (${c.y} Yea, ${c.na} Nay, ${nvOther} Not voting or other)`}
                  onClick={() => toggle(c.n)}
                >
                  <span className="dr-cong-row-label">
                    <span className="dr-cong-ord">{ordinal(c.n)}</span>
                    <span className="dr-cong-yrs">{shortYears(c.n)}</span>
                  </span>
                  <span className="dr-cong-row-bars" aria-hidden="true">
                    <span className="dr-hbar-line">
                      <span className="dr-hbar-track">
                        {c.b > 0 && (
                          <span className="dr-hbar is-bills" style={{ width: `${Math.max(2, (c.b / maxBills) * 100)}%` }}>
                            {c.en > 0 && <span className="dr-hbar-law" style={{ width: `${(c.en / c.b) * 100}%` }} />}
                          </span>
                        )}
                      </span>
                      <span className="dr-hbar-num">
                        {count(c.b)}
                        {c.en > 0 && <span className="dr-cong-law"> · {c.en} law{c.en === 1 ? '' : 's'}</span>}
                      </span>
                    </span>
                    <span className="dr-hbar-line">
                      <span className="dr-hbar-track">
                        {totalVotes > 0 && (
                          <span className="dr-hbar" style={{ width: `${Math.max(2, (totalVotes / maxVotes) * 100)}%` }}>
                            {c.y > 0 && <span className="dr-vote-seg is-yea" style={{ flexGrow: c.y }} />}
                            {c.na > 0 && <span className="dr-vote-seg is-nay" style={{ flexGrow: c.na }} />}
                            {nvOther > 0 && <span className="dr-vote-seg is-nv" style={{ flexGrow: nvOther }} />}
                          </span>
                        )}
                      </span>
                      <span className="dr-hbar-num">{count(totalVotes)}</span>
                    </span>
                  </span>
                </button>
              );
            })}
            {mobileRows.length < newestFirst.length && (
              <button type="button" className="dr-small-btn dr-cong-more" onClick={() => setShowAll(true)}>
                Show all {newestFirst.length} Congresses
              </button>
            )}
          </div>

          <div className="dr-ruler-scroll">
            <div className="dr-ruler-cols" role="group" aria-label="Activity by Congress">
              {congresses.map(c => {
                const totalVotes = c.y + c.na + c.nv + c.o;
                const nvOther = c.nv + c.o;
                const billPx = c.b > 0 ? Math.max(4, Math.round((c.b / maxBills) * 44)) : 0;
                const enPx = c.en > 0 && c.b > 0 ? Math.max(3, Math.round((c.en / c.b) * billPx)) : 0;
                const votePx = totalVotes > 0 ? Math.max(4, Math.round((totalVotes / maxVotes) * 44)) : 0;
                const yeaPct = totalVotes > 0 ? (c.y / totalVotes) * 100 : 0;
                const nayPct = totalVotes > 0 ? (c.na / totalVotes) * 100 : 0;
                const nvPct = totalVotes > 0 ? (nvOther / totalVotes) * 100 : 0;
                const selected = selectedCongress === c.n;
                const dimmed = selectedCongress !== undefined && !selected;
                const yearsShort = shortYears(c.n);
                const aria = `${ordinal(c.n)} Congress (${congressYears(c.n)}): ${c.b} bills sponsored${
                  c.en ? `, ${c.en} became law` : ''
                }; ${totalVotes} recorded votes (${c.y} Yea, ${c.na} Nay, ${nvOther} Not voting or other)`;

                return (
                  <button
                    key={c.n}
                    type="button"
                    className={`dr-cong-col${selected ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}`}
                    aria-pressed={selected}
                    aria-label={aria}
                    onClick={() => toggle(c.n)}
                  >
                    <div className="dr-bar-track" aria-hidden="true">
                      <span className="dr-bar-num">{c.b}</span>
                      <div
                        className={`dr-bill-bar${c.b === 0 ? ' is-zero' : ''}`}
                        style={c.b > 0 ? { height: `${billPx}px` } : undefined}
                      >
                        {enPx > 0 && <span className="dr-bill-enacted" style={{ height: `${enPx}px` }} />}
                      </div>
                    </div>

                    <div className="dr-bar-track" aria-hidden="true">
                      <span className="dr-bar-num">{count(totalVotes)}</span>
                      <div
                        className="dr-vote-stack"
                        style={{ height: totalVotes > 0 ? `${votePx}px` : '2px' }}
                      >
                        {yeaPct > 0 && <span className="dr-vote-seg is-yea" style={{ height: `${yeaPct}%` }} />}
                        {nayPct > 0 && <span className="dr-vote-seg is-nay" style={{ height: `${nayPct}%` }} />}
                        {nvPct > 0 && <span className="dr-vote-seg is-nv" style={{ height: `${nvPct}%` }} />}
                      </div>
                    </div>

                    <div className="dr-cong-label">
                      <span className="dr-cong-ord">{ordinal(c.n)}</span>
                      <span className="dr-cong-yrs">{yearsShort}</span>
                      {c.en > 0 && <span className="dr-cong-law">{c.en} law{c.en === 1 ? '' : 's'}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {missedSpikes.length > 0 && (
        <p className="dr-factual-note">
          <strong>Attendance note:</strong> Higher not-voting share in{' '}
          {missedSpikes
            .slice(0, 2)
            .map(s => `the ${ordinal(s.n)} Congress (${count(s.nv)} of ${count(s.total)} recorded votes, ${s.pct}%)`)
            .join(' and ')}
          .
        </p>
      )}
    </SectionCard>
  );
}

function formatRatingEntry(card: unknown, r: Row): { label: string; value: string; sub?: string } {
  const value = ratingValue(r.value, r.unit);
  const status = text(r.status);
  const metric = text(r.metric_id);
  const annual = card === 'ila:api-details' && /^(?:allScores|scores):202[2-5]:/.test(metric);
  const unavailable = annual && status === '1';
  const name = metricName(r.name) || 'Score';
  const period = text(r.period);
  const label = period && period !== name ? `${name} · ${period}` : name;
  return {
    label,
    value: unavailable ? 'N/A' : value || '—',
    sub: text(r.rank) ? `Rank ${text(r.rank)}` : undefined,
  };
}

/** The loaded, verified ratings are the one count every scorecard figure shows. */
function verifiedRatings(scores: ScoreData | 'loading' | undefined): number | undefined {
  return scores && scores !== 'loading' ? scores.rows.length : undefined;
}

function MemberScorecardsCard({
  props,
  publishers,
  selectedCongress,
  onClearCongress,
  compact,
  onBrowseAll,
}: {
  props: ProfileViewProps;
  publishers?: PublisherMap;
  selectedCongress?: number;
  onClearCongress?: () => void;
  compact?: boolean;
  onBrowseAll?: () => void;
}) {
  const scores = useContext(Scores);
  const [filterText, setFilterText] = useState('');
  const [sortBy, setSortBy] = useState<'congress' | 'publisher'>('congress');

  const scoreTable = uniqueTables(props.collection.tables).get('scorecard_member_links');
  const scorePublished = scoreTable?.published ? publicationDate(scoreTable.published) : '';

  const rows = useMemo(() => {
    if (!scores || scores === 'loading' || scores.kind !== 'members') return [];
    const q = filterText.trim().toLowerCase();
    return scores.rows
      .filter(r => {
        if (selectedCongress && r.congress !== selectedCongress) return false;
        if (!q) return true;
        return (
          text(r.publisher).toLowerCase().includes(q) ||
          text(r.edition).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'publisher') {
          return (
            text(a.publisher).localeCompare(text(b.publisher), 'en') ||
            ((b.congress as number | null) ?? 0) - ((a.congress as number | null) ?? 0)
          );
        }
        return (
          ((b.congress as number | null) ?? 0) - ((a.congress as number | null) ?? 0) ||
          text(a.publisher).localeCompare(text(b.publisher), 'en')
        );
      });
  }, [scores, selectedCongress, filterText, sortBy]);

  const totalVerified = verifiedRatings(scores);
  const visible = compact ? rows.slice(0, 8) : rows;
  const linksHelper = scoreTable ? profileLinks(props.collection, scoreTable) : undefined;

  return (
    <SectionCard
      fullWidth
      title="Advocacy scorecards"
      meta={
        <>
          {totalVerified !== undefined ? `${count(totalVerified)} verified ratings` : 'Independent organization ratings'}
          {scorePublished ? ` · Matched ${scorePublished}` : ''}
        </>
      }
      footerLabel={
        compact && rows.length > visible.length && onBrowseAll
          ? `View all ${count(rows.length)} verified ratings`
          : undefined
      }
      onFooterClick={onBrowseAll}
    >
      <p className="dr-score-caveat">
        Each organization chooses its own bills, votes, and scoring scale. Scores are listed separately by publisher and should not be compared across groups.
      </p>

      {selectedCongress && onClearCongress && (
        <CongressFilterBanner
          congress={selectedCongress}
          scopeNote={`Showing ${count(rows.length)} verified ${rows.length === 1 ? 'rating' : 'ratings'} from the ${ordinal(selectedCongress)} Congress.`}
          onClear={onClearCongress}
        />
      )}

      {scores === 'loading' ? (
        <p className="dr-empty" role="status">Loading verified scorecard ratings…</p>
      ) : !scores || scores.rows.length === 0 ? (
        <p className="dr-empty">No verified advocacy scorecard ratings are matched to this member in the current publication.</p>
      ) : (
        <>
          <div className="dr-score-controls">
            <input
              type="search"
              className="dr-score-input"
              placeholder="Filter by organization or edition…"
              aria-label="Filter scorecards by organization"
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
            />
            <select
              className="dr-score-select"
              aria-label="Sort scorecards"
              value={sortBy}
              onChange={e => setSortBy(e.target.value as 'congress' | 'publisher')}
            >
              <option value="congress">Newest Congress first</option>
              <option value="publisher">Organization A–Z</option>
            </select>
          </div>

          {visible.length === 0 ? (
            <p className="dr-empty">No verified ratings match this filter.</p>
          ) : (
            <ul className="dr-list">
              {visible.map(r => {
                const pubName = text(r.publisher) || 'Published scorecard';
                const pubInfo = publishers?.[pubName.toLowerCase()];
                const edition = text(r.edition);
                const cong = typeof r.congress === 'number' && r.congress > 0 ? r.congress : undefined;
                const allRatings = Array.isArray(r.ratings) ? (r.ratings as Row[]) : [];
                const primary = allRatings.filter(x => x.primary === true);
                const shownRatings = primary.length
                  ? [
                      ...primary,
                      ...allRatings
                        .filter(x => !primary.includes(x) && /life ?time|career|cumulative/i.test(text(x.name) + ' ' + text(x.period)))
                        .slice(0, 1),
                    ]
                  : allRatings.slice(0, 2);
                const extraCount = Math.max(0, allRatings.length - shownRatings.length);

                const memberLinkRow: Row = {
                  scorecard_id: r.scorecard_id,
                  publisher_member_key: r.publisher_member_key,
                  bioguide_id: props.row?.bioguide_id,
                  resolution_status: 'resolved',
                };
                const destRoute = linksHelper?.field(memberLinkRow, 'publisher_member_key');
                const memberCardHref =
                  destRoute && destRoute.kind === 'profile' && destRoute.id === 'scorecard_members'
                    ? destRoute.href
                    : undefined;
                const evidenceRoute = scoreTable
                  ? profileRoute(scoreTable, [
                      { column: 'scorecard_id', value: text(r.scorecard_id) },
                      { column: 'publisher_member_key', value: text(r.publisher_member_key) },
                    ])
                  : undefined;
                const evidenceHref = evidenceRoute?.kind === 'profile' ? evidenceRoute.href : undefined;

                return (
                  <li key={`${text(r.scorecard_id)}:${text(r.publisher_member_key)}`}>
                    <div className="dr-score-row">
                      <div>
                        <div className="dr-score-pub">
                          <span className="dr-score-org">
                            {memberCardHref ? (
                              <ProfileLink href={memberCardHref} onNavigate={props.onNavigate}>
                                {pubName}
                              </ProfileLink>
                            ) : (
                              pubName
                            )}
                          </span>
                          {pubInfo?.url && (
                            <a
                              href={pubInfo.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="dr-score-ext"
                            >
                              Publisher site <ArrowUpRight size={12} aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        <p className="dr-score-edition">
                          {edition}
                          {cong ? ` · ${ordinal(cong)} Congress (${congressYears(cong)})` : ''}
                        </p>
                      </div>

                      <div className="dr-score-values">
                        {shownRatings.length > 0 ? (
                          shownRatings.map((rt, idx) => {
                            const fmt = formatRatingEntry(r.scorecard_id, rt);
                            return (
                              <div key={text(rt.metric_id) || idx} className={`dr-score-box${idx === 0 ? ' is-primary' : ''}`}>
                                <span className="dr-score-num">{fmt.value}</span>
                                <span className="dr-score-lbl">{fmt.label}</span>
                                {fmt.sub && <span className="dr-score-lbl">{fmt.sub}</span>}
                              </div>
                            );
                          })
                        ) : (
                          <div className="dr-score-box">
                            <span className="dr-score-num">Listed</span>
                            <span className="dr-score-lbl">No numeric score</span>
                          </div>
                        )}
                      </div>

                      <div className="dr-score-foot">
                        {text(r.basis) && <span>{text(r.basis)}</span>}
                        {extraCount > 0 && memberCardHref && (
                          <ProfileLink href={memberCardHref} onNavigate={props.onNavigate}>
                            +{extraCount} more {extraCount === 1 ? 'score' : 'scores'}
                          </ProfileLink>
                        )}
                        {evidenceHref && (
                          <ProfileLink href={evidenceHref} onNavigate={props.onNavigate}>
                            View match evidence
                          </ProfileLink>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </SectionCard>
  );
}

export function MemberDashboard(props: ProfileViewProps & { row: Row; table: Dataset }) {
  const { row, table, collection, onNavigate, onSelect, selectedCongress, onSelectCongress } = props;
  const [enactedOnly, setEnactedOnly] = useState(false);
  const verified = verifiedRatings(useContext(Scores));

  const summary: MemberSummaryData | undefined =
    props.dashboardSummary?.kind === 'members' ? props.dashboardSummary.data : undefined;
  const publishers: PublisherMap | undefined =
    props.dashboardSummary?.kind === 'members' ? props.dashboardSummary.publishers : undefined;

  const tables = useMemo(() => uniqueTables(collection.tables), [collection.tables]);
  const billsTable = tables.get('congress_bills');
  const votesTable = tables.get('roll_call_votes');
  const commsTable = tables.get('committees');

  const current = row.roster === 'current';
  const bioguide = text(row.bioguide_id);
  const fullName =
    text(row.name_official_full) ||
    [row.name_first, row.name_middle, row.name_last, row.name_suffix].map(text).filter(Boolean).join(' ') ||
    bioguide;
  const party = text(row.current_term_party);
  const fecIds = Array.isArray(row.fec_ids) ? row.fec_ids.filter(id => typeof id === 'string' && id.trim()) : [];

  const billsSecId = findSectionId(props, 'congress_bills');
  const votesSecId = findSectionId(props, 'member_votes');
  const cosponSecId = findSectionId(props, 'bill_cosponsors');
  const amendSecId = findSectionId(props, 'amendments');
  const scoreSecId = findSectionId(props, 'scorecard_member_links');
  const commSecId = findSectionId(props, 'committee_assignments');
  const termSecId = findSectionId(props, 'member_terms');

  const activeCong = useMemo(
    () => (selectedCongress ? summary?.congresses.find(c => c.n === selectedCongress) : undefined),
    [summary, selectedCongress],
  );

  // KPI Figure Bar (every tile navigates to its real section!)
  const figures: FigureItem[] = useMemo(() => {
    const pre = props.previews;
    const billsCount = activeCong ? activeCong.b : summary?.counts.bills ?? pre?.congress_bills?.count;
    const enactedCount = activeCong ? activeCong.en : summary?.counts.enacted;
    const votesCount = activeCong
      ? activeCong.y + activeCong.na + activeCong.nv + activeCong.o
      : summary?.counts.votes ?? pre?.member_votes?.count;
    const cosponCount = summary?.counts.cosponsored ?? pre?.bill_cosponsors?.count;
    const amendCount = summary?.counts.amendments ?? pre?.amendments?.count;
    const scoreCount = verified ?? summary?.counts.scorecards;

    const list: FigureItem[] = [];
    if (billsCount !== undefined) {
      list.push({
        id: 'bills',
        label: activeCong ? `Bills (${ordinal(activeCong.n)})` : 'Bills sponsored',
        value: billsCount,
        sub: enactedCount ? `${count(enactedCount)} became law` : undefined,
        sectionId: billsSecId,
        active: Boolean(billsSecId && props.page?.id === billsSecId),
      });
    }
    if (votesCount !== undefined) {
      list.push({
        id: 'votes',
        label: activeCong ? `Recorded votes (${ordinal(activeCong.n)})` : 'Recorded votes',
        value: votesCount,
        sectionId: votesSecId,
        active: Boolean(votesSecId && props.page?.id === votesSecId),
      });
    }
    if (cosponCount !== undefined) {
      list.push({
        id: 'cosponsored',
        label: 'Bills cosponsored',
        value: cosponCount,
        sectionId: cosponSecId,
        active: Boolean(cosponSecId && props.page?.id === cosponSecId),
      });
    }
    if (amendCount !== undefined && amendCount > 0) {
      list.push({
        id: 'amendments',
        label: 'Amendments',
        value: amendCount,
        sectionId: amendSecId,
        active: Boolean(amendSecId && props.page?.id === amendSecId),
      });
    }
    if (scoreCount !== undefined && scoreCount > 0) {
      list.push({
        id: 'scorecards',
        label: 'Advocacy scorecards',
        value: scoreCount,
        sub: verified !== undefined ? 'verified ratings' : undefined,
        sectionId: scoreSecId,
        active: Boolean(scoreSecId && props.page?.id === scoreSecId),
      });
    }
    return list;
  }, [activeCong, summary, verified, props.previews, props.page?.id, billsSecId, votesSecId, cosponSecId, amendSecId, scoreSecId]);

  // Filtered sponsored bills & votes for Overview
  const visibleBills = useMemo(() => {
    if (!summary) return [];
    let items = summary.bills;
    if (selectedCongress) items = items.filter(b => b.c === selectedCongress);
    if (enactedOnly) items = items.filter(b => b.law);
    return items.slice(0, 6);
  }, [summary, selectedCongress, enactedOnly]);

  const visibleVotes = useMemo(() => {
    if (!summary) return [];
    const items = selectedCongress ? summary.votes.filter(v => v.c === selectedCongress) : summary.votes;
    return items.slice(0, 6);
  }, [summary, selectedCongress]);

  const commEntries = useMemo(() => {
    if (!summary) return { cong: undefined as number | undefined, full: [] as MemberSummaryData['committees'][string], subs: [] as MemberSummaryData['committees'][string] };
    const availableCongs = Object.keys(summary.committees)
      .map(Number)
      .filter(Number.isFinite)
      .sort((a, b) => b - a);
    const chosen = selectedCongress && summary.committees[String(selectedCongress)]
      ? selectedCongress
      : availableCongs[0];
    const list = chosen ? summary.committees[String(chosen)] ?? [] : [];
    return {
      cong: chosen,
      full: list.filter(c => !c.sub),
      subs: list.filter(c => c.sub),
    };
  }, [summary, selectedCongress]);

  const tabCounts: Record<string, number | undefined> = summary
    ? {
        congress_bills: summary.counts.bills,
        member_votes: summary.counts.votes,
        bill_cosponsors: summary.counts.cosponsored,
        amendments: summary.counts.amendments,
        scorecard_member_links: verified ?? summary.counts.scorecards,
      }
    : {};

  const activeSection = props.sections.find(s => s.id === props.page?.id);
  const isScoreTab = Boolean(activeSection && activeSection.table.id === 'scorecard_member_links');
  const detailHref = makeHref({
    id: table.id,
    view: 'records',
    cursor: 0,
    detail: true,
    filters: 'filters' in props.route ? props.route.filters : [],
  });

  // Full-history lists ignore the Congress filter; their buttons say so.
  const allScope = selectedCongress ? ' (all Congresses)' : '';
  const maxAreaCount = summary?.areas.length ? Math.max(1, ...summary.areas.map(([, n]) => n)) : 1;

  return (
    <article className="dr-dash">
      <header className="dr-head">
        <div className="dr-eyebrow-row">
          <span className={`dr-status-pill${current ? ' is-live' : ''}`}>
            <span className="dr-status-dot" aria-hidden="true" />
            {current ? 'Currently serving' : 'Former member'}
          </span>
          {party && <span className={`dr-party-pill is-${partyTone(party)}`}>{party}</span>}
          {text(row.current_term_state) && <span className="dr-tag">{stateName(text(row.current_term_state))}</span>}
        </div>

        <h1>{fullName}</h1>
        <p className="dr-lede">{memberLede(row)}</p>

        <div className="dr-meta-row">
          {bioguide && <CopyChip label="Bioguide" value={bioguide} />}
          {fecIds.map(id => {
            const candidate = props.sections.find(
              s =>
                !s.unavailable &&
                s.table.id === 'fec_candidate_history' &&
                s.filters.length === 1 &&
                s.filters[0].column === 'candidate_id' &&
                s.filters[0].value === id,
            );
            const link = candidate && profileRoute(candidate.table, candidate.filters, 'collection');
            return link?.kind === 'collection' ? (
              <ProfileLink key={id} href={link.href} onNavigate={onNavigate} className="dr-meta-link">
                FEC {id}
              </ProfileLink>
            ) : (
              <CopyChip key={id} label="FEC" value={id} />
            );
          })}
        </div>
      </header>

      <FigureBar items={figures} onSelect={onSelect} />

      <TabBar
        sections={props.sections}
        activeId={props.page?.id}
        primaryIds={[
          'congress_bills',
          'member_votes',
          'bill_cosponsors',
          'amendments',
          'scorecard_member_links',
          'committee_assignments',
          'member_terms',
        ]}
        counts={tabCounts}
        onSelect={onSelect}
      />

      {isScoreTab ? (
        <div className="dr-browse-panel">
          <div className="dr-browse-top">
            <button type="button" className="dr-back-btn" onClick={() => onSelect('')}>
              ← Back to overview
            </button>
          </div>
          <MemberScorecardsCard
            props={props}
            publishers={publishers}
            selectedCongress={selectedCongress}
            onClearCongress={() => onSelectCongress?.(undefined)}
          />
        </div>
      ) : props.page ? (
        <DashboardBrowsePanel {...props} />
      ) : (
        <>
          {selectedCongress && onSelectCongress && (
            <CongressFilterBanner
              congress={selectedCongress}
              scopeNote="Showing bills, votes, committees, and scorecards for this Congress."
              onClear={() => onSelectCongress(undefined)}
            />
          )}

          {summary ? (
            <div className="dr-grid">
              {summary.congresses.length > 0 && (
                <CongressRuler
                  congresses={summary.congresses}
                  selectedCongress={selectedCongress}
                  onSelectCongress={onSelectCongress}
                />
              )}

              <SectionCard
                title={selectedCongress ? `Sponsored bills (${ordinal(selectedCongress)})` : 'Recent sponsored bills'}
                meta={
                  activeCong
                    ? `${count(activeCong.b)} sponsored${activeCong.en ? ` · ${count(activeCong.en)} became law` : ''}`
                    : `${count(summary.counts.bills)} total${summary.counts.enacted ? ` · ${count(summary.counts.enacted)} became law` : ''}`
                }
                action={
                  (activeCong ? activeCong.en : summary.counts.enacted) > 0 ? (
                    <button
                      type="button"
                      className="dr-small-btn"
                      aria-pressed={enactedOnly}
                      onClick={() => setEnactedOnly(v => !v)}
                    >
                      Became law ({activeCong ? activeCong.en : summary.counts.enacted})
                    </button>
                  ) : undefined
                }
                footerLabel={billsSecId && summary.counts.bills > visibleBills.length ? `Browse all ${count(summary.counts.bills)} sponsored bills${allScope}` : undefined}
                onFooterClick={billsSecId ? () => onSelect(billsSecId) : undefined}
              >
                {visibleBills.length === 0 ? (
                  <p className="dr-empty">
                    {enactedOnly
                      ? 'No enacted bills in this selection.'
                      : 'No sponsored bills recorded for this selection.'}
                  </p>
                ) : (
                  <ul className="dr-list">
                    {visibleBills.map(b => {
                      const cite = billShortCitation(b.id);
                      const route = billsTable ? profileRoute(billsTable, [{ column: 'bill_id', value: b.id }]) : undefined;
                      const href = route?.kind === 'profile' ? route.href : undefined;
                      return (
                        <li key={b.id}>
                          <div className="dr-item-top">
                            <span className="dr-cite">{cite ? cite.short : b.id}</span>
                            {b.c > 0 && <span className="dr-date">{ordinal(b.c)}</span>}
                            {b.d && <span className="dr-date">{formatShortDate(b.d)}</span>}
                            {b.law && <span className="dr-law-badge">Became law</span>}
                            {b.a && <span className="dr-tag">{b.a}</span>}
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
                          {b.l && <p className="dr-item-sub">{b.l}</p>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </SectionCard>

              <SectionCard
                title={selectedCongress ? `Recorded votes (${ordinal(selectedCongress)})` : 'Recent recorded votes'}
                meta={
                  activeCong
                    ? `${count(activeCong.y + activeCong.na + activeCong.nv + activeCong.o)} recorded votes · newest first`
                    : `${count(summary.counts.votes)} recorded votes · newest first`
                }
                footerLabel={votesSecId && summary.counts.votes > visibleVotes.length ? `Browse all ${count(summary.counts.votes)} recorded votes${allScope}` : undefined}
                onFooterClick={votesSecId ? () => onSelect(votesSecId) : undefined}
              >
                {visibleVotes.length === 0 ? (
                  <p className="dr-empty">No recorded roll-call votes for this selection.</p>
                ) : (
                  <ul className="dr-list">
                    {visibleVotes.map(v => {
                      const posTone = v.pn === 'yea' ? 'yea' : v.pn === 'nay' ? 'nay' : 'nv';
                      const route = votesTable ? profileRoute(votesTable, [{ column: 'vote_id', value: v.id }]) : undefined;
                      const href = route?.kind === 'profile' ? route.href : undefined;
                      const billRoute =
                        v.bid && billsTable ? profileRoute(billsTable, [{ column: 'bill_id', value: v.bid }]) : undefined;
                      const billHref = billRoute?.kind === 'profile' ? billRoute.href : undefined;
                      const totalCast = (v.y ?? 0) + (v.n ?? 0);
                      return (
                        <li key={v.id}>
                          <div className="dr-item-top">
                            <span className={`dr-vote-pill is-${posTone}`}>{v.p || v.pn}</span>
                            {v.d && <span className="dr-date">{formatShortDate(v.d)}</span>}
                            {v.rn && (
                              <span className="dr-date">
                                {v.ch} roll #{v.rn}
                              </span>
                            )}
                            {v.bid && (
                              billHref ? (
                                <ProfileLink href={billHref} onNavigate={onNavigate} className="dr-cite">
                                  {billShortCitation(v.bid)?.short ?? v.bid}
                                </ProfileLink>
                              ) : (
                                <span className="dr-cite">{billShortCitation(v.bid)?.short ?? v.bid}</span>
                              )
                            )}
                          </div>
                          <span className="dr-item-title">
                            {href ? (
                              <ProfileLink href={href} onNavigate={onNavigate}>
                                {v.t || `Roll call #${v.rn}`}
                              </ProfileLink>
                            ) : (
                              v.t || `Roll call #${v.rn}`
                            )}
                          </span>
                          {(totalCast > 0 || v.res) && (
                            <div className="dr-tally">
                              {totalCast > 0 && (
                                <>
                                  <span className="dr-tally-bar" aria-hidden="true">
                                    <span className="dr-tally-yea" style={{ width: `${((v.y ?? 0) / totalCast) * 100}%` }} />
                                    <span className="dr-tally-nay" style={{ width: `${((v.n ?? 0) / totalCast) * 100}%` }} />
                                  </span>
                                  <span>
                                    {v.y}–{v.n}
                                  </span>
                                </>
                              )}
                              {v.res && <span>· {v.res}</span>}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </SectionCard>

              <SectionCard
                title="Committee assignments"
                meta={commEntries.cong ? `${ordinal(commEntries.cong)} Congress (${congressYears(commEntries.cong)})` : 'Published assignments'}
                footerLabel={commSecId ? `Browse full assignment history${allScope}` : undefined}
                onFooterClick={commSecId ? () => onSelect(commSecId) : undefined}
              >
                {commEntries.full.length === 0 && commEntries.subs.length === 0 ? (
                  <p className="dr-empty">No committee assignments recorded in recent Congresses.</p>
                ) : (
                  <>
                    <ul className="dr-list">
                      {commEntries.full.map((c, idx) => {
                        const route =
                          c.id && commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: c.id }]) : undefined;
                        const href = route?.kind === 'profile' ? route.href : undefined;
                        return (
                          <li key={c.id || idx}>
                            <div className="dr-item-top">
                              <span className="dr-item-title">
                                {href ? (
                                  <ProfileLink href={href} onNavigate={onNavigate}>
                                    {c.n}
                                  </ProfileLink>
                                ) : (
                                  c.n
                                )}
                              </span>
                              {c.r && <span className="dr-comm-role">{c.r}</span>}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {commEntries.subs.length > 0 && (
                      <details className="dr-sub-details">
                        <summary>Subcommittees ({commEntries.subs.length})</summary>
                        <ul className="dr-list">
                          {commEntries.subs.map((c, idx) => {
                            const route =
                              c.id && commsTable ? profileRoute(commsTable, [{ column: 'system_code', value: c.id }]) : undefined;
                            const href = route?.kind === 'profile' ? route.href : undefined;
                            return (
                              <li key={c.id || idx}>
                                <div className="dr-item-top">
                                  <span>
                                    {href ? (
                                      <ProfileLink href={href} onNavigate={onNavigate}>
                                        {c.n}
                                      </ProfileLink>
                                    ) : (
                                      c.n
                                    )}
                                  </span>
                                  {c.r && <span className="dr-comm-role">{c.r}</span>}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </SectionCard>

              <SectionCard
                title="Top policy areas"
                meta={`Across ${count(summary.counts.bills)} sponsored bills`}
                footerLabel={termSecId ? 'View service history' : undefined}
                onFooterClick={termSecId ? () => onSelect(termSecId) : undefined}
              >
                {summary.areas.length === 0 ? (
                  <p className="dr-empty">No policy areas recorded on sponsored bills.</p>
                ) : (
                  <div className="dr-areas">
                    {summary.areas.slice(0, 8).map(([area, n]) => (
                      <div key={area} className="dr-area-row">
                        <span className="dr-area-name">{area}</span>
                        <span className="dr-area-val">{count(n)}</span>
                        <div className="dr-area-track" aria-hidden="true">
                          <div className="dr-area-fill" style={{ width: `${(n / maxAreaCount) * 100}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>

              {summary.counts.scorecards > 0 && (
                <MemberScorecardsCard
                  props={props}
                  publishers={publishers}
                  selectedCongress={selectedCongress}
                  onClearCongress={() => onSelectCongress?.(undefined)}
                  compact
                  onBrowseAll={scoreSecId ? () => onSelect(scoreSecId) : undefined}
                />
              )}
            </div>
          ) : (
            <p className="dr-empty" role="status">Loading member summary…</p>
          )}
        </>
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
