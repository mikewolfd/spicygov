import {bindFecCompatibility, fecNavigation, loadFecCompatibility, type FecCompatibility} from './fec-compatibility';
import { usableNavigation, type Navigation } from './navigation';
import { lobbyingNavigation } from './lobbying-navigation';
import { loadingMetadata, parseMetadata, validDate, type Source, type Join, type MetadataBundle, type MetadataStatus, type TableMetadataState } from "./metadata";
import { DATA_BASE, generationEvidence, type PublicationEvidence } from './publication-evidence';
import { bindExtraTables, extraMetadataMatches } from './separate-publications';
import { tablePurpose, tableTitle } from './catalog-copy';
export { publicationDate, tableMetadataMessage, metadataMessage } from "./metadata";
export type { Join, MetadataStatus } from "./metadata";
export { DATA_BASE } from './publication-evidence';
export type Row = Record<string, unknown>;
export type Filter = { column: string; value: string; values?: string[]; isNull?: true };
export type Member = { url: string; rows: number; byteSize: number; sha256?: string; etag?: string };
export type KeyIndexRef = {
  url: string;
  byteSize: number;
  rows: number;
  sha256: string;
  etag?: string;
  columns: string[];
};
export type MemberManifestRef = { key: string; sha256: string; byteSize: number };
export type CoverageInput = { id: string; url: string; rows: number; byteSize: number; sha256: string; etag: string };
export type RulemakingSnapshot = {
  pointer: Record<string, unknown>; manifestDefinitionDigest: string; generationId: string;
  subjects: { key: string; rows: number; byteSize: number; sha256: string }[];
  receipts: { key: string; rows: number; byteSize: number; sha256: string };
};
export type Dataset = {
  id: string;
  label: string;
  summary: string;
  coverage: string;
  kind: string;
  category?: string;
  rowUnit?: string;
  grain?: string;
  quality?: string;
  rows: number;
  bytes: number;
  columns: { name: string; type: string; description: string }[];
  members: Member[];
  partitionColumns?: string[];
  memberCount?: number;
  memberManifest?: MemberManifestRef;
  prefix?: string;
  coverageInputs?: CoverageInput[];
  rulemakingSnapshot?: RulemakingSnapshot;
  published?: string;
  artifactDigest?: string;
  logicalId?: string;
  physicalColumns?: Dataset['columns'];
  fecCompatibility?: FecCompatibility;
  publication?: PublicationEvidence;
  publicationIdentity?: string;
  recordsAvailable?: boolean;
  metadataState: TableMetadataState;
  sources: Source[];
  inputs: string[];
  transformation?: string;
  modelGenerated: boolean;
  emptyReason?: string;
  joinAudit?: { status: string; reason: string };
  connectionNotes: string[];
  recordIdentity?: import('./metadata').RecordIdentity;
  keyIndex?: KeyIndexRef;
  group: string;
  family: string;
};
export const pretty = (s: string) =>
  s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
export const isProcessingEvidence = (table: Pick<Dataset, 'category'>) => table.category === 'processing_evidence';
export const supportingSections = {
  collection: { label: 'Collection status', eyebrow: 'COLLECTION STATUS', summary: 'Saved collection and processing results. Counts describe recorded work, not source completeness.', link: 'Inspect collection status →' },
  evidence: { label: 'Source evidence', eyebrow: 'SOURCE EVIDENCE', summary: 'Links between records and the saved material used to produce or interpret them.', link: 'Inspect source evidence →' },
  reference: { label: 'Reference data', eyebrow: 'REFERENCE DATA', summary: 'Source directories and filing layouts that explain where data comes from and what its fields mean.', link: 'Inspect reference data →' },
} as const;
export type SupportingSection = keyof typeof supportingSections;
export function supportingSection(table: Pick<Dataset, 'category'>): SupportingSection | undefined {
  switch (table.category) {
    case 'processing_evidence': case 'diagnostics': return 'collection';
    case 'source_evidence': return 'evidence';
    case 'reference_data': return 'reference';
  }
}
export const recordDatasets = (tables: Dataset[]) => tables.filter(table => !supportingSection(table));
export const tableCountUnit = (table: Pick<Dataset, 'category' | 'rowUnit'>) => table.rowUnit || (supportingSection(table) ? 'rows' : 'records');
export function tableEyebrow(table?: Pick<Dataset, 'category'>): string {
  const section = table && supportingSection(table);
  return section ? supportingSections[section].eyebrow : table?.category === 'source_data' ? 'ORIGINAL SOURCE RECORDS' : 'FOLLOW THE PUBLIC RECORD';
}
export const count = (n: number) => new Intl.NumberFormat("en-US").format(n);
export const compact = (n: number) =>
  new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
