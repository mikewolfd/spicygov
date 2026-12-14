import { useEffect, useRef, useState } from 'react';
import { AppWindow, ArrowRight, ArrowUpRight, Search, X } from 'lucide-react';
import { registerHomeTools } from '../lib/home-tools';
import { browserModelContext } from '../lib/webmcp-context';

export function BrowserAccess() {
  // Stays hidden until WebMCP is found, so browsers without it (and the prerender) show nothing.
  const [state, setState] = useState<'ready' | 'failed' | 'pending' | 'hidden'>('hidden');
  useEffect(() => {
    const context = browserModelContext();
    if (!context) return;
    setState('pending');
    const lifecycle = new AbortController();
    let mounted = true;
    void registerHomeTools(context, lifecycle).then(ready => {
      if (mounted) setState(ready ? 'ready' : 'failed');
    });
    return () => { mounted = false; lifecycle.abort(); };
  }, []);

  if (state === 'hidden') return null;

  return <div className="browser-access">
    <h2><AppWindow size={18} aria-hidden="true" /> WebMCP in your browser</h2>
    <p className="instruction" role="status">
      {state === 'ready' && 'Ready on this page. Ask your browser assistant to follow related records and show you the sources.'}
      {state === 'failed' && 'Browser tools could not start. Reload this page or use the MCP link above.'}
      {state === 'pending' && 'Checking browser support…'}
    </p>
  </div>;
}

function RequestSource() {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="request-link" onClick={() => dialog.current?.showModal()}>
      Request a data source <ArrowRight size={16} aria-hidden="true" />
    </button>
    <dialog ref={dialog} aria-labelledby="request-heading">
      <button className="dismiss" aria-label="Close" type="button" onClick={() => dialog.current?.close()}>
        <X size={20} aria-hidden="true" />
      </button>
      <h2 id="request-heading">Request a data source</h2>
      <p>Tell us which federal records you’d like to see on SpicyGov.</p>
      <form action="https://github.com/mikewolfd/spicygov/issues/new" method="get" target="_blank" rel="noopener noreferrer">
        <label>Dataset or agency
          <input name="title" required pattern=".*\S.*" maxLength={100} placeholder="e.g. National park visits" />
        </label>
        <label>What would you like to know?
          <textarea name="body" rows={4} required maxLength={450} placeholder="Include dates, places, or a public source link if you have one." />
        </label>
        <p>You’ll need a GitHub account to review and submit your request. Requests are public. Leave out private information.</p>
        <button>Continue to GitHub <ArrowUpRight size={17} aria-hidden="true" /></button>
      </form>
    </dialog>
  </>;
}

export function FindData() {
  return <section className="find-data" aria-labelledby="find-title">
    <div>
      <h2 id="find-title"><span>Free to search.</span> <span>Free to download.</span> <span>Free to use.</span></h2>
      <p className="instruction">Our goal is to connect the entire public record of Congress, the courts, and every federal agency.</p>
      <div className="request">Missing something? <RequestSource /></div>
    </div>
    <form method="get" action="/search/" role="search" aria-label="Search dashboards">
      <Search size={19} aria-hidden="true" />
      <input type="search" name="q" aria-label="Search members, bills, committees, judges or firms" placeholder="Try “H.R. 1” or “Warren”" />
      <button>Search</button>
    </form>
  </section>;
}
