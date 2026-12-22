import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { keyRule } from '../../lib/profile-key-rules';
import { pretty, type Dataset, type Filter } from '../../lib/catalog';
import { ORGANIZATION_LOOKUP_DATE } from '../../lib/organization-profiles';
import {
  searchOrganizationsWithReader,
  type OrganizationLookupScheme,
  type OrganizationMatch,
  type OrganizationSearchOptions,
  type OrganizationSearchResult,
} from '../../lib/organization-search';
import { profileDisposition, profileRoute, profileScopes, resolveProfileInput } from '../../lib/profile-keys';
import type { NavigateProfile } from '../../lib/profile-types';

const SCHEME_OPTIONS: { value: OrganizationLookupScheme; label: string }[] = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'name', label: 'Name or former name' },
  { value: 'org_id', label: 'Public org ID (org:…)' },
  { value: 'sam', label: 'UEI (SAM.gov)' },
  { value: 'ein', label: 'EIN (tax ID)' },
  { value: 'sec', label: 'SEC CIK' },
  { value: 'fec_committee', label: 'FEC committee ID' },
  { value: 'lei', label: 'LEI' },
  { value: 'ipeds_unitid', label: 'IPEDS Unit ID' },
  { value: 'opeid', label: 'OPEID' },
  { value: 'fdic_cert', label: 'FDIC Cert' },
  { value: 'ror', label: 'ROR ID' },
  { value: 'wikidata_org', label: 'Wikidata ID' },
];

// A copied preview link should pass through the same strict parser as a production link.
export function resolveSearch(tables: Dataset[], input: string, origin: string) {
  const trimmed = input.trim();
  return resolveProfileInput(tables, trimmed.startsWith(origin + '/?') ? trimmed.slice(origin.length) : trimmed);
}

// Leaving a box blank omits a component. Only the explicit checkbox
// selects a record with a missing value (including SAM's default registration).
export function searchFields(table: Dataset, fields: string[], form: FormData) {
  const rule = keyRule(table.id);
  const filters: Filter[] = [];
  fields.forEach((column,i) => {
    const value = String(form.get('field-' + i) ?? '');
    if (form.has('missing-' + i) && rule?.null?.includes(column)) filters.push({column,value:'',isNull:true});
    else if (form.has('missing-' + i) && rule?.empty?.includes(column)) filters.push({column,value:''});
    else if (value) filters.push({column,value});
  });
  const grouped = filters.length === 1 && profileScopes(table).includes(filters[0].column);
  return profileRoute(table, filters, grouped ? 'collection' : 'profile');
}

function KeyField({dataset, column, index, initial, required}: {
  dataset:string; column:string; index:number; initial:string; required:boolean;
}) {
  const [missing,setMissing] = useState(false);
  const rule = keyRule(dataset);
  const label = pretty(column);
  const optional = rule?.null?.includes(column) || rule?.empty?.includes(column);
  return <div>
    <label>{label}
      <input name={'field-' + index} defaultValue={initial} required={required && !missing} disabled={missing}/>
    </label>
    {optional && <label className="key-absent">
      <input type="checkbox" name={'missing-' + index} checked={missing} onChange={e => setMissing(e.target.checked)}/>
      No {label}
    </label>}
  </div>;
}

function isUrlInput(value: string): boolean {
  return /^(?:[/?]|https?:)/i.test(value.trim());
}

function groupByOrg(matches: OrganizationMatch[]): { orgId: string; primary: OrganizationMatch; extra: OrganizationMatch[] }[] {
  const groups = new Map<string, OrganizationMatch[]>();
  for (const match of matches) {
    const bucket = groups.get(match.orgId) ?? [];
    bucket.push(match);
    groups.set(match.orgId, bucket);
  }
  return [...groups.entries()].map(([orgId, list]) => ({
    orgId,
    primary: list[0],
    extra: list.slice(1),
  }));
}

function matchBadgeLabel(match: OrganizationMatch): string {
  if (match.status !== 'active') return `Retired · ${match.status}`;
  if (match.validity === 'historical') return 'Historical';
  return 'Current';
}

export type OrganizationSearchFn = (
  tables: Dataset[],
  query: string,
  options: OrganizationSearchOptions,
) => Promise<OrganizationSearchResult>;

