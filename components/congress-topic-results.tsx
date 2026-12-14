import type { Dataset } from '../lib/catalog';
import { TopicProfileLink } from './profiles/topic-profile-link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  billLabel, billSource, congressTopicIndex as index, documentSource, explorer, filedBills,
  findPassages, hearingSource, hearingTitles, hearingsByBill, includesWords, phraseInQuestion,
  isBillId, readCongressTable, statementName, subjectChoices, type Bill, type Hearing, type Statement,
} from '../lib/congress-topics';

type ReadState<T> = { rows?: T[]; error?: string; retry: () => void };

function useTable<T>(load: () => Promise<T[]>): ReadState<T> {
  const [data, setData] = useState<{ rows?: T[]; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setData({});
    load().then(rows => { if (current) setData({ rows }); }, error => {
      if (current) setData({ error: error instanceof Error ? error.message : 'The source could not be read.' });
    });
    return () => { current = false; };
  }, [load, attempt]);
  return { ...data, retry: () => setAttempt(value => value + 1) };
}

const loadBills = () => readCongressTable('legislative_subjects');
const loadHearings = () => readCongressTable('hearings');
const loadTestimony = () => readCongressTable('testimony');

function Status({ state, name }: { state: ReadState<unknown>; name: string }) {
  if (state.rows) return null;
  if (state.error) return <p role="alert">{name} unavailable. {state.error} <button onClick={state.retry}>Retry</button></p>;
  return <p role="status">Loading {name.toLowerCase()}…</p>;
}

function Results<T>({ rows, render, empty, unit }: {
  rows: T[]; render: (row: T) => ReactNode; empty: string; unit: string;
}) {
  const [limit, setLimit] = useState(10);
  if (!rows.length) return <p>{empty}</p>;
  return <>
    <p className="topic-record-meta topic-count">{rows.length.toLocaleString()} {unit}</p>
    <ul className="topic-result-list">{rows.slice(0, limit).map(render)}</ul>
    {limit < rows.length && <button className="topic-paging" onClick={() => setLimit(limit + 10)}>Show more {unit}</button>}
  </>;
}

function HearingRecord({ hearing, testimony, reason }: { hearing: Hearing; testimony: ReadState<Statement>; reason: string }) {
  const listed = hearing.subject_keys.filter(isBillId);
  const hasStatementIndex = includesWords(hearing.title, index.term);
  const statements = testimony.rows?.filter(item => item.event_id === hearing.event_id);
  return <details>
    <summary>{hearing.title} <span className="topic-record-meta"> · <span className="topic-nowrap">Hearing {hearing.event_id}</span></span></summary>
    <p className="topic-record-reason">{reason} · {hearing.date}</p>
    <p>{listed.length ? 'This hearing lists ' + listed.map(billLabel).join(', ') + '.' : 'No bill is listed in this hearing record.'}</p>
    <a href={hearingSource(hearing.event_id)} target="_blank" rel="noopener noreferrer">Open hearing {hearing.event_id} in Congress Explorer</a>
    {hearing.transcripts.length ? <ul>{hearing.transcripts.map(t =>
      <li key={t.key}>
        {t.kind === 'printed_hearing' ? 'Published hearing transcript' : 'Committee transcript'}{' · '}
        <a href={t.pdf || (t.package ? 'https://www.govinfo.gov/app/details/' + t.package : documentSource(t.key))} target="_blank" rel="noopener noreferrer">
          {t.filename || t.package || 'Open transcript'}</a>
        {t.package && <>{' · '}<a href={'https://www.govinfo.gov/app/details/' + t.package} target="_blank" rel="noopener noreferrer">GovInfo publication record</a></>}
      </li>
    )}</ul> : <p>This release lists no printed hearing or committee transcript for this event.</p>}
    {hasStatementIndex && <>
      <h4>Witness statements attached to this hearing</h4>
      <Status state={testimony} name="Witness statements" />
      {statements?.length === 0 && <p>This hearing has no linked witness-statement PDFs in the selected release.</p>}
      <ul>{statements?.map(row => <li key={row.key}>
        <a href={row.verified_pdf || row.publisher || documentSource(row.key)} target="_blank" rel="noopener noreferrer">{statementName(row)} · witness statement</a>
      </li>)}</ul>
    </>}
  </details>;
}

const termUrl = (query: string, subject?: string) => '/topics/?' + new URLSearchParams({
  q: query, source: 'congress', ...(subject ? { billSubject: subject } : {}),
});

