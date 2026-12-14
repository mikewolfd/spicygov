import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check, Link2, Search, X } from 'lucide-react';
import { CopyButton } from '../components/mcp-copy';
import { ProfilePage } from '../components/profile-page';
import { recordTitle, text as displayText } from '../components/profiles/record-links';
import '../components/profiles/profiles.css';
import { count, uniqueTables, type Collection, type Dataset, type Row } from '../lib/catalog';
import { congressTopicIndex } from '../lib/congress-topics';
import {
  advanceTrail,
  billShortCitation,
  dashboardHref,
  directories,
  highlightParts,
  isProfileOrCollectionHref,
  keyHref,
  kindInfo,
  kindOrder,
  ordinal,
  parseIdentifier,
  readSearchLocation,
  searchKindEntries,
  searchUrl,
  type Entry,
  type IdentifierMatch,
  type KindMatches,
  type SearchKind,
  type SearchLocation,
  type TrailCrumb,
} from '../lib/entity-search';
import { explorerHref, makeHref } from '../lib/explorer-location';
import { parseProfileHref, resolveProfileInput } from '../lib/profile-keys';
import { requiresCatalogReload } from '../lib/reader';
import {
  buildSuggestions,
  explorerFilterHref,
  type Suggestion,
  type TableMap,
} from '../lib/search-autocomplete';
import {
  emptyStore,
  loadBillTitleEntries,
  loadDirectoryEntries,
  type SearchStore,
} from '../lib/search-loader';
import { useCollection } from '../lib/use-collection';
import { useProfileLoader } from '../lib/use-profile-loader';
import './style.css';

type ExampleLink = {
  label: string;
  id: string;
  tableId: SearchKind;
  column?: string;
  value?: string;
  searchFallback: string;
};

type NavigableResult = {
  href: string;
  label: string;
};

const examplesByKind: Record<SearchKind, ExampleLink[]> = {
  members: [
    { label: 'Elizabeth Warren', id: 'W000817', tableId: 'members', column: 'bioguide_id', value: 'W000817', searchFallback: 'W000817' },
    { label: 'Glenn Thompson', id: 'T000467', tableId: 'members', column: 'bioguide_id', value: 'T000467', searchFallback: 'T000467' },
  ],
  congress_bills: [
    { label: '2024 farm bill', id: '118-hr-8467', tableId: 'congress_bills', column: 'bill_id', value: '118-hr-8467', searchFallback: '118-hr-8467' },
    { label: 'Lower Energy Costs Act', id: '118-hr-1', tableId: 'congress_bills', column: 'bill_id', value: '118-hr-1', searchFallback: '118-hr-1' },
  ],
  committees: [
    { label: 'House Agriculture', id: 'hsag00', tableId: 'committees', column: 'system_code', value: 'hsag00', searchFallback: 'hsag00' },
    { label: 'Senate Energy and Natural Resources', id: 'sseg00', tableId: 'committees', column: 'system_code', value: 'sseg00', searchFallback: 'sseg00' },
  ],
  scorecard_publishers: [
    { label: 'AFL-CIO', id: 'afl_cio', tableId: 'scorecard_publishers', column: 'publisher_id', value: 'afl_cio', searchFallback: 'AFL-CIO' },
    { label: 'Americans for Prosperity', id: 'afp', tableId: 'scorecard_publishers', column: 'publisher_id', value: 'afp', searchFallback: 'Americans for Prosperity' },
  ],
  fjc_judges: [
    { label: 'John Glover Roberts', id: '1391841', tableId: 'fjc_judges', searchFallback: 'John Glover Roberts' },
    { label: 'Sonia Sotomayor', id: '1388091', tableId: 'fjc_judges', searchFallback: 'Sonia Sotomayor' },
  ],
  lobbying_registrants: [
    { label: 'Duke Energy Corporation', id: '12744', tableId: 'lobbying_registrants', column: 'registrant_id', value: '12744', searchFallback: 'Duke Energy Corporation' },
    { label: 'Alliance to Save Energy', id: '1056', tableId: 'lobbying_registrants', column: 'registrant_id', value: '1056', searchFallback: 'Alliance to Save Energy' },
  ],
};

const tryQueries: { label: string; query: string; mono?: boolean }[] = [
  { label: 'Elizabeth Warren', query: 'Elizabeth Warren' },
  { label: 'agriculture', query: 'agriculture' },
  { label: 'H.R. 1', query: 'H.R. 1' },
  { label: 'E000295', query: 'E000295', mono: true },
  { label: 'AFL-CIO', query: 'AFL-CIO' },
  { label: 'John Roberts', query: 'John Roberts' },
  { label: 'EPA-HQ-OW-2017-0300', query: 'EPA-HQ-OW-2017-0300', mono: true },
];

function isPlainLeftClick(event: ReactMouseEvent<HTMLAnchorElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

function readHistoryTrail(): TrailCrumb[] {
  const raw = window.history.state?.searchTrail;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is TrailCrumb =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof item.href === 'string' &&
      isProfileOrCollectionHref(item.href) &&
      typeof item.label === 'string' &&
      item.label.length > 0,
  );
}

function dashboardLabel(table: Dataset | undefined, row: Row | null, fallback?: string): string {
  if (table && row) {
    if (table.id === 'members') {
      const full =
        displayText(row.name_official_full) ||
        [row.name_first, row.name_middle, row.name_last, row.name_suffix].map(displayText).filter(Boolean).join(' ') ||
        displayText(row.bioguide_id);
      if (full) return full;
    }
    const title = recordTitle(table, row);
    if (title) return title;
  }
  return fallback || table?.label || 'Dashboard';
}

function dashboardKindEyebrow(table: Dataset | undefined, kind: 'profile' | 'collection' | undefined): string {
  if (kind === 'collection') return 'Collection';
  if (table?.id === 'members') return 'Member of Congress';
  if (table?.id === 'congress_bills') return 'Congressional bill';
  return table?.label || 'Dashboard';
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const parts = useMemo(() => highlightParts(text, query), [text, query]);
  return (
    <>
      {parts.map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
      )}
    </>
  );
}

function HitCard({
  entry,
  query,
  profileHref,
  linkHref,
  isCurrent,
  pending,
  onOpen,
}: {
  entry: Entry;
  query: string;
  profileHref?: string;
  linkHref?: string;
  isCurrent?: boolean;
  pending?: boolean;
  onOpen?: (profileHref: string, label: string) => void;
}) {
  return (
    <article className={`hit ${linkHref ? 'is-linked' : 'is-unavailable'}${isCurrent ? ' is-current' : ''}`}>
      <h3>
        {linkHref && profileHref ? (
          <a
            href={linkHref}
            data-profile-href={profileHref}
            aria-current={isCurrent ? 'true' : undefined}
            onClick={e => {
              if (!onOpen || !isPlainLeftClick(e)) return;
              e.preventDefault();
              onOpen(profileHref, entry.name);
            }}
          >
            <Highlighted text={entry.name} query={query} />
          </a>
        ) : (
          <Highlighted text={entry.name} query={query} />
        )}
        {entry.badge && <span className="badge">{entry.badge}</span>}
      </h3>
      {entry.byline && <p className="by">{entry.byline}</p>}
      <p className="id">{entry.id}</p>
      <ul className="has" aria-label="On this dashboard">
        {entry.sections.map(section => (
          <li key={section}>{section}</li>
        ))}
      </ul>
      {linkHref ? (
        <span className="open" aria-hidden="true">
          Open dashboard <ArrowRight size={16} />
        </span>
      ) : (
        <span className="open is-muted">
          {pending ? 'Checking publication…' : 'Unavailable in this publication'}
        </span>
      )}
    </article>
  );
}

