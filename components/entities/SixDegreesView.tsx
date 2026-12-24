import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Clock,
  Info,
  Network,
  ShieldCheck,
} from 'lucide-react';
import {
  isValidEntityId,
  loadCsrGraphShard,
  loadEdgeReceipts,
  searchEntityShards,
  type DirectoryEntityItem,
  type EvidenceReceipt,
  type PublicationV2Manifest,
} from '../../lib/spicyentities-client';
import {
  buildEntitiesGraphWorkerUrl,
  findShortestPaths,
  RELATIONSHIP_FAMILIES,
  type CsrGraphIndex,
  type PathHop,
  type RelationshipFamily,
  type SixDegreesSearchResult,
} from '../../lib/spicyentities-graph';
import type {
  EntitiesWorkerRequest,
  EntitiesWorkerResponse,
} from '../../lib/spicyentities-worker';
import { EvidenceReceiptList } from './EvidenceReceiptList';

export interface SixDegreesViewProps {
  manifest: PublicationV2Manifest | null;
  manifestError: string | null;
  srcEntityId: string;
  dstEntityId: string;
  directory: readonly DirectoryEntityItem[];
  remoteWorkerUrl?: string;
  onUpdateQuery: (src: string, dst: string) => void;
  onNavigateEntity: (entityId: string) => void;
}

function formatRelLabel(relType: string): string {
  return relType
    .replace(/_/g, ' ')
    .replace(/\bfara\b/gi, 'FARA')
    .replace(/\bsec\b/gi, 'SEC')
    .replace(/\bofac\b/gi, 'OFAC')
    .replace(/\bsam\b/gi, 'SAM')
    .replace(/^./, c => c.toUpperCase());
}