function Bills({ query, bills, hearings, testimony, table }: {
  table?: Dataset;
  query: string; bills: ReadState<Bill>; hearings: ReadState<Hearing>; testimony: ReadState<Statement>;
}) {
  // The inputs start empty and fall back to the page query, so a typed filter never has to be cleared first.
  const [subjectFilter, setSubjectFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const subjectQuery = subjectFilter.trim() ? subjectFilter : query;
  const [billQuery, setBillQuery] = useState('');
  const selected = new URLSearchParams(location.search).get('billSubject') || '';
  const terms = useMemo(() => [...new Set(bills.rows?.flatMap(b => b.subjects))].sort(), [bills.rows]);
  const links = useMemo(() => hearingsByBill(hearings.rows || []), [hearings.rows]);
  const choices = useMemo(() => subjectChoices(terms, subjectQuery, bills.rows || [], hearings.rows || []),
    [terms, subjectQuery, bills.rows, hearings.rows]);
  const matches = useMemo(() => selected && bills.rows ? filedBills(bills.rows, selected, billQuery, links, query) : [],
    [selected, bills.rows, billQuery, links, query]);
  return <section className="sg-card topic-panel" aria-labelledby="congress-bill-heading">
    <h3 id="congress-bill-heading">Bills by legislative subject</h3>
    <details className="topic-subjects" open={!selected}>
      <summary>Choose a legislative subject</summary>
      <label htmlFor="congress-subject">Find a subject assigned to bills by the Library of Congress</label>
      <input id="congress-subject" type="search" value={subjectFilter} placeholder="Filter legislative subjects…"
        onChange={e => { setSubjectFilter(e.target.value); setShowAll(false); }} />
      <Status state={bills} name="Legislative subjects" />
      {bills.rows && hearings.rows && subjectQuery.trim() && !choices.length && <p>No subject names or related bills matched. Try part of a subject name.</p>}
      {choices.some(choice => choice.assignedBills > 0) && <p className="topic-scope">Suggestions include subjects assigned to bills whose
        title or listed hearing contains “{phraseInQuestion(subjectQuery) || subjectQuery.trim()}”.</p>}
      <ul className={'topic-choices' + (showAll ? '' : ' is-capped')}>{choices.map(({ label: term }) => <li key={term}>
        <a href={termUrl(query, term)} aria-label={'Browse bills filed under ' + term}>{term}</a>
      </li>)}</ul>
      {!showAll && choices.length > 5 && <button type="button" className="topic-choices-more" onClick={() => setShowAll(true)}>Show more</button>}
      {choices.some(choice => choice.label === 'Water quality') && <p className="topic-scope"><a href={'/atlas/?' + new URLSearchParams({
        q: 'Water quality', open: 'urn:ref:source-concept:v2:loc-lst:019fc9f2-c758-7ca0-9dc3-ccc4e104c641',
      })}>Water quality in the legislative vocabulary</a></p>}
    </details>
    {selected && <>
      <Status state={bills} name="Bill subject assignments" />
      {bills.rows && !terms.includes(selected) && <p>This subject does not occur in the selected release. <a href={termUrl(query)}>Clear subject</a></p>}
      {terms.includes(selected) && <>
        <p>Filed under <strong>{selected}</strong> in the publisher’s BILLSTATUS records. <a href={termUrl(query)}>Clear subject</a></p>
        <label htmlFor="congress-bill-filter">Narrow these bills by number or title</label>
        <input id="congress-bill-filter" type="search" value={billQuery} onChange={e => setBillQuery(e.target.value)} />
        <Results key={selected + billQuery} rows={matches} unit="bills and resolutions"
          empty="No bill with this assigned subject matched the bill number or title."
          render={bill => <li key={bill.bill_id}><details>
            <summary className="topic-record-title">{billLabel(bill.bill_id)} · {bill.title || 'Title unavailable'}</summary>
            <p className="topic-record-reason">Bill subject: {selected}</p>
            <p><TopicProfileLink table={table} row={{bill_id:bill.bill_id}} />
              <a href={explorer + '?' + new URLSearchParams({ tab: 'subjects', subject: bill.bill_id })} target="_blank" rel="noopener noreferrer">Open bill in Congress Explorer</a>
              {' · '}<a href={billSource(bill.bill_id)} target="_blank" rel="noopener noreferrer">Publisher’s bill subject record (BILLSTATUS)</a></p>
            <h4>Hearings that explicitly list this bill</h4>
            <Status state={hearings} name="Hearing links" />
            {hearings.rows && !(links.get(bill.bill_id)?.length) && <p>No hearing in this release lists this bill.</p>}
            <ul>{links.get(bill.bill_id)?.map(h => <li key={h.event_id}><HearingRecord hearing={h} testimony={testimony}
              reason="The meeting record explicitly lists this bill" /></li>)}</ul>
          </details></li>} />
      </>}
    </>}
  </section>;
}

function Titles({ query, hearings, testimony }: { query: string; hearings: ReadState<Hearing>; testimony: ReadState<Statement> }) {
  const [typed, setTyped] = useState('');
  const words = typed.trim() ? typed : query;
  const suggested = phraseInQuestion(words);
  const matches = useMemo(() => hearingTitles(hearings.rows || [], words), [hearings.rows, words]);
  return <section className="sg-card topic-panel" aria-labelledby="congress-title-heading">
    <h3 id="congress-title-heading">Hearing titles</h3>
    <label htmlFor="congress-title">Words in the hearing title</label>
    <input type="search" id="congress-title" value={typed} placeholder="Filter hearing titles…" onChange={e => setTyped(e.target.value)} />
    {!typed.trim() && <p className="topic-scope">Showing hearing titles that contain “{query}”.</p>}
    {suggested && <button onClick={() => setTyped(suggested)}>Search titles for “{suggested}”</button>}
    <Status state={hearings} name="Hearing titles" />
    {hearings.rows && words.trim() && <Results key={words} rows={matches} unit="matching hearings"
      empty="No hearing title in this release contains this phrase."
      render={h => <li key={h.event_id}><HearingRecord hearing={h} testimony={testimony} reason="These words appear in the hearing title" /></li>} />}
  </section>;
}

function Testimony({ query, data, hearings }: { query: string; data: ReadState<Statement>; hearings: ReadState<Hearing> }) {
  const [words, setWords] = useState(query);
  const suggested = phraseInQuestion(words);
  const hits = useMemo(() => findPassages(data.rows || [], words), [data.rows, words]);
  return <section className="sg-card topic-panel" aria-labelledby="congress-passage-heading">
    <h3 id="congress-passage-heading">Words in witness testimony</h3>
    <p className="topic-scope">Search PDF pages from witness statements attached to hearings with “{index.term}” in their titles.
      {' '}<a href={explorer + '?' + new URLSearchParams({ q: query, mode: 'passages' })} target="_blank" rel="noopener noreferrer">Search the broader Congress Explorer archive</a></p>
    <label htmlFor="congress-passage">Find a phrase in witness statements</label>
    <input id="congress-passage" type="search" value={words} onChange={e => setWords(e.target.value)} />
    {suggested && <button onClick={() => setWords(suggested)}>Search witness pages for “{suggested}”</button>}
    <Status state={data} name="Witness page text" />
    {data.rows && words.trim() && <Results key={words} rows={hits} unit="matching pages"
      empty="This phrase did not occur in the indexed witness pages for these drinking-water hearings."
      render={hit => {
        const row = hit.statement;
        const hearingTitle = hearings.rows?.find(h => h.event_id === row.event_id)?.title;
        return <li key={row.key + '-' + hit.page}>
          <strong>{statementName(row)} · page {hit.page}</strong>
          <blockquote>{hit.before}<mark>{hit.match}</mark>{hit.after}</blockquote>
          {row.verified_pdf ? <a href={row.verified_pdf + '#page=' + hit.page} target="_blank" rel="noopener noreferrer">Open source PDF at page {hit.page}</a> :
            <a href={documentSource(row.key)} target="_blank" rel="noopener noreferrer">Open the archived statement</a>}
          {' · '}<a href={hearingSource(row.event_id)} target="_blank" rel="noopener noreferrer">{hearingTitle || 'Hearing ' + row.event_id}</a>
        </li>;
      }} />}
  </section>;
}

export function CongressTopicResults({ query, table }: { query: string; table?: Dataset }) {
  const bills = useTable(loadBills), hearings = useTable(loadHearings), testimony = useTable(loadTestimony);
  return <section aria-labelledby="congress-topic-heading">
    <h2 id="congress-topic-heading">Bills, hearings and testimony</h2>
    <p className="topic-scope">Bill subjects and hearing titles cover the records in <a href={index.manifest} target="_blank" rel="noopener noreferrer">
      Congressional Tech release {index.release.slice(0, 12)}</a>. The witness search covers the drinking-water hearings in that release.</p>
    <Bills table={table} query={query} bills={bills} hearings={hearings} testimony={testimony} />
    <Titles query={query} hearings={hearings} testimony={testimony} />
    <Testimony query={query} data={testimony} hearings={hearings} />
  </section>;
}
