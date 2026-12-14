import { useCollection } from '../lib/use-collection';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Landmark, MessagesSquare, ScrollText, Search } from 'lucide-react';
import { CongressTopicResults } from '../components/congress-topic-results';
import { FederalRegisterSources } from '../components/federal-register-sources';
import { FederalRuleResults } from '../components/federal-rule-results';
import { SiteFooter, SiteHeader } from '../components/site-header';
import { federalRegisterSources } from '../lib/source-links';
import '../app/globals.css';
import './style.css';

const starters: [string, string[]][] = [
  ['Health and safety', ['drinking water', 'Medicare', 'aviation safety']],
  ['Economy and technology', ['artificial intelligence', 'antitrust', 'housing']],
  ['Energy and agriculture', ['clean energy', 'farm bill']],
];

function TopicSearch() {
  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  const congress = params.get('source') === 'congress';
  const {tables} = useCollection(0, Boolean(query && (!congress || params.get('billSubject'))));
  const questions = new URLSearchParams({ q: query });
  const register = congress ? undefined : federalRegisterSources(query);
  return <div className="sg-page topics-page">
    <a className="skip-link" href="#find-records">Skip to topic search</a>
    <SiteHeader active="topics" />
    <main id="find-records" className={'topic-content' + (query ? ' has-query' : '')}>
      {!query && <p className="sg-eyebrow">Rules · Bills · Hearings · Testimony</p>}
      <h1>Topic search</h1>
      {!query && <p className="topic-lede">Search Federal Register rules, congressional bills, committee hearings, and witness testimony by subject, then open the official record.</p>}
      <form method="get" action="/topics/" className="sg-card topic-query" role="search">
        <Search size={22} aria-hidden="true" />
        <label htmlFor="record-query" className="sg-sr">Find rules, bills, hearings and testimony</label>
        <input type="search" name="q" id="record-query" defaultValue={query} placeholder="Try “drinking water” or “farm bill”" required />
        {congress && <input type="hidden" name="source" value="congress" />}
        <button type="submit" className="sg-btn">Search records</button>
      </form>
      {!query ? <>
        <section className="topic-start" aria-labelledby="topic-start-heading">
          <h2 id="topic-start-heading">Start with a topic</h2>
          <p>Pick one to see the final rules on it, then switch to bills, hearings and testimony.</p>
          <ul className="topic-groups">{starters.map(([group, topics]) => <li key={group} className="sg-card">
            <p className="sg-eyebrow">{group}</p>
            <ul>{topics.map(topic => <li key={topic}>
              <a className="topic-chip" href={'/topics/?' + new URLSearchParams({ q: topic })}>{topic} <ArrowRight size={14} aria-hidden="true" /></a>
            </li>)}</ul>
          </li>)}</ul>
        </section>
        <section className="topic-covers" aria-labelledby="topic-covers-heading">
          <h2 id="topic-covers-heading">What you can search</h2>
          <dl>
            <div><dt><ScrollText size={18} aria-hidden="true" />Federal rules</dt>
              <dd>Final rules in the Federal Register, by words in the text or by the publisher’s filing subject. Paste a citation such as 89 FR 32532 to go straight to the page.</dd></div>
            <div><dt><Landmark size={18} aria-hidden="true" />Bills</dt>
              <dd>Bills and resolutions grouped by the legislative subjects the Library of Congress assigns to them.</dd></div>
            <div><dt><MessagesSquare size={18} aria-hidden="true" />Hearings and testimony</dt>
              <dd>Committee hearings by title, with their transcripts. Witness statements are searchable page by page for drinking-water hearings.</dd></div>
          </dl>
        </section>
      </> : <>
        <nav className="topic-source-tabs" aria-label="Sources to search">
          <a aria-current={!congress ? 'page' : undefined} href={'/topics/?' + questions}>Federal rules</a>
          <a aria-current={congress ? 'page' : undefined} href={'/topics/?' + questions + '&source=congress'}>Bills &amp; hearings</a>
        </nav>
        <div className="topic-results">
          {register && register.locators.length > 0 && <FederalRegisterSources locators={register.locators} />}
          {congress ? <CongressTopicResults query={query} table={tables.find(t => t.id === 'congress_bills')} /> : !register?.exact && <FederalRuleResults query={query} table={tables.find(t => t.id === 'federal_register')} />}
        </div>
      </>}
    </main>
    <SiteFooter />
  </div>;
}

createRoot(document.getElementById('root')!).render(<TopicSearch />);
