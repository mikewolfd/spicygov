import type { Dataset } from '../lib/catalog';
import { TopicProfileLink } from './profiles/topic-profile-link';
import { useEffect, useMemo, useState } from 'react';
import {
  loadRules, loadSubjects, publisherPdf, subjectsUrl, thesaurusSuggestions,
  type FederalRule, type FilingSubject, type TopicSuggestion,
} from '../lib/federal-rule-topics';

function href(query: string, subject?: FilingSubject, includeWords = true, page = 1) {
  const params = new URLSearchParams({ q: query });
  if (subject) params.set('fr', subject.slug);
  if (subject && !includeWords) params.set('frWords', '0');
  if (page > 1) params.set('frPage', String(page));
  return '/topics/?' + params;
}

// The unfiltered first page feeds both the result list and the filing-subject chips, so it is fetched once.
const firstPages = new Map<string, ReturnType<typeof loadRules>>();
function firstPage(query: string) {
  let request = firstPages.get(query);
  if (!request) {
    request = loadRules(query, 1, new AbortController().signal);
    firstPages.set(query, request);
    request.catch(() => firstPages.delete(query));
  }
  return request;
}

// Filing subjects the publisher put on the returned rules. Each has a verified slug and at least one
// matching rule, unlike a thesaurus term such as "Drinking water" that no rule is filed under.
function observedSubjects(rows: FederalRule[], subjects: FilingSubject[], query: string) {
  const counts = new Map<string, number>();
  for (const rule of rows) for (const name of rule.topics || []) counts.set(name, (counts.get(name) || 0) + 1);
  const words = query.toLowerCase().split(/\W+/).filter(word => word.length > 2);
  const named = (subject: FilingSubject) => Number(words.some(word => subject.name.toLowerCase().includes(word)));
  return subjects.filter(subject => counts.has(subject.name))
    .sort((a, b) => named(b) - named(a) || counts.get(b.name)! - counts.get(a.name)! || a.name.localeCompare(b.name))
    .slice(0, 6);
}

function RuleList({ query, subject, includeWords, page, table }: {
  table?: Dataset;
  query: string; subject?: FilingSubject; includeWords: boolean; page: number;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadRules>>>();
  const [error, setError] = useState('');
  const words = includeWords ? query : '';
  useEffect(() => {
    const controller = new AbortController();
    (subject || page > 1 ? loadRules(words, page, controller.signal, subject) : firstPage(words)).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(String(cause.message || cause));
    });
    return () => controller.abort();
  }, [words, page, subject]);

  return <section className="topic-records" aria-label="Federal rule results">
    <h3>{subject ? 'Filed under ' + subject.name : 'Federal Register text search'}</h3>
    {subject && <p className="topic-scope">
      {includeWords ? 'Within results for “' + query + '”. ' : 'Showing the selected filing subject. '}
      <a href={href(query, subject, !includeWords)}>{includeWords ? 'Show the whole subject' : 'Search within this subject'}</a>
      {' · '}<a href={href(query)}>Clear filing subject</a>
    </p>}
    {error && <p role="alert">{error} <a href={location.href}>Retry</a></p>}
    {!result && !error && <p role="status">Searching Federal Register rules…</p>}
    {result && <>
      {result.rows.length === 0 && <p role="status">{result.pages > 1 ? 'No verified matches on this page.'
        : subject && includeWords ? 'No rule filed under ' + subject.name + ' matches “' + query + '”. Pick another filing subject above, or clear it.'
          : 'No matching rules returned by the Federal Register.'}</p>}
      {result.omitted > 0 && <p>Some returned records lacked the requested type or filing subject and were excluded.</p>}
      <ol className="topic-result-list">
        {result.rows.map(rule => {
          const pdf = publisherPdf(rule);
          return <li key={rule.document_number}>
            <p className="topic-record-meta">{rule.publication_date} · FR Doc. {rule.document_number}</p>
            <a className="topic-record-title" href={pdf || rule.html_url} target="_blank" rel="noopener noreferrer">{rule.title}{pdf && ' (PDF)'}</a>
            <p className="topic-record-reason"><TopicProfileLink table={table}
              row={{document_number:rule.document_number, publication_date:rule.publication_date}} />{subject ? 'Filed under ' + subject.name
              : rule.title.toLowerCase().includes(query.toLowerCase()) ? 'Words in the rule title' : 'Federal Register text match'}
              {pdf && <> · <a href={rule.html_url} target="_blank" rel="noopener noreferrer">Federal Register record</a></>}
            </p>
          </li>;
        })}
      </ol>
      {(page > 1 || page < result.pages) && <nav aria-label="Rule result pages" className="topic-paging">
        {page > 1 && <a href={href(query, subject, includeWords, page - 1)}>Previous rules</a>}
        <span>Page {page} of {result.pages}</span>
        {page < result.pages && <a href={href(query, subject, includeWords, page + 1)}>Next rules</a>}
      </nav>}
    </>}
  </section>;
}

