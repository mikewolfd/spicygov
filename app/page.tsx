"use client";
import { CopyDuckdb } from '../components/copy-duckdb';
import {
  ORGANIZATION_LOOKUP_DATE,
  ORGANIZATION_RELEASE_ID,
  buildOrganizationProfileHref,
  organizations,
  validateOrganizationReturn,
  withOrganizationTables,
  type OrganizationReturnContext,
} from '../lib/organization-profiles';
import { ProfilePage } from '../components/profile-page';
import { IdSearch } from '../components/profiles/id-search';
import { recordTitle } from '../components/profiles/record-links';
import { SiteHeader } from '../components/site-header';
import { InlineCodeText } from '../components/inline-code';
import { parseProfileHref, type ProfileRoute } from '../lib/profile-keys';
import { profileLinks } from '../lib/profile-links';
import tablePolicy from '../lib/profile-table-policy.json';
import type { PreparedProfile, PreparedTableRecord } from '../lib/prepared-profiles';
import type { NavigateProfile } from '../lib/profile-types';
import { SourceConnections } from '../components/source-connections';
import { BillPrintingSource } from '../components/bill-printing-source';
import { FinancialProfile } from '../components/financial-profile';
import { FecResearchProfile } from '../components/fec-research-profile';
import { LobbyingProfile } from '../components/lobbying-profile';
import { LobbyingQuarterlyProfile } from '../components/lobbying-quarterly-profile';
import { CitationPreviewLayer, RecordText, recordText } from '../components/record-text';
import { createCitationClickHandler, indexRecordInlineCitations, selectMarkedField } from '../lib/inline-citations';
import { readNavigationSource } from '../lib/navigation';
import { LOBBYING_TABLES, LOBBYING_BODY_NAVIGATION_ID } from '../lib/lobbying-navigation';
import { connectionCountStatus } from '../lib/connection-counts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Search,
  Table2,
  Network,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  ExternalLink,
  X,
  Menu,
  Link2,
  Columns3,
  Download,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
} from "lucide-react";
import { useCollection } from "@/lib/use-collection";
import { SpicyRegsReference } from "@/components/spicyregs-reference";
import { SharedBrowse } from "@/components/shared-browse";
import { TableProvenance } from "@/components/table-provenance";
import { createExplorerOpenHandler, useExplorerTools } from "@/lib/webmcp";
import {
  canReturnInHistory,
  makeHref,
  readLocation,
  reconcileLocation,
  type ExplorerHistoryState,
  type ExplorerReturnState,
  type LocationState,
  type View,
} from '@/lib/explorer-location';
import { requiresCatalogReload } from '@/lib/reader';
import type { RecordSort } from '@/lib/record-sort';
import {displayFilter} from '@/lib/profile-key-rules';
import {completeIdentity,type LookupResult} from '@/lib/record-lookup';
import {physicalPublicationIdentity, subjectBinding} from '@/lib/reader-binding';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  publicationDate,
  tableMetadataMessage,
  defaultColumns,
  count,
  compact,
  display,
  related,
  isIncomingJoin,
  joinTarget,
  uniqueTables,
  connectionFilters,
  connectionLabel,
  noConnectionsMessage,
  pretty,
  recordDatasets,
  tableEyebrow,
  tableCountUnit,
  type Collection,
  type Dataset,
  type Row,
  type Filter,
  type Join,
} from "@/lib/catalog";
const datasetSections = [
  { name: "Congress", description: "Bills, members & votes" },
  { name: "Regulation", description: "Agencies, rules & comments" },
  { name: "Elections", description: "Campaigns & political money" },
  { name: "Law & courts", description: "Laws, codes & court records" },
  { name: "Organizations", description: "Profiles, relationships & IDs" },
];
function emptyExplanation(table: Dataset) {
  if (table.kind === "empty" && table.id === "financial_changes" && table.emptyReason &&
      table.coverage?.includes("section_diff_items.financial_from_amounts")) {
    return "Amount pairing is disabled. See financial_from_amounts and financial_to_amounts in section_diff_items for the reported figures.";
  }
  return table.emptyReason || "This publication contains no rows for this table.";
}

const inlineCode = (text: string) => <InlineCodeText text={text} />;

// Fades the table's right edge while columns remain clipped, so a cut-off header reads as scrollable.
function ScrollCue({scrollRef}: {scrollRef: RefObject<HTMLDivElement | null>}) {
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => setClipped(scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [scrollRef]);
  return <span className="scroll-cue" data-clipped={clipped || undefined} aria-hidden="true" />;
}

function shortSummary(table: Dataset) {
  return (
    (table.summary.length > 160
      ? table.summary.slice(0, 157).replace(/\s+\S*$/, "") + "…"
      : table.summary || "Explore the published records and their fields.")
  );
}
function ProfileLink({href, onNavigate, children}: {
  href: string; onNavigate: NavigateProfile; children: React.ReactNode;
}) {
  return <a href={href} className="cell-link" title={href.endsWith('&view=collection') ? 'View matching records' : 'View full profile'} onClick={event => {
    event.stopPropagation();
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href);
  }}>{children}</a>;
}

type ProfileReader = (collection: Collection, table: Dataset, filters: Filter[], signal: AbortSignal) =>
  Promise<PreparedProfile | PreparedTableRecord | undefined>;

type ExplorerProps = {
  readProfile?: ProfileReader;
  readTable?: ProfileReader;
  readIndex?: ProfileReader;
  indexManifest?: string;
  tableManifest?: string;
};

function preparedBinding(collection: Collection, id: string, tableManifest?: string) {
  const children = tableManifest
    ? tablePolicy.relations.filter(r => r.parent === id).map(r => r.child)
    : id === 'members' ? ['member_terms', 'congress_bills'] : ['bill_actions'];
  const dependencies = new Set([id, ...children]);
  return [
    tableManifest,
    collection.tables.filter(t => dependencies.has(t.id))
      .map(t => [subjectBinding(t), t.bytes, t.metadataState, t.recordIdentity, t.category,
        t.family, t.prefix, t.memberManifest, t.memberCount]),
    collection.joins.filter(j => j.parent === id && children.includes(j.child)),
  ];
}

