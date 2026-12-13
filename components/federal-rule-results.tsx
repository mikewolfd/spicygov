import type { Dataset } from '../lib/catalog';
import { TopicProfileLink } from './profiles/topic-profile-link';
import { useEffect, useState } from 'react';
import {
  loadRules, loadSubjects, publisherPdf, subjectsUrl, thesaurusSuggestions,
  type FilingSubject, type TopicSuggestion,
} from '../lib/federal-rule-topics';

function href(query: string, subject?: FilingSubject, includeWords = true, page = 1) {
  const params = new URLSearchParams({ q: query });
  if (subject) params.set('fr', subject.slug);
  if (subject && !includeWords) params.set('frWords', '0');
  if (page > 1) params.set('frPage', String(page));
  return '/topics/?' + params;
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
    loadRules(words, page, controller.signal, subject).then(data => {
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
      {result.rows.length === 0 && <p role="status">{result.pages > 1
        ? 'No verified matches on this page.' : 'No matching rules returned by the Federal Register.'}</p>}
      {result.omitted > 0 && <p>Some returned records lacked the requested type or filing subject and were excluded.</p>}
      <ol className="topic-result-list">
        {result.rows.map(rule => {
          const pdf = publisherPdf(rule);
          return <li key={rule.document_number}>
            <p className="topic-record-meta">{rule.publication_date} · {rule.document_number}</p>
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
  const [listError, setListError] = useState('');
  const [atlasError, setAtlasError] = useState(false);
  const [filter, setFilter] = useState(query);
  useEffect(() => {
    let active = true;
    loadSubjects().then(rows => { if (active) setSubjects(rows); })
      .catch(cause => { if (active) setListError(String(cause.message || cause)); });
    if (query) thesaurusSuggestions(query).then(rows => { if (active) setSuggestions(rows); })
      .catch(() => { if (active) setAtlasError(true); });
    return () => { active = false; };
  }, [query]);

  const selected = subjects?.find(subject => subject.slug === slug);
  const normalized = filter.trim().toLowerCase();
  const choices = new Map<string, { subject: FilingSubject; term?: TopicSuggestion }>();
  if (subjects) {
    if (filter === query) {
      for (const term of suggestions) {
        const subject = subjects.find(item => item.name === term.label);
        if (subject) choices.set(subject.slug, { subject, term });
      }
    }
    if (normalized) {
      const matches = subjects.filter(subject => subject.name.toLowerCase().includes(normalized))
        .sort((a, b) => Number(b.name.toLowerCase() === normalized) - Number(a.name.toLowerCase() === normalized)
          || a.name.localeCompare(b.name));
      for (const subject of matches.slice(0, 12)) {
        if (!choices.has(subject.slug)) choices.set(subject.slug, { subject });
      }
    }
  }
  return <section aria-labelledby="rules-heading">
    <h2 id="rules-heading">Federal rules</h2>
    <details className="topic-subjects" open={!slug}>
      <summary>Choose a Federal Register filing subject</summary>
      <label htmlFor="fr-subject-filter">Find a filing subject</label>
      <input id="fr-subject-filter" type="search" value={filter} onChange={e => setFilter(e.target.value)} />
      {listError && <p role="alert">{listError} <a href={subjectsUrl} target="_blank" rel="noopener noreferrer">Open the publisher’s subject list</a></p>}
      {!subjects && !listError && <p role="status">Loading filing subjects…</p>}
      {atlasError && <p>Atlas suggestions are unavailable. You can look up a publisher subject by name.</p>}
      {subjects && normalized && choices.size === 0 && <p>No filing subjects matched these words. Try part of a subject name.</p>}
      <ul className="topic-choices">
        {[...choices.values()].map(({ subject, term }) => <li key={subject.slug}>
          <a href={href(query, subject)} aria-label={'Browse rules filed under ' + subject.name}>{subject.name}</a>
          {term && <a className="topic-term-source" href={'/atlas/?' + new URLSearchParams({ q: term.label, open: term.id })}
            aria-label={'Inspect ' + term.label + ' in the Federal Register thesaurus'}>Thesaurus</a>}
        </li>)}
      </ul>
    </details>
    {slug && subjects && !selected && <p role="alert">The selected filing subject is unavailable in the publisher’s list.
      {' '}<a href={href(query)}>Clear filing subject</a></p>}
    {(!slug || selected) && <RuleList table={table} key={JSON.stringify([query, slug, includeWords, page])}
      query={query} page={page} includeWords={includeWords} subject={selected} />}
  </section>;
}
