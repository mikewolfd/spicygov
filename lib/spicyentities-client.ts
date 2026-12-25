/**
 * Hardened fail-closed browser client for SpicyEntities `publication.v2.json`,
 * ZSTD Parquet shards (via `hyparquet` + `hyparquet-compressors`),
 * 1-hop `entity_redirects`, `derivedTables.ultimate_controllers` (`α-ICON v1`),
 * CSR family shards, and static `power_diff` changelogs.
 */

import { parquetMetadataAsync, parquetReadObjects, type AsyncBuffer, type FileMetaData } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { exactParsers } from './exact-parquet';
import {
  buildCsrGraph,
  classifyRelationshipFamily,
  RELATIONSHIP_FAMILY_IDS,
  type CsrGraphIndex,
  type GraphNodeRow,
  type GraphTopologyRow,
  type RelationshipFamily,
} from './spicyentities-graph';

export const DEFAULT_PUBLICATION_URL = 'https://data.spicygov.ai/spicyentities/publication.v2.json';
export const DEFAULT_POWER_DIFF_INDEX_URL = 'https://data.spicygov.ai/spicyentities/power_diff/index.json';
export const DEFAULT_RAW_ARCHIVE_BASE = 'https://data.spicygov.ai/spicyregs/raw/';

export const MAX_PARQUET_BYTES = 20 * 1024 * 1024; // 20 MiB hard browser shard limit
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024; // 8 MiB hard JSON manifest/diff limit

export const ENTITY_ID_RE = /^(?:org|person|gov_unit|ref_org|ref_person):[A-Za-z0-9._-]{1,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._=-]{1,128}$/;

export const FORBIDDEN_INTERNAL_TABLES: ReadonlySet<string> = new Set([
  'identity_review_events',
  'identity-review-events',
  'ct_witness_appearances',
  'ct-witness-appearances',
  'review_queue',
  'review-queue',
  'bundle_identifier_claims',
  'bundle-identifier-claims',
  'relationship_mentions',
  'relationship-mentions',
  'entity_overrides',
  'entity-overrides',
  'entity_matches',
  'entity-matches',
  'ct_meetings',
  'ct-meetings',
  'witness_public_mint_admissions',
  'witness-public-mint-admissions',
  'entity_relationships',
  'entity-relationships',
  'identifier_attributes',
  'identifier-attributes',
  'acquisitions',
  'originals',
  'normalized_entity_names',
  'normalized-entity-names',
]);

export const FORBIDDEN_TABLE_PREFIXES: readonly string[] = ['quarantine'];

const VALID_CONTROL_STATUSES: ReadonlySet<ControlStatus> = new Set([
  'sole_majority',
  'blocking_minority_25',
  'cycle_solved_majority',
  'dispersed_or_cycle_unresolved',
]);

export class SpicyEntitiesClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpicyEntitiesClientError';
  }
}

export function isValidEntityId(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_ID_RE.test(value);
}

export function isTier2ReferenceId(entityId: string): boolean {
  return entityId.startsWith('ref_org:') || entityId.startsWith('ref_person:');
}

export function entityKindFromId(entityId: string): 'organization' | 'person' | 'government_unit' {
  if (entityId.startsWith('gov_unit:')) return 'government_unit';
  if (entityId.startsWith('person:') || entityId.startsWith('ref_person:')) return 'person';
  return 'organization';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Rejects booleans, NaN, Infinity, floats, and negative values. */
export function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Rejects booleans, NaN, Infinity, floats, and non-positive values. */
export function isPosSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Rejects booleans, NaN, Infinity, and non-number types. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isForbiddenTableName(name: string): boolean {
  const low = name.trim().toLowerCase();
  const alt = low.replace(/-/g, '_');
  if (FORBIDDEN_INTERNAL_TABLES.has(low) || FORBIDDEN_INTERNAL_TABLES.has(alt)) return true;
  return FORBIDDEN_TABLE_PREFIXES.some(pref => low.startsWith(pref) || alt.startsWith(pref));
}

function validateRelativePath(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SpicyEntitiesClientError(`${label}: missing relative path`);
  }
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || raw.endsWith('/')) {
    throw new SpicyEntitiesClientError(`${label}: unsafe relative path "${raw}"`);
  }
  const segments = raw.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
      throw new SpicyEntitiesClientError(`${label}: invalid path segment "${seg}"`);
    }
  }
  return raw;
}

function isAllowedProtocol(url: URL, allowLocalHttp: boolean): boolean {
  if (url.protocol === 'https:') return true;
  if (allowLocalHttp && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) {
    return true;
  }
  return false;
}

export function assertSameOriginUrl(
  urlStr: unknown,
  expectedOrigin: string,
  label: string,
  allowLocalHttp = false,
): string {
  if (typeof urlStr !== 'string' || !urlStr.trim()) {
    throw new SpicyEntitiesClientError(`${label}: missing URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new SpicyEntitiesClientError(`${label}: malformed URL "${urlStr}"`);
  }
  if (!isAllowedProtocol(parsed, allowLocalHttp)) {
    throw new SpicyEntitiesClientError(`${label}: URL must use HTTPS (${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new SpicyEntitiesClientError(`${label}: credentials in URL are forbidden`);
  }
  if (parsed.origin !== expectedOrigin) {
    throw new SpicyEntitiesClientError(
      `${label}: cross-origin URL refused (got ${parsed.origin}, expected ${expectedOrigin})`,
    );
  }
  return parsed.href;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export interface FetchStrictOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  maxBytes: number;
  expectedOrigin: string;
  expectedSha256?: string;
  allowLocalHttp?: boolean;
  label?: string;
}

/**
 * Fetch bytes fail-closed with `redirect: 'error'`, same-origin verification,
 * streaming byte ceiling, and optional exact SHA-256 digest verification.
 */
export async function fetchStrictBytes(
  url: string,
  options: FetchStrictOptions,
): Promise<Uint8Array> {
  const label = options.label ?? url;
  const allowLocalHttp = options.allowLocalHttp ?? false;
  const safeUrl = assertSameOriginUrl(url, options.expectedOrigin, label, allowLocalHttp);
  if (!isPosSafeInt(options.maxBytes)) {
    throw new SpicyEntitiesClientError(`${label}: invalid maxBytes`);
  }
  options.signal?.throwIfAborted();

  const fetchFn = options.fetchImpl ?? fetch;
  const response = await fetchFn(safeUrl, {
    method: 'GET',
    redirect: 'error',
    signal: options.signal,
  });

  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {});
    throw new SpicyEntitiesClientError(`${label}: HTTP redirects are refused fail-closed`);
  }
  if (response.url) {
    try {
      assertSameOriginUrl(response.url, options.expectedOrigin, `${label} response.url`, allowLocalHttp);
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      throw error;
    }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new SpicyEntitiesClientError(`${label}: HTTP ${response.status}`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    if (!/^\d+$/.test(contentLengthHeader.trim())) {
      await response.body?.cancel().catch(() => {});
      throw new SpicyEntitiesClientError(`${label}: malformed Content-Length header`);
    }
    const declared = Number(contentLengthHeader.trim());
    if (!Number.isSafeInteger(declared) || declared > options.maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new SpicyEntitiesClientError(
        `${label}: payload (${declared} bytes) exceeds limit (${options.maxBytes} bytes)`,
      );
    }
  }

  let bytes: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel().catch(() => {});
        throw new SpicyEntitiesClientError(
          `${label}: response exceeded ${options.maxBytes} byte limit while streaming`,
        );
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > options.maxBytes) {
      throw new SpicyEntitiesClientError(
        `${label}: response (${ab.byteLength} bytes) exceeds ${options.maxBytes} byte limit`,
      );
    }
    bytes = new Uint8Array(ab);
  }

  if (options.expectedSha256) {
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== options.expectedSha256) {
      throw new SpicyEntitiesClientError(
        `${label}: SHA-256 mismatch (expected ${options.expectedSha256}, got ${actualSha})`,
      );
    }
  }

  return bytes;
}

export async function fetchStrictJson(
  url: string,
  options: FetchStrictOptions,
): Promise<unknown> {
  const bytes = await fetchStrictBytes(url, options);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new SpicyEntitiesClientError(
      `${options.label ?? url}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

export interface PublicationArtifactPin {
  path: string;
  url: string;
  sha256: string;
  bytes: number;
  rows: number;
}

export interface PublicationPartPin extends PublicationArtifactPin {
  partId: string;
  partitionValues: Record<string, string>;
}

export interface PublicationTablePin {
  tableName: string;
  audience: 'publishable';
  rows: number;
  bytes: number;
  partitionKeys: string[];
  parts: PublicationPartPin[];
}

export interface FamilyCsrShardPin {
  family: RelationshipFamily;
  topology: PublicationArtifactPin;
  nodes?: PublicationArtifactPin;
}

export interface ActiveCsrArtifactsPin {
  audience: 'publishable';
  topology: PublicationArtifactPin;
  nodes: PublicationArtifactPin;
}

export interface PublicationGraphArtifacts {
  audience: 'publishable';
  topology: PublicationArtifactPin;
  nodes: PublicationArtifactPin;
  active?: ActiveCsrArtifactsPin;
  familyShards: Partial<Record<RelationshipFamily, FamilyCsrShardPin>>;
}

export interface DerivedUltimateControllersPin extends PublicationArtifactPin {
  assertionBasis: 'derived';
  methodVersion: string;
}

export interface PublicationDerivedTables {
  audience: 'publishable';
  ultimate_controllers?: DerivedUltimateControllersPin;
}

export interface PublicationPowerDiffPointer {
  audience: 'publishable';
  indexUrl?: string;
  latestUrl?: string;
  latestSha256?: string;
  latestBytes?: number;
}

export interface PublicationV2Manifest {
  schemaVersion: 'spicyentities.publication.v2';
  releaseId: string;
  lockSha256: string;
  publishedAt: string;
  origin: string;
  baseUrl: string;
  statutoryNotice: string;
  privacyAudit: { passed: true; [key: string]: unknown };
  tables: Record<string, PublicationTablePin>;
  searchEntities?: PublicationTablePin;
  graphArtifacts?: PublicationGraphArtifacts;
  derivedTables?: PublicationDerivedTables;
  powerDiff?: PublicationPowerDiffPointer;
}

function parseArtifactPin(
  raw: unknown,
  label: string,
  baseUrl: string,
  expectedOrigin: string,
  allowLocalHttp: boolean,
): PublicationArtifactPin {
  if (!isPlainObject(raw)) {
    throw new SpicyEntitiesClientError(`${label}: expected artifact object`);
  }
  const path = validateRelativePath(raw.path, `${label}.path`);
  const sha = raw.sha256;
  if (typeof sha !== 'string' || !HEX64_RE.test(sha)) {
    throw new SpicyEntitiesClientError(`${label}: invalid sha256`);
  }
  if (!isPosSafeInt(raw.bytes)) {
    throw new SpicyEntitiesClientError(`${label}: invalid byte count (${String(raw.bytes)})`);
  }
  if (!isNonNegSafeInt(raw.rows)) {
    throw new SpicyEntitiesClientError(`${label}: invalid row count (${String(raw.rows)})`);
  }
  const resolvedUrl =
    raw.url !== undefined
      ? assertSameOriginUrl(raw.url, expectedOrigin, `${label}.url`, allowLocalHttp)
      : assertSameOriginUrl(`${baseUrl.replace(/\/+$/, '')}/${path}`, expectedOrigin, `${label}.url`, allowLocalHttp);

  return {
    path,
    url: resolvedUrl,
    sha256: sha,
    bytes: raw.bytes,
    rows: raw.rows,
  };
}

function parseTablePin(
  tableName: string,
  raw: unknown,
  baseUrl: string,
  expectedOrigin: string,
  allowLocalHttp: boolean,
): PublicationTablePin {
  if (!isPlainObject(raw)) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: expected object`);
  }
  if (raw.audience !== 'publishable') {
    throw new SpicyEntitiesClientError(
      `Fail-closed privacy refusal: table "${tableName}" has audience=${String(raw.audience)}`,
    );
  }
  if (!isNonNegSafeInt(raw.rows)) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: invalid rows (${String(raw.rows)})`);
  }
  if (!isPosSafeInt(raw.bytes)) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: invalid bytes (${String(raw.bytes)})`);
  }

  const rawPartitionKeys = raw.partitionKeys ?? [];
  if (!Array.isArray(rawPartitionKeys) || !rawPartitionKeys.every(k => typeof k === 'string')) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: partitionKeys must be an array of strings`);
  }
  const partitionKeys = [...rawPartitionKeys];
  if (new Set(partitionKeys).size !== partitionKeys.length) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: duplicate key in partitionKeys`);
  }

  if (!Array.isArray(raw.parts) || raw.parts.length === 0) {
    throw new SpicyEntitiesClientError(`tables.${tableName}: must declare non-empty parts[]`);
  }

  const seenPartIds = new Set<string>();
  const seenPaths = new Set<string>();
  const parts: PublicationPartPin[] = [];
  let sumRows = 0;
  let sumBytes = 0;

  for (let i = 0; i < raw.parts.length; i++) {
    const rawPart = raw.parts[i];
    if (!isPlainObject(rawPart)) {
      throw new SpicyEntitiesClientError(`tables.${tableName}.parts[${i}]: expected object`);
    }
    const partId = rawPart.partId;
    if (typeof partId !== 'string' || !partId.trim()) {
      throw new SpicyEntitiesClientError(`tables.${tableName}.parts[${i}]: missing partId`);
    }
    if (seenPartIds.has(partId)) {
      throw new SpicyEntitiesClientError(`tables.${tableName}: duplicate partId "${partId}"`);
    }
    seenPartIds.add(partId);

    const pin = parseArtifactPin(rawPart, `tables.${tableName}.parts[${i}]`, baseUrl, expectedOrigin, allowLocalHttp);
    if (seenPaths.has(pin.path)) {
      throw new SpicyEntitiesClientError(`tables.${tableName}: duplicate part path "${pin.path}"`);
    }
    seenPaths.add(pin.path);

    const rawPvals = rawPart.partitionValues ?? {};
    if (!isPlainObject(rawPvals)) {
      throw new SpicyEntitiesClientError(`tables.${tableName}.parts[${i}]: partitionValues must be an object`);
    }
    const partitionValues: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawPvals)) {
      partitionValues[k] = String(v);
    }
    if (partitionKeys.length > 0) {
      const keys = Object.keys(partitionValues);
      if (keys.length !== partitionKeys.length || !partitionKeys.every(k => Object.hasOwn(partitionValues, k))) {
        throw new SpicyEntitiesClientError(
          `tables.${tableName}.parts[${i}]: partitionValues keys do not match partitionKeys`,
        );
      }
    }

    sumRows += pin.rows;
    sumBytes += pin.bytes;
    parts.push({ ...pin, partId, partitionValues });
  }

  if (sumRows !== raw.rows) {
    throw new SpicyEntitiesClientError(
      `tables.${tableName}: part row sum (${sumRows}) !== table rows (${raw.rows})`,
    );
  }
  if (sumBytes !== raw.bytes) {
    throw new SpicyEntitiesClientError(
      `tables.${tableName}: part byte sum (${sumBytes}) !== table bytes (${raw.bytes})`,
    );
  }

  return {
    tableName,
    audience: 'publishable',
    rows: raw.rows,
    bytes: raw.bytes,
    partitionKeys,
    parts,
  };
}

/**
 * Parse and fail-closed validate a `spicyentities.publication.v2` manifest.
 */
