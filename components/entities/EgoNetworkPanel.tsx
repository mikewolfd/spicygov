import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, GitFork, Network, Users } from 'lucide-react';
import {
  loadCsrGraphShard,
  MAX_PARQUET_BYTES,
  type PublicationV2Manifest,
} from '../../lib/spicyentities-client';
import {
  extractEgoNetwork,
  RELATIONSHIP_FAMILIES,
  type CsrGraphIndex,
  type EgoNetworkResult,
  type RelationshipFamily,
} from '../../lib/spicyentities-graph';
import type {
  EntitiesWorkerRequest,
  EntitiesWorkerResponse,
} from '../../lib/spicyentities-worker';

export interface EgoNetworkPanelProps {
  manifest: PublicationV2Manifest | null;
  entityId: string;
  includeAssumedOpen: boolean;
  initialEgoNetwork?: EgoNetworkResult | null;
  onNavigateEntity: (entityId: string) => void;
  onOpenSixDegreesPair?: (srcEntityId: string, dstEntityId: string) => void;
}

function formatRelBadge(relType: string): string {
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

function chooseDefaultShardFamily(manifest: PublicationV2Manifest): RelationshipFamily | 'all' {
  const ga = manifest.graphArtifacts;
  if (!ga) return 'all';
  if (ga.topology.bytes <= MAX_PARQUET_BYTES && ga.nodes.bytes <= MAX_PARQUET_BYTES) {
    return 'all';
  }
  for (const fam of RELATIONSHIP_FAMILIES) {
    const shard = ga.familyShards[fam.id];
    if (shard && shard.topology.bytes <= MAX_PARQUET_BYTES) {
      return fam.id;
    }
  }
  return 'all';
}

export function EgoNetworkPanel({
  manifest,
  entityId,
  includeAssumedOpen,
  initialEgoNetwork = null,
  onNavigateEntity,
  onOpenSixDegreesPair,
}: EgoNetworkPanelProps) {
  const [selectedFamily, setSelectedFamily] = useState<RelationshipFamily | 'all'>(() =>
    manifest ? chooseDefaultShardFamily(manifest) : 'all',
  );
  const [ego, setEgo] = useState<EgoNetworkResult | null>(initialEgoNetwork);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const loadedShardRef = useRef<string | null>(null);
  const fallbackGraphRef = useRef<{ key: string; graph: CsrGraphIndex } | null>(null);
  const reqSeqRef = useRef(0);
  const querySeqRef = useRef(0);

  useEffect(() => {
    if (manifest) {
      setSelectedFamily(chooseDefaultShardFamily(manifest));
    }
  }, [manifest]);

  useEffect(() => {
    if (initialEgoNetwork !== null) {
      setEgo(initialEgoNetwork);
    }
  }, [initialEgoNetwork]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      loadedShardRef.current = null;
    };
  }, []);

  const callWorker = useCallback((req: EntitiesWorkerRequest): Promise<EntitiesWorkerResponse> => {
    return new Promise((resolve, reject) => {
      if (!workerRef.current) {
        workerRef.current = new Worker(
          new URL('../../lib/spicyentities-worker.ts', import.meta.url),
          { type: 'module' },
        );
      }
      const worker = workerRef.current;
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.removeEventListener('messageerror', onMessageError);
      };
      const resetWorker = () => {
        cleanup();
        if (workerRef.current === worker) {
          workerRef.current.terminate();
          workerRef.current = null;
          loadedShardRef.current = null;
        }
      };
      const onMessage = (event: MessageEvent<EntitiesWorkerResponse>) => {
        if (!event.data || event.data.requestId !== req.requestId) return;
        cleanup();
        resolve(event.data);
      };
      const onError = (err: ErrorEvent) => {
        resetWorker();
        reject(new Error(err.message || 'Graph Web Worker error'));
      };
      const onMessageError = () => {
        resetWorker();
        reject(new Error('Graph Web Worker failed to deserialize message'));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.addEventListener('messageerror', onMessageError);
      try {
        worker.postMessage(req);
      } catch (err) {
        resetWorker();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }, []);

  useEffect(() => {
    if (!manifest?.graphArtifacts || !entityId) return;
    const seq = ++querySeqRef.current;
    const shardFamily: RelationshipFamily | 'all' =
      selectedFamily !== 'all' && manifest.graphArtifacts.familyShards[selectedFamily]
        ? selectedFamily
        : 'all';
    const shardKey = `ego:${manifest.releaseId}:${shardFamily}`;
    const egoOptions = {
      entityId,
      includeAssumedOpen,
      relationshipFamilies: selectedFamily === 'all' ? undefined : [selectedFamily],
      maxNeighborsPerCluster: 10,
      maxSharedPeers: 10,
    };

    setLoading(true);
    setError(null);

    const run = async () => {
      try {
        if (typeof Worker !== 'undefined') {
          if (loadedShardRef.current !== shardKey) {
            const loadRes = await callWorker({
              type: 'load-manifest-shard',
              requestId: `ego-load-${++reqSeqRef.current}`,
              shardKey,
              manifest,
              family: shardFamily,
            });
            if (seq !== querySeqRef.current) return;
            if (loadRes.type === 'error') throw new Error(loadRes.message);
            loadedShardRef.current = shardKey;
          }
          const egoRes = await callWorker({
            type: 'ego-network',
            requestId: `ego-query-${++reqSeqRef.current}`,
            shardKey,
            options: egoOptions,
          });
          if (seq !== querySeqRef.current) return;
          if (egoRes.type === 'error') throw new Error(egoRes.message);
          if (egoRes.type === 'ego-network-result') {
            setEgo(egoRes.result);
            setLoading(false);
            return;
          }
        }

        let graph: CsrGraphIndex;
        if (fallbackGraphRef.current?.key === shardKey) {
          graph = fallbackGraphRef.current.graph;
        } else {
          graph = await loadCsrGraphShard(manifest, shardFamily);
          if (seq !== querySeqRef.current) return;
          fallbackGraphRef.current = { key: shardKey, graph };
        }
        if (seq !== querySeqRef.current) return;
        setEgo(extractEgoNetwork(graph, egoOptions));
      } catch (err) {
        if (seq !== querySeqRef.current) return;
        setEgo(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === querySeqRef.current) {
          setLoading(false);
        }
      }
    };

    void run();
  }, [manifest, entityId, selectedFamily, includeAssumedOpen, callWorker]);

  if (!manifest?.graphArtifacts && !ego) {
    return null;
  }

  return (
    <section className="se-section se-ego-section" aria-labelledby="se-ego-heading">
      <header className="se-section-head">
        <div>
          <p className="sg-eyebrow">CSR Graph · In-Browser Web Worker</p>
          <h2 id="se-ego-heading">Ego Network &amp; Shared Neighbors</h2>
        </div>
        {ego && (
          <div className="se-summary-badges">
            <span className="se-count-pill">{ego.totalDirectNeighbors} 1-hop</span>
            <span className="se-count-pill">{ego.sharedPeers.length} shared peers</span>
            <span className="se-latency-pill">
              <Clock size={12} aria-hidden="true" />
              <span>{ego.elapsedMs.toFixed(1)} ms</span>
            </span>
          </div>
        )}
      </header>

      {manifest?.graphArtifacts && (
        <div className="se-ego-toolbar" role="group" aria-label="Filter ego network by relationship family">
          <button
            type="button"
            className={`se-family-chip is-compact${selectedFamily === 'all' ? ' is-active' : ''}`}
            aria-pressed={selectedFamily === 'all'}
            onClick={() => setSelectedFamily('all')}
          >
            All families
          </button>
          {RELATIONSHIP_FAMILIES.map(fam => (
            <button
              key={fam.id}
              type="button"
              className={`se-family-chip is-compact${selectedFamily === fam.id ? ' is-active' : ''}`}
              aria-pressed={selectedFamily === fam.id}
              onClick={() => setSelectedFamily(fam.id)}
            >
              {fam.shortLabel}
            </button>
          ))}
        </div>
      )}

      {loading && (
        <div className="sg-card se-loading" role="status" aria-live="polite">
          <span className="loader" aria-hidden="true" />
          <span>Decoding CSR graph shard in Web Worker for 1-hop clusters &amp; shared neighbors…</span>
        </div>
      )}

      {error && (
        <div className="se-alert is-warn" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>Ego network shard unavailable</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {ego && !loading && (
        <div className="se-ego-grid">
          {/* 1-Hop Neighborhood Clusters */}
          <div className="sg-card se-ego-card">
            <div className="se-ego-card-head">
              <h3>
                <GitFork size={15} aria-hidden="true" />
                <span>1-Hop Neighborhood Clusters</span>
              </h3>
              <span className="se-ego-sub">{ego.totalDirectNeighbors} verified neighbors</span>
            </div>

            {ego.clusters.length === 0 ? (
              <p className="se-empty-note">
                No {ego.mode === 'strict_links' ? 'strict' : 'current'} 1-hop neighbors in this CSR shard.
              </p>
            ) : (
              <div className="se-ego-clusters">
                {ego.clusters.map(cluster => (
                  <div key={cluster.family} className="se-ego-cluster">
                    <div className="se-ego-cluster-head">
                      <strong>{cluster.label}</strong>
                      <span className="se-count-pill">{cluster.totalCount}</span>
                    </div>
                    <ul className="se-ego-list">
                      {cluster.neighbors.map(nb => (
                        <li key={`${cluster.family}-${nb.entityId}`} className="se-ego-item">
                          <div className="se-ego-item-main">
                            <a
                              href={`/entities/?id=${encodeURIComponent(nb.entityId)}`}
                              className="se-entity-link"
                              onClick={e => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                e.preventDefault();
                                onNavigateEntity(nb.entityId);
                              }}
                            >
                              {nb.canonicalName}
                            </a>
                            {nb.isTier2Ref && <span className="se-tier2-badge is-compact">Tier-2</span>}
                            {nb.assumedOpenOnly && <span className="se-assumed-pill">Assumed open</span>}
                          </div>
                          <div className="se-ego-item-meta">
                            <span>{nb.relationshipTypes.map(formatRelBadge).join(', ')}</span>
                            <span aria-hidden="true">·</span>
                            <span>deg {nb.degree}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Top Shared Connections (2-Hop Peers) */}
          <div className="sg-card se-ego-card">
            <div className="se-ego-card-head">
              <h3>
                <Users size={15} aria-hidden="true" />
                <span>Top Shared Connections</span>
              </h3>
              <span className="se-ego-sub">
                Hub cap ≤ {ego.hubCap}
                {ego.hubNeighborsSkippedForShared > 0
                  ? ` (${ego.hubNeighborsSkippedForShared} hub${ego.hubNeighborsSkippedForShared === 1 ? '' : 's'} skipped)`
                  : ''}
              </span>
            </div>

            {ego.sharedPeers.length === 0 ? (
              <p className="se-empty-note">
                No shared 2-hop institutional peers found through non-hub connections in this shard.
              </p>
            ) : (
              <ul className="se-ego-list">
                {ego.sharedPeers.map(peer => (
                  <li key={peer.entityId} className="se-ego-peer">
                    <div className="se-ego-peer-top">
                      <div className="se-ego-item-main">
                        <a
                          href={`/entities/?id=${encodeURIComponent(peer.entityId)}`}
                          className="se-entity-link"
                          onClick={e => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            onNavigateEntity(peer.entityId);
                          }}
                        >
                          {peer.canonicalName}
                        </a>
                        {peer.isDirectNeighbor && <span className="se-basis-pill is-primary">Direct</span>}
                      </div>
                      <div className="se-ego-peer-actions">
                        <span className="se-count-pill">
                          {peer.sharedCount} shared
                        </span>
                        {onOpenSixDegreesPair && (
                          <button
                            type="button"
                            className="se-trace-mini-btn"
                            onClick={() => onOpenSixDegreesPair(ego.centerEntityId, peer.entityId)}
                            title={`Trace shortest paths between ${ego.centerName} and ${peer.canonicalName}`}
                          >
                            <Network size={12} aria-hidden="true" />
                            <span>Paths</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="se-ego-connectors">
                      <span className="se-ego-via">Via:</span>
                      {peer.sharedConnectors.map(conn => (
                        <a
                          key={conn.entityId}
                          href={`/entities/?id=${encodeURIComponent(conn.entityId)}`}
                          className="se-connector-chip"
                          onClick={e => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            onNavigateEntity(conn.entityId);
                          }}
                        >
                          {conn.canonicalName}
                        </a>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
