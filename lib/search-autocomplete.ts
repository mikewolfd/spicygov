import type { Dataset } from './catalog';
import {
  billShortCitation,
  dashboardHref,
  keyHref,
  kindOrder,
  ordinal,
  parseIdentifier,
  searchKindEntries,
  type Entry,
  type SearchKind,
} from './entity-search';
import { initial, makeHref } from './explorer-location';
import type { SearchStore } from './search-loader';

export type TableMap = Map<string, Dataset | undefined>;

export type Suggestion = {
  id: string;
  label: string;
  detail: string;
  kindLabel: string;
  href?: string;
  /** Query to run in /search/ if no direct dashboard/Explorer href is available yet. */
  searchQuery: string;
  external?: boolean;
  /** Whether to highlight query tokens inside label. */
  highlight?: boolean;
};

export type FormatHint = {
  label: string;
  example: string;
};

export type AutocompleteResult = {
  items: Suggestion[];
  hint?: FormatHint;
  /** True when the user entered an exact member/committee ID confirmed absent in the loaded directory. */
  missingIdNotice?: string;
};

const singularKindLabel: Record<SearchKind, string> = {
  members: 'Member',
  congress_bills: 'Bill',
  committees: 'Committee',
  scorecard_publishers: 'Scorecard',
  fjc_judges: 'Judge',
  lobbying_registrants: 'Lobbying',
};

export function explorerFilterHref(table: Dataset | undefined, column: string, value: string): string | undefined {
  if (!table || table.recordsAvailable === false) return undefined;
  if (!table.columns.some(c => c.name === column)) return undefined;
  return makeHref({ ...initial, id: table.id, filters: [{ column, value }] });
}

const partialHintRules: { pattern: RegExp; hint: FormatHint }[] = [
  {
    pattern: /^(?:h\.?\s*r\.?|s\.?|h\.?\s*j\.?\s*res\.?|s\.?\s*j\.?\s*res\.?|h\.?\s*con\.?\s*res\.?|s\.?\s*con\.?\s*res\.?|h\.?\s*res\.?|s\.?\s*res\.?|house\s+(?:joint\s+|concurrent\s+)?res(?:olution)?|senate\s+(?:joint\s+|concurrent\s+)?res(?:olution)?)\s*$/i,
    hint: { label: 'Bill number', example: 'H.R. 1, S. 5 (118th), or 118-hr-8467' },
  },
  {
    pattern: /^\d{2,3}-(?:hr|s|hres|sres|hjres|sjres|hconres|sconres)?-?$/i,
    hint: { label: 'Bill ID', example: '118-hr-8467 or 119-s-1' },
  },
  {
    pattern: /^gao-?[\d-]*$/i,
    hint: { label: 'GAO report ID', example: 'GAO-24-106123' },
  },
  {
    pattern: /^(?:epa|faa|fda|hhs|dot|doe|dod|usda|uscg|fcc|sec|ftc|cfpb|osha|cms|irs|noaa|fws|blm|nps|ferc)-[a-z0-9-]*$/i,
    hint: { label: 'Regulations.gov docket ID', example: 'EPA-HQ-OW-2017-0300' },
  },
  {
    pattern: /^\d{1,3}\s+fr\s*$/i,
    hint: { label: 'Federal Register citation', example: '89 FR 31962' },
  },
  {
    pattern: /^(?:199\d|20[0-2]\d)-(?:\d{0,2}|[a-z]{1,2}\d?)$/i,
    hint: { label: 'Federal Register doc or RIN', example: '2024-08523 or 2040-AF15' },
  },
  {
    pattern: /^(?:if|te|rl|rs|in|lsb|ig|mm)\d{1,4}$/i,
    hint: { label: 'CRS report ID', example: 'R43895 or LSB10123' },
  },
  {
    pattern: /^[a-z]\d{1,5}$/i,
    hint: { label: 'Member Bioguide ID', example: 'E000295 or W000817' },
  },
];

export function detectFormatHint(input: string): FormatHint | undefined {
  const value = input.trim();
  if (!value) return undefined;
  for (const rule of partialHintRules) {
    if (rule.pattern.test(value)) return rule.hint;
  }
  return undefined;
}

export type BuildSuggestionsOptions = {
  store: SearchStore;
  tableMap: TableMap;
  latestCongress?: number;
  committeeCodes?: ReadonlySet<string>;
  limit?: number;
  now?: Date;
};