export function groupFor(id: string) {
  if (id.startsWith("scorecard")) return "Congress";
  if (
    [
      "diff_summaries",
      "financial_changes",
      "section_classifications",
      "section_diffs",
      "section_diff_items",
      "public_activity_events",
      "crs_reports",
      "crs_report_files",
      "press_releases",
      "report_sections",
      "record_issues",
      "treaties",
      "nominations",
      "house_activity_reports",
      "house_communications",
      "house_disclosure_amendment_links",
      "house_disclosure_filings",
      "house_disclosure_pages",
      "house_disclosure_reports",
      "house_disclosure_transactions",
      "senate_disclosure_reports",
      "senate_disclosure_transactions",
    ].includes(id)
  )
    return "Congress";
  if (/^(laws|law_|table3)/.test(id)) return "Law & courts";
  if (
    /^(bill|congress|member|committee|amendment|cbo|roll_call|vote|hearing)/.test(
      id,
    )
  )
    return "Congress";
  if (/^(fec|campaign|candidate|election)/.test(id)) return "Elections";
  if (/^(us_code|usc|cfr|ecfr|public_law|statute|court|supreme)/.test(id))
    return "Law & courts";
  return "Regulation";
}
const FAMILY_ID_RE = /^[a-z][a-z0-9_-]*$/;
const GENERATION_PREFIX_RE = /^generations\/[a-z][a-z0-9_-]*\/[0-9a-f]{64}$/;
const MANIFEST_KEY_RE = /^[a-z][a-z0-9_.-]*\.json$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const PARTITION_COL_RE = /^[a-z][a-z0-9_-]*$/;
const PARTITION_VAL_RE = /^[A-Za-z0-9_.-]+$/;
const PART_FILE_RE = /^part-\d{6}\.parquet$/;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

function isSafeManifestRef(value: unknown): value is MemberManifestRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  const keys = Object.keys(ref);
  if (keys.length !== 3 || !("key" in ref) || !("sha256" in ref) || !("byteSize" in ref)) return false;
  return (
    typeof ref.key === "string" &&
    !ref.key.includes("..") &&
    MANIFEST_KEY_RE.test(ref.key) &&
    typeof ref.sha256 === "string" &&
    DIGEST_RE.test(ref.sha256) &&
    typeof ref.byteSize === "number" &&
    Number.isSafeInteger(ref.byteSize) &&
    ref.byteSize >= 1 &&
    ref.byteSize <= MAX_MANIFEST_BYTES
  );
}

async function sha256Digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "sha256:" +
    [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

async function fetchPinnedManifest(
  url: string,
  ref: MemberManifestRef,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (!isSafeManifestRef(ref))
    throw new Error("The dataset member manifest reference is invalid.");
  const response = await fetch(url, { signal, cache: "force-cache" });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`The dataset member manifest could not be reached (${response.status}).`);
  }
  const limit = Math.min(ref.byteSize, MAX_MANIFEST_BYTES);
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_MANIFEST_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error("The dataset member manifest exceeds its byte limit.");
  }
  let bytes: ArrayBuffer;
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => {});
          throw new Error("The dataset member manifest exceeds its byte limit.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    bytes = merged.buffer;
  } else {
    bytes = await response.arrayBuffer();
  }
  if (bytes.byteLength !== ref.byteSize || bytes.byteLength > MAX_MANIFEST_BYTES)
    throw new Error("The dataset member manifest size differs from the publication index.");
  if ((await sha256Digest(bytes)) !== ref.sha256)
    throw new Error("The dataset member manifest digest differs from the publication index.");
  return bytes;
}

