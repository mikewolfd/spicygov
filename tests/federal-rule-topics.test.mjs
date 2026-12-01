import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFederalRegisterCitation, officialSubjects, publisherPdf, ruleResults, ruleSearchUrl } from '../lib/federal-rule-topics.ts';
import { federalRegisterSources } from '../lib/source-links.ts';

const waterSupply = { name: 'Water supply', slug: 'water-supply' };
const pfas = {
  document_number: '2024-07773', type: 'Rule', publication_date: '2024-04-26',
  title: 'PFAS National Primary Drinking Water Regulation',
  topics: ['Environmental protection', 'Water supply'],
  html_url: 'https://www.federalregister.gov/documents/2024/04/26/2024-07773/pfas-national-primary-drinking-water-regulation',
  pdf_url: 'https://www.govinfo.gov/content/pkg/FR-2024-04-26/pdf/2024-07773.pdf',
};
const feed = {
  ...pfas, document_number: '2026-20979', publication_date: '2026-10-14',
  title: 'Food Additives Permitted in Feed and Drinking Water of Animals; Chromium Propionate',
  topics: ['Food additives'],
  html_url: 'https://www.federalregister.gov/documents/2026/10/14/2026-20979/food-additives-permitted-in-feed-and-drinking-water-of-animals-chromium-propionate',
};

test('a filing selection uses the publisher slug and keeps the original words', () => {
  const params = ruleSearchUrl('drinking water', 2, waterSupply).searchParams;
  assert.equal(params.get('conditions[type][]'), 'RULE');
  assert.equal(params.get('conditions[topics][]'), 'water-supply');
  assert.equal(params.get('conditions[term]'), 'drinking water');
  assert.equal(params.get('page'), '2');
  assert.ok(params.getAll('fields[]').includes('topics'));
  assert.equal(ruleSearchUrl('', 1, waterSupply).searchParams.has('conditions[term]'), false);
});

test('a title match stays discoverable and only an actual rule filing earns the subject label', () => {
  const page = { count: 3, total_pages: 1, results: [pfas, feed, { ...pfas, type: 'Proposed Rule' }] };
  assert.deepEqual(ruleResults(page, waterSupply), { rows: [pfas], pages: 1, omitted: 2 });
  assert.deepEqual(ruleResults(page).rows, [pfas, feed]);
  assert.equal(publisherPdf(pfas), pfas.pdf_url);
  assert.equal(publisherPdf({ ...pfas, pdf_url: 'https://example.com/unofficial.pdf' }), null);
});

test('the documented empty response and unreadable publisher replies have different outcomes', () => {
  assert.deepEqual(ruleResults({ description: 'Documents matching the query', count: 0 }),
    { rows: [], pages: 0, omitted: 0 });
  for (const reply of [{ count: 0 }, { count: 12 }, { error: 'unavailable' },
    { count: 1, total_pages: 1, results: [{ ...pfas, topics: 'Water supply' }] }]) {
    assert.throws(() => ruleResults(reply));
  }
});

test('the thesaurus and ad hoc publisher names keep their own slugs', () => {
  const nativeWater = { name: 'Drinking water', slug: 'drinking-water' };
  assert.deepEqual(officialSubjects({ results: { thesaurus: [waterSupply], ad_hoc: [nativeWater] } }),
    [waterSupply, nativeWater]);
  assert.throws(() => officialSubjects({ results: {} }));
});

const citation = federalRegisterSources('89 FR 16203').locators[0];
const signal = new AbortController().signal;
const suggestion = ids => ({suggestions: {citation: {volume:'89', page:'16203', document_numbers:ids}}});
const exactDocument = {
  document_number:'2024-02637', title: 'Particulate matter standards', volume:89, start_page:16202, end_page:16406,
};

test('the publisher citation endpoint must identify a document whose page range contains the input', async () => {
  const requests = [];
  const result = await loadFederalRegisterCitation(citation, signal, async url => {
    requests.push(url);
    return requests.length === 1 ? suggestion(['2024-02637']) : exactDocument;
  });
  assert.equal(requests[0].pathname, '/api/v1/documents/search-details.json');
  assert.equal(requests[0].searchParams.get('conditions[term]'), '89 FR 16203');
  assert.equal(requests[1].pathname, '/api/v1/documents/2024-02637.json');
  assert.deepEqual(result, {status:'found', documentNumber:'2024-02637', title:exactDocument.title, startPage:16202});
});

test('no match, overlapping documents, digitized editions and failed verification remain distinct', async () => {
  for (const [reply, status] of [
    [suggestion([]), 'missing'],
    [suggestion(['2024-02637', '2024-12345']), 'ambiguous'],
    [{suggestions: {search_refinement: {count: 12}}}, 'unavailable'],
    [suggestion(['../2024-02637']), 'unavailable'],
  ]) {
    assert.deepEqual(await loadFederalRegisterCitation(citation, signal, async () => reply), {status});
  }
  const scanned = federalRegisterSources('1 FR 2').locators[0];
  let fetched = false;
  assert.deepEqual(await loadFederalRegisterCitation(scanned, signal, async () => { fetched = true; }), {status:'scanned'});
  assert.equal(fetched, false);
  assert.deepEqual(await loadFederalRegisterCitation(citation, signal, async () => {
    throw new TypeError('Failed to fetch');
  }), {status:'unavailable'});
});

test('a returned title or document number cannot override a conflicting publisher page range', async () => {
  for (const wrong of [
    {...exactDocument, start_page:16204},
    {...exactDocument, end_page:16202},
    {...exactDocument, volume:88},
    {...exactDocument, document_number:'2024-02638'},
  ]) {
    assert.deepEqual(await loadFederalRegisterCitation(citation, signal, async url =>
      url.pathname.endsWith('/search-details.json') ? suggestion(['2024-02637']) : wrong), {status:'unavailable'});
  }
});
