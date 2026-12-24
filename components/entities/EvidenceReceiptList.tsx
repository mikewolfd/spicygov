import { useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, FileText } from 'lucide-react';
import { parseEvidenceLocator, type EvidenceReceipt } from '../../lib/spicyentities-client';

export interface EvidenceReceiptListProps {
  receipts?: readonly EvidenceReceipt[];
  locators?: readonly string[];
  basis?: 'primary' | 'derived';
  defaultOpen?: boolean;
  emptyLabel?: string;
  summaryLabel?: string;
}

export function EvidenceReceiptList({
  receipts,
  locators,
  basis = 'primary',
  defaultOpen = false,
  emptyLabel = 'No primary filing receipt attached in this shard.',
  summaryLabel,
}: EvidenceReceiptListProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [copiedLocator, setCopiedLocator] = useState<string | null>(null);

  const items: EvidenceReceipt[] =
    receipts && receipts.length > 0
      ? [...receipts]
      : (locators ?? [])
          .filter(loc => typeof loc === 'string' && loc.trim().length > 0)
          .map(loc => parseEvidenceLocator(loc));

  const count = items.length;
  const label =
    summaryLabel ??
    (count === 0
      ? 'No receipts'
      : count === 1
        ? '1 filing receipt'
        : `${count} filing receipts`);

  async function copyLocator(raw: string) {
    try {
      await navigator.clipboard.writeText(raw);
      setCopiedLocator(raw);
      window.setTimeout(() => {
        setCopiedLocator(prev => (prev === raw ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts; fail quietly.
    }
  }

  return (
    <div className={`se-receipts${basis === 'derived' ? ' is-derived' : ''}`}>
      <button
        type="button"
        className="se-receipts-toggle"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <FileText size={13} aria-hidden="true" />
        <span>{label}</span>
        <span className={`se-basis-pill ${basis === 'derived' ? 'is-derived' : 'is-primary'}`}>
          {basis === 'derived' ? 'Supporting primary filings' : 'Primary source'}
        </span>
      </button>

      {open && (
        <div className="se-receipts-drawer">
          {count === 0 ? (
            <p className="se-receipts-empty">{emptyLabel}</p>
          ) : (
            <ul className="se-receipt-list">
              {items.map(item => (
                <li key={item.rawLocator} className="se-receipt-item">
                  <span className="se-receipt-tag">{item.sourceTag}</span>
                  <div className="se-receipt-body">
                    {item.href ? (
                      <a
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="se-receipt-link"
                      >
                        <span>{item.label}</span>
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="se-receipt-text">{item.label}</span>
                    )}
                    <code className="se-receipt-raw">{item.rawLocator}</code>
                  </div>
                  <button
                    type="button"
                    className="se-receipt-copy"
                    aria-label={`Copy locator ${item.rawLocator}`}
                    onClick={() => copyLocator(item.rawLocator)}
                  >
                    {copiedLocator === item.rawLocator ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