export function parsePublicationV2(
  raw: unknown,
  manifestUrl: string,
  options: { allowLocalHttp?: boolean } = {},
): PublicationV2Manifest {
  const allowLocalHttp = options.allowLocalHttp ?? false;
  let parsedManifestUrl: URL;
  try {
    parsedManifestUrl = new URL(manifestUrl);
  } catch {
    throw new SpicyEntitiesClientError(`Invalid manifest URL: "${manifestUrl}"`);
  }
  if (!isAllowedProtocol(parsedManifestUrl, allowLocalHttp)) {
    throw new SpicyEntitiesClientError(`Manifest URL must use HTTPS (${parsedManifestUrl.protocol})`);
  }
  const origin = parsedManifestUrl.origin;

  if (!isPlainObject(raw)) {
    throw new SpicyEntitiesClientError('publication.v2.json must be a JSON object');
  }
  if (raw.schemaVersion !== 'spicyentities.publication.v2') {
    throw new SpicyEntitiesClientError(
      `Unsupported schemaVersion "${String(raw.schemaVersion)}"; expected "spicyentities.publication.v2"`,
    );
  }
  if (!isPlainObject(raw.privacyAudit) || raw.privacyAudit.passed !== true) {
    throw new SpicyEntitiesClientError(
      'Fail-closed privacy refusal: publication.v2.json requires privacyAudit.passed === true',
    );
  }
  if (typeof raw.releaseId !== 'string' || !raw.releaseId.trim()) {
    throw new SpicyEntitiesClientError('publication.v2.json missing valid releaseId');
  }
  if (typeof raw.lockSha256 !== 'string' || !HEX64_RE.test(raw.lockSha256)) {
    throw new SpicyEntitiesClientError('publication.v2.json has invalid lockSha256');
  }
  if (typeof raw.publishedAt !== 'string' || !raw.publishedAt.trim()) {
    throw new SpicyEntitiesClientError('publication.v2.json missing valid publishedAt');
  }

  const defaultBase = new URL('./', parsedManifestUrl).href.replace(/\/+$/, '');
  const baseUrl =
    raw.baseUrl !== undefined
      ? assertSameOriginUrl(raw.baseUrl, origin, 'baseUrl', allowLocalHttp).replace(/\/+$/, '')
      : defaultBase;

  if (!isPlainObject(raw.tables) || Object.keys(raw.tables).length === 0) {
    throw new SpicyEntitiesClientError('publication.v2.json missing non-empty tables mapping');
  }

  const tables: Record<string, PublicationTablePin> = {};
  for (const [name, entry] of Object.entries(raw.tables)) {
    if (isForbiddenTableName(name)) {
      throw new SpicyEntitiesClientError(
        `Fail-closed privacy refusal: forbidden internal table "${name}" in publication.v2.json`,
      );
    }
    tables[name] = parseTablePin(name, entry, baseUrl, origin, allowLocalHttp);
  }

  let searchEntities: PublicationTablePin | undefined;
  if (raw.searchEntities !== undefined) {
    searchEntities = parseTablePin('searchEntities', raw.searchEntities, baseUrl, origin, allowLocalHttp);
  }

  let graphArtifacts: PublicationGraphArtifacts | undefined;
  if (raw.graphArtifacts !== undefined) {
    if (!isPlainObject(raw.graphArtifacts)) {
      throw new SpicyEntitiesClientError('graphArtifacts must be an object');
    }
    if (raw.graphArtifacts.audience !== 'publishable') {
      throw new SpicyEntitiesClientError(
        `Fail-closed privacy refusal: graphArtifacts.audience=${String(raw.graphArtifacts.audience)}`,
      );
    }
    const topology = parseArtifactPin(
      raw.graphArtifacts.topology,
      'graphArtifacts.topology',
      baseUrl,
      origin,
      allowLocalHttp,
    );
    const nodes = parseArtifactPin(
      raw.graphArtifacts.nodes,
      'graphArtifacts.nodes',
      baseUrl,
      origin,
      allowLocalHttp,
    );

    let active: ActiveCsrArtifactsPin | undefined;
    if (raw.graphArtifacts.active !== undefined) {
      if (!isPlainObject(raw.graphArtifacts.active)) {
        throw new SpicyEntitiesClientError('graphArtifacts.active must be an object');
      }
      if (
        raw.graphArtifacts.active.audience !== undefined &&
        raw.graphArtifacts.active.audience !== 'publishable'
      ) {
        throw new SpicyEntitiesClientError(
          `Fail-closed privacy refusal: graphArtifacts.active.audience=${String(raw.graphArtifacts.active.audience)}`,
        );
      }
      const activeTopology = parseArtifactPin(
        raw.graphArtifacts.active.topology,
        'graphArtifacts.active.topology',
        baseUrl,
        origin,
        allowLocalHttp,
      );
      const activeNodes = parseArtifactPin(
        raw.graphArtifacts.active.nodes,
        'graphArtifacts.active.nodes',
        baseUrl,
        origin,
        allowLocalHttp,
      );
      active = {
        audience: 'publishable',
        topology: activeTopology,
        nodes: activeNodes,
      };
    }

    const familyShards: Partial<Record<RelationshipFamily, FamilyCsrShardPin>> = {};
    if (raw.graphArtifacts.familyShards !== undefined) {
      if (!isPlainObject(raw.graphArtifacts.familyShards)) {
        throw new SpicyEntitiesClientError('graphArtifacts.familyShards must be an object');
      }
      for (const [famKey, famRaw] of Object.entries(raw.graphArtifacts.familyShards)) {
        if (!RELATIONSHIP_FAMILY_IDS.has(famKey as RelationshipFamily)) {
          throw new SpicyEntitiesClientError(`Unknown relationship family shard "${famKey}"`);
        }
        const fam = famKey as RelationshipFamily;
        if (!isPlainObject(famRaw)) {
          throw new SpicyEntitiesClientError(`graphArtifacts.familyShards.${fam}: expected object`);
        }
        if (famRaw.audience !== undefined && famRaw.audience !== 'publishable') {
          throw new SpicyEntitiesClientError(
            `Fail-closed privacy refusal: familyShards.${fam}.audience=${String(famRaw.audience)}`,
          );
        }
        const topoPin =
          famRaw.topology !== undefined
            ? parseArtifactPin(famRaw.topology, `graphArtifacts.familyShards.${fam}.topology`, baseUrl, origin, allowLocalHttp)
            : parseArtifactPin(famRaw, `graphArtifacts.familyShards.${fam}`, baseUrl, origin, allowLocalHttp);
        const nodesPin =
          famRaw.nodes !== undefined
            ? parseArtifactPin(famRaw.nodes, `graphArtifacts.familyShards.${fam}.nodes`, baseUrl, origin, allowLocalHttp)
            : undefined;
        familyShards[fam] = { family: fam, topology: topoPin, nodes: nodesPin };
      }
    }

    graphArtifacts = {
      audience: 'publishable',
      topology,
      nodes,
      ...(active ? { active } : {}),
      familyShards,
    };
  }

  let derivedTables: PublicationDerivedTables | undefined;
  if (raw.derivedTables !== undefined) {
    if (!isPlainObject(raw.derivedTables)) {
      throw new SpicyEntitiesClientError('derivedTables must be an object');
    }
    if (raw.derivedTables.audience !== 'publishable') {
      throw new SpicyEntitiesClientError(
        `Fail-closed privacy refusal: derivedTables.audience=${String(raw.derivedTables.audience)}`,
      );
    }
    const allowedKeys = new Set(['audience', 'ultimate_controllers']);
    for (const key of Object.keys(raw.derivedTables)) {
      if (!allowedKeys.has(key)) {
        throw new SpicyEntitiesClientError(`Disallowed derivedTables key "${key}"`);
      }
    }
    let ultimate_controllers: DerivedUltimateControllersPin | undefined;
    if (raw.derivedTables.ultimate_controllers !== undefined) {
      const rawUc = raw.derivedTables.ultimate_controllers;
      if (!isPlainObject(rawUc)) {
        throw new SpicyEntitiesClientError('derivedTables.ultimate_controllers must be an object');
      }
      if (rawUc.assertionBasis !== 'derived') {
        throw new SpicyEntitiesClientError(
          `derivedTables.ultimate_controllers.assertionBasis must be "derived" (got ${String(rawUc.assertionBasis)})`,
        );
      }
      if (typeof rawUc.methodVersion !== 'string' || !rawUc.methodVersion.trim()) {
        throw new SpicyEntitiesClientError('derivedTables.ultimate_controllers missing methodVersion');
      }
      const pin = parseArtifactPin(
        rawUc,
        'derivedTables.ultimate_controllers',
        baseUrl,
        origin,
        allowLocalHttp,
      );
      ultimate_controllers = {
        ...pin,
        assertionBasis: 'derived',
        methodVersion: rawUc.methodVersion.trim(),
      };
    }
    derivedTables = {
      audience: 'publishable',
      ultimate_controllers,
    };
  }

  let powerDiff: PublicationPowerDiffPointer | undefined;
  if (raw.powerDiff !== undefined) {
    if (!isPlainObject(raw.powerDiff)) {
      throw new SpicyEntitiesClientError('powerDiff must be an object');
    }
    if (raw.powerDiff.audience !== undefined && raw.powerDiff.audience !== 'publishable') {
      throw new SpicyEntitiesClientError(
        `Fail-closed privacy refusal: powerDiff.audience=${String(raw.powerDiff.audience)}`,
      );
    }
    let indexUrl: string | undefined;
    if (isPlainObject(raw.powerDiff.index)) {
      const p = raw.powerDiff.index.path ? validateRelativePath(raw.powerDiff.index.path, 'powerDiff.index.path') : undefined;
      indexUrl =
        raw.powerDiff.index.url !== undefined
          ? assertSameOriginUrl(raw.powerDiff.index.url, origin, 'powerDiff.index.url', allowLocalHttp)
          : p
            ? assertSameOriginUrl(`${baseUrl}/${p}`, origin, 'powerDiff.index.url', allowLocalHttp)
            : undefined;
    } else if (typeof raw.powerDiff.indexUrl === 'string') {
      indexUrl = assertSameOriginUrl(raw.powerDiff.indexUrl, origin, 'powerDiff.indexUrl', allowLocalHttp);
    }

    let latestUrl: string | undefined;
    let latestSha256: string | undefined;
    let latestBytes: number | undefined;
    if (isPlainObject(raw.powerDiff.latest)) {
      const p = raw.powerDiff.latest.path ? validateRelativePath(raw.powerDiff.latest.path, 'powerDiff.latest.path') : undefined;
      latestUrl =
        raw.powerDiff.latest.url !== undefined
          ? assertSameOriginUrl(raw.powerDiff.latest.url, origin, 'powerDiff.latest.url', allowLocalHttp)
          : p
            ? assertSameOriginUrl(`${baseUrl}/${p}`, origin, 'powerDiff.latest.url', allowLocalHttp)
            : undefined;
      if (raw.powerDiff.latest.sha256 !== undefined) {
        if (typeof raw.powerDiff.latest.sha256 !== 'string' || !HEX64_RE.test(raw.powerDiff.latest.sha256)) {
          throw new SpicyEntitiesClientError('powerDiff.latest.sha256 is invalid');
        }
        latestSha256 = raw.powerDiff.latest.sha256;
      }
      if (raw.powerDiff.latest.bytes !== undefined) {
        if (!isPosSafeInt(raw.powerDiff.latest.bytes) || raw.powerDiff.latest.bytes > MAX_MANIFEST_BYTES) {
          throw new SpicyEntitiesClientError('powerDiff.latest.bytes is invalid or exceeds limit');
        }
        latestBytes = raw.powerDiff.latest.bytes;
      }
    }
    powerDiff = { audience: 'publishable', indexUrl, latestUrl, latestSha256, latestBytes };
  }

  return {
    schemaVersion: 'spicyentities.publication.v2',
    releaseId: raw.releaseId.trim(),
    lockSha256: raw.lockSha256,
    publishedAt: raw.publishedAt.trim(),
    origin,
    baseUrl,
    statutoryNotice:
      typeof raw.statutoryNotice === 'string' && raw.statutoryNotice.trim()
        ? raw.statutoryNotice.trim()
        : 'Public publishable SpicyEntities release. Excludes private individuals, campaign contribution edges, and financial disclosures.',
    privacyAudit: raw.privacyAudit as { passed: true; [key: string]: unknown },
    tables,
    searchEntities,
    graphArtifacts,
    derivedTables,
    powerDiff,
  };
}

export interface ClientRequestOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  allowLocalHttp?: boolean;
  maxParquetBytes?: number;
}

export async function fetchPublicationV2(
  manifestUrl = DEFAULT_PUBLICATION_URL,
  options: ClientRequestOptions = {},
): Promise<PublicationV2Manifest> {
  const allowLocalHttp = options.allowLocalHttp ?? false;
  let parsed: URL;
  try {
    parsed = new URL(manifestUrl);
  } catch {
    throw new SpicyEntitiesClientError(`Invalid publication URL: "${manifestUrl}"`);
  }
  const raw = await fetchStrictJson(manifestUrl, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    maxBytes: MAX_MANIFEST_BYTES,
    expectedOrigin: parsed.origin,
    allowLocalHttp,
    label: 'publication.v2.json',
  });
  return parsePublicationV2(raw, manifestUrl, { allowLocalHttp });
}

export interface DecodedParquetResult {
  metadata: FileMetaData;
  keyValueMetadata: Record<string, string>;
  rows: Record<string, unknown>[];
}

/**
 * Decode a Parquet `ArrayBuffer` or `Uint8Array` directly via `hyparquet` + `hyparquet-compressors` (ZSTD).
 */
function intersectSchemaColumns(metadata: FileMetaData, requested?: string[]): string[] | undefined {
  if (!requested || requested.length === 0) return undefined;
  const schemaCols = new Set(metadata.schema.map(s => s.name));
  const filtered = requested.filter(c => schemaCols.has(c));
  return filtered.length > 0 ? filtered : undefined;
}

export async function decodeParquetBuffer(
  input: ArrayBuffer | Uint8Array,
  options: { columns?: string[]; expectedRows?: number } = {},
): Promise<DecodedParquetResult> {
  const buffer =
    input instanceof ArrayBuffer
      ? input
      : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;

  const metadata = await parquetMetadataAsync(buffer, { geoparquet: false });
  const numRows = Number(metadata.num_rows);
  if (!Number.isSafeInteger(numRows) || numRows < 0) {
    throw new SpicyEntitiesClientError('Invalid Parquet num_rows in file metadata');
  }
  if (options.expectedRows !== undefined && numRows !== options.expectedRows) {
    throw new SpicyEntitiesClientError(
      `Parquet row count mismatch (expected ${options.expectedRows}, footer reported ${numRows})`,
    );
  }

  const keyValueMetadata: Record<string, string> = {};
  for (const kv of metadata.key_value_metadata ?? []) {
    if (kv && typeof kv.key === 'string' && typeof kv.value === 'string') {
      keyValueMetadata[kv.key] = kv.value;
    }
  }

  const resolvedColumns = intersectSchemaColumns(metadata, options.columns);
  const rows =
    numRows === 0
      ? []
      : ((await parquetReadObjects({
          file: buffer,
          metadata,
          compressors,
          parsers: exactParsers,
          columns: resolvedColumns,
          geoparquet: false,
        })) as Record<string, unknown>[]);

  return { metadata, keyValueMetadata, rows };
}

/**
 * Fetch, verify (same-origin, no-redirect, `<= MAX_PARQUET_BYTES`, exact bytes + SHA-256 + row count),
 * and decode a pinned ZSTD Parquet artifact via `hyparquet`.
 */
export async function readVerifiedParquet(
  artifact: PublicationArtifactPin,
  expectedOrigin: string,
  options: ClientRequestOptions & { columns?: string[]; label?: string } = {},
): Promise<DecodedParquetResult> {
  const maxBytes = Math.min(options.maxParquetBytes ?? MAX_PARQUET_BYTES, MAX_PARQUET_BYTES);
  const label = options.label ?? artifact.path;
  if (artifact.bytes > maxBytes) {
    throw new SpicyEntitiesClientError(
      `${label}: shard (${(artifact.bytes / (1024 * 1024)).toFixed(1)} MiB) exceeds browser limit (${(maxBytes / (1024 * 1024)).toFixed(1)} MiB)`,
    );
  }
  const bytes = await fetchStrictBytes(artifact.url, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    maxBytes,
    expectedOrigin,
    expectedSha256: artifact.sha256,
    allowLocalHttp: options.allowLocalHttp,
    label,
  });
  if (bytes.byteLength !== artifact.bytes) {
    throw new SpicyEntitiesClientError(
      `${label}: byte length mismatch (expected ${artifact.bytes}, got ${bytes.byteLength})`,
    );
  }
  return decodeParquetBuffer(bytes, {
    columns: options.columns,
    expectedRows: artifact.rows,
  });
}

export interface DecodedBoundedParquetResult extends DecodedParquetResult {
  bytesRead: number;
}

export interface BoundedRangeReadOptions extends ClientRequestOptions {
  columns?: string[];
  label?: string;
  rowStart?: number;
  rowEnd?: number;
  maxRangeBudgetBytes?: number;
}

async function readBoundedResponseBody(
  response: Response,
  expectedLength: number,
  label: string,
): Promise<ArrayBuffer> {
  const clHeader = response.headers.get('content-length');
  if (clHeader !== null) {
    if (!/^\d+$/.test(clHeader.trim())) {
      await response.body?.cancel().catch(() => {});
      throw new SpicyEntitiesClientError(`${label}: malformed Content-Length header`);
    }
    const declared = Number(clHeader.trim());
    if (!Number.isSafeInteger(declared) || declared !== expectedLength) {
      await response.body?.cancel().catch(() => {});
      throw new SpicyEntitiesClientError(
        `${label}: Content-Length (${declared}) !== expected (${expectedLength})`,
      );
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > expectedLength) {
        await reader.cancel().catch(() => {});
        throw new SpicyEntitiesClientError(
          `${label}: streamed response exceeded expected ${expectedLength} bytes`,
        );
      }
      chunks.push(value);
    }
    if (total !== expectedLength) {
      throw new SpicyEntitiesClientError(
        `${label}: payload length (${total}) !== expected (${expectedLength})`,
      );
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out.buffer;
  }

  const ab = await response.arrayBuffer();
  if (ab.byteLength !== expectedLength) {
    throw new SpicyEntitiesClientError(
      `${label}: payload length (${ab.byteLength}) !== expected (${expectedLength})`,
    );
  }
  return ab;
}

/**
 * Create a fail-closed HTTP Byte-Range `AsyncBuffer` for `hyparquet` over a pinned Parquet artifact
 * that exceeds the 20 MiB full-file browser cap (e.g. sharded `search_entities` or `graph_nodes`).
 * Enforces same-origin, `redirect: 'error'`, single-range `<= MAX_PARQUET_BYTES`, synchronous
 * reservation against a cumulative byte budget ceiling, streaming body cap, and exact
 * `Content-Range` total length matching `artifact.bytes`.
 */