export function FederalRuleResults({ query, table }: { query: string; table?: Dataset }) {
  const params = new URLSearchParams(location.search);
  const slug = params.get('fr');
  const includeWords = !slug || params.get('frWords') !== '0';
  const requestedPage = Number(params.get('frPage'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const [subjects, setSubjects] = useState<FilingSubject[]>();
  const [suggestions, setSuggestions] = useState<TopicSuggestion[]>([]);
  const [textRules, setTextRules] = useState<FederalRule[]>([]);
  const [listError, setListError] = useState('');
  const [other, setOther] = useState(false);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    let active = true;
    loadSubjects().then(rows => { if (active) setSubjects(rows); })
      .catch(cause => { if (active) setListError(String(cause.message || cause)); });
    // Thesaurus terms only decorate a chip with its Atlas link; the list works without them.
    thesaurusSuggestions(query).then(rows => { if (active) setSuggestions(rows); }).catch(() => {});
    firstPage(query).then(result => { if (active) setTextRules(result.rows); }).catch(() => {});
    return () => { active = false; };
  }, [query]);

  const selected = subjects?.find(subject => subject.slug === slug);
  const normalized = filter.trim().toLowerCase();
  const observed = useMemo(() => subjects ? observedSubjects(textRules, subjects, query) : [], [textRules, subjects, query]);
  const matches = useMemo(() => !subjects || !normalized ? []
    : subjects.filter(subject => subject.name.toLowerCase().includes(normalized))
      .sort((a, b) => Number(b.name.toLowerCase() === normalized) - Number(a.name.toLowerCase() === normalized)
        || a.name.localeCompare(b.name)).slice(0, 12), [subjects, normalized]);
  const chip = (subject: FilingSubject) => {
    const term = suggestions.find(item => item.label === subject.name);
    return <li key={subject.slug}>
      <a href={href(query, subject)} aria-current={subject.slug === slug ? 'true' : undefined}
        aria-label={'Browse rules filed under ' + subject.name}>{subject.name}</a>
      {term && <a className="topic-term-source" href={'/atlas/?' + new URLSearchParams({ q: term.label, open: term.id })}
        aria-label={'Inspect ' + term.label + ' in the Federal Register thesaurus'}>Thesaurus</a>}
    </li>;
  };
  return <section aria-labelledby="rules-heading">
    <h2 id="rules-heading">Federal rules</h2>
    <div className="topic-narrow">
      <p id="fr-narrow-label">Narrow by filing subject:</p>
      <ul className="topic-choices" aria-labelledby="fr-narrow-label">
        {observed.map(chip)}
        <li><button type="button" aria-expanded={other} aria-controls="fr-subject-other" onClick={() => setOther(!other)}>Other subject…</button></li>
      </ul>
    </div>
    <div id="fr-subject-other" className="topic-subjects" hidden={!other}>
      <label htmlFor="fr-subject-filter" className="sg-sr">Filter filing subjects</label>
      <input id="fr-subject-filter" type="search" value={filter} placeholder="Filter filing subjects…" onChange={e => setFilter(e.target.value)} />
      {listError && <p role="alert">{listError} <a href={subjectsUrl} target="_blank" rel="noopener noreferrer">Open the publisher’s subject list</a></p>}
      {!subjects && !listError && <p role="status">Loading filing subjects…</p>}
      {subjects && normalized && matches.length === 0 && <p>No filing subjects matched these words. Try part of a subject name.</p>}
      <ul className="topic-choices">{matches.map(chip)}</ul>
    </div>
    {slug && subjects && !selected && <p role="alert">The selected filing subject is unavailable in the publisher’s list.
      {' '}<a href={href(query)}>Clear filing subject</a></p>}
    {(!slug || selected) && <RuleList table={table} key={JSON.stringify([query, slug, includeWords, page])}
      query={query} page={page} includeWords={includeWords} subject={selected} />}
  </section>;
}
