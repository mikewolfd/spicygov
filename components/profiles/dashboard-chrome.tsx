import { useContext, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, X } from 'lucide-react';
import { count, publicationDate, tableMetadataMessage, type Dataset, type Filter, type Row } from '../../lib/catalog';
import { partyAbbr, partyTone } from '../../lib/dashboard-summaries';
import { ordinal } from '../../lib/entity-search';
import { makeHref } from '../../lib/explorer-location';
import { validDate } from '../../lib/metadata';
import { dashboardListId } from '../../lib/prepared-lists';
import { isPreparedList } from '../../lib/prepared-tables';
import { displayFilter } from '../../lib/profile-key-rules';
import { profileForRow } from '../../lib/profile-keys';
import type { ProfileSection, ProfileViewProps } from '../../lib/profile-types';
import { requiresCatalogReload } from '../../lib/reader';
import { scoreSections } from '../../lib/scorecard-results';
import { ProfileLink, RecordLink } from './record-links';
import { Scores } from './scorecard-results';

export function CopyChip({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable; ignore silently.
    }
  }
  return (
    <button
      type="button"
      className="dr-chip"
      onClick={copy}
      title={`Copy ${label} ${value}`}
      aria-live="polite"
    >
      <span className="dr-chip-label">{label}</span>
      <code className="dr-chip-val">{value}</code>
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

/**
 * On a narrow screen the panel a tab or figure opens sits below the fold, so the
 * tap would appear to do nothing. Bring the panel under the tab strip and move
 * focus to it, unless its top is already in view. `from` is the control tapped.
 */
export function revealPanel(from: Element) {
  if (typeof window === 'undefined' || window.innerWidth > 900) return;
  const dash = from.closest('.dr-dash');
  // After the click's render commits, the panel is whatever now follows the tab strip.
  requestAnimationFrame(() => {
    const nav = dash?.querySelector<HTMLElement>('.dr-tabs-wrap');
    const panel = nav?.nextElementSibling;
    if (!nav || !(panel instanceof HTMLElement)) return;
    const top = panel.getBoundingClientRect().top;
    const navBottom = nav.getBoundingClientRect().bottom;
    if (top >= navBottom - 1 && top < window.innerHeight * 0.6) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
    panel.focus({ preventScroll: true });
  });
}

export type FigureItem = {
  id: string;
  label: string;
  value: number | string;
  sub?: string;
  sectionId?: string;
  active?: boolean;
  onClick?: () => void;
};

export function FigureBar({ items, onSelect }: { items: FigureItem[]; onSelect: (sectionId: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="dr-figures" role="group" aria-label="Key figures">
      {items.map(item => {
        const clickable = Boolean(item.onClick || item.sectionId);
        const handleClick = (e: MouseEvent<HTMLElement>) => {
          if (item.onClick) item.onClick();
          else if (item.sectionId) onSelect(item.sectionId);
          revealPanel(e.currentTarget);
        };
        const formatted = typeof item.value === 'number' ? count(item.value) : item.value;
        if (!clickable) {
          return (
            <div key={item.id} className="dr-fig is-static">
              <span className="dr-fig-val">{formatted}</span>
              <span className="dr-fig-label">{item.label}</span>
              {item.sub && <span className="dr-fig-sub">{item.sub}</span>}
            </div>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            className={`dr-fig${item.active ? ' is-active' : ''}`}
            aria-pressed={item.active ? true : undefined}
            onClick={handleClick}
          >
            <span className="dr-fig-val">{formatted}</span>
            <span className="dr-fig-label">{item.label}</span>
            {item.sub && <span className="dr-fig-sub">{item.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function TabBar({
  sections,
  activeId,
  primaryIds,
  counts,
  onSelect,
}: {
  sections: ProfileSection[];
  activeId?: string;
  primaryIds: string[];
  counts?: Record<string, number | undefined>;
  onSelect: (id: string) => void;
}) {
  const available = sections.filter(s => !s.unavailable);
  const byId = new Map(available.map(s => [s.id, s]));
  const primary: ProfileSection[] = [];
  const used = new Set<string>();
  for (const id of primaryIds) {
    const found = byId.get(id) ?? available.find(s => !used.has(s.id) && s.table.id === id);
    // A known-empty section is noise in the primary strip; it stays under "More records".
    const empty = found && found.id !== activeId && (counts?.[found.id] ?? counts?.[found.table.id]) === 0;
    if (found && !empty && !used.has(found.id)) {
      primary.push(found);
      used.add(found.id);
    }
  }
  const rest = available.filter(s => !used.has(s.id));
  const select = (id: string, e: MouseEvent<HTMLElement>) => {
    onSelect(id);
    revealPanel(e.currentTarget);
  };

  return (
    <nav className="dr-tabs-wrap" aria-label="Dashboard sections">
      <div className="dr-tabs">
        <button
          type="button"
          className={`dr-tab${!activeId ? ' is-active' : ''}`}
          aria-pressed={!activeId}
          onClick={e => select('', e)}
        >
          Overview
        </button>
        {primary.map(sec => {
          const n = counts?.[sec.id] ?? counts?.[sec.table.id];
          const isActive = activeId === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              className={`dr-tab${isActive ? ' is-active' : ''}`}
              aria-pressed={isActive}
              onClick={e => select(sec.id, e)}
            >
              <span>{sec.label}</span>
              {n !== undefined && <span className="dr-tab-n">{count(n)}</span>}
            </button>
          );
        })}
      </div>
      {rest.length > 0 && (
        <details className="dr-more-tabs">
          <summary>More records ({rest.length})</summary>
          <div className="dr-more-list">
            {rest.map(sec => {
              const n = counts?.[sec.id] ?? counts?.[sec.table.id];
              const isActive = activeId === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  className={`dr-tab${isActive ? ' is-active' : ''}`}
                  aria-pressed={isActive}
                  onClick={e => select(sec.id, e)}
                >
                  <span>{sec.label}</span>
                  {n !== undefined && <span className="dr-tab-n">{count(n)}</span>}
                </button>
              );
            })}
          </div>
        </details>
      )}
    </nav>
  );
}

export function PartySplitBar({ parties, total }: { parties: [string, number][]; total?: number }) {
  const sum = total ?? parties.reduce((acc, [, n]) => acc + n, 0);
  if (!sum || !parties.length) return null;
  const order: Record<string, number> = { dem: 0, rep: 1, ind: 2, other: 3 };
  const sorted = [...parties]
    .filter(([, n]) => n > 0)
    .sort((a, b) => (order[partyTone(a[0])] ?? 3) - (order[partyTone(b[0])] ?? 3) || b[1] - a[1]);

  return (
    <div className="dr-party-split">
      <div className="dr-party-bar" role="img" aria-label={sorted.map(([p, n]) => `${n} ${p}`).join(', ')}>
        {sorted.map(([party, n]) => (
          <span
            key={party}
            className={`dr-party-seg is-${partyTone(party)}`}
            style={{ width: `${(n / sum) * 100}%` }}
          />
        ))}
      </div>
      <div className="dr-party-legend">
        {sorted.map(([party, n]) => (
          <span key={party} className="dr-party-item">
            <span className={`dr-party-dot is-${partyTone(party)}`} aria-hidden="true" />
            <strong>{count(n)}</strong> {partyAbbr(party) || party}
          </span>
        ))}
      </div>
    </div>
  );
}

export function SectionCard({
  title,
  meta,
  action,
  footerLabel,
  onFooterClick,
  fullWidth,
  id,
  children,
}: {
  title: string;
  meta?: ReactNode;
  action?: ReactNode;
  footerLabel?: string;
  onFooterClick?: () => void;
  fullWidth?: boolean;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={`dr-card${fullWidth ? ' is-full' : ''}`}>
      <header className="dr-card-head">
        <div className="dr-card-titles">
          <h2>{title}</h2>
          {meta && <p className="dr-card-meta">{meta}</p>}
        </div>
        {action && <div className="dr-card-action">{action}</div>}
      </header>
      <div className="dr-card-body">{children}</div>
      {footerLabel && onFooterClick && (
        <footer className="dr-card-foot">
          <button
            type="button"
            className="dr-browse-btn"
            onClick={e => {
              onFooterClick();
              revealPanel(e.currentTarget);
            }}
          >
            <span>{footerLabel}</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </footer>
      )}
    </section>
  );
}

export function CongressFilterBanner({
  congress,
  scopeNote,
  onClear,
}: {
  congress: number;
  scopeNote?: string;
  onClear: () => void;
}) {
  return (
    <div className="dr-filter-banner" role="status">
      <span className="dr-filter-chip">
        <span>{ordinal(congress)} Congress</span>
        <button type="button" onClick={onClear} aria-label={`Clear ${ordinal(congress)} Congress filter`}>
          <X size={13} aria-hidden="true" />
        </button>
      </span>
      {scopeNote && <span className="dr-filter-note">{scopeNote}</span>}
    </div>
  );
}

function publicationLabel(date: unknown) {
  return (validDate(date) ? 'Published ' : '') + publicationDate(date);
}

function visibleLinks(table: Dataset, rows: Row[]) {
  const counts = new Map<string, number>();
  const keys = rows.map(row => {
    const route = profileForRow(table, row);
    if (route.kind !== 'profile') return;
    counts.set(route.href, (counts.get(route.href) ?? 0) + 1);
    return route.href;
  });
  return keys.map(key => key === undefined || counts.get(key) === 1);
}

const scanMessages = {
  list: 'The prepared list was unavailable. Checking source records in publication order.',
  page: 'The requested page was unavailable. Checking from the first record.',
  saved: 'The saved page was unavailable. Checking from the first record.',
};

/** Paginated record browser used when a tab other than Overview is selected. */
export function DashboardBrowsePanel(props: ProfileViewProps) {
  const { sections, page, onSelect, onStopSection, onPrevious, onNext, onRetrySection, collection, onNavigate } = props;
  const active = sections.find(s => s.id === page?.id);
  const heading = useRef<HTMLHeadingElement>(null);
  const paging = useRef<string | undefined>(undefined);
  const context = useContext(Scores);
  const scores = page?.scores ?? context;

  function turnPage(move: () => void) {
    paging.current = page?.id;
    move();
  }

  useLayoutEffect(() => {
    if (!paging.current || page?.status === 'loading') return;
    if (page?.status === 'ready' && page.id === paging.current) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'start' });
    }
    paging.current = undefined;
  }, [page]);

  if (!active || !page) return null;

  const reload = requiresCatalogReload(page.error);
  const unverified =
    !page.linkable &&
    ((props.route.kind === 'profile' && props.table && dashboardListId(props.table, active)) ||
      (props.tableManifest && active.filters.some(f => isPreparedList(props.route, active.table.id + '.' + f.column)))) &&
    (!page.done || page.hasPrevious || active.filters.length !== 1 || !active.table.recordIdentity?.columns.includes(active.filters[0].column));
  const links = !unverified ? page.linkable ?? visibleLinks(active.table, page.rows) : [];
  const groups = scoreSections(active.table.id, page, scores);
  const record = (row: Row, i: number) => (
    <RecordLink
      key={i}
      row={row}
      table={active.table}
      dashboard={page.dashboard}
      linkable={links[i] ?? false}
      origin={props.table?.id}
      collection={collection}
      onNavigate={onNavigate}
    />
  );

  return (
    <section className="dr-browse-panel" aria-label={active.label}>
      <div className="dr-browse-top">
        <button type="button" className="dr-back-btn" onClick={() => onSelect('')}>
          <ArrowLeft size={15} aria-hidden="true" />
          Back to overview
        </button>
        {props.selectedCongress && props.onSelectCongress && (
          <CongressFilterBanner
            congress={props.selectedCongress}
            scopeNote="Full record pages show all Congresses; clear or return to overview for Congress filtering."
            onClear={() => props.onSelectCongress?.(undefined)}
          />
        )}
      </div>

      <div className="dr-card is-full">
        <header className="dr-card-head">
          <div className="dr-card-titles">
            <h2 ref={heading} tabIndex={-1}>{active.label}</h2>
            <p className="dr-card-meta">
              {groups
                ? `${count(page.rows.length)} ${page.rows.length === 1 ? 'match' : 'matches'} by Congress · `
                : page.count !== undefined && page.offset !== undefined && page.rows.length > 0
                  ? `${count(page.offset + 1)}–${count(page.offset + page.rows.length)} of ${count(page.count)} · `
                  : page.count === undefined
                    ? 'In publication order · '
                    : ''}
              {publicationLabel(active.table.published)}
            </p>
          </div>
        </header>

        <div className="dr-card-body">
          {tableMetadataMessage(active.table.metadataState) && (
            <p className="dr-inline-note">{tableMetadataMessage(active.table.metadataState)}</p>
          )}
          {page.fallback && !reload && <p className="dr-inline-note" role="status">{scanMessages[page.fallback]}</p>}

          {page.status === 'loading' ? (
            <div className="dr-status-row" role="status">
              <span>Checking records · {count(page.progress)} rows scanned</span>
              <button type="button" className="profile-btn" onClick={onStopSection}>Stop</button>
            </div>
          ) : page.status !== 'ready' ? (
            <div className="dr-status-row" role="status">
              <span>{page.error || (page.status === 'stopped' ? 'Read stopped.' : 'Records could not be loaded.')}</span>
              {reload ? (
                <button type="button" className="profile-btn" onClick={() => window.location.reload()}>Reload catalog</button>
              ) : (
                <button type="button" className="profile-btn" onClick={onRetrySection}>Retry</button>
              )}
            </div>
          ) : (
            <>
              {unverified && page.rows.length > 0 && (
                <p className="dr-inline-note">
                  This scan cannot verify individual links.{' '}
                  <ProfileLink
                    onNavigate={onNavigate}
                    href={makeHref({ id: active.table.id, view: 'records', cursor: 0, filters: active.filters })}
                  >
                    View matching source records
                  </ProfileLink>
                </p>
              )}
              <Scores.Provider value={scores}>
                {groups ? (
                  groups.map((group, n) => (
                    <details key={group.key} className="profile-group" open={n === 0}>
                      <summary>
                        {group.title} ({count(group.items.length)})
                      </summary>
                      <ul className="dr-plain-list">{group.items.map(i => record(page.rows[i], i))}</ul>
                    </details>
                  ))
                ) : (
                  <ul className="dr-plain-list">{page.rows.map(record)}</ul>
                )}
              </Scores.Provider>
              {!page.rows.length && (
                <p className="dr-empty" role="status">
                  {!page.done
                    ? 'No matches in this part of the publication.'
                    : page.hasPrevious
                      ? 'No matches on this last page.'
                      : 'No matching records in this publication.'}
                </p>
              )}
              {(page.hasPrevious || !page.done) && (
                <div className="profile-pages">
                  {page.hasPrevious && (
                    <button type="button" className="profile-btn" onClick={() => turnPage(onPrevious)}>
                      Previous
                    </button>
                  )}
                  {!page.done && (
                    <button type="button" className="profile-btn" onClick={() => turnPage(onNext)}>
                      {page.rows.length ? 'Next' : 'Continue checking'}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function DashboardEvidence({
  table,
  keys,
  detail,
  onNavigate,
}: {
  table: Dataset;
  keys: Filter[];
  detail?: string;
  onNavigate: ProfileViewProps['onNavigate'];
}) {
  return (
    <details className="dr-evidence">
      <summary>Sources and coverage</summary>
      <p>
        {table.label} · {publicationLabel(table.published)}
      </p>
      {detail && (
        <p>
          This dashboard summarizes published source tables.{' '}
          <ProfileLink href={detail} onNavigate={onNavigate}>
            Open the full record for all source references
          </ProfileLink>
        </p>
      )}
      {table.coverage && <p>{table.coverage}</p>}
      {table.sources.map(source => (
        <p key={source.id}>
          {source.url ? (
            <a href={source.url} target="_blank" rel="noopener noreferrer">
              {source.name} ↗
            </a>
          ) : (
            source.name
          )}
        </p>
      ))}
      {keys.map(f => (
        <code key={f.column}>
          {f.column}: {displayFilter(f)}
        </code>
      ))}
      {(table.artifactDigest || table.publicationIdentity) && (
        <code>{table.artifactDigest || table.publicationIdentity}</code>
      )}
      {table.connectionNotes.map(note => (
        <p key={note}>{note}</p>
      ))}
    </details>
  );
}