export function createBoundedRangeAsyncBuffer(
  artifact: PublicationArtifactPin,
  expectedOrigin: string,
  options: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    allowLocalHttp?: boolean;
    maxRangeBudgetBytes?: number;
    label?: string;
  } = {},
): AsyncBuffer & { readonly bytesRead: number } {
  const label = options.label ?? artifact.path;
  const allowLocalHttp = options.allowLocalHttp ?? false;
  const safeUrl = assertSameOriginUrl(artifact.url, expectedOrigin, label, allowLocalHttp);
  const fetchFn = options.fetchImpl ?? fetch;
  const maxBudget = Math.max(
    64 * 1024,
    Math.min(options.maxRangeBudgetBytes ?? 8 * 1024 * 1024, MAX_PARQUET_BYTES),
  );
  let bytesReserved = 0;
  let bytesRead = 0;

  return {
    byteLength: artifact.bytes,
    get bytesRead() {
      return bytesRead;
    },
    async slice(start: number, end?: number): Promise<ArrayBuffer> {
      options.signal?.throwIfAborted();
      const clampedStart = Math.max(0, Math.trunc(start));
      const clampedEnd = Math.min(artifact.bytes, end === undefined ? artifact.bytes : Math.trunc(end));
      if (clampedEnd <= clampedStart) return new ArrayBuffer(0);
      const span = clampedEnd - clampedStart;
      if (span > MAX_PARQUET_BYTES) {
        throw new SpicyEntitiesClientError(
          `${label}: single byte-range request (${span} bytes) exceeds 20 MiB ceiling`,
        );
      }
      if (bytesReserved + span > maxBudget) {
        throw new SpicyEntitiesClientError(
          `${label}: cumulative byte-range budget (${(maxBudget / (1024 * 1024)).toFixed(1)} MiB) exceeded`,
        );
      }

      // Reserve synchronously before awaiting so parallel hyparquet slice() calls cannot race past maxBudget.
      let reservedForCall = span;
      bytesReserved += span;

      try {
        const response = await fetchFn(safeUrl, {
          method: 'GET',
          redirect: 'error',
          signal: options.signal,
          headers: {
            Range: `bytes=${clampedStart}-${clampedEnd - 1}`,
          },
        });

        if (response.redirected || (response.status >= 300 && response.status < 400)) {
          await response.body?.cancel().catch(() => {});
          throw new SpicyEntitiesClientError(`${label}: HTTP redirects are refused fail-closed`);
        }
        if (response.url) {
          try {
            assertSameOriginUrl(response.url, expectedOrigin, `${label} response.url`, allowLocalHttp);
          } catch (error) {
            await response.body?.cancel().catch(() => {});
            throw error;
          }
        }
        if (response.status === 206) {
          const cr = response.headers.get('content-range') ?? '';
          const crMatch = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(cr.trim());
          if (!crMatch) {
            await response.body?.cancel().catch(() => {});
            throw new SpicyEntitiesClientError(`${label}: malformed Content-Range header "${cr}"`);
          }
          const rStart = Number(crMatch[1]);
          const rEnd = Number(crMatch[2]);
          const rTotal = Number(crMatch[3]);
          if (rStart !== clampedStart || rEnd !== clampedEnd - 1 || rTotal !== artifact.bytes) {
            await response.body?.cancel().catch(() => {});
            throw new SpicyEntitiesClientError(
              `${label}: Content-Range "${cr}" disagreed with pinned bytes (${clampedStart}-${clampedEnd - 1}/${artifact.bytes})`,
            );
          }
          const ab = await readBoundedResponseBody(response, span, label);
          bytesRead += ab.byteLength;
          return ab;
        }

        if (response.status === 200) {
          // Only accept full 200 fallback when the entire object fits inside the remaining reserved budget.
          const extraNeeded = artifact.bytes - reservedForCall;
          if (extraNeeded > 0) {
            if (bytesReserved + extraNeeded > maxBudget) {
              await response.body?.cancel().catch(() => {});
              throw new SpicyEntitiesClientError(
                `${label}: server returned 200 instead of 206 Range for oversized shard`,
              );
            }
            bytesReserved += extraNeeded;
            reservedForCall += extraNeeded;
          }
          const ab = await readBoundedResponseBody(response, artifact.bytes, label);
          bytesRead += ab.byteLength;
          return ab.slice(clampedStart, clampedEnd);
        }

        await response.body?.cancel().catch(() => {});
        throw new SpicyEntitiesClientError(`${label}: HTTP ${response.status} on Range request`);
      } catch (error) {
        bytesReserved = Math.max(bytesRead, bytesReserved - reservedForCall);
        throw error;
      }
    },
  };
}

/**
 * Read a bounded slice of rows from an oversized Parquet shard using HTTP Range requests
 * via `hyparquet` without downloading the entire file.
 */
export async function readBoundedParquetRows(
  artifact: PublicationArtifactPin,
  expectedOrigin: string,
  options: BoundedRangeReadOptions = {},
): Promise<DecodedBoundedParquetResult> {
  const asyncBuf = createBoundedRangeAsyncBuffer(artifact, expectedOrigin, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    allowLocalHttp: options.allowLocalHttp,
    maxRangeBudgetBytes: options.maxRangeBudgetBytes,
    label: options.label,
  });
  const metadata = await parquetMetadataAsync(asyncBuf, { geoparquet: false });
  const numRows = Number(metadata.num_rows);
  if (!Number.isSafeInteger(numRows) || numRows < 0) {
    throw new SpicyEntitiesClientError('Invalid Parquet num_rows in file metadata');
  }
  if (numRows !== artifact.rows) {
    throw new SpicyEntitiesClientError(
      `Parquet row count mismatch (expected ${artifact.rows}, footer reported ${numRows})`,
    );
  }
  const keyValueMetadata: Record<string, string> = {};
  for (const kv of metadata.key_value_metadata ?? []) {
    if (kv && typeof kv.key === 'string' && typeof kv.value === 'string') {
      keyValueMetadata[kv.key] = kv.value;
    }
  }
  if (numRows === 0) {
    return { metadata, keyValueMetadata, rows: [], bytesRead: asyncBuf.bytesRead };
  }
  const rowStart = Math.max(0, Math.trunc(options.rowStart ?? 0));
  const rowEnd = Math.min(numRows, Math.trunc(options.rowEnd ?? Math.min(numRows, rowStart + 5000)));
  if (rowEnd <= rowStart) {
    return { metadata, keyValueMetadata, rows: [], bytesRead: asyncBuf.bytesRead };
  }
  const resolvedColumns = intersectSchemaColumns(metadata, options.columns);
  const rows = (await parquetReadObjects({
    file: asyncBuf,
    metadata,
    compressors,
    parsers: exactParsers,
    columns: resolvedColumns,
    rowStart,
    rowEnd,
    geoparquet: false,
  })) as Record<string, unknown>[];
  return { metadata, keyValueMetadata, rows, bytesRead: asyncBuf.bytesRead };
}

// ── Evidence Locators & Filing Receipts ─────────────────────────────────────

export interface EvidenceReceipt {
  rawLocator: string;
  sourceTag: string;
  label: string;
  href?: string;
  assertedBy?: string | null;
  episodeOrdinal?: number | null;
  validFrom?: string | null;
  validThrough?: string | null;
  endKind?: string | null;
  datePrecision?: string | null;
  dateBasis?: string | null;
  observedAt?: string | null;
}

const ARCHIVE_KEY_RE = /^(?:objects|acquisitions|raw)\/[A-Za-z0-9._/-]+$/;

/**
 * Parse a verbatim `relationship_episodes.evidence_locator` string into a structured
 * primary-source receipt with a safe HTTPS link (official publisher URL or public archive mirror).
 * Never emits `javascript:`, `file:`, or private filesystem paths.
 */
export function parseEvidenceLocator(
  rawLocator: string,
  archiveBase = DEFAULT_RAW_ARCHIVE_BASE,
): EvidenceReceipt {
  const trimmed = rawLocator.trim();
  if (!trimmed) {
    return { rawLocator: '', sourceTag: 'Filing', label: 'Empty locator' };
  }

  // Direct HTTPS URL locator
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' && !u.username && !u.password) {
        const host = u.hostname.replace(/^www\./, '');
        return {
          rawLocator: trimmed,
          sourceTag: host.toUpperCase().split('.')[0] || 'HTTPS',
          label: `${host}${u.pathname}${u.search ? '…' : ''}`,
          href: u.href,
        };
      }
    } catch {
      // Fall through to non-link receipt
    }
  }

  // Known archive mirror relative key (e.g. `objects/sha256/...`)
  if (ARCHIVE_KEY_RE.test(trimmed) && !trimmed.includes('..')) {
    const cleanBase = archiveBase.endsWith('/') ? archiveBase : `${archiveBase}/`;
    return {
      rawLocator: trimmed,
      sourceTag: 'Archive',
      label: trimmed,
      href: `${cleanBase}${trimmed.replace(/^raw\//, '')}`,
    };
  }

  // Structured publisher locators (e.g., `lda:...`, `fara:...`, `sec:...`, `gleif:...`, `cms:...`, `ofac:...`, `sam:...`)
  const prefixMatch = /^([a-z0-9_-]{2,24})[:/|](.+)$/i.exec(trimmed);
  if (prefixMatch) {
    const prefix = prefixMatch[1].toLowerCase();
    const rest = prefixMatch[2].trim();
    if (prefix === 'sec' || prefix === 'edgar') {
      const accession = /\b(\d{10}-\d{2}-\d{6})\b/.exec(rest)?.[1];
      return {
        rawLocator: trimmed,
        sourceTag: 'SEC EDGAR',
        label: rest,
        href: accession
          ? `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(accession)}`
          : 'https://www.sec.gov/edgar/searchedgar/companysearch',
      };
    }
    if (prefix === 'lda') {
      const uuid = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(rest)?.[1];
      return {
        rawLocator: trimmed,
        sourceTag: 'Senate LDA',
        label: rest,
        href: uuid
          ? `https://lda.senate.gov/filings/public/filing/${uuid}/print/`
          : 'https://lda.senate.gov/system/public/',
      };
    }
    if (prefix === 'fara') {
      return {
        rawLocator: trimmed,
        sourceTag: 'DOJ FARA',
        label: rest,
        href: 'https://efile.fara.gov/ords/fara/f?p=1381:1',
      };
    }
    if (prefix === 'gleif' || prefix === 'lei') {
      const lei = /\b([A-Z0-9]{20})\b/.exec(rest)?.[1];
      return {
        rawLocator: trimmed,
        sourceTag: 'GLEIF',
        label: rest,
        href: lei ? `https://search.gleif.org/#/record/${lei}` : 'https://search.gleif.org/',
      };
    }
    if (prefix === 'cms' || prefix === 'pecos') {
      return {
        rawLocator: trimmed,
        sourceTag: 'CMS',
        label: rest,
        href: 'https://data.cms.gov/',
      };
    }
    if (prefix === 'ofac' || prefix === 'sdn') {
      return {
        rawLocator: trimmed,
        sourceTag: 'OFAC SDN',
        label: rest,
        href: 'https://sanctionssearch.ofac.treas.gov/',
      };
    }
    if (prefix === 'sam') {
      return {
        rawLocator: trimmed,
        sourceTag: 'SAM.gov',
        label: rest,
        href: 'https://sam.gov/content/exclusions',
      };
    }
    if (prefix === 'state_charter' || prefix === 'charter') {
      return {
        rawLocator: trimmed,
        sourceTag: 'State Charter',
        label: rest,
      };
    }
    if (prefix === 'epa' || prefix === 'epa_tri' || prefix === 'tri') {
      return {
        rawLocator: trimmed,
        sourceTag: 'EPA TRI',
        label: rest,
        href: 'https://enviro.epa.gov/triexplorer/tri_release.chemical',
      };
    }
    if (prefix === 'fcc') {
      return {
        rawLocator: trimmed,
        sourceTag: 'FCC',
        label: rest,
        href: 'https://apps.fcc.gov/cores/publicHome.do',
      };
    }
    if (prefix === 'opm' || prefix === 'plum') {
      return {
        rawLocator: trimmed,
        sourceTag: 'OPM Plum',
        label: rest,
        href: 'https://www.opm.gov/about-us/open-government/plum-reporting/',
      };
    }
    if (prefix === 'irs' || prefix === 'irs990') {
      return {
        rawLocator: trimmed,
        sourceTag: 'IRS 990',
        label: rest,
        href: 'https://apps.irs.gov/app/eos/',
      };
    }
    if (prefix === 'fec') {
      return {
        rawLocator: trimmed,
        sourceTag: 'FEC',
        label: rest,
        href: 'https://www.fec.gov/data/',
      };
    }
    if (prefix === 'pudl') {
      return {
        rawLocator: trimmed,
        sourceTag: 'SEC Ex. 21',
        label: rest,
        href: 'https://www.sec.gov/edgar/searchedgar/companysearch',
      };
    }
    return {
      rawLocator: trimmed,
      sourceTag: prefix.toUpperCase(),
      label: rest,
    };
  }

  return {
    rawLocator: trimmed,
    sourceTag: 'Filing',
    label: trimmed,
  };
}

// ── Derived α-ICON v1 Ultimate Controller ───────────────────────────────────

export type ControlStatus =
  | 'sole_majority'
  | 'blocking_minority_25'
  | 'cycle_solved_majority'
  | 'dispersed_or_cycle_unresolved';

export interface DerivedUltimateController {
  subjectEntityId: string;
  ultimateControllerEntityId: string | null;
  ultimateControllerName: string | null;
  assertionBasis: 'derived';
  methodVersion: string;
  alphaThreshold: number;
  integratedOwnershipShare: number;
  controlStatus: ControlStatus;
  hopCount: number;
  crossedCycleScc: boolean;
  weightsNormalized: boolean;
  conduitEntityIds: string[];
  conduitNames: Record<string, string>;
  supportingRelationshipKeys: string[];
  supportingReceipts: EvidenceReceipt[];
  asOf: string | null;
  audience: 'publishable';
}

function toStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new SpicyEntitiesClientError(`${label}: expected array of strings`);
  }
  return value.map((item, idx) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new SpicyEntitiesClientError(`${label}[${idx}]: expected non-empty string`);
    }
    return item.trim();
  });
}

/**
 * Validate and extract a single `derived_ultimate_controllers.parquet` row fail-closed.
 * Enforces `assertion_basis === 'derived'`, `audience === 'publishable'`,
 * finite ownership share in `[0, 1]`, valid `control_status`, non-self controller,
 * and non-empty `supporting_relationship_keys` for any resolved controller.
 */
export function parseDerivedUltimateControllerRow(
  row: Record<string, unknown>,
  expectedSubjectId: string,
): Omit<DerivedUltimateController, 'ultimateControllerName' | 'conduitNames' | 'supportingReceipts'> {
  if (row.assertion_basis !== 'derived') {
    throw new SpicyEntitiesClientError(
      `Fail-closed derived-table violation: expected assertion_basis="derived", got "${String(row.assertion_basis)}"`,
    );
  }
  if (row.audience !== 'publishable') {
    throw new SpicyEntitiesClientError(
      `Fail-closed privacy refusal: derived_ultimate_controllers row has audience="${String(row.audience)}"`,
    );
  }
  const subjectEntityId = String(row.subject_entity_id ?? '').trim();
  if (!isValidEntityId(subjectEntityId) || subjectEntityId !== expectedSubjectId) {
    throw new SpicyEntitiesClientError(`Invalid subject_entity_id in derived_ultimate_controllers: "${subjectEntityId}"`);
  }
  const ucRaw = row.ultimate_controller_entity_id;
  const ultimateControllerEntityId = ucRaw == null || ucRaw === '' ? null : String(ucRaw).trim();
  if (ultimateControllerEntityId !== null) {
    if (!isValidEntityId(ultimateControllerEntityId)) {
      throw new SpicyEntitiesClientError(
        `Invalid ultimate_controller_entity_id: "${ultimateControllerEntityId}"`,
      );
    }
    if (ultimateControllerEntityId === subjectEntityId) {
      throw new SpicyEntitiesClientError('Invalid self-controller row in derived_ultimate_controllers');
    }
  }
  if (typeof row.method_version !== 'string' || !row.method_version.trim()) {
    throw new SpicyEntitiesClientError(
      'Fail-closed derived-table violation: derived_ultimate_controllers row is missing method_version',
    );
  }
  const methodVersion = row.method_version.trim();
  const alphaThreshold = row.alpha_threshold;
  if (!isFiniteNumber(alphaThreshold) || alphaThreshold <= 0 || alphaThreshold > 1) {
    throw new SpicyEntitiesClientError(`Invalid alpha_threshold: ${String(alphaThreshold)}`);
  }
  const share = row.integrated_ownership_share;
  if (!isFiniteNumber(share) || share < 0 || share > 1.000001) {
    throw new SpicyEntitiesClientError(`Invalid integrated_ownership_share: ${String(share)}`);
  }
  const status = String(row.control_status ?? '') as ControlStatus;
  if (!VALID_CONTROL_STATUSES.has(status)) {
    throw new SpicyEntitiesClientError(`Invalid control_status: "${status}"`);
  }
  const hopCountRaw = typeof row.hop_count === 'bigint' ? Number(row.hop_count) : row.hop_count;
  if (!isNonNegSafeInt(hopCountRaw)) {
    throw new SpicyEntitiesClientError(`Invalid hop_count: ${String(row.hop_count)}`);
  }
  const conduitEntityIds = toStringArray(row.conduit_entity_ids ?? [], 'conduit_entity_ids');
  for (const cid of conduitEntityIds) {
    if (!isValidEntityId(cid) || cid === subjectEntityId) {
      throw new SpicyEntitiesClientError(`Invalid conduit_entity_id: "${cid}"`);
    }
  }
  const supportingRelationshipKeys = toStringArray(
    row.supporting_relationship_keys ?? [],
    'supporting_relationship_keys',
  );
  if (ultimateControllerEntityId !== null && supportingRelationshipKeys.length === 0) {
    throw new SpicyEntitiesClientError(
      'Resolved derived ultimate controller is missing supporting_relationship_keys',
    );
  }

  return {
    subjectEntityId,
    ultimateControllerEntityId,
    assertionBasis: 'derived',
    methodVersion,
    alphaThreshold,
    integratedOwnershipShare: Math.min(1, share),
    controlStatus: status,
    hopCount: hopCountRaw,
    crossedCycleScc: Boolean(row.crossed_cycle_scc),
    weightsNormalized: Boolean(row.weights_normalized),
    conduitEntityIds,
    supportingRelationshipKeys,
    asOf: row.as_of == null ? null : String(row.as_of),
    audience: 'publishable',
  };
}

// ── Instant Entity Dossier ──────────────────────────────────────────────────

export type EvidenceGrade = 'E1' | 'E2' | 'E3' | 'E4' | 'E5';

export const EVIDENCE_GRADE_ORDER: Readonly<Record<EvidenceGrade, number>> = {
  E1: 1,
  E2: 2,
  E3: 3,
  E4: 4,
  E5: 5,
};

export const EVIDENCE_GRADE_META: Readonly<
  Record<EvidenceGrade, { shortLabel: string; standing: string; recoverability: string; description: string }>
> = {
  E1: {
    shortLabel: 'Publisher authoritative',
    standing: 'Both endpoints',
    recoverability: 'Publisher authoritative',
    description: 'Publisher owns both identifier vocabularies and directly states the crosswalk.',
  },
  E2: {
    shortLabel: 'Publisher unilateral',
    standing: 'One endpoint',
    recoverability: 'Publisher unilateral',
    description: 'One publisher asserts an external identifier from its official filing.',
  },
  E3: {
    shortLabel: 'Third-party pinned',
    standing: 'Third-party registry',
    recoverability: 'Third-party pinned',
    description: 'Corroborated by a pinned third-party institutional crosswalk.',
  },
  E4: {
    shortLabel: 'Operator adjudicated',
    standing: 'Operator adjudication',
    recoverability: 'Operator record',
    description: 'Adjudicated match backed by cited public source records and review rationale.',
  },
  E5: {
    shortLabel: 'Derived closure',
    standing: 'Derived closure',
    recoverability: 'Derived graph only',
    description: 'Derived via deterministic graph closure or heuristic inference.',
  },
};

