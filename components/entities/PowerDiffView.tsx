import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, GitBranch, Search, ShieldAlert } from 'lucide-react';
import {
  DEFAULT_POWER_DIFF_INDEX_URL,
  fetchPowerDiff,
  fetchPowerDiffIndex,
  type PowerDiffEdgeChange,
  type PowerDiffIndexEntry,
  type PowerDiffV1,
  type PublicationV2Manifest,
} from '../../lib/spicyentities-client';
import { EvidenceReceiptList } from './EvidenceReceiptList';

export interface PowerDiffViewProps {
  manifest: PublicationV2Manifest | null;
  onNavigateEntity: (entityId: string) => void;
}

type DiffTabId = 'ownership' | 'lobbying' | 'sanctions_exclusions' | 'leadership' | 'redirects_splits';

const DIFF_TABS: readonly { id: DiffTabId; label: string }[] = [
  { id: 'ownership', label: 'Ownership & CHOWs' },
  { id: 'lobbying', label: 'Lobbying & FARA' },
  { id: 'sanctions_exclusions', label: 'Sanctions & Exclusions' },
  { id: 'leadership', label: 'Boards & Leadership' },
  { id: 'redirects_splits', label: 'Redirects & Splits' },
];

function formatRelLabel(relType: string): string {
  return relType
    .replace(/_/g, ' ')
    .replace(/\bfara\b/gi, 'FARA')
    .replace(/\bsec\b/gi, 'SEC')
    .replace(/\bofac\b/gi, 'OFAC')
    .replace(/\bsam\b/gi, 'SAM')
    .replace(/^./, c => c.toUpperCase());
}

function changeKindMeta(kind: string): { label: string; className: string } {
  switch (kind) {
    case 'added':
      return { label: 'Added', className: 'se-diff-pill is-added' };
    case 'ended':
      return { label: 'Ended', className: 'se-diff-pill is-ended' };
    case 'reopened':
      return { label: 'Reopened', className: 'se-diff-pill is-reopened' };
    case 'newly_conflicted':
      return { label: 'Newly conflicted', className: 'se-destructive-pill' };
    default:
      return { label: formatRelLabel(kind), className: 'se-diff-pill' };
  }
}

function EdgeChangeRow({
  change,
  destructiveTone,
  onNavigateEntity,
}: {
  change: PowerDiffEdgeChange;
  destructiveTone: boolean;
  onNavigateEntity: (id: string) => void;
}) {
  const badge = changeKindMeta(change.change_kind);
  return (
    <li className={`se-edge-card${destructiveTone || change.conflict ? ' is-conflict' : ''}`}>
      <div className="se-edge-top">
        <div className="se-edge-title-group">
          <span className={badge.className}>
            {change.change_kind === 'newly_conflicted' && <ShieldAlert size={12} aria-hidden="true" />}
            <span>{badge.label}</span>
          </span>
          <a
            href={`/entities/?id=${encodeURIComponent(change.subject.entity_id)}`}
            className="se-entity-link"
            onClick={e => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onNavigateEntity(change.subject.entity_id);
            }}
          >
            {change.subject.canonical_name}
          </a>
          <span className="se-rel-predicate">{formatRelLabel(change.relationship_type)}</span>
          <ArrowRight size={14} aria-hidden="true" className="se-rel-arrow" />
          <a
            href={`/entities/?id=${encodeURIComponent(change.object.entity_id)}`}
            className="se-entity-link"
            onClick={e => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onNavigateEntity(change.object.entity_id);
            }}
          >
            {change.object.canonical_name}
          </a>
        </div>
        <div className="se-edge-badges">
          <span className="se-basis-pill is-primary">Primary source</span>
          {change.assumed_open && <span className="se-assumed-pill">Assumed open</span>}
        </div>
      </div>

      <div className="se-edge-meta">
        <code>{change.subject.entity_id}</code>
        <span aria-hidden="true">→</span>
        <code>{change.object.entity_id}</code>
        {change.valid_from && (
          <>
            <span aria-hidden="true">·</span>
            <span>From {change.valid_from}</span>
          </>
        )}
        {change.valid_through && (
          <>
            <span aria-hidden="true">·</span>
            <span>Through {change.valid_through}</span>
          </>
        )}
      </div>

      <EvidenceReceiptList locators={change.locators} basis="primary" />
    </li>
  );
}

