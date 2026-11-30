import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import '../app/globals.css';
import './style.css';

const endpoint = 'https://mcp.spicygov.ai/mcp';
const command = `claude mcp add --transport http spicygov ${endpoint}`;
const ombHistory = 'https://www.reginfo.gov/public/do/PRAOMBHistory';
const ombPrompt = 'Look up OMB Control No. 0581-0006 with SpicyGov. What information collection does it cover? Give me the inventory date and the official record.';
const civicRelease = 'https://data.spicygov.ai/refspec/releases/f785ec61333fbd80c38e7634b60be30e37b595c16bd257a7552e7652a911db24';
const dataRelease = 'https://data.spicygov.ai/refspec/releases/2026-11-30.1';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('Copied');
    } catch {
      setStatus('Select and copy the text above.');
    }
  }
  return <div className="copy-control">
    <button type="button" onClick={copy} aria-label={label}>
      {status === 'Copied' ? <Check size={16} /> : <Copy size={16} />}
      {status === 'Copied' ? 'Copied' : 'Copy'}
    </button>
    <span className="copy-status" role="status">{status}</span>
  </div>;
}

function OmbLookup() {
  return <section id="check-omb-number" className="mcp-setup" aria-labelledby="omb-heading">
    <h2 id="omb-heading">Check the OMB number on a form</h2>
    <p>Find the <strong>OMB Control No.</strong> printed on the form. The Office of Management and Budget (OMB) assigns this number to an information collection. The publisher lists the requests filed under that number. Open a request to read what the collection covers.</p>
    <form className="mcp-omb-form" action={ombHistory} method="get">
      <label htmlFor="omb-number">OMB control number</label>
      <div>
        <input id="omb-number" name="ombControlNumber" type="text" pattern="[0-9]{4}-[0-9]{4}" placeholder="0581-0006" title="Four digits, a hyphen, and four digits" aria-describedby="omb-format" spellCheck={false} required />
        <button type="submit">Open on Reginfo.gov <ArrowUpRight size={14} aria-hidden="true" /></button>
      </div>
      <small id="omb-format">Enter four digits, a hyphen, and four digits.</small>
    </form>
    <p><a href={`${ombHistory}?ombControlNumber=0581-0006`}>Open the publisher history for 0581-0006</a> and choose request <strong>202308-0581-004</strong> for Specialty Crops Market News.</p>
    <h3>Ask a connected assistant</h3>
    <div className="mcp-command"><code>{ombPrompt}</code><CopyButton value={ombPrompt} label="Copy the OMB lookup example" /></div>
    <p>For your own form, replace the example number and keep the printed label in your question.</p>
  </section>;
}

function RefSpecLinks() {
  return <section id="refspec" className="mcp-setup" aria-labelledby="refspec-heading">
    <h2 id="refspec-heading">RefSpec tools and downloads</h2>
    <dl className="mcp-refspec-list">
      <div>
        <dt><a className="mcp-text-link" href="https://refspec-atlas-explorer.hotgap.workers.dev/">Atlas explorer <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Browse terms by vocabulary, compare meanings, and follow relationships to their sources.</dd>
      </div>
      <div>
        <dt><a className="mcp-text-link" href={`${civicRelease}/vocabulary-pack.sqlite`}>Civic vocabulary pack <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Embed U.S. civic term lookup in an application with a read-only SQLite database. <a href={`${civicRelease}/distribution-seal.json`}>Release seal and checksum</a> for <code>us-civic-core 0.1.0.dev28</code>.</dd>
      </div>
      <div>
        <dt><a className="mcp-text-link" href={`${dataRelease}/refspec-data-2026-11-30.1.zip`}>Dated data ZIP <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Analyze dated agency history, its supporting evidence, or Unified Agenda tables. Release <code>2026-11-30.1</code>.</dd>
        <dd><details><summary>Data ZIP SHA-256</summary><code>0e2c0c3cd129c7de1cef5e707f5dd1e3a0a429e9d54714f8160b048880912052</code></details></dd>
      </div>
      <div>
        <dt><a className="mcp-text-link" href={`${dataRelease}/refspec-0.1.0.dev30-spicygov.2-linux-x86_64.zip`}>Offline installer <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Install the Python readers and their dependencies without network access. Use RefSpec <code>0.1.0.dev30+spicygov.2</code> with CPython 3.12 on Linux x86-64.</dd>
        <dd><details><summary>Offline installer SHA-256</summary><code>bf0abe28414efb8a161d8c9d3928e58eafa0986b39e4e3930554817384ab24d4</code></details></dd>
      </div>
      <div>
        <dt><a className="mcp-text-link" href="#server-heading">Hosted lookup tools</a></dt>
        <dd>Connect an assistant to look up civic terms, identifiers, dated agency history, or legal citations. For an OMB number, use the <a href="#check-omb-number">form lookup example</a>.</dd>
      </div>
    </dl>
  </section>;
}