function parseEvidenceGrade(raw: unknown): EvidenceGrade | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toUpperCase();
  if (norm === 'E1' || norm === 'E2' || norm === 'E3' || norm === 'E4' || norm === 'E5') {
    return norm;
  }
  return null;
}

export interface DossierJudgement {
  judgementId: string;
  entityKind: string;
  leftSourceSystem: string;
  leftSourceIdentifier: string;
  rightSourceSystem: string;
  rightSourceIdentifier: string;
  evidenceGrade: EvidenceGrade;
  methodVersion: string;
  rationale: string | null;
  actor: string | null;
  createdAt: string | null;
}

export interface DossierLifecycleEvent {
  eventId: string;
  eventKind: string;
  effectiveOn: string | null;
  relatedEntityId: string | null;
  relatedEntityName: string | null;
  evidence: string | null;
  receipt: EvidenceReceipt | null;
}

export interface DossierLabel {
  label: string;
  kind: string | null;
  tenure: number | null;
  validFrom: string | null;
  validThrough: string | null;
}

export interface CrosswalkChip {
  system: string;
  label: string;
  value: string;
  href?: string;
  isPrimary?: boolean;
  validFrom?: string | null;
  validThrough?: string | null;
  evidenceGrade?: EvidenceGrade;
  methodVersion?: string | null;
  rationale?: string | null;
}

export interface DossierRelationship {
  direction: 'outgoing' | 'incoming';
  relationshipKey: string;
  relationshipType: string;
  family: RelationshipFamily | 'other';
  counterpartyId: string;
  counterpartyName: string;
  counterpartyKind: 'organization' | 'person' | 'government_unit';
  roleDetail: string | null;
  validFrom: string | null;
  validThrough: string | null;
  isCurrent: boolean;
  assumedOpen: boolean;
  conflict: boolean;
  assertedBy: string | null;
  episodeCount: number | null;
  datePrecision: string | null;
  dateBasis: string | null;
  endKind: string | null;
  observedAt: string | null;
  receipts: EvidenceReceipt[];
}

export interface DossierOwnershipEdge {
  entityId: string;
  canonicalName: string;
  relationshipKey: string;
  relationshipType: string;
  validFrom: string | null;
  validThrough: string | null;
  isCurrent: boolean;
  assumedOpen: boolean;
  conflict: boolean;
  episodeCount: number | null;
  datePrecision: string | null;
  dateBasis: string | null;
  endKind: string | null;
  observedAt: string | null;
  receipts: EvidenceReceipt[];
}

export interface EntityDossier {
  found: boolean;
  requestedEntityId: string;
  resolvedEntityId: string;
  entityKind: 'organization' | 'person' | 'government_unit';
  isTier2Ref: boolean;
  canonicalName: string;
  status: string | null;
  roleOrKind: string | null;
  asOf: string | null;
  resolution: {
    status: 'canonical' | 'redirected' | 'split' | 'not_found';
    redirectedFrom: string[];
    redirectReason: string | null;
    splitSuccessors: string[];
  };
  crosswalk: CrosswalkChip[];
  judgements: DossierJudgement[];
  lifecycleEvents: DossierLifecycleEvent[];
  labels: DossierLabel[];
  ownershipTree: {
    parents: DossierOwnershipEdge[];
    subsidiaries: DossierOwnershipEdge[];
  };
  derivedUltimateController: DerivedUltimateController | null;
  leadershipAndRoles: DossierRelationship[];
  lobbyingAndFara: DossierRelationship[];
  sanctionsAndExclusions: DossierRelationship[];
  otherRelationships: DossierRelationship[];
  allReceipts: EvidenceReceipt[];
  warnings: string[];
  provenance: {
    releaseId: string;
    lockSha256: string;
    publishedAt: string;
    statutoryNotice: string;
  };
}

const DOTGOV_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.gov$/i;

/**
 * Complete display metadata & official lookup URLs for all 77 canonical `seed-v71`
 * identifier schemes (`spicyentities.guards.SYSTEM_DEFINITIONS`) plus crosswalk column aliases.
 */
export const CROSSWALK_SYSTEM_META: Readonly<
  Record<string, { label: string; url?: (val: string) => string | undefined }>
> = {
  // Core federal organization & agency registries
  sam: { label: 'UEI', url: v => `https://sam.gov/search/?index=ei&q=${encodeURIComponent(v)}` },
  uei: { label: 'UEI', url: v => `https://sam.gov/search/?index=ei&q=${encodeURIComponent(v)}` },
  sec: { label: 'CIK', url: v => `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(v)}` },
  cik: { label: 'CIK', url: v => `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(v)}` },
  sec_cik: { label: 'CIK', url: v => `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(v)}` },
  sec_person: { label: 'SEC Insider CIK', url: v => `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(v)}` },
  sec_series: { label: 'SEC Series', url: v => `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(v)}` },
  sec_crd: { label: 'SEC CRD', url: v => `https://adviserinfo.sec.gov/firm/summary/${encodeURIComponent(v)}` },
  sec_adv_file: { label: 'SEC ADV File', url: v => `https://adviserinfo.sec.gov/IAPD/Default.aspx?q=${encodeURIComponent(v)}` },
  ein: { label: 'EIN', url: v => `https://apps.irs.gov/app/eos/allSearch?ein1=${encodeURIComponent(v)}` },
  fec_committee: { label: 'FEC Committee', url: v => `https://www.fec.gov/data/committee/${encodeURIComponent(v)}/` },
  fec_candidate: { label: 'FEC Candidate', url: v => `https://www.fec.gov/data/candidate/${encodeURIComponent(v)}/` },
  fec_candidate_ids: { label: 'FEC Candidate', url: v => `https://www.fec.gov/data/candidate/${encodeURIComponent(v)}/` },
  lda_registrant: { label: 'LDA Registrant', url: v => `https://lda.senate.gov/filings/public/filing/search/?registrant_id=${encodeURIComponent(v)}` },
  lda_client: { label: 'LDA Client', url: v => `https://lda.senate.gov/filings/public/filing/search/?client_id=${encodeURIComponent(v)}` },
  lda_lobbyist: { label: 'LDA Lobbyist' },
  regulations_gov_agency: { label: 'Regulations.gov Agency', url: v => `https://www.regulations.gov/search?filter=${encodeURIComponent(v)}` },
  regulations_gov_agency_codes: { label: 'Regulations.gov Agency', url: v => `https://www.regulations.gov/search?filter=${encodeURIComponent(v)}` },
  agency_code: { label: 'Agency Code', url: v => `https://www.regulations.gov/search?filter=${encodeURIComponent(v)}` },
  federal_agencies: { label: 'Federal Agency', url: v => `https://www.federalregister.gov/agencies/${encodeURIComponent(v)}` },
  agency: { label: 'Federal Agency', url: v => `https://www.federalregister.gov/agencies/${encodeURIComponent(v)}` },
  federal_register_agency: { label: 'Federal Register Agency', url: v => `https://www.federalregister.gov/api/v1/agencies/${encodeURIComponent(v)}.json` },
  federal_hierarchy_org: { label: 'Federal Hierarchy Org' },
  fpds_agency: { label: 'FPDS Agency' },
  ecfr_agency: { label: 'eCFR Agency' },
  opm_subelement: { label: 'OPM Subelement' },
  congressional_institution: { label: 'Congressional Body' },
  house_committee: { label: 'House Committee' },
  thomas_committee: { label: 'Thomas Committee' },
  lcnaf: { label: 'LCNAF', url: v => `https://id.loc.gov/authorities/names/${encodeURIComponent(v)}` },

  // Global entity & capital markets registries
  lei: { label: 'LEI', url: v => `https://search.gleif.org/#/record/${encodeURIComponent(v)}` },
  gleif: { label: 'LEI', url: v => `https://search.gleif.org/#/record/${encodeURIComponent(v)}` },
  gleif_ra_entity: { label: 'GLEIF Registry ID' },
  bic: { label: 'ISO BIC' },
  mic: { label: 'ISO MIC' },
  fdic_cert: { label: 'FDIC Cert', url: v => `https://banks.data.fdic.gov/bankfind-suite/bankfind?cert=${encodeURIComponent(v)}` },
  ror: {
    label: 'ROR',
    url: v => {
      const clean = v.trim().replace(/^https?:\/\/(?:www\.)?ror\.org\/+/i, '').replace(/^\/+/, '');
      return clean ? `https://ror.org/${encodeURIComponent(clean)}` : undefined;
    },
  },
  pudl_ex21_sub: { label: 'SEC Ex. 21 Sub' },
  state_charter: { label: 'State Charter' },

  // Foreign agents, sanctions, exclusions & civic registries
  fara_reg: { label: 'FARA Reg', url: v => `https://efile.fara.gov/ords/fara/f?p=1381:200:::NO::P200_REG_NUMBER:${encodeURIComponent(v)}` },
  fara: { label: 'FARA Reg', url: v => `https://efile.fara.gov/ords/fara/f?p=1381:200:::NO::P200_REG_NUMBER:${encodeURIComponent(v)}` },
  ofac_uid: { label: 'OFAC SDN UID', url: () => 'https://sanctionssearch.ofac.treas.gov/' },
  ofac: { label: 'OFAC SDN UID', url: () => 'https://sanctionssearch.ofac.treas.gov/' },
  sam_exclusion_id: { label: 'SAM Exclusion', url: () => 'https://sam.gov/content/exclusions' },

  // Healthcare, telecom, environmental, education & .gov infrastructure
  npi: { label: 'Org NPI', url: v => `https://npiregistry.cms.hhs.gov/provider-view/${encodeURIComponent(v)}` },
  nppes: { label: 'Clinician NPI', url: v => `https://npiregistry.cms.hhs.gov/provider-view/${encodeURIComponent(v)}` },
  cms_pac_id: { label: 'CMS PAC ID', url: () => 'https://data.cms.gov/' },
  cms_ccn: { label: 'CMS CCN', url: () => 'https://data.cms.gov/' },
  fcc_frn: { label: 'FCC FRN', url: () => 'https://apps.fcc.gov/cores/publicHome.do' },
  epa_frs: { label: 'EPA FRS', url: v => `https://ofmpub.epa.gov/frs_public2/fii_query_detail.disp_program_facility?p_registry_id=${encodeURIComponent(v)}` },
  epa_tri_facility: { label: 'EPA TRI Facility', url: v => `https://enviro.epa.gov/facts/tri/ef-facilities/#/Release/${encodeURIComponent(v)}` },
  epa_tri_org: { label: 'EPA TRI Org' },
  dotgov_domain: {
    label: '.gov Domain',
    url: v => {
      const host = v.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      return DOTGOV_HOST_RE.test(host) ? `https://${host.toLowerCase()}` : undefined;
    },
  },
  cisa_dotgov_org: { label: 'CISA .gov Org' },
  ipeds_unitid: { label: 'IPEDS UnitID', url: v => `https://nces.ed.gov/collegenavigator/?id=${encodeURIComponent(v)}` },
  ipeds_unitid_previous: { label: 'IPEDS UnitID (Prior)' },
  ipeds_system: { label: 'IPEDS System' },
  opeid: { label: 'OPEID' },

  // Courts, legislators, executive appointees & civic people
  bioguide: { label: 'Bioguide', url: v => `https://bioguide.congress.gov/search/bio/${encodeURIComponent(v)}` },
  bioguide_previous: { label: 'Bioguide (Prior)', url: v => `https://bioguide.congress.gov/search/bio/${encodeURIComponent(v)}` },
  fjc: { label: 'FJC Judge', url: () => 'https://www.fjc.gov/history/judges/search/glossary-search' },
  fjc_nid: { label: 'FJC Judge', url: () => 'https://www.fjc.gov/history/judges/search/glossary-search' },
  fjc_court_label: { label: 'FJC Court' },
  courtlistener_person: { label: 'CourtListener', url: v => `https://www.courtlistener.com/person/${encodeURIComponent(v)}/` },
  courtlistener_court: { label: 'CourtListener Court', url: v => `https://www.courtlistener.com/api/rest/v4/courts/${encodeURIComponent(v)}/` },
  pacer_pcl_court: { label: 'PACER Court' },
  scdb_justice: { label: 'SCDB Justice' },
  senate_nomination: { label: 'Senate Nomination', url: v => `https://www.congress.gov/search?q=${encodeURIComponent(v)}` },
  opm_plum_appointee: { label: 'OPM Plum Appointee' },
  ct_witness_appearance: { label: 'Hearing Witness' },
  ocd_person: { label: 'OCD Person' },
  ocd_organization: { label: 'OCD Organization' },
  govtrack: { label: 'GovTrack', url: v => `https://www.govtrack.us/congress/members/${encodeURIComponent(v)}` },
  icpsr: { label: 'ICPSR' },
  icpsr_ids: { label: 'ICPSR' },
  lis: { label: 'Senate LIS' },
  thomas: { label: 'Thomas ID' },
  house_history: { label: 'House History', url: v => `https://history.house.gov/People/Detail/${encodeURIComponent(v)}` },
  cspan: { label: 'C-SPAN', url: v => `https://www.c-span.org/person/?${encodeURIComponent(v)}` },
  ballotpedia: { label: 'Ballotpedia', url: v => `https://ballotpedia.org/${encodeURIComponent(v)}` },
  opensecrets: { label: 'OpenSecrets', url: v => `https://www.opensecrets.org/members-of-congress/summary?cid=${encodeURIComponent(v)}` },
  votesmart: { label: 'Vote Smart' },
  maplight: { label: 'MapLight' },
  bonica_rid: { label: 'Bonica DIME' },
  pictorial: { label: 'Congress Pictorial' },
  google_entity_id: { label: 'Google KG' },
  wikidata: { label: 'Wikidata', url: v => `https://www.wikidata.org/wiki/${encodeURIComponent(v)}` },
  wikidata_org: { label: 'Wikidata', url: v => `https://www.wikidata.org/wiki/${encodeURIComponent(v)}` },
  wikipedia: { label: 'Wikipedia', url: v => `https://en.wikipedia.org/wiki/${encodeURIComponent(v)}` },
};

export const OWNERSHIP_CHILD_TO_PARENT: ReadonlySet<string> = new Set([
  'ultimate_parent',
  'subsidiary_of',
  'owned_by',
  'majority_owned_by',
  'gleif_direct_parent',
  'gleif_ultimate_parent',
  'gleif_subfund_of',
  'ror_parent_of',
  'pudl_ex21_subsidiary_of',
  'controlled_by_exempt_org',
  'cms_ma_parent_of',
  'epa_tri_parent_of',
  'bank_holding_subsidiary_of',
  'telecom_holding_subsidiary_of',
]);

export const OWNERSHIP_PARENT_TO_CHILD: ReadonlySet<string> = new Set([
  'parent_of',
  'cms_direct_owner_of',
  'cms_indirect_owner_of',
  'sec_adv_direct_owner_of',
  'sec_adv_indirect_owner_of',
]);

export const OWNERSHIP_PREDECESSOR_TO_SUCCESSOR: ReadonlySet<string> = new Set([
  'ror_successor_of',
  'state_charter_merged_into',
]);

export const OWNERSHIP_SUCCESSOR_TO_PREDECESSOR: ReadonlySet<string> = new Set([
  'cms_chow_successor_of',
]);

const ORG_CROSSWALK_COLUMN_SYSTEMS: Readonly<Record<string, string>> = {
  uei: 'sam',
  ein: 'ein',
  sec_cik: 'sec',
  fec_committee_id: 'fec_committee',
  agency_id: 'federal_agencies',
  agency_code: 'regulations_gov_agency',
  regulations_gov_agency_codes: 'regulations_gov_agency',
  lda_registrant_id: 'lda_registrant',
  lda_client_id: 'lda_client',
  lei: 'lei',
  fdic_cert: 'fdic_cert',
  ror: 'ror',
  npi: 'npi',
  cms_pac_id: 'cms_pac_id',
  cms_ccn: 'cms_ccn',
  fcc_frn: 'fcc_frn',
  fara_reg: 'fara_reg',
  ofac_uid: 'ofac_uid',
  sam_exclusion_id: 'sam_exclusion_id',
};

const PERSON_CROSSWALK_COLUMN_SYSTEMS: Readonly<Record<string, string>> = {
  bioguide_id: 'bioguide',
  fjc_nid: 'fjc',
  courtlistener_person_id: 'courtlistener_person',
  scdb_justice_id: 'scdb_justice',
  fec_candidate_id: 'fec_candidate',
  fec_candidate_ids: 'fec_candidate',
  npi: 'nppes',
  icpsr_id: 'icpsr',
  icpsr_ids: 'icpsr',
};

const MENTION_SOURCE_SYSTEMS: ReadonlySet<string> = new Set(['org_mention', 'person_mention']);

const AUDIENCE_REQUIRED_TABLES: ReadonlySet<string> = new Set([
  'people',
  'organizations',
  'entity_resolution',
  'person_crosswalk',
  'organization_crosswalk',
  'entity_identifiers',
  'entity_judgements',
  'projected_relationships',
  'relationship_episodes',
  'government_units',
  'government_unit_codes',
  'government_unit_events',
]);