function SimpleLinkCard({
  title,
  byline,
  id,
  sections,
  profileHref,
  href,
  isCurrent = false,
  cta = 'Open dashboard',
  external = false,
  pending = false,
  onOpen,
}: {
  title: string;
  byline: string;
  id: string;
  sections?: string[];
  profileHref?: string;
  href?: string;
  isCurrent?: boolean;
  cta?: string;
  external?: boolean;
  pending?: boolean;
  onOpen?: (profileHref: string, label: string) => void;
}) {
  return (
    <article className={`hit ${href ? 'is-linked' : 'is-unavailable'}${isCurrent ? ' is-current' : ''}`}>
      <h3>
        {href ? (
          <a
            href={href}
            data-profile-href={profileHref}
            aria-current={isCurrent ? 'true' : undefined}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
            onClick={
              profileHref && onOpen && !external
                ? e => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    onOpen(profileHref, title);
                  }
                : undefined
            }
          >
            {title}
          </a>
        ) : (
          title
        )}
      </h3>
      <p className="by">{byline}</p>
      <p className="id">{id}</p>
      {sections && sections.length > 0 && (
        <ul className="has" aria-label="On this dashboard">
          {sections.map(s => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {href ? (
        <span className="open" aria-hidden="true">
          {cta} {external ? <ArrowUpRight size={16} /> : <ArrowRight size={16} />}
        </span>
      ) : (
        <span className="open is-muted">
          {pending ? 'Checking publication…' : 'Unavailable in this publication'}
        </span>
      )}
    </article>
  );
}

function DirectMatch({
  identifier,
  pastedHref,
  store,
  tableMap,
  pendingCatalog,
  indexedBillIds,
  anchorHref,
  searchLinkFor,
  onOpen,
}: {
  identifier?: IdentifierMatch;
  pastedHref?: string;
  store: SearchStore;
  tableMap: TableMap;
  pendingCatalog: boolean;
  indexedBillIds: ReadonlySet<string>;
  anchorHref?: string;
  searchLinkFor: (profileHref: string | undefined) => string | undefined;
  onOpen: (profileHref: string, label: string) => void;
}) {
  if (pastedHref && !identifier) {
    return (
      <div className="exact">
        <p>Recognized SpicyGov dashboard link.</p>
        <SimpleLinkCard
          title="Open linked dashboard"
          byline="Validated against the current publication"
          id={pastedHref}
          profileHref={pastedHref}
          href={searchLinkFor(pastedHref)}
          isCurrent={anchorHref === pastedHref}
          onOpen={onOpen}
        />
      </div>
    );
  }
  if (!identifier) return null;

  if (identifier.kind === 'member') {
    const membersState = store.members;
    const loaded =
      membersState.status === 'ready'
        ? membersState.entries.find(e => e.id === identifier.bioguideId)
        : undefined;
    if (membersState.status === 'ready' && !loaded) {
      return (
        <div className="none">
          <h2>No member with ID <code>{identifier.bioguideId}</code> in this publication.</h2>
          <p>Check the Bioguide ID spelling, or search by the member’s name instead.</p>
        </div>
      );
    }
    const profileHref = keyHref(tableMap.get('members'), 'bioguide_id', identifier.bioguideId);
    if (loaded) {
      return (
        <div className="exact">
          <p>Direct match for member ID <code>{identifier.bioguideId}</code>.</p>
          <HitCard
            entry={loaded}
            query=""
            profileHref={profileHref}
            linkHref={searchLinkFor(profileHref)}
            isCurrent={Boolean(profileHref && anchorHref === profileHref)}
            pending={pendingCatalog}
            onOpen={onOpen}
          />
        </div>
      );
    }
    return (
      <div className="exact">
        <p>Checking member ID <code>{identifier.bioguideId}</code> against the published directory…</p>
      </div>
    );
  }

  if (identifier.kind === 'committee') {
    const committeesState = store.committees;
    const loaded =
      committeesState.status === 'ready'
        ? committeesState.entries.find(e => e.id.toLowerCase() === identifier.systemCode)
        : undefined;
    if (committeesState.status === 'ready' && !loaded) {
      return (
        <div className="none">
          <h2>No committee with code <code>{identifier.systemCode}</code> in this publication.</h2>
          <p>Check the committee system code, or search by committee name instead.</p>
        </div>
      );
    }
    const profileHref = keyHref(tableMap.get('committees'), 'system_code', identifier.systemCode);
    if (loaded) {
      return (
        <div className="exact">
          <p>Direct match for committee code <code>{identifier.systemCode}</code>.</p>
          <HitCard
            entry={loaded}
            query=""
            profileHref={profileHref}
            linkHref={searchLinkFor(profileHref)}
            isCurrent={Boolean(profileHref && anchorHref === profileHref)}
            pending={pendingCatalog}
            onOpen={onOpen}
          />
        </div>
      );
    }
    return (
      <div className="exact">
        <p>Checking committee code <code>{identifier.systemCode}</code> against the published directory…</p>
      </div>
    );
  }

  if (identifier.kind === 'docket') {
    const profileHref = keyHref(tableMap.get('dockets'), 'docket_id', identifier.docketId);
    return (
      <div className="exact">
        <p>Recognized Regulations.gov docket ID <code>{identifier.docketId}</code>.</p>
        <SimpleLinkCard
          title={`Docket ${identifier.docketId}`}
          byline="Rulemaking docket"
          id={identifier.docketId}
          sections={['Documents', 'Public comments', 'Federal Register links']}
          profileHref={profileHref}
          href={searchLinkFor(profileHref)}
          isCurrent={Boolean(profileHref && anchorHref === profileHref)}
          pending={pendingCatalog}
          onOpen={onOpen}
        />
      </div>
    );
  }

  if (identifier.kind === 'gao_report') {
    const profileHref = keyHref(tableMap.get('gao_reports'), 'report_id', identifier.reportId);
    return (
      <div className="exact">
        <p>Recognized GAO report ID <code>{identifier.reportId}</code>.</p>
        <SimpleLinkCard
          title={`GAO report ${identifier.reportId}`}
          byline="Government Accountability Office report"
          id={identifier.reportId}
          sections={['Recommendations']}
          profileHref={profileHref}
          href={searchLinkFor(profileHref)}
          isCurrent={Boolean(profileHref && anchorHref === profileHref)}
          pending={pendingCatalog}
          onOpen={onOpen}
        />
      </div>
    );
  }

  if (identifier.kind === 'fr_citation') {
    return (
      <div className="exact">
        <p>
          Recognized Federal Register printed citation <code>{identifier.citation}</code>.
          {identifier.scannedIssue ? ' Older issues open as scanned GovInfo PDFs.' : ''}
        </p>
        <SimpleLinkCard
          title={identifier.citation}
          byline="Official GovInfo Federal Register page"
          id={identifier.url}
          href={identifier.url}
          cta="Open on GovInfo"
          external
        />
      </div>
    );
  }

  if (identifier.kind === 'fr_document') {
    const href = explorerFilterHref(tableMap.get('federal_register'), 'document_number', identifier.documentNumber);
    return (
      <div className="exact">
        <p>Recognized Federal Register document number <code>{identifier.documentNumber}</code>.</p>
        <SimpleLinkCard
          title={`Federal Register document ${identifier.documentNumber}`}
          byline="Filter Federal Register records by document number"
          id={identifier.documentNumber}
          href={href}
          cta="Open in Explorer"
          pending={pendingCatalog}
        />
      </div>
    );
  }

  if (identifier.kind === 'rin') {
    const href = explorerFilterHref(tableMap.get('dockets'), 'rin', identifier.rin);
    return (
      <div className="exact">
        <p>Recognized Regulation Identifier Number (RIN) <code>{identifier.rin}</code>.</p>
        <SimpleLinkCard
          title={`RIN ${identifier.rin}`}
          byline="Filter rulemaking dockets by RIN"
          id={identifier.rin}
          href={href}
          cta="Open in Explorer"
          pending={pendingCatalog}
        />
      </div>
    );
  }

  if (identifier.kind === 'crs_report') {
    const href = explorerFilterHref(tableMap.get('crs_reports'), 'report_id', identifier.reportId);
    return (
      <div className="exact">
        <p>Recognized Congressional Research Service report ID <code>{identifier.reportId}</code>.</p>
        <SimpleLinkCard
          title={`CRS report ${identifier.reportId}`}
          byline="Filter CRS reports by report ID"
          id={identifier.reportId}
          href={href}
          cta="Open in Explorer"
          pending={pendingCatalog}
        />
      </div>
    );
  }

  // Bill citation / ID
  const billsState = store.congress_bills;
  const loadedBill =
    billsState.status === 'ready' ? billsState.entries.find(e => e.id === identifier.billId) : undefined;
  const billTable = tableMap.get('congress_bills');
  const billProfileHref = (billId: string) => keyHref(billTable, 'bill_id', billId);
  const primaryProfileHref = billProfileHref(identifier.billId);
  const cited = billShortCitation(identifier.billId);
  const extraOthers = identifier.others.filter(other => !indexedBillIds.has(other.billId));

  return (
    <div className="exact">
      <p>
        {identifier.congressGiven ? (
          <>Direct lookup for bill <code>{identifier.billId}</code>.</>
        ) : (
          <>
            This bill number exists across Congresses — showing the {cited ? ordinal(cited.congress) : 'latest'} Congress first.
            Add a Congress (such as <code>118-{identifier.billType}-{identifier.billNumber}</code>) to open one bill directly.
          </>
        )}
      </p>
      {loadedBill ? (
        <HitCard
          entry={loadedBill}
          query=""
          profileHref={primaryProfileHref}
          linkHref={searchLinkFor(primaryProfileHref)}
          isCurrent={Boolean(primaryProfileHref && anchorHref === primaryProfileHref)}
          pending={pendingCatalog}
          onOpen={onOpen}
        />
      ) : (
        <SimpleLinkCard
          title={identifier.label}
          byline={cited ? `${cited.short} · ${ordinal(cited.congress)} Congress` : 'Congressional bill'}
          id={identifier.billId}
          sections={kindInfo.congress_bills.sections}
          profileHref={primaryProfileHref}
          href={searchLinkFor(primaryProfileHref)}
          isCurrent={Boolean(primaryProfileHref && anchorHref === primaryProfileHref)}
          pending={pendingCatalog}
          onOpen={onOpen}
        />
      )}
      {extraOthers.length > 0 && (
        <div className="others">
          <span>Other recent Congresses:</span>
          {extraOthers.map(other => {
            const pHref = billProfileHref(other.billId);
            const sHref = searchLinkFor(pHref);
            return pHref && sHref ? (
              <a
                key={other.billId}
                href={sHref}
                onClick={e => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onOpen(pHref, other.label);
                }}
              >
                {ordinal(other.congress)} Congress
              </a>
            ) : (
              <span key={other.billId}>{ordinal(other.congress)} Congress</span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PaneCopyLink({ href }: { href: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  useEffect(() => {
    setStatus('idle');
  }, [href]);
  useEffect(() => {
    if (status !== 'copied') return;
    const timer = window.setTimeout(() => setStatus('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setStatus('copied');
    } catch {
      setStatus('error');
    }
  }

  return (
    <button type="button" className="pane-btn" onClick={copy} aria-live="polite">
      {status === 'copied' ? <Check size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
      {status === 'copied' ? 'Copied' : status === 'error' ? 'Copy address bar' : 'Copy link'}
    </button>
  );
}

function SearchApp() {
  const [loc, setLoc] = useState<SearchLocation>(() => readSearchLocation(window.location.search));
  const [trail, setTrail] = useState<TrailCrumb[]>(() => (readSearchLocation(window.location.search).open ? readHistoryTrail() : []));
  const [draft, setDraft] = useState(loc.query);
  const [activated, setActivated] = useState(Boolean(loc.query));
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const [store, setStore] = useState<SearchStore>(emptyStore);
  const [expandedLimit, setExpandedLimit] = useState(25);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const comboRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const lastOpenedHrefRef = useRef<string | undefined>(undefined);
  const deferredDraft = useDeferredValue(draft);

  const { tables, joins, metadata, navigation, warnings, publicationsPending, error: catalogError } = useCollection(catalogRetry, true);
  const collection = useMemo<Collection>(
    () => ({ tables, joins, metadata, navigation, warnings, publicationsPending }),
    [tables, joins, metadata, navigation, warnings, publicationsPending],
  );
  const catalogReady = !publicationsPending && tables.length > 0;
  const tableMap = useMemo<TableMap>(() => uniqueTables(tables), [tables]);

  const reloadCatalog = useCallback(() => setCatalogRetry(n => n + 1), []);
  const loadedProfile = useProfileLoader(collection, loc.open, catalogError, reloadCatalog);

  const isOpen = Boolean(loc.open);
  const hasSearchSplit = Boolean(loc.query && isOpen);
  const anchorHref = isOpen ? (trail[0]?.href ?? loc.open) : undefined;

  // Keep --bar-h synced with the sticky search header height while a dashboard is open.
  useEffect(() => {
    if (!isOpen || !askRef.current) return;
    const node = askRef.current;
    const updateHeight = () => {
      const h = Math.ceil(node.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty('--bar-h', `${h}px`);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(node);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--bar-h');
    };
  }, [isOpen]);

  useEffect(() => {
    const onPopState = () => {
      const next = readSearchLocation(window.location.search);
      setLoc(next);
      setDraft(next.query);
      setTrail(next.open ? readHistoryTrail() : []);
      if (next.query) setActivated(true);
      setMenuOpen(false);
      setActiveIndex(-1);
      setExpandedLimit(25);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Close autocomplete dropdown on outside pointer click.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (comboRef.current && !comboRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen]);

  // Load the verified shipped bill-title index once search is active.
  useEffect(() => {
    if (!activated) return;
    let active = true;
    setStore(prev => (prev.congress_bills.status === 'ready' ? prev : { ...prev, congress_bills: { status: 'loading' } }));
    loadBillTitleEntries()
      .then(entries => {
        if (active) setStore(prev => ({ ...prev, congress_bills: { status: 'ready', entries, count: entries.length } }));
      })
      .catch(error => {
        if (active) {
          setStore(prev => ({
            ...prev,
            congress_bills: {
              status: 'error',
              message: error instanceof Error ? error.message : 'Indexed bill titles could not be read.',
            },
          }));
        }
      });
    return () => { active = false; };
  }, [activated, retryTick]);

  // Wait for settled catalog metadata (!publicationsPending) before reading live R2 directories.
  useEffect(() => {
    if (!activated || !catalogReady) return;
    let active = true;
    for (const spec of directories) {
      const table = tableMap.get(spec.id);
      if (!table) {
        setStore(prev => ({
          ...prev,
          [spec.id]: {
            status: 'error',
            message: `${kindInfo[spec.id].title} is not uniquely published in this catalog.`,
          },
        }));
        continue;
      }
      setStore(prev => (prev[spec.id].status === 'ready' ? prev : { ...prev, [spec.id]: { status: 'loading' } }));
      loadDirectoryEntries(spec, table)
        .then(entries => {
          if (active) setStore(prev => ({ ...prev, [spec.id]: { status: 'ready', entries, count: entries.length } }));
        })
        .catch(error => {
          if (active) {
            setStore(prev => ({
              ...prev,
              [spec.id]: {
                status: 'error',
                message: error instanceof Error ? error.message : `Could not read ${kindInfo[spec.id].title.toLowerCase()}.`,
              },
            }));
          }
        });
    }
    return () => { active = false; };
  }, [activated, catalogReady, tableMap, retryTick]);

  const latestIndexedCongress = useMemo(() => {
    if (store.congress_bills.status !== 'ready') return undefined;
    let max = 0;
    for (const entry of store.congress_bills.entries) {
      const c = Number(entry.id.split('-')[0]);
      if (Number.isInteger(c) && c > max) max = c;
    }
    return max || undefined;
  }, [store.congress_bills]);

  const committeeCodes = useMemo<ReadonlySet<string> | undefined>(() => {
    if (store.committees.status !== 'ready') return undefined;
    return new Set(store.committees.entries.map(e => e.id.toLowerCase()));
  }, [store.committees]);

  const navigate = useCallback(
    (
      nextQuery: string,
      nextKind: SearchKind | 'all' = 'all',
      nextOpen?: string,
      options?: { replace?: boolean; trail?: TrailCrumb[]; tab?: string; congress?: number },
    ) => {
      const trimmed = nextQuery.trim();
      const resolvedKind = trimmed ? nextKind : 'all';
      const resolvedOpen = nextOpen && isProfileOrCollectionHref(nextOpen) ? nextOpen : undefined;
      const nextTrail = resolvedOpen ? (options?.trail ?? []) : [];
      const nextTab = resolvedOpen ? options?.tab || undefined : undefined;
      const nextCongress = resolvedOpen ? options?.congress : undefined;
      const nextUrl = searchUrl(trimmed, resolvedKind, resolvedOpen, { tab: nextTab, congress: nextCongress });
      const currentUrl = window.location.pathname + window.location.search;
      const historyState = { ...(window.history.state ?? {}), searchTrail: nextTrail };
      if (nextUrl !== currentUrl) {
        if (options?.replace) {
          window.history.replaceState(historyState, '', nextUrl);
        } else {
          window.history.pushState(historyState, '', nextUrl);
        }
      } else {
        window.history.replaceState(historyState, '', nextUrl);
      }
      setLoc({
        query: trimmed,
        kind: resolvedKind,
        open: resolvedOpen,
        ...(nextTab ? { tab: nextTab } : {}),
        ...(nextCongress ? { congress: nextCongress } : {}),
      });
      setTrail(nextTrail);
      setDraft(trimmed);
      setMenuOpen(false);
      setActiveIndex(-1);
      if (trimmed !== loc.query || resolvedKind !== loc.kind) {
        setExpandedLimit(25);
      }
      if (trimmed) setActivated(true);
      if (!resolvedOpen && nextUrl !== currentUrl) {
        window.scrollTo(0, 0);
      }
    },
    [loc.query, loc.kind],
  );

  const openDashboardFromResult = useCallback(
    (profileHref: string, _label?: string) => {
      const firstOpen = !loc.open;
      lastOpenedHrefRef.current = profileHref;
      navigate(loc.query, loc.kind, profileHref, { replace: !firstOpen, trail: [] });
      if (firstOpen) {
        window.setTimeout(() => {
          paneRef.current?.focus({ preventScroll: true });
        }, 0);
      } else if (paneRef.current) {
        const top = Math.max(0, paneRef.current.getBoundingClientRect().top + window.scrollY - 96);
        if (window.scrollY > top) window.scrollTo({ top });
      }
    },
    [loc.open, loc.query, loc.kind, navigate],
  );

  const closeDashboard = useCallback(() => {
    const restoreHref = anchorHref ?? lastOpenedHrefRef.current;
    navigate(loc.query, loc.kind, undefined, { trail: [] });
    if (restoreHref && loc.query) {
      window.setTimeout(() => {
        const links = document.querySelectorAll<HTMLAnchorElement>('[data-profile-href]');
        for (const link of links) {
          if (link.dataset.profileHref === restoreHref) {
            link.focus({ preventScroll: true });
            break;
          }
        }
      }, 0);
    }
  }, [anchorHref, loc.query, loc.kind, navigate]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    navigate(draft, 'all', undefined, { trail: [] });
  }

  const autocomplete = useMemo(
    () =>
      menuOpen && deferredDraft.trim()
        ? buildSuggestions(deferredDraft, {
            store,
            tableMap,
            latestCongress: latestIndexedCongress,
            committeeCodes,
            limit: 7,
          })
        : { items: [] as Suggestion[] },
    [menuOpen, deferredDraft, store, tableMap, latestIndexedCongress, committeeCodes],
  );

  const showSearchAllOption = Boolean(
    menuOpen && draft.trim().length >= 2 && !autocomplete.missingIdNotice && autocomplete.items.length > 0,
  );
  const totalOptions = autocomplete.items.length + (showSearchAllOption ? 1 : 0);

  function selectSuggestion(item: Suggestion) {
    setMenuOpen(false);
    setActiveIndex(-1);
    if (item.href) {
      if (item.external) {
        window.open(item.href, '_blank', 'noopener,noreferrer');
        return;
      }
      if (isProfileOrCollectionHref(item.href)) {
        lastOpenedHrefRef.current = item.href;
        navigate(item.searchQuery, 'all', item.href, { trail: [] });
        window.setTimeout(() => paneRef.current?.focus({ preventScroll: true }), 0);
        return;
      }
      window.location.assign(item.href);
      return;
    }
    navigate(item.searchQuery, 'all');
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (menuOpen) {
        event.preventDefault();
        setMenuOpen(false);
        setActiveIndex(-1);
      } else if (isOpen) {
        event.preventDefault();
        inputRef.current?.blur();
        closeDashboard();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      if (!draft.trim()) return;
      event.preventDefault();
      if (!menuOpen) {
        setMenuOpen(true);
        setActivated(true);
        setActiveIndex(0);
      } else if (totalOptions > 0) {
        setActiveIndex(prev => (prev + 1 >= totalOptions ? -1 : prev + 1));
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (!menuOpen || totalOptions === 0) return;
      event.preventDefault();
      setActiveIndex(prev => (prev <= -1 ? totalOptions - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter' && menuOpen && activeIndex >= 0 && activeIndex < totalOptions) {
      event.preventDefault();
      if (activeIndex < autocomplete.items.length) {
        selectSuggestion(autocomplete.items[activeIndex]);
      } else {
        navigate(draft, 'all');
      }
    }
  }

  const identifier = useMemo(
    () => (loc.query ? parseIdentifier(loc.query, { latestCongress: latestIndexedCongress, committeeCodes }) : undefined),
    [loc.query, latestIndexedCongress, committeeCodes],
  );

  const pastedProfile = useMemo(() => {
    if (!loc.query || !/^(?:[/?]|https?:)/i.test(loc.query)) return undefined;
    const trimmed = loc.query.startsWith(window.location.origin + '/?')
      ? loc.query.slice(window.location.origin.length)
      : loc.query;
    const route = resolveProfileInput(tables, trimmed);
    return route.kind === 'profile' || route.kind === 'collection' ? route.href : undefined;
  }, [loc.query, tables]);

  const billSuffix = identifier?.kind === 'bill' ? `-${identifier.billType}-${identifier.billNumber}` : undefined;

  const groupedResults = useMemo<KindMatches[]>(() => {
    if (!loc.query || pastedProfile) return [];
    if (identifier && (identifier.kind !== 'bill' || identifier.congressGiven)) return [];
    if (identifier?.kind === 'bill' && billSuffix) {
      const billsState = store.congress_bills;
      if (billsState.status !== 'ready') return [];
      const sameNumber = billsState.entries
        .filter(entry => entry.id.endsWith(billSuffix) && entry.id !== identifier.billId)
        .sort((a, b) => Number(b.id.split('-')[0]) - Number(a.id.split('-')[0]));
      return sameNumber.length
        ? [{ kind: 'congress_bills', matches: sameNumber, total: sameNumber.length, topScore: 10 }]
        : [];
    }
    const results: KindMatches[] = [];
    for (const kind of kindOrder) {
      const state = store[kind];
      if (state.status !== 'ready') continue;
      const found = searchKindEntries(kind, state.entries, loc.query);
      if (found.total > 0) results.push(found);
    }
    results.sort((a, b) => b.topScore - a.topScore || kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind));
    return results;
  }, [loc.query, pastedProfile, store, identifier, billSuffix]);

  const indexedEarlierBillIds = useMemo<ReadonlySet<string>>(() => {
    if (identifier?.kind !== 'bill' || !groupedResults.length) return new Set();
    return new Set(groupedResults[0].matches.map(m => m.id));
  }, [identifier, groupedResults]);

  const totalMatches = useMemo(() => groupedResults.reduce((sum, g) => sum + g.total, 0), [groupedResults]);
  const loadingKinds = useMemo(
    () =>
      kindOrder.filter(
        k => store[k].status === 'loading' || (activated && !catalogReady && !catalogError && k !== 'congress_bills'),
      ),
    [store, activated, catalogReady, catalogError],
  );
  const failedKinds = useMemo(
    () =>
      kindOrder.flatMap(k => {
        const s = store[k];
        return s.status === 'error' ? [{ kind: k, message: s.message }] : [];
      }),
    [store],
  );
  const hasCoverageGaps = Boolean(catalogError) || failedKinds.length > 0;

  const activeKind: SearchKind | 'all' =
    loc.kind !== 'all' && groupedResults.some(g => g.kind === loc.kind) ? loc.kind : 'all';
  const visibleGroups = activeKind === 'all' ? groupedResults : groupedResults.filter(g => g.kind === activeKind);

  // Ordered list of all currently visible dashboard-backed results for prev/next stepping and "1 of N" display.
  const navigableResults = useMemo<NavigableResult[]>(() => {
    if (!loc.query) return [];
    const items: NavigableResult[] = [];
    const seen = new Set<string>();
    const add = (href: string | undefined, label: string) => {
      if (!href || seen.has(href)) return;
      seen.add(href);
      items.push({ href, label });
    };

    if (pastedProfile && !identifier) {
      add(pastedProfile, 'Linked dashboard');
    } else if (identifier) {
      if (identifier.kind === 'member') {
        const loaded = store.members.status === 'ready' ? store.members.entries.find(e => e.id === identifier.bioguideId) : undefined;
        if (loaded) add(keyHref(tableMap.get('members'), 'bioguide_id', identifier.bioguideId), loaded.name);
      } else if (identifier.kind === 'committee') {
        const loaded = store.committees.status === 'ready' ? store.committees.entries.find(e => e.id.toLowerCase() === identifier.systemCode) : undefined;
        if (loaded) add(keyHref(tableMap.get('committees'), 'system_code', identifier.systemCode), loaded.name);
      } else if (identifier.kind === 'docket') {
        add(keyHref(tableMap.get('dockets'), 'docket_id', identifier.docketId), `Docket ${identifier.docketId}`);
      } else if (identifier.kind === 'gao_report') {
        add(keyHref(tableMap.get('gao_reports'), 'report_id', identifier.reportId), `GAO report ${identifier.reportId}`);
      } else if (identifier.kind === 'bill') {
        const billTable = tableMap.get('congress_bills');
        const loaded = store.congress_bills.status === 'ready' ? store.congress_bills.entries.find(e => e.id === identifier.billId) : undefined;
        add(keyHref(billTable, 'bill_id', identifier.billId), loaded?.name ?? identifier.label);
      }
    }

    for (const group of visibleGroups) {
      const showingAll = activeKind === group.kind;
      const cap = showingAll ? expandedLimit : 5;
      const table = tableMap.get(group.kind);
      for (const entry of group.matches.slice(0, cap)) {
        add(dashboardHref(table, entry.row), entry.name);
      }
    }
    return items;
  }, [loc.query, pastedProfile, identifier, store, tableMap, visibleGroups, activeKind, expandedLimit]);

  const currentNavIndex = useMemo(
    () => (anchorHref ? navigableResults.findIndex(item => item.href === anchorHref) : -1),
    [anchorHref, navigableResults],
  );

  const stepResult = useCallback(
    (delta: number) => {
      if (currentNavIndex < 0) return;
      const target = navigableResults[currentNavIndex + delta];
      if (!target) return;
      openDashboardFromResult(target.href, target.label);
    },
    [currentNavIndex, navigableResults, openDashboardFromResult],
  );

  // Scroll the highlighted compact row into view whenever the anchor changes in split view.
  useEffect(() => {
    if (!hasSearchSplit || !anchorHref) return;
    document.querySelector('.results .hit.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [hasSearchSplit, anchorHref]);

  const currentDashLabel = useMemo(() => {
    const matched = loc.open ? navigableResults.find(item => item.href === loc.open)?.label : undefined;
    return dashboardLabel(loadedProfile.table, loadedProfile.row, matched);
  }, [loadedProfile.table, loadedProfile.row, loc.open, navigableResults]);

  useEffect(() => {
    if (isOpen && currentDashLabel && currentDashLabel !== 'Dashboard') {
      document.title = loc.query ? `${currentDashLabel} | ${loc.query} | SpicyGov` : `${currentDashLabel} | Search | SpicyGov`;
    } else {
      document.title = loc.query ? `${loc.query} | Search | SpicyGov` : 'Search | SpicyGov';
    }
  }, [isOpen, currentDashLabel, loc.query]);

  // Global keyboard shortcuts: "/" focuses search, and in split/open view Esc closes and ↑/↓/j/k step results.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (event.key === '/' && !typing) {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (!isOpen || menuOpen) return;
      if (event.key === 'Escape' && !typing) {
        event.preventDefault();
        closeDashboard();
        return;
      }
      if (!typing && hasSearchSplit && navigableResults.length > 1) {
        if (event.key === 'ArrowDown' || event.key === 'j') {
          event.preventDefault();
          stepResult(1);
        } else if (event.key === 'ArrowUp' || event.key === 'k') {
          event.preventDefault();
          stepResult(-1);
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, menuOpen, hasSearchSplit, navigableResults.length, closeDashboard, stepResult]);

  // Handle links clicked inside the inline ProfilePage:
  // - Valid profile/collection links stay inside /search/ with a breadcrumb trail.
  // - Non-profile Explorer links (View record, matching source records, etc.) open Explorer.
  const handleDashboardNavigate = useCallback(
    (href: string) => {
      if (!href.startsWith('/?')) {
        window.location.assign(href);
        return;
      }
      const parsed = parseProfileHref(tables, href);
      if (parsed.kind === 'profile' || parsed.kind === 'collection') {
        if (parsed.href === loc.open) return;
        const nextTrail = loc.open
          ? advanceTrail(trail, { href: loc.open, label: currentDashLabel }, parsed.href)
          : [];
        navigate(loc.query, loc.kind, parsed.href, { replace: false, trail: nextTrail });
        window.setTimeout(() => {
          paneRef.current?.focus({ preventScroll: true });
          if (paneRef.current) {
            const top = Math.max(0, paneRef.current.getBoundingClientRect().top + window.scrollY - 96);
            if (window.scrollY > top) window.scrollTo({ top });
          }
        }, 0);
        return;
      }
      window.location.assign(href);
    },
    [tables, loc.open, loc.query, loc.kind, trail, currentDashLabel, navigate],
  );

  const searchLinkFor = useCallback(
    (profileHref: string | undefined) => (profileHref ? searchUrl(loc.query, loc.kind, profileHref) : undefined),
    [loc.query, loc.kind],
  );

  const exploreRecordHref = useMemo(() => {
    const { route, table } = loadedProfile;
    if (!table || !route || !('filters' in route)) return undefined;
    if (route.kind === 'profile') {
      return makeHref({ id: table.id, view: 'records', cursor: 0, detail: true, filters: route.filters });
    }
    return makeHref({ id: table.id, view: 'records', cursor: 0, filters: route.filters });
  }, [loadedProfile]);

  const singleTopName = useMemo(() => {
    if (pastedProfile) return 'this public record';
    if (identifier?.kind === 'member' && store.members.status === 'ready') {
      return store.members.entries.find(e => e.id === identifier.bioguideId)?.name ?? loc.query;
    }
    if (identifier?.kind === 'committee' && store.committees.status === 'ready') {
      return store.committees.entries.find(e => e.id.toLowerCase() === identifier.systemCode)?.name ?? loc.query;
    }
    if (identifier?.kind === 'bill') return identifier.label;
    if (identifier?.kind === 'docket') return `docket ${identifier.docketId}`;
    if (identifier?.kind === 'gao_report') return `GAO report ${identifier.reportId}`;
    if (identifier?.kind === 'fr_citation') return identifier.citation;
    if (identifier?.kind === 'fr_document') return `Federal Register document ${identifier.documentNumber}`;
    if (identifier?.kind === 'rin') return `RIN ${identifier.rin}`;
    if (identifier?.kind === 'crs_report') return `CRS report ${identifier.reportId}`;
    if (totalMatches === 1 && groupedResults[0]?.matches[0]) return groupedResults[0].matches[0].name;
    return loc.query.length > 120 ? loc.query.slice(0, 119) + '…' : loc.query;
  }, [pastedProfile, identifier, store, totalMatches, groupedResults, loc.query]);

  const aiPrompt = `What do the public records show about ${singleTopName}? Cite each source.`;
  const encodedQuery = new URLSearchParams({ q: loc.query }).toString();

  function exampleTarget(example: ExampleLink): { profileHref?: string; href: string } {
    if (example.column && example.value) {
      const verified = keyHref(tableMap.get(example.tableId), example.column, example.value);
      if (verified) return { profileHref: verified, href: searchUrl('', 'all', verified) };
    }
    if (example.tableId === 'fjc_judges' && store.fjc_judges.status === 'ready') {
      const match = store.fjc_judges.entries.find(e => e.row.nid === example.id);
      const verified = match && dashboardHref(tableMap.get('fjc_judges'), match.row);
      if (verified) return { profileHref: verified, href: searchUrl('', 'all', verified) };
    }
    return { href: searchUrl(example.searchFallback) };
  }

  const summaryText = useMemo(() => {
    if (!loc.query) return isOpen ? `Showing dashboard for ${currentDashLabel}` : '';
    if (identifier) {
      switch (identifier.kind) {
        case 'member': return `“${loc.query}” is a member ID`;
        case 'committee': return `“${loc.query}” is a committee code`;
        case 'bill': return `“${loc.query}” is a bill number`;
        case 'docket': return `“${loc.query}” is a rulemaking docket ID`;
        case 'gao_report': return `“${loc.query}” is a GAO report ID`;
        case 'fr_citation': return `“${loc.query}” is a Federal Register citation`;
        case 'fr_document': return `“${loc.query}” is a Federal Register document number`;
        case 'rin': return `“${loc.query}” is a Regulation Identifier Number`;
        case 'crs_report': return `“${loc.query}” is a CRS report ID`;
      }
    }
    if (pastedProfile) return 'Dashboard link';
    if (totalMatches > 0) return `${count(totalMatches)} ${totalMatches === 1 ? 'dashboard matches' : 'dashboards match'} “${loc.query}”`;
    if (loadingKinds.length > 0) return `Searching dashboards for “${loc.query}”…`;
    if (hasCoverageGaps) return `No matches found for “${loc.query}” in the directories that loaded`;
    return `No dashboard is named “${loc.query}”`;
  }, [loc.query, isOpen, currentDashLabel, identifier, pastedProfile, totalMatches, loadingKinds.length, hasCoverageGaps]);

  const handleSectionChange = useCallback(
    (tab: string) => {
      if (!loc.open) return;
      navigate(loc.query, loc.kind, loc.open, {
        replace: true,
        trail,
        tab: tab || undefined,
        congress: loc.congress,
      });
    },
    [loc.query, loc.kind, loc.open, loc.congress, trail, navigate],
  );

  const handleCongressChange = useCallback(
    (congress?: number) => {
      if (!loc.open) return;
      navigate(loc.query, loc.kind, loc.open, {
        replace: true,
        trail,
        tab: loc.tab,
        congress,
      });
    },
    [loc.query, loc.kind, loc.open, loc.tab, trail, navigate],
  );

  const needsCatalogReload = Boolean(catalogError) || failedKinds.some(f => requiresCatalogReload(f.message));
  const currentShareUrl = searchUrl(loc.query, loc.kind, loc.open, { tab: loc.tab, congress: loc.congress });
  const compactCount = totalMatches > 0 ? totalMatches : navigableResults.length;

  const paneContent = isOpen && loc.open && (
    <section
      ref={paneRef}
      tabIndex={-1}
      className={`dash-pane${hasSearchSplit ? '' : ' is-solo'}`}
      aria-label={`Dashboard: ${currentDashLabel}`}
    >
      <div className="pane-bar">
        <button
          type="button"
          className={`pane-btn ${hasSearchSplit ? 'back-mobile' : 'back-solo'}`}
          onClick={closeDashboard}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          {hasSearchSplit ? 'Results' : 'Search'}
        </button>

        <span className="pane-kind">
          {dashboardKindEyebrow(
            loadedProfile.table,
            loadedProfile.route && 'href' in loadedProfile.route ? loadedProfile.route.kind : undefined,
          )}
        </span>

        {hasSearchSplit && navigableResults.length > 1 && currentNavIndex >= 0 && (
          <>
            <span className="pane-pos">
              {currentNavIndex + 1} of {count(navigableResults.length)}
            </span>
            <button
              type="button"
              className="pane-btn icon"
              disabled={currentNavIndex <= 0}
              aria-label="Previous result"
              title="Previous result (↑ or k)"
              onClick={() => stepResult(-1)}
            >
              <ArrowUp size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pane-btn icon"
              disabled={currentNavIndex >= navigableResults.length - 1}
              aria-label="Next result"
              title="Next result (↓ or j)"
              onClick={() => stepResult(1)}
            >
              <ArrowDown size={15} aria-hidden="true" />
            </button>
          </>
        )}

        <PaneCopyLink href={currentShareUrl} />

        {exploreRecordHref && (
          <a
            className="pane-btn"
            href={exploreRecordHref}
            title="Open the full record table for this dashboard in Explore"
          >
            <span>View record<span className="wide"> in Explore</span></span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        )}

        {hasSearchSplit && (
          <button
            type="button"
            className="pane-btn icon quiet"
            onClick={closeDashboard}
            aria-label="Close dashboard"
            title="Close dashboard (Esc)"
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      {trail.length > 0 && (
        <nav className="crumbs" aria-label="Opened from">
          {trail.map((crumb, index) => (
            <span key={crumb.href} className="crumb-item">
              <button
                type="button"
                onClick={() => {
                  const nextTrail = trail.slice(0, index);
                  navigate(loc.query, loc.kind, crumb.href, { replace: false, trail: nextTrail });
                }}
              >
                {crumb.label}
              </button>
              <span className="crumb-sep" aria-hidden="true">›</span>
            </span>
          ))}
          <span aria-current="page">{currentDashLabel}</span>
        </nav>
      )}

      {loadedProfile.route && (
        <ProfilePage
          key={loadedProfile.activeBinding ?? loc.open}
          collection={collection}
          route={loadedProfile.route}
          table={loadedProfile.table}
          tableManifest={loadedProfile.tableManifest}
          row={loadedProfile.row}
          previews={loadedProfile.previews}
          preparedTable={loadedProfile.preparedTable}
          lookup={loadedProfile.lookup}
          progress={loadedProfile.progress}
          busy={loadedProfile.busy}
          error={loadedProfile.error}
          onRetry={loadedProfile.retry}
          onStop={loadedProfile.stop}
          onContinue={loadedProfile.continueLookup}
          onNavigate={handleDashboardNavigate}
          initialSection={loc.tab}
          initialCongress={loc.congress}
          onSectionChange={handleSectionChange}
          onCongressChange={handleCongressChange}
          hideToolbar
        />
      )}
    </section>
  );

  return (
    <div className={`search-page${hasSearchSplit ? ' is-open' : ''}${isOpen && !loc.query ? ' is-solo-open' : ''}`}>
      <a className="skip-link" href="#search-main">Skip to search</a>
      <header>
        <nav className="shell" aria-label="Main">
          <a className="wordmark" href="/">spicygov<span aria-hidden="true">✳</span></a>
          <a
            href="/search/"
            aria-current="page"
            onClick={e => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              navigate('');
            }}
          >
            Search
          </a>
          <a className="optional" href="/topics/">Topics</a>
          <a className="optional" href="/sources/">All datasets</a>
          <a className="optional" href="/mcp/">MCP</a>
          <a className="optional" href="https://docs.spicygov.ai" target="_blank" rel="noopener noreferrer">
            Data docs <ArrowUpRight size={16} aria-hidden="true" />
          </a>
          <a className="explore" href={explorerHref}>
            Explore data <ArrowRight size={17} aria-hidden="true" />
          </a>
        </nav>
      </header>

      {/* Keep the search bar in the exact same tree position across landing, results, and split dashboard states. */}
      <section
        ref={askRef}
        className={`ask${loc.query || isOpen ? ' is-results' : ''}${isOpen ? ' is-sticky' : ''}`}
        aria-labelledby={!loc.query && !isOpen ? 'ask-title' : undefined}
      >
        <div className="shell">
          {!loc.query && !isOpen && (
            <>
              <h1 id="ask-title" className="landing-title">Start with a name. <em>We’ll find the record.</em></h1>
              <p className="lede">
                Look up a member of Congress, a bill, a committee, a scorecard publisher, a federal judge, a lobbying firm or a docket or report ID and open everything published about it on one page.
              </p>
            </>
          )}

          <div className="ask-row">
            <div className="search-combo" ref={comboRef}>
              <form className="field" role="search" aria-label="Search dashboards" method="get" action="/search/" onSubmit={handleSubmit}>
                <Search size={loc.query || isOpen ? 20 : 22} aria-hidden="true" />
                <input
                  ref={inputRef}
                  type="search"
                  name="q"
                  value={draft}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={Boolean(
                    menuOpen &&
                    draft.trim() &&
                    (autocomplete.items.length > 0 ||
                      autocomplete.hint ||
                      autocomplete.missingIdNotice ||
                      loadingKinds.length > 0),
                  )}
                  aria-controls="search-suggestions"
                  aria-activedescendant={
                    menuOpen && activeIndex >= 0
                      ? activeIndex < autocomplete.items.length
                        ? `opt-${autocomplete.items[activeIndex].id}`
                        : 'opt-search-all'
                      : undefined
                  }
                  onFocus={() => {
                    if (draft.trim()) {
                      setActivated(true);
                      setMenuOpen(true);
                    }
                  }}
                  onChange={e => {
                    const next = e.target.value;
                    setDraft(next);
                    setActiveIndex(-1);
                    if (next.trim()) {
                      setActivated(true);
                      setMenuOpen(true);
                    } else {
                      setMenuOpen(false);
                    }
                  }}
                  onKeyDown={handleInputKeyDown}
                  aria-label="Name, bill number, docket or ID"
                  placeholder="A member, bill, committee, judge, firm or docket ID"
                  autoComplete="off"
                  required
                />
                {draft && (
                  <button
                    type="button"
                    className="clear-btn"
                    aria-label="Clear search"
                    onClick={() => {
                      setDraft('');
                      setMenuOpen(false);
                      setActiveIndex(-1);
                      inputRef.current?.focus();
                    }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
                <button type="submit">Search</button>
              </form>

              {menuOpen &&
                draft.trim() &&
                (autocomplete.items.length > 0 ||
                  autocomplete.hint ||
                  autocomplete.missingIdNotice ||
                  loadingKinds.length > 0) && (
                  <div className="suggest-panel" onMouseDown={e => e.preventDefault()}>
                    {autocomplete.hint && (
                      <div className="suggest-hint">
                        <strong>{autocomplete.hint.label}</strong>
                        <span>
                          Try <code>{autocomplete.hint.example}</code>
                        </span>
                      </div>
                    )}
                    {autocomplete.missingIdNotice && (
                      <div className="suggest-missing" role="status">
                        {autocomplete.missingIdNotice}
                      </div>
                    )}
                    {autocomplete.items.length > 0 && (
                      <ul id="search-suggestions" className="suggest-list" role="listbox" aria-label="Matching dashboards and citations">
                        {autocomplete.items.map((item, idx) => (
                          <li
                            key={item.id}
                            id={`opt-${item.id}`}
                            className="suggest-opt"
                            role="option"
                            aria-selected={activeIndex === idx}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => selectSuggestion(item)}
                          >
                            <span className="s-label">
                              {item.highlight ? <Highlighted text={item.label} query={draft} /> : item.label}
                            </span>
                            <span className="s-detail">{item.detail}</span>
                            <span className="s-kind">
                              {item.kindLabel}
                              {item.external ? <ArrowUpRight size={13} aria-hidden="true" /> : <ArrowRight size={13} aria-hidden="true" />}
                            </span>
                          </li>
                        ))}
                        {showSearchAllOption && (
                          <li
                            id="opt-search-all"
                            className="suggest-opt is-all"
                            role="option"
                            aria-selected={activeIndex === autocomplete.items.length}
                            onMouseEnter={() => setActiveIndex(autocomplete.items.length)}
                            onClick={() => navigate(draft, 'all')}
                          >
                            <span className="s-label">Search all dashboards for “{draft.trim()}”</span>
                            <span className="s-kind">
                              All results <ArrowRight size={13} aria-hidden="true" />
                            </span>
                          </li>
                        )}
                      </ul>
                    )}
                    {autocomplete.items.length === 0 && !autocomplete.missingIdNotice && loadingKinds.length > 0 && (
                      <p className="suggest-status" role="status">
                        Loading suggestions…
                      </p>
                    )}
                  </div>
                )}
            </div>

            {isOpen && (
              <span className="ask-hint">
                {hasSearchSplit && navigableResults.length > 1 && (
                  <>
                    <kbd>↑</kbd> <kbd>↓</kbd> next result ·{' '}
                  </>
                )}
                <kbd>Esc</kbd> {hasSearchSplit ? 'back to results' : 'back to search'}
              </span>
            )}
          </div>

          {!loc.query && !isOpen && (
            <p className="tries">
              Try{' '}
              {tryQueries.map(item => (
                <a
                  key={item.query}
                  href={searchUrl(item.query)}
                  onClick={e => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    navigate(item.query);
                  }}
                >
                  {item.mono ? <code>{item.label}</code> : item.label}
                </a>
              ))}
            </p>
          )}
        </div>
      </section>

      <main id="search-main" className="shell">
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {summaryText}
        </p>

        {!loc.query && !isOpen ? (
          <>
            <section className="starts" aria-labelledby="starts-title">
              <h2 id="starts-title">Or open one to see what’s inside</h2>
              <p>Each dashboard gathers one subject’s records and links every figure back to its publisher.</p>
              <div className="kinds">
                {kindOrder.map(kind => {
                  const info = kindInfo[kind];
                  const table = tableMap.get(kind);
                  return (
                    <section key={kind}>
                      <div className="kind-head">
                        <h3>{info.title}</h3>
                        {table && <span className="count">{count(table.rows)}</span>}
                      </div>
                      <p>{info.summary}</p>
                      {info.scopeNote && <p className="scope-note">{info.scopeNote}</p>}
                      <ul>
                        {examplesByKind[kind].map(ex => {
                          const target = exampleTarget(ex);
                          return (
                            <li key={ex.id}>
                              <a
                                href={target.href}
                                onClick={e => {
                                  if (!isPlainLeftClick(e)) return;
                                  e.preventDefault();
                                  if (target.profileHref) {
                                    lastOpenedHrefRef.current = target.profileHref;
                                    navigate('', 'all', target.profileHref, { trail: [] });
                                    window.setTimeout(() => paneRef.current?.focus({ preventScroll: true }), 0);
                                  } else {
                                    navigate(ex.searchFallback);
                                  }
                                }}
                              >
                                <span>{ex.label}</span>
                                <small>{ex.id}</small>
                                <ArrowRight size={15} aria-hidden="true" />
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}
              </div>
            </section>

            <section className="elsewhere" aria-label="Other ways in">
              <a href="/topics/">
                <strong>Search by topic</strong>
                <span>Find rules, bills, hearings and testimony about a subject such as drinking water.</span>
              </a>
              <a href="/sources/">
                <strong>Browse all datasets</strong>
                <span>See every published table, its publisher and its downloads.</span>
              </a>
              <a href="/mcp/">
                <strong>Ask your AI instead</strong>
                <span>Connect SpicyGov to your assistant and ask in your own words.</span>
              </a>
            </section>
          </>
        ) : !loc.query && isOpen ? (
          paneContent
        ) : (
          <>
            {!hasSearchSplit && (
              <div className="results-header">
                <h1 className="summary">
                  {identifier ? (
                    <>
                      <q>{loc.query}</q>{' '}
                      {identifier.kind === 'member'
                        ? 'is a member ID'
                        : identifier.kind === 'committee'
                          ? 'is a committee code'
                          : identifier.kind === 'bill'
                            ? 'is a bill number'
                            : identifier.kind === 'docket'
                              ? 'is a rulemaking docket ID'
                              : identifier.kind === 'gao_report'
                                ? 'is a GAO report ID'
                                : identifier.kind === 'fr_citation'
                                  ? 'is a Federal Register citation'
                                  : identifier.kind === 'fr_document'
                                    ? 'is a Federal Register document number'
                                    : identifier.kind === 'rin'
                                      ? 'is a Regulation Identifier Number'
                                      : 'is a CRS report ID'}
                    </>
                  ) : pastedProfile ? (
                    <>Dashboard link</>
                  ) : totalMatches > 0 ? (
                    <>
                      {count(totalMatches)} {totalMatches === 1 ? 'dashboard matches' : 'dashboards match'} <q>{loc.query}</q>
                    </>
                  ) : loadingKinds.length > 0 ? (
                    <>
                      Searching dashboards for <q>{loc.query}</q>…
                    </>
                  ) : hasCoverageGaps ? (
                    <>
                      No matches in the directories that loaded for <q>{loc.query}</q>
                    </>
                  ) : (
                    <>
                      No dashboard is named <q>{loc.query}</q>
                    </>
                  )}
                </h1>

                {loadingKinds.length > 0 && (
                  <p className="load-status" role="status">
                    Checking {loadingKinds.map(k => kindInfo[k].title.toLowerCase()).join(', ')}…
                  </p>
                )}

                {hasCoverageGaps && (
                  <div className="load-errors" role="alert">
                    <div>
                      <strong>Search coverage is incomplete.</strong>
                      <ul>
                        {catalogError && <li>Published catalog: {catalogError}</li>}
                        {failedKinds.map(f => (
                          <li key={f.kind}>
                            {kindInfo[f.kind].title}: {f.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (needsCatalogReload) setCatalogRetry(n => n + 1);
                        setRetryTick(n => n + 1);
                      }}
                    >
                      Retry
                    </button>
                  </div>
                )}

                {groupedResults.length > 1 && (
                  <div className="filters" role="group" aria-label="Filter by dashboard kind">
                    <button
                      type="button"
                      aria-pressed={activeKind === 'all'}
                      onClick={() => navigate(loc.query, 'all')}
                    >
                      All<span>{count(totalMatches)}</span>
                    </button>
                    {groupedResults.map(group => (
                      <button
                        key={group.kind}
                        type="button"
                        aria-pressed={activeKind === group.kind}
                        onClick={() => navigate(loc.query, group.kind)}
                      >
                        {kindInfo[group.kind].shortTitle}
                        <span>{count(group.total)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="columns">
              <div className="results" aria-label="Search results">
                {hasSearchSplit && (
                  <div className="list-head">
                    <span>
                      {compactCount > 0 ? (
                        <>
                          <strong>
                            {count(compactCount)} {compactCount === 1 ? 'result' : 'results'}
                          </strong>{' '}
                          for <q>{loc.query}</q>
                        </>
                      ) : loadingKinds.length > 0 ? (
                        <>Searching for <q>{loc.query}</q>…</>
                      ) : (
                        <>Results for <q>{loc.query}</q></>
                      )}
                    </span>
                    <button type="button" className="linkish" onClick={closeDashboard}>
                      Expand results
                    </button>
                  </div>
                )}

                <DirectMatch
                  identifier={identifier}
                  pastedHref={pastedProfile}
                  store={store}
                  tableMap={tableMap}
                  pendingCatalog={!catalogReady && !catalogError}
                  indexedBillIds={indexedEarlierBillIds}
                  anchorHref={anchorHref}
                  searchLinkFor={searchLinkFor}
                  onOpen={openDashboardFromResult}
                />

                {visibleGroups.map(group => {
                  const info = kindInfo[group.kind];
                  const showingAll = activeKind === group.kind;
                  const cap = showingAll ? expandedLimit : 5;
                  const slice = group.matches.slice(0, cap);
                  const remaining = group.total - slice.length;
                  return (
                    <section className="group" key={group.kind}>
                      <h2>
                        {identifier?.kind === 'bill' ? 'Earlier Congresses' : info.title}
                        <span>
                          {identifier?.kind === 'bill'
                            ? `${count(group.total)} indexed ${group.total === 1 ? 'bill' : 'bills'} with this number`
                            : `${count(group.total)} ${
                                group.kind === 'congress_bills'
                                  ? `matching ${group.total === 1 ? 'title' : 'titles'} (from ${count(congressTopicIndex.assets.legislative_subjects.rows)} indexed bills)`
                                  : `matching ${group.total === 1 ? 'name' : 'names'}`
                              }`}
                        </span>
                      </h2>
                      {slice.map(entry => {
                        const pHref = dashboardHref(tableMap.get(entry.kind), entry.row);
                        return (
                          <HitCard
                            key={entry.key}
                            entry={entry}
                            query={loc.query}
                            profileHref={pHref}
                            linkHref={searchLinkFor(pHref)}
                            isCurrent={Boolean(pHref && anchorHref === pHref)}
                            pending={!catalogReady && !catalogError}
                            onOpen={openDashboardFromResult}
                          />
                        );
                      })}
                      {remaining > 0 && (
                        <button
                          type="button"
                          className="more"
                          onClick={() => {
                            if (!showingAll) {
                              navigate(loc.query, group.kind, loc.open, { replace: Boolean(loc.open), trail });
                            } else {
                              setExpandedLimit(limit => limit + 25);
                            }
                          }}
                        >
                          {showingAll
                            ? `Show more ${info.title.toLowerCase()} (${count(remaining)} remaining)`
                            : `Show all ${count(group.total)} ${info.title.toLowerCase()}`}
                          <ArrowRight size={15} aria-hidden="true" />
                        </button>
                      )}
                    </section>
                  );
                })}

                {!identifier && !pastedProfile && totalMatches === 0 && loadingKinds.length === 0 && !hasCoverageGaps && (
                  <div className="none">
                    <h2>It may be a topic instead.</h2>
                    <p>
                      Dashboards match names, {count(congressTopicIndex.assets.legislative_subjects.rows)} indexed bill titles, bill numbers and citation IDs.
                      To find records <em>about</em> {loc.query},{' '}
                      <a href={`/topics/?${encodedQuery}`}>search rules, bills, hearings and testimony</a>.
                    </p>
                    <p>
                      Know an ID? Try a member ID (<code>E000295</code>), committee code (<code>hsag00</code>), bill (<code>H.R. 1</code>, <code>118-hr-8467</code>),
                      docket (<code>EPA-HQ-OW-2017-0300</code>), GAO report (<code>GAO-24-106123</code>), or citation (<code>89 FR 31962</code>).
                    </p>
                  </div>
                )}
              </div>

              {hasSearchSplit ? (
                paneContent
              ) : (
                <aside className="rail" aria-labelledby="rail-title">
                  <h2 id="rail-title">Search what the records say</h2>
                  <p>Dashboards match names, numbers and indexed bill titles. These search full regulatory and congressional text.</p>
                  <ul>
                    <li>
                      <a href={`/topics/?${encodedQuery}`}>
                        <strong>Federal rules</strong>
                        <span>Rules filed under or mentioning “{loc.query}”</span>
                        <ArrowRight size={16} aria-hidden="true" />
                      </a>
                    </li>
                    <li>
                      <a href={`/topics/?${encodedQuery}&source=congress`}>
                        <strong>Bills, hearings and testimony</strong>
                        <span>Subjects, hearing titles and witness statements</span>
                        <ArrowRight size={16} aria-hidden="true" />
                      </a>
                    </li>
                    <li>
                      <a href={`/sources/?${encodedQuery}`}>
                        <strong>All datasets</strong>
                        <span>Published tables and downloads matching “{loc.query}”</span>
                        <ArrowRight size={16} aria-hidden="true" />
                      </a>
                    </li>
                  </ul>
                  <div className="ai">
                    <p>
                      <strong>Ask your AI</strong>
                      “{aiPrompt}”
                    </p>
                    <CopyButton
                      key={aiPrompt}
                      value={aiPrompt}
                      label="Copy question for your AI assistant"
                      text="Copy question"
                      copiedText="Copied! Paste into chat"
                      showValueOnError
                    />
                  </div>
                </aside>
              )}
            </div>
          </>
        )}
      </main>

      <footer className="shell">
        <span aria-hidden="true">✳</span>
        <p>
          Made by <a href="https://www.linkedin.com/in/michael-deeb/" target="_blank" rel="noopener noreferrer">Michael Deeb</a> at{' '}
          <a href="https://tealwolf.consulting/" target="_blank" rel="noopener noreferrer">Tealwolf Consulting</a>,
          with support from <a href="https://www.civictechdc.org/" target="_blank" rel="noopener noreferrer">Civic Tech DC</a>.
        </p>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<SearchApp />);
