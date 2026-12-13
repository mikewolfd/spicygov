import { validConnection, type Connection } from './navigation';
import { validFilter } from './filter-values';
import type { Dataset, Filter } from './catalog';
import { physicalPublicationIdentity } from './reader-binding';
import type { RecordSort } from './record-sort';

export interface TextRange {
  start: number;
  end: number;
}

/** Parse a `?mark=start-end` query parameter into a strictly valid range. */
export function parseMarkParam(raw: string | null | undefined): TextRange | null {
  if (!raw) return null;
  const match = /^(\d+)-(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) {
    return null;
  }
  return { start, end };
}

export function formatMarkParam(range: TextRange | null | undefined): string | null {
  if (
    !range ||
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.start >= range.end
  ) {
    return null;
  }
  return `${range.start}-${range.end}`;
}

/** UI state is kept in the originating history entry, never in a shared link. */
export type ExplorerReturnState = {
  search: string;
  columns: string[];
  sidebarTop: number;
  top: number;
  left: number;
  drawerTop?: number;
  position?: number;
  field?: string;
};

export interface ExplorerHistoryState {
  returnState?: ExplorerReturnState;
  explorerReturn?: boolean;
  publicationId?: string;
}

/**
 * Only return via `window.history.back()` when Explorer itself pushed this
 * detail view from a source record (`history.state.explorerReturn === true`),
 * keeping `from` in the URL purely for breadcrumb display so closing a pasted
 * or shared link never navigates back to an unrelated page.
 */
export function canReturnInHistory(
  location: Pick<LocationState, 'detail' | 'from'>,
  historyState: unknown,
  historyLength?: number,
): boolean {
  return Boolean(
    location.detail &&
      location.from &&
      (historyLength === undefined || historyLength > 1) &&
      historyState &&
      typeof historyState === 'object' &&
      (historyState as ExplorerHistoryState).explorerReturn === true,
  );
}

export type View = 'records' | 'connections' | 'about' | 'profile' | 'collection';
export type LocationState = {
  id: string; filters: Filter[]; cursor: number; view: View;
  connection?: Connection; sort?: RecordSort; from?: string; trail?: number[];
  detail?:boolean;
  profileHref?: string;
  bounded?: boolean;
  mark?: string;
  markText?: string;
  markField?: string;
};
export const initial: LocationState = { id: 'congress_bills', filters: [], cursor: 0, view: 'records' };
export const explorerHref = makeHref(initial);

// Shared records use table, while collection and profile links can omit it.
// Preserve older links into the default table without routing campaign tags there.
// The prerendered index.html repeats this check before first paint; see scripts/prerender-home.mjs.
export const explorerLinkParams = ['table', 'view', 'where', 'at', 'sort', 'order', 'connection', 'detail', 'from',
  'prev', 'bounded', 'mark', 'markField', 'mt'] as const;

export function isExplorerLink(search: string): boolean {
  const params = new URLSearchParams(search);
  return explorerLinkParams.some(key => params.has(key));
}

export function readLocation(search = window.location.search): LocationState {
  const p = new URLSearchParams(search);
  // Profiles use strict, catalog-dependent validation. Even malformed or
  // conflicting links must stay out of the permissive dataset reader.
  const profile = p.getAll('view').find(v => v === 'profile' || v === 'collection');
  if (profile) return {
    id: p.get('table') ?? '', filters: [], cursor: 0, view: profile, profileHref: search,
  };
  let filters: Filter[] = [];
  try {
    const f = JSON.parse(p.get('where') ?? '[]');
    if (Array.isArray(f) && f.every(validFilter)) filters = f;
  } catch {}
  let connection: Connection | undefined;
  try { const c = JSON.parse(p.get("connection") ?? "null"); if (validConnection(c)) connection = c; } catch {}
  const parsedMark = parseMarkParam(p.get('mark'));
  const mark = parsedMark ? formatMarkParam(parsedMark) ?? undefined : undefined;
  const markText = mark ? p.get('mt') ?? undefined : undefined;
  const markField = mark ? p.get('markField') ?? undefined : undefined;
  return {
    ...(p.get('bounded') === '1' ? {bounded:true} : {}),
    ...(p.get('detail')==='1'?{detail:true}:{}),
    ...(mark ? { mark } : {}),
    ...(markText ? { markText } : {}),
    ...(markField ? { markField } : {}),
    ...(connection ? {connection} : {}), id: p.get('table') ?? initial.id, filters, cursor: Math.max(0, Number(p.get('at')) || 0),
    view: ['records', 'connections', 'about'].includes(p.get('view') ?? '') ? p.get('view') as View : 'records',
    sort: p.get('sort') ? {column: p.get('sort')!, direction: p.get('order') === 'desc' ? 'desc' : 'asc'} : undefined,
    from: p.get('from') ?? undefined,
    trail: (p.get('prev') ?? '').split(',').filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n) && n >= 0),
  };
}
export function makeHref(state: LocationState) {
  if (state.profileHref) return '/' + state.profileHref;
  const p = new URLSearchParams({table: state.id});
  if (state.bounded) p.set('bounded','1');
  if(state.detail)p.set('detail','1');
  if (state.mark && parseMarkParam(state.mark)) {
    p.set('mark', state.mark);
    if (state.markText) p.set('mt', state.markText);
    if (state.markField) p.set('markField', state.markField);
  }
  if (state.connection) p.set("connection", JSON.stringify(state.connection));
  if (state.filters.length) p.set('where', JSON.stringify(state.filters));
  if (state.cursor) p.set('at', String(state.cursor));
  if (state.view !== 'records') p.set('view', state.view);
  if (state.sort) { p.set('sort', state.sort.column); if (state.sort.direction === 'desc') p.set('order', 'desc'); }
  if (state.from) p.set('from', state.from);
  if (state.trail?.length) p.set('prev', state.trail.join(','));
  return `/?${p}`;
}

export function reconcileLocation(location: LocationState, table: Dataset | undefined, history: Pick<History, 'state' | 'replaceState'>): LocationState {
  if (!table) return location;
  const publicationId = physicalPublicationIdentity(table);
  const historyState = history.state;
  const savedPublication = historyState?.publicationId;
  if (savedPublication === publicationId) return location;

  let next = location;
  if (typeof savedPublication === 'string' && savedPublication) {
    // Keep the old stamp while paused so recovery can check the sort against a known schema.
    if (table.recordsAvailable === false) return location;
    const sort = location.sort;
    const missingSort = sort && !table.columns.some(column => column.name === sort.column);
    if (location.cursor || location.trail?.length || missingSort) {
      next = { ...location, cursor: 0, trail: [], sort: missingSort ? undefined : sort };
    }
  }
  const updated = { ...historyState, publicationId };
  if (savedPublication !== publicationId) delete updated.returnState;
  history.replaceState(updated, '', next === location ? undefined : makeHref(next));
  return next;
}