function McpGuide() {
  useLayoutEffect(() => {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

  return <div className="mcp-page">
    <a href="#connect" className="skip-link">Skip to connection guide</a>
    <header className="topbar">
      <a className="wordmark" href="/">spicygov<span className="brand-star" aria-hidden="true">✳</span></a>
      <nav aria-label="Main">
        <a href="/">Explore</a>
        <a href="/sources/">Sources</a>
        <span className="nav-active" aria-current="page">MCP</span>
        <a href="https://docs.spicygov.ai" target="_blank" rel="noreferrer">Data docs <ArrowUpRight size={13} /></a>
      </nav>
      <span className="header-note">PUBLIC DATA. OPEN POSSIBILITIES.</span>
    </header>
    <main id="connect" className="mcp-content">
      <p className="mcp-eyebrow">SPICYGOV / MCP</p>
      <h1>Public data.<br /><em>Meet your AI.</em></h1>
      <p className="mcp-intro">Connect your AI tools to government records. Model Context Protocol (MCP) lets your assistant discover tables, query data, and follow connections.</p>
      <div className="mcp-jumps">
        <a className="mcp-text-link" href="#check-omb-number">Check an OMB control number</a>
        <a className="mcp-text-link" href="#refspec">RefSpec tools and downloads</a>
      </div>
      <section className="mcp-endpoint" aria-labelledby="server-heading">
        <div className="mcp-section-label"><h2 id="server-heading">Server URL</h2><span>Streamable HTTP</span></div>
        <div className="mcp-copy-row"><code>{endpoint}</code><CopyButton value={endpoint} label="Copy server URL" /></div>
        <p>Public access. No API key required.</p>
      </section>
      <section className="mcp-setup" aria-labelledby="setup-heading">
        <h2 id="setup-heading">Connect in your app</h2>
        <p>Add a remote MCP server, name it <strong>SpicyGov</strong>, and paste the URL above. Choose HTTP if your app asks for a transport.</p>
        <details>
          <summary>Using Claude Code?</summary>
          <p>Run this in your terminal, then use <code>/mcp</code> in Claude Code to check the connection.</p>
          <div className="mcp-command"><code>{command}</code><CopyButton value={command} label="Copy Claude Code command" /></div>
          <a className="mcp-text-link" href="https://code.claude.com/docs/en/mcp" target="_blank" rel="noreferrer">Claude Code setup guide <ArrowUpRight size={14} /></a>
        </details>
      </section>
      <section className="mcp-setup" aria-labelledby="clients-heading">
        <h2 id="clients-heading">Tested clients &amp; HTTP scripts</h2>
        <p>Tested public clients that connect directly include the official <code>mcp</code> SDK, Claude.ai, Claude Code, <code>curl</code>, Python <code>httpx</code> and <code>requests</code>, and Node <code>fetch</code>.</p>
        <p>Cloudflare edge checks return HTTP 403 for bare Python <code>urllib</code> requests sent with the default <code>Python-urllib</code> header. For scripted access, use the <code>mcp</code> SDK, <code>httpx</code>, or <code>requests</code>, or send an explicit identifying <code>User-Agent</code> header for your tool (for example, <code>my-research-script/1.0</code>).</p>
      </section>
      <section className="mcp-try" aria-labelledby="try-heading">
        <h2 id="try-heading">Start with a question</h2>
        <blockquote>“What datasets are available? Show me how bills connect to their sponsors.”</blockquote>
        <p>Ask for source records with your answer so you can check the results.</p>
      </section>
      <OmbLookup />
      <RefSpecLinks />
      <footer className="mcp-footer"><a href="/">Explore the data yourself <span aria-hidden="true">→</span></a><a href="https://docs.spicygov.ai">Read the data docs <ArrowUpRight size={14} /></a></footer>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<McpGuide />);