async function readPublishableTableRows(
  manifest: PublicationV2Manifest,
  tableName: string,
  options: ClientRequestOptions & {
    columns?: string[];
    partFilter?: (part: PublicationPartPin) => boolean;
    warnings?: string[];
  } = {},
): Promise<Record<string, unknown>[]> {
  const table = manifest.tables[tableName];
  if (!table) return [];
  const maxBytes = Math.min(options.maxParquetBytes ?? MAX_PARQUET_BYTES, MAX_PARQUET_BYTES);
  const selectedParts = options.partFilter ? table.parts.filter(options.partFilter) : table.parts;
  const requireAudienceCol = AUDIENCE_REQUIRED_TABLES.has(tableName);
  const rows: Record<string, unknown>[] = [];
  for (const part of selectedParts) {
    if (part.bytes > maxBytes) {
      options.warnings?.push(
        `Skipped ${tableName}/${part.partId} (${(part.bytes / (1024 * 1024)).toFixed(1)} MiB exceeds browser shard cap).`,
      );
      continue;
    }
    const decoded = await readVerifiedParquet(part, manifest.origin, {
      ...options,
      columns: options.columns,
      label: `${tableName}/${part.partId}`,
    });
    for (const row of decoded.rows) {
      // Fail-closed defense in depth: audience-required tables MUST carry audience === 'publishable'.
      if (requireAudienceCol) {
        if (row.audience !== 'publishable') continue;
      } else if (Object.hasOwn(row, 'audience') && row.audience !== 'publishable') {
        continue;
      }
      rows.push(row);
    }
  }
  return rows;
}

export interface LoadDossierOptions extends ClientRequestOptions {
  includeAssumedOpen?: boolean;
  includeHistorical?: boolean;
  maxRelationshipsPerBucket?: number;
}

/**
 * Load an Instant Entity Dossier directly from verified `publication.v2.json` Parquet parts.
 */
export async function loadEntityDossier(
  manifest: PublicationV2Manifest,
  requestedEntityId: string,
  options: LoadDossierOptions = {},
): Promise<EntityDossier> {
  const trimmedId = requestedEntityId.trim();
  if (!isValidEntityId(trimmedId)) {
    throw new SpicyEntitiesClientError(
      `Invalid SpicyEntities ID "${requestedEntityId}". Expected org:*, person:*, gov_unit:*, ref_org:*, or ref_person:*.`,
    );
  }

  const includeAssumedOpen = Boolean(options.includeAssumedOpen);
  const includeHistorical = Boolean(options.includeHistorical);
  const maxPerBucket = Math.max(1, Math.min(200, options.maxRelationshipsPerBucket ?? 60));
  const warnings: string[] = [];

  let resolvedId = trimmedId;
  const redirectedFrom = new Set<string>();
  let redirectReason: string | null = null;
  let splitSuccessors: string[] = [];
  let resolutionStatus: 'canonical' | 'redirected' | 'split' | 'not_found' = 'canonical';

  // Step 1: 1-hop entity_redirects check (publishable only).
  if (manifest.tables.entity_redirects) {
    const redirRows = await readPublishableTableRows(manifest, 'entity_redirects', {
      ...options,
      warnings,
    });
    for (const r of redirRows) {
      const sup = String(r.superseded_id ?? '').trim();
      const cur = String(r.current_id ?? '').trim();
      if (sup === trimmedId && isValidEntityId(cur) && cur !== trimmedId) {
        resolvedId = cur;
        redirectedFrom.add(trimmedId);
        redirectReason = r.reason ? String(r.reason) : 'superseded';
        resolutionStatus = 'redirected';
        break;
      }
    }
    for (const r of redirRows) {
      const sup = String(r.superseded_id ?? '').trim();
      const cur = String(r.current_id ?? '').trim();
      if (cur === resolvedId && isValidEntityId(sup) && sup !== resolvedId) {
        redirectedFrom.add(sup);
      }
    }
  }

  // Optional entity_resolution status/redirect/split metadata
  if (manifest.tables.entity_resolution) {
    const resRows = await readPublishableTableRows(manifest, 'entity_resolution', {
      ...options,
      warnings,
    });
    const match = resRows.find(
      r => String(r.entity_id ?? '').trim() === trimmedId || String(r.entity_id ?? '').trim() === resolvedId,
    );
    if (match) {
      const st = String(match.resolution_status ?? '').toLowerCase();
      if (st === 'redirected' && resolutionStatus !== 'redirected') {
        const cur = String(match.current_entity_id ?? match.current_id ?? '').trim();
        if (isValidEntityId(cur) && cur !== trimmedId) {
          resolvedId = cur;
          redirectedFrom.add(trimmedId);
          redirectReason = match.reason ? String(match.reason) : 'superseded';
          resolutionStatus = 'redirected';
        }
      } else if (st === 'split') {
        resolutionStatus = 'split';
        const rawSplits =
          match.current_successor_entity_ids ??
          match.successor_entity_ids ??
          match.split_successors;
        if (Array.isArray(rawSplits)) {
          splitSuccessors = rawSplits.map(String).filter(isValidEntityId);
        } else if (typeof rawSplits === 'string' && rawSplits.trim()) {
          splitSuccessors = rawSplits.split(/[\s,|]+/).filter(isValidEntityId);
        }
      }
    }
  }

  const entityKind = entityKindFromId(resolvedId);
  const coreTableName =
    entityKind === 'person'
      ? 'people'
      : entityKind === 'government_unit'
        ? 'government_units'
        : 'organizations';
  const coreIdCol =
    entityKind === 'person'
      ? 'person_id'
      : entityKind === 'government_unit'
        ? 'gov_unit_id'
        : 'org_id';

  // Load core tables to find entity + resolve counterparty names.
  const entityNameMap = new Map<string, { name: string; kind: 'organization' | 'person' | 'government_unit' }>();
  let entityRow: Record<string, unknown> | undefined;

  const tablesToIndex: Array<['organizations' | 'people' | 'government_units', string, 'organization' | 'person' | 'government_unit']> = [
    ['organizations', 'org_id', 'organization'],
    ['people', 'person_id', 'person'],
    ['government_units', 'gov_unit_id', 'government_unit'],
  ];

  for (const [tname, idCol, kind] of tablesToIndex) {
    if (!manifest.tables[tname]) continue;
    const rows = await readPublishableTableRows(manifest, tname, { ...options, warnings });
    for (const r of rows) {
      const id = String(r[idCol] ?? r.entity_id ?? '').trim();
      if (!isValidEntityId(id)) continue;
      const cname = String(r.canonical_name ?? '').trim() || id;
      entityNameMap.set(id, { name: cname, kind });
      if (tname === coreTableName && id === resolvedId) {
        entityRow = r;
      }
    }
  }

  if (!entityRow) {
    return {
      found: false,
      requestedEntityId: trimmedId,
      resolvedEntityId: resolvedId,
      entityKind,
      isTier2Ref: isTier2ReferenceId(resolvedId),
      canonicalName: resolvedId,
      status: null,
      roleOrKind: null,
      asOf: manifest.publishedAt.slice(0, 10),
      resolution: {
        status: resolutionStatus === 'split' ? 'split' : 'not_found',
        redirectedFrom: Array.from(redirectedFrom).sort(),
        redirectReason,
        splitSuccessors,
      },
      crosswalk: [],
      judgements: [],
      lifecycleEvents: [],
      labels: [],
      ownershipTree: { parents: [], subsidiaries: [] },
      derivedUltimateController: null,
      leadershipAndRoles: [],
      lobbyingAndFara: [],
      sanctionsAndExclusions: [],
      otherRelationships: [],
      allReceipts: [],
      warnings,
      provenance: {
        releaseId: manifest.releaseId,
        lockSha256: manifest.lockSha256,
        publishedAt: manifest.publishedAt,
        statutoryNotice: manifest.statutoryNotice,
      },
    };
  }

  // Identifiers & Crosswalk chips
  const crosswalk: CrosswalkChip[] = [];
  const chipByKey = new Map<string, CrosswalkChip>();
  const entityIdentifierKeys = new Set<string>();
  const addChip = (
    systemRaw: string,
    valueRaw: string,
    metaExtra?: { isPrimary?: boolean; validFrom?: string | null; validThrough?: string | null },
  ) => {
    const sys = systemRaw.trim().toLowerCase();
    const val = valueRaw.trim();
    if (!sys || !val) return;
    const key = `${sys}|${val}`;
    entityIdentifierKeys.add(key);
    const existing = chipByKey.get(key);
    if (existing) {
      if (metaExtra?.isPrimary) existing.isPrimary = true;
      if (metaExtra?.validFrom && !existing.validFrom) existing.validFrom = metaExtra.validFrom;
      if (metaExtra?.validThrough && !existing.validThrough) existing.validThrough = metaExtra.validThrough;
      return;
    }
    const meta = CROSSWALK_SYSTEM_META[sys];
    const chip: CrosswalkChip = {
      system: sys,
      label: meta?.label ?? sys.toUpperCase(),
      value: val,
      href: meta?.url ? meta.url(val) : undefined,
      isPrimary: metaExtra?.isPrimary,
      validFrom: metaExtra?.validFrom ?? null,
      validThrough: metaExtra?.validThrough ?? null,
    };
    chipByKey.set(key, chip);
    crosswalk.push(chip);
  };

  const kindFilter =
    entityKind === 'government_unit'
      ? undefined
      : (part: PublicationPartPin) =>
          !part.partitionValues.entity_kind || part.partitionValues.entity_kind === entityKind;

  if (manifest.tables.entity_identifiers) {
    const idRows = await readPublishableTableRows(manifest, 'entity_identifiers', {
      ...options,
      partFilter: kindFilter,
      warnings,
    });
    for (const r of idRows) {
      const rowEid = String(r.entity_id ?? r.org_id ?? r.person_id ?? '').trim();
      if (rowEid !== resolvedId) continue;
      const rawIdentifier = r.source_identifier ?? r.identifier;
      if (r.source_system && rawIdentifier != null && String(rawIdentifier).trim()) {
        addChip(String(r.source_system), String(rawIdentifier), {
          isPrimary: Boolean(r.is_primary),
          validFrom: r.valid_from == null ? null : String(r.valid_from),
          validThrough: r.valid_through == null ? null : String(r.valid_through),
        });
      }
    }
  }

  const cwTable =
    entityKind === 'person'
      ? 'person_crosswalk'
      : entityKind === 'government_unit'
        ? 'government_unit_codes'
        : 'organization_crosswalk';
  if (manifest.tables[cwTable]) {
    const cwRows = await readPublishableTableRows(manifest, cwTable, { ...options, warnings });
    for (const r of cwRows) {
      const rowEid = String(r[coreIdCol] ?? r.entity_id ?? '').trim();
      if (rowEid !== resolvedId) continue;
      if (cwTable === 'government_unit_codes') {
        const rawIdentifier = r.source_identifier ?? r.code;
        if (r.source_system && rawIdentifier != null && String(rawIdentifier).trim()) {
          addChip(String(r.source_system), String(rawIdentifier), {
            validFrom: r.valid_from == null ? null : String(r.valid_from),
            validThrough: r.valid_through == null ? null : String(r.valid_through),
          });
        }
        continue;
      }
      const colSystemMap =
        cwTable === 'person_crosswalk' ? PERSON_CROSSWALK_COLUMN_SYSTEMS : ORG_CROSSWALK_COLUMN_SYSTEMS;
      for (const [col, val] of Object.entries(r)) {
        if (val == null || val === '') continue;
        const sysKey = colSystemMap[col];
        if (!sysKey) continue;
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item != null && String(item).trim()) addChip(sysKey, String(item));
          }
        } else {
          addChip(sysKey, String(val));
        }
      }
    }
  }

  // Positive, unretracted crosswalk/merge provenance judgements (`entity_judgements.parquet`)
  const judgements: DossierJudgement[] = [];
  if (manifest.tables.entity_judgements && entityKind !== 'government_unit') {
    const jRows = await readPublishableTableRows(manifest, 'entity_judgements', {
      ...options,
      partFilter: kindFilter,
      warnings,
    });
    const seenJudgements = new Set<string>();
    for (const r of jRows) {
      // Fail-closed: require explicit verdict === 'positive', unretracted, matching entity_kind, and non-mention systems.
      const verdict = String(r.judgement ?? '').trim().toLowerCase();
      if (verdict !== 'positive') continue;
      if (r.retracted_at != null && String(r.retracted_at).trim() !== '') continue;
      const rowKind = String(r.entity_kind ?? '').trim().toLowerCase();
      if (rowKind !== entityKind) continue;
      const grade = parseEvidenceGrade(r.evidence_grade);
      if (!grade) continue;

      const lSys = String(r.left_source_system ?? '').trim().toLowerCase();
      const lVal = String(r.left_source_identifier ?? '').trim();
      const rSys = String(r.right_source_system ?? '').trim().toLowerCase();
      const rVal = String(r.right_source_identifier ?? '').trim();
      if (MENTION_SOURCE_SYSTEMS.has(lSys) || MENTION_SOURCE_SYSTEMS.has(rSys)) continue;
      const leftKey = lSys && lVal ? `${lSys}|${lVal}` : '';
      const rightKey = rSys && rVal ? `${rSys}|${rVal}` : '';
      const leftEid = r.left_entity_id == null ? '' : String(r.left_entity_id).trim();
      const rightEid = r.right_entity_id == null ? '' : String(r.right_entity_id).trim();

      const matchesEntity =
        (leftKey !== '' && entityIdentifierKeys.has(leftKey)) ||
        (rightKey !== '' && entityIdentifierKeys.has(rightKey)) ||
        leftEid === resolvedId ||
        rightEid === resolvedId;
      if (!matchesEntity) continue;

      const jid =
        String(r.judgement_id ?? '').trim() ||
        `${lSys}:${lVal}<->${rSys}:${rVal}:${grade}`;
      if (seenJudgements.has(jid)) continue;
      seenJudgements.add(jid);

      const methodVersion = String(r.method_version ?? '').trim() || 'unspecified';
      const rationale = r.rationale == null || !String(r.rationale).trim() ? null : String(r.rationale).trim();
      const actor = r.actor == null || !String(r.actor).trim() ? null : String(r.actor).trim();
      const createdAt = r.created_at == null || !String(r.created_at).trim() ? null : String(r.created_at).trim();

      judgements.push({
        judgementId: jid,
        entityKind: String(r.entity_kind ?? entityKind),
        leftSourceSystem: lSys,
        leftSourceIdentifier: lVal,
        rightSourceSystem: rSys,
        rightSourceIdentifier: rVal,
        evidenceGrade: grade,
        methodVersion,
        rationale,
        actor,
        createdAt,
      });

      // Attach strongest matching REF-035 provenance badge onto corresponding crosswalk chips.
      for (const sideKey of [leftKey, rightKey]) {
        if (!sideKey) continue;
        const chip = chipByKey.get(sideKey);
        if (!chip) continue;
        if (!chip.evidenceGrade || EVIDENCE_GRADE_ORDER[grade] < EVIDENCE_GRADE_ORDER[chip.evidenceGrade]) {
          chip.evidenceGrade = grade;
          chip.methodVersion = methodVersion;
          chip.rationale = rationale;
        }
      }
    }
    judgements.sort((a, b) => {
      const dg = EVIDENCE_GRADE_ORDER[a.evidenceGrade] - EVIDENCE_GRADE_ORDER[b.evidenceGrade];
      if (dg !== 0) return dg;
      return a.judgementId.localeCompare(b.judgementId);
    });
  }

  // Lifecycle & succession timeline (`entity_lifecycle_events` or `government_unit_events`)
  const lifecycleEvents: DossierLifecycleEvent[] = [];
  const lifecycleTable =
    entityKind === 'government_unit' ? 'government_unit_events' : 'entity_lifecycle_events';
  if (manifest.tables[lifecycleTable]) {
    const evRows = await readPublishableTableRows(manifest, lifecycleTable, { ...options, warnings });
    const seenEvents = new Set<string>();
    for (let idx = 0; idx < evRows.length; idx++) {
      const r = evRows[idx];
      const rowEid =
        entityKind === 'government_unit'
          ? String(r.gov_unit_id ?? r.entity_id ?? '').trim()
          : String(r.entity_id ?? r[coreIdCol] ?? '').trim();
      if (rowEid !== resolvedId) continue;

      const eventKind = String(r.event_kind ?? '').trim();
      if (!eventKind) continue;
      const effectiveOn = r.effective_on == null || !String(r.effective_on).trim() ? null : String(r.effective_on).trim();
      const eventId =
        String(r.event_id ?? '').trim() || `${resolvedId}:${eventKind}:${effectiveOn ?? idx}`;
      if (seenEvents.has(eventId)) continue;
      seenEvents.add(eventId);

      const rawRelated =
        entityKind === 'government_unit'
          ? r.successor_id ?? r.related_entity_id
          : r.related_entity_id ?? r.successor_id;
      const candRelated = rawRelated == null ? '' : String(rawRelated).trim();
      let relatedEntityId: string | null = null;
      let relatedEntityName: string | null = null;
      if (candRelated && isValidEntityId(candRelated)) {
        const relMeta = entityNameMap.get(candRelated);
        if (entityNameMap.size === 0 || relMeta) {
          relatedEntityId = candRelated;
          relatedEntityName = relMeta?.name ?? candRelated;
        }
      }

      const rawEvidence = r.evidence_locator ?? r.evidence;
      const evidence = rawEvidence == null || !String(rawEvidence).trim() ? null : String(rawEvidence).trim();
      const looksLikeLocator =
        evidence !== null &&
        (/^https:\/\//i.test(evidence) ||
          ARCHIVE_KEY_RE.test(evidence) ||
          /^[a-z0-9_-]{2,24}:[^\s]+/i.test(evidence));

      lifecycleEvents.push({
        eventId,
        eventKind,
        effectiveOn,
        relatedEntityId,
        relatedEntityName,
        evidence,
        receipt: looksLikeLocator && evidence ? parseEvidenceLocator(evidence) : null,
      });
    }
    lifecycleEvents.sort((a, b) => {
      const da = (a.effectiveOn ?? '').localeCompare(b.effectiveOn ?? '');
      if (da !== 0) return da;
      const dk = a.eventKind.localeCompare(b.eventKind);
      return dk !== 0 ? dk : a.eventId.localeCompare(b.eventId);
    });
  }

  // Labels (full former names, DBAs, aliases with valid_from / valid_through; never display matching_alias per P5 D6)
  const labels: DossierLabel[] = [];
  if (manifest.tables.entity_labels) {
    const labelRows = await readPublishableTableRows(manifest, 'entity_labels', {
      ...options,
      partFilter: kindFilter,
      warnings,
    });
    const seenLabels = new Set<string>();
    const kindOrder: Record<string, number> = {
      former: 0,
      dba: 1,
      short: 2,
      alias: 3,
      canonical: 4,
    };
    for (const r of labelRows) {
      const rowEid = String(r.entity_id ?? r[coreIdCol] ?? '').trim();
      if (rowEid !== resolvedId) continue;
      const kind = r.label_kind == null || !String(r.label_kind).trim() ? null : String(r.label_kind).trim().toLowerCase();
      if (kind === 'matching_alias') continue; // P5 D6: matching tokens are never displayed
      const lbl = String(r.label ?? r.name ?? '').trim();
      if (!lbl) continue;
      const tenureRaw = typeof r.tenure === 'bigint' ? Number(r.tenure) : r.tenure;
      const tenure = isNonNegSafeInt(tenureRaw) ? tenureRaw : null;
      const validFrom = r.valid_from == null || !String(r.valid_from).trim() ? null : String(r.valid_from).trim();
      const validThrough =
        r.valid_through == null || !String(r.valid_through).trim() ? null : String(r.valid_through).trim();
      const dedupeKey = `${kind ?? ''}|${lbl}|${tenure ?? ''}|${validFrom ?? ''}|${validThrough ?? ''}`;
      if (seenLabels.has(dedupeKey)) continue;
      seenLabels.add(dedupeKey);
      labels.push({ label: lbl, kind, tenure, validFrom, validThrough });
    }
    labels.sort((a, b) => {
      const ka = kindOrder[a.kind ?? ''] ?? 9;
      const kb = kindOrder[b.kind ?? ''] ?? 9;
      if (ka !== kb) return ka - kb;
      const df = (a.validFrom ?? '').localeCompare(b.validFrom ?? '');
      if (df !== 0) return df;
      return a.label.localeCompare(b.label);
    });
  }

  // Relationships
  const parentsRaw: Omit<DossierOwnershipEdge, 'receipts'>[] = [];
  const subsidiariesRaw: Omit<DossierOwnershipEdge, 'receipts'>[] = [];
  const otherRelRaw: Omit<DossierRelationship, 'receipts'>[] = [];
  const touchedRelationshipKeys = new Set<string>();
  const publishableRelKeys = new Set<string>();

  if (manifest.tables.projected_relationships) {
    const relRows = await readPublishableTableRows(manifest, 'projected_relationships', { ...options, warnings });
    for (const r of relRows) {
      const allRowKey = String(r.relationship_key ?? '').trim();
      if (allRowKey) publishableRelKeys.add(allRowKey);

      const subjId = String(r.subject_entity_id ?? '').trim();
      const objId = String(r.object_entity_id ?? '').trim();
      if (subjId !== resolvedId && objId !== resolvedId) continue;

      const assumedOpen = Boolean(r.assumed_open);
      const isCurrent = Boolean(r.is_current);
      if (!includeAssumedOpen && assumedOpen) continue;
      if (!includeHistorical && !isCurrent) continue;

      const direction: 'outgoing' | 'incoming' = subjId === resolvedId ? 'outgoing' : 'incoming';
      const counterpartyId = direction === 'outgoing' ? objId : subjId;
      if (!isValidEntityId(counterpartyId)) continue;
      // Fail-closed: only surface counterparties confirmed publishable when core tables are indexed.
      const cpMeta = entityNameMap.get(counterpartyId);
      if (entityNameMap.size > 0 && !cpMeta) continue;

      const rkey = String(r.relationship_key ?? '').trim();
      const rtype = String(r.relationship_type ?? '').trim();
      const validFrom = r.valid_from == null ? null : String(r.valid_from);
      const validThrough = r.valid_through == null ? null : String(r.valid_through);
      const conflict = Boolean(r.conflict);
      const assertedBy = r.asserted_by == null ? null : String(r.asserted_by);
      const roleDetail = r.role_detail == null ? null : String(r.role_detail);
      const epCntRaw = typeof r.episode_count === 'bigint' ? Number(r.episode_count) : r.episode_count;
      const episodeCount = isPosSafeInt(epCntRaw) ? epCntRaw : null;
      const datePrecision =
        r.date_precision == null || !String(r.date_precision).trim() ? null : String(r.date_precision).trim();

      if (rkey) touchedRelationshipKeys.add(rkey);

      if (OWNERSHIP_CHILD_TO_PARENT.has(rtype)) {
        const edge = {
          entityId: counterpartyId,
          canonicalName: cpMeta?.name ?? counterpartyId,
          relationshipKey: rkey,
          relationshipType: rtype,
          validFrom,
          validThrough,
          isCurrent,
          assumedOpen,
          conflict,
          episodeCount,
          datePrecision,
          dateBasis: null,
          endKind: null,
          observedAt: null,
        };
        if (direction === 'outgoing') parentsRaw.push(edge);
        else subsidiariesRaw.push(edge);
        continue;
      }

      if (OWNERSHIP_PARENT_TO_CHILD.has(rtype)) {
        const edge = {
          entityId: counterpartyId,
          canonicalName: cpMeta?.name ?? counterpartyId,
          relationshipKey: rkey,
          relationshipType: rtype,
          validFrom,
          validThrough,
          isCurrent,
          assumedOpen,
          conflict,
          episodeCount,
          datePrecision,
          dateBasis: null,
          endKind: null,
          observedAt: null,
        };
        if (direction === 'outgoing') subsidiariesRaw.push(edge);
        else parentsRaw.push(edge);
        continue;
      }

      otherRelRaw.push({
        direction,
        relationshipKey: rkey,
        relationshipType: rtype,
        family: classifyRelationshipFamily(rtype),
        counterpartyId,
        counterpartyName: cpMeta?.name ?? counterpartyId,
        counterpartyKind: cpMeta?.kind ?? entityKindFromId(counterpartyId),
        roleDetail,
        validFrom,
        validThrough,
        isCurrent,
        assumedOpen,
        conflict,
        assertedBy,
        episodeCount,
        datePrecision,
        dateBasis: null,
        endKind: null,
        observedAt: null,
      });
    }
  }

  // Derived α-ICON Ultimate Controller (fail-closed containment against publishable entities & relationships)
  let derivedCore: Omit<DerivedUltimateController, 'ultimateControllerName' | 'conduitNames' | 'supportingReceipts'> | null = null;
  const ucPin = manifest.derivedTables?.ultimate_controllers;
  if (ucPin) {
    const decodedUc = await readVerifiedParquet(ucPin, manifest.origin, {
      ...options,
      label: 'derivedTables.ultimate_controllers',
    });
    const matchRow = decodedUc.rows.find(r => String(r.subject_entity_id ?? '').trim() === resolvedId);
    if (matchRow) {
      derivedCore = parseDerivedUltimateControllerRow(matchRow, resolvedId);
      if (
        derivedCore.ultimateControllerEntityId !== null &&
        !entityNameMap.has(derivedCore.ultimateControllerEntityId)
      ) {
        throw new SpicyEntitiesClientError(
          `Fail-closed privacy refusal: derived ultimate_controller_entity_id "${derivedCore.ultimateControllerEntityId}" is absent from publishable entities`,
        );
      }
      for (const cid of derivedCore.conduitEntityIds) {
        if (!entityNameMap.has(cid)) {
          throw new SpicyEntitiesClientError(
            `Fail-closed privacy refusal: derived conduit_entity_id "${cid}" is absent from publishable entities`,
          );
        }
      }
      if (derivedCore.supportingRelationshipKeys.length > 0 && !manifest.tables.projected_relationships) {
        throw new SpicyEntitiesClientError(
          'Fail-closed integrity refusal: derived_ultimate_controllers references supporting_relationship_keys without projected_relationships',
        );
      }
      for (const rk of derivedCore.supportingRelationshipKeys) {
        if (!publishableRelKeys.has(rk)) {
          throw new SpicyEntitiesClientError(
            `Fail-closed integrity refusal: derived supporting_relationship_key "${rk}" is absent from publishable projected_relationships`,
          );
        }
        touchedRelationshipKeys.add(rk);
      }
    }
  }

  // Load relationship_episodes receipts & episode provenance metadata for all touched relationship keys
  interface EpisodeSummary {
    count: number;
    datePrecision: string | null;
    dateBasis: string | null;
    endKind: string | null;
    observedAt: string | null;
  }
  const receiptsByRkey = new Map<string, EvidenceReceipt[]>();
  const episodeSummaryByRkey = new Map<string, EpisodeSummary>();
  const allReceiptMap = new Map<string, EvidenceReceipt>();
  if (touchedRelationshipKeys.size > 0 && manifest.tables.relationship_episodes) {
    const epRows = await readPublishableTableRows(manifest, 'relationship_episodes', { ...options, warnings });
    for (const r of epRows) {
      const rk = String(r.relationship_key ?? '').trim();
      if (!touchedRelationshipKeys.has(rk)) continue;
      const assertedBy = r.asserted_by == null || !String(r.asserted_by).trim() ? null : String(r.asserted_by).trim();
      const ordRaw = typeof r.episode_ordinal === 'bigint' ? Number(r.episode_ordinal) : r.episode_ordinal;
      const episodeOrdinal = isPosSafeInt(ordRaw) ? ordRaw : null;
      const validFrom = r.valid_from == null || !String(r.valid_from).trim() ? null : String(r.valid_from).trim();
      const validThrough =
        r.valid_through == null || !String(r.valid_through).trim() ? null : String(r.valid_through).trim();
      const endKind = r.end_kind == null || !String(r.end_kind).trim() ? null : String(r.end_kind).trim();
      const datePrecision =
        r.date_precision == null || !String(r.date_precision).trim() ? null : String(r.date_precision).trim();
      const dateBasis = r.date_basis == null || !String(r.date_basis).trim() ? null : String(r.date_basis).trim();
      const observedAt = r.observed_at == null || !String(r.observed_at).trim() ? null : String(r.observed_at).trim();

      let summary = episodeSummaryByRkey.get(rk);
      if (!summary) {
        summary = { count: 0, datePrecision, dateBasis, endKind, observedAt };
        episodeSummaryByRkey.set(rk, summary);
      }
      summary.count += 1;
      if (!summary.datePrecision && datePrecision) summary.datePrecision = datePrecision;
      if (!summary.dateBasis && dateBasis) summary.dateBasis = dateBasis;
      if (!summary.endKind && endKind) summary.endKind = endKind;
      if (observedAt && (!summary.observedAt || observedAt > summary.observedAt)) {
        summary.observedAt = observedAt;
      }

      const loc = String(r.evidence_locator ?? '').trim();
      if (!loc) continue;
      const parsedReceipt = parseEvidenceLocator(loc);
      const receipt: EvidenceReceipt = {
        ...parsedReceipt,
        assertedBy,
        episodeOrdinal,
        validFrom,
        validThrough,
        endKind,
        datePrecision,
        dateBasis,
        observedAt,
      };
      let list = receiptsByRkey.get(rk);
      if (!list) {
        list = [];
        receiptsByRkey.set(rk, list);
      }
      if (!list.some(x => x.rawLocator === receipt.rawLocator)) {
        list.push(receipt);
      }
      if (!allReceiptMap.has(receipt.rawLocator)) {
        allReceiptMap.set(receipt.rawLocator, receipt);
      }
    }
  }

  const mergeEpisodeMeta = <
    T extends {
      relationshipKey: string;
      episodeCount: number | null;
      datePrecision: string | null;
      dateBasis: string | null;
      endKind: string | null;
      observedAt: string | null;
    },
  >(
    item: T,
  ) => {
    const ep = episodeSummaryByRkey.get(item.relationshipKey);
    return {
      ...item,
      episodeCount: item.episodeCount ?? ep?.count ?? null,
      datePrecision: item.datePrecision ?? ep?.datePrecision ?? null,
      dateBasis: item.dateBasis ?? ep?.dateBasis ?? null,
      endKind: item.endKind ?? ep?.endKind ?? null,
      observedAt: item.observedAt ?? ep?.observedAt ?? null,
      receipts: receiptsByRkey.get(item.relationshipKey) ?? [],
    };
  };

  const parents: DossierOwnershipEdge[] = parentsRaw.slice(0, maxPerBucket).map(mergeEpisodeMeta);
  const subsidiaries: DossierOwnershipEdge[] = subsidiariesRaw.slice(0, maxPerBucket).map(mergeEpisodeMeta);

  const leadershipAndRoles: DossierRelationship[] = [];
  const lobbyingAndFara: DossierRelationship[] = [];
  const sanctionsAndExclusions: DossierRelationship[] = [];
  const otherRelationships: DossierRelationship[] = [];

  for (const rel of otherRelRaw) {
    const hydrated: DossierRelationship = mergeEpisodeMeta(rel);
    if (rel.family === 'sanctions_exclusions') {
      if (sanctionsAndExclusions.length < maxPerBucket) sanctionsAndExclusions.push(hydrated);
    } else if (rel.family === 'lobbying_fara') {
      if (lobbyingAndFara.length < maxPerBucket) lobbyingAndFara.push(hydrated);
    } else if (rel.family === 'boards_leadership' || rel.family === 'revolving_door_hearings') {
      if (leadershipAndRoles.length < maxPerBucket) leadershipAndRoles.push(hydrated);
    } else {
      if (otherRelationships.length < maxPerBucket) otherRelationships.push(hydrated);
    }
  }

  let derivedUltimateController: DerivedUltimateController | null = null;
  if (derivedCore) {
    const conduitNames: Record<string, string> = {};
    for (const cid of derivedCore.conduitEntityIds) {
      conduitNames[cid] = entityNameMap.get(cid)?.name ?? cid;
    }
    const supportingReceipts: EvidenceReceipt[] = [];
    const seenSupLoc = new Set<string>();
    for (const rk of derivedCore.supportingRelationshipKeys) {
      for (const rec of receiptsByRkey.get(rk) ?? []) {
        if (!seenSupLoc.has(rec.rawLocator)) {
          seenSupLoc.add(rec.rawLocator);
          supportingReceipts.push(rec);
        }
      }
    }
    derivedUltimateController = {
      ...derivedCore,
      ultimateControllerName: derivedCore.ultimateControllerEntityId
        ? entityNameMap.get(derivedCore.ultimateControllerEntityId)?.name ?? derivedCore.ultimateControllerEntityId
        : null,
      conduitNames,
      supportingReceipts,
    };
  }

  return {
    found: true,
    requestedEntityId: trimmedId,
    resolvedEntityId: resolvedId,
    entityKind,
    isTier2Ref: isTier2ReferenceId(resolvedId),
    canonicalName: String(entityRow.canonical_name ?? resolvedId),
    status: entityRow.status == null ? null : String(entityRow.status),
    roleOrKind: entityRow.role_or_kind == null ? null : String(entityRow.role_or_kind),
    asOf: entityRow.as_of == null ? manifest.publishedAt.slice(0, 10) : String(entityRow.as_of),
    resolution: {
      status: resolutionStatus,
      redirectedFrom: Array.from(redirectedFrom).sort(),
      redirectReason,
      splitSuccessors,
    },
    crosswalk,
    judgements,
    lifecycleEvents,
    labels,
    ownershipTree: { parents, subsidiaries },
    derivedUltimateController,
    leadershipAndRoles,
    lobbyingAndFara,
    sanctionsAndExclusions,
    otherRelationships,
    allReceipts: Array.from(allReceiptMap.values()).sort((a, b) => a.rawLocator.localeCompare(b.rawLocator)),
    warnings,
    provenance: {
      releaseId: manifest.releaseId,
      lockSha256: manifest.lockSha256,
      publishedAt: manifest.publishedAt,
      statutoryNotice: manifest.statutoryNotice,
    },
  };
}

