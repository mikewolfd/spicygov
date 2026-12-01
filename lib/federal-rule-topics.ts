import type { FederalRegisterLocator } from './source-links';

const documentsUrl = 'https://www.federalregister.gov/api/v1/documents.json';
export const subjectsUrl = 'https://www.federalregister.gov/api/v1/topics.json';
const thesaurusRelease = 'urn:ref:atlas-release:3:federal-register-thesaurus:2025-04-01';

export interface FilingSubject {
  name: string;
  slug: string;
}

export interface TopicSuggestion {
  id: string;
  label: string;
  release: string;
}

export interface FederalRule {
  document_number: string;
  title: string;
  type: string;
  topics: string[] | null;
  html_url: string;
  pdf_url?: string | null;
  publication_date: string;
}

declare global {
  interface Window {
    AtlasData?: { get(path: string): Promise<unknown> };
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isSubject(value: unknown): value is FilingSubject {
  return record(value) && typeof value.name === 'string' && typeof value.slug === 'string';
}

export function officialSubjects(payload: unknown): FilingSubject[] {
  const groups = record(payload) && record(payload.results) ? payload.results : null;
  if (!groups || !Array.isArray(groups.thesaurus) || !Array.isArray(groups.ad_hoc)) {
    throw new Error('The Federal Register subject list could not be read.');
  }
  const rows: unknown[] = [...groups.thesaurus, ...groups.ad_hoc];
  if (!rows.every(isSubject)) throw new Error('The Federal Register returned an incomplete subject.');
  return Array.from(new Map(rows.map(row => [row.slug, row])).values());
}

async function readJson(url: string | URL, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(20000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error('Federal Register returned HTTP ' + response.status + '.');
  return response.json();
}

let subjectsRequest: Promise<FilingSubject[]> | undefined;
export function loadSubjects(): Promise<FilingSubject[]> {
  if (!subjectsRequest) {
    subjectsRequest = readJson(subjectsUrl).then(officialSubjects).catch(error => {
      subjectsRequest = undefined;
      throw error;
    });
  }
  return subjectsRequest;
}

export async function thesaurusSuggestions(query: string): Promise<TopicSuggestion[]> {
  if (!window.AtlasData) throw new Error('Atlas is unavailable.');
  const params = new URLSearchParams({ q: query, release: thesaurusRelease, limit: '6' });
  const rows = await window.AtlasData.get('/api/search?' + params);
  if (!Array.isArray(rows)) throw new Error('Atlas could not return its filing terms.');
  return rows.filter((row): row is TopicSuggestion =>
    record(row) && row.release === thesaurusRelease && typeof row.label === 'string' && typeof row.id === 'string');
}

function publisherUrl(value: unknown, hosts: string[]): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.includes(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

function isRule(value: unknown): value is FederalRule {
  return record(value) && typeof value.document_number === 'string' && typeof value.title === 'string'
    && typeof value.type === 'string' && typeof value.publication_date === 'string'
    && (value.topics === null || Array.isArray(value.topics) && value.topics.every(topic => typeof topic === 'string'))
    && publisherUrl(value.html_url, ['www.federalregister.gov', 'federalregister.gov']);
}

export function publisherPdf(rule: FederalRule): string | null {
  return publisherUrl(rule.pdf_url, ['www.govinfo.gov', 'govinfo.gov', 'public-inspection.federalregister.gov'])
    ? rule.pdf_url : null;
}

export function ruleResults(payload: unknown, subject?: FilingSubject) {
  // The publisher omits both results and pagination for a successful zero-count search.
  if (record(payload) && payload.count === 0 && typeof payload.description === 'string'
      && payload.results === undefined && payload.total_pages === undefined) {
    return { rows: [], pages: 0, omitted: 0 };
  }
  if (!record(payload) || !Array.isArray(payload.results) || !payload.results.every(isRule)
      || !Number.isSafeInteger(payload.count) || Number(payload.count) < payload.results.length
      || !Number.isSafeInteger(payload.total_pages) || Number(payload.total_pages) < 0) {
    throw new Error('The Federal Register response could not be verified.');
  }
  const rows = payload.results.filter(row => row.type === 'Rule'
    && (!subject || row.topics?.includes(subject.name)));
  return { rows, pages: Number(payload.total_pages), omitted: payload.results.length - rows.length };
}

export function ruleSearchUrl(words: string, page: number, subject?: FilingSubject): URL {
  const url = new URL(documentsUrl);
  url.searchParams.set('conditions[type][]', 'RULE');
  if (subject) url.searchParams.set('conditions[topics][]', subject.slug);
  if (words) url.searchParams.set('conditions[term]', words);
  for (const field of ['document_number', 'title', 'type', 'publication_date', 'topics', 'html_url', 'pdf_url']) {
    url.searchParams.append('fields[]', field);
  }
  url.searchParams.set('order', words ? 'relevance' : 'newest');
  url.searchParams.set('per_page', '20');
  url.searchParams.set('page', String(page));
  return url;
}

export async function loadRules(words: string, page: number, signal: AbortSignal, subject?: FilingSubject) {
  return ruleResults(await readJson(ruleSearchUrl(words, page, subject), signal), subject);
}

type CitationResult =
  | { status: 'found'; documentNumber: string; title: string; startPage: number }
  | { status: 'missing' | 'ambiguous' | 'scanned' | 'unavailable' };

export async function loadFederalRegisterCitation(
  locator: FederalRegisterLocator, signal: AbortSignal, getJson = readJson,
): Promise<CitationResult> {
  if (locator.scannedIssue) return { status: 'scanned' };

  const lookup = new URL('documents/search-details.json', documentsUrl);
  lookup.searchParams.set('conditions[term]', locator.citation);
  lookup.searchParams.set('omit_spelling_suggestions', 'true');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  try {
    // FederalRegister.gov's citation page reads this dedicated suggestion, separately from ranked matches.
    const result = await getJson(lookup, bounded);
    const suggestion = record(result) && record(result.suggestions) ? result.suggestions.citation : undefined;
    if (!record(suggestion) || suggestion.volume !== String(locator.volume) || suggestion.page !== String(locator.page)) {
      return { status: 'unavailable' };
    }
    const ids = suggestion.document_numbers;
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && /^[A-Za-z0-9]+-[0-9]+$/.test(id))) {
      return { status: 'unavailable' };
    }
    if (ids.length === 0) return { status: 'missing' };
    if (ids.length > 1) return { status: 'ambiguous' };

    const detail = new URL('documents/' + ids[0] + '.json', documentsUrl);
    for (const field of ['document_number', 'title', 'volume', 'start_page', 'end_page']) {
      detail.searchParams.append('fields[]', field);
    }
    const row = await getJson(detail, bounded);
    if (!record(row)) return { status: 'unavailable' };
    const { document_number, title, volume, start_page, end_page } = row;
    if (document_number !== ids[0] || typeof title !== 'string' || !title.trim() || volume !== locator.volume
      || typeof start_page !== 'number' || !Number.isSafeInteger(start_page) || start_page < 1
      || typeof end_page !== 'number' || !Number.isSafeInteger(end_page)
      || locator.page < start_page || locator.page > end_page) {
      return { status: 'unavailable' };
    }
    return { status: 'found', documentNumber: ids[0], title, startPage: start_page };
  } catch {
    return { status: 'unavailable' };
  }
}
