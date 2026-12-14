import { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';

export const endpoint = 'https://mcp.spicygov.ai/mcp';

export function CopyButton({ value, label, text = 'Copy', copiedText = 'Copied', showValueOnError = false }: {
  value: string; label: string; text?: string; copiedText?: string; showValueOnError?: boolean;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = status === 'copied';
  const failed = status === 'failed';
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setStatus('idle'), 3500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }
  return <>
    <div className="copy-control">
      {/* Failure shows in the button itself, so the control keeps its size inside flex rows. */}
      <button type="button" onClick={copy} aria-label={label}
        title={failed ? 'Copying was blocked. Select the text and copy it manually.' : undefined}>
        {copied ? <Check size={16} aria-hidden="true" /> : failed ? <X size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        {copied ? copiedText : failed ? 'Copy failed' : text}
      </button>
      <span role="status" className="copy-status">
        {copied ? copiedText : failed ? 'Copy failed. Select the text and copy it manually.' : ''}
      </span>
    </div>
    {failed && showValueOnError && <p className="copy-value">{value}</p>}
  </>;
}
