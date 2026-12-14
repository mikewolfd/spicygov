import { briefingPrompt, originalBill } from '../lib/briefing';
import { explorerHref } from '../lib/explorer-location';
import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, ArrowUpRight, ChevronDown, Plug } from 'lucide-react';
import { CopyButton, endpoint } from '../components/mcp-copy';
import '../app/globals.css';
import '../topics/style.css'; // shared .sg-* page chrome
import './style.css';

const command = `claude mcp add --transport http spicygov ${endpoint}`;
const ombHistory = 'https://www.reginfo.gov/public/do/PRAOMBHistory';
const ombPrompt = 'Look up OMB Control No. 0581-0006 with SpicyGov. What information collection does it cover? Give me the inventory date and the official record.';
const civicRelease = 'https://data.spicygov.ai/refspec/releases/f785ec61333fbd80c38e7634b60be30e37b595c16bd257a7552e7652a911db24';
const dataRelease = 'https://data.spicygov.ai/refspec/releases/2026-11-30.1';

function OmbLookup() {
  return <section id="check-omb-number" className="sg-card mcp-card mcp-omb" aria-labelledby="omb-heading">
    <div>
      <p className="sg-eyebrow">Paperwork lookup</p>
      <h2 id="omb-heading">Check the OMB number on a form</h2>
      <p>Find the <strong>OMB Control No.</strong> printed on the form. The Office of Management and Budget (OMB) assigns this number to an information collection. The publisher lists the requests filed under that number. Open a request to read what the collection covers.</p>
      <form className="mcp-omb-form" action={ombHistory} method="get" target="_blank" rel="noopener noreferrer">
        <label htmlFor="omb-number">OMB control number</label>
        <div>
          <input id="omb-number" name="ombControlNumber" type="text" pattern="[0-9]{4}-[0-9]{4}" placeholder="0581-0006" title="Four digits, a hyphen, and four digits" aria-describedby="omb-format" spellCheck={false} required />
          <button type="submit" className="sg-btn">Open on Reginfo.gov <ArrowUpRight size={14} aria-hidden="true" /></button>
        </div>
        <small id="omb-format">Enter four digits, a hyphen, and four digits.</small>
      </form>
      <p><a href={`${ombHistory}?ombControlNumber=0581-0006`} target="_blank" rel="noopener noreferrer">Open the publisher history for 0581-0006</a> and choose request <strong>202308-0581-004</strong> for Specialty Crops Market News.</p>
    </div>
    <div className="mcp-omb-ask">
      <h3>Ask a connected assistant</h3>
      <div className="mcp-command"><code>{ombPrompt}</code><CopyButton value={ombPrompt} label="Copy the OMB lookup example" /></div>
      <p>For your own form, replace the example number and keep the printed label in your question.</p>
    </div>
  </section>;
}

