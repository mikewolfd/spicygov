import { createRoot } from 'react-dom/client';
import { CongressTopicResults } from '../components/congress-topic-results';
import { FederalRegisterSources } from '../components/federal-register-sources';
import { FederalRuleResults } from '../components/federal-rule-results';
import { federalRegisterSources } from '../lib/source-links';
import '../app/globals.css';
import './style.css';

function TopicSearch() {
  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  const congress = params.get('source') === 'congress';
  const questions = new URLSearchParams({ q: query });
  const register = congress ? undefined : federalRegisterSources(query);
  return <div className="topics-page">
    <a className="skip-link" href="#find-records">Skip to topic search</a>
    <header className="topbar">
      <a className="wordmark" href="/">spicygov<span className="brand-star" aria-hidden="true">✳</span></a>
      <nav aria-label="Main">
        <a href="/">Explore</a><span className="nav-active" aria-current="page">Topics</span>
        <a href="/sources/">Sources</a><a href="/mcp/">MCP</a>
      </nav>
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
        {congress ? <CongressTopicResults query={query} /> : !register?.exact && <FederalRuleResults query={query} />}
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<TopicSearch />);