// ── CSR Graph Shard Loader ──────────────────────────────────────────────────

/**
 * Parse `spicyentities.rel_type_vocab` JSON array from Parquet key-value metadata.
 */
export function parseRelTypeVocab(keyValueMetadata: Record<string, string>): string[] {
  const raw = keyValueMetadata['spicyentities.rel_type_vocab'];
  if (!raw) {
    throw new SpicyEntitiesClientError('graph_topology.parquet is missing spicyentities.rel_type_vocab metadata');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SpicyEntitiesClientError('Invalid JSON in spicyentities.rel_type_vocab metadata');
  }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) {
    throw new SpicyEntitiesClientError('spicyentities.rel_type_vocab must be an array of strings');
  }
  return parsed;
}

/**
 * Load a browser-safe CSR graph shard (a specific family shard, the optional active CSR
 * graph under `graphArtifacts.active`, or the full topology if `<= 20 MiB`).
 */
export async function loadCsrGraphShard(
  manifest: PublicationV2Manifest,
  family: RelationshipFamily | 'all' | 'active',
  options: ClientRequestOptions & { preferActive?: boolean } = {},
): Promise<CsrGraphIndex> {
  const ga = manifest.graphArtifacts;
  if (!ga) {
    throw new SpicyEntitiesClientError('This publication does not include CSR graphArtifacts.');
  }

  const maxBytes = Math.min(options.maxParquetBytes ?? MAX_PARQUET_BYTES, MAX_PARQUET_BYTES);
  let topoPin: PublicationArtifactPin;
  let nodesPin: PublicationArtifactPin;
  if (family === 'active') {
    if (!ga.active) {
      throw new SpicyEntitiesClientError('This publication does not include active CSR graphArtifacts.');
    }
    topoPin = ga.active.topology;
    nodesPin = ga.active.nodes;
  } else if (family !== 'all' && ga.familyShards[family]) {
    const shard = ga.familyShards[family]!;
    topoPin = shard.topology;
    nodesPin = shard.nodes ?? ga.nodes;
  } else if (
    ga.active &&
    (options.preferActive === true || ga.topology.bytes > maxBytes || ga.nodes.bytes > maxBytes)
  ) {
    topoPin = ga.active.topology;
    nodesPin = ga.active.nodes;
  } else {
    topoPin = ga.topology;
    nodesPin = ga.nodes;
  }

  const [nodesDecoded, topoDecoded] = await Promise.all([
    readVerifiedParquet(nodesPin, manifest.origin, {
      ...options,
      columns: ['node_idx', 'entity_id', 'entity_kind', 'canonical_name', 'strict_degree', 'link_degree', 'hub_class'],
      label: `graph_nodes(${family})`,
    }),
    readVerifiedParquet(topoPin, manifest.origin, {
      ...options,
      columns: ['edge_idx', 'src_idx', 'dst_idx', 'rel_type_id', 'flags'],
      label: `graph_topology(${family})`,
    }),
  ]);

  const vocab = parseRelTypeVocab(topoDecoded.keyValueMetadata);
  return buildCsrGraph(
    nodesDecoded.rows as unknown as GraphNodeRow[],
    topoDecoded.rows as unknown as GraphTopologyRow[],
    vocab,
    { strictValidation: true },
  );
}