function entryToSuggestion(entry: Entry, tableMap: TableMap, idPrefix: string): Suggestion {
  return {
    id: `${idPrefix}:${entry.key}`,
    label: entry.name,
    detail: entry.byline ? `${entry.byline} · ${entry.id}` : entry.id,
    kindLabel: singularKindLabel[entry.kind],
    href: dashboardHref(tableMap.get(entry.kind), entry.row),
    searchQuery: entry.name,
    highlight: true,
  };
}

/**
 * Compute ranked autocomplete suggestions and citation format hints from in-memory directories
 * and exported spicy_docs_citations grammars. Runs synchronously in a few milliseconds.
 */
export function buildSuggestions(input: string, options: BuildSuggestionsOptions): AutocompleteResult {
  const query = input.trim();
  const limit = options.limit ?? 8;
  if (!query) return { items: [] };

  const { store, tableMap, latestCongress, committeeCodes, now } = options;
  const identifier = parseIdentifier(query, { latestCongress, committeeCodes, now });
  const items: Suggestion[] = [];
  const seenKeys = new Set<string>();

  if (identifier) {
    if (identifier.kind === 'member') {
      const mState = store.members;
      const loaded = mState.status === 'ready' ? mState.entries.find(e => e.id === identifier.bioguideId) : undefined;
      if (mState.status === 'ready' && !loaded) {
        return { items: [], missingIdNotice: `No member with ID ${identifier.bioguideId} in this publication.` };
      }
      if (loaded) {
        items.push({
          ...entryToSuggestion(loaded, tableMap, 'direct'),
          highlight: false,
        });
      } else {
        items.push({
          id: `direct:member:${identifier.bioguideId}`,
          label: `Member ${identifier.bioguideId}`,
          detail: 'Bioguide ID lookup',
          kindLabel: 'Member',
          href: keyHref(tableMap.get('members'), 'bioguide_id', identifier.bioguideId),
          searchQuery: identifier.bioguideId,
        });
      }
      return { items };
    }

    if (identifier.kind === 'committee') {
      const cState = store.committees;
      const loaded = cState.status === 'ready'
        ? cState.entries.find(e => e.id.toLowerCase() === identifier.systemCode)
        : undefined;
      if (cState.status === 'ready' && !loaded) {
        return { items: [], missingIdNotice: `No committee with code ${identifier.systemCode} in this publication.` };
      }
      if (loaded) {
        items.push({
          ...entryToSuggestion(loaded, tableMap, 'direct'),
          highlight: false,
        });
      } else {
        items.push({
          id: `direct:committee:${identifier.systemCode}`,
          label: `Committee ${identifier.systemCode}`,
          detail: 'Committee code lookup',
          kindLabel: 'Committee',
          href: keyHref(tableMap.get('committees'), 'system_code', identifier.systemCode),
          searchQuery: identifier.systemCode,
        });
      }
      return { items };
    }

    if (identifier.kind === 'bill') {
      const billsState = store.congress_bills;
      const billTable = tableMap.get('congress_bills');
      const loaded = billsState.status === 'ready'
        ? billsState.entries.find(e => e.id === identifier.billId)
        : undefined;
      const cited = billShortCitation(identifier.billId);
      items.push({
        id: `direct:bill:${identifier.billId}`,
        label: loaded ? loaded.name : identifier.label,
        detail: `${cited ? `${cited.short} · ${ordinal(cited.congress)} Congress` : identifier.label} · ${identifier.billId}`,
        kindLabel: 'Bill',
        href: keyHref(billTable, 'bill_id', identifier.billId),
        searchQuery: identifier.billId,
      });
      seenKeys.add(identifier.billId);

      if (!identifier.congressGiven) {
        const suffix = `-${identifier.billType}-${identifier.billNumber}`;
        const indexedEarlier = billsState.status === 'ready'
          ? billsState.entries
              .filter(e => e.id.endsWith(suffix) && !seenKeys.has(e.id))
              .sort((a, b) => Number(b.id.split('-')[0]) - Number(a.id.split('-')[0]))
          : [];
        for (const earlier of indexedEarlier.slice(0, Math.max(0, limit - items.length))) {
          seenKeys.add(earlier.id);
          items.push({
            id: `direct:bill:${earlier.id}`,
            label: earlier.name,
            detail: `${earlier.byline} · ${earlier.id}`,
            kindLabel: 'Bill',
            href: keyHref(billTable, 'bill_id', earlier.id),
            searchQuery: earlier.id,
          });
        }
        for (const other of identifier.others) {
          if (items.length >= limit || seenKeys.has(other.billId)) continue;
          seenKeys.add(other.billId);
          items.push({
            id: `direct:bill:${other.billId}`,
            label: other.label,
            detail: `${ordinal(other.congress)} Congress · ${other.billId}`,
            kindLabel: 'Bill',
            href: keyHref(billTable, 'bill_id', other.billId),
            searchQuery: other.billId,
          });
        }
      }
      return { items };
    }

    if (identifier.kind === 'docket') {
      items.push({
        id: `direct:docket:${identifier.docketId}`,
        label: `Docket ${identifier.docketId}`,
        detail: 'Regulations.gov rulemaking docket dashboard',
        kindLabel: 'Docket',
        href: keyHref(tableMap.get('dockets'), 'docket_id', identifier.docketId),
        searchQuery: identifier.docketId,
      });
      return { items };
    }

    if (identifier.kind === 'gao_report') {
      items.push({
        id: `direct:gao:${identifier.reportId}`,
        label: `GAO report ${identifier.reportId}`,
        detail: 'GAO report dashboard',
        kindLabel: 'GAO report',
        href: keyHref(tableMap.get('gao_reports'), 'report_id', identifier.reportId),
        searchQuery: identifier.reportId,
      });
      return { items };
    }

    if (identifier.kind === 'fr_citation') {
      items.push({
        id: `direct:fr-cite:${identifier.citation}`,
        label: identifier.citation,
        detail: 'Official GovInfo Federal Register page',
        kindLabel: 'Federal Register',
        href: identifier.url,
        searchQuery: identifier.citation,
        external: true,
      });
      return { items };
    }

    if (identifier.kind === 'fr_document') {
      items.push({
        id: `direct:fr-doc:${identifier.documentNumber}`,
        label: `Federal Register ${identifier.documentNumber}`,
        detail: 'Filter Federal Register records in Explorer',
        kindLabel: 'FR document',
        href: explorerFilterHref(tableMap.get('federal_register'), 'document_number', identifier.documentNumber),
        searchQuery: identifier.documentNumber,
      });
      return { items };
    }

    if (identifier.kind === 'rin') {
      items.push({
        id: `direct:rin:${identifier.rin}`,
        label: `RIN ${identifier.rin}`,
        detail: 'Filter rulemaking dockets in Explorer',
        kindLabel: 'RIN',
        href: explorerFilterHref(tableMap.get('dockets'), 'rin', identifier.rin),
        searchQuery: identifier.rin,
      });
      return { items };
    }

    if (identifier.kind === 'crs_report') {
      items.push({
        id: `direct:crs:${identifier.reportId}`,
        label: `CRS report ${identifier.reportId}`,
        detail: 'Filter CRS reports in Explorer',
        kindLabel: 'CRS report',
        href: explorerFilterHref(tableMap.get('crs_reports'), 'report_id', identifier.reportId),
        searchQuery: identifier.reportId,
      });
      return { items };
    }
  }

  // Not a complete structured identifier: compute prefix/name suggestions across loaded directories
  // plus a citation format hint if the user is mid-way through typing a known ID shape.
  const hint = detectFormatHint(query);

  if (query.length < 2) return { items: [], hint };

  // Collect up to 4 top matches per loaded directory so no single large directory crowds out others.
  const candidates: { entry: Entry; rank: number; order: number }[] = [];
  for (let order = 0; order < kindOrder.length; order++) {
    const kind = kindOrder[order];
    const state = store[kind];
    if (state.status !== 'ready') continue;
    const found = searchKindEntries(kind, state.entries, query);
    const take = found.matches.slice(0, 4);
    for (let i = 0; i < take.length; i++) {
      // Preserve within-kind ordering using topScore with small positional decay.
      candidates.push({ entry: take[i], rank: found.topScore - i * 0.25, order });
    }
  }

  candidates.sort((a, b) => b.rank - a.rank || a.order - b.order);

  for (const { entry } of candidates) {
    if (items.length >= limit) break;
    if (seenKeys.has(entry.key)) continue;
    seenKeys.add(entry.key);
    items.push(entryToSuggestion(entry, tableMap, 'hit'));
  }

  return { items, hint };
}