export function PowerDiffView({ manifest, onNavigateEntity }: PowerDiffViewProps) {
  const [entries, setEntries] = useState<PowerDiffIndexEntry[]>([]);
  const [selectedUrl, setSelectedUrl] = useState<string>('');
  const [diff, setDiff] = useState<PowerDiffV1 | null>(null);
  const [activeTab, setActiveTab] = useState<DiffTabId>('ownership');
  const [filterQuery, setFilterQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const indexUrl = manifest?.powerDiff?.indexUrl ?? DEFAULT_POWER_DIFF_INDEX_URL;
  const expectedOrigin = useMemo(() => {
    try {
      return new URL(indexUrl).origin;
    } catch {
      return 'https://data.spicygov.ai';
    }
  }, [indexUrl]);

  // Load power_diff/index.json (or fall back directly to manifest.powerDiff.latestUrl)
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchPowerDiffIndex(indexUrl, { signal: controller.signal })
      .then(idx => {
        if (controller.signal.aborted) return;
        setEntries(idx.entries);
        if (idx.entries.length > 0) {
          setSelectedUrl(idx.entries[0].url);
        } else if (manifest?.powerDiff?.latestUrl) {
          setSelectedUrl(manifest.powerDiff.latestUrl);
        } else {
          setLoading(false);
        }
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        if (manifest?.powerDiff?.latestUrl) {
          setEntries([]);
          setSelectedUrl(manifest.powerDiff.latestUrl);
        } else {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [indexUrl, manifest]);

  // Load selected diff JSON
  useEffect(() => {
    if (!selectedUrl) return;
    const controller = new AbortController();
    const selectedEntry = entries.find(e => e.url === selectedUrl);
    setLoading(true);
    setError(null);

    const expectedSha256 =
      selectedEntry?.sha256 ??
      (selectedUrl === manifest?.powerDiff?.latestUrl ? manifest?.powerDiff?.latestSha256 : undefined);

    fetchPowerDiff(selectedUrl, expectedOrigin, {
      signal: controller.signal,
      expectedSha256,
    })
      .then(payload => {
        if (!controller.signal.aborted) {
          setDiff(payload);
          setLoading(false);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setDiff(null);
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedUrl, entries, expectedOrigin, manifest]);

  const tabCounts = useMemo<Record<DiffTabId, number>>(() => {
    if (!diff) {
      return {
        ownership: 0,
        lobbying: 0,
        sanctions_exclusions: 0,
        leadership: 0,
        redirects_splits: 0,
      };
    }
    return {
      ownership: diff.summary.ownership_changes,
      lobbying: diff.summary.lobbying_changes,
      sanctions_exclusions: diff.summary.sanctions_exclusions_changes,
      leadership: diff.summary.leadership_changes,
      redirects_splits: diff.summary.entities_redirected + diff.summary.entities_split,
    };
  }, [diff]);

  const normalizedFilter = filterQuery.trim().toLowerCase();

  const filteredBucketRows = useMemo(() => {
    if (!diff || activeTab === 'redirects_splits') return [];
    const list = diff.buckets[activeTab] ?? [];
    if (!normalizedFilter) return list;
    return list.filter(
      item =>
        item.subject.canonical_name.toLowerCase().includes(normalizedFilter) ||
        item.subject.entity_id.toLowerCase().includes(normalizedFilter) ||
        item.object.canonical_name.toLowerCase().includes(normalizedFilter) ||
        item.object.entity_id.toLowerCase().includes(normalizedFilter) ||
        item.relationship_type.toLowerCase().includes(normalizedFilter),
    );
  }, [diff, activeTab, normalizedFilter]);

  const filteredRedirects = useMemo(() => {
    if (!diff) return [];
    if (!normalizedFilter) return diff.entities_redirected;
    return diff.entities_redirected.filter(
      r =>
        r.superseded_id.toLowerCase().includes(normalizedFilter) ||
        r.current_id.toLowerCase().includes(normalizedFilter) ||
        (r.canonical_name ?? '').toLowerCase().includes(normalizedFilter),
    );
  }, [diff, normalizedFilter]);

  const filteredSplits = useMemo(() => {
    if (!diff) return [];
    if (!normalizedFilter) return diff.entities_split;
    return diff.entities_split.filter(
      s =>
        s.entity_id.toLowerCase().includes(normalizedFilter) ||
        s.split_successors.some(id => id.toLowerCase().includes(normalizedFilter)) ||
        (s.canonical_name ?? '').toLowerCase().includes(normalizedFilter) ||
        (s.entity_kind ?? '').toLowerCase().includes(normalizedFilter),
    );
  }, [diff, normalizedFilter]);

  return (
    <div className="se-view">
      <header className="sg-card se-diff-header">
        <div>
          <p className="sg-eyebrow">Release-to-Release Changelog</p>
          <h2>Weekly Power-Diff</h2>
          <p className="se-diff-lede">
            Verified ownership changes, lobbying registrations, federal sanctions, board turnovers,
            and entity redirects between public SpicyEntities releases.
          </p>
        </div>

        {entries.length > 0 && (
          <label className="se-release-select">
            <span>Compare releases</span>
            <select value={selectedUrl} onChange={e => setSelectedUrl(e.target.value)}>
              {entries.map(entry => (
                <option key={entry.url} value={entry.url}>
                  {entry.prevReleaseId} → {entry.currReleaseId}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      {loading && (
        <div className="sg-card se-loading" role="status">
          <span className="loader" aria-hidden="true" />
          <span>Loading verified Power-Diff changelog…</span>
        </div>
      )}

      {error && !loading && (
        <div className="se-alert is-warn" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Weekly Power-Diff is not published yet for this environment</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {diff && !loading && (
        <>
          <div className="sg-card se-diff-meta-strip">
            <div>
              <span className="se-field-label">Window</span>
              <p className="se-diff-window">
                <code>{diff.prev_release.release_id}</code>
                <ArrowRight size={14} aria-hidden="true" />
                <code>{diff.curr_release.release_id}</code>
              </p>
            </div>
            <div>
              <span className="se-field-label">Relationship changes</span>
              <p className="se-diff-stats">
                +{diff.summary.edges_added} added · −{diff.summary.edges_ended} ended ·{' '}
                {diff.summary.edges_reopened} reopened · {diff.summary.edges_newly_conflicted} newly
                conflicted
              </p>
            </div>
            <div>
              <span className="se-field-label">Entity continuity</span>
              <p className="se-diff-stats">
                +{diff.summary.entities_added} added · {diff.summary.entities_redirected} redirected ·{' '}
                {diff.summary.entities_split} split
              </p>
            </div>
          </div>

          <div className="se-diff-toolbar">
            <div className="se-diff-tabs" role="tablist" aria-label="Power-Diff categories">
              {DIFF_TABS.map(tab => {
                const count = tabCounts[tab.id];
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`se-diff-tab${isSelected ? ' is-active' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`se-tab-count${
                        tab.id === 'sanctions_exclusions' && count > 0 ? ' is-destructive' : ''
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="se-diff-filter">
              <Search size={15} aria-hidden="true" />
              <label htmlFor="se-diff-filter-input" className="sg-sr">
                Filter changes by entity name or ID
              </label>
              <input
                id="se-diff-filter-input"
                type="search"
                value={filterQuery}
                onChange={e => setFilterQuery(e.target.value)}
                placeholder="Filter by entity name or ID…"
              />
            </div>
          </div>

          <section className="se-diff-panel" role="tabpanel">
            {activeTab !== 'redirects_splits' ? (
              filteredBucketRows.length === 0 ? (
                <div className="sg-card se-empty-hero">
                  <p className="se-empty-note">
                    No matching changes in this category for this release window.
                  </p>
                </div>
              ) : (
                <ul className="se-edge-list">
                  {filteredBucketRows.map(change => (
                    <EdgeChangeRow
                      key={`${change.change_kind}-${change.relationship_key}`}
                      change={change}
                      destructiveTone={activeTab === 'sanctions_exclusions'}
                      onNavigateEntity={onNavigateEntity}
                    />
                  ))}
                </ul>
              )
            ) : (
              <div className="se-redirects-panel">
                <section className="se-section">
                  <h3>Entity Redirects ({filteredRedirects.length})</h3>
                  {filteredRedirects.length === 0 ? (
                    <p className="se-empty-note">No entity redirects in this release window.</p>
                  ) : (
                    <ul className="se-edge-list">
                      {filteredRedirects.map(item => (
                        <li key={`${item.superseded_id}-${item.current_id}`} className="se-edge-card">
                          <div className="se-edge-top">
                            <div className="se-edge-title-group">
                              <span className="se-diff-pill is-reopened">
                                <GitBranch size={12} aria-hidden="true" /> Redirected
                              </span>
                              <code>{item.superseded_id}</code>
                              <ArrowRight size={14} aria-hidden="true" className="se-rel-arrow" />
                              <a
                                href={`/entities/?id=${encodeURIComponent(item.current_id)}`}
                                className="se-entity-link"
                                onClick={e => {
                                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                  e.preventDefault();
                                  onNavigateEntity(item.current_id);
                                }}
                              >
                                {item.canonical_name || item.current_id}
                              </a>
                              <code>{item.current_id}</code>
                            </div>
                          </div>
                          {item.reason && <p className="se-edge-meta">Reason: {item.reason}</p>}
                          {item.locators && item.locators.length > 0 && (
                            <EvidenceReceiptList locators={item.locators} basis="primary" />
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="se-section">
                  <h3>Entity Splits ({filteredSplits.length})</h3>
                  {filteredSplits.length === 0 ? (
                    <p className="se-empty-note">No entity splits in this release window.</p>
                  ) : (
                    <ul className="se-edge-list">
                      {filteredSplits.map(item => (
                        <li key={item.entity_id} className="se-edge-card">
                          <div className="se-edge-top">
                            <div className="se-edge-title-group">
                              <span className="se-diff-pill is-ended">Split</span>
                              <code>{item.entity_id}</code>
                              {item.entity_kind && <span className="se-edge-meta">({item.entity_kind})</span>}
                              <ArrowRight size={14} aria-hidden="true" className="se-rel-arrow" />
                              <div className="se-split-links">
                                {item.split_successors.map(succ => (
                                  <a
                                    key={succ}
                                    href={`/entities/?id=${encodeURIComponent(succ)}`}
                                    className="se-conduit-chip"
                                    onClick={e => {
                                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                      e.preventDefault();
                                      onNavigateEntity(succ);
                                    }}
                                  >
                                    <code>{succ}</code>
                                  </a>
                                ))}
                              </div>
                            </div>
                          </div>
                          {item.reason && <p className="se-edge-meta">Reason: {item.reason}</p>}
                          {item.locators && item.locators.length > 0 && (
                            <EvidenceReceiptList locators={item.locators} basis="primary" />
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