// ── Weekly Power-Diff (`spicyentities.power_diff.v1`) ───────────────────────

export interface PowerDiffIndexEntry {
  prevReleaseId: string;
  currReleaseId: string;
  diffId?: string;
  publishedAt?: string;
  url: string;
  sha256?: string;
  bytes?: number;
}

export interface PowerDiffIndex {
  schemaVersion: string;
  entries: PowerDiffIndexEntry[];
}

export interface PowerDiffEntitySummary {
  entity_id: string;
  entity_kind?: string;
  canonical_name: string;
  role_or_kind?: string | null;
}

export interface PowerDiffEdgeChange {
  change_kind: 'added' | 'ended' | 'reopened' | 'newly_conflicted' | string;
  relationship_key: string;
  relationship_type: string;
  subject: PowerDiffEntitySummary;
  object: PowerDiffEntitySummary;
  valid_from?: string | null;
  valid_through?: string | null;
  is_current?: boolean;
  assumed_open?: boolean;
  conflict?: boolean;
  asserted_by?: string | null;
  locators: string[];
}

export interface PowerDiffRedirectItem {
  superseded_id: string;
  current_id: string;
  canonical_name?: string;
  reason?: string | null;
  since?: string | null;
  locators?: string[];
}

export interface PowerDiffSplitItem {
  entity_id: string;
  superseded_id: string;
  entity_kind?: string;
  split_successors: string[];
  successor_ids: string[];
  canonical_name?: string;
  reason?: string | null;
  locators?: string[];
}

export interface PowerDiffV1 {
  schema_version: 'spicyentities.power_diff.v1';
  diff_id: string;
  rollup_granularity: string;
  prev_release: {
    release_id: string;
    lock_sha256?: string;
    published_at?: string;
    as_of?: string | null;
  };
  curr_release: {
    release_id: string;
    lock_sha256?: string;
    published_at?: string;
    as_of?: string | null;
  };
  summary: {
    entities_added: number;
    entities_redirected: number;
    entities_split: number;
    edges_added: number;
    edges_ended: number;
    edges_reopened: number;
    edges_newly_conflicted: number;
    leadership_changes: number;
    ownership_changes: number;
    lobbying_changes: number;
    sanctions_exclusions_changes: number;
  };
  entities_added: PowerDiffEntitySummary[];
  entities_redirected: PowerDiffRedirectItem[];
  entities_split: PowerDiffSplitItem[];
  buckets: {
    ownership: PowerDiffEdgeChange[];
    leadership: PowerDiffEdgeChange[];
    lobbying: PowerDiffEdgeChange[];
    sanctions_exclusions: PowerDiffEdgeChange[];
  };
  locators: string[];
  privacy: {
    audience: 'publishable';
    contains_private_individuals: false;
    statutory_notice?: string;
  };
}

function parseReleaseIdField(
  item: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
  label: string,
): string {
  const hasSnake = item[snakeKey] !== undefined;
  const hasCamel = item[camelKey] !== undefined;
  let snakeVal: string | undefined;
  let camelVal: string | undefined;

  if (hasSnake) {
    if (typeof item[snakeKey] !== 'string' || !item[snakeKey].trim()) {
      throw new SpicyEntitiesClientError(`${label}: invalid ${snakeKey}`);
    }
    snakeVal = item[snakeKey].trim();
  }
  if (hasCamel) {
    if (typeof item[camelKey] !== 'string' || !item[camelKey].trim()) {
      throw new SpicyEntitiesClientError(`${label}: invalid ${camelKey}`);
    }
    camelVal = item[camelKey].trim();
  }
  if (snakeVal !== undefined && camelVal !== undefined && snakeVal !== camelVal) {
    throw new SpicyEntitiesClientError(`${label}: conflicting ${snakeKey} and ${camelKey}`);
  }
  const resolved = snakeVal ?? camelVal;
  if (!resolved) {
    throw new SpicyEntitiesClientError(`${label}: missing prev/curr release ID`);
  }
  return resolved;
}

function parsePowerDiffIndexEntry(
  item: unknown,
  label: string,
  origin: string,
  baseDir: string,
  allowLocalHttp: boolean,
): PowerDiffIndexEntry {
  if (!isPlainObject(item)) {
    throw new SpicyEntitiesClientError(`${label}: expected object`);
  }
  const prevReleaseId = parseReleaseIdField(item, 'prev_release_id', 'prevReleaseId', label);
  const currReleaseId = parseReleaseIdField(item, 'curr_release_id', 'currReleaseId', label);
  let resolvedUrl: string;
  if (item.url !== undefined) {
    resolvedUrl = assertSameOriginUrl(item.url, origin, `${label}.url`, allowLocalHttp);
  } else {
    const relPath =
      item.path !== undefined
        ? validateRelativePath(item.path, `${label}.path`)
        : validateRelativePath(`${prevReleaseId}__to__${currReleaseId}.v1.json`, `${label}.path`);
    resolvedUrl = assertSameOriginUrl(`${baseDir}/${relPath}`, origin, `${label}.url`, allowLocalHttp);
  }
  let sha256: string | undefined;
  if (item.sha256 !== undefined) {
    if (typeof item.sha256 !== 'string' || !HEX64_RE.test(item.sha256)) {
      throw new SpicyEntitiesClientError(`${label}: invalid sha256`);
    }
    sha256 = item.sha256;
  }
  let bytes: number | undefined;
  if (item.bytes !== undefined) {
    if (!isPosSafeInt(item.bytes) || item.bytes > MAX_MANIFEST_BYTES) {
      throw new SpicyEntitiesClientError(`${label}: invalid bytes`);
    }
    bytes = item.bytes;
  }
  return {
    prevReleaseId,
    currReleaseId,
    diffId: typeof item.diff_id === 'string' ? item.diff_id : undefined,
    publishedAt:
      typeof item.published_at === 'string'
        ? item.published_at
        : typeof item.publishedAt === 'string'
          ? item.publishedAt
          : undefined,
    url: resolvedUrl,
    sha256,
    bytes,
  };
}

export function parsePowerDiffIndex(
  raw: unknown,
  indexUrl: string,
  options: { allowLocalHttp?: boolean } = {},
): PowerDiffIndex {
  const allowLocalHttp = options.allowLocalHttp ?? false;
  const parsedUrl = new URL(indexUrl);
  const origin = parsedUrl.origin;
  const baseDir = new URL('./', parsedUrl).href.replace(/\/+$/, '');

  if (!isPlainObject(raw)) {
    throw new SpicyEntitiesClientError('power_diff/index.json must be a JSON object');
  }
  if (raw.audience !== undefined && raw.audience !== 'publishable') {
    throw new SpicyEntitiesClientError(
      `Fail-closed privacy refusal: power_diff/index.json audience=${String(raw.audience)}`,
    );
  }
  for (const listKey of ['diffs', 'entries', 'releases'] as const) {
    if (raw[listKey] !== undefined && !Array.isArray(raw[listKey])) {
      throw new SpicyEntitiesClientError(`power_diff/index.json.${listKey} must be an array`);
    }
  }
  const rawEntries = (raw.diffs ?? raw.entries ?? raw.releases) as unknown[] | undefined;
  if (raw.latest !== undefined && !isPlainObject(raw.latest)) {
    throw new SpicyEntitiesClientError('power_diff/index.json.latest must be an object');
  }
  if (rawEntries === undefined && raw.latest === undefined) {
    throw new SpicyEntitiesClientError('power_diff/index.json missing entries/diffs array');
  }

  const entries: PowerDiffIndexEntry[] = [];
  const seen = new Set<string>();
  const appendUnique = (entry: PowerDiffIndexEntry) => {
    const key = `${entry.prevReleaseId}\0${entry.currReleaseId}\0${entry.url}`;
    if (!seen.has(key)) {
      seen.add(key);
      entries.push(entry);
    }
  };

  if (raw.latest !== undefined) {
    appendUnique(
      parsePowerDiffIndexEntry(raw.latest, 'power_diff/index.json.latest', origin, baseDir, allowLocalHttp),
    );
  }
  if (rawEntries !== undefined) {
    for (let i = 0; i < rawEntries.length; i++) {
      appendUnique(
        parsePowerDiffIndexEntry(rawEntries[i], `power_diff/index.json[${i}]`, origin, baseDir, allowLocalHttp),
      );
    }
  }

  return {
    schemaVersion: typeof raw.schema_version === 'string' ? raw.schema_version : 'spicyentities.power_diff_index.v1',
    entries,
  };
}

function parseNonEmptyStringArray(raw: unknown, label: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SpicyEntitiesClientError(`${label} must be a non-empty array of strings`);
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const val = raw[i];
    if (typeof val !== 'string' || !val.trim()) {
      throw new SpicyEntitiesClientError(`${label}[${i}] must be a non-empty string`);
    }
    out.push(val.trim());
  }
  return out;
}

