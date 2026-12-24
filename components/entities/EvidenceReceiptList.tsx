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

export function isSafeHttpsHref(href: string | undefined): href is string {
  if (typeof href !== 'string' || !href.trim()) return false;
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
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

  const rawItems: EvidenceReceipt[] =
    receipts && receipts.length > 0
      ? [...receipts]
      : (locators ?? [])
          .filter(loc => typeof loc === 'string' && loc.trim().length > 0)
          .map(loc => parseEvidenceLocator(loc));

  // Deduplicate by rawLocator so repeated citations never produce duplicate React keys.
  const seenLocators = new Set<string>();
  const items: EvidenceReceipt[] = [];
  for (const item of rawItems) {
    if (seenLocators.has(item.rawLocator)) continue;
    seenLocators.add(item.rawLocator);
    items.push(item);
  }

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
              {items.map(item => {
                const safeHref = isSafeHttpsHref(item.href) ? item.href : undefined;
                return (
                  <li key={item.rawLocator} className="se-receipt-item">
                    <span className="se-receipt-tag">{item.sourceTag}</span>
                    <div className="se-receipt-body">
                      {safeHref ? (
                        <a
                          href={safeHref}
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
                      {(item.assertedBy ||
                        item.datePrecision ||
                        item.dateBasis ||
                        item.endKind ||
                        item.observedAt ||
                        item.validFrom ||
                        item.validThrough) && (
                        <div className="se-receipt-episode-meta">
                          {item.assertedBy && <span>Asserted by {item.assertedBy}</span>}
                          {(item.validFrom || item.validThrough) && (
                            <span>
                              {item.validFrom && item.validThrough
                                ? `${item.validFrom} – ${item.validThrough}`
                                : item.validFrom
                                  ? `${item.validFrom} – open`
                                  : `Through ${item.validThrough}`}
                            </span>
                          )}
                          {item.datePrecision && <span>Precision: {item.datePrecision}</span>}
                          {item.dateBasis && <span>Basis: {item.dateBasis.replace(/_/g, ' ')}</span>}
                          {item.endKind && <span>End: {item.endKind.replace(/_/g, ' ')}</span>}
                          {item.observedAt && <span>Observed {item.observedAt}</span>}
                        </div>
                      )}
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
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