export function IdSearch({tables, onNavigate, initialTable, onOpen, error, searchFn = searchOrganizationsWithReader}: {
  tables: Dataset[];
  onNavigate: NavigateProfile;
  initialTable?: string;
  onOpen?: () => void;
  error?: string;
  searchFn?: OrganizationSearchFn;
}) {
  const [open, setOpen] = useState(false);
  const [dataset, setDataset] = useState(initialTable ?? '');
  const [value, setValue] = useState('');
  const [scheme, setScheme] = useState<OrganizationLookupScheme>('auto');
  const [asOfDate, setAsOfDate] = useState(ORGANIZATION_LOOKUP_DATE);
  const [includeHistorical, setIncludeHistorical] = useState(false);
  const [message, setMessage] = useState('');
  const [orgResult, setOrgResult] = useState<OrganizationSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const listboxId = useId();

  const table = tables.find(t => t.id === dataset);
  const disposition = table && profileDisposition(table);
  const fields = disposition?.kind === 'record' ? disposition.columns : [];
  const scope = table ? profileScopes(table) : [];
  const ready = !error && tables.some(t => t.metadataState !== 'loading');
  const unavailable = dataset && disposition?.kind !== 'record';
  const groupedResults = orgResult ? groupByOrg(orgResult.matches) : [];

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  function resetOrgSearch() {
    abortRef.current?.abort();
    abortRef.current = null;
    seqRef.current += 1;
    setOrgResult(null);
    setSearching(false);
    setActiveIndex(-1);
  }

  async function runOrgSearch(overrideHistorical?: boolean) {
    const query = value.trim();
    if (!query || !ready) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    setSearching(true);
    setMessage('');
    setActiveIndex(-1);
    try {
      const result = await searchFn(tables, query, {
        scheme,
        asOfDate: asOfDate || ORGANIZATION_LOOKUP_DATE,
        includeHistorical: overrideHistorical ?? includeHistorical,
        limit: 25,
        signal: controller.signal,
      });
      if (seqRef.current !== seq || controller.signal.aborted) return;
      setOrgResult(result);
      setActiveIndex(result.matches.length > 0 ? 0 : -1);
      if (result.status === 'unavailable' || result.status === 'empty') {
        setMessage(result.message ?? '');
      }
    } catch (err) {
      if (seqRef.current !== seq || controller.signal.aborted) return;
      setOrgResult(null);
      setMessage(err instanceof Error ? err.message : 'Organization search failed.');
    } finally {
      if (seqRef.current === seq) setSearching(false);
    }
  }

  function navigateToHref(href: string) {
    resetOrgSearch();
    setOpen(false);
    setMessage('');
    onNavigate(href);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || unavailable) return;
    if (table) {
      const form = new FormData(event.currentTarget);
      const route = searchFields(table, fields, form);
      if ('reason' in route) {
        setMessage(route.kind === 'choose' ? 'Select a dataset to specify which ID you mean.' : route.reason);
        return;
      }
      navigateToHref(route.href);
      return;
    }

    if (scheme === 'auto') {
      const route = resolveSearch(tables, value, window.location.origin);
      if (!('reason' in route)) {
        navigateToHref(route.href);
        return;
      }
      if (isUrlInput(value) || route.kind === 'unavailable') {
        setMessage(route.reason);
        return;
      }
    }

    void runOrgSearch();
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      resetOrgSearch();
      setOpen(false);
      return;
    }
    if (!groupedResults.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(i => (i + 1) % groupedResults.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(i => (i <= 0 ? groupedResults.length - 1 : i - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0 && activeIndex < groupedResults.length) {
      event.preventDefault();
      navigateToHref(groupedResults[activeIndex].primary.href);
    }
  }

  const activeOptionId = activeIndex >= 0 && activeIndex < groupedResults.length
    ? `${listboxId}-opt-${activeIndex}` : undefined;
  const orgMode = !dataset;

  return <Popover open={open} onOpenChange={next => {
    if (next) onOpen?.();
    else resetOrgSearch();
    setOpen(next);
  }}>
    <PopoverTrigger className="id-trigger" aria-label="Find by ID or organization"><Search size={16}/><span>Find by ID</span></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} className="id-search-panel" aria-label="Find by ID or organization">
      <form onSubmit={submit} onChange={() => setMessage('')}>
        <h2>Find by ID or organization</h2>
        {orgMode && <label>ID, name, former name, or profile link
          <input
            type="search"
            role="combobox"
            aria-expanded={groupedResults.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            placeholder="E000295, 119-s-4952, org:…, KAJUT9DFFJK2, CIK 0001311016, or name"
            value={value}
            onChange={e => { setValue(e.target.value); if (orgResult || searching) resetOrgSearch(); }}
            onKeyDown={onInputKeyDown}
            required
          />
        </label>}
        <label>Dataset
          <select value={dataset} onChange={e => { setDataset(e.target.value); resetOrgSearch(); setMessage(''); }}>
            {unavailable && <option value={dataset} disabled>{dataset} (unavailable)</option>}
            <option value="">Detect ID or search public organizations</option>
            {open && tables.filter(t => profileDisposition(t).kind === 'record').map(t =>
              <option key={t.id} value={t.id}>{t.label} ({t.id})</option>)}
          </select>
        </label>
        {orgMode && <details className="id-search-options">
          <summary>Organization search options</summary>
          <div className="id-search-option-grid">
            <label>Lookup scheme
              <select value={scheme} onChange={e => { setScheme(e.target.value as OrganizationLookupScheme); resetOrgSearch(); }}>
                {SCHEME_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>
            <label>As of date
              <input type="date" value={asOfDate} onChange={e => { setAsOfDate(e.target.value); resetOrgSearch(); }}/>
            </label>
            <label className="key-absent">
              <input type="checkbox" checked={includeHistorical} onChange={e => { setIncludeHistorical(e.target.checked); resetOrgSearch(); }}/>
              Include expired historical names &amp; IDs
            </label>
          </div>
        </details>}
        {fields.map((name, i) => <KeyField key={dataset + name} dataset={dataset} column={name}
          index={i} initial={i ? '' : value} required={!scope.length || scope.includes(name)}/>)}
        {scope.length > 0 && <p>Enter just the {pretty(scope[0])} to see all matching records.</p>}
        {(error || unavailable || (message && orgResult?.status !== 'empty' && orgResult?.status !== 'unavailable')) && <p role="alert">{error || (unavailable ?
          'This dataset is unavailable. Choose another dataset.' : message)}</p>}
        <button className="profile-btn" disabled={!ready || !!unavailable || searching}>
          {searching ? 'Searching…' : ready || error ? (orgMode && scheme !== 'auto' ? 'Search organizations' : 'Look up') : 'Loading datasets…'} <ArrowRight size={16}/>
        </button>
      </form>
      {orgResult && <div className="org-search-results" aria-live="polite">
        <p className="org-search-meta">
          {orgResult.status === 'found' && `1 matching organization on ${orgResult.matchedOn}`}
          {orgResult.status === 'ambiguous' && (orgResult.message || `${orgResult.profileCount} matching organizations on ${orgResult.matchedOn} — choose one`)}
          {orgResult.status === 'empty' && (orgResult.message || `No matching public organization on ${orgResult.matchedOn}.`)}
          {orgResult.status === 'unavailable' && (orgResult.message || 'Organization search is unavailable.')}
        </p>
        {orgResult.status === 'empty' && orgResult.historicalCount > 0 && !includeHistorical && <button
          type="button"
          className="profile-btn org-historical-btn"
          onClick={() => { setIncludeHistorical(true); void runOrgSearch(true); }}
        >Show {orgResult.historicalCount} historical {orgResult.historicalCount === 1 ? 'match' : 'matches'}</button>}
        {groupedResults.length > 0 && <ul id={listboxId} role="listbox" aria-label="Matching public organizations" className="org-result-list">
          {groupedResults.map(({orgId, primary, extra}, idx) => {
            const selected = idx === activeIndex;
            const badgeKind = primary.status !== 'active' ? 'unavailable' : primary.validity === 'historical' ? 'historical' : 'current';
            return <li key={orgId} id={`${listboxId}-opt-${idx}`} role="option" aria-selected={selected}
              className={`org-result-item${selected ? ' is-active' : ''}`}>
              <button type="button" onMouseEnter={() => setActiveIndex(idx)} onClick={() => navigateToHref(primary.href)}>
                <span className="org-result-title">
                  <strong>{primary.canonicalName}</strong>
                  <span className={`source-state-badge source-state-${badgeKind}`}>{matchBadgeLabel(primary)}</span>
                </span>
                <span className="org-result-summary">{primary.summary} · {primary.orgId}</span>
                <span className="org-result-match">
                  {primary.exactMatch ? 'Exact' : 'Prefix'} match ({primary.method}): {primary.matched}
                  {primary.validFrom || primary.validThrough ? ` [${primary.validFrom ?? '…'} – ${primary.validThrough ?? '…'}]` : ''}
                  {extra.length > 0 ? ` (+${extra.length} more)` : ''}
                </span>
                {primary.redirect && <span className="org-result-redirect">
                  Redirected → {primary.redirect.currentId}{primary.redirect.since ? ` since ${primary.redirect.since}` : ''}{primary.redirect.reason ? ` (${primary.redirect.reason})` : ''}
                </span>}
              </button>
            </li>;
          })}
        </ul>}
        {orgResult.nextOffset !== null && <p className="profile-muted">Showing first {groupedResults.length} of {orgResult.profileCount} matching profiles. Refine your query to narrow results.</p>}
      </div>}
    </PopoverContent>
  </Popover>;
}
