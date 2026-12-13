import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

export const endpoint = 'https://mcp.spicygov.ai/mcp';

export function CopyButton({ value, label, text = 'Copy', copiedText = 'Copied', showValueOnError = false }: {
  value: string; label: string; text?: string; copiedText?: string; showValueOnError?: boolean;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = status === 'copied';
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
      <button type="button" onClick={copy} aria-label={label}>
        {copied ? <Check size={16} /> : <Copy size={16} />}
        {copied ? copiedText : text}
      </button>
      <span role="status" className={status === 'failed' ? 'copy-error' : 'copy-status'}>
        {copied ? copiedText : status === 'failed' ? 'Select the text and copy it manually.' : ''}
      </span>
    </div>
    {status === 'failed' && showValueOnError && <p className="copy-value">{value}</p>}
  </>;
}