function parsePowerDiffSplitItem(item: unknown, index: number): PowerDiffSplitItem {
  const prefix = `power_diff.entities_split[${index}]`;
  if (!isPlainObject(item)) {
    throw new SpicyEntitiesClientError(`${prefix} is invalid`);
  }

  const hasEntityId = item.entity_id !== undefined;
  const hasSupersededId = item.superseded_id !== undefined;
  let canonicalId: string | undefined;
  let legacyId: string | undefined;

  if (hasEntityId) {
    if (typeof item.entity_id !== 'string' || !item.entity_id.trim()) {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: entity_id must be a non-empty string`);
    }
    canonicalId = item.entity_id.trim();
  }
  if (hasSupersededId) {
    if (typeof item.superseded_id !== 'string' || !item.superseded_id.trim()) {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: superseded_id must be a non-empty string`);
    }
    legacyId = item.superseded_id.trim();
  }
  if (canonicalId !== undefined && legacyId !== undefined && canonicalId !== legacyId) {
    throw new SpicyEntitiesClientError(`${prefix} is invalid: conflicting entity_id and superseded_id`);
  }
  const entityId = canonicalId ?? legacyId;
  if (!entityId) {
    throw new SpicyEntitiesClientError(`${prefix} is invalid: missing entity_id/superseded_id`);
  }

  const hasSplitSuccessors = item.split_successors !== undefined;
  const hasSuccessorIds = item.successor_ids !== undefined;
  let canonicalSuccs: string[] | undefined;
  let legacySuccs: string[] | undefined;

  if (hasSplitSuccessors) {
    canonicalSuccs = parseNonEmptyStringArray(item.split_successors, `${prefix}.split_successors`);
  }
  if (hasSuccessorIds) {
    legacySuccs = parseNonEmptyStringArray(item.successor_ids, `${prefix}.successor_ids`);
  }
  if (
    canonicalSuccs !== undefined &&
    legacySuccs !== undefined &&
    (canonicalSuccs.length !== legacySuccs.length ||
      canonicalSuccs.some((val, idx) => val !== legacySuccs[idx]))
  ) {
    throw new SpicyEntitiesClientError(
      `${prefix} is invalid: conflicting split_successors and successor_ids`,
    );
  }
  const successors = canonicalSuccs ?? legacySuccs;
  if (!successors) {
    throw new SpicyEntitiesClientError(`${prefix} is invalid: missing split_successors/successor_ids`);
  }

  let entityKind: string | undefined;
  if (item.entity_kind !== undefined) {
    if (typeof item.entity_kind !== 'string' || !item.entity_kind.trim()) {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: entity_kind must be a non-empty string`);
    }
    entityKind = item.entity_kind.trim();
  }

  let canonicalName: string | undefined;
  if (item.canonical_name !== undefined && item.canonical_name !== null) {
    if (typeof item.canonical_name !== 'string') {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: canonical_name must be a string`);
    }
    const trimmed = item.canonical_name.trim();
    if (trimmed) canonicalName = trimmed;
  }

  let reason: string | null | undefined;
  if (item.reason !== undefined) {
    if (item.reason !== null && typeof item.reason !== 'string') {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: reason must be a string or null`);
    }
    reason = item.reason;
  }

  let locators: string[] | undefined;
  if (item.locators !== undefined) {
    if (
      !Array.isArray(item.locators) ||
      !item.locators.every(loc => typeof loc === 'string' && loc.trim().length > 0)
    ) {
      throw new SpicyEntitiesClientError(`${prefix} is invalid: locators must be an array of non-empty strings`);
    }
    locators = item.locators.map(loc => (loc as string).trim());
  }

  const normalized: PowerDiffSplitItem = {
    entity_id: entityId,
    superseded_id: entityId,
    split_successors: [...successors],
    successor_ids: [...successors],
  };
  if (entityKind !== undefined) normalized.entity_kind = entityKind;
  if (canonicalName !== undefined) normalized.canonical_name = canonicalName;
  if (reason !== undefined) normalized.reason = reason;
  if (locators !== undefined) normalized.locators = locators;
  return normalized;
}

export function parsePowerDiffV1(raw: unknown): PowerDiffV1 {
  if (!isPlainObject(raw)) {
    throw new SpicyEntitiesClientError('power_diff payload must be a JSON object');
  }
  if (raw.schema_version !== 'spicyentities.power_diff.v1') {
    throw new SpicyEntitiesClientError(
      `Unsupported power_diff schema_version "${String(raw.schema_version)}"`,
    );
  }
  if (!isPlainObject(raw.privacy) || raw.privacy.audience !== 'publishable' || raw.privacy.contains_private_individuals !== false) {
    throw new SpicyEntitiesClientError(
      'Fail-closed privacy refusal: power_diff requires privacy.audience === "publishable" and contains_private_individuals === false',
    );
  }
  if (!isPlainObject(raw.summary)) {
    throw new SpicyEntitiesClientError('power_diff missing summary object');
  }
  const summaryKeys = [
    'entities_added',
    'entities_redirected',
    'entities_split',
    'edges_added',
    'edges_ended',
    'edges_reopened',
    'edges_newly_conflicted',
    'leadership_changes',
    'ownership_changes',
    'lobbying_changes',
    'sanctions_exclusions_changes',
  ] as const;
  for (const key of summaryKeys) {
    if (!isNonNegSafeInt(raw.summary[key])) {
      throw new SpicyEntitiesClientError(`power_diff.summary.${key}: invalid integer count`);
    }
  }
  if (!isPlainObject(raw.prev_release) || typeof raw.prev_release.release_id !== 'string' || !raw.prev_release.release_id.trim()) {
    throw new SpicyEntitiesClientError('power_diff missing valid prev_release.release_id');
  }
  if (!isPlainObject(raw.curr_release) || typeof raw.curr_release.release_id !== 'string' || !raw.curr_release.release_id.trim()) {
    throw new SpicyEntitiesClientError('power_diff missing valid curr_release.release_id');
  }
  if (!Array.isArray(raw.entities_redirected)) {
    throw new SpicyEntitiesClientError('power_diff.entities_redirected must be an array');
  }
  for (let i = 0; i < raw.entities_redirected.length; i++) {
    const item = raw.entities_redirected[i];
    if (
      !isPlainObject(item) ||
      typeof item.superseded_id !== 'string' ||
      !item.superseded_id.trim() ||
      typeof item.current_id !== 'string' ||
      !item.current_id.trim()
    ) {
      throw new SpicyEntitiesClientError(`power_diff.entities_redirected[${i}] is invalid`);
    }
  }
  if (!Array.isArray(raw.entities_split)) {
    throw new SpicyEntitiesClientError('power_diff.entities_split must be an array');
  }
  const normalizedSplits: PowerDiffSplitItem[] = [];
  for (let i = 0; i < raw.entities_split.length; i++) {
    normalizedSplits.push(parsePowerDiffSplitItem(raw.entities_split[i], i));
  }
  if (!isPlainObject(raw.buckets)) {
    throw new SpicyEntitiesClientError('power_diff missing buckets object');
  }
  for (const b of ['ownership', 'leadership', 'lobbying', 'sanctions_exclusions'] as const) {
    if (!Array.isArray(raw.buckets[b])) {
      throw new SpicyEntitiesClientError(`power_diff.buckets.${b} must be an array`);
    }
  }
  return {
    ...(raw as unknown as PowerDiffV1),
    entities_split: normalizedSplits,
  };
}

export async function fetchPowerDiffIndex(
  indexUrl = DEFAULT_POWER_DIFF_INDEX_URL,
  options: ClientRequestOptions = {},
): Promise<PowerDiffIndex> {
  const allowLocalHttp = options.allowLocalHttp ?? false;
  const parsed = new URL(indexUrl);
  const raw = await fetchStrictJson(indexUrl, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    maxBytes: MAX_MANIFEST_BYTES,
    expectedOrigin: parsed.origin,
    allowLocalHttp,
    label: 'power_diff/index.json',
  });
  return parsePowerDiffIndex(raw, indexUrl, { allowLocalHttp });
}

export async function fetchPowerDiff(
  diffUrl: string,
  expectedOrigin: string,
  options: ClientRequestOptions & { expectedSha256?: string } = {},
): Promise<PowerDiffV1> {
  const raw = await fetchStrictJson(diffUrl, {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    maxBytes: MAX_MANIFEST_BYTES,
    expectedOrigin,
    expectedSha256: options.expectedSha256,
    allowLocalHttp: options.allowLocalHttp,
    label: 'power_diff.v1.json',
  });
  return parsePowerDiffV1(raw);
}

/**
 * Load primary-source filing receipts (`relationship_episodes.evidence_locator`) for a specific
 * hop between two entities in Six Degrees of Power.
 */
export async function loadEdgeReceipts(
  manifest: PublicationV2Manifest,
  entityA: string,
  entityB: string,
  relationshipType: string,
  options: ClientRequestOptions = {},
): Promise<EvidenceReceipt[]> {
  if (!isValidEntityId(entityA) || !isValidEntityId(entityB)) return [];
  if (!manifest.tables.projected_relationships || !manifest.tables.relationship_episodes) return [];

  const relRows = await readPublishableTableRows(manifest, 'projected_relationships', {
    ...options,
    partFilter: part => {
      const rt = part.partitionValues.relationship_type;
      return !rt || rt === relationshipType;
    },
  });

  const matchedKeys = new Set<string>();
  for (const r of relRows) {
    const rtype = String(r.relationship_type ?? '').trim();
    if (relationshipType && rtype !== relationshipType) continue;
    const s = String(r.subject_entity_id ?? '').trim();
    const o = String(r.object_entity_id ?? '').trim();
    if ((s === entityA && o === entityB) || (s === entityB && o === entityA)) {
      const rk = String(r.relationship_key ?? '').trim();
      if (rk) matchedKeys.add(rk);
    }
  }
  if (matchedKeys.size === 0) return [];

  const epRows = await readPublishableTableRows(manifest, 'relationship_episodes', {
    ...options,
    partFilter: part => {
      const rt = part.partitionValues.relationship_type;
      return !rt || rt === relationshipType;
    },
  });

  const receipts = new Map<string, EvidenceReceipt>();
  for (const r of epRows) {
    const rk = String(r.relationship_key ?? '').trim();
    if (!matchedKeys.has(rk)) continue;
    const loc = String(r.evidence_locator ?? '').trim();
    if (!loc) continue;
    const ordRaw = typeof r.episode_ordinal === 'bigint' ? Number(r.episode_ordinal) : r.episode_ordinal;
    receipts.set(loc, {
      ...parseEvidenceLocator(loc),
      assertedBy: r.asserted_by == null || !String(r.asserted_by).trim() ? null : String(r.asserted_by).trim(),
      episodeOrdinal: isPosSafeInt(ordRaw) ? ordRaw : null,
      validFrom: r.valid_from == null || !String(r.valid_from).trim() ? null : String(r.valid_from).trim(),
      validThrough: r.valid_through == null || !String(r.valid_through).trim() ? null : String(r.valid_through).trim(),
      endKind: r.end_kind == null || !String(r.end_kind).trim() ? null : String(r.end_kind).trim(),
      datePrecision: r.date_precision == null || !String(r.date_precision).trim() ? null : String(r.date_precision).trim(),
      dateBasis: r.date_basis == null || !String(r.date_basis).trim() ? null : String(r.date_basis).trim(),
      observedAt: r.observed_at == null || !String(r.observed_at).trim() ? null : String(r.observed_at).trim(),
    });
  }
  return Array.from(receipts.values()).sort((a, b) => a.rawLocator.localeCompare(b.rawLocator));
}

export interface DirectoryEntityItem {
  entityId: string;
  canonicalName: string;
  entityKind: 'organization' | 'person' | 'government_unit';
  isTier2Ref: boolean;
  strictDegree: number;
  matchedLabel?: string;
}

export interface LoadDirectoryOptions extends ClientRequestOptions {
  /** Maximum rows to hydrate into initial autocomplete directory (default 15,000). */
  maxItems?: number;
  /** Maximum cumulative bytes fetched across sharded directory parts (default 12 MiB). */
  maxTotalBytes?: number;
}

const DIRECTORY_SOURCE_PRIORITY: Readonly<Record<string, number>> = {
  organizations: 0,
  people: 1,
  entity_labels: 2,
  entity_identifiers: 3,
  entity_redirects: 4,
};

function orderSearchParts(parts: readonly PublicationPartPin[], preferredSources?: ReadonlySet<string>): PublicationPartPin[] {
  return [...parts].sort((a, b) => {
    const sa = a.partitionValues.source_id ?? '';
    const sb = b.partitionValues.source_id ?? '';
    if (preferredSources) {
      const pa = preferredSources.has(sa) ? 0 : 1;
      const pb = preferredSources.has(sb) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    const ra = DIRECTORY_SOURCE_PRIORITY[sa] ?? 5;
    const rb = DIRECTORY_SOURCE_PRIORITY[sb] ?? 5;
    if (ra !== rb) return ra - rb;
    return a.partId.localeCompare(b.partId);
  });
}

const MAX_SEARCH_SHARD_CACHE_ENTRIES = 16;
const searchShardRowCache = new Map<string, Record<string, unknown>[]>();

function cacheSearchShardRows(cacheKey: string, rows: Record<string, unknown>[]): void {
  if (searchShardRowCache.has(cacheKey)) searchShardRowCache.delete(cacheKey);
  searchShardRowCache.set(cacheKey, rows);
  while (searchShardRowCache.size > MAX_SEARCH_SHARD_CACHE_ENTRIES) {
    const oldest = searchShardRowCache.keys().next().value;
    if (oldest !== undefined) searchShardRowCache.delete(oldest);
  }
}

function isMatchingAliasRow(r: Record<string, unknown>): boolean {
  return String(r.label_kind ?? '').trim().toLowerCase() === 'matching_alias';
}

function selectBalancedSearchParts(
  parts: readonly PublicationPartPin[],
  preferredOrder: readonly string[],
  maxParts: number,
): PublicationPartPin[] {
  const bySource = new Map<string, PublicationPartPin[]>();
  for (const part of parts) {
    const src = part.partitionValues.source_id ?? '';
    let bucket = bySource.get(src);
    if (!bucket) {
      bucket = [];
      bySource.set(src, bucket);
    }
    bucket.push(part);
  }
  for (const bucket of bySource.values()) {
    bucket.sort((a, b) => a.partId.localeCompare(b.partId));
  }
  const sourceOrder = [
    ...preferredOrder.filter(s => bySource.has(s)),
    ...Array.from(bySource.keys())
      .filter(s => !preferredOrder.includes(s))
      .sort((a, b) => (DIRECTORY_SOURCE_PRIORITY[a] ?? 5) - (DIRECTORY_SOURCE_PRIORITY[b] ?? 5) || a.localeCompare(b)),
  ];

  // Round-robin across source buckets so multi-bucket organizations never starve people or entity_labels.
  const selected: PublicationPartPin[] = [];
  const cursors = new Map<string, number>();
  while (selected.length < maxParts) {
    let progressed = false;
    for (const src of sourceOrder) {
      if (selected.length >= maxParts) break;
      const bucket = bySource.get(src)!;
      const idx = cursors.get(src) ?? 0;
      if (idx < bucket.length) {
        selected.push(bucket[idx]);
        cursors.set(src, idx + 1);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return selected;
}

function appendDirectoryRow(
  r: Record<string, unknown>,
  seen: Set<string>,
  out: DirectoryEntityItem[],
  maxItems: number,
): void {
  if (out.length >= maxItems) return;
  if (Object.hasOwn(r, 'audience') && r.audience !== 'publishable') return;
  if (isMatchingAliasRow(r)) return; // P5 D6: matching_alias tokens must never surface in autocomplete
  const eid = String(r.entity_id ?? '').trim();
  if (!isValidEntityId(eid) || seen.has(eid)) return;
  const rawName = String(r.canonical_name ?? r.title ?? r.label ?? eid).trim() || eid;
  seen.add(eid);
  out.push({
    entityId: eid,
    canonicalName: rawName,
    entityKind: entityKindFromId(eid),
    isTier2Ref: isTier2ReferenceId(eid),
    strictDegree: typeof r.strict_degree === 'number' ? r.strict_degree : Number(r.strict_degree ?? 0),
  });
}

/**
 * Load compact searchable entity entries for Dossier & Six Degrees autocomplete pickers.
 * - Prefers `graphArtifacts.nodes` (using full SHA-256 verified decode when `<= 20 MiB`, or
 *   bounded HTTP Byte-Range reads when `> 20 MiB`).
 * - Falls back cleanly to sharded `searchEntities` in `publication.v2.json`: prioritizes
 *   `organizations` and `people` partitions, projects only compact columns, excludes
 *   `matching_alias` tokens, and uses bounded HTTP Byte-Range reads for shards exceeding
 *   `20 MiB` instead of silently skipping them.
 */
export async function loadEntityDirectory(
  manifest: PublicationV2Manifest,
  options: LoadDirectoryOptions = {},
): Promise<DirectoryEntityItem[]> {
  const maxBytes = Math.min(options.maxParquetBytes ?? MAX_PARQUET_BYTES, MAX_PARQUET_BYTES);
  const maxItems = Math.max(10, Math.min(50_000, Math.trunc(options.maxItems ?? 15_000)));
  const maxTotalBytes = Math.max(
    256 * 1024,
    Math.min(options.maxTotalBytes ?? 12 * 1024 * 1024, MAX_PARQUET_BYTES),
  );
  const seen = new Set<string>();
  const out: DirectoryEntityItem[] = [];

  if (manifest.graphArtifacts) {
    const nodesPin = manifest.graphArtifacts.nodes;
    const nodeCols = ['entity_id', 'entity_kind', 'canonical_name', 'strict_degree'];
    if (nodesPin.bytes <= maxBytes) {
      const decoded = await readVerifiedParquet(nodesPin, manifest.origin, {
        ...options,
        columns: nodeCols,
        label: 'graph_nodes(directory)',
      });
      for (const r of decoded.rows) {
        appendDirectoryRow(r, seen, out, maxItems);
        if (out.length >= maxItems) break;
      }
      return out;
    }
    try {
      const decoded = await readBoundedParquetRows(nodesPin, manifest.origin, {
        ...options,
        columns: nodeCols,
        rowStart: 0,
        rowEnd: maxItems,
        maxRangeBudgetBytes: maxTotalBytes,
        label: 'graph_nodes(directory:range)',
      });
      for (const r of decoded.rows) {
        appendDirectoryRow(r, seen, out, maxItems);
        if (out.length >= maxItems) break;
      }
      if (out.length > 0) return out;
    } catch {
      // Fall through to sharded searchEntities if Range requests are unavailable on graph_nodes.
    }
  }

  if (manifest.searchEntities) {
    const primarySources = new Set(['organizations', 'people', '']);
    const orderedParts = orderSearchParts(manifest.searchEntities.parts, primarySources);
    const searchCols = ['entity_id', 'canonical_name', 'title', 'entity_kind', 'label_kind', 'audience'];
    let bytesBudgetRemaining = maxTotalBytes;

    for (const part of orderedParts) {
      if (out.length >= maxItems || bytesBudgetRemaining <= 64 * 1024) break;
      const partSource = part.partitionValues.source_id ?? '';
      // Skip non-primary auxiliary partitions once we already populated primary entities.
      if (partSource && !primarySources.has(partSource) && out.length > 0) continue;

      if (part.bytes <= maxBytes && part.bytes <= bytesBudgetRemaining) {
        const decoded = await readVerifiedParquet(part, manifest.origin, {
          ...options,
          columns: searchCols,
          label: `searchEntities/${part.partId}`,
        });
        bytesBudgetRemaining = Math.max(0, bytesBudgetRemaining - part.bytes);
        for (const r of decoded.rows) {
          appendDirectoryRow(r, seen, out, maxItems);
          if (out.length >= maxItems) break;
        }
      } else {
        // Bounded HTTP Range prefix read for oversized (> 20 MiB) or budget-exceeding v2 shards.
        try {
          const perPartRowCap = Math.min(maxItems - out.length, 4000);
          const perPartBudget = Math.min(bytesBudgetRemaining, 4 * 1024 * 1024);
          const decoded = await readBoundedParquetRows(part, manifest.origin, {
            ...options,
            columns: searchCols,
            rowStart: 0,
            rowEnd: perPartRowCap,
            maxRangeBudgetBytes: perPartBudget,
            label: `searchEntities/${part.partId}(range)`,
          });
          bytesBudgetRemaining = Math.max(0, bytesBudgetRemaining - decoded.bytesRead);
          for (const r of decoded.rows) {
            appendDirectoryRow(r, seen, out, maxItems);
            if (out.length >= maxItems) break;
          }
        } catch {
          // Continue to sibling shard if this shard rejects Range or exceeds budget.
        }
      }
    }
    return out;
  }

  return [];
}

export interface SearchEntityShardsOptions extends ClientRequestOptions {
  limit?: number;
  maxPartsToScan?: number;
  maxRangeBudgetBytes?: number;
  maxRowsPerOversizedPart?: number;
  bypassCache?: boolean;
}

/**
 * Perform a bounded on-demand prefix/substring lookup across `publication.v2.json` sharded
 * `searchEntities` parts (including shards larger than `20 MiB` via HTTP Byte-Range reads).
 * Enforces a single cumulative byte budget across all scanned parts, balances coverage across
 * `organizations`/`people`/`entity_labels`, excludes `matching_alias` tokens, and caches
 * decoded shard slices in a bounded LRU keyed by `(releaseId, partId, sha256)`.
 */
export async function searchEntityShards(
  manifest: PublicationV2Manifest,
  query: string,
  options: SearchEntityShardsOptions = {},
): Promise<DirectoryEntityItem[]> {
  const trimmed = query.trim();
  if (!trimmed || !manifest.searchEntities) return [];
  const qLower = trimmed.toLowerCase();
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 12)));
  const maxBytes = Math.min(options.maxParquetBytes ?? MAX_PARQUET_BYTES, MAX_PARQUET_BYTES);
  const maxParts = Math.max(1, Math.min(12, Math.trunc(options.maxPartsToScan ?? 6)));
  let bytesBudgetRemaining = Math.max(
    128 * 1024,
    Math.min(options.maxRangeBudgetBytes ?? 6 * 1024 * 1024, MAX_PARQUET_BYTES),
  );
  const maxRowsPerOversizedPart = Math.max(250, Math.min(20_000, Math.trunc(options.maxRowsPerOversizedPart ?? 4000)));

  const looksLikeEntityId = /^(?:org|person|gov_unit|ref_org|ref_person):/i.test(trimmed);
  const looksLikeCode = /^[A-Z0-9_-]{4,24}$/i.test(trimmed) && /\d/.test(trimmed);
  const preferredOrder = looksLikeEntityId
    ? ['organizations', 'people', 'entity_redirects', '']
    : looksLikeCode
      ? ['entity_identifiers', 'organizations', 'people', '']
      : ['organizations', 'people', 'entity_labels', ''];

  const parts = selectBalancedSearchParts(manifest.searchEntities.parts, preferredOrder, maxParts);
  const cols = ['entity_id', 'canonical_name', 'title', 'label', 'label_kind', 'source_identifier', 'audience'];

  const scored = new Map<string, { item: DirectoryEntityItem; score: number }>();

  for (const part of parts) {
    if (options.signal?.aborted) break;
    const isFullEligible = part.bytes <= maxBytes && part.bytes <= bytesBudgetRemaining;
    const modeTag = isFullEligible ? 'full' : `range:${maxRowsPerOversizedPart}`;
    const cacheKey = `${manifest.releaseId}\0${part.partId}\0${part.sha256}\0${modeTag}`;

    let rows: Record<string, unknown>[] | undefined = options.bypassCache
      ? undefined
      : searchShardRowCache.get(cacheKey);
    if (rows) {
      // Refresh LRU recency.
      cacheSearchShardRows(cacheKey, rows);
    } else {
      if (bytesBudgetRemaining < 64 * 1024) break;
      try {
        if (isFullEligible) {
          const decoded = await readVerifiedParquet(part, manifest.origin, {
            ...options,
            columns: cols,
            label: `searchEntities/${part.partId}`,
          });
          bytesBudgetRemaining = Math.max(0, bytesBudgetRemaining - part.bytes);
          rows = decoded.rows;
        } else {
          const decoded = await readBoundedParquetRows(part, manifest.origin, {
            ...options,
            columns: cols,
            rowStart: 0,
            rowEnd: maxRowsPerOversizedPart,
            maxRangeBudgetBytes: bytesBudgetRemaining,
            label: `searchEntities/${part.partId}(range)`,
          });
          bytesBudgetRemaining = Math.max(0, bytesBudgetRemaining - decoded.bytesRead);
          rows = decoded.rows;
        }
        if (!options.bypassCache) {
          cacheSearchShardRows(cacheKey, rows);
        }
      } catch {
        continue;
      }
    }

    for (const r of rows) {
      if (Object.hasOwn(r, 'audience') && r.audience !== 'publishable') continue;
      if (isMatchingAliasRow(r)) continue; // P5 D6: never leak matching_alias into search results
      const eid = String(r.entity_id ?? '').trim();
      if (!isValidEntityId(eid)) continue;
      const cname = String(r.canonical_name ?? r.title ?? eid).trim() || eid;
      const labelText = r.label == null ? '' : String(r.label).trim();
      const identText = r.source_identifier == null ? '' : String(r.source_identifier).trim();

      const eidLow = eid.toLowerCase();
      const nameLow = cname.toLowerCase();
      const labelLow = labelText.toLowerCase();
      const identLow = identText.toLowerCase();

      let score = 0;
      let matchedLabel: string | undefined;
      if (eidLow === qLower || identLow === qLower) {
        score = 1000;
        if (identText && identLow === qLower) matchedLabel = identText;
      } else if (nameLow === qLower) {
        score = 900;
      } else if (nameLow.startsWith(qLower)) {
        score = 700;
      } else if (eidLow.startsWith(qLower) || (identLow && identLow.startsWith(qLower))) {
        score = 650;
        if (identText && identLow.startsWith(qLower)) matchedLabel = identText;
      } else if (labelLow && labelLow.includes(qLower)) {
        score = labelLow.startsWith(qLower) ? 580 : 420;
        matchedLabel = labelText;
      } else if (nameLow.includes(qLower)) {
        score = 450;
      } else if (eidLow.includes(qLower)) {
        score = 350;
      } else {
        continue;
      }

      const prev = scored.get(eid);
      if (!prev || score > prev.score) {
        scored.set(eid, {
          score,
          item: {
            entityId: eid,
            canonicalName: cname,
            entityKind: entityKindFromId(eid),
            isTier2Ref: isTier2ReferenceId(eid),
            strictDegree: 0,
            matchedLabel,
          },
        });
      }
    }
    if (scored.size >= limit * 3) break;
  }

  return Array.from(scored.values())
    .sort((a, b) => b.score - a.score || a.item.canonicalName.localeCompare(b.item.canonicalName))
    .slice(0, limit)
    .map(entry => entry.item);
}