export async function parseExternalTableMembers(
  tableKey: string,
  table: {
    rows: number;
    byteSize: number;
    columns: [string, string][];
    partitionColumns?: string[];
    memberCount?: number;
    memberManifest?: MemberManifestRef;
  },
  prefix: string,
  manifestBytes: ArrayBuffer,
  dataBase = DATA_BASE,
): Promise<Member[]> {
  if (typeof prefix !== "string" || !GENERATION_PREFIX_RE.test(prefix))
    throw new Error(`Invalid generation prefix for ${tableKey}.`);
  if (!isSafeManifestRef(table.memberManifest))
    throw new Error(`Invalid memberManifest reference for ${tableKey}.`);
  if (!Number.isSafeInteger(table.memberCount) || (table.memberCount ?? 0) < 1)
    throw new Error(`Invalid memberCount for ${tableKey}.`);
  const partCols = table.partitionColumns;
  const declaredCols = new Set(table.columns.map(([name]) => name));
  if (
    !Array.isArray(partCols) ||
    !partCols.length ||
    new Set(partCols).size !== partCols.length ||
    !partCols.every((col) => typeof col === "string" && PARTITION_COL_RE.test(col) && declaredCols.has(col))
  ) {
    throw new Error(`Invalid partitionColumns for ${tableKey}.`);
  }
  if (manifestBytes.byteLength !== table.memberManifest.byteSize || manifestBytes.byteLength > MAX_MANIFEST_BYTES)
    throw new Error(`Member manifest byteSize mismatch for ${tableKey}.`);
  if ((await sha256Digest(manifestBytes)) !== table.memberManifest.sha256)
    throw new Error(`Member manifest digest mismatch for ${tableKey}.`);
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)) as Record<string, unknown>;
  if (
    !doc ||
    typeof doc !== "object" ||
    doc.format !== "spicy-artifact-members" ||
    doc.formatVersion !== "1.0" ||
    !Array.isArray(doc.members)
  ) {
    throw new Error(`Unsupported member manifest format for ${tableKey}.`);
  }
  const tableName = tableKey.replace(/\.parquet$/, "");
  const tablePrefix = `${tableName}/`;
  const matched: { objectKey: string; sha256: string; byteSize: number; recordCount: number }[] = [];
  for (const raw of doc.members) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`Malformed member manifest entry for ${tableKey}.`);
    const item = raw as Record<string, unknown>;
    if (item.role !== "table") continue;
    if (typeof item.objectKey !== "string" || item.objectKey === "etl_receipts.parquet") continue;
    if (item.objectKey !== tableKey && !item.objectKey.startsWith(tablePrefix)) continue;
    if (
      typeof item.sha256 !== "string" ||
      !DIGEST_RE.test(item.sha256) ||
      typeof item.byteSize !== "number" ||
      !Number.isSafeInteger(item.byteSize) ||
      item.byteSize < 0 ||
      typeof item.recordCount !== "number" ||
      !Number.isSafeInteger(item.recordCount) ||
      item.recordCount < 0
    ) {
      throw new Error(`Invalid member descriptor in manifest for ${tableKey}.`);
    }
    matched.push({
      objectKey: item.objectKey,
      sha256: item.sha256,
      byteSize: item.byteSize,
      recordCount: item.recordCount,
    });
  }
  matched.sort((a, b) => (a.objectKey < b.objectKey ? -1 : a.objectKey > b.objectKey ? 1 : 0));
  if (matched.length !== table.memberCount)
    throw new Error(`Member manifest count differs from publication index for ${tableKey}.`);
  const seen = new Set<string>();
  let totalRows = 0;
  let totalBytes = 0;
  const members: Member[] = [];
  for (const item of matched) {
    if (seen.has(item.objectKey)) throw new Error(`Duplicate member key in manifest for ${tableKey}.`);
    seen.add(item.objectKey);
    const segments = item.objectKey.split("/");
    if (segments.length !== partCols.length + 2 || segments[0] !== tableName)
      throw new Error(`Member key differs from declared partitionColumns for ${tableKey}.`);
    const fileName = segments[segments.length - 1];
    if (!PART_FILE_RE.test(fileName))
      throw new Error(`Invalid split member filename in manifest for ${tableKey}.`);
    for (let i = 0; i < partCols.length; i++) {
      const seg = segments[i + 1];
      const eq = seg.indexOf("=");
      if (eq < 1) throw new Error(`Invalid partition directory in manifest for ${tableKey}.`);
      const col = seg.slice(0, eq);
      const val = seg.slice(eq + 1);
      if (col !== partCols[i] || !PARTITION_VAL_RE.test(val) || val === "." || val === "..")
        throw new Error(`Member key differs from its declared partition for ${tableKey}.`);
    }
    totalRows += item.recordCount;
    totalBytes += item.byteSize;
    members.push({
      url: `${dataBase}/${prefix}/${item.objectKey}`,
      rows: item.recordCount,
      byteSize: item.byteSize,
      sha256: item.sha256,
    });
  }
  if (totalRows !== table.rows || totalBytes !== table.byteSize)
    throw new Error(`Member manifest totals differ from publication index for ${tableKey}.`);
  return members;
}