function EntityPicker({
  id,
  label,
  value,
  placeholder,
  directory,
  manifest,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  directory: readonly DirectoryEntityItem[];
  manifest: PublicationV2Manifest | null;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [shardHits, setShardHits] = useState<DirectoryEntityItem[]>([]);

  const localHits = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return directory.slice(0, 6);
    const out: DirectoryEntityItem[] = [];
    for (const item of directory) {
      if (
        item.entityId.toLowerCase().includes(q) ||
        item.canonicalName.toLowerCase().includes(q)
      ) {
        out.push(item);
        if (out.length >= 8) break;
      }
    }
    return out;
  }, [directory, value]);

  useEffect(() => {
    const q = value.trim();
    if (!open || !manifest?.searchEntities || q.length < 3 || localHits.length >= 6) {
      setShardHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchEntityShards(manifest, q, { signal: controller.signal, limit: 8 })
        .then(res => {
          if (!controller.signal.aborted) setShardHits(res);
        })
        .catch(() => {
          if (!controller.signal.aborted) setShardHits([]);
        });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, manifest, value, localHits.length]);

  const hits = useMemo(() => {
    if (shardHits.length === 0) return localHits;
    const seen = new Set(localHits.map(h => h.entityId));
    const merged = [...localHits];
    for (const h of shardHits) {
      if (!seen.has(h.entityId)) {
        seen.add(h.entityId);
        merged.push(h);
      }
      if (merged.length >= 10) break;
    }
    return merged;
  }, [localHits, shardHits]);

  return (
    <div className="se-picker">
      <label htmlFor={id} className="se-picker-label">
        {label}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls={`${id}-listbox`}
        aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 160)}
        onChange={e => {
          onChange(e.target.value);
          setOpen(true);
        }}
      />
      {open && hits.length > 0 && (
        <ul id={`${id}-listbox`} role="listbox" className="se-picker-menu">
          {hits.map(hit => (
            <li key={hit.entityId} role="option" aria-selected={hit.entityId === value}>
              <button
                type="button"
                className="se-autocomplete-item"
                onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  onChange(hit.entityId);
                  setOpen(false);
                }}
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
    </div>
  );
}

function HopCard({
  hop,
  manifest,
  onNavigateEntity,
}: {
  hop: PathHop;
  manifest: PublicationV2Manifest | null;
  onNavigateEntity: (id: string) => void;
}) {
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receipts, setReceipts] = useState<EvidenceReceipt[] | null>(null);
  const [loadingReceipts, setLoadingReceipts] = useState(false);

  async function toggleReceipts() {
    const nextOpen = !receiptOpen;
    setReceiptOpen(nextOpen);
    if (nextOpen && receipts === null && manifest) {
      setLoadingReceipts(true);
      try {
        const loaded = await loadEdgeReceipts(
          manifest,
          hop.fromEntityId,
          hop.toEntityId,
          hop.relationshipType,
        );
        setReceipts(loaded);
      } catch {
        setReceipts([]);
      } finally {
        setLoadingReceipts(false);
      }
    }
  }

  return (
    <li className="se-hop-card">
      <div className="se-hop-nodes">
        <a
          href={`/entities/?id=${encodeURIComponent(hop.fromEntityId)}`}
          className="se-hop-node"
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onNavigateEntity(hop.fromEntityId);
          }}
        >
          <strong>{hop.fromName}</strong>
          <code>{hop.fromEntityId}</code>
        </a>

        <button
          type="button"
          className="se-hop-edge-btn"
          aria-expanded={receiptOpen}
          onClick={toggleReceipts}
          title="Click to inspect primary-source filing receipts for this hop"
        >
          <span className="se-hop-rel">{formatRelLabel(hop.relationshipType)}</span>
          <span className="se-hop-dir">
            {hop.direction === 1 ? <ArrowRight size={14} aria-hidden="true" /> : <ArrowLeftRight size={14} aria-hidden="true" />}
          </span>
          {hop.assumedOpen ? (
            <span className="se-assumed-pill">Assumed open</span>
          ) : (
            <span className="se-basis-pill is-primary">Strict link</span>
          )}
        </button>

        <a
          href={`/entities/?id=${encodeURIComponent(hop.toEntityId)}`}
          className="se-hop-node"
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onNavigateEntity(hop.toEntityId);
          }}
        >
          <strong>{hop.toName}</strong>
          <code>{hop.toEntityId}</code>
        </a>
      </div>

      {receiptOpen && (
        <div className="se-hop-receipt-box">
          {loadingReceipts ? (
            <p className="se-empty-note">Loading primary filing receipts…</p>
          ) : (
            <EvidenceReceiptList
              receipts={receipts ?? []}
              basis="primary"
              defaultOpen
              emptyLabel="No episode locator matched in the loaded browser shard."
            />
          )}
        </div>
      )}
    </li>
  );
}

