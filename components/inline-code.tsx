import type { ReactNode } from 'react';

/**
 * Render prose containing inline `backtick` spans as styled <code> elements.
 * Drops a dangling unmatched trailing backtick (e.g. from truncated summaries).
 */
export function InlineCodeText({ text, className }: { text: string; className?: string }): ReactNode {
  if (!text || !text.includes('`')) return text;
  const parts: ReactNode[] = [];
  const regex = /`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(
      <code key={key++} className={className}>
        {match[1]}
      </code>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    // Strip any dangling unmatched backtick cleanly.
    parts.push(text.slice(last).replace(/`/g, ''));
  }
  return parts;
}
