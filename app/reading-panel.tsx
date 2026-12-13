import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, ChevronDown, X } from 'lucide-react';
import type { Citation } from '../lib/example-citations';

export function ReadingPanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const markedText = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const { publisher, title, reference, passage, before, after, note, url } = citation;
  const [lead, highlight, end] = passage;

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  // In a short viewport, revealing earlier paragraphs can displace the citation.
  useLayoutEffect(() => {
    markedText.current?.scrollIntoView({ block: 'center' });
  }, [expanded]);

  return <dialog className="reading-panel" ref={dialog} aria-labelledby="reading-title"
    aria-describedby="reading-reference" onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="reading-heading">
      <div className="reading-publisher"><BookOpen size={18} aria-hidden="true" />{publisher}</div>
      <button className="dismiss" type="button" aria-label="Close reading panel"
        onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
      <h2 id="reading-title">{title}</h2>
      <p id="reading-reference">{reference}</p>
    </div>
    <div className="reading-text" id="reading-text" role="region" aria-label="Source excerpt" tabIndex={0}>
      <blockquote cite={url}>
        {expanded && before}
        {lead}<mark ref={markedText}>{highlight}</mark>{end}
        {expanded && after}
      </blockquote>
      {expanded && note && <p className="reading-note"><strong>SpicyGov note</strong> {note}</p>}
    </div>
    <div className="reading-actions">
      <button type="button" aria-controls="reading-text" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={17} aria-hidden="true" />
        {expanded ? 'Hide surrounding text' : 'Show surrounding text'}
      </button>
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label="Open original in a new tab">
        Open original <ArrowUpRight size={17} aria-hidden="true" />
      </a>
    </div>
  </dialog>;
}
