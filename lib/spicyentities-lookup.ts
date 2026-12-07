/**
 * Zero-server browser lookup against the published SpicyEntities public lookup pack
 * (`https://data.spicygov.ai/spicyentities/lookup-pack/manifest.json`).
 *
 * Uses `hyparquet` HTTP Range reads with row-group statistics pruning so a point
 * lookup transfers only the matching row group (~150-250 KB) on demand.
 */

import { CONGRESSIONAL_TECH_ORIGIN, ENTITY_SCHEMES, resolveExternalEntityUrl } from './spicyentities';

export const DEFAULT_SPICYENTITIES_PACK_URL =
  'https://data.spicygov.ai/spicyentities/lookup-pack/manifest.json';

export interface LookupPackFileMeta {
  readonly path: string;
  readonly byteSize: number;
  readonly rows: number;
  readonly rowGroups?: number;
  readonly sha256: string;
}

export interface LookupPackManifest {
  readonly format: string;
  readonly audience: string;
  readonly asOf?: string;
  readonly releaseId?: string;
  readonly sourceLockSha256: string;
  readonly baseUrl?: string;
  readonly schemeAliases?: Readonly<Record<string, string>>;
  readonly files: {
    readonly entities: LookupPackFileMeta;
    readonly identifiers: LookupPackFileMeta;
    readonly witness_decisions?: LookupPackFileMeta;
  };
}

export interface ResolvedCrossIdentifier {
  readonly source_system: string;
  readonly source_identifier: string;
  readonly is_primary: boolean;
  readonly label: string;
  readonly externalUrl: string | null;
  readonly congressionalTechUrl: string | null;
}

export interface ResolvedPackEntity {
  readonly entity_id: string;
  readonly entity_kind: string;
  readonly canonical_name: string;
  readonly kind_detail: string | null;
  readonly status: string | null;
  readonly resolution_status: string | null;
  readonly current_entity_id: string | null;
  readonly current_successor_entity_ids: readonly string[];
  readonly identifier_count: number;
  readonly identifiers: readonly ResolvedCrossIdentifier[];
}

export interface WitnessLobbyistDecision {
  readonly witness_key: string;
  readonly lda_lobbyist_id: string | null;
  readonly decision: string;
  readonly rule: string | null;
  readonly chamber: string | null;
  readonly disposition: string | null;
  readonly ruling: string | null;
}

export interface EntityLookupResult {
  readonly resolved: boolean;
  readonly sourceSystem: string;
  readonly sourceIdentifier: string;
  readonly asOf?: string;
  readonly sourceLockSha256?: string;
  readonly entities: readonly ResolvedPackEntity[];
  readonly witnessDecisions?: readonly WitnessLobbyistDecision[];
}

interface ParquetFileHandle {
  readonly file: unknown;
  readonly metadata: unknown;
}

interface CachedPack {
  readonly manifest: LookupPackManifest;
  readonly baseUrl: string;
  readonly handles: Map<string, Promise<ParquetFileHandle>>;
}

const packCache = new Map<string, Promise<CachedPack>>();

function resolveFileBaseUrl(manifestUrl: string, manifest: LookupPackManifest): string {
  if (manifest.baseUrl && manifest.baseUrl.trim()) {
    return manifest.baseUrl.endsWith('/') ? manifest.baseUrl : `${manifest.baseUrl}/`;
  }
  return new URL('./', manifestUrl).toString();
}

function parseSuccessorIds(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed.split(/[\s,|]+/).filter(Boolean);
}

function enrichIdentifier(source_system: string, source_identifier: string, is_primary: boolean): ResolvedCrossIdentifier {
  const spec = ENTITY_SCHEMES[source_system];
  const externalUrl = spec ? resolveExternalEntityUrl(spec, source_identifier) : null;
  const congressionalTechUrl =
    spec?.ctPath && source_identifier.trim()
      ? `${CONGRESSIONAL_TECH_ORIGIN}${spec.ctPath.replace('$1', encodeURIComponent(source_identifier.trim()))}`
      : null;
  return {
    source_system,
    source_identifier,
    is_primary,
    label: spec?.label ?? source_system,
    externalUrl,
    congressionalTechUrl,
  };
}

