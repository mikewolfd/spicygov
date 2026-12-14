import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Landmark, Plug } from 'lucide-react';
import { BrowserAccess, FindData } from '../components/access';
import { CopyButton, endpoint } from '../components/mcp-copy';
import { examplePrompt, examples } from '../lib/briefing';
import type { Citation } from '../lib/example-citations';
import { ReadingPanel } from './reading-panel';
import { explorerHref } from '../lib/explorer-location';
// Display-sized copies of the capitol.webp master (1536 px), which is not shipped:
// cwebp -q 82 -m 6 -resize <width> 0 app/capitol.webp -o app/capitol-<width>.webp
import capitol560 from './capitol-560.webp';
import capitol820 from './capitol-820.webp';
import capitol1100 from './capitol-1100.webp';
import './home.css';

// Matches the rendered width in home.css: at most 542px, and 325px at 800px and narrower.
const capitolSizes = '(max-width: 800px) 325px, 542px';
const capitolSrcSet = `${capitol560} 560w, ${capitol820} 820w, ${capitol1100} 1100w`;

function Pepper() {
  return <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M22 9c0-4 3-6 6-6M14 12c3-6 11-5 12 2 1 8-10 15-23 14 8-5 9-10 11-16Z" />
    <path d="m14 12 5 .3 1.5 4.2 5.5-2.8M12 23q3-2 4.5-6" />
  </svg>;
}

function Connectors() {
  return <section id="connectors" aria-labelledby="connector-title">
    <h2 id="connector-title">Follow an issue further</h2>
    <div className="connector-links">
      <a href="https://spicy-regs.dev/about" target="_blank" rel="noopener noreferrer">
        <span className="pepper"><Pepper /></span>
        <div>
          <h3>SpicyRegs</h3>
          <p>Read what people asked an agency to change and compare the proposed rule with the final text.</p>
        </div>
        <ArrowUpRight aria-hidden="true" />
      </a>
      <a href="https://civictechdc.github.io/congressional-tech/archive/" target="_blank" rel="noopener noreferrer">
        <span className="congress"><Landmark size={29} strokeWidth={1.6} aria-hidden="true" /></span>
        <div>
          <h3>Congressional Tech</h3>
          <p>Trace a bill back to its committee hearings and read what witnesses told Congress.</p>
        </div>
        <ArrowUpRight aria-hidden="true" />
      </a>
    </div>
  </section>;
}

function PolicyExample() {
  const [selected, setSelected] = useState(0);
  const [reading, setReading] = useState<Citation | null>(null);
  const example = examples[selected];
  return <>
    <section className="example" aria-label="A question and the records behind it">
      <div aria-live="polite" aria-atomic="true">
        <h2>“{example.question}”</h2>
        <p>{example.answer.map(part => typeof part === 'string' ? part :
          <a key={part.url} href={part.url} target="_blank" rel="noopener noreferrer"
            aria-haspopup="dialog" onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              setReading(part);
            }}>{part.label}</a>)}</p>
        <p className="follow-up"><strong>Ask your AI</strong> “{example.followUp}”</p>
      </div>
      <div className="example-footer">
        <CopyButton key={example.question} showValueOnError value={examplePrompt(example)}
          text="Copy question and sources" copiedText="Copied! Paste into chat"
          label="Copy question and sources, including the answer and follow-up" />
        <button className="next-example" type="button" onClick={() => setSelected((selected + 1) % examples.length)}>
          Another question <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>
    </section>
    {reading && <ReadingPanel citation={reading} onClose={() => setReading(null)} />}
  </>;
}

export function Home() {
  return <>
    <header>
      <nav aria-label="Main">
        <a className="wordmark" href="/">spicygov<span aria-hidden="true">✳</span></a>
        <a href="/search/">Search</a>
        <a href="/topics/">Topics</a>
        <a href="#connectors">Connectors</a>
        <a href="/sources/">All datasets</a>
        <a className="docs" href="https://docs.spicygov.ai" target="_blank" rel="noopener noreferrer">Data docs <ArrowUpRight size={16} aria-hidden="true" /></a>
        <a className="explore" href={explorerHref}>Explore data <ArrowRight size={17} aria-hidden="true" /></a>
      </nav>
    </header>
    <main>
      <section className="intro" aria-labelledby="message">
        <div className="pitch">
          <h1 id="message">The public record<br /><em>belongs to you.</em></h1>
          <div className="description">
            <p>You shouldn’t have to know which committee held a hearing or which agency wrote a rule to understand a decision that affects you.</p>
            <p><strong>SpicyGov makes public data from across the federal government usable by your AI.</strong></p>
            <p>The story behind a decision can be scattered across years of hearings, public comments, and reports. We link those records so your AI assistant can trace what changed and why, with sources you can check.</p>
          </div>
        </div>
        <div className="illustration">
          <img src={capitol1100} srcSet={capitolSrcSet} sizes={capitolSizes} alt="" width="1536" height="1024" fetchPriority="high" />
          <PolicyExample />
        </div>
        <div className="connect">
          <h2>All you need is a question.</h2>
          <p className="instruction">Paste an example into your AI chat. It comes with the answer, sources, and a follow-up question.</p>
          <details className="connection">
            <summary>
              <Plug size={18} aria-hidden="true" /> Connect your AI <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <p className="instruction">To look up records from your chat, add SpicyGov as a remote MCP server in your AI app.</p>
            <div className="server">
              <code>{endpoint}</code>
              <CopyButton value={endpoint} label="Copy URL for SpicyGov MCP" text="Copy URL" />
            </div>
            <div className="help">
              <span><Check size={16} aria-hidden="true" />Free · No API key required</span>
              <a href="/mcp/">Setup guide <ArrowRight size={15} aria-hidden="true" /></a>
            </div>
            <BrowserAccess />
          </details>
        </div>
      </section>
      <FindData />
      <Connectors />
    </main>
    <footer>
      <span aria-hidden="true">✳</span>
      <p>Made by <a href="https://www.linkedin.com/in/michael-deeb/" target="_blank" rel="noopener noreferrer">Michael Deeb</a> at <a href="https://tealwolf.consulting/" target="_blank" rel="noopener noreferrer">Tealwolf Consulting</a>,
        with support from <a href="https://www.civictechdc.org/" target="_blank" rel="noopener noreferrer">Civic Tech DC</a>.</p>
    </footer>
  </>;
}