export async function ensureTableMembers(table: Dataset, signal?: AbortSignal): Promise<Dataset> {
  if (table.members.length > 0 || !table.memberManifest) return table;
  if (typeof table.prefix !== "string" || !GENERATION_PREFIX_RE.test(table.prefix))
    throw new Error(`Invalid generation prefix for ${table.id}.`);
  if (table.family && table.artifactDigest) {
    if (
      !FAMILY_ID_RE.test(table.family) ||
      !DIGEST_RE.test(table.artifactDigest) ||
      table.prefix !== `generations/${table.family}/${table.artifactDigest.slice(7)}`
    ) {
      throw new Error(`Generation prefix differs from artifact identity for ${table.id}.`);
    }
  }
  if (!isSafeManifestRef(table.memberManifest))
    throw new Error(`Invalid memberManifest reference for ${table.id}.`);
  const url = `${DATA_BASE}/${table.prefix}/${table.memberManifest.key}`;
  const bytes = await fetchPinnedManifest(url, table.memberManifest, signal);
  const members = await parseExternalTableMembers(
    `${table.id}.parquet`,
    {
      rows: table.rows,
      byteSize: table.bytes,
      columns: (table.physicalColumns ?? table.columns).map((c) => [c.name, c.type] as [string, string]),
      partitionColumns: table.partitionColumns,
      memberCount: table.memberCount,
      memberManifest: table.memberManifest,
    },
    table.prefix,
    bytes,
  );
  return { ...table, members };
}