function parseEmbeddedIdentifiersTsv(raw: unknown): ResolvedCrossIdentifier[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [s = '', v = '', p = '0'] = line.split('\t');
      return enrichIdentifier(s, v, p === '1');
    })
    .filter((item) => item.source_system && item.source_identifier)
    .sort(
      (a, b) =>
        Number(b.is_primary) - Number(a.is_primary) ||
        a.source_system.localeCompare(b.source_system) ||
        a.source_identifier.localeCompare(b.source_identifier),
    )
    .slice(0, 25);
}

function parseEmbeddedIdentifiers(raw: unknown): ResolvedCrossIdentifier[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, 25)
      .map((entry) =>
        enrichIdentifier(
          String((entry as Record<string, unknown>)?.s ?? ''),
          String((entry as Record<string, unknown>)?.v ?? ''),
          Boolean((entry as Record<string, unknown>)?.p),
        ),
      )
      .filter((p) => p.source_system && p.source_identifier);
  } catch {
    return [];
  }
}

export function normalizePackScheme(system: string, manifest?: LookupPackManifest): string {
  const key = system.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const alias = manifest?.schemeAliases?.[key];
  return alias ?? key;
}

async function loadPack(manifestUrl: string, fetchImpl: typeof fetch = fetch): Promise<CachedPack> {
  const existing = packCache.get(manifestUrl);
  if (existing) return existing;
  const promise = (async (): Promise<CachedPack> => {
    const resp = await fetchImpl(manifestUrl);
    if (!resp.ok) {
      throw new Error(`SpicyEntities lookup pack manifest HTTP ${resp.status}`);
    }
    const manifest = (await resp.json()) as LookupPackManifest;
    if (manifest.format !== 'spicyentities-public-lookup-pack/1') {
      throw new Error(`Unsupported SpicyEntities lookup pack format: ${String(manifest.format)}`);
    }
    if (manifest.audience !== 'publishable') {
      throw new Error(`Refusing non-publishable lookup pack audience: ${String(manifest.audience)}`);
    }
    return {
      manifest,
      baseUrl: resolveFileBaseUrl(manifestUrl, manifest),
      handles: new Map(),
    };
  })().catch((err) => {
    packCache.delete(manifestUrl);
    throw err;
  });
  packCache.set(manifestUrl, promise);
  return promise;
}

