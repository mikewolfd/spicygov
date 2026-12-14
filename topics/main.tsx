import { explorerHref } from '../lib/explorer-location';
import { useState } from 'react';
import { IdSearch } from '../components/profiles/id-search';
import { useCollection } from '../lib/use-collection';
import { createRoot } from 'react-dom/client';
import { CongressTopicResults } from '../components/congress-topic-results';
import { FederalRegisterSources } from '../components/federal-register-sources';
import { FederalRuleResults } from '../components/federal-rule-results';
import { federalRegisterSources } from '../lib/source-links';
import '../app/globals.css';
import './style.css';
import '../components/profiles/profiles.css';

function TopicSearch() {
  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  const congress = params.get('source') === 'congress';
  const [lookup, setLookup] = useState(false);
  const {tables, error} = useCollection(0, lookup || Boolean(query && (!congress || params.get('billSubject'))));
  const questions = new URLSearchParams({ q: query });
  const register = congress ? undefined : federalRegisterSources(query);
  return <div className="topics-page">
    <a className="skip-link" href="#find-records">Skip to topic search</a>
    <header className="topbar">
      <a className="wordmark" href="/">spicygov<span className="brand-star" aria-hidden="true">✳</span></a>
      <nav aria-label="Main">
        <a href="/search/">Search</a><a href={explorerHref}>Explore</a><span className="nav-active" aria-current="page">Topics</span>
        <a href="/sources/">Sources</a><a href="/mcp/">MCP</a>
      </nav>
      <IdSearch tables={tables} error={error} onOpen={() => setLookup(true)} onNavigate={href => window.location.assign(href)} />
    </header>
    <main id="find-records" className="topic-content">
      <h1>Topic search</h1>
      <form method="get" action="/topics/" className="topic-query">
        <label htmlFor="record-query">Find rules, bills, hearings and testimony</label>
        <div><input type="search" name="q" id="record-query" defaultValue={query} required />
          {congress && <input type="hidden" name="source" value="congress" />}
          <button type="submit">Search records</button></div>
      </form>
      {!query ? <p className="topic-example">Try <a href="/topics/?q=drinking+water">drinking water</a>.</p> : <>
        <nav className="topic-source-tabs" aria-label="Sources to search">
          <a aria-current={!congress ? 'page' : undefined} href={'/topics/?' + questions}>Federal rules</a>
          <a aria-current={congress ? 'page' : undefined} href={'/topics/?' + questions + '&source=congress'}>Bills, hearings and testimony</a>
        </nav>
        {register && register.locators.length > 0 && <FederalRegisterSources locators={register.locators} />}
        {congress ? <CongressTopicResults query={query} table={tables.find(t => t.id === 'congress_bills')} /> : !register?.exact && <FederalRuleResults query={query} table={tables.find(t => t.id === 'federal_register')} />}
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<TopicSearch />);