export default function Explorer({readProfile, readTable, tableManifest, readIndex, indexManifest}: ExplorerProps = {}) {
  const [location, setLocation] = useState(() => readLocation()),
    [search, setSearch] = useState("");
  const [list, setList] = useState<{ binding: string; rows: Row[]; positions: number[]; done: boolean } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true),
    [progress, setProgress] = useState(0),
    [next, setNext] = useState(0),
    [done, setDone] = useState(false);
  const [columns, setColumns] = useState<string[]>([]),
    [recordState, setRecord] = useState<{
      binding: string;
      row: Row | null;
      busy: boolean;
      error?: string;
      lookup?: LookupResult;
      previews?: PreparedProfile['sections'];
      preparedTable?: PreparedTableRecord;
      progress?: number;
    } | null>(null),
    [connectionField, setConnectionField] = useState<string | null>(null),
    [mobile, setMobile] = useState(false),
    [retry, setRetry] = useState(0),
    [scanRetry, setScanRetry] = useState(0);
  const [filterOpen, setFilterOpen] = useState(false),
    [filterColumn, setFilterColumn] = useState(""),
    [filterValue, setFilterValue] = useState("");
  const worker = useRef<Worker | null>(null),
    recordWorker = useRef<Worker | null>(null);
  const listRunning = useRef(false);
  const activeScanSeq = useRef(1);
  const [scanIntent, setScanIntent] = useState<{
    id: number;
    table: string;
    filters: Filter[];
    isTool: boolean;
  }>({ id: 1, table: location.id, filters: location.filters, isTool: false });
  const [settledScanId, setSettledScanId] = useState(0);
  const locationRef = useRef(location);
  locationRef.current = location;
  const pendingProfile = useRef<AbortController | null>(null);
  const lookupWorker=useRef<Worker|null>(null),lookupRunning=useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const dataScrollRef = useRef<HTMLDivElement>(null);
  const selectedPosition = useRef<number | undefined>(undefined);
  const restoring = useRef<{location: LocationState; publicationId: string; state: ExplorerReturnState} | null>(null);
  const recordScrollRef = useRef<HTMLDivElement>(null);
  const previewDismissRef = useRef<(() => boolean) | null>(null);
  const published = useCollection(retry);
  const tables = useMemo(() => published.tables.length ? withOrganizationTables(published.tables) : published.tables, [published.tables]);
  const collection = {...published, tables};
  const { tables: catalog, joins, navigation = [], metadata, error: catalogError, warnings: publicationWarnings = [], publicationsPending } = collection;
  const profilePending = !catalogError && (publicationsPending || metadata?.state === 'loading');
  const profile: ProfileRoute | undefined = !location.profileHref ? undefined
    : profilePending ? {kind: 'unavailable', reason: 'Checking the publication…'}
    : parseProfileHref(catalog, location.profileHref);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const table = profile && !('id' in profile) ? undefined : catalog.find(t => t.id === location.id),
    connections = table ? related(table.id, joins) : [];
  // Groups use the list reader in ProfilePage. Only complete record routes use a row reader.
  const tablePin = table && profile && 'href' in profile &&
    Object.hasOwn(profile.kind === 'collection' ? tablePolicy.groups : tablePolicy.tables, table.id)
    ? tableManifest : undefined;
  let prepared: ProfileReader | undefined, indexPin: string | undefined;
  if (profile?.kind === 'profile' && table) {
    if (table.id === 'members' || table.id === 'congress_bills') prepared = readProfile;
    else if (Object.hasOwn(tablePolicy.tables,table.id)) prepared = tablePin ? readTable : undefined;
    else if (indexManifest && table.family !== "spicyentities") {
      indexPin = indexManifest;
      prepared = readIndex;
    }
  }
  const previewBinding = table && (prepared || tablePin)
    ? preparedBinding(collection, table.id, tablePin ?? indexPin) : undefined;
  // A delayed lookup reply must never cross from one key to another in the same file.
  const activeBinding = table && profile && 'href' in profile
    ? JSON.stringify([subjectBinding(table), table.recordIdentity, profile.href, previewBinding])
    : table ? subjectBinding(table) : undefined;
  const activeBindingRef = useRef(activeBinding);
  const locationBeforeReconciliation = useRef<LocationState | null>(null);
  // Worker callbacks need the committed binding before passive cleanup runs.
  useLayoutEffect(() => {
    activeBindingRef.current = activeBinding;
    return () => { activeBindingRef.current = undefined; };
  }, [activeBinding]);
  useLayoutEffect(() => {
    const nextLoc = reconcileLocation(location, table, window.history);
    if (nextLoc !== location) {
      locationBeforeReconciliation.current = location;
      locationRef.current = nextLoc;
      setLocation(nextLoc);
    }
  }, [location, table]);
  useLayoutEffect(() => {
    if (!location.profileHref || !mainRef.current) return;
    mainRef.current.scrollTop = 0;
    mainRef.current.focus({preventScroll: true});
  }, [location.profileHref]);
  const activeList = !profile && list?.binding === activeBinding ? list : null;
  const rows = activeList?.rows ?? [];
  const positions = activeList?.positions ?? [];
  const listPending = !profile && !activeList && !location.detail && (table ? table.recordsAvailable !== false : !!publicationsPending);
  const displayError = (listPending ? "" : error) || catalogError;
  const displayBusy = (busy || listPending) && !catalogError;
  const activeRecordState = recordState?.binding === activeBinding ? recordState : null;
  const record = profile ? null : activeRecordState?.row ?? null;
  const recordBusy = activeRecordState?.busy ?? false;
  const recordError = activeRecordState?.error ?? "";
  const lookup = activeRecordState?.lookup;
  const lookupProgress = activeRecordState?.progress ?? 0;
  const profiles = profileLinks(collection, table);
  const destinations = uniqueTables(catalog);
  const outgoingRecordConnections=connections.filter(join=>!isIncomingJoin(join,location.id));
  const sourceConnections = table ? navigation.filter(s=>s.source===table.id||s.targets.some(t=>t.table===table.id)) : [];
  const availableColumns = table
    ? new Set(table.columns.map((column) => column.name))
    : undefined;
  const survivingColumns = availableColumns
    ? columns.filter((column) => availableColumns.has(column))
    : columns;
  const activeColumns = survivingColumns.length
    ? survivingColumns
    : table
      ? defaultColumns(table)
      : [];
  function navigate(state: LocationState, preserveScanIntent = false, organizationReturn?: OrganizationReturnContext) {
    const prev = locationRef.current;
    const scopeChanged =
      state.id !== prev.id ||
      JSON.stringify(state.filters) !== JSON.stringify(prev.filters) ||
      JSON.stringify(state.sort) !== JSON.stringify(prev.sort) ||
      JSON.stringify(state.connection) !== JSON.stringify(prev.connection);
    const scanDepsChanged =
      scopeChanged ||
      state.cursor !== prev.cursor ||
      state.profileHref !== prev.profileHref ||
      state.bounded !== prev.bounded ||
      Boolean(state.detail) !== Boolean(prev.detail);
    if (scopeChanged) state = { ...state, trail: [] };
    if (
      (state.mark || state.markText || state.markField) &&
      state.mark === prev.mark &&
      (!state.detail || scopeChanged || state.cursor !== prev.cursor || state.view !== prev.view)
    ) {
      state = { ...state, mark: undefined, markText: undefined, markField: undefined };
    }
    locationRef.current = state;
    const publicationId = state.id === prev.id ? window.history.state?.publicationId : undefined;
    const historyState: ExplorerHistoryState & { organizationReturn?: OrganizationReturnContext } = {
      ...(state.detail && state.from ? { explorerReturn: true } : {}),
      ...(publicationId ? { publicationId } : {}),
      ...(organizationReturn ? { organizationReturn } : {}),
    };
    window.history.pushState(historyState, "", makeHref(state));
    setLocation(state);
    if (!preserveScanIntent && scanDepsChanged) {
      const nextId = ++activeScanSeq.current;
      setScanIntent({ id: nextId, table: state.id, filters: state.filters, isTool: false });
    }
    if (state.id !== prev.id) {
      setColumns([]);
      setSearch("");
      if (listRef.current) listRef.current.scrollTop = 0;
    }
    setRecord(null);
    stopRecordRead();
    stopLookup();
    setMobile(false);
    setError("");
  }
  function openProfile(href: string) {
    if (!href.startsWith('/?')) return;
    const next = readLocation(href.slice(1));
    if (next.profileHref && next.profileHref === location.profileHref) return;
    if (!profile && table) {
      const returnState: ExplorerReturnState = {
        search, columns, sidebarTop: listRef.current?.scrollTop ?? 0,
        top: dataScrollRef.current?.scrollTop ?? 0, left: dataScrollRef.current?.scrollLeft ?? 0,
        drawerTop: recordScrollRef.current?.scrollTop,
        position: record && !location.detail ? selectedPosition.current : undefined,
        field: connectionField ?? undefined,
      };
      window.history.replaceState({...window.history.state, returnState}, '');
    }
    if (next.detail && table) next.from = table.label;
    let orgReturn: OrganizationReturnContext | undefined;
    if (profile?.kind === 'profile' && table?.id === organizations && activeRecordState?.row &&
        ['usaspending_transactions', 'usaspending_recipients', 'sam_entities', 'irs990_filings', 'irs990_grants', 'fec_committee_history', 'sec_filings', 'sec_reported_facts'].includes(next.id)) {
      const orgRow = activeRecordState.row;
      const orgId = typeof orgRow.org_id === 'string' ? orgRow.org_id : '';
      const orgHref = buildOrganizationProfileHref(orgId);
      if (orgHref) {
        orgReturn = validateOrganizationReturn({
          href: orgHref,
          orgId,
          canonicalName: typeof orgRow.canonical_name === 'string' ? orgRow.canonical_name : orgId,
          lookupDate: typeof orgRow.as_of === 'string' ? orgRow.as_of.slice(0, 10) : ORGANIZATION_LOOKUP_DATE,
          releaseId: ORGANIZATION_RELEASE_ID,
          recipientUei: typeof orgRow.uei === 'string' ? orgRow.uei : undefined,
        });
      }
    }
    navigate(next, false, orgReturn);
  }
  function stopProfileLookup() {
    disposeLookup();
    if (activeBinding) setRecord({ binding: activeBinding, row: null, busy: false, error: 'Lookup stopped. Retry to check this identifier.' });
  }
  function choose(id: string) {
    navigate({ id, filters: [], cursor: 0, view: "records" });
  }
  function switchView(view: View) {
    navigate({ ...location, view });
  }
  function applyFilter(column: string, value: string) {
    if (!column || !value) return;
    navigate({
      ...location,
      filters: [
        ...location.filters.filter((f) => f.column !== column),
        { column, value },
      ],
      cursor: 0,
    });
    setFilterOpen(false);
  }
  function removeFilter(target: Filter) {
    navigate({
      ...location,
      filters: location.filters.filter((x) => x !== target),
      cursor: 0,
    });
  }
  function clearFilters() {
    navigate({
      ...location,
      filters: [],
      connection: undefined,
      cursor: 0,
      from: undefined,
    });
  }
  function toggleColumn(column: string, checked: boolean) {
    const nextId = ++activeScanSeq.current;
    setScanIntent({
      id: nextId,
      table: locationRef.current.id,
      filters: locationRef.current.filters,
      isTool: false,
    });
    setColumns(
      checked
        ? [...activeColumns, column]
        : activeColumns.filter((n) => n !== column),
    );
  }
  function sortBy(column: string) {
    const current = location.sort;
    const sort: RecordSort | undefined = current?.column !== column
      ? {column, direction: 'asc'}
      : current.direction === 'asc' ? {column, direction: 'desc'} : undefined;
    navigate({...location, sort, cursor: 0});
  }
  function clearSort() {
    navigate({ ...location, sort: undefined, cursor: 0 });
  }
  function previousPage() {
    navigate({
      ...location,
      cursor: location.trail?.at(-1) ?? 0,
      trail: location.trail?.slice(0, -1) ?? [],
    });
  }
  function nextPage() {
    navigate({
      ...location,
      cursor: next,
      trail: [...(location.trail ?? []), location.cursor],
    });
  }
  function showRelatedRecords() {
    navigate({ ...location, detail: undefined, mark: undefined, markText: undefined, markField: undefined });
  }
  function closeRecordDrawer() {
    restoring.current = null;
    stopRecordRead();
    stopLookup();
    setRecord(null);
    if (location.detail) {
      if (canReturnInHistory(location, window.history.state, window.history.length)) window.history.back();
      else showRelatedRecords();
    } else {
      clearMarkLocation();
    }
  }
  function restartListScan(advanceIntent = false) {
    if (advanceIntent) {
      const nextId = ++activeScanSeq.current;
      setScanIntent({
        id: nextId,
        table: locationRef.current.id,
        filters: locationRef.current.filters,
        isTool: false,
      });
    }
    setBusy(true);
    setError("");
    setDone(false);
    setScanRetry((n) => n + 1);
  }
  function retryRead() {
    const needsCatalogReload =
      Boolean(catalogError) ||
      !table ||
      table.recordsAvailable === false ||
      table.metadataState === "unavailable" ||
      publicationWarnings.length > 0 ||
      (location.profileHref && requiresCatalogReload(recordError)) ||
      requiresCatalogReload(error);
    if (needsCatalogReload) {
      setRetry((n) => n + 1);
    }
    if (!needsCatalogReload || !listRunning.current || Boolean(error)) {
      restartListScan(true);
    }
  }
  useEffect(() => {
    const pop = () => {
      const saved = readLocation();
      const currentTable = catalogRef.current.find(d => d.id === saved.id);
      const nextLoc = reconcileLocation(saved, currentTable, window.history);
      locationRef.current = nextLoc;
      const nextId = ++activeScanSeq.current;
      setScanIntent({ id: nextId, table: nextLoc.id, filters: nextLoc.filters, isTool: false });
      const savedUI: ExplorerReturnState | undefined = currentTable && currentTable.recordsAvailable !== false
        ? window.history.state?.returnState : undefined;
      restoring.current = savedUI && currentTable
        ? {location: nextLoc, publicationId: physicalPublicationIdentity(currentTable), state: savedUI}
        : null;
      setLocation(nextLoc);
      setColumns(savedUI?.columns ?? []);
      if (savedUI) setSearch(savedUI.search);
      stopRecordRead();
      stopLookup();
      setRecord(null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    if (location.profileHref) {
      setBusy(false);
      setList(null);
      setDone(false);
      return;
    }
    // A layout effect can replace this render's saved position before the scan starts.
    if (locationBeforeReconciliation.current === location) return;
    if (!table && (!catalog.length || publicationsPending)) {
      return;
    }
    // Bind this effect strictly to its own committed render's `scanIntent` state so
    // an older delayed passive effect can never discard or supersede a newer WebMCP
    // request before the newer render commits.
    const toolMatchesRender =
      !scanIntent.isTool ||
      (scanIntent.table === location.id &&
        JSON.stringify(scanIntent.filters) === JSON.stringify(location.filters) &&
        location.cursor === 0 &&
        !location.sort &&
        !location.connection &&
        !location.detail);
    const scanSeq = toolMatchesRender ? scanIntent.id : ++activeScanSeq.current;
    if (!table || !activeBinding) {
      setList(null);
      setBusy(false);
      setDone(false);
      setError(
        "This dataset is not in the current publication. Choose a dataset from the collection.",
      );
      setSettledScanId(scanSeq);
      return;
    }
    if (table.recordsAvailable === false) {
      setBusy(false);
      setList(null);
      setDone(false);
      setError('Records are paused until the physical fields match this data release. You can still download the published file or reload the catalog.');
      setSettledScanId(scanSeq);
      return;
    }
    if (location.detail) {
      setBusy(false);
      setList(null);
      setError('');
      setSettledScanId(scanSeq);
      return;
    }
    const missingFilters = availableColumns?.size
      ? location.filters.filter(filter => !availableColumns.has(filter.column)).map(filter => filter.column)
      : [];
    if (missingFilters.length) {
      setList({ binding: activeBinding, rows: [], positions: [], done: false });
      setBusy(false);
      setDone(false);
      setSettledScanId(scanSeq);
      setError(`Remove the filter chips for ${missingFilters.join(', ')} to read matching records. These fields are unavailable in this publication.`);
      return;
    }
    const binding = activeBinding;
    setBusy(true);
    setList({ binding, rows: [], positions: [], done: false });
    setError("");
    setProgress(location.sort ? 0 : location.cursor);
    setDone(false);
    const w = worker.current ?? new Worker(new URL('../lib/parquet.worker.ts', import.meta.url), { type: "module" });
    worker.current = w;
    listRunning.current = true;
    let active = true;
    w.onmessage = (e) => {
      if (!active || worker.current !== w || activeBindingRef.current !== binding) return;
      const d = e.data;
      if (d.type === "progress") setProgress(d.scanned);
      if (d.type === "result") {
        listRunning.current = false;
        setList({ binding, rows: d.rows, positions: d.positions, done: Boolean(d.done) });
        setNext(d.cursor);
        setDone(d.done);
        setError("");
        setBusy(false);
        setSettledScanId(scanSeq);
      }
      if (d.type === "error") {
        listRunning.current = false;
        w.terminate();
        worker.current = null;
        setError(`We couldn’t read this file. ${d.message}`);
        setDone(false);
        setBusy(false);
        setSettledScanId(scanSeq);
      }
    };
    w.onerror = () => {
      if (!active || worker.current !== w || activeBindingRef.current !== binding) return;
      listRunning.current = false;
      w.terminate();
      worker.current = null;
      setError("The Parquet reader stopped. Try reloading this dataset.");
      setDone(false);
      setBusy(false);
      setSettledScanId(scanSeq);
    };
    w.postMessage({
      table,
      columns: activeColumns,
      filters: location.filters,
      cursor: location.cursor,
      sort: location.sort,
      connection: location.connection,
      navigation: navigation.find(s=>s.id===location.connection?.id),
      maxScanRows: location.bounded || (location.filters.length && LOBBYING_TABLES.includes(table.id)) ? 250000 : undefined,
    });
    return () => {
      active = false;
      w.onmessage = null;
      w.onerror = null;
      if (listRunning.current) {
        w.terminate();
        worker.current = null;
        listRunning.current = false;
      }
    };
  }, [
    // Descriptions arriving must not cancel or restart an in-progress file scan.
    activeBinding,
    table ? false : publicationsPending,
    location.id,
    location.profileHref,
    location.bounded,
    location.detail,
    JSON.stringify(location.filters),
    JSON.stringify(location.connection),
    JSON.stringify(location.connection ? navigation.find(s=>s.id===location.connection?.id) : null),
    location.cursor,
    Boolean(location.trail?.length),
    location.sort?.column,
    location.sort?.direction,
    JSON.stringify(activeColumns),
    scanRetry,
    scanIntent.id,
  ]);
  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
    listRunning.current = false;
    stopRecordRead();
    disposeLookup();
  }, []);
  function stopRecordRead() {
    const w = recordWorker.current;
    if (!w) return;
    recordWorker.current = null;
    w.onmessage = null;
    w.onerror = null;
    w.terminate();
  }
  function stopLookup() {
    if (pendingProfile.current || lookupRunning.current) {
      disposeLookup();
      return;
    }
    const w = lookupWorker.current;
    if (!w) return;
    w.onmessage = null;
    w.onerror = null;
  }
  function disposeLookup() {
    pendingProfile.current?.abort();
    pendingProfile.current = null;
    const w = lookupWorker.current;
    if (!w) return;
    w.onmessage = null;
    w.onerror = null;
    lookupRunning.current = false;
    lookupWorker.current = null;
    w.terminate();
  }
  function findRecord(cursor = 0, positions: number[] = []) {
    if (!table || !activeBinding || activeBindingRef.current !== activeBinding) return;
    const binding = activeBinding;
    stopRecordRead();
    if (lookupRunning.current) stopLookup();
    setRecord({ binding, row: null, busy: true, progress: cursor });
    setConnectionField(null);
    const w = lookupWorker.current ?? new Worker(new URL('../lib/parquet.worker.ts', import.meta.url), { type: 'module' });
    lookupWorker.current = w;
    lookupRunning.current = true;
    const isCurrent = () =>
      lookupWorker.current === w && w.onmessage === onMessage &&
      lookupRunning.current && activeBindingRef.current === binding;
    const onMessage = (e: MessageEvent) => {
      if (!isCurrent()) return;
      const data = e.data;
      if (data.type === 'progress') setRecord({ binding, row: null, busy: true, progress: data.scanned });
      if (data.type === 'lookup') {
        setRecord({ binding, row: data.row ?? null, busy: false, lookup: data });
        lookupRunning.current = false;
      }
      if (data.type === 'error') {
        setRecord({ binding, row: null, busy: false, error: data.message });
        lookupRunning.current = false;
      }
    };
    w.onmessage = onMessage;
    w.onerror = () => {
      if (!isCurrent()) return;
      setRecord({ binding, row: null, busy: false, error: 'The record lookup stopped. Retry this lookup.' });
      disposeLookup();
    };
    const filters = profile?.kind === 'profile' ? profile.filters : location.filters;
    w.postMessage({ type: 'lookup', table, filters, cursor, positions });
  }
  useEffect(() => {
    stopRecordRead();
    disposeLookup();
    setRecord(null);
  }, [activeBinding, table?.id, table?.fecCompatibility?.sha256]);
  useEffect(() => {
    if (!location.detail && profile?.kind !== 'profile') return;
    if (!table || table.recordsAvailable === false || table.metadataState === 'loading') return;
    if (prepared && activeBinding && profile?.kind === 'profile') {
      const controller = new AbortController();
      pendingProfile.current = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]);
      setRecord({binding: activeBinding, row: null, busy: true});
      // Missing, expired or unverifiable summaries use the same exact lookup as the drawer.
      // A stalled module import cannot observe the signal. Bound the whole operation.
      const expired = new Promise<undefined>(resolve =>
        signal.addEventListener('abort', () => resolve(undefined), {once:true}));
      const read = prepared(collection, table, profile.filters, signal).catch(() => undefined);
      Promise.race([expired,read]).then(result => {
        if (pendingProfile.current !== controller || activeBindingRef.current !== activeBinding) return;
        pendingProfile.current = null;
        if (!result || signal.aborted) return findRecord();
        setRecord({binding: activeBinding, row: result.row, busy: false,
          ...('sections' in result ? {previews: result.sections} : {preparedTable: result})});
      });
    } else findRecord();
    return () => stopLookup();
  }, [location.detail, location.profileHref, location.id, JSON.stringify(location.filters), activeBinding, JSON.stringify(table?.recordIdentity), table?.metadataState, scanRetry]);
  function clearMarkLocation() {
    if (!location.mark && !location.markText && !location.markField) return;
    const nextLoc: LocationState = {
      ...location,
      mark: undefined,
      markText: undefined,
      markField: undefined,
    };
    locationRef.current = nextLoc;
    window.history.replaceState(window.history.state, "", makeHref(nextLoc));
    setLocation(nextLoc);
  }
  function openRecord(row: Row, index: number, field?: string) {
    const position = positions[index];
    if (!table || !activeBinding || activeBindingRef.current !== activeBinding ||
      !activeList || activeList.rows[index] !== row || position === undefined) return;
    const binding = activeBinding;
    clearMarkLocation();
    selectedPosition.current = position;
    setConnectionField(field ?? null);
    setRecord({ binding, row, busy: true });
    stopRecordRead();
    stopLookup();
    const w = new Worker(new URL('../lib/parquet.worker.ts', import.meta.url), { type: "module" });
    recordWorker.current = w;
    w.onmessage = (e) => {
      if (recordWorker.current !== w || activeBindingRef.current !== binding) return;
      if (e.data.type === "result") {
        setRecord({ binding, row: e.data.rows[0] ?? row, busy: false });
        stopRecordRead();
      }
      if (e.data.type === "error") {
        setRecord({ binding, row, busy: false, error: "Could not load the remaining fields. Close this record and try again." });
        stopRecordRead();
      }
    };
    w.onerror = () => {
      if (recordWorker.current !== w || activeBindingRef.current !== binding) return;
      setRecord({ binding, row, busy: false, error: "The record reader stopped. Close this record and try again." });
      stopRecordRead();
    };
    w.postMessage({
      table,
      columns: table.columns.map((c) => c.name),
      filters: [],
      cursor: position,
      limit: 1,
    });
  }
  // Restore only after the matching publication and list have been read. A
  // saved physical position is never reused as a record identity.
  useLayoutEffect(() => {
    const pending = restoring.current;
    if (!pending) return;
    if (pending.location !== location || !table || pending.publicationId !== physicalPublicationIdentity(table)) {
      restoring.current = null;
      return;
    }
    const state = pending.state;
    if (listRef.current) listRef.current.scrollTop = state.sidebarTop;
    if (!location.detail) {
      if (!activeList || busy || scanIntent.id !== settledScanId) return;
      if (dataScrollRef.current) {
        dataScrollRef.current.scrollTop = state.top;
        dataScrollRef.current.scrollLeft = state.left;
      }
      if (state.position !== undefined && !record) {
        const index = positions.indexOf(state.position);
        if (index >= 0) {
          // Only scroll restoration may remain pending while the drawer loads.
          pending.state = {...state, position: undefined};
          openRecord(rows[index], index, state.field);
          return;
        }
      }
    }
    if (state.drawerTop !== undefined && !recordError && (recordBusy || location.detail && !record)) return;
    if (recordScrollRef.current) recordScrollRef.current.scrollTop = state.drawerTop ?? 0;
    restoring.current = null;
  }, [location, table, activeList, busy, scanIntent.id, settledScanId, activeRecordState]);
  function follow(join: Join, row: Row) {
    const t = joinTarget(join, location.id);
    const target = destinations.get(t.id);
    const filters = connectionFilters(join, location.id, row);
    if (!target || !filters) return;
    const route = profiles?.reference(join, row);
    if (route) return openProfile(route.href);
    navigate({
      id: t.id,
      filters,
      cursor: 0,
      view: "records",
      from: table?.label,
      detail: join.child===location.id&&join.direction!=='incoming'&&completeIdentity(target,filters)||undefined,
    });
  }
  function browse(id: string, filters: Filter[], connection?: import("../lib/navigation").Connection,detail?:boolean) {
    navigate({id, filters, connection, cursor: 0, view: "records", from: table?.label,detail:detail&& !connection||undefined});
  }
  function cancel() {
    if (worker.current) { worker.current.onmessage = null; worker.current.onerror = null; }
    worker.current?.terminate();
    worker.current = null;
    listRunning.current = false;
    setBusy(false);
    setError("Reading stopped. Retry to finish checking this dataset.");
    setDone(false);
    setSettledScanId(scanIntent.id);
  }
  useExplorerTools(
    published.tables,
    {
      id: location.id,
      filters: location.filters,
      busy: profile ? false : busy || listPending,
      error: profile ? 'A profile is open. Open a dataset to read table rows.' : listPending ? "" : error,
      rows,
      columns: activeColumns,
      sort: location.sort,
      complete: Boolean(activeList?.done && done),
      ...(catalogError ? { catalogError } : {}),
      activeScanId: activeScanSeq.current,
      scanId: settledScanId,
    },
    createExplorerOpenHandler({
      getLocation: () => locationRef.current,
      allocateScanId: (id, filters) => {
        const nextId = ++activeScanSeq.current;
        setScanIntent({ id: nextId, table: id, filters, isTool: true });
        return nextId;
      },
      navigate: (next) => navigate(next, true),
      restartScan: () => restartListScan(false),
    }),
  );
  const datasets = recordDatasets(catalog);
  const matching = datasets.filter((t) =>
    (t.label + " " + t.id).toLowerCase().includes(search.toLowerCase()),
  );
  const drawerProfile = record && !recordBusy && !recordError && !profile ? profiles?.record(record) : undefined;
  const sidebar = (
    <>
      <div className="sidebar-heading">
        <span>THE COLLECTION</span>
        <span>{datasets.length || "…"}</span>
      </div>
      <div className="search-wrap">
        <Search size={16} />
        <Input
          aria-label="Find a dataset"
          placeholder="Find a dataset…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {search.trim() && <a className="topic-entry-link" href={'/topics/?' + new URLSearchParams({q: search.trim()})}>
        Search records for “{search.trim()}”
      </a>}
      <nav className="section-shortcuts" aria-label="Jump to dataset section">
        <span className="section-shortcuts-label">JUMP TO SECTION</span>
        <div>
          {datasetSections.map(({ name }, index) => (
            <button
              type="button"
              key={name}
              disabled={!matching.some((t) => t.group === name)}
              onClick={(event) => {
                const panel = event.currentTarget.closest(".sidebar, .mobile-sidebar");
                const list = panel?.querySelector<HTMLElement>(".dataset-list");
                const section = list?.querySelector<HTMLElement>(`[data-section="${index}"]`);
                if (!list || !section) return;
                const top = section.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
                section.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
                list.scrollTo({ top, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
              }}
            >{name}<span aria-hidden="true">↓</span></button>
          ))}
        </div>
      </nav>
      <div className="dataset-list" ref={listRef}>
        {datasetSections.map(
          ({ name: group, description }, index) => {
            // Published datasets lead; empty placeholders follow in their catalog order.
            const inGroup = matching.filter((t) => t.group === group);
            const items = [...inGroup.filter((t) => t.rows > 0), ...inGroup.filter((t) => !(t.rows > 0))];
            return items.length ? (
              <section key={group} data-section={index} aria-label={group}>
                <div className="dataset-section-heading">
                  <h2 tabIndex={-1}>{group}<span>{items.length}</span></h2>
                  <p>{description}</p>
                </div>
                {items.map((t) => (
                  <button
                    aria-current={t.id === location.id ? "page" : undefined}
                    className={`dataset-item${t.id === location.id ? " selected" : ""}${t.rows > 0 ? "" : " is-empty"}`}
                    key={t.id}
                    onClick={() => choose(t.id)}
                  >
                    <span>{t.label}</span>
                    <small>{compact(t.rows)}</small>
                  </button>
                ))}
              </section>
            ) : null;
          },
        )}
        {catalog.length > 0 && !matching.length && (
          <p className="small-empty">No datasets match “{search}”.</p>
        )}
      </div>
      <SpicyRegsReference />
    </>
  );
  // One header note replaces a "Not checked" pill and sentence on every card.
  const uncheckedCount = (status: ReturnType<typeof connectionCountStatus>) => status.state === 'unknown' && status.label === 'Not checked';
  const countsUnchecked = location.view === 'connections' && (
    connections.some(j => {
      const direction = isIncomingJoin(j, location.id) ? 'reverse' : 'forward';
      return uncheckedCount(connectionCountStatus({direction, capability: j.directions?.[direction],
        source: catalog.find(d => d.id === j.child), target: catalog.find(d => d.id === j.parent)}));
    }) || sourceConnections.some(s => s.targets.some(target => target.table !== '@value' && (['forward', 'reverse'] as const).some(direction =>
      (direction === 'forward' ? s.source === table?.id : target.table === table?.id)
      && uncheckedCount(connectionCountStatus({direction, capability: target.directions?.[direction],
        source: catalog.find(d => d.id === s.source), target: catalog.find(d => d.id === target.table),
        external: target.table === '@url', available: s.available !== false && target.available !== false})))))
  );
  const drawerTitle = table && record ? recordTitle(table, record) : '';
  return (
    <div className="app-shell">
      <a href="#explorer" className="skip-link">
        Skip to records
      </a>
      <SiteHeader active="explore" fullBleed
        rightSlot={<IdSearch tables={profilePending ? [] : catalog} onNavigate={openProfile} />} />
      <div className="workspace">
        <aside className="sidebar" aria-label="Datasets">
          {sidebar}
        </aside>
        <main ref={mainRef} tabIndex={-1} className={profile ? "main-pane profile-pane" : "main-pane"} id="explorer">
          {publicationWarnings.map(warning => <p className="metadata-status" role="status" key={warning}>{warning} <button onClick={retryRead}>Reload catalog</button></p>)}
          {profile ? (
            <ProfilePage key={activeBinding ?? location.profileHref} collection={collection} route={profile}
              previews={activeRecordState?.previews} tableManifest={tablePin}
              preparedTable={activeRecordState?.preparedTable}
              organizationReturn={typeof window !== 'undefined' ? validateOrganizationReturn(window.history.state?.organizationReturn) : undefined}
              table={table} row={activeRecordState?.row ?? null} lookup={lookup} progress={lookupProgress}
              busy={Boolean(profilePending || recordBusy || (profile.kind === 'profile' && !activeRecordState))}
              error={catalogError || recordError}
              onRetry={retryRead} onStop={stopProfileLookup}
              onContinue={() => findRecord(lookup?.cursor, lookup?.positions)} onNavigate={openProfile} />
          ) : <>
          <div className="breadcrumb">
            Collection <ChevronRight size={13} />
            {table?.group ?? "Congress"}
            {location.from && (
              <>
                <ChevronRight size={13} />
                <span>Via {location.from}</span>
              </>
            )}
          </div>
          <div className="page-heading">
            <div>
              <p className="eyebrow">{tableEyebrow(table)}</p>
              <h1>
                {table?.label ??
                  (catalog.length
                    ? "Dataset unavailable"
                    : "Congressional bills")}
              </h1>
            </div>
            <span className="table-glyph">
              <Table2 size={32} strokeWidth={1.3} />
            </span>
          </div>
          <p className="intro">
            {(table ? inlineCode(shortSummary(table)) : undefined) ??
              (displayError
                ? "Choose another dataset to keep exploring."
                : "Loading the published collection…")}
          </p>
          {table?.recordsAvailable === false ? <p className="metadata-status" role="status">Physical fields could not be confirmed for this release. <button onClick={retryRead}>Reload catalog</button></p> : table && tableMetadataMessage(table.metadataState) && <p className="metadata-status" role="status">{tableMetadataMessage(table.metadataState)} {table.metadataState === "unavailable" && <button onClick={retryRead}>Try again</button>}</p>}
          <div className="table-meta">
            <span>{table ? count(table.rows) : "—"} {table ? tableCountUnit(table) : 'records'}</span>
            <span>{table?.recordsAvailable === false ? "Fields unavailable" : `${table?.columns.length ?? "—"} fields`}</span>
            <span>{connections.length + sourceConnections.length} connections</span>
            {location.connection && <span>Exact source reference · {location.connection.values.join(' + ')}</span>}
            <span className="format-label">PARQUET</span>
            {table && !location.connection && <CopyDuckdb table={table} filters={location.filters}/>}
          </div>
          <Tabs
            value={location.view}
            onValueChange={(v) => switchView(v as View)}
            className="explorer-tabs"
          >
            <TabsList variant="line" className="view-tabs">
              <TabsTrigger value="records">
                <Table2 size={16} /> Records
              </TabsTrigger>
              <TabsTrigger value="connections">
                <Network size={16} /> Connections
              </TabsTrigger>
              <TabsTrigger value="about">
                <BookOpen size={16} /> About the data
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {table && <SharedBrowse key={table.id} table={table} catalog={catalog} filters={location.filters} onOpen={browse} />}
          {location.view === 'records'&&location.detail&&<div className="section-intro"><h2>Record view</h2><p>Checking this complete identity against the current publication.</p><Button variant="outline" onClick={showRelatedRecords}>Show related records</Button></div>}
          {location.view === "records" && !location.detail && (
            <>
              <div className="table-toolbar">
                <Button
                  className="mobile-menu"
                  variant="ghost"
                  size="sm"
                  onClick={() => setMobile(true)}
                >
                  <Menu /> Datasets
                </Button>
                <span className="table-name">{table?.id ?? location.id}</span>
                <div className="toolbar-actions">
                  <Popover open={filterOpen} onOpenChange={setFilterOpen}>
                    <PopoverTrigger asChild>
                      <Button variant="ghost" size="sm" disabled={!table}>
                        <SlidersHorizontal /> Filter
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="filter-popover" align="end">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          applyFilter(filterColumn, filterValue);
                        }}
                      >
                        <label htmlFor="filter-field">Field</label>
                        <NativeSelect
                          id="filter-field"
                          value={filterColumn}
                          onChange={(e) => setFilterColumn(e.target.value)}
                          required
                        >
                          <option value="">Choose a field</option>
                          {table?.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </NativeSelect>
                        <label htmlFor="filter-value">Equals</label>
                        <Input
                          id="filter-value"
                          value={filterValue}
                          onChange={(e) => setFilterValue(e.target.value)}
                          placeholder="Exact value"
                          required
                        />
                        <Button type="submit">Apply filter</Button>
                      </form>
                    </PopoverContent>
                  </Popover>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="ghost" size="sm" disabled={!table}>
                        <Columns3 /> Fields
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="field-popover">
                      <p className="popover-title">Visible fields</p>
                      {table?.columns.map((c) => (
                        <label key={c.name} className="field-option">
                          <Checkbox
                            checked={activeColumns.includes(c.name)}
                            disabled={
                              activeColumns.length === 1 &&
                              activeColumns.includes(c.name)
                            }
                            onCheckedChange={(checked) =>
                              toggleColumn(c.name, Boolean(checked))
                            }
                          />
                          <span>{c.name}</span>
                        </label>
                      ))}
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
              {location.sort && (
                <div className="sort-status">
                  <span>Sorted by <strong>{location.sort.column}</strong> · {location.sort.direction === 'asc' ? 'Ascending' : 'Descending'} · Missing values last</span>
                  <button onClick={clearSort} aria-label="Clear sort">Clear <X size={13} /></button>
                </div>
              )}
              {!!(location.filters.length || location.connection) && (
                <div className="filter-chips">
                  {location.filters.map((f) => (
                    <button
                      key={f.column}
                      title="Remove filter"
                      onClick={() => removeFilter(f)}
                    >
                      <span>
                        {f.column} = <b>{displayFilter(f)}</b>
                      </span>
                      <X size={13} />
                    </button>
                  ))}
                </div>
              )}
              {location.bounded && <p className="metadata-note">Each unsorted page checks up to 250,000 candidate rows. Sorting checks all matching files.</p>}
              <div className="data-frame">
              <div className="data-scroll" aria-busy={displayBusy} ref={dataScrollRef}>
                <table className="data-table">
                  <caption className="sr-only">
                    {table?.label} records. Open a record to see every field and
                    related datasets.
                  </caption>
                  <thead>
                    <tr>
                      <th className="row-num" scope="col">
                        #
                      </th>
                      {activeColumns.map((c) => (
                        <th
                          key={c}
                          scope="col"
                          aria-sort={location.sort?.column === c ? location.sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}
                          title={
                            table?.columns.find((x) => x.name === c)
                              ?.description
                          }
                        >
                          <button
                            className="column-sort"
                            aria-label={location.sort?.column === c && location.sort.direction === 'desc' ? `Restore original order for ${c}` : `Sort ${c} ${location.sort?.column === c ? 'descending' : 'ascending'}`}
                            onClick={() => sortBy(c)}
                          >
                            {c}
                            {location.sort?.column === c ? location.sort.direction === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" /> : <ArrowUpDown size={13} aria-hidden="true" />}
                          </button>
                          {connections.some((j) =>
                            joinTarget(j, location.id).local.includes(c),
                          ) && <Link2 size={12} className="column-link" />}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={positions[i]} onClick={() => openRecord(r, i)}>
                        <td className="row-num">
                          <button
                            aria-label={`Open record ${positions[i] + 1}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openRecord(r, i);
                            }}
                          >
                            {count(positions[i] + 1)}
                          </button>
                        </td>
                        {activeColumns.map((c) => {
                          const href = profiles?.field(r, c)?.href;
                          const links = connections.filter(
                            (j) =>
                              joinTarget(j, location.id).local.includes(c) &&
                              connectionFilters(j, location.id, r) !== null,
                          );
                          return (
                            <td key={c}>
                              {href ? (
                                <ProfileLink href={href} onNavigate={openProfile}>
                                  <RecordText column={c} value={r[c]} /><Link2 size={12} />
                                </ProfileLink>
                              ) : links.length ? (
                                <button
                                  className="cell-link"
                                  title="Explore this field’s connections"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRecord(r, i, c);
                                  }}
                                >
                                  <RecordText column={c} value={r[c]} />
                                  <Link2 size={12} />
                                </button>
                              ) : (
                                <span
                                  className={
                                    c.endsWith("_id") ? "identifier" : ""
                                  }
                                >
                                  <RecordText column={c} value={r[c]} />
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {displayBusy && (
                  <div className="loading-state" role="status">
                    <span className="loader" />
                    <span>
                      {location.sort
                        ? `Sorting ${location.filters.length ? 'matching' : 'all'} records · ${count(progress)} of ${table ? count(table.rows) : '…'} rows checked`
                        : location.filters.length || location.connection
                        ? `Finding matches · ${count(progress)} of ${table ? count(table.rows) : "…"} rows checked`
                        : "Reading Parquet…"}
                    </span>
                    <Button variant="ghost" size="sm" onClick={cancel}>
                      Stop
                    </Button>
                  </div>
                )}
                {displayError && (
                  <div role="alert" className="error-state">
                    <p>{displayError}</p>
                    <Button
                      variant="outline"
                      onClick={retryRead}
                    >
                      <RefreshCw /> Retry
                    </Button>
                  </div>
                )}
                {!displayBusy && !displayError && !rows.length && (
                  <div className="empty-state">
                    <Search size={28} />
                    <h2>
                      {table?.rows === 0
                        ? "No records in this publication"
                        : !done ? "No match in the checked records" : "No matching records"}
                    </h2>
                    <p>
                      {table?.rows === 0
                        ? emptyExplanation(table)
                        : !done ? "The search is incomplete. Choose Next to check more records." : "The selected values did not match any records in this publication."}
                    </p>
                    {!!(location.filters.length || location.connection) && (
                      <Button
                        variant="outline"
                        onClick={clearFilters}
                      >
                        Clear filters
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <ScrollCue scrollRef={dataScrollRef} />
              </div>
              <footer className="table-footer">
                <span aria-live="polite">
                  {displayBusy
                    ? "Reading…"
                    : `${count(rows.length)} ${location.filters.length || location.connection ? "matching " : ""}${rows.length === 1 ? "row" : "rows"} on this page${table ? ` · ${count(table.rows)} total` : ""}${done && !displayError ? " · End of results" : !done && !displayError && rows.length < 40 ? " · Search incomplete; choose Next" : ""}`}
                </span>
                <div className="pagination">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={displayBusy || location.cursor === 0}
                    onClick={previousPage}
                  >
                    <ChevronLeft /> Previous
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={displayBusy || done || !!displayError}
                    onClick={nextPage}
                  >
                    Next <ChevronRight />
                  </Button>
                </div>
              </footer>
            </>
          )}
          {location.view === "connections" && (
            <div className="details-scroll">
              <div className="section-intro">
                <h2>See where this data leads.</h2>
                <p>
                  Choose a dataset, or open a record to follow its matching
                  values.
                </p>
                {countsUnchecked && <p className="connection-counts-note">Matching counts are not precomputed for this publication.</p>}
              </div>
              <div className="connection-list">
                {connections.map((j, i) => {
                  const t = joinTarget(j, location.id),
                    target = catalog.find((d) => d.id === t.id);
                  const direction = isIncomingJoin(j, location.id) ? 'reverse' : 'forward';
                  const countStatus = connectionCountStatus({direction, capability: j.directions?.[direction],
                    source: catalog.find(d => d.id === j.child), target: catalog.find(d => d.id === j.parent)});
                  return (
                    <div className="connection-row" key={i}>
                      <Network size={20} />
                      <div>
                        <button disabled={!target} onClick={() => choose(t.id)}>
                          {connectionLabel(j, target?.label ?? pretty(t.id))}
                        </button>
                        <p>
                          <code>{t.local.join(" + ")}</code>
                          <span> joins </span>
                          <code>{t.remote.join(" + ")}</code>
                        </p>
                        {j.reason && (
                          <details>
                            <summary>{countStatus.state === 'measured' ? 'Original join note' : 'What this link means'}</summary>
                            <p>{j.reason}</p>
                          </details>
                        )}
                        {!target && <p>Not in the current publication</p>}
                        {!uncheckedCount(countStatus) && <small>{countStatus.detail}</small>}
                      </div>
                      {target && <span className="connection-rows">{compact(target.rows)} rows</span>}
                      {!uncheckedCount(countStatus) && <span className="relation-type">
                        {countStatus.label}
                      </span>}
                    </div>
                  );
                })}
                {sourceConnections.map(s=>{
                  const direction = s.source === table?.id ? 'forward' : 'reverse';
                  const targets = direction === 'forward' ? s.targets : s.targets.filter(t=>t.table === table?.id);
                  return <div className="connection-row" key={s.id}><Network size={20}/><div><strong>{direction === 'forward' ? targets.map(t=>t.table==='@url'?'Offered documents':t.table==='@value'?'Source-listed values':catalog.find(d=>d.id===t.table)?.label??pretty(t.table)).join(' · ') : catalog.find(d=>d.id===s.source)?.label??pretty(s.source)}</strong><p>{s.meaning}</p>
                    {targets.flatMap((target,i)=>{
                      if(target.table==='@value')return <p key={i}><small>Literal membership search · not a resolved entity connection. Open a record to search its listed values.</small></p>;
                      const directions: readonly ('forward' | 'reverse')[] = s.source === table?.id && target.table === table?.id ? ['forward', 'reverse'] : [direction];
                      return directions.map(selected=>{
                        const countStatus = connectionCountStatus({direction: selected, capability: target.directions?.[selected],
                          source: catalog.find(d=>d.id === s.source), target: catalog.find(d=>d.id === target.table),
                          external: target.table === '@url', available: s.available !== false && target.available !== false});
                        if (uncheckedCount(countStatus)) return null;
                        return <p key={`${i}:${selected}`}><small>{directions.length > 1 && `${selected === 'forward' ? 'Outgoing' : 'Incoming'}: `}{targets.length > 1 && `${catalog.find(d=>d.id === target.table)?.label ?? pretty(target.table)}: `}{countStatus.label} · {countStatus.detail}</small></p>;
                      });
                    })}
                    <small>{s.available?'Open a record to follow its exact source references.':'Source fields are not published yet.'}</small></div><span className="relation-type">Source reference</span></div>;
                })}
                {!connections.length && !sourceConnections.length && noConnectionsMessage(table) && (
                  <p className="small-empty">{noConnectionsMessage(table)}</p>
                )}
                {table?.connectionNotes.map((note, i) => <p key={i} className="small-empty">{note}</p>)}
              </div>
            </div>
          )}
          {location.view === "about" && table && (
            <div className="details-scroll">
              <div className="about-top">
                <div>
                  <h2>What’s in this dataset</h2>
                  <p>{inlineCode(table.summary || "A description is not yet available for this table.")}</p>
                </div>
                <div className="publication-info">
                  <span>Published</span>
                  <strong>
                    {publicationDate(table.published)}
                  </strong>
                  <span>
                    {table.members.length}{" "}
                    {table.members.length === 1 ? "file" : "files"} ·{" "}
                    {(table.bytes / 1024 / 1024).toFixed(1)} MB
                  </span>
                </div>
              </div>
              <TableProvenance table={table} catalog={catalog} />
              {table.rows === 0 && <p className="empty-publication">{inlineCode(emptyExplanation(table))}</p>}
              <details className="coverage-note">
                <summary>
                  Coverage & limitations <span>{table.kind}</span>
                </summary>
                <p>
                  {inlineCode(table.coverage ||
                    "No additional coverage description is available.")}
                </p>
                {table.quality && <p>{inlineCode(table.quality)}</p>}
              </details>
              <details className="coverage-note">
                <summary>
                  <Download size={15} /> Parquet files
                </summary>
                <ul className="file-links">
                  {table.members.map((m, i) => (
                    <li key={m.url}>
                      <a href={m.url} target="_blank" rel="noreferrer">
                        {table.members.length === 1
                          ? `${table.id}.parquet`
                          : `Part ${i + 1}`}
                        <ExternalLink size={13} />
                      </a>
                      <span>{count(m.rows)} records</span>
                    </li>
                  ))}
                </ul>
              </details>
              <h2 className="fields-heading">The fields</h2>
              <div className="schema-list">
                {table.columns.map((c) => (
                  <div key={c.name}>
                    <code>{c.name}</code>
                    <span>{c.type}</span>
                    <p>
                      {inlineCode(c.description || "No field description is available.")}
                    </p>
                  </div>
                ))}
              </div>
              <p className="metadata-note">
                Records, descriptions, sources and declared connections load from the current publication.
                {metadata.generatedAt && ` Metadata updated ${publicationDate(metadata.generatedAt)}.`}
                {" "}Publication dates describe when files were published, not the dates covered by their records.
              </p>
            </div>
          )}
          </>}
        </main>
      </div>
      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent side="left" className="mobile-sidebar">
          <SheetHeader>
            <SheetTitle>Browse datasets</SheetTitle>
            <SheetDescription>Explore the public collection.</SheetDescription>
          </SheetHeader>
          {sidebar}
        </SheetContent>
      </Sheet>
      <Sheet
        open={!profile && (record !== null||!!location.detail)}
        onOpenChange={(open) => {
          if (!open) closeRecordDrawer();
        }}
      >
        <SheetContent
          className="record-sheet"
          onEscapeKeyDown={(event) => {
            if (previewDismissRef.current?.()) event.preventDefault();
          }}
        >
          <SheetHeader>
            <p className="eyebrow">{table?.label ?? 'Public record'}</p>
            <SheetTitle>{drawerTitle || table?.label}</SheetTitle>
            <SheetDescription>
              {location.detail&&lookup?.status==='found'?'One exact match in this publication.':'Follow the linked fields to keep exploring.'}
            </SheetDescription>
          </SheetHeader>
          <div className="record-scroll" ref={recordScrollRef}>
            {drawerProfile && <ProfileLink href={drawerProfile.href} onNavigate={openProfile}>
              {drawerProfile.kind === 'collection' ? 'View matching records' : 'View full profile'} <ChevronRight size={16} />
            </ProfileLink>}
            {recordBusy && (
              <p className="record-loading" role="status">
                {location.detail?`Checking exact identity · ${count(lookupProgress)} of ${table?count(table.rows):'…'} records`:'Loading remaining fields…'}
              </p>
            )}
            {recordError && <p className="error-state">{recordError}</p>}
            {location.detail && !recordBusy && !record && <div className="source-reference" role="status">
              {lookup?.status==='missing'&&<p>No record matches this complete identity in the current publication.</p>}
              {lookup?.status==='ambiguous'&&<p>Multiple records match this identity. No single record was selected.</p>}
              {lookup?.status==='incomplete'&&<><p>The lookup is incomplete. {lookup.positions.length?'One match has been found; remaining records must be checked.':'No match in the checked records.'}</p><Button onClick={()=>findRecord(lookup.cursor,lookup.positions)}>Continue checking</Button></>}
              {recordError&&<Button variant="outline" onClick={()=>findRecord()}>Retry lookup</Button>}
              <Button variant="outline" onClick={showRelatedRecords}>Show related records</Button>
            </div>}
            {table?.id === 'bill_versions' && record && !recordBusy && !recordError && <BillPrintingSource row={record} />}
            {record && !recordBusy && !recordError &&
              outgoingRecordConnections.some((j) =>
                connectionFilters(j, location.id, record) !== null,
              ) && (
                <details
                  className="record-connections"
                  open={!!connectionField}
                >
                  <summary>
                    Referenced records
                    {connectionField ? ` · ${connectionField}` : ""}
                  </summary>
                  <div className="record-join-list">
                    {outgoingRecordConnections
                      .filter(
                        (j) =>
                          (!connectionField ||
                            joinTarget(j, location.id).local.includes(
                              connectionField,
                            )) &&
                          connectionFilters(j, location.id, record) !== null,
                      )
                      .map((j, i) => {
                        const t = joinTarget(j, location.id),
                          target = destinations.get(t.id),
                          destination = profiles?.reference(j, record);
                        return (
                          <button
                            key={i}
                            disabled={!target||(j.child===location.id&&j.direction!=='incoming'?j.directions?.forward.available===false:j.directions?.reverse.available===false)}
                            onClick={() => follow(j, record)}
                            title={j.reason || `Join on ${t.local.join(", ")}`}
                          >
                            <Network size={16} />
                            <span>
                              {connectionLabel(j, target?.label ?? pretty(t.id))}
                              <small>
                                {destination?.kind === 'profile' ? 'Open profile · checks for one exact match · '
                                  : destination?.kind === 'collection' ? 'View matching records · '
                                  : target && completeIdentity(target,connectionFilters(j,location.id,record)!)
                                    ? 'Open record · checks for one exact match · ' : 'Show related records · '}
                                {t.local
                                  .map((k) => `${k}: ${display(record[k])}`)
                                  .join(" · ")}
                              </small>
                            </span>
                            <ChevronRight size={16} />
                          </button>
                        );
                      })}
                  </div>
                </details>
              )}
            {table && record && !recordBusy && !recordError && <FinancialProfile table={table} row={record} />}
            {table && record && !recordBusy && !recordError && <LobbyingQuarterlyProfile table={table} row={record} catalog={published.tables} onOpen={browse} />}
            {table && record && !recordBusy && !recordError && <FecResearchProfile table={table} row={record} />}
            {table && record && !recordBusy && !recordError && <LobbyingProfile table={table} row={record} catalog={published.tables} bodyNavigation={navigation.find(s=>s.id===LOBBYING_BODY_NAVIGATION_ID)} onOpen={browse}/>}
            {(() => {
              const markedTarget = table && record
                ? selectMarkedField(record, table.columns, location.mark, location.markText, location.markField, recordText)
                : null;
              const parsedOutgoing = table && record && !recordBusy
                ? navigation
                    .filter((s) => s.source === table.id)
                    .map((spec) => ({ spec, ...readNavigationSource(spec, record) }))
                : [];
              const citationsByField = table && record && !recordBusy
                ? indexRecordInlineCitations(record, table.columns, parsedOutgoing, recordText, { fromLabel: table.label })
                : new Map<string, import('../lib/inline-citations').InlineCitationSpan[]>();
              const passageCitations = citationsByField.get('record_entry_text') ?? [];
              const onInlineCiteClick = createCitationClickHandler(browse);
              return <>
                <dl className="record-fields">
                  {table?.columns
                    .filter((c) => record && c.name in record)
                    .map((c) => {
                      const href = !recordBusy && !recordError && profiles?.field(record!, c.name)?.href;
                      const fieldCitations = citationsByField.get(c.name) ?? [];
                      const handleCiteClick = fieldCitations.some((item) => item.targetTable && item.filters)
                        ? onInlineCiteClick
                        : undefined;
                      return (
                        <div key={c.name}>
                          <dt>
                            {c.name}
                            <span>{c.type}</span>
                          </dt>
                          <dd>
                            {href && !fieldCitations.length && !/^https?:\/\//.test(display(record![c.name])) ? (
                              <ProfileLink href={href} onNavigate={openProfile}>
                                <RecordText column={c.name} value={record![c.name]} showOriginal
                                  mark={markedTarget?.target === 'field' && markedTarget.field === c.name ? location.mark : undefined}
                                  markText={location.markText} />
                              </ProfileLink>
                            ) : /^https?:\/\//.test(display(record![c.name])) ? (
                              <a
                                target="_blank"
                                rel="noreferrer"
                                href={display(record![c.name])}
                              >
                                {display(record![c.name])}
                                <ExternalLink size={13} />
                              </a>
                            ) : (
                              <RecordText
                                column={c.name}
                                value={record![c.name]}
                                showOriginal
                                citations={fieldCitations.length ? fieldCitations : undefined}
                                onCiteClick={handleCiteClick}
                                mark={markedTarget?.target === 'field' && markedTarget.field === c.name ? location.mark : undefined}
                                markText={location.markText}
                              />
                            )}
                          </dd>
                        </div>
                      );
                    })}
                </dl>
                {table && record && !recordBusy && (
                  <SourceConnections
                    key={`source:${table.id}`}
                    table={table}
                    catalog={catalog}
                    row={record}
                    joins={joins}
                    navigation={navigation}
                    onOpen={browse}
                    parsedOutgoingOccurrences={parsedOutgoing}
                    inlineCitations={passageCitations}
                    mark={markedTarget?.target === 'passage' ? location.mark : undefined}
                    markText={location.markText}
                    enablePreviewLayer={false}
                  />
                )}
                {table && record && !recordBusy && <SharedBrowse key={table.id} table={table} catalog={catalog} filters={location.filters} row={record} onOpen={browse} />}
                <CitationPreviewLayer containerRef={recordScrollRef} dismissRef={previewDismissRef} />
              </>;
            })()}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