async function openPackParquet(
  pack: CachedPack,
  meta: LookupPackFileMeta,
  fetchImpl?: typeof fetch,
): Promise<ParquetFileHandle> {
  const url = new URL(meta.path, pack.baseUrl).toString();
  const cached = pack.handles.get(url);
  if (cached) return cached;
  const promise = (async () => {
    const { asyncBufferFromUrl, parquetMetadataAsync } = await import('hyparquet');
    const file = await asyncBufferFromUrl({
      url,
      byteLength: meta.byteSize,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    const metadata = await parquetMetadataAsync(file);
    return { file, metadata };
  })().catch((err) => {
    pack.handles.delete(url);
    throw err;
  });
  pack.handles.set(url, promise);
  return promise;
}

export async function resolveEntityFromLookupPack(
  sourceSystem: string,
  sourceIdentifier: string,
  options?: {
    readonly manifestUrl?: string;
    readonly fetchImpl?: typeof fetch;
    readonly includeCrossIdentifiers?: boolean;
  },
): Promise<EntityLookupResult> {
  const manifestUrl = options?.manifestUrl ?? DEFAULT_SPICYENTITIES_PACK_URL;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const ident = sourceIdentifier.trim();
  const pack = await loadPack(manifestUrl, fetchImpl);
  const system = normalizePackScheme(sourceSystem, pack.manifest);
  if (!ident) {
    return { resolved: false, sourceSystem: system, sourceIdentifier: ident, entities: [] };
  }

  const [{ parquetReadObjects }, { compressors }] = await Promise.all([
    import('hyparquet'),
    import('hyparquet-compressors'),
  ]);

  let witnessDecisions: WitnessLobbyistDecision[] | undefined;
  if (system === 'ct_witness_appearance' && pack.manifest.files.witness_decisions) {
    const wHandle = await openPackParquet(pack, pack.manifest.files.witness_decisions, options?.fetchImpl);
    const wRows = (await parquetReadObjects({
      file: wHandle.file as never,
      metadata: wHandle.metadata as never,
      compressors,
      filter: { witness_key: { $eq: ident } },
    })) as Record<string, unknown>[];
    witnessDecisions = wRows.map((r) => ({
      witness_key: String(r.witness_key ?? ident),
      lda_lobbyist_id: r.lda_lobbyist_id != null ? String(r.lda_lobbyist_id) : null,
      decision: String(r.decision ?? ''),
      rule: r.rule != null ? String(r.rule) : null,
      chamber: r.chamber != null ? String(r.chamber) : null,
      disposition: r.disposition != null ? String(r.disposition) : null,
      ruling: r.ruling != null ? String(r.ruling) : null,
    }));
  }

  const idHandle = await openPackParquet(pack, pack.manifest.files.identifiers, options?.fetchImpl);
  const matchedIdRows = (await parquetReadObjects({
    file: idHandle.file as never,
    metadata: idHandle.metadata as never,
    compressors,
    filter: { source_system: { $eq: system }, source_identifier: { $eq: ident } },
  })) as Record<string, unknown>[];

  const entityIds = [...new Set(matchedIdRows.map((r) => String(r.entity_id ?? '')).filter(Boolean))].slice(0, 5);
  if (entityIds.length === 0) {
    return {
      resolved: Boolean(witnessDecisions && witnessDecisions.length > 0),
      sourceSystem: system,
      sourceIdentifier: ident,
      asOf: pack.manifest.asOf,
      sourceLockSha256: pack.manifest.sourceLockSha256,
      entities: [],
      ...(witnessDecisions ? { witnessDecisions } : {}),
    };
  }

  const entHandle = await openPackParquet(pack, pack.manifest.files.entities, options?.fetchImpl);
  const entities: ResolvedPackEntity[] = [];
  for (const eid of entityIds) {
    const entRows = (await parquetReadObjects({
      file: entHandle.file as never,
      metadata: entHandle.metadata as never,
      compressors,
      filter: { entity_id: { $eq: eid } },
    })) as Record<string, unknown>[];
    const row = entRows[0];
    if (!row) continue;

    let crossIds: ResolvedCrossIdentifier[] = [];
    if (options?.includeCrossIdentifiers !== false) {
      if (typeof row.identifiers_tsv === 'string') {
        crossIds = parseEmbeddedIdentifiersTsv(row.identifiers_tsv);
      } else if (typeof row.identifiers_json === 'string') {
        crossIds = parseEmbeddedIdentifiers(row.identifiers_json);
      } else {
        const peerRows = (await parquetReadObjects({
          file: idHandle.file as never,
          metadata: idHandle.metadata as never,
          compressors,
          filter: { entity_id: { $eq: eid } },
        })) as Record<string, unknown>[];
        crossIds = peerRows
          .slice(0, 25)
          .map((p) =>
            enrichIdentifier(
              String(p.source_system ?? ''),
              String(p.source_identifier ?? ''),
              Boolean(p.is_primary),
            ),
          )
          .filter((p) => p.source_system && p.source_identifier);
      }
    }

    entities.push({
      entity_id: String(row.entity_id),
      entity_kind: String(row.entity_kind ?? ''),
      canonical_name: String(row.canonical_name ?? row.entity_id),
      kind_detail: row.kind_detail != null ? String(row.kind_detail) : null,
      status: row.status != null ? String(row.status) : null,
      resolution_status: row.resolution_status != null ? String(row.resolution_status) : null,
      current_entity_id: row.current_entity_id != null ? String(row.current_entity_id) : null,
      current_successor_entity_ids: parseSuccessorIds(row.current_successor_entity_ids),
      identifier_count: Number(row.identifier_count ?? crossIds.length),
      identifiers: crossIds,
    });
  }

  return {
    resolved: entities.length > 0 || Boolean(witnessDecisions && witnessDecisions.length > 0),
    sourceSystem: system,
    sourceIdentifier: ident,
    asOf: pack.manifest.asOf,
    sourceLockSha256: pack.manifest.sourceLockSha256,
    entities,
    ...(witnessDecisions ? { witnessDecisions } : {}),
  };
}

export function clearLookupPackCache(): void {
  packCache.clear();
}