function RefSpecLinks() {
  return <section id="refspec" className="mcp-section" aria-labelledby="refspec-heading">
    <p className="sg-eyebrow">For developers</p>
    <h2 id="refspec-heading">RefSpec tools and downloads</h2>
    <dl className="mcp-refspec-list">
      <div className="sg-card">
        <dt><a className="mcp-text-link" href="/atlas/">Atlas explorer</a></dt>
        <dd>Search vocabulary terms, inspect their relationships, and open publisher evidence.</dd>
      </div>
      <div className="sg-card">
        <dt><a className="mcp-text-link" href={`${civicRelease}/vocabulary-pack.sqlite`} target="_blank" rel="noopener noreferrer">Civic vocabulary pack <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Embed U.S. civic term lookup in an application with a read-only SQLite database. <a href={`${civicRelease}/distribution-seal.json`} target="_blank" rel="noopener noreferrer">Release seal and checksum</a> for <code>us-civic-core 0.1.0.dev28</code>.</dd>
      </div>
      <div className="sg-card">
        <dt><a className="mcp-text-link" href={`${dataRelease}/refspec-data-2026-11-30.1.zip`} target="_blank" rel="noopener noreferrer">Dated data ZIP <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Analyze dated agency history, its supporting evidence, or Unified Agenda tables. Release <code>2026-11-30.1</code>.</dd>
        <dd><details><summary>Data ZIP SHA-256</summary><code>0e2c0c3cd129c7de1cef5e707f5dd1e3a0a429e9d54714f8160b048880912052</code></details></dd>
      </div>
      <div className="sg-card">
        <dt><a className="mcp-text-link" href={`${dataRelease}/refspec-0.1.0.dev30-spicygov.2-linux-x86_64.zip`} target="_blank" rel="noopener noreferrer">Offline installer <ArrowUpRight size={14} aria-hidden="true" /></a></dt>
        <dd>Install the Python readers and their dependencies without network access. Use RefSpec <code>0.1.0.dev30+spicygov.2</code> with CPython 3.12 on Linux x86-64.</dd>
        <dd><details><summary>Offline installer SHA-256</summary><code>bf0abe28414efb8a161d8c9d3928e58eafa0986b39e4e3930554817384ab24d4</code></details></dd>
      </div>
      <div className="sg-card">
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

  return <div className="sg-page mcp-page">
    <a href="#connect" className="skip-link">Skip to connection guide</a>
    <header className="sg-bar">
      <nav className="sg-shell" aria-label="Main">
        <a className="sg-wordmark" href="/">spicygov<span aria-hidden="true">✳</span></a>
        <a href="/search/">Search</a>
        <a href="/topics/">Topics</a>
        <a className="sg-optional" href="/sources/">All datasets</a>
        <a href="/mcp/" aria-current="page">MCP</a>
        <a className="sg-optional" href="https://docs.spicygov.ai" target="_blank" rel="noopener noreferrer">Data docs <ArrowUpRight size={16} aria-hidden="true" /></a>
        <a className="sg-explore" href={explorerHref}>Explore data <ArrowRight size={17} aria-hidden="true" /></a>
      </nav>
    </header>
    <main id="connect" className="sg-shell mcp-content">
      <div className="mcp-hero">
        <div>
          <p className="sg-eyebrow">SpicyGov / MCP</p>
          <h1>Public data.<br /><em>Meet your AI.</em></h1>
          <p className="mcp-intro">The Model Context Protocol (MCP) lets your AI assistant follow links between public records. Ask it to trace a bill to its sponsor and committee referrals, then check the records before you brief your team.</p>
          <div className="mcp-jumps">
            <a href="#try-heading">Try a question</a>
            <a href="#check-omb-number">Check an OMB control number</a>
            <a href="#refspec">RefSpec tools and downloads</a>
          </div>
        </div>
        <section className="sg-card mcp-endpoint" id="server-heading" aria-labelledby="setup-heading">
          <div className="mcp-endpoint-head">
            <h2 id="setup-heading"><Plug size={20} aria-hidden="true" />Connect your AI</h2>
            <small className="mcp-badge">Free · No API key required</small>
          </div>
          <p>In your AI app, add a remote MCP server called <strong>SpicyGov</strong> and paste this URL. If your app asks for a transport, choose Streamable HTTP.</p>
          <div className="mcp-copy-row"><code>{endpoint}</code><CopyButton value={endpoint} label="Copy server URL" text="Copy URL" /></div>
        </section>
      </div>
      <section className="mcp-try" aria-labelledby="try-heading">
        <h2 id="try-heading" className="sg-eyebrow">Start with a question</h2>
        <blockquote>“{briefingPrompt}”</blockquote>
        <div className="mcp-try-actions">
          <CopyButton value={briefingPrompt} label="Copy briefing question" text="Copy question" />
          <a className="mcp-text-link" href={originalBill} target="_blank" rel="noopener noreferrer">Check the original bill on GovInfo <ArrowUpRight size={14} aria-hidden="true" /></a>
        </div>
      </section>
      <div className="mcp-technical">
        <details className="sg-card">
          <summary>Using Claude Code?<ChevronDown size={18} aria-hidden="true" /></summary>
          <p>Run this in your terminal, then use <code>/mcp</code> in Claude Code to check the connection.</p>
          <div className="mcp-command"><code>{command}</code><CopyButton value={command} label="Copy Claude Code command" /></div>
          <a className="mcp-text-link" href="https://code.claude.com/docs/en/mcp" target="_blank" rel="noreferrer">Claude Code setup guide <ArrowUpRight size={14} aria-hidden="true" /></a>
        </details>
        <details className="sg-card">
          <summary id="clients-heading">Tested clients and HTTP scripts<ChevronDown size={18} aria-hidden="true" /></summary>
          <p>Tested public clients that connect directly include the official <code>mcp</code> SDK, Claude.ai, Claude Code, <code>curl</code>, Python <code>httpx</code> and <code>requests</code>, and Node <code>fetch</code>.</p>
          <p>Cloudflare edge checks return HTTP 403 for bare Python <code>urllib</code> requests sent with the default <code>Python-urllib</code> header. For scripted access, use the <code>mcp</code> SDK, <code>httpx</code>, or <code>requests</code>, or send an explicit identifying <code>User-Agent</code> header for your tool (for example, <code>my-research-script/1.0</code>).</p>
        </details>
      </div>
      <OmbLookup />
      <RefSpecLinks />
      <footer className="mcp-footer"><a href={explorerHref}>Explore the data yourself <span aria-hidden="true">→</span></a><a href="https://docs.spicygov.ai" target="_blank" rel="noopener noreferrer">Read the data docs <ArrowUpRight size={14} aria-hidden="true" /></a></footer>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<McpGuide />);