export function SixDegreesView({
  manifest,
  manifestError,
  srcEntityId,
  dstEntityId,
  directory,
  remoteWorkerUrl,
  onUpdateQuery,
  onNavigateEntity,
}: SixDegreesViewProps) {
  const [srcInput, setSrcInput] = useState(srcEntityId);
  const [dstInput, setDstInput] = useState(dstEntityId);
  const [selectedFamilies, setSelectedFamilies] = useState<RelationshipFamily[]>([
    'lobbying_fara',
  ]);
  const [includeAssumedOpen, setIncludeAssumedOpen] = useState(false);
  const [maxHops, setMaxHops] = useState(6);
  const [loading, setLoading] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SixDegreesSearchResult | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const pendingReqsRef = useRef<
    Map<string, { resolve: (res: EntitiesWorkerResponse) => void; reject: (err: Error) => void }>
  >(new Map());
  const loadedWorkerShardRef = useRef<string | null>(null);
  const fallbackGraphRef = useRef<{ key: string; graph: CsrGraphIndex } | null>(null);
  const reqSeqRef = useRef(0);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    setSrcInput(srcEntityId);
    setDstInput(dstEntityId);
  }, [srcEntityId, dstEntityId]);

  const resetWorker = useCallback((reason?: string) => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    loadedWorkerShardRef.current = null;
    if (pendingReqsRef.current.size > 0) {
      const err = new Error(reason || 'Graph Web Worker reset');
      for (const pending of pendingReqsRef.current.values()) {
        pending.reject(err);
      }
      pendingReqsRef.current.clear();
    }
  }, []);

  // Clean up Web Worker on unmount.
  useEffect(() => {
    return () => {
      resetWorker('SixDegreesView unmounted');
    };
  }, [resetWorker]);

  const callWorker = useCallback(
    (req: EntitiesWorkerRequest): Promise<EntitiesWorkerResponse> => {
      return new Promise((resolve, reject) => {
        if (!workerRef.current) {
          const worker = new Worker(
            new URL('../../lib/spicyentities-worker.ts', import.meta.url),
            { type: 'module' },
          );
          worker.addEventListener('message', (event: MessageEvent<EntitiesWorkerResponse>) => {
            const data = event.data;
            if (!data || typeof data.requestId !== 'string') return;
            const pending = pendingReqsRef.current.get(data.requestId);
            if (!pending) return;
            pendingReqsRef.current.delete(data.requestId);
            pending.resolve(data);
          });
          worker.addEventListener('error', (err: ErrorEvent) => {
            resetWorker(err.message || 'Graph Web Worker error');
          });
          worker.addEventListener('messageerror', () => {
            resetWorker('Graph Web Worker failed to deserialize message');
          });
          workerRef.current = worker;
        }
        pendingReqsRef.current.set(req.requestId, { resolve, reject });
        try {
          workerRef.current.postMessage(req);
        } catch (err) {
          resetWorker(err instanceof Error ? err.message : String(err));
        }
      });
    },
    [resetWorker],
  );

  function toggleFamily(fam: RelationshipFamily) {
    setSelectedFamilies(prev =>
      prev.includes(fam) ? prev.filter(f => f !== fam) : [...prev, fam],
    );
  }

  const runSearch = useCallback(
    async (src: string, dst: string) => {
      const searchSeq = ++searchSeqRef.current;
      const cleanSrc = src.trim();
      const cleanDst = dst.trim();
      if (!isValidEntityId(cleanSrc) || !isValidEntityId(cleanDst)) {
        setError('Both Source and Target must be valid canonical entity IDs (org:*, person:*, gov_unit:*, ref_org:*, ref_person:*).');
        return;
      }
      if (!manifest) {
        setError('Publication manifest is not loaded yet.');
        return;
      }
      if (!manifest.graphArtifacts) {
        setError('This SpicyEntities release does not include CSR graph shards for Six Degrees.');
        return;
      }

      setLoading(true);
      setError(null);
      setStatusNote(null);

      // Prefer a family-pruned CSR shard whenever one family is selected and published.
      const shardFamily: RelationshipFamily | 'all' =
        selectedFamilies.length === 1 && manifest.graphArtifacts.familyShards[selectedFamilies[0]]
          ? selectedFamilies[0]
          : 'all';
      const shardKey = `${manifest.releaseId}:${shardFamily}`;

      const searchOptions = {
        srcEntityId: cleanSrc,
        dstEntityId: cleanDst,
        maxHops,
        includeAssumedOpen,
        relationshipFamilies: selectedFamilies.length > 0 ? selectedFamilies : undefined,
      };

      try {
        // Attempt Web Worker execution first so main thread stays responsive.
        if (typeof Worker !== 'undefined') {
          if (loadedWorkerShardRef.current !== shardKey) {
            setStatusNote(`Loading ${shardFamily === 'all' ? 'full' : shardFamily} CSR shard in Web Worker…`);
            const loadRes = await callWorker({
              type: 'load-manifest-shard',
              requestId: `load-${++reqSeqRef.current}`,
              shardKey,
              manifest,
              family: shardFamily,
            });
            if (searchSeq !== searchSeqRef.current) return;
            if (loadRes.type === 'error') throw new Error(loadRes.message);
            loadedWorkerShardRef.current = shardKey;
          }
          const pathRes = await callWorker({
            type: 'search-paths',
            requestId: `paths-${++reqSeqRef.current}`,
            shardKey,
            options: searchOptions,
          });
          if (searchSeq !== searchSeqRef.current) return;
          if (pathRes.type === 'error') throw new Error(pathRes.message);
          if (pathRes.type === 'paths-result') {
            setResult(pathRes.result);
            setStatusNote(null);
            setLoading(false);
            return;
          }
        }

        // Direct fallback when Worker is unavailable.
        let graph: CsrGraphIndex;
        if (fallbackGraphRef.current?.key === shardKey) {
          graph = fallbackGraphRef.current.graph;
        } else {
          graph = await loadCsrGraphShard(manifest, shardFamily);
          if (searchSeq !== searchSeqRef.current) return;
          fallbackGraphRef.current = { key: shardKey, graph };
        }
        if (searchSeq !== searchSeqRef.current) return;
        setResult(findShortestPaths(graph, searchOptions));
        setStatusNote(null);
      } catch (err) {
        if (searchSeq !== searchSeqRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        if (remoteWorkerUrl && message.includes('exceeds browser limit')) {
          try {
            const proxyUrl = buildEntitiesGraphWorkerUrl(
              remoteWorkerUrl,
              manifest.graphArtifacts.topology.path,
            );
            setError(
              `${message} Select a single relationship family shard (≤ 10 MB ZSTD) or route full-graph cross-family queries through the stateless byte-range proxy (${proxyUrl}) or hosted MCP tool entity_six_degrees.`,
            );
          } catch {
            setError(message);
          }
        } else {
          setError(message);
        }
      } finally {
        if (searchSeq === searchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [manifest, selectedFamilies, maxHops, includeAssumedOpen, callWorker, remoteWorkerUrl],
  );

  // Auto-run when URL carries both valid src and dst and manifest becomes ready.
  useEffect(() => {
    if (manifest && isValidEntityId(srcEntityId) && isValidEntityId(dstEntityId)) {
      void runSearch(srcEntityId, dstEntityId);
    }
  }, [manifest, srcEntityId, dstEntityId, runSearch]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const s = srcInput.trim();
    const d = dstInput.trim();
    const validPair = isValidEntityId(s) && isValidEntityId(d);
    const propsWillChange = s !== srcEntityId || d !== dstEntityId;
    if (propsWillChange) {
      onUpdateQuery(s, d);
    }
    // Avoid double-firing when valid changed props will immediately trigger the useEffect above.
    if (!validPair || !manifest || !propsWillChange) {
      void runSearch(s, d);
    }
  }

  function handleSwap() {
    setSrcInput(dstInput);
    setDstInput(srcInput);
  }

  return (
    <div className="se-view">
      <form className="sg-card se-paths-form" onSubmit={handleSubmit}>
        <div className="se-paths-header">
          <div>
            <p className="sg-eyebrow">Two-Tier Progressive Hub-Capped BiBFS</p>
            <h2>Six Degrees of Power</h2>
          </div>
          <span className="se-safety-pill">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Conflicts &amp; quarantined cycles never traversed</span>
          </span>
        </div>

        <div className="se-picker-row">
          <EntityPicker
            id="se-src-picker"
            label="Source entity"
            value={srcInput}
            placeholder="Start typing a name or paste org:..., person:..."
            directory={directory}
            manifest={manifest}
            onChange={setSrcInput}
          />
          <button
            type="button"
            className="se-swap-btn"
            aria-label="Swap source and target entities"
            onClick={handleSwap}
          >
            <ArrowLeftRight size={16} aria-hidden="true" />
          </button>
          <EntityPicker
            id="se-dst-picker"
            label="Target entity"
            value={dstInput}
            placeholder="Start typing a name or paste org:..., person:..."
            directory={directory}
            manifest={manifest}
            onChange={setDstInput}
          />
        </div>

        <fieldset className="se-family-fieldset">
          <legend>Relationship families</legend>
          <div className="se-family-chips">
            {RELATIONSHIP_FAMILIES.map(fam => {
              const active = selectedFamilies.includes(fam.id);
              return (
                <button
                  key={fam.id}
                  type="button"
                  className={`se-family-chip${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  title={fam.description}
                  onClick={() => toggleFamily(fam.id)}
                >
                  {fam.label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="se-paths-controls">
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

          <label className="se-hops-select">
            <span>Max hops</span>
            <select value={maxHops} onChange={e => setMaxHops(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6].map(n => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'hop' : 'hops'}
                </option>
              ))}
            </select>
          </label>

          <button type="submit" className="sg-btn" disabled={loading}>
            <Network size={16} aria-hidden="true" />
            <span>{loading ? 'Searching…' : 'Find shortest paths'}</span>
          </button>
        </div>

        {includeAssumedOpen && (
          <p className="se-certainty-banner">
            <Info size={14} aria-hidden="true" />
            <span>
              Certainty notice: <code>assumed_open</code> mode includes E5 inferred-open SEC Section
              16 officer/director roles (labeled on each hop). Disputed conflicts and quarantined
              ownership cycles remain strictly excluded.
            </span>
          </p>
        )}
      </form>

      {manifestError && (
        <div className="se-alert is-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Publication manifest unavailable</strong>
            <p>{manifestError}</p>
          </div>
        </div>
      )}

      {error && (
        <div className="se-alert is-error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Path search failed</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {statusNote && (
        <div className="sg-card se-loading" role="status">
          <span className="loader" aria-hidden="true" />
          <span>{statusNote}</span>
        </div>
      )}

      {result && !loading && (
        <section className="se-paths-results" aria-live="polite">
          <header className="sg-card se-paths-summary">
            <div className="se-summary-badges">
              <span className="se-tier-pill">
                {result.tierUsed ? `Tier ${result.tierUsed} · hub cap ≤ ${result.hubCapUsed}` : 'No path found'}
              </span>
              <span className="se-mode-pill">
                {result.mode === 'strict_links' ? 'Strict links' : 'Includes assumed_open'}
              </span>
              <span className="se-latency-pill">
                <Clock size={12} aria-hidden="true" />
                <span>{result.elapsedMs.toFixed(1)} ms</span>
              </span>
            </div>
            <p className="se-hub-explanation">{result.hubCapExplanation}</p>
          </header>

          {result.paths.length === 0 ? (
            <div className="sg-card se-empty-hero">
              <h3>No verified connection within {maxHops} hops</h3>
              <p>
                Try enabling additional relationship families or increasing the hop limit. Disputed
                and cycle-quarantined edges are never traversed.
              </p>
            </div>
          ) : (
            <ol className="se-path-cards">
              {result.paths.map((path, idx) => (
                <li key={`${path.entityIds.join('->')}-${idx}`} className="sg-card se-path-card">
                  <header className="se-path-card-head">
                    <span className="se-path-rank">Path #{idx + 1}</span>
                    <span className="se-path-metric">
                      {path.hops} {path.hops === 1 ? 'hop' : 'hops'}
                    </span>
                    <span className="se-path-metric">
                      Hub weight {path.pathWeight.toFixed(2)}
                    </span>
                    <span className="se-path-hint">Click any relationship badge for filing receipts</span>
                  </header>

                  {path.hops === 0 ? (
                    <p className="se-empty-note">
                      Both endpoints resolve to the same canonical entity (<code>{path.entityIds[0]}</code>).
                    </p>
                  ) : (
                    <ol className="se-hop-list">
                      {path.hopsDetail.map((hop, hopIdx) => (
                        <HopCard
                          key={`${hop.edgeIdx}-${hopIdx}`}
                          hop={hop}
                          manifest={manifest}
                          onNavigateEntity={onNavigateEntity}
                        />
                      ))}
                    </ol>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
