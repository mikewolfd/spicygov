import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Building2,
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  Landmark,
  Network,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  EVIDENCE_GRADE_META,
  isValidEntityId,
  loadEntityDossier,
  searchEntityShards,
  type ControlStatus,
  type DirectoryEntityItem,
  type DossierOwnershipEdge,
  type DossierRelationship,
  type EntityDossier,
  type EvidenceGrade,
  type PublicationV2Manifest,
} from '../../lib/spicyentities-client';
import type { EgoNetworkResult } from '../../lib/spicyentities-graph';
import { EvidenceReceiptList, isSafeHttpsHref } from './EvidenceReceiptList';
import { EgoNetworkPanel } from './EgoNetworkPanel';

export interface EntityDossierViewProps {
  manifest: PublicationV2Manifest | null;
  manifestError: string | null;
  entityId: string;
  directory: readonly DirectoryEntityItem[];
  initialDossier?: EntityDossier | null;
  initialEgoNetwork?: EgoNetworkResult | null;
  onNavigateEntity: (entityId: string) => void;
  onOpenSixDegrees: (srcEntityId: string) => void;
  onOpenSixDegreesPair?: (srcEntityId: string, dstEntityId: string) => void;
}

const CONTROL_STATUS_LABELS: Record<ControlStatus, { label: string; detail: string }> = {
  sole_majority: {
    label: 'Sole majority (≥ 50%)',
    detail: 'Integrated direct and indirect voting/equity share exceeds the 50% α-ICON control threshold.',
  },
  cycle_solved_majority: {
    label: 'Cycle-solved majority (≥ 50%)',
    detail: 'Resolved through a cyclic cross-shareholding SCC via bounded Neumann series convergence.',
  },
  blocking_minority_25: {
    label: 'Blocking minority (≥ 25%)',
    detail: 'No sole majority owner; largest integrated external controller holds at least 25%.',
  },
  dispersed_or_cycle_unresolved: {
    label: 'Dispersed / unresolved',
    detail: 'No single external controller clears the 25% blocking-minority threshold.',
  },
};

function formatRelLabel(relType: string): string {
  return relType
    .replace(/_/g, ' ')
    .replace(/\bfara\b/gi, 'FARA')
    .replace(/\bsec\b/gi, 'SEC')
    .replace(/\bcms\b/gi, 'CMS')
    .replace(/\bgleif\b/gi, 'GLEIF')
    .replace(/\bofac\b/gi, 'OFAC')
    .replace(/\bsam\b/gi, 'SAM')
    .replace(/\bepa\b/gi, 'EPA')
    .replace(/^./, c => c.toUpperCase());
}

function formatEpisodeMetaParts(item: {
  episodeCount?: number | null;
  datePrecision?: string | null;
  dateBasis?: string | null;
  endKind?: string | null;
  observedAt?: string | null;
}): string[] {
  const parts: string[] = [];
  if (item.episodeCount != null && item.episodeCount > 0) {
    parts.push(`${item.episodeCount} ${item.episodeCount === 1 ? 'episode' : 'episodes'}`);
  }
  if (item.datePrecision) parts.push(`precision: ${item.datePrecision}`);
  if (item.dateBasis) parts.push(`basis: ${item.dateBasis.replace(/_/g, ' ')}`);
  if (item.endKind) parts.push(`end: ${item.endKind.replace(/_/g, ' ')}`);
  if (item.observedAt) parts.push(`observed ${item.observedAt}`);
  return parts;
}

function formatLabelKind(kind: string | null): string {
  if (!kind) return 'Alias';
  const low = kind.toLowerCase();
  if (low === 'dba') return 'DBA';
  if (low === 'former') return 'Former';
  if (low === 'short') return 'Short';
  if (low === 'canonical') return 'Canonical';
  return low.charAt(0).toUpperCase() + low.slice(1).replace(/_/g, ' ');
}

function GradeBadge({
  grade,
  methodVersion,
  rationale,
}: {
  grade: EvidenceGrade;
  methodVersion?: string | null;
  rationale?: string | null;
}) {
  const meta = EVIDENCE_GRADE_META[grade];
  const titleParts = [`${grade} (${meta.shortLabel})`];
  if (methodVersion) titleParts.push(`Method: ${methodVersion}`);
  if (rationale) titleParts.push(rationale);
  return (
    <span
      className={`se-grade-badge is-${grade.toLowerCase()}`}
      title={titleParts.join(' · ')}
    >
      {grade}
    </span>
  );
}

