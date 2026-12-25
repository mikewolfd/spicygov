/**
 * Browser Web Worker for SpicyEntities Six Degrees of Power.
 *
 * Keeps typed-array CSR graph decoding (`hyparquet` + ZSTD) and Two-Tier Progressive
 * Hub-Capped BiBFS completely off the UI thread so autocomplete and path queries stay
 * responsive (`< 25 ms` p95 over family CSR shards `<= 20 MiB` RAM).
 */

import {
  decodeParquetBuffer,
  loadCsrGraphShard,
  parseRelTypeVocab,
  type PublicationV2Manifest,
} from './spicyentities-client';
import {
  buildCsrGraph,
  extractEgoNetwork,
  findShortestPaths,
  searchCsrNodes,
  type CsrGraphIndex,
  type EgoNetworkOptions,
  type EgoNetworkResult,
  type GraphNodeRow,
  type GraphTopologyRow,
  type NodeSearchHit,
  type RelationshipFamily,
  type SixDegreesOptions,
  type SixDegreesSearchResult,
} from './spicyentities-graph';

export type EntitiesWorkerRequest =
  | {
      type: 'load-manifest-shard';
      requestId: string;
      shardKey: string;
      manifest: PublicationV2Manifest;
      family: RelationshipFamily | 'all' | 'active';
    }
  | {
      type: 'load-buffers';
      requestId: string;
      shardKey: string;
      nodesBuffer: ArrayBuffer;
      topologyBuffer: ArrayBuffer;
    }
  | {
      type: 'search-paths';
      requestId: string;
      shardKey: string;
      options: SixDegreesOptions;
    }
  | {
      type: 'ego-network';
      requestId: string;
      shardKey: string;
      options: EgoNetworkOptions;
    }
  | {
      type: 'search-nodes';
      requestId: string;
      shardKey: string;
      query: string;
      limit?: number;
    }
  | {
      type: 'evict-shard';
      requestId: string;
      shardKey: string;
    };

export type EntitiesWorkerResponse =
  | {
      type: 'shard-ready';
      requestId: string;
      shardKey: string;
      numNodes: number;
      numEdges: number;
      estimatedBytes: number;
    }
  | {
      type: 'paths-result';
      requestId: string;
      shardKey: string;
      result: SixDegreesSearchResult;
    }
  | {
      type: 'ego-network-result';
      requestId: string;
      shardKey: string;
      result: EgoNetworkResult;
    }
  | {
      type: 'nodes-result';
      requestId: string;
      shardKey: string;
      hits: NodeSearchHit[];
    }
  | {
      type: 'evicted';
      requestId: string;
      shardKey: string;
    }
  | {
      type: 'error';
      requestId: string;
      message: string;
    };

const MAX_CACHED_SHARDS = 2;
const loadedShards = new Map<string, CsrGraphIndex>();

function cacheShard(key: string, graph: CsrGraphIndex): void {
  if (loadedShards.has(key)) loadedShards.delete(key);
  loadedShards.set(key, graph);
  while (loadedShards.size > MAX_CACHED_SHARDS) {
    const oldest = loadedShards.keys().next().value;
    if (oldest !== undefined) loadedShards.delete(oldest);
  }
}

export async function handleWorkerRequest(
  request: EntitiesWorkerRequest,
): Promise<EntitiesWorkerResponse> {
  const requestId =
    request && typeof (request as { requestId?: unknown }).requestId === 'string'
      ? (request as { requestId: string }).requestId
      : '';
  try {
    if (!request || typeof request !== 'object') {
      return {
        type: 'error',
        requestId,
        message: 'Malformed worker request payload.',
      };
    }
    switch (request.type) {
      case 'load-manifest-shard': {
        const graph = await loadCsrGraphShard(request.manifest, request.family);
        cacheShard(request.shardKey, graph);
        return {
          type: 'shard-ready',
          requestId,
          shardKey: request.shardKey,
          numNodes: graph.numNodes,
          numEdges: graph.numDirectedEdges,
          estimatedBytes: graph.estimatedBytes,
        };
      }
      case 'load-buffers': {
        const [nodesDecoded, topoDecoded] = await Promise.all([
          decodeParquetBuffer(request.nodesBuffer, {
            columns: ['node_idx', 'entity_id', 'entity_kind', 'canonical_name', 'strict_degree', 'link_degree', 'hub_class'],
          }),
          decodeParquetBuffer(request.topologyBuffer, {
            columns: ['edge_idx', 'src_idx', 'dst_idx', 'rel_type_id', 'flags'],
          }),
        ]);
        const vocab = parseRelTypeVocab(topoDecoded.keyValueMetadata);
        const graph = buildCsrGraph(
          nodesDecoded.rows as unknown as GraphNodeRow[],
          topoDecoded.rows as unknown as GraphTopologyRow[],
          vocab,
          { strictValidation: true },
        );
        cacheShard(request.shardKey, graph);
        return {
          type: 'shard-ready',
          requestId,
          shardKey: request.shardKey,
          numNodes: graph.numNodes,
          numEdges: graph.numDirectedEdges,
          estimatedBytes: graph.estimatedBytes,
        };
      }
      case 'search-paths': {
        const graph = loadedShards.get(request.shardKey);
        if (!graph) {
          throw new Error(`Graph shard "${request.shardKey}" is not loaded.`);
        }
        const result = findShortestPaths(graph, request.options);
        return {
          type: 'paths-result',
          requestId,
          shardKey: request.shardKey,
          result,
        };
      }
      case 'ego-network': {
        const graph = loadedShards.get(request.shardKey);
        if (!graph) {
          throw new Error(`Graph shard "${request.shardKey}" is not loaded.`);
        }
        const result = extractEgoNetwork(graph, request.options);
        return {
          type: 'ego-network-result',
          requestId,
          shardKey: request.shardKey,
          result,
        };
      }
      case 'search-nodes': {
        const graph = loadedShards.get(request.shardKey);
        if (!graph) {
          return {
            type: 'nodes-result',
            requestId,
            shardKey: request.shardKey,
            hits: [],
          };
        }
        return {
          type: 'nodes-result',
          requestId,
          shardKey: request.shardKey,
          hits: searchCsrNodes(graph, request.query, request.limit ?? 12),
        };
      }
      case 'evict-shard': {
        loadedShards.delete(request.shardKey);
        return {
          type: 'evicted',
          requestId,
          shardKey: request.shardKey,
        };
      }
      default: {
        const unknownType = (request as { type?: unknown }).type;
        return {
          type: 'error',
          requestId,
          message: `Unsupported worker request type: ${String(unknownType)}`,
        };
      }
    }
  } catch (error) {
    return {
      type: 'error',
      requestId,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

// Register Web Worker message loop only when executing inside a Worker scope.
if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = async (event: MessageEvent<EntitiesWorkerRequest>) => {
    const response = await handleWorkerRequest(event.data);
    self.postMessage(response);
  };
}