export async function loadCatalog(signal?: AbortSignal): Promise<Dataset[]> {
  const response = await fetch(`${DATA_BASE}/publication.v2.json`, {
    signal,
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(
      `The data catalog could not be reached (${response.status}).`,
    );
  const index = (await response.json()) as {
    version: number;
    families: Record<string, any>;
  };
  if (index.version !== 2 || !index.families || typeof index.families !== "object" || Array.isArray(index.families))
    throw new Error("The published catalog has an unsupported format.");

  // Validate every family identity/prefix and deduplicate externalized per-family member manifests
  // so multi-table partitioned families fetch their immutable members.json at most once, in parallel.
  const pendingManifests = new Map<string, { url: string; ref: MemberManifestRef }>();
  for (const [familyId, family] of Object.entries(index.families) as [string, any][]) {
    if (
      !FAMILY_ID_RE.test(familyId) ||
      !family ||
      typeof family !== "object" ||
      Array.isArray(family) ||
      typeof family.artifactDigest !== "string" ||
      !DIGEST_RE.test(family.artifactDigest) ||
      family.prefix !== `generations/${familyId}/${family.artifactDigest.slice(7)}` ||
      !family.tables ||
      typeof family.tables !== "object" ||
      Array.isArray(family.tables)
    ) {
      throw new Error(`The published catalog contains an invalid family entry: ${familyId}.`);
    }
    for (const [tableKey, table] of Object.entries(family.tables) as [string, any][]) {
      if (!table || typeof table !== "object" || Array.isArray(table))
        throw new Error(`The published catalog contains an invalid table entry: ${tableKey}.`);
      const hasMembers = "members" in table;
      const hasManifest = "memberManifest" in table;
      const hasSha256 = "sha256" in table;
      if ((hasMembers && hasManifest) || (hasMembers && hasSha256) || (hasManifest && hasSha256))
        throw new Error(`The published catalog contains an ambiguous member declaration for ${tableKey}.`);
      if (hasMembers && (!Array.isArray(table.members) || table.members.length === 0))
        throw new Error(`The published catalog contains an invalid inline members array for ${tableKey}.`);
      if (hasManifest) {
        if (!isSafeManifestRef(table.memberManifest))
          throw new Error("The published catalog contains an invalid memberManifest reference.");
        const cacheKey = `${family.prefix}/${table.memberManifest.key}#${table.memberManifest.sha256}`;
        if (!pendingManifests.has(cacheKey)) {
          pendingManifests.set(cacheKey, {
            url: `${DATA_BASE}/${family.prefix}/${table.memberManifest.key}`,
            ref: table.memberManifest,
          });
        }
      }
    }
  }
  const manifestBytesByKey = new Map<string, ArrayBuffer>();
  if (pendingManifests.size > 0) {
    const fetched = await Promise.all(
      [...pendingManifests.entries()].map(async ([cacheKey, { url, ref }]) => [
        cacheKey,
        await fetchPinnedManifest(url, ref, signal),
      ] as const),
    );
    for (const [cacheKey, bytes] of fetched) manifestBytesByKey.set(cacheKey, bytes);
  }

  const tables: Dataset[] = [];
  for (const [familyId, family] of Object.entries(index.families) as [string, any][])
    for (const [key, table] of Object.entries(family.tables) as [
      string,
      any,
    ][]) {
      const id = key.replace(/\.parquet$/, "");
      let members: Member[];
      if ("members" in table) {
        members = table.members.map((member: any) => ({
          url: `${DATA_BASE}/${family.prefix}/${member.key}`,
          rows: member.rows,
          byteSize: member.byteSize,
          sha256: member.sha256,
          etag: member.etag,
        }));
      } else if ("memberManifest" in table) {
        const cacheKey = `${family.prefix}/${table.memberManifest.key}#${table.memberManifest.sha256}`;
        const bytes = manifestBytesByKey.get(cacheKey);
        if (!bytes) throw new Error(`Missing resolved member manifest for ${key}.`);
        members = await parseExternalTableMembers(key, table, family.prefix, bytes, DATA_BASE);
      } else {
        members = [{
          url: `${DATA_BASE}/${family.prefix}/${key}`,
          rows: table.rows,
          byteSize: table.byteSize,
          sha256: table.sha256,
          etag: table.etag,
        }];
      }
      tables.push({
        id,
        family: familyId,
        prefix: family.prefix,
        label: tableTitle(id, pretty(id)), summary: "", coverage: "", kind: "published",
        metadataState: "loading", sources: [], inputs: [], modelGenerated: false, connectionNotes: [], artifactDigest: family.artifactDigest, logicalId: family.logicalId,
        publication: generationEvidence(family.prefix, family.etlReceipts, id),
        rows: table.rows,
        bytes: table.byteSize,
        columns: table.columns.map(([name, type]: string[]) => ({
          name,
          type,
          description: "",
        })),
        members,
        ...(table.partitionColumns ? { partitionColumns: table.partitionColumns } : {}),
        ...(table.memberCount !== undefined ? { memberCount: table.memberCount } : {}),
        ...(table.memberManifest ? { memberManifest: table.memberManifest } : {}),
        published: validDate(family.publishedAt),
        group: groupFor(id),
      });
    }
  return tables.sort((a, b) => a.label.localeCompare(b.label));
}
export type Collection = { tables: Dataset[]; joins: Join[]; navigation?: Navigation[]; metadata: MetadataStatus; warnings?: string[]; publicationsPending?: boolean };
export function applyMetadata(tables: Dataset[], bundle: MetadataBundle, compatibility?: FecCompatibility): Collection {
  const status: MetadataStatus = { ...loadingMetadata, state: "current", generatedAt: bundle.generatedAt };
  const enriched = tables.map((table): Dataset => {
    table = { ...table, connectionNotes: [] };
    const metadata = bundle.tables[table.id];
    if (!metadata) {
      status.missingTables++;
      return { ...table, metadataState: "missing" };
    }
    const separate = table.publication?.kind === 'rulemaking' || table.publication?.kind === 'comments';
    if (metadata.family !== table.family || JSON.stringify(metadata.publicationSchema) !== JSON.stringify((table.physicalColumns ?? table.columns).map(c => [c.name, c.type])) || separate && !extraMetadataMatches(table, bundle)) {
      status.staleTables++;
      return { ...table, ...(separate ? {recordsAvailable: false, columns: []} : {}), metadataState: "incompatible" };
    }
    const older = separate ? false : !table.artifactDigest || bundle.publication.families[table.family] !== table.artifactDigest;
    if (older) status.staleTables++;
    const undocumented = metadata.metadataStatus === "unknown" || metadata.sourceStatus === "unknown";
    if (undocumented) status.undocumentedTables++;
    return {
      ...table, label: tableTitle(table.id, metadata.label || table.label), summary: tablePurpose(table.id) ?? metadata.summary ?? "", coverage: metadata.coverage ?? "",
      kind: metadata.kind ?? "published", category: metadata.category, rowUnit: metadata.row_unit, grain: metadata.grain, quality: metadata.data_quality, sources: metadata.sources, inputs: metadata.inputs,
      recordIdentity: metadata.recordIdentity,
      transformation: metadata.transformation, modelGenerated: metadata.modelGenerated, emptyReason: metadata.emptyReason, joinAudit: metadata.joinAudit,
      metadataState: older ? "older-publication" : undocumented ? "undocumented" : "current",
      columns: table.columns.map(column => ({ ...column, description: metadata.columns?.find(c => c.column_name === column.name)?.description ?? "" })),
    };
  });
  const lookup = new Map(enriched.map(table => [table.id, table]));
  const joins = bundle.joins.filter((join): join is Join => {
    let reason = "This connection has invalid or incomplete keys.";
    const arraysValid = join && typeof join.child === "string" && typeof join.parent === "string" && Array.isArray(join.child_columns) && Array.isArray(join.parent_columns) && join.child_columns.length > 0 && join.child_columns.length === join.parent_columns.length && [...join.child_columns, ...join.parent_columns].every(c => typeof c === "string") && new Set(join.child_columns).size === join.child_columns.length && new Set(join.parent_columns).size === join.parent_columns.length;
    if (arraysValid) {
      const child = lookup.get(join.child), parent = lookup.get(join.parent);
      if (!child || !parent) reason = `Connection to ${pretty(!child ? join.child : join.parent)} is unavailable: that table is not published.`;
      else if ([child, parent].some(t => ["missing", "incompatible"].includes(t.metadataState))) reason = `Connection between ${child.label} and ${parent.label} is paused until metadata matches both tables.`;
      else if (!join.child_columns.every(key => child.columns.some(c => c.name === key)) || !join.parent_columns.every(key => parent.columns.some(c => c.name === key))) reason = `Connection between ${child.label} and ${parent.label} refers to fields that are no longer published.`;
      else if (!childConditions(join, child)) reason = 'The published row conditions for this connection are invalid.';
      else return true;
    }
    status.rejectedJoins++;
    for (const id of new Set([join?.child, join?.parent])) {
      const table = lookup.get(id);
      if (table && !table.connectionNotes.includes(reason)) table.connectionNotes.push(reason);
    }
    return false;
  }).map(join => ({ ...join, kind: typeof join.kind === "string" ? join.kind : "declared", reason: typeof join.reason === "string" ? join.reason : "" }));
  for (const omitted of bundle.omittedJoins ?? []) {
    status.omittedJoins++;
    for (const id of new Set([omitted.child, omitted.parent])) {
      const table = lookup.get(id);
      if (!table) continue;
      const target = omitted.child === id ? omitted.parent : omitted.child;
      const reason = lookup.has(target) ? omitted.reason : "That table is not published.";
      const note = `Connection to ${pretty(target)} is unavailable. ${reason}`;
      if (!table.connectionNotes.includes(note)) table.connectionNotes.push(note);
    }
  }
  if (status.missingTables || status.staleTables || status.undocumentedTables || status.rejectedJoins) status.state = "partial";
  return { tables: enriched.sort((a, b) => a.label.localeCompare(b.label)), joins, navigation: usableNavigation([...fecNavigation(bundle.navigation ?? [], enriched, compatibility), ...lobbyingNavigation(enriched)], enriched), metadata: status };
}
export async function loadCollection(signal?: AbortSignal, onCatalog?: (collection: Collection) => void): Promise<Collection> {
  // Begin both requests together. Records can load as soon as the catalog arrives.
  const metadata = fetch(`${DATA_BASE}/explorer-metadata.v1.json`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), cache: "no-store",
  }).then(async response => {
    if (!response.ok) throw new Error(`Metadata could not be reached (${response.status}).`);
    return parseMetadata(await response.json());
  }).catch(() => null);
  const separate = import('./source-directory').then(({loadOtherPublications}) => loadOtherPublications(signal)).catch(() => ({tables: [] as Dataset[], warnings: ['Separately published files could not be checked. Reload the catalog to try again.']}));
  const tables = await loadCatalog(signal);
  if (signal?.aborted) throw signal.reason;
  onCatalog?.({ tables, joins: [], metadata: loadingMetadata, publicationsPending: true });
  const compatibilityRequest = loadFecCompatibility(tables, DATA_BASE, signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000))
    .then(value=>({value,warning:undefined as string|undefined})).catch(()=>({value:undefined,warning:'Qualified filing connections are unavailable for this release. Original records remain readable.'}));
  const [bundle, others, compatibility] = await Promise.all([metadata, separate, compatibilityRequest]);
  if (signal?.aborted) throw signal.reason;
  const extra = await bindExtraTables(others.tables.filter(table => !tables.some(main => main.id === table.id)), bundle);
  if (signal?.aborted) throw signal.reason;
  const combined = bindFecCompatibility([...tables, ...extra], compatibility.value);
  const collection = bundle ? applyMetadata(combined, bundle, compatibility.value) : {tables: combined.map(table => ({...table, metadataState: 'unavailable' as const})), joins: [], metadata: {...loadingMetadata, state: 'unavailable' as const}};
  return {...collection, warnings: [...others.warnings, ...(compatibility.warning ? [compatibility.warning] : [])], publicationsPending: false};
}
export function display(value: unknown): string {
  if (value == null) return "—";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object")
    return JSON.stringify(value, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
  return String(value);
}
/** A duplicated table name cannot identify a publication for navigation. */
export function uniqueTables(tables: Dataset[]) {
  const result = new Map<string,Dataset | undefined>();
  for (const table of tables) result.set(table.id, result.has(table.id) ? undefined : table);
  return result;
}
export function joinTarget(join: Join, id: string) {
  return join.child === id && join.direction !== 'incoming'
    ? { id: join.parent, local: join.child_columns, remote: join.parent_columns }
    : { id: join.child, local: join.parent_columns, remote: join.child_columns };
}
export function connectionLabel(join: Join, targetLabel: string): string {
  if (join.child !== join.parent) return targetLabel;
  if (join.child === 'amendments') return join.direction === 'incoming' ? 'Amendments modifying this amendment' : 'Amendment being amended';
  if (join.child === 'committees') return join.direction === 'incoming' ? 'Committees under this committee' : 'Parent committee';
  return join.direction === 'incoming' ? 'Records referencing this record' : 'Referenced record';
}
// A conditional relationship describes only the specified subset of child rows.
export function childConditions(join: Join, child?: Dataset): Filter[] | null {
  const conditions = join.child_filter;
  if (conditions === undefined) return [];
  if (!conditions || typeof conditions !== 'object' || Array.isArray(conditions)) return null;
  const entries = Object.entries(conditions);
  if (!entries.length || entries.some(([column,value]) => !column.trim() || join.child_columns.includes(column) ||
      typeof value !== 'string' || !value.trim() ||
      (child && !child.columns.some(c => c.name === column && c.type === 'VARCHAR')))) return null;
  return entries.map(([column,value]) => ({column,value}));
}
export function connectionFilters(join: Join, id: string, row: Row): Filter[] | null {
  if (id !== join.child && id !== join.parent) return null;
  const target = joinTarget(join, id);
  if (target.local.some(key => row[key] == null || row[key] === '' || !['string', 'number', 'bigint', 'boolean'].includes(typeof row[key]))) return null;
  const conditions = childConditions(join);
  if (!conditions) return null;
  const filters = target.remote.map((column, i) => ({ column, value: display(row[target.local[i]]) }));
  if (isIncomingJoin(join, id)) return [...filters, ...conditions];
  return conditions.every(({column,value}) => Object.hasOwn(row,column) && row[column] === value) ? filters : null;
}
export function noConnectionsMessage(table?: Dataset): string | undefined {
  if (table && isProcessingEvidence(table)) return 'This is collection evidence. The collected records are listed under its source on the Sources page.';
  if (table?.connectionNotes.length) return undefined; // Show the specific unavailable-parent notes instead.
  if (table && ["loading", "missing", "incompatible", "unavailable"].includes(table.metadataState)) return "Connections are unavailable until this table’s metadata is ready.";
  return table?.joinAudit?.status !== "connected" && table?.joinAudit?.reason || "No supported connections are declared for this dataset.";
}
export function related(id: string, joins: Join[]) {
  return joins.flatMap(j => j.child === id && j.parent === id ? [{...j, direction: undefined}, {...j, direction: 'incoming' as const}] : j.child === id || j.parent === id ? [j] : []);
}
export function isIncomingJoin(join: Join, id: string): boolean {
  return join.parent === id && (join.child !== id || join.direction === 'incoming');
}
export function defaultColumns(table: Dataset): string[] {
  const preferred: Record<string, string[]> = {
    // Include the evidence needed for exact links from visible rows.
    spicyentities_organizations: ['org_id','canonical_name','org_kind','status','state','country'],
    spicyentities_relationships: ['relationship_type','subject_identifier','subject_entity_id','object_entity_id','valid_from','relationship_key'],
    spicyentities_labels: ['entity_id','label_kind','label','valid_from','valid_through','tenure'],
    spicyentities_redirects: ['superseded_id','entity_kind','current_id','reason','since'],
    cbo_revenue_detail: ['source_record_id','source_file','variable','date','value_raw','unit'],
    cbo_data_snapshots: ['dataset','vintage','file_type','source_file','title','row_count'],
    sam_entities: ['uei','entity_eft_indicator','legal_business_name','state','registration_status'],
    fr_docket_links: ['document_number','publication_date','docket_source_ordinal','docket_id','link_source','title'],
    public_activity_events: ['bill_id','event_type','subject_id','occurred_at','title'],
    comments_index: ['agency_code','docket_id','year','month','row_count'],
    docket_daily_comment_volume: ['docket_id','agency_code','day','comment_count'],
    state_program_approvals: ['jurisdiction','publication_date','document_type','title','action','document_number','citation_status'],
    sec_issuer_sources: ['cik','kind','continuation','observed_at'],
    bill_committee_activities: ['bill_id','system_code','activity_name','activity_date','occurrence'],
    treaties: ['congress_received','number','suffix','update_date','short_title','source_revision_sha256'],
    lobbying_quarterly_profiles: ["client_name", "registrant_name", "filing_year", "filing_period", "income", "expenses", "selection_status"],
    lobbying_filings: ["client_name", "registrant_name", "filing_year", "filing_period", "filing_type", "dt_posted"],
    lobbying_activities: ["filing_uuid", "activity_index", "general_issue_code", "general_issue_code_display", "description"],
    lobbying_activity_lobbyists: ["filing_uuid", "activity_index", "lobbyist_index", "first_name", "last_name", "covered_position"],
    fec_financial_profiles: ["entity_kind", "entity_id", "entity_name", "source_cycle", "selection_status", "coverage_status"],
    fec_committee_relationship_profiles: ["committee_id", "committee_name", "designation", "captured_at"],
    fec_contribution_profiles: ["contribution_family", "committee_id", "candidate_id", "signed_itemized_receipts", "itemized_refunds", "period_start", "period_end"],
    fec_contribution_decisions: ["committee_id", "contribution_family", "disposition", "amount", "donor_label", "transaction_date_scope"],
    fec_outside_spending_profiles: ["candidate_name", "support_oppose", "total", "reported_spender_count", "source_cycle"],
    fec_outside_spending_spenders: ["candidate_name", "support_oppose", "spender_id", "spender_name", "total"],
    fec_election_results: ["source_cycle", "office", "candidate_name", "state", "district", "seat_term", "stage", "round", "party", "votes", "votes_status"],
    sector_financial_comparisons: ["sector_label", "source_family", "measure", "known_reported_amount", "qualified_measure_profiles", "unclassified_population_profiles"],
    sector_classification_evidence: ["source_namespace", "native_entity_id", "classification_status", "mapping_version", "uncertainty"],
    lobbying_issue_financial_observations: ["issue_code", "filing_uuid", "income", "expenses", "overlap_note"],
    congress_bills: [
      "bill_id",
      "title",
      "origin_chamber",
      "introduced_date",
      "sponsor_full_name",
      "sponsor_bioguide_id",
    ],
    amendments: ["amendment_id", "purpose", "chamber", "amended_bill_id", "amended_amendment_id", "sponsor_bioguide_id"],
    members: [
      "bioguide_id",
      "name_first",
      "name_last",
      "current_term_state",
      "current_term_party",
      "roster",
    ],
    dockets: ["docket_id", "title", "agency_code", "docket_type", "rin"],
    federal_register: [
      "document_number",
      "title",
      "document_type",
      "publication_date",
      "agency_slugs",
    ],
  };
  const availablePreferred = Object.hasOwn(preferred, table.id)
    ? preferred[table.id].filter((name) => table.columns.some((column) => column.name === name))
    : [];
  return availablePreferred.length ? availablePreferred : table.columns.slice(0, 6).map((column) => column.name);
}