function formatDateSpan(from: string | null, through: string | null, isCurrent: boolean): string {
  if (from && through) return `${from} – ${through}`;
  if (from) return isCurrent ? `${from} – present` : `From ${from}`;
  if (through) return `Through ${through}`;
  return isCurrent ? 'Current' : 'Historical';
}

function formatSharePct(share: number): string {
  const pct = share * 100;
  return pct >= 99.95 ? '100%' : `${pct.toFixed(1)}%`;
}

function KindBadge({ kind, isTier2Ref }: { kind: EntityDossier['entityKind']; isTier2Ref: boolean }) {
  const icon =
    kind === 'person' ? (
      <User size={13} aria-hidden="true" />
    ) : kind === 'government_unit' ? (
      <Landmark size={13} aria-hidden="true" />
    ) : (
      <Building2 size={13} aria-hidden="true" />
    );
  const label =
    kind === 'person'
      ? 'Public person'
      : kind === 'government_unit'
        ? 'Government unit'
        : 'Organization';
  return (
    <div className="se-badge-row">
      <span className="se-kind-pill">
        {icon}
        <span>{label}</span>
      </span>
      {isTier2Ref && (
        <span
          className="se-tier2-badge"
          title="Tier-2 reference identity (e.g. uncorroborated state corporate charter). Kept outside the Tier-1 federal spine."
        >
          Tier-2 Reference
        </span>
      )}
    </div>
  );
}

function OwnershipEdgeCard({
  edge,
  onNavigateEntity,
}: {
  edge: DossierOwnershipEdge;
  onNavigateEntity: (id: string) => void;
}) {
  const epParts = formatEpisodeMetaParts(edge);
  return (
    <li className={`se-edge-card${edge.conflict ? ' is-conflict' : ''}`}>
      <div className="se-edge-top">
        <a
          href={`/entities/?id=${encodeURIComponent(edge.entityId)}`}
          className="se-entity-link"
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onNavigateEntity(edge.entityId);
          }}
        >
          {edge.canonicalName}
        </a>
        <div className="se-edge-badges">
          <span className="se-basis-pill is-primary">Primary source</span>
          {edge.assumedOpen && <span className="se-assumed-pill">Assumed open</span>}
          {edge.conflict && <span className="se-destructive-pill">Conflict</span>}
        </div>
      </div>
      <div className="se-edge-meta">
        <span>{formatRelLabel(edge.relationshipType)}</span>
        <span aria-hidden="true">·</span>
        <code>{edge.entityId}</code>
        <span aria-hidden="true">·</span>
        <span>{formatDateSpan(edge.validFrom, edge.validThrough, edge.isCurrent)}</span>
        {epParts.map(part => (
          <span key={part} className="se-episode-pill">
            {part}
          </span>
        ))}
      </div>
      <EvidenceReceiptList receipts={edge.receipts} basis="primary" />
    </li>
  );
}

function RelationshipSection({
  title,
  eyebrow,
  items,
  tone = 'default',
  emptyText,
  onNavigateEntity,
}: {
  title: string;
  eyebrow: string;
  items: readonly DossierRelationship[];
  tone?: 'default' | 'destructive';
  emptyText: string;
  onNavigateEntity: (id: string) => void;
}) {
  return (
    <section className={`se-section${tone === 'destructive' ? ' is-destructive-section' : ''}`}>
      <header className="se-section-head">
        <div>
          <p className="sg-eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        <span className={`se-count-pill${tone === 'destructive' && items.length > 0 ? ' is-destructive' : ''}`}>
          {items.length}
        </span>
      </header>
      {items.length === 0 ? (
        <p className="se-empty-note">{emptyText}</p>
      ) : (
        <ul className="se-edge-list">
          {items.map(rel => (
            <li
              key={`${rel.relationshipKey}-${rel.direction}-${rel.counterpartyId}`}
              className={`se-edge-card${tone === 'destructive' || rel.conflict ? ' is-conflict' : ''}`}
            >
              <div className="se-edge-top">
                <div className="se-edge-title-group">
                  <span className="se-rel-predicate">{formatRelLabel(rel.relationshipType)}</span>
                  <ArrowRight size={14} aria-hidden="true" className="se-rel-arrow" />
                  <a
                    href={`/entities/?id=${encodeURIComponent(rel.counterpartyId)}`}
                    className="se-entity-link"
                    onClick={e => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                      e.preventDefault();
                      onNavigateEntity(rel.counterpartyId);
                    }}
                  >
                    {rel.counterpartyName}
                  </a>
                </div>
                <div className="se-edge-badges">
                  <span className="se-basis-pill is-primary">Primary source</span>
                  {tone === 'destructive' && (
                    <span className="se-destructive-pill">
                      <ShieldAlert size={12} aria-hidden="true" /> Sanction / Exclusion
                    </span>
                  )}
                  {rel.assumedOpen && (
                    <span className="se-assumed-pill" title="E5 inferred-open SEC insider tenure">
                      Assumed open
                    </span>
                  )}
                  {rel.conflict && <span className="se-destructive-pill">Disputed</span>}
                </div>
              </div>
              <div className="se-edge-meta">
                <code>{rel.counterpartyId}</code>
                {rel.roleDetail && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{rel.roleDetail}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{formatDateSpan(rel.validFrom, rel.validThrough, rel.isCurrent)}</span>
                {rel.assertedBy && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Source: {rel.assertedBy}</span>
                  </>
                )}
                {formatEpisodeMetaParts(rel).map(part => (
                  <span key={part} className="se-episode-pill">
                    {part}
                  </span>
                ))}
              </div>
              <EvidenceReceiptList receipts={rel.receipts} basis="primary" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function EntityDossierView({
  manifest,
  manifestError,
  entityId,
  directory,
  initialDossier = null,
  initialEgoNetwork = null,
  onNavigateEntity,
  onOpenSixDegrees,
  onOpenSixDegreesPair,
}: EntityDossierViewProps) {
  const [searchDraft, setSearchDraft] = useState(entityId);
  const [includeAssumedOpen, setIncludeAssumedOpen] = useState(false);
  const [includeHistorical, setIncludeHistorical] = useState(false);
  const [dossier, setDossier] = useState<EntityDossier | null>(initialDossier);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shardSuggestions, setShardSuggestions] = useState<DirectoryEntityItem[]>([]);
  const [judgementsOpen, setJudgementsOpen] = useState(false);

  useEffect(() => {
    setSearchDraft(entityId);
  }, [entityId]);

  const localSuggestions = useMemo(() => {
    const q = searchDraft.trim().toLowerCase();
    if (!q || q === entityId.toLowerCase()) return [];
    const hits: DirectoryEntityItem[] = [];
    for (const item of directory) {
      if (
        item.entityId.toLowerCase().includes(q) ||
        item.canonicalName.toLowerCase().includes(q)
      ) {
        hits.push(item);
        if (hits.length >= 8) break;
      }
    }
    return hits;
  }, [directory, searchDraft, entityId]);

  // Bounded on-demand shard lookup when local directory returns few hits on sharded v2 releases.
  useEffect(() => {
    const q = searchDraft.trim();
    if (!manifest?.searchEntities || q.length < 3 || q.toLowerCase() === entityId.toLowerCase() || localSuggestions.length >= 6) {
      setShardSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchEntityShards(manifest, q, { signal: controller.signal, limit: 8 })
        .then(hits => {
          if (!controller.signal.aborted) setShardSuggestions(hits);
        })
        .catch(() => {
          if (!controller.signal.aborted) setShardSuggestions([]);
        });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [manifest, searchDraft, entityId, localSuggestions.length]);

  const suggestions = useMemo(() => {
    if (shardSuggestions.length === 0) return localSuggestions;
    const seen = new Set(localSuggestions.map(s => s.entityId));
    const merged = [...localSuggestions];
    for (const hit of shardSuggestions) {
      if (!seen.has(hit.entityId)) {
        seen.add(hit.entityId);
        merged.push(hit);
      }
      if (merged.length >= 10) break;
    }
    return merged;
  }, [localSuggestions, shardSuggestions]);

  useEffect(() => {
    if (!entityId) {
      setDossier(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!isValidEntityId(entityId)) {
      setDossier(null);
      setError(
        `Invalid entity ID "${entityId}". Use canonical IDs such as org:..., person:..., gov_unit:..., ref_org:..., or ref_person:...`,
      );
      setLoading(false);
      return;
    }
    if (!manifest) return;

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    loadEntityDossier(manifest, entityId, {
      signal: controller.signal,
      includeAssumedOpen,
      includeHistorical,
    })
      .then(result => {
        if (!controller.signal.aborted) {
          setDossier(result);
          setLoading(false);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setDossier(null);
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [manifest, entityId, includeAssumedOpen, includeHistorical]);

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = searchDraft.trim();
    if (!trimmed) return;
    if (isValidEntityId(trimmed)) {
      onNavigateEntity(trimmed);
      return;
    }
    if (suggestions.length > 0) {
      onNavigateEntity(suggestions[0].entityId);
      return;
    }
    setError(`No entity matched "${trimmed}". Paste a canonical ID (org:*, person:*, gov_unit:*, ref_org:*) or pick a suggestion.`);
  }

  return (
    <div className="se-view">
      <form className="sg-card se-lookup-bar" role="search" onSubmit={handleSearchSubmit}>
        <Search size={19} aria-hidden="true" className="se-lookup-icon" />
        <label htmlFor="se-dossier-input" className="sg-sr">
          Look up an entity by canonical ID or name
        </label>
        <input
          id="se-dossier-input"
          type="search"
          value={searchDraft}
          onChange={e => setSearchDraft(e.target.value)}
          placeholder="Search organization, official, or paste ID (e.g. org:..., ref_org:..., person:...)"
          autoComplete="off"
        />
        <button type="submit" className="sg-btn">
          Open dossier
        </button>
      </form>

      {suggestions.length > 0 && (
        <ul className="se-autocomplete-list" role="listbox" aria-label="Matching entities">
          {suggestions.map(hit => (
            <li key={hit.entityId}>
              <button
                type="button"
                className="se-autocomplete-item"
                onClick={() => onNavigateEntity(hit.entityId)}
              >
                <span className="se-autocomplete-name">
                  {hit.canonicalName}
                  {hit.isTier2Ref && <span className="se-tier2-badge is-compact">Tier-2</span>}
                </span>
                <code className="se-autocomplete-id">{hit.entityId}</code>
              </button>
            </li>
          ))}
        </ul>
      )}

      {manifestError && (
        <div className="se-alert is-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Publication manifest unavailable</strong>
            <p>{manifestError}</p>
          </div>
        </div>
      )}

      {!entityId && !manifestError && (
        <section className="sg-card se-empty-hero">
          <p className="sg-eyebrow">Instant Entity Dossier</p>
          <h2>Inspect verified public entities, ownership trees, and primary filings</h2>
          <p>
            Enter an organization, public official, government unit, or Tier-2 state charter ID to
            inspect its crosswalk identifiers, direct ownership tree, derived α-ICON ultimate
            controller, boards, lobbying &amp; FARA ties, and sanctions records — with expandable
            primary-source filing receipts on every claim.
          </p>
          {directory.length > 0 && (
            <div className="se-starter-group">
              <span className="se-starter-label">Featured entities in this release</span>
              <div className="se-starter-chips">
                {directory.slice(0, 6).map(item => (
                  <button
                    key={item.entityId}
                    type="button"
                    className="se-starter-chip"
                    onClick={() => onNavigateEntity(item.entityId)}
                  >
                    <span>{item.canonicalName}</span>
                    <code>{item.entityId}</code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {error && (
        <div className="se-alert is-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Could not load entity dossier</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {loading && (
        <div className="sg-card se-loading" role="status" aria-live="polite">
          <span className="loader" aria-hidden="true" />
          <span>Verifying publication shards and decoding Parquet records for <code>{entityId}</code>…</span>
        </div>
      )}

      {dossier && !loading && !dossier.found && (
        <section className="sg-card se-empty-hero">
          <p className="sg-eyebrow">Entity not found</p>
          <h2>
            <code>{dossier.requestedEntityId}</code> is not in this publishable release
          </h2>
          <p>
            Private individuals, uncorroborated internal records, and retracted IDs are excluded
            fail-closed from public SpicyEntities releases.
          </p>
          {dossier.resolution.splitSuccessors.length > 0 && (
            <div className="se-starter-group">
              <span className="se-starter-label">Split successor entities</span>
              <div className="se-starter-chips">
                {dossier.resolution.splitSuccessors.map(succ => (
                  <button
                    key={succ}
                    type="button"
                    className="se-starter-chip"
                    onClick={() => onNavigateEntity(succ)}
                  >
                    <code>{succ}</code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {dossier && !loading && dossier.found && (
        <article className="se-dossier">
          {/* 1-Hop Redirect Banner */}
          {dossier.resolution.status === 'redirected' && (
            <div className="se-redirect-banner" role="status">
              <GitBranch size={17} aria-hidden="true" />
              <div className="se-redirect-copy">
                <strong>Redirected (1-hop canonical resolution):</strong>{' '}
                <code>{dossier.requestedEntityId}</code> was superseded by{' '}
                <code>{dossier.resolvedEntityId}</code>
                {dossier.resolution.redirectReason ? ` (${dossier.resolution.redirectReason})` : ''}.
              </div>
              <a
                href={`/entities/?id=${encodeURIComponent(dossier.resolvedEntityId)}`}
                className="se-redirect-link"
                onClick={e => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  onNavigateEntity(dossier.resolvedEntityId);
                }}
              >
                Open canonical link <ArrowRight size={14} aria-hidden="true" />
              </a>
            </div>
          )}

          {/* Identity & Crosswalk Header */}
          <header className="sg-card se-identity-card">
            <div className="se-identity-main">
              <KindBadge kind={dossier.entityKind} isTier2Ref={dossier.isTier2Ref} />
              <h2 className="se-entity-title">{dossier.canonicalName}</h2>
              <div className="se-identity-meta">
                <code className="se-id-chip">{dossier.resolvedEntityId}</code>
                {dossier.roleOrKind && <span>{formatRelLabel(dossier.roleOrKind)}</span>}
                {dossier.status && <span>Status: {dossier.status}</span>}
                {dossier.asOf && <span>As of {dossier.asOf}</span>}
                <span>Release {dossier.provenance.releaseId}</span>
              </div>

              {dossier.labels.length > 0 && (
                <div className="se-aka-block">
                  <span className="se-aka-label">
                    Names, DBAs &amp; Former Names ({dossier.labels.length})
                  </span>
                  <ul className="se-aka-list">
                    {dossier.labels.map((item, idx) => (
                      <li
                        key={`${item.kind ?? 'alias'}-${item.label}-${item.tenure ?? idx}-${item.validFrom ?? ''}-${item.validThrough ?? ''}`}
                        className="se-aka-chip"
                      >
                        <span className="se-aka-kind">{formatLabelKind(item.kind)}</span>
                        <span className="se-aka-name">{item.label}</span>
                        {(item.validFrom || item.validThrough) && (
                          <span className="se-aka-dates">
                            {item.validFrom && item.validThrough
                              ? `${item.validFrom} – ${item.validThrough}`
                              : item.validFrom
                                ? `${item.validFrom} – present`
                                : `through ${item.validThrough}`}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="se-identity-actions">
              <button
                type="button"
                className="sg-btn"
                onClick={() => onOpenSixDegrees(dossier.resolvedEntityId)}
              >
                <Network size={16} aria-hidden="true" />
                <span>Trace in Six Degrees</span>
              </button>
            </div>

            {dossier.crosswalk.length > 0 && (
              <div className="se-crosswalk-wrap">
                <span className="se-crosswalk-heading">
                  Crosswalk identifiers ({dossier.crosswalk.length})
                </span>
                <ul className="se-crosswalk-grid">
                  {dossier.crosswalk.map(chip => {
                    const safeHref = isSafeHttpsHref(chip.href) ? chip.href : undefined;
                    return (
                      <li key={`${chip.system}-${chip.value}`}>
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="se-crosswalk-chip is-link"
                          >
                            <span className="se-cw-label">{chip.label}</span>
                            <code>{chip.value}</code>
                            {chip.evidenceGrade && (
                              <GradeBadge
                                grade={chip.evidenceGrade}
                                methodVersion={chip.methodVersion}
                                rationale={chip.rationale}
                              />
                            )}
                            <ArrowUpRight size={12} aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="se-crosswalk-chip">
                            <span className="se-cw-label">{chip.label}</span>
                            <code>{chip.value}</code>
                            {chip.evidenceGrade && (
                              <GradeBadge
                                grade={chip.evidenceGrade}
                                methodVersion={chip.methodVersion}
                                rationale={chip.rationale}
                              />
                            )}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {dossier.judgements && dossier.judgements.length > 0 && (
                  <div className="se-judgements-wrap">
                    <button
                      type="button"
                      className="se-receipts-toggle"
                      aria-expanded={judgementsOpen}
                      onClick={() => setJudgementsOpen(v => !v)}
                    >
                      {judgementsOpen ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={14} aria-hidden="true" />
                      )}
                      <ShieldCheck size={13} aria-hidden="true" />
                      <span>
                        Crosswalk provenance &amp; merge judgements ({dossier.judgements.length})
                      </span>
                    </button>
                    <ul className={`se-judgements-list${judgementsOpen ? '' : ' is-preview'}`}>
                      {(judgementsOpen ? dossier.judgements : dossier.judgements.slice(0, 3)).map(j => (
                        <li key={j.judgementId} className="se-judgement-item">
                          <div className="se-judgement-top">
                            <GradeBadge
                              grade={j.evidenceGrade}
                              methodVersion={j.methodVersion}
                              rationale={j.rationale}
                            />
                            <span className="se-judgement-standing">
                              {EVIDENCE_GRADE_META[j.evidenceGrade].shortLabel}
                            </span>
                            <code className="se-judgement-method">{j.methodVersion}</code>
                            <span className="se-judgement-pair">
                              <code>{j.leftSourceSystem}:{j.leftSourceIdentifier}</code>
                              {' ↔ '}
                              <code>{j.rightSourceSystem}:{j.rightSourceIdentifier}</code>
                            </span>
                          </div>
                          {j.rationale && <p className="se-judgement-rationale">{j.rationale}</p>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </header>

          {/* Relationship scope controls */}
          <div className="se-controls-strip">
            <label className="se-checkbox">
              <input
                type="checkbox"
                checked={includeAssumedOpen}
                onChange={e => setIncludeAssumedOpen(e.target.checked)}
              />
              <span>
                Include inferred current SEC roles (<code>assumed_open</code>)
              </span>
            </label>
            <label className="se-checkbox">
              <input
                type="checkbox"
                checked={includeHistorical}
                onChange={e => setIncludeHistorical(e.target.checked)}
              />
              <span>Include historical relationships</span>
            </label>
            <span className="se-mode-note">
              {includeAssumedOpen
                ? 'Showing strict + assumed_open links (conflicts still flagged)'
                : 'Default: strict_links only'}
            </span>
          </div>

          {dossier.warnings.length > 0 && (
            <div className="se-alert is-warn" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                {dossier.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {/* Derived (α-ICON v1) Ultimate Controller Card — Visually Distinct from Primary Edges */}
          {dossier.derivedUltimateController && (
            <section
              className="se-derived-card"
              aria-labelledby="se-derived-heading"
              data-assertion-basis="derived"
            >
              <header className="se-derived-head">
                <div>
                  <div className="se-badge-row">
                    <span className="se-derived-badge">
                      <Scale size={13} aria-hidden="true" />
                      <span>Derived (α-ICON v1)</span>
                    </span>
                    <span className="se-derived-method">
                      <code>{dossier.derivedUltimateController.methodVersion}</code>
                    </span>
                    {dossier.derivedUltimateController.crossedCycleScc && (
                      <span className="se-derived-flag">Crossed cycle SCC (Neumann series)</span>
                    )}
                    {dossier.derivedUltimateController.weightsNormalized && (
                      <span className="se-derived-flag">Weights row-normalized</span>
                    )}
                  </div>
                  <h2 id="se-derived-heading">Computed Ultimate Controller</h2>
                </div>
                <div className="se-share-stat">
                  <span className="se-share-value">
                    {formatSharePct(dossier.derivedUltimateController.integratedOwnershipShare)}
                  </span>
                  <span className="se-share-label">
                    Integrated share (α = {Math.round(dossier.derivedUltimateController.alphaThreshold * 100)}%)
                  </span>
                </div>
              </header>

              <p className="se-derived-disclaimer">
                Analytically derived from primary ownership filings — kept strictly separate from
                directly asserted primary-source edges.
              </p>

              <div className="se-derived-grid">
                <div>
                  <span className="se-field-label">Ultimate controller</span>
                  {dossier.derivedUltimateController.ultimateControllerEntityId ? (
                    <a
                      href={`/entities/?id=${encodeURIComponent(dossier.derivedUltimateController.ultimateControllerEntityId)}`}
                      className="se-derived-controller-link"
                      onClick={e => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        e.preventDefault();
                        onNavigateEntity(dossier.derivedUltimateController!.ultimateControllerEntityId!);
                      }}
                    >
                      <span>{dossier.derivedUltimateController.ultimateControllerName}</span>
                      <code>{dossier.derivedUltimateController.ultimateControllerEntityId}</code>
                    </a>
                  ) : (
                    <p className="se-empty-note">No external controller meets the α-ICON threshold.</p>
                  )}
                </div>

                <div>
                  <span className="se-field-label">Control status</span>
                  <p className="se-control-status">
                    <strong>
                      {CONTROL_STATUS_LABELS[dossier.derivedUltimateController.controlStatus].label}
                    </strong>
                    <span>
                      {' '}
                      ({dossier.derivedUltimateController.hopCount}{' '}
                      {dossier.derivedUltimateController.hopCount === 1 ? 'hop' : 'hops'})
                    </span>
                  </p>
                  <p className="se-control-detail">
                    {CONTROL_STATUS_LABELS[dossier.derivedUltimateController.controlStatus].detail}
                  </p>
                </div>
              </div>

              {dossier.derivedUltimateController.conduitEntityIds.length > 0 && (
                <div className="se-conduit-block">
                  <span className="se-field-label">Intermediate holding conduits</span>
                  <ol className="se-conduit-chain">
                    {dossier.derivedUltimateController.conduitEntityIds.map(cid => (
                      <li key={cid}>
                        <a
                          href={`/entities/?id=${encodeURIComponent(cid)}`}
                          className="se-conduit-chip"
                          onClick={e => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            onNavigateEntity(cid);
                          }}
                        >
                          <span>{dossier.derivedUltimateController!.conduitNames[cid] || cid}</span>
                          <code>{cid}</code>
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <EvidenceReceiptList
                receipts={dossier.derivedUltimateController.supportingReceipts}
                basis="derived"
                summaryLabel={
                  dossier.derivedUltimateController.supportingReceipts.length > 0
                    ? `${dossier.derivedUltimateController.supportingReceipts.length} supporting primary filing receipt${dossier.derivedUltimateController.supportingReceipts.length === 1 ? '' : 's'}`
                    : `${dossier.derivedUltimateController.supportingRelationshipKeys.length} supporting relationship key(s)`
                }
                emptyLabel={`Backed by supporting relationship keys: ${dossier.derivedUltimateController.supportingRelationshipKeys.join(', ') || 'none'}`}
              />
            </section>
          )}

          {/* Direct Ownership Tree */}
          <section className="se-section">
            <header className="se-section-head">
              <div>
                <p className="sg-eyebrow">Primary Ownership Filings</p>
                <h2>Ownership Tree</h2>
              </div>
              <span className="se-count-pill">
                {dossier.ownershipTree.parents.length + dossier.ownershipTree.subsidiaries.length}
              </span>
            </header>

            <div className="se-ownership-columns">
              <div className="se-ownership-col">
                <h3>Direct Parents ({dossier.ownershipTree.parents.length})</h3>
                {dossier.ownershipTree.parents.length === 0 ? (
                  <p className="se-empty-note">No direct parent filings in this view.</p>
                ) : (
                  <ul className="se-edge-list">
                    {dossier.ownershipTree.parents.map(edge => (
                      <OwnershipEdgeCard
                        key={`${edge.relationshipKey}-${edge.entityId}`}
                        edge={edge}
                        onNavigateEntity={onNavigateEntity}
                      />
                    ))}
                  </ul>
                )}
              </div>

              <div className="se-ownership-col">
                <h3>Subsidiaries ({dossier.ownershipTree.subsidiaries.length})</h3>
                {dossier.ownershipTree.subsidiaries.length === 0 ? (
                  <p className="se-empty-note">No subsidiary filings in this view.</p>
                ) : (
                  <ul className="se-edge-list">
                    {dossier.ownershipTree.subsidiaries.map(edge => (
                      <OwnershipEdgeCard
                        key={`${edge.relationshipKey}-${edge.entityId}`}
                        edge={edge}
                        onNavigateEntity={onNavigateEntity}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          {/* Sanctions & Exclusions (elevated whenever present) */}
          {dossier.sanctionsAndExclusions.length > 0 && (
            <RelationshipSection
              title="Sanctions & Exclusions"
              eyebrow="OFAC SDN · SAM Exclusions"
              items={dossier.sanctionsAndExclusions}
              tone="destructive"
              emptyText="No active sanctions or federal exclusions recorded."
              onNavigateEntity={onNavigateEntity}
            />
          )}

          {/* Leadership & Boards */}
          <RelationshipSection
            title="Leadership, Boards & Revolving Door"
            eyebrow="Appointments · Committees · Officers & Directors"
            items={dossier.leadershipAndRoles}
            emptyText="No leadership, board, or public-official roles in this view."
            onNavigateEntity={onNavigateEntity}
          />

          {/* Lobbying & FARA */}
          <RelationshipSection
            title="Lobbying & Foreign Agents (FARA)"
            eyebrow="Senate LDA · DOJ FARA"
            items={dossier.lobbyingAndFara}
            emptyText="No LDA lobbying or DOJ FARA registrations in this view."
            onNavigateEntity={onNavigateEntity}
          />

          {/* Sanctions empty confirmation if none existed above */}
          {dossier.sanctionsAndExclusions.length === 0 && (
            <RelationshipSection
              title="Sanctions & Exclusions"
              eyebrow="OFAC SDN · SAM Exclusions"
              items={dossier.sanctionsAndExclusions}
              tone="destructive"
              emptyText="No active OFAC sanctions or SAM federal exclusions recorded in this publishable release."
              onNavigateEntity={onNavigateEntity}
            />
          )}

          {dossier.otherRelationships.length > 0 && (
            <RelationshipSection
              title="Other Institutional Relationships"
              eyebrow="Additional verified filings"
              items={dossier.otherRelationships}
              emptyText=""
              onNavigateEntity={onNavigateEntity}
            />
          )}

          {/* Entity Lifecycle & Succession Timeline (`entity_lifecycle_events` / `government_unit_events`) */}
          {dossier.lifecycleEvents && dossier.lifecycleEvents.length > 0 && (
            <section className="se-section" aria-labelledby="se-lifecycle-heading">
              <header className="se-section-head">
                <div>
                  <p className="sg-eyebrow">Succession, Renames &amp; Status History</p>
                  <h2 id="se-lifecycle-heading">Lifecycle Timeline</h2>
                </div>
                <span className="se-count-pill">{dossier.lifecycleEvents.length}</span>
              </header>
              <ol className="se-timeline">
                {dossier.lifecycleEvents.map(ev => (
                  <li key={ev.eventId} className="se-timeline-item">
                    <div className="se-timeline-date">
                      <Clock size={12} aria-hidden="true" />
                      <span>{ev.effectiveOn ?? 'Date unrecorded'}</span>
                    </div>
                    <div className="se-timeline-body">
                      <div className="se-timeline-top">
                        <span className="se-lifecycle-pill">{formatRelLabel(ev.eventKind)}</span>
                        {ev.relatedEntityId && (
                          <span className="se-timeline-related">
                            <ArrowRight size={13} aria-hidden="true" />
                            <a
                              href={`/entities/?id=${encodeURIComponent(ev.relatedEntityId)}`}
                              className="se-entity-link"
                              onClick={e => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                e.preventDefault();
                                onNavigateEntity(ev.relatedEntityId!);
                              }}
                            >
                              {ev.relatedEntityName ?? ev.relatedEntityId}
                            </a>
                            <code>{ev.relatedEntityId}</code>
                          </span>
                        )}
                      </div>
                      {ev.evidence && !ev.receipt && (
                        <p className="se-timeline-evidence">{ev.evidence}</p>
                      )}
                      {ev.receipt && <EvidenceReceiptList receipts={[ev.receipt]} basis="primary" />}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {/* Ego Network & Shared Neighbors Lookup (CSR Web Worker) */}
          <EgoNetworkPanel
            manifest={manifest}
            entityId={dossier.resolvedEntityId}
            includeAssumedOpen={includeAssumedOpen}
            initialEgoNetwork={initialEgoNetwork}
            onNavigateEntity={onNavigateEntity}
            onOpenSixDegreesPair={onOpenSixDegreesPair}
          />

          {/* Consolidated Primary-Source Citations */}
          <section className="sg-card se-provenance-footer">
            <p className="sg-eyebrow">Release Provenance &amp; Privacy Boundary</p>
            <p className="se-statutory-note">{dossier.provenance.statutoryNotice}</p>
            <EvidenceReceiptList
              receipts={dossier.allReceipts}
              basis="primary"
              summaryLabel={`All primary-source receipts on this dossier (${dossier.allReceipts.length})`}
            />
          </section>
        </article>
      )}
    </div>
  );
}
