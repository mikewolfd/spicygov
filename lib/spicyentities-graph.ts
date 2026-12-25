/**
 * Compact Typed-Array CSR Graph & Two-Tier Progressive Hub-Capped BiBFS
 * for SpicyEntities Six Degrees of Power.
 *
 * Parity contract (`spicyentities/sql/six_degrees.sql` & `entity_graph.py`):
 * - Default (`includeAssumedOpen = false`): traverses strictly `strict_links` (`(flags & 64) !== 0`).
 * - Opt-in (`includeAssumedOpen = true`): traverses `links` (`(flags & 32) !== 0`).
 * - HARD NEVER-TRAVERSE: `conflict` (bit 4 = 16), `cycle_quarantined` (bit 3 = 8),
 *   `source_conflict` (bit 2 = 4), or reserved bit 7 (128).
 * - Hub-capping rule: allow ARRIVAL at / DEPARTURE from a hub endpoint (`src` or `dst`),
 *   BLOCK expansion THROUGH any intermediate node whose degree exceeds `hubCap`.
 * - Tier 1 (`tier1HubCap = 250`) runs first; Tier 2 (`tier2HubCap = 5000`) runs ONLY when
 *   Tier 1 returns zero paths.
 * - Ranking: `hops ASC`, `round(pathWeight, 12) ASC`, lexicographical `nodeIndices ASC`,
 *   lexicographical `edgeIndices ASC`, where `pathWeight = sum(log2(max(deg(w), 2)))`
 *   over strictly intermediate nodes `w`.
 */

export const FLAG_IS_CURRENT = 1; // bit 0
export const FLAG_ASSUMED_OPEN = 2; // bit 1
export const FLAG_SOURCE_CONFLICT = 4; // bit 2
export const FLAG_CYCLE_QUARANTINED = 8; // bit 3
export const FLAG_CONFLICT = 16; // bit 4 (bit 2 | bit 3)
export const FLAG_IS_LINK = 32; // bit 5 (bit 0 & !bit 4)
export const FLAG_IS_STRICT_LINK = 64; // bit 6 (bit 5 & !bit 1)
export const FLAG_RESERVED_BIT7 = 128; // bit 7 — forbidden/invalid

export const CONFLICT_MASK =
  FLAG_SOURCE_CONFLICT | FLAG_CYCLE_QUARANTINED | FLAG_CONFLICT;

export const HARD_NEVER_TRAVERSE_MASK =
  FLAG_SOURCE_CONFLICT | FLAG_CYCLE_QUARANTINED | FLAG_CONFLICT | FLAG_RESERVED_BIT7;

export const HUB_CLASSES = [
  'none',
  'daf_conduit',
  'gov_chamber',
  'registered_agent',
  'fund_custodian',
] as const;

export const CONDUIT_HUB_CLASSES = [
  'daf_conduit',
  'gov_chamber',
  'registered_agent',
  'fund_custodian',
] as const;

export const MAX_GRAPH_RAM_BYTES = 20 * 1024 * 1024; // 20 MiB browser shard RAM ceiling
export const DEFAULT_TIER1_HUB_CAP = 250;
export const DEFAULT_TIER2_HUB_CAP = 5000;
export const DEFAULT_MAX_HOPS = 6;
export const DEFAULT_MAX_PATHS = 5;

export type RelationshipFamily =
  | 'lobbying_fara'
  | 'boards_leadership'
  | 'ownership_control'
  | 'sanctions_exclusions'
  | 'revolving_door_hearings'
  | 'grants_payments';

export interface RelationshipFamilyMeta {
  id: RelationshipFamily;
  label: string;
  shortLabel: string;
  description: string;
}

export const RELATIONSHIP_FAMILIES: readonly RelationshipFamilyMeta[] = [
  {
    id: 'lobbying_fara',
    label: 'Lobbying & FARA',
    shortLabel: 'Lobbying & FARA',
    description: 'LDA client registrations, lobbying firms, affiliated orgs, union persuaders, and DOJ FARA foreign principals.',
  },
  {
    id: 'boards_leadership',
    label: 'Boards & Leadership',
    shortLabel: 'Boards',
    description: 'Corporate officers, directors, trustees, utility/Fed interlocks, auditors, plan service providers, and executives.',
  },
  {
    id: 'ownership_control',
    label: 'Ownership & Control',
    shortLabel: 'Ownership',
    description: 'Direct parents, subsidiaries, Exhibit 21 holdings, bank/telecom holding subsidiaries, broadcast/nuclear licensees, CMS/ADV owners, and GLEIF hierarchies.',
  },
  {
    id: 'grants_payments',
    label: 'Grants & Payments',
    shortLabel: 'Grants & Payments',
    description: 'Nonprofit grants, campaign and committee vendor disbursements, election vendors, and CMS Open Payments.',
  },
  {
    id: 'sanctions_exclusions',
    label: 'Sanctions & Exclusions',
    shortLabel: 'Sanctions',
    description: 'OFAC SDN designations, blocked entities, enforcement actions, and SAM federal debarments/exclusions.',
  },
  {
    id: 'revolving_door_hearings',
    label: 'Revolving Door & Hearings',
    shortLabel: 'Revolving Door',
    description: 'Former officials, presidential appointments, congressional & FACA committees, judges, and witnesses.',
  },
] as const;

export const RELATIONSHIP_FAMILY_IDS: ReadonlySet<RelationshipFamily> = new Set(
  RELATIONSHIP_FAMILIES.map(f => f.id),
);

export const RELATIONSHIP_FAMILY_PREDICATES: Readonly<Record<RelationshipFamily, ReadonlySet<string>>> = {
  lobbying_fara: new Set([
    'lobbies_for',
    'lobbyist_at',
    'lobbied_for',
    'affiliated_organization',
    'foreign_entity_interest',
    'fara_represents_principal',
    'fara_agent_at',
    'fara_agent_for',
    'fara_foreign_principal',
    'fara_registered_for',
    'represents_foreign_principal',
    'oira_meeting_with',
    'lobbied_agency',
    'lobbyist_conviction_recorded',
    'commented_on_agency',
    'represented_commenter',
    'filed_at_fcc',
    'represented_before_fcc',
    'lobbyist_connected_pac',
    'state_lobbies_for',
    'state_lobbyist_at',
    'state_lobbied_bill',
    'lobbied_bill_sponsored_by',
    'sponsored_official_travel',
    'union_persuader_for',
  ]),
  boards_leadership: new Set([
    'director_of',
    'officer_of',
    'insider_other_role_of',
    'former_insider_role_of',
    'nonprofit_officer_or_director_of',
    'political_org_director_of',
    'fiduciary_of',
    'employed_by',
    'executive_of',
    'board_member_of',
    'trustee_of',
    'chair_of',
    'member_of',
    'state_corporate_manager_of',
    'cms_managing_control_of',
    'sec_13f_manager_of',
    'sec_ncen_adviser_of',
    'principal_campaign_committee',
    'authorized_committee',
    'joint_fundraising_participant',
    'leadership_pac_sponsor',
    'linked_candidate_committee',
    'connected_organization',
    'affiliated_committee',
    'supports_candidate',
    'opposes_candidate',
    'electioneering_about_candidate',
    'utility_interlock_director_of',
    'fed_reserve_director_of',
    'university_president_of',
    'audited_by',
    'plan_service_provider_for',
  ]),
  ownership_control: new Set([
    'ultimate_parent',
    'gleif_direct_parent',
    'gleif_ultimate_parent',
    'gleif_fund_managed_by',
    'gleif_subfund_of',
    'pudl_ex21_subsidiary_of',
    'ror_parent_of',
    'ror_successor_of',
    'subsidiary_of',
    'owned_by',
    'majority_owned_by',
    'parent_of',
    'ten_percent_owner_of',
    'beneficial_owner_of',
    'controlled_by_exempt_org',
    'affiliated_exempt_org',
    'fiscally_sponsored_by',
    'related_taxable_org',
    'cms_direct_owner_of',
    'cms_indirect_owner_of',
    'cms_chow_successor_of',
    'cms_ma_parent_of',
    'sec_adv_direct_owner_of',
    'sec_adv_indirect_owner_of',
    'epa_tri_parent_of',
    'state_charter_merged_into',
    'bank_holding_subsidiary_of',
    'telecom_holding_subsidiary_of',
    'broadcast_licensee_of',
    'nuclear_licensee_of',
  ]),
  grants_payments: new Set([
    'granted_to',
    'paid_vendor',
    'pharma_payment_to_hospital',
    'manufactures_covered_drug',
    'election_vendor_paid_by',
  ]),
  sanctions_exclusions: new Set([
    'ofac_related_to',
    'excluded_by_agency',
    'sanctioned_by',
    'excluded_by',
    'debarred_by',
    'ofac_sdn',
    'sam_exclusion',
    'blocked_by',
    'designated_by',
    'fec_enforcement_respondent',
    'protested_procurement_at',
    'enforcement_action_against',
  ]),
  revolving_door_hearings: new Set([
    'former_official_of',
    'appointed_to',
    'appointed_by',
    'judge_of',
    'committee_member',
    'testified_representing',
    'listed_affiliation_at_hearing',
    'state_legislator_in',
    'state_chamber_of',
    'leases_facility_from',
    'educated_at',
    'panel_colleague_of',
    'litigated_in_court',
    'law_firm_appeared_in_court',
    'state_official_dual_employment',
    'faca_committee_member_of',
    // Legacy web-label aliases preserved for backwards compatibility
    'testified_before',
    'witness_at',
    'represented_at_hearing',
    'employed_by_government_unit',
  ]),
};

export function classifyRelationshipFamily(relType: string): RelationshipFamily | 'other' {
  const norm = relType.trim().toLowerCase();
  for (const family of RELATIONSHIP_FAMILIES) {
    if (RELATIONSHIP_FAMILY_PREDICATES[family.id].has(norm)) return family.id;
  }
  if (norm.startsWith('fara_') || norm.startsWith('lobby')) return 'lobbying_fara';
  if (
    norm.includes('sanction') ||
    norm.includes('exclusion') ||
    norm.includes('excluded') ||
    norm.includes('debar') ||
    norm.includes('ofac')
  ) {
    return 'sanctions_exclusions';
  }
  if (norm.includes('grant') || norm.includes('payment')) {
    return 'grants_payments';
  }
  if (
    norm.includes('owner') ||
    norm.includes('parent') ||
    norm.includes('subsidiary') ||
    norm.includes('chow')
  ) {
    return 'ownership_control';
  }
  if (
    norm.includes('director') ||
    norm.includes('officer') ||
    norm.includes('manager') ||
    norm.includes('fiduciary') ||
    norm.includes('trustee') ||
    norm.includes('chair')
  ) {
    return 'boards_leadership';
  }
  return 'other';
}

export class GraphValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphValidationError';
  }
}

/**
 * Validate a `graph_topology.parquet` `flags` uint8 byte against the exact SpicyEntities bitmask contract.
 * Rejects reserved bit 7 and inconsistent conflict/link/strict_link combinations fail-closed.
 */
export function validateEdgeFlags(flags: number): void {
  if (!Number.isInteger(flags) || flags < 0 || flags > 255) {
    throw new GraphValidationError(`Invalid edge flags value: ${String(flags)}`);
  }
  if ((flags & FLAG_RESERVED_BIT7) !== 0) {
    throw new GraphValidationError(`Reserved bit 7 is set in edge flags (${flags})`);
  }
  const hasCurrent = (flags & FLAG_IS_CURRENT) !== 0;
  const hasAssumed = (flags & FLAG_ASSUMED_OPEN) !== 0;
  const hasSrcOrCyc = (flags & (FLAG_SOURCE_CONFLICT | FLAG_CYCLE_QUARANTINED)) !== 0;
  const hasConflict = (flags & FLAG_CONFLICT) !== 0;
  const hasLink = (flags & FLAG_IS_LINK) !== 0;
  const hasStrict = (flags & FLAG_IS_STRICT_LINK) !== 0;

  if (hasConflict !== hasSrcOrCyc) {
    throw new GraphValidationError(
      `Bitmask invariant violated (${flags}): bit 4 (conflict) must match bit 2 | bit 3`,
    );
  }
  if (hasLink !== (hasCurrent && !hasConflict)) {
    throw new GraphValidationError(
      `Bitmask invariant violated (${flags}): bit 5 (is_link) must match bit 0 && !bit 4`,
    );
  }
  if (hasStrict !== (hasLink && !hasAssumed)) {
    throw new GraphValidationError(
      `Bitmask invariant violated (${flags}): bit 6 (strict_link) must match bit 5 && !bit 1`,
    );
  }
}

/**
 * Runtime traversal predicate with defense-in-depth checks:
 * NEVER traverses conflict (16), cycle_quarantined (8), source_conflict (4), or reserved bit 7 (128),
 * even if a corrupt input somehow also set bit 5 or bit 6.
 */
export function isEdgeTraversable(flags: number, includeAssumedOpen: boolean): boolean {
  if ((flags & HARD_NEVER_TRAVERSE_MASK) !== 0) return false;
  if (includeAssumedOpen) {
    return (flags & FLAG_IS_LINK) !== 0;
  }
  if ((flags & FLAG_ASSUMED_OPEN) !== 0) return false;
  return (flags & FLAG_IS_STRICT_LINK) !== 0;
}

export interface GraphNodeRow {
  node_idx: number;
  node?: string;
  entity_id: string;
  entity_kind: number;
  canonical_name: string;
  strict_degree: number;
  link_degree: number;
  out_offset?: number;
  out_degree?: number;
  in_degree?: number;
  hub_class?: string | number | null;
}

export interface GraphTopologyRow {
  edge_idx: number;
  src_idx: number;
  dst_idx: number;
  rel_type_id: number;
  flags: number;
  valid_from?: string | null;
  valid_through?: string | null;
  episode_count?: number;
}

export interface CsrGraphIndex {
  readonly numNodes: number;
  readonly numDirectedEdges: number;
  readonly adjOffset: Int32Array;
  readonly adjNeighbor: Int32Array;
  readonly adjEdgeIdx: Int32Array;
  readonly adjRelTypeId: Int16Array;
  readonly adjDir: Int8Array;
  readonly adjFlags: Uint8Array;
  readonly strictDegree: Int32Array;
  readonly linkDegree: Int32Array;
  readonly entityKinds: Int8Array;
  readonly entityIds: readonly string[];
  readonly canonicalNames: readonly string[];
  readonly hubClasses?: readonly (string | number | null)[];
  readonly entityToIdx: ReadonlyMap<string, number>;
  readonly relTypeVocab: readonly string[];
  readonly estimatedBytes: number;
}

export interface BuildCsrOptions {
  /** Reject edges with invalid bitmask combinations or reserved bit 7 (default true). */
  strictValidation?: boolean;
  /** Maximum uncompressed typed-array + metadata RAM budget in bytes (default 20 MiB). */
  maxRamBytes?: number;
}

function asNonNegInt(value: unknown, label: string): number {
  if (typeof value === 'bigint') {
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < 0) {
      throw new GraphValidationError(`${label}: out-of-range integer ${value}`);
    }
    return num;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new GraphValidationError(`${label}: expected non-negative safe integer, got ${String(value)}`);
  }
  return value;
}

function normalizeOptionalHubClass(
  value: unknown,
  label: string,
): string | number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') {
    const num = Number(value);
    if (!Number.isSafeInteger(num)) {
      throw new GraphValidationError(`${label}: out-of-range integer ${value}`);
    }
    return num;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new GraphValidationError(`${label}: expected string, finite number, or null, got ${typeof value}`);
}

/**
 * Build a compact typed-array undirected CSR index from decoded `graph_nodes` and `graph_topology` rows.
 * Enforces bitmask invariants and browser RAM bounds (`<= 20 MiB` by default).
 */
export function buildCsrGraph(
  nodes: readonly GraphNodeRow[],
  edges: readonly GraphTopologyRow[],
  relTypeVocab: readonly string[],
  options: BuildCsrOptions = {},
): CsrGraphIndex {
  const strictValidation = options.strictValidation ?? true;
  const maxRamBytes = options.maxRamBytes ?? MAX_GRAPH_RAM_BYTES;
  const numNodes = nodes.length;

  const entityIds = new Array<string>(numNodes);
  const canonicalNames = new Array<string>(numNodes);
  const entityKinds = new Int8Array(numNodes);
  const strictDegree = new Int32Array(numNodes);
  const linkDegree = new Int32Array(numNodes);
  const entityToIdx = new Map<string, number>();
  let hubClasses: (string | number | null)[] | undefined;

  let stringBytes = 0;
  for (let i = 0; i < numNodes; i++) {
    const row = nodes[i];
    const idx = asNonNegInt(row.node_idx, `nodes[${i}].node_idx`);
    if (idx !== i) {
      throw new GraphValidationError(`graph_nodes must be densely indexed 0..N-1 (row ${i} had node_idx=${idx})`);
    }
    const eid = String(row.entity_id ?? '').trim();
    if (!eid) {
      throw new GraphValidationError(`graph_nodes[${i}] missing entity_id`);
    }
    if (entityToIdx.has(eid)) {
      throw new GraphValidationError(`Duplicate entity_id in graph_nodes: ${eid}`);
    }
    const cname = String(row.canonical_name ?? '');
    entityIds[i] = eid;
    canonicalNames[i] = cname;
    entityKinds[i] = Number(row.entity_kind ?? 1);
    strictDegree[i] = asNonNegInt(row.strict_degree, `nodes[${i}].strict_degree`);
    linkDegree[i] = asNonNegInt(row.link_degree, `nodes[${i}].link_degree`);
    const hc = normalizeOptionalHubClass(row.hub_class, `nodes[${i}].hub_class`);
    if (hc !== undefined) {
      if (!hubClasses) {
        hubClasses = new Array<string | number | null>(numNodes).fill(null);
        stringBytes += numNodes * 8;
      }
      hubClasses[i] = hc;
      if (typeof hc === 'string') {
        stringBytes += hc.length * 2 + 16;
      }
    }
    entityToIdx.set(eid, i);
    stringBytes += (eid.length + cname.length) * 2 + 64;
  }

  // First pass: validate edges and count undirected incident slots per node.
  const counts = new Int32Array(numNodes);
  let validUndirectedPairs = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const flags = asNonNegInt(e.flags, `edges[${i}].flags`);
    if (strictValidation) {
      validateEdgeFlags(flags);
    } else if ((flags & FLAG_RESERVED_BIT7) !== 0) {
      throw new GraphValidationError(`Reserved bit 7 is set in edge flags (${flags})`);
    }
    const src = asNonNegInt(e.src_idx, `edges[${i}].src_idx`);
    const dst = asNonNegInt(e.dst_idx, `edges[${i}].dst_idx`);
    if (src >= numNodes || dst >= numNodes) {
      throw new GraphValidationError(`Edge ${i} endpoint out of bounds: (${src}, ${dst}) vs numNodes=${numNodes}`);
    }
    const relId = asNonNegInt(e.rel_type_id, `edges[${i}].rel_type_id`);
    if (relId >= relTypeVocab.length) {
      throw new GraphValidationError(`Edge ${i} rel_type_id ${relId} exceeds relTypeVocab length ${relTypeVocab.length}`);
    }
    if (src === dst) continue; // Ignore self-loops (matches `WHERE u <> v` in six_degrees.sql)
    counts[src]++;
    counts[dst]++;
    validUndirectedPairs++;
  }

  const totalAdjEntries = validUndirectedPairs * 2;
  // Typed arrays memory footprint:
  // adjOffset: (N+1)*4, strictDegree: N*4, linkDegree: N*4, entityKinds: N*1
  // adjNeighbor: 2E*4, adjEdgeIdx: 2E*4, adjRelTypeId: 2E*2, adjDir: 2E*1, adjFlags: 2E*1
  const typedArrayBytes = (numNodes + 1) * 4 + numNodes * 9 + totalAdjEntries * 12;
  const estimatedBytes = typedArrayBytes + stringBytes;
  if (estimatedBytes > maxRamBytes) {
    throw new GraphValidationError(
      `CSR shard memory footprint (${(estimatedBytes / (1024 * 1024)).toFixed(1)} MiB) exceeds browser limit (${(maxRamBytes / (1024 * 1024)).toFixed(1)} MiB)`,
    );
  }

  const adjOffset = new Int32Array(numNodes + 1);
  for (let i = 0; i < numNodes; i++) {
    adjOffset[i + 1] = adjOffset[i] + counts[i];
  }

  const adjNeighbor = new Int32Array(totalAdjEntries);
  const adjEdgeIdx = new Int32Array(totalAdjEntries);
  const adjRelTypeId = new Int16Array(totalAdjEntries);
  const adjDir = new Int8Array(totalAdjEntries);
  const adjFlags = new Uint8Array(totalAdjEntries);

  const cursor = new Int32Array(adjOffset.subarray(0, numNodes));
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const src = Number(e.src_idx);
    const dst = Number(e.dst_idx);
    if (src === dst) continue;
    const edgeIdx = asNonNegInt(e.edge_idx, `edges[${i}].edge_idx`);
    const relId = Number(e.rel_type_id);
    const flags = Number(e.flags);

    const posS = cursor[src]++;
    adjNeighbor[posS] = dst;
    adjEdgeIdx[posS] = edgeIdx;
    adjRelTypeId[posS] = relId;
    adjDir[posS] = 1;
    adjFlags[posS] = flags;

    const posD = cursor[dst]++;
    adjNeighbor[posD] = src;
    adjEdgeIdx[posD] = edgeIdx;
    adjRelTypeId[posD] = relId;
    adjDir[posD] = -1;
    adjFlags[posD] = flags;
  }

  // Sort each node's incident slice by (neighbor ASC, edge_idx ASC) so on-the-fly
  // parallel-edge deduplication always selects the lowest edge_idx (matches six_degrees.sql).
  for (let u = 0; u < numNodes; u++) {
    const start = adjOffset[u];
    const end = adjOffset[u + 1];
    const len = end - start;
    if (len <= 1) continue;
    if (len <= 32) {
      // Fast in-place insertion sort for low-degree nodes (avoids allocating index arrays).
      for (let i = start + 1; i < end; i++) {
        const nb = adjNeighbor[i];
        const eidx = adjEdgeIdx[i];
        const rtid = adjRelTypeId[i];
        const dir = adjDir[i];
        const flg = adjFlags[i];
        let j = i - 1;
        while (j >= start && (adjNeighbor[j] > nb || (adjNeighbor[j] === nb && adjEdgeIdx[j] > eidx))) {
          adjNeighbor[j + 1] = adjNeighbor[j];
          adjEdgeIdx[j + 1] = adjEdgeIdx[j];
          adjRelTypeId[j + 1] = adjRelTypeId[j];
          adjDir[j + 1] = adjDir[j];
          adjFlags[j + 1] = adjFlags[j];
          j--;
        }
        adjNeighbor[j + 1] = nb;
        adjEdgeIdx[j + 1] = eidx;
        adjRelTypeId[j + 1] = rtid;
        adjDir[j + 1] = dir;
        adjFlags[j + 1] = flg;
      }
    } else {
      const order = Array.from({ length: len }, (_, k) => k);
      order.sort((a, b) => {
        const da = adjNeighbor[start + a] - adjNeighbor[start + b];
        return da !== 0 ? da : adjEdgeIdx[start + a] - adjEdgeIdx[start + b];
      });
      const tmpNb = new Int32Array(len);
      const tmpEdge = new Int32Array(len);
      const tmpRel = new Int16Array(len);
      const tmpDir = new Int8Array(len);
      const tmpFlg = new Uint8Array(len);
      for (let k = 0; k < len; k++) {
        const srcPos = start + order[k];
        tmpNb[k] = adjNeighbor[srcPos];
        tmpEdge[k] = adjEdgeIdx[srcPos];
        tmpRel[k] = adjRelTypeId[srcPos];
        tmpDir[k] = adjDir[srcPos];
        tmpFlg[k] = adjFlags[srcPos];
      }
      adjNeighbor.set(tmpNb, start);
      adjEdgeIdx.set(tmpEdge, start);
      adjRelTypeId.set(tmpRel, start);
      adjDir.set(tmpDir, start);
      adjFlags.set(tmpFlg, start);
    }
  }

  return {
    numNodes,
    numDirectedEdges: edges.length,
    adjOffset,
    adjNeighbor,
    adjEdgeIdx,
    adjRelTypeId,
    adjDir,
    adjFlags,
    strictDegree,
    linkDegree,
    entityKinds,
    entityIds,
    canonicalNames,
    ...(hubClasses ? { hubClasses } : {}),
    entityToIdx,
    relTypeVocab: [...relTypeVocab],
    estimatedBytes,
  };
}

export interface SixDegreesOptions {
  srcEntityId: string;
  dstEntityId: string;
  maxHops?: number;
  includeAssumedOpen?: boolean;
  relationshipFamilies?: readonly RelationshipFamily[];
  tier1HubCap?: number;
  tier2HubCap?: number;
  maxPaths?: number;
}

export interface PathHop {
  fromEntityId: string;
  fromName: string;
  toEntityId: string;
  toName: string;
  edgeIdx: number;
  relTypeId: number;
  relationshipType: string;
  family: RelationshipFamily | 'other';
  direction: 1 | -1;
  flags: number;
  assumedOpen: boolean;
}

export interface ShortestPathMatch {
  tier: 1 | 2;
  hops: number;
  pathWeight: number;
  nodeIndices: number[];
  edgeIndices: number[];
  edgeDirs: (1 | -1)[];
  entityIds: string[];
  hopsDetail: PathHop[];
}

export interface SixDegreesSearchResult {
  srcEntityId: string;
  dstEntityId: string;
  found: boolean;
  tierUsed: 1 | 2 | null;
  hubCapUsed: number | null;
  tier1HubCap: number;
  tier2HubCap: number;
  hubNodesSkipped: number;
  hubCapExplanation: string;
  mode: 'strict_links' | 'links_with_assumed_open';
  relationshipFamilies: RelationshipFamily[];
  elapsedMs: number;
  paths: ShortestPathMatch[];
}

interface ParentStep {
  parent: number;
  edgeIdx: number;
  relTypeId: number;
  dir: 1 | -1;
  flags: number;
}

interface StoredPath {
  hops: number;
  weight: number;
  nodes: number[];
  edges: number[];
  relTypes: number[];
  dirs: (1 | -1)[];
  flags: number[];
}

function compareNumberArrays(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function nodeKey(nodes: readonly number[]): string {
  return nodes.join(',');
}

function buildAllowedRelTypeBitset(
  relTypeVocab: readonly string[],
  families?: readonly RelationshipFamily[],
): Uint8Array | null {
  if (!families || families.length === 0) return null;
  const familySet = new Set(families);
  const allowed = new Uint8Array(relTypeVocab.length);
  for (let i = 0; i < relTypeVocab.length; i++) {
    const fam = classifyRelationshipFamily(relTypeVocab[i]);
    if (fam !== 'other' && familySet.has(fam)) {
      allowed[i] = 1;
    }
  }
  return allowed;
}

function forEachValidNeighbor(
  graph: CsrGraphIndex,
  u: number,
  includeAssumedOpen: boolean,
  allowedRelTypes: Uint8Array | null,
  visit: (nb: number, edgeIdx: number, relTypeId: number, dir: 1 | -1, flags: number) => void,
): void {
  const start = graph.adjOffset[u];
  const end = graph.adjOffset[u + 1];
  const { adjNeighbor, adjEdgeIdx, adjRelTypeId, adjDir, adjFlags } = graph;
  let lastV = -1;
  for (let pos = start; pos < end; pos++) {
    const flags = adjFlags[pos];
    if (!isEdgeTraversable(flags, includeAssumedOpen)) continue;
    const relTypeId = adjRelTypeId[pos];
    if (allowedRelTypes !== null && allowedRelTypes[relTypeId] === 0) continue;
    const nb = adjNeighbor[pos];
    if (nb === lastV) continue; // Lowest edge_idx per (u, nb) already emitted
    lastV = nb;
    visit(nb, adjEdgeIdx[pos], relTypeId, (adjDir[pos] as 1 | -1), flags);
  }
}

interface DagEdge {
  to: number;
  edgeIdx: number;
  relTypeId: number;
  dir: 1 | -1;
  flags: number;
}

interface HeapItem {
  fEst: number;
  depth: number;
  nodes: number[];
  edges: number[];
  relTypes: number[];
  dirs: (1 | -1)[];
  flags: number[];
  gBefore: number;
}

class MinHeap {
  private items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    const arr = this.items;
    arr.push(item);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.compare(arr[idx], arr[parent]) >= 0) break;
      [arr[idx], arr[parent]] = [arr[parent], arr[idx]];
      idx = parent;
    }
  }

  pop(): HeapItem | undefined {
    const arr = this.items;
    if (arr.length === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = last;
      let idx = 0;
      const n = arr.length;
      for (;;) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < n && this.compare(arr[left], arr[smallest]) < 0) smallest = left;
        if (right < n && this.compare(arr[right], arr[smallest]) < 0) smallest = right;
        if (smallest === idx) break;
        [arr[idx], arr[smallest]] = [arr[smallest], arr[idx]];
        idx = smallest;
      }
    }
    return top;
  }

  private compare(a: HeapItem, b: HeapItem): number {
    const df = a.fEst - b.fEst;
    if (Math.abs(df) > 1e-12) return df;
    const dn = compareNumberArrays(a.nodes, b.nodes);
    if (dn !== 0) return dn;
    return compareNumberArrays(a.edges, b.edges);
  }
}

function reconstructShortestDagPaths(
  sIdx: number,
  tIdx: number,
  dF: number,
  dB: number,
  meetNodes: Set<number>,
  fwdParents: Map<number, ParentStep[]>[],
  bwdParents: Map<number, ParentStep[]>[],
  nodeDeg: Int32Array,
  maxPaths: number,
): Map<string, StoredPath> {
  const totalHops = dF + dB;
  const dagOut: Map<number, DagEdge[]>[] = Array.from({ length: totalHops }, () => new Map());

  // Trace forward half from meetNodes back to sIdx.
  let active = new Set<number>(meetNodes);
  for (let k = dF; k > 0; k--) {
    const prevActive = new Set<number>();
    const pmap = fwdParents[k];
    const outK = dagOut[k - 1];
    for (const child of active) {
      const steps = pmap.get(child);
      if (!steps) continue;
      for (const step of steps) {
        let list = outK.get(step.parent);
        if (!list) {
          list = [];
          outK.set(step.parent, list);
        }
        list.push({
          to: child,
          edgeIdx: step.edgeIdx,
          relTypeId: step.relTypeId,
          dir: step.dir,
          flags: step.flags,
        });
        prevActive.add(step.parent);
      }
    }
    active = prevActive;
  }

  // Trace backward half from meetNodes forward to tIdx.
  active = new Set<number>(meetNodes);
  for (let k = dB; k > 0; k--) {
    const nextActive = new Set<number>();
    const pmap = bwdParents[k];
    const outLayer = dagOut[dF + (dB - k)];
    for (const node of active) {
      const steps = pmap.get(node);
      if (!steps) continue;
      for (const step of steps) {
        let list = outLayer.get(node);
        if (!list) {
          list = [];
          outLayer.set(node, list);
        }
        list.push({
          to: step.parent,
          edgeIdx: step.edgeIdx,
          relTypeId: step.relTypeId,
          dir: step.dir,
          flags: step.flags,
        });
        nextActive.add(step.parent);
      }
    }
    active = nextActive;
  }

  // Compute exact minimum remaining intermediate-node weight from layer k to totalHops.
  const minRem: Map<number, number>[] = Array.from({ length: totalHops + 1 }, () => new Map());
  minRem[totalHops].set(tIdx, 0.0);
  for (let k = totalHops - 1; k >= 0; k--) {
    const nxtRem = minRem[k + 1];
    const curRem = minRem[k];
    for (const [u, edges] of dagOut[k]) {
      let bestChild = Infinity;
      for (const e of edges) {
        const rem = nxtRem.get(e.to);
        if (rem !== undefined && rem < bestChild) bestChild = rem;
      }
      if (!Number.isFinite(bestChild)) continue;
      const nodeW = k > 0 && k < totalHops ? Math.log2(Math.max(nodeDeg[u], 2)) : 0.0;
      curRem.set(u, nodeW + bestChild);
    }
  }

  const startRem = minRem[0].get(sIdx);
  if (startRem === undefined) return new Map();

  const heap = new MinHeap();
  heap.push({
    fEst: startRem,
    depth: 0,
    nodes: [sIdx],
    edges: [],
    relTypes: [],
    dirs: [],
    flags: [],
    gBefore: 0.0,
  });

  const found = new Map<string, StoredPath>();
  let cutoffWeight: number | null = null;

  while (heap.size > 0) {
    const cur = heap.pop()!;
    if (cutoffWeight !== null && cur.fEst > cutoffWeight + 1e-9) break;
    const u = cur.nodes[cur.nodes.length - 1];
    if (cur.depth === totalHops) {
      if (u === tIdx) {
        const key = nodeKey(cur.nodes);
        const prev = found.get(key);
        if (!prev || compareNumberArrays(cur.edges, prev.edges) < 0) {
          found.set(key, {
            hops: totalHops,
            weight: cur.gBefore,
            nodes: cur.nodes,
            edges: cur.edges,
            relTypes: cur.relTypes,
            dirs: cur.dirs,
            flags: cur.flags,
          });
        }
        if (found.size >= maxPaths && cutoffWeight === null) {
          const weights = Array.from(found.values(), v => v.weight).sort((a, b) => a - b);
          cutoffWeight = weights[maxPaths - 1];
        }
      }
      continue;
    }

    const nodeW = cur.depth > 0 ? Math.log2(Math.max(nodeDeg[u], 2)) : 0.0;
    const gNext = cur.gBefore + nodeW;
    const nxtRem = minRem[cur.depth + 1];
    const outs = dagOut[cur.depth].get(u);
    if (!outs) continue;
    for (const e of outs) {
      if (cur.nodes.includes(e.to)) continue;
      const rem = nxtRem.get(e.to);
      if (rem === undefined) continue;
      heap.push({
        fEst: gNext + rem,
        depth: cur.depth + 1,
        nodes: [...cur.nodes, e.to],
        edges: [...cur.edges, e.edgeIdx],
        relTypes: [...cur.relTypes, e.relTypeId],
        dirs: [...cur.dirs, e.dir],
        flags: [...cur.flags, e.flags],
        gBefore: gNext,
      });
    }
  }
  return found;
}

interface WalkState {
  nodes: number[];
  edges: number[];
  relTypes: number[];
  dirs: (1 | -1)[];
  flags: number[];
  cost: number;
}

function enumerateLongerLengthPaths(
  graph: CsrGraphIndex,
  sIdx: number,
  tIdx: number,
  targetLen: number,
  includeAssumedOpen: boolean,
  allowedRelTypes: Uint8Array | null,
  hubCap: number,
  nodeDeg: Int32Array,
  found: Map<string, StoredPath>,
): void {
  const fwdReach: Set<number>[] = [new Set([sIdx])];
  const bwdReach: Set<number>[] = [new Set([tIdx])];
  const fwdRev: Map<number, ParentStep[]>[] = [new Map()];
  const bwdRev: Map<number, ParentStep[]>[] = [new Map()];

  let dF = 0;
  let dB = 0;
  while (dF + dB < targetLen) {
    const fExp: number[] = [];
    for (const u of fwdReach[dF]) {
      if (u !== tIdx && (dF === 0 || nodeDeg[u] <= hubCap)) fExp.push(u);
    }
    const bExp: number[] = [];
    for (const u of bwdReach[dB]) {
      if (u !== sIdx && (dB === 0 || nodeDeg[u] <= hubCap)) bExp.push(u);
    }
    if (fExp.length === 0 || bExp.length === 0) return;

    let fWork = 0;
    for (const u of fExp) fWork += graph.adjOffset[u + 1] - graph.adjOffset[u];
    let bWork = 0;
    for (const u of bExp) bWork += graph.adjOffset[u + 1] - graph.adjOffset[u];

    if (fWork <= bWork) {
      const nxt = new Set<number>();
      const rmap = new Map<number, ParentStep[]>();
      for (const u of fExp) {
        forEachValidNeighbor(graph, u, includeAssumedOpen, allowedRelTypes, (nb, edgeIdx, relTypeId, dir, flags) => {
          if (nb === sIdx) return;
          nxt.add(nb);
          let arr = rmap.get(nb);
          if (!arr) {
            arr = [];
            rmap.set(nb, arr);
          }
          arr.push({ parent: u, edgeIdx, relTypeId, dir, flags });
        });
      }
      if (nxt.size === 0) return;
      fwdReach.push(nxt);
      fwdRev.push(rmap);
      dF++;
    } else {
      const nxt = new Set<number>();
      const rmap = new Map<number, ParentStep[]>();
      for (const u of bExp) {
        forEachValidNeighbor(graph, u, includeAssumedOpen, allowedRelTypes, (nb, edgeIdx, relTypeId, dir, flags) => {
          if (nb === tIdx) return;
          nxt.add(nb);
          let arr = rmap.get(nb);
          if (!arr) {
            arr = [];
            rmap.set(nb, arr);
          }
          arr.push({ parent: u, edgeIdx, relTypeId, dir: (-dir) as 1 | -1, flags });
        });
      }
      if (nxt.size === 0) return;
      bwdReach.push(nxt);
      bwdRev.push(rmap);
      dB++;
    }
  }

  const canMeet = new Set<number>();
  for (const m of fwdReach[dF]) {
    if (bwdReach[dB].has(m) && (dF === 0 || dB === 0 || nodeDeg[m] <= hubCap)) {
      canMeet.add(m);
    }
  }
  if (canMeet.size === 0) return;

  const fwdOut: Map<number, DagEdge[]>[] = Array.from({ length: dF }, () => new Map());
  let active = new Set<number>(canMeet);
  for (let k = dF; k > 0; k--) {
    const prevActive = new Set<number>();
    const rmap = fwdRev[k];
    const outK = fwdOut[k - 1];
    for (const child of active) {
      const steps = rmap.get(child);
      if (!steps) continue;
      for (const step of steps) {
        let arr = outK.get(step.parent);
        if (!arr) {
          arr = [];
          outK.set(step.parent, arr);
        }
        arr.push({ to: child, edgeIdx: step.edgeIdx, relTypeId: step.relTypeId, dir: step.dir, flags: step.flags });
        prevActive.add(step.parent);
      }
    }
    active = prevActive;
  }
  if (!active.has(sIdx)) return;

  const bwdOut: Map<number, DagEdge[]>[] = Array.from({ length: dB }, () => new Map());
  active = new Set<number>(canMeet);
  for (let k = dB; k > 0; k--) {
    const prevActive = new Set<number>();
    const rmap = bwdRev[k];
    const outK = bwdOut[k - 1];
    for (const child of active) {
      const steps = rmap.get(child);
      if (!steps) continue;
      for (const step of steps) {
        let arr = outK.get(step.parent);
        if (!arr) {
          arr = [];
          outK.set(step.parent, arr);
        }
        arr.push({ to: child, edgeIdx: step.edgeIdx, relTypeId: step.relTypeId, dir: step.dir, flags: step.flags });
        prevActive.add(step.parent);
      }
    }
    active = prevActive;
  }
  if (!active.has(tIdx)) return;

  let fWalks: WalkState[] = [{ nodes: [sIdx], edges: [], relTypes: [], dirs: [], flags: [], cost: 0 }];
  for (let k = 0; k < dF; k++) {
    const nxtWalks: WalkState[] = [];
    const outK = fwdOut[k];
    for (const w of fWalks) {
      const u = w.nodes[w.nodes.length - 1];
      const stepW = k > 0 ? Math.log2(Math.max(nodeDeg[u], 2)) : 0.0;
      const outs = outK.get(u);
      if (!outs) continue;
      for (const e of outs) {
        if (w.nodes.includes(e.to)) continue;
        nxtWalks.push({
          nodes: [...w.nodes, e.to],
          edges: [...w.edges, e.edgeIdx],
          relTypes: [...w.relTypes, e.relTypeId],
          dirs: [...w.dirs, e.dir],
          flags: [...w.flags, e.flags],
          cost: w.cost + stepW,
        });
      }
    }
    fWalks = nxtWalks;
    if (fWalks.length === 0) return;
  }

  let bWalks: WalkState[] = [{ nodes: [tIdx], edges: [], relTypes: [], dirs: [], flags: [], cost: 0 }];
  for (let k = 0; k < dB; k++) {
    const nxtWalks: WalkState[] = [];
    const outK = bwdOut[k];
    for (const w of bWalks) {
      const u = w.nodes[w.nodes.length - 1];
      const stepW = k > 0 ? Math.log2(Math.max(nodeDeg[u], 2)) : 0.0;
      const outs = outK.get(u);
      if (!outs) continue;
      for (const e of outs) {
        if (w.nodes.includes(e.to)) continue;
        nxtWalks.push({
          nodes: [...w.nodes, e.to],
          edges: [...w.edges, e.edgeIdx],
          relTypes: [...w.relTypes, e.relTypeId],
          dirs: [...w.dirs, e.dir],
          flags: [...w.flags, e.flags],
          cost: w.cost + stepW,
        });
      }
    }
    bWalks = nxtWalks;
    if (bWalks.length === 0) return;
  }

  const fByM = new Map<number, WalkState[]>();
  for (const w of fWalks) {
    const m = w.nodes[w.nodes.length - 1];
    let list = fByM.get(m);
    if (!list) {
      list = [];
      fByM.set(m, list);
    }
    list.push(w);
  }
  const bByM = new Map<number, WalkState[]>();
  for (const w of bWalks) {
    const m = w.nodes[w.nodes.length - 1];
    let list = bByM.get(m);
    if (!list) {
      list = [];
      bByM.set(m, list);
    }
    list.push(w);
  }

  for (const m of canMeet) {
    const flist = fByM.get(m);
    const blist = bByM.get(m);
    if (!flist || !blist) continue;
    const meetW = dF > 0 && dB > 0 ? Math.log2(Math.max(nodeDeg[m], 2)) : 0.0;
    for (const fw of flist) {
      const fPrefix = new Set<number>(fw.nodes.slice(0, -1));
      for (const bw of blist) {
        let overlap = false;
        for (let i = 0; i < bw.nodes.length - 1; i++) {
          if (fPrefix.has(bw.nodes[i])) {
            overlap = true;
            break;
          }
        }
        if (overlap) continue;
        const fullNodes = [...fw.nodes, ...bw.nodes.slice(0, -1).reverse()];
        const fullEdges = [...fw.edges, ...bw.edges.slice().reverse()];
        const fullRelTypes = [...fw.relTypes, ...bw.relTypes.slice().reverse()];
        const fullDirs = [...fw.dirs, ...bw.dirs.slice().reverse()];
        const fullFlags = [...fw.flags, ...bw.flags.slice().reverse()];
        const weight = fw.cost + bw.cost + meetW;
        const key = nodeKey(fullNodes);
        const prev = found.get(key);
        if (!prev || compareNumberArrays(fullEdges, prev.edges) < 0) {
          found.set(key, {
            hops: targetLen,
            weight,
            nodes: fullNodes,
            edges: fullEdges,
            relTypes: fullRelTypes,
            dirs: fullDirs,
            flags: fullFlags,
          });
        }
      }
    }
  }
}

interface SingleTierOutput {
  paths: StoredPath[];
  hubNodesSkipped: number;
}

function searchSingleTier(
  graph: CsrGraphIndex,
  sIdx: number,
  tIdx: number,
  hubCap: number,
  maxHops: number,
  includeAssumedOpen: boolean,
  allowedRelTypes: Uint8Array | null,
  nodeDeg: Int32Array,
  maxPaths: number,
): SingleTierOutput {
  const fwdDist = new Int32Array(graph.numNodes);
  const bwdDist = new Int32Array(graph.numNodes);
  fwdDist.fill(-1);
  bwdDist.fill(-1);
  fwdDist[sIdx] = 0;
  bwdDist[tIdx] = 0;

  const fwdLayers: Set<number>[] = [new Set([sIdx])];
  const bwdLayers: Set<number>[] = [new Set([tIdx])];
  const fwdParents: Map<number, ParentStep[]>[] = [new Map()];
  const bwdParents: Map<number, ParentStep[]>[] = [new Map()];
  const skippedHubs = new Set<number>();

  let dF = 0;
  let dB = 0;
  let meetNodes = new Set<number>();

  while (dF + dB < maxHops) {
    const fExp: number[] = [];
    for (const u of fwdLayers[dF]) {
      if (u === tIdx) continue;
      if (dF > 0 && nodeDeg[u] > hubCap) {
        skippedHubs.add(u);
        continue;
      }
      fExp.push(u);
    }

    const bExp: number[] = [];
    for (const u of bwdLayers[dB]) {
      if (u === sIdx) continue;
      if (dB > 0 && nodeDeg[u] > hubCap) {
        skippedHubs.add(u);
        continue;
      }
      bExp.push(u);
    }

    if (fExp.length === 0 || bExp.length === 0) {
      return { paths: [], hubNodesSkipped: skippedHubs.size };
    }

    let fWork = 0;
    for (const u of fExp) fWork += graph.adjOffset[u + 1] - graph.adjOffset[u];
    let bWork = 0;
    for (const u of bExp) bWork += graph.adjOffset[u + 1] - graph.adjOffset[u];

    if (fWork <= bWork) {
      const nextDepth = dF + 1;
      const nxtLayer = new Set<number>();
      const pmap = new Map<number, ParentStep[]>();
      for (const u of fExp) {
        forEachValidNeighbor(graph, u, includeAssumedOpen, allowedRelTypes, (nb, edgeIdx, relTypeId, dir, flags) => {
          const prevD = fwdDist[nb];
          if (prevD !== -1 && prevD < nextDepth) return;
          if (prevD === -1) {
            fwdDist[nb] = nextDepth;
            nxtLayer.add(nb);
          }
          let arr = pmap.get(nb);
          if (!arr) {
            arr = [];
            pmap.set(nb, arr);
          }
          arr.push({ parent: u, edgeIdx, relTypeId, dir, flags });
        });
      }
      if (nxtLayer.size === 0) return { paths: [], hubNodesSkipped: skippedHubs.size };
      fwdLayers.push(nxtLayer);
      fwdParents.push(pmap);
      dF = nextDepth;

      const bFront = bwdLayers[dB];
      const meets = new Set<number>();
      for (const m of nxtLayer) {
        if (!bFront.has(m)) continue;
        if (dF > 0 && dB > 0 && nodeDeg[m] > hubCap) {
          skippedHubs.add(m);
          continue;
        }
        meets.add(m);
      }
      if (meets.size > 0) {
        meetNodes = meets;
        break;
      }
    } else {
      const nextDepth = dB + 1;
      const nxtLayer = new Set<number>();
      const pmap = new Map<number, ParentStep[]>();
      for (const u of bExp) {
        forEachValidNeighbor(graph, u, includeAssumedOpen, allowedRelTypes, (nb, edgeIdx, relTypeId, dir, flags) => {
          const prevD = bwdDist[nb];
          if (prevD !== -1 && prevD < nextDepth) return;
          if (prevD === -1) {
            bwdDist[nb] = nextDepth;
            nxtLayer.add(nb);
          }
          let arr = pmap.get(nb);
          if (!arr) {
            arr = [];
            pmap.set(nb, arr);
          }
          // Direction relative to s -> t is opposite of walking t -> s.
          arr.push({ parent: u, edgeIdx, relTypeId, dir: (-dir) as 1 | -1, flags });
        });
      }
      if (nxtLayer.size === 0) return { paths: [], hubNodesSkipped: skippedHubs.size };
      bwdLayers.push(nxtLayer);
      bwdParents.push(pmap);
      dB = nextDepth;

      const fFront = fwdLayers[dF];
      const meets = new Set<number>();
      for (const m of nxtLayer) {
        if (!fFront.has(m)) continue;
        if (dF > 0 && dB > 0 && nodeDeg[m] > hubCap) {
          skippedHubs.add(m);
          continue;
        }
        meets.add(m);
      }
      if (meets.size > 0) {
        meetNodes = meets;
        break;
      }
    }
  }

  if (meetNodes.size === 0) {
    return { paths: [], hubNodesSkipped: skippedHubs.size };
  }

  const shortestHops = dF + dB;
  const found = reconstructShortestDagPaths(
    sIdx,
    tIdx,
    dF,
    dB,
    meetNodes,
    fwdParents,
    bwdParents,
    nodeDeg,
    maxPaths,
  );

  if (found.size < maxPaths && shortestHops < maxHops) {
    for (let targetLen = shortestHops + 1; targetLen <= maxHops; targetLen++) {
      enumerateLongerLengthPaths(
        graph,
        sIdx,
        tIdx,
        targetLen,
        includeAssumedOpen,
        allowedRelTypes,
        hubCap,
        nodeDeg,
        found,
      );
      if (found.size >= maxPaths) break;
    }
  }

  const ranked = Array.from(found.values())
    .sort((a, b) => {
      if (a.hops !== b.hops) return a.hops - b.hops;
      const wa = Math.round(a.weight * 1e12);
      const wb = Math.round(b.weight * 1e12);
      if (wa !== wb) return wa - wb;
      const dn = compareNumberArrays(a.nodes, b.nodes);
      if (dn !== 0) return dn;
      return compareNumberArrays(a.edges, b.edges);
    })
    .slice(0, maxPaths);

  return { paths: ranked, hubNodesSkipped: skippedHubs.size };
}

function hydratePaths(
  graph: CsrGraphIndex,
  tier: 1 | 2,
  stored: readonly StoredPath[],
): ShortestPathMatch[] {
  return stored.map(item => {
    const entityIds = item.nodes.map(idx => graph.entityIds[idx]);
    const hopsDetail: PathHop[] = [];
    for (let i = 0; i < item.edges.length; i++) {
      const fromIdx = item.nodes[i];
      const toIdx = item.nodes[i + 1];
      const relTypeId = item.relTypes[i];
      const relationshipType = graph.relTypeVocab[relTypeId] ?? `rel_${relTypeId}`;
      const flags = item.flags[i];
      hopsDetail.push({
        fromEntityId: graph.entityIds[fromIdx],
        fromName: graph.canonicalNames[fromIdx] || graph.entityIds[fromIdx],
        toEntityId: graph.entityIds[toIdx],
        toName: graph.canonicalNames[toIdx] || graph.entityIds[toIdx],
        edgeIdx: item.edges[i],
        relTypeId,
        relationshipType,
        family: classifyRelationshipFamily(relationshipType),
        direction: item.dirs[i],
        flags,
        assumedOpen: (flags & FLAG_ASSUMED_OPEN) !== 0,
      });
    }
    return {
      tier,
      hops: item.hops,
      pathWeight: item.weight,
      nodeIndices: item.nodes,
      edgeIndices: item.edges,
      edgeDirs: item.dirs,
      entityIds,
      hopsDetail,
    };
  });
}

/**
 * Run Two-Tier Progressive Hub-Capped BiBFS over a loaded `CsrGraphIndex`.
 */
export function findShortestPaths(
  graph: CsrGraphIndex,
  options: SixDegreesOptions,
): SixDegreesSearchResult {
  const t0 = performance.now();
  const maxHops = Math.max(0, Math.min(6, Math.trunc(options.maxHops ?? DEFAULT_MAX_HOPS)));
  const maxPaths = Math.max(1, Math.min(10, Math.trunc(options.maxPaths ?? DEFAULT_MAX_PATHS)));
  const includeAssumedOpen = Boolean(options.includeAssumedOpen);
  const tier1HubCap = Math.max(1, Math.trunc(options.tier1HubCap ?? DEFAULT_TIER1_HUB_CAP));
  const tier2HubCap = Math.max(tier1HubCap, Math.trunc(options.tier2HubCap ?? DEFAULT_TIER2_HUB_CAP));
  const families: RelationshipFamily[] = (options.relationshipFamilies ?? []).filter(f =>
    RELATIONSHIP_FAMILY_IDS.has(f),
  );
  const mode = includeAssumedOpen ? 'links_with_assumed_open' : 'strict_links';

  const sIdx = graph.entityToIdx.get(options.srcEntityId);
  const tIdx = graph.entityToIdx.get(options.dstEntityId);
  if (sIdx === undefined || tIdx === undefined) {
    return {
      srcEntityId: options.srcEntityId,
      dstEntityId: options.dstEntityId,
      found: false,
      tierUsed: null,
      hubCapUsed: null,
      tier1HubCap,
      tier2HubCap,
      hubNodesSkipped: 0,
      hubCapExplanation:
        sIdx === undefined && tIdx === undefined
          ? 'Neither endpoint appears in this graph shard.'
          : `${sIdx === undefined ? options.srcEntityId : options.dstEntityId} does not appear in this graph shard.`,
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      paths: [],
    };
  }

  if (sIdx === tIdx) {
    return {
      srcEntityId: options.srcEntityId,
      dstEntityId: options.dstEntityId,
      found: true,
      tierUsed: 1,
      hubCapUsed: tier1HubCap,
      tier1HubCap,
      tier2HubCap,
      hubNodesSkipped: 0,
      hubCapExplanation: 'Source and target refer to the same canonical entity (0 hops).',
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      paths: [
        {
          tier: 1,
          hops: 0,
          pathWeight: 0,
          nodeIndices: [sIdx],
          edgeIndices: [],
          edgeDirs: [],
          entityIds: [options.srcEntityId],
          hopsDetail: [],
        },
      ],
    };
  }

  if (maxHops === 0) {
    return {
      srcEntityId: options.srcEntityId,
      dstEntityId: options.dstEntityId,
      found: false,
      tierUsed: null,
      hubCapUsed: null,
      tier1HubCap,
      tier2HubCap,
      hubNodesSkipped: 0,
      hubCapExplanation: 'Maximum hop limit is 0.',
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      paths: [],
    };
  }

  const allowedRelTypes = buildAllowedRelTypeBitset(graph.relTypeVocab, families);
  const nodeDeg = includeAssumedOpen ? graph.linkDegree : graph.strictDegree;

  const tier1 = searchSingleTier(
    graph,
    sIdx,
    tIdx,
    tier1HubCap,
    maxHops,
    includeAssumedOpen,
    allowedRelTypes,
    nodeDeg,
    maxPaths,
  );

  if (tier1.paths.length > 0) {
    const skippedNote =
      tier1.hubNodesSkipped > 0
        ? ` Bypassed ${tier1.hubNodesSkipped} high-degree hub${tier1.hubNodesSkipped === 1 ? '' : 's'} (> ${tier1HubCap} links) to surface tighter institutional ties.`
        : '';
    return {
      srcEntityId: options.srcEntityId,
      dstEntityId: options.dstEntityId,
      found: true,
      tierUsed: 1,
      hubCapUsed: tier1HubCap,
      tier1HubCap,
      tier2HubCap,
      hubNodesSkipped: tier1.hubNodesSkipped,
      hubCapExplanation: `Tier 1 strict institutional pass (intermediate hub cap ≤ ${tier1HubCap}).${skippedNote}`,
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      paths: hydratePaths(graph, 1, tier1.paths),
    };
  }

  const tier2 = searchSingleTier(
    graph,
    sIdx,
    tIdx,
    tier2HubCap,
    maxHops,
    includeAssumedOpen,
    allowedRelTypes,
    nodeDeg,
    maxPaths,
  );

  if (tier2.paths.length > 0) {
    return {
      srcEntityId: options.srcEntityId,
      dstEntityId: options.dstEntityId,
      found: true,
      tierUsed: 2,
      hubCapUsed: tier2HubCap,
      tier1HubCap,
      tier2HubCap,
      hubNodesSkipped: tier1.hubNodesSkipped + tier2.hubNodesSkipped,
      hubCapExplanation: `Tier 2 expanded pass (hub cap ≤ ${tier2HubCap}) used because no Tier 1 path (≤ ${tier1HubCap}) existed within ${maxHops} hops; ranked by lowest intermediate-node hub degree.`,
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      paths: hydratePaths(graph, 2, tier2.paths),
    };
  }

  return {
    srcEntityId: options.srcEntityId,
    dstEntityId: options.dstEntityId,
    found: false,
    tierUsed: null,
    hubCapUsed: tier2HubCap,
    tier1HubCap,
    tier2HubCap,
    hubNodesSkipped: tier1.hubNodesSkipped + tier2.hubNodesSkipped,
    hubCapExplanation: `No ${includeAssumedOpen ? 'current non-conflicted' : 'strict current'} path found within ${maxHops} hops (checked Tier 1 ≤ ${tier1HubCap} and Tier 2 ≤ ${tier2HubCap}).`,
    mode,
    relationshipFamilies: families,
    elapsedMs: performance.now() - t0,
    paths: [],
  };
}

export interface NodeSearchHit {
  entityId: string;
  canonicalName: string;
  entityKind: 'person' | 'organization' | 'government_unit';
  isTier2Ref: boolean;
  strictDegree: number;
  linkDegree: number;
  hubClass?: string | number | null;
}

export function entityKindFromCode(code: number, entityId: string): 'person' | 'organization' | 'government_unit' {
  if (entityId.startsWith('gov_unit:') || code === 2) return 'government_unit';
  if (entityId.startsWith('person:') || entityId.startsWith('ref_person:') || code === 0) return 'person';
  return 'organization';
}

/**
 * Fast prefix + substring search over loaded CSR graph nodes for entity autocomplete pickers.
 */
export function searchCsrNodes(
  graph: CsrGraphIndex,
  query: string,
  limit = 12,
): NodeSearchHit[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed || limit <= 0) return [];

  const exactIdIdx = graph.entityToIdx.get(query.trim());
  const scored: { idx: number; score: number }[] = [];

  for (let i = 0; i < graph.numNodes; i++) {
    const eid = graph.entityIds[i];
    const name = graph.canonicalNames[i];
    const nameLower = name.toLowerCase();
    const idLower = eid.toLowerCase();

    let score = 0;
    if (i === exactIdIdx || idLower === trimmed) {
      score = 1000;
    } else if (nameLower === trimmed) {
      score = 900;
    } else if (nameLower.startsWith(trimmed)) {
      score = 700;
    } else if (idLower.startsWith(trimmed)) {
      score = 650;
    } else {
      const pos = nameLower.indexOf(trimmed);
      if (pos >= 0) {
        score = pos === 0 || nameLower[pos - 1] === ' ' ? 500 : 300;
      } else {
        continue;
      }
    }
    // Mild boost for well-connected entities without drowning exact matches.
    score += Math.min(50, Math.log2(Math.max(graph.strictDegree[i], 1)) * 6);
    scored.push({ idx: i, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return graph.canonicalNames[a.idx].localeCompare(graph.canonicalNames[b.idx]);
  });

  return scored.slice(0, limit).map(({ idx }) => {
    const entityId = graph.entityIds[idx];
    return {
      entityId,
      canonicalName: graph.canonicalNames[idx] || entityId,
      entityKind: entityKindFromCode(graph.entityKinds[idx], entityId),
      isTier2Ref: entityId.startsWith('ref_org:') || entityId.startsWith('ref_person:'),
      strictDegree: graph.strictDegree[idx],
      linkDegree: graph.linkDegree[idx],
      ...(graph.hubClasses ? { hubClass: graph.hubClasses[idx] } : {}),
    };
  });
}

export interface EgoNetworkOptions {
  entityId: string;
  includeAssumedOpen?: boolean;
  relationshipFamilies?: readonly RelationshipFamily[];
  maxNeighborsPerCluster?: number;
  maxSharedPeers?: number;
  hubCap?: number;
  maxConnectorsForShared?: number;
  maxTwoHopVisits?: number;
}

export interface EgoNeighborItem {
  entityId: string;
  canonicalName: string;
  entityKind: 'person' | 'organization' | 'government_unit';
  isTier2Ref: boolean;
  relationshipTypes: string[];
  families: (RelationshipFamily | 'other')[];
  direction: 'outgoing' | 'incoming' | 'both';
  degree: number;
  assumedOpenOnly: boolean;
}

export interface EgoFamilyCluster {
  family: RelationshipFamily | 'other';
  label: string;
  totalCount: number;
  neighbors: EgoNeighborItem[];
}

export interface SharedConnectorSummary {
  entityId: string;
  canonicalName: string;
  degree: number;
}

export interface SharedNeighborPeer {
  entityId: string;
  canonicalName: string;
  entityKind: 'person' | 'organization' | 'government_unit';
  isTier2Ref: boolean;
  sharedCount: number;
  adamicAdarScore: number;
  isDirectNeighbor: boolean;
  degree: number;
  sharedConnectors: SharedConnectorSummary[];
  sharedFamilies: (RelationshipFamily | 'other')[];
}

export interface EgoNetworkResult {
  found: boolean;
  centerEntityId: string;
  centerName: string;
  centerKind: 'person' | 'organization' | 'government_unit';
  totalDirectNeighbors: number;
  hubCap: number;
  hubNeighborsSkippedForShared: number;
  sharedPeersTruncated: boolean;
  mode: 'strict_links' | 'links_with_assumed_open';
  relationshipFamilies: RelationshipFamily[];
  elapsedMs: number;
  clusters: EgoFamilyCluster[];
  sharedPeers: SharedNeighborPeer[];
}

const FAMILY_LABELS: Readonly<Record<RelationshipFamily | 'other', string>> = {
  lobbying_fara: 'Lobbying & FARA',
  boards_leadership: 'Boards & Leadership',
  ownership_control: 'Ownership & Control',
  grants_payments: 'Grants & Payments',
  sanctions_exclusions: 'Sanctions & Exclusions',
  revolving_door_hearings: 'Revolving Door & Hearings',
  other: 'Other Connections',
};

const FAMILY_ORDER: readonly (RelationshipFamily | 'other')[] = [
  'ownership_control',
  'boards_leadership',
  'lobbying_fara',
  'grants_payments',
  'sanctions_exclusions',
  'revolving_door_hearings',
  'other',
];

/**
 * Extract 1-hop neighborhood clusters and top 2-hop shared-neighbor peers directly from
 * a loaded `CsrGraphIndex`, strictly honoring `isEdgeTraversable` (conflicts & quarantined
 * cycles are never traversed) and hub-capping megahubs during shared-neighbor expansion.
 */
export function extractEgoNetwork(
  graph: CsrGraphIndex,
  options: EgoNetworkOptions,
): EgoNetworkResult {
  const t0 = performance.now();
  const includeAssumedOpen = Boolean(options.includeAssumedOpen);
  const maxNeighborsPerCluster = Math.max(1, Math.min(50, Math.trunc(options.maxNeighborsPerCluster ?? 12)));
  const maxSharedPeers = Math.max(1, Math.min(30, Math.trunc(options.maxSharedPeers ?? 10)));
  const hubCap = Math.max(1, Math.trunc(options.hubCap ?? DEFAULT_TIER1_HUB_CAP));
  const maxConnectorsForShared = Math.max(1, Math.min(5000, Math.trunc(options.maxConnectorsForShared ?? 500)));
  const maxTwoHopVisits = Math.max(10, Math.min(200_000, Math.trunc(options.maxTwoHopVisits ?? 50_000)));
  const families: RelationshipFamily[] = (options.relationshipFamilies ?? []).filter(f =>
    RELATIONSHIP_FAMILY_IDS.has(f),
  );
  const mode = includeAssumedOpen ? 'links_with_assumed_open' : 'strict_links';

  const centerIdx = graph.entityToIdx.get(options.entityId);
  if (centerIdx === undefined) {
    return {
      found: false,
      centerEntityId: options.entityId,
      centerName: options.entityId,
      centerKind: entityKindFromCode(1, options.entityId),
      totalDirectNeighbors: 0,
      hubCap,
      hubNeighborsSkippedForShared: 0,
      sharedPeersTruncated: false,
      mode,
      relationshipFamilies: families,
      elapsedMs: performance.now() - t0,
      clusters: [],
      sharedPeers: [],
    };
  }

  const allowedRelTypes = buildAllowedRelTypeBitset(graph.relTypeVocab, families);
  const nodeDeg = includeAssumedOpen ? graph.linkDegree : graph.strictDegree;

  interface DirectAgg {
    idx: number;
    relTypes: Set<string>;
    families: Set<RelationshipFamily | 'other'>;
    hasOut: boolean;
    hasIn: boolean;
    hasStrict: boolean;
  }

  const directMap = new Map<number, DirectAgg>();
  const start = graph.adjOffset[centerIdx];
  const end = graph.adjOffset[centerIdx + 1];
  for (let pos = start; pos < end; pos++) {
    const flags = graph.adjFlags[pos];
    if (!isEdgeTraversable(flags, includeAssumedOpen)) continue;
    const relTypeId = graph.adjRelTypeId[pos];
    if (allowedRelTypes !== null && allowedRelTypes[relTypeId] === 0) continue;
    const nb = graph.adjNeighbor[pos];
    if (nb === centerIdx) continue;
    const relType = graph.relTypeVocab[relTypeId] ?? `rel_${relTypeId}`;
    const fam = classifyRelationshipFamily(relType);
    const dir = graph.adjDir[pos];
    const isAssumed = (flags & FLAG_ASSUMED_OPEN) !== 0;

    let agg = directMap.get(nb);
    if (!agg) {
      agg = {
        idx: nb,
        relTypes: new Set(),
        families: new Set(),
        hasOut: false,
        hasIn: false,
        hasStrict: false,
      };
      directMap.set(nb, agg);
    }
    agg.relTypes.add(relType);
    agg.families.add(fam);
    if (dir === 1) agg.hasOut = true;
    else agg.hasIn = true;
    if (!isAssumed) agg.hasStrict = true;
  }

  // Group 1-hop neighbors by relationship family.
  const clusterBuckets = new Map<RelationshipFamily | 'other', EgoNeighborItem[]>();
  for (const agg of directMap.values()) {
    const eid = graph.entityIds[agg.idx];
    const item: EgoNeighborItem = {
      entityId: eid,
      canonicalName: graph.canonicalNames[agg.idx] || eid,
      entityKind: entityKindFromCode(graph.entityKinds[agg.idx], eid),
      isTier2Ref: eid.startsWith('ref_org:') || eid.startsWith('ref_person:'),
      relationshipTypes: Array.from(agg.relTypes).sort(),
      families: Array.from(agg.families).sort(),
      direction: agg.hasOut && agg.hasIn ? 'both' : agg.hasOut ? 'outgoing' : 'incoming',
      degree: nodeDeg[agg.idx],
      assumedOpenOnly: !agg.hasStrict,
    };
    for (const fam of agg.families) {
      let arr = clusterBuckets.get(fam);
      if (!arr) {
        arr = [];
        clusterBuckets.set(fam, arr);
      }
      arr.push(item);
    }
  }

  const clusters: EgoFamilyCluster[] = [];
  for (const fam of FAMILY_ORDER) {
    const items = clusterBuckets.get(fam);
    if (!items || items.length === 0) continue;
    items.sort((a, b) => {
      if (b.degree !== a.degree) return b.degree - a.degree;
      const cmp = a.canonicalName.localeCompare(b.canonicalName);
      return cmp !== 0 ? cmp : a.entityId.localeCompare(b.entityId);
    });
    clusters.push({
      family: fam,
      label: FAMILY_LABELS[fam],
      totalCount: items.length,
      neighbors: items.slice(0, maxNeighborsPerCluster),
    });
  }

  // Compute 2-hop shared-neighbor peers via non-hub direct connectors.
  interface PeerAcc {
    sharedCount: number;
    adamicAdarScore: number;
    connectors: number[];
    families: Set<RelationshipFamily | 'other'>;
  }

  const peerMap = new Map<number, PeerAcc>();
  let hubNeighborsSkippedForShared = 0;
  let sharedPeersTruncated = false;

  // Sort eligible non-hub connectors by ascending degree so tightest institutional bridges expand first.
  const eligibleConnectors: [number, DirectAgg][] = [];
  for (const entry of directMap.entries()) {
    const [connectorIdx] = entry;
    if (nodeDeg[connectorIdx] > hubCap) {
      hubNeighborsSkippedForShared++;
      continue;
    }
    eligibleConnectors.push(entry);
  }
  eligibleConnectors.sort((a, b) => nodeDeg[a[0]] - nodeDeg[b[0]] || a[0] - b[0]);

  let connectorsExpanded = 0;
  let twoHopVisits = 0;
  for (const [connectorIdx, connectorAgg] of eligibleConnectors) {
    if (connectorsExpanded >= maxConnectorsForShared || twoHopVisits >= maxTwoHopVisits) {
      sharedPeersTruncated = true;
      break;
    }
    connectorsExpanded++;
    const cDeg = nodeDeg[connectorIdx];
    const aaContribution = 1 / Math.log2(Math.max(cDeg, 2));
    forEachValidNeighbor(graph, connectorIdx, includeAssumedOpen, allowedRelTypes, (peerIdx, _edgeIdx, relTypeId) => {
      if (twoHopVisits >= maxTwoHopVisits) {
        sharedPeersTruncated = true;
        return;
      }
      twoHopVisits++;
      if (peerIdx === centerIdx) return;
      const relType = graph.relTypeVocab[relTypeId] ?? `rel_${relTypeId}`;
      const fam = classifyRelationshipFamily(relType);
      let acc = peerMap.get(peerIdx);
      if (!acc) {
        acc = {
          sharedCount: 0,
          adamicAdarScore: 0,
          connectors: [],
          families: new Set(),
        };
        peerMap.set(peerIdx, acc);
      }
      acc.sharedCount++;
      acc.adamicAdarScore += aaContribution;
      if (acc.connectors.length < 4) {
        acc.connectors.push(connectorIdx);
      }
      acc.families.add(fam);
      for (const cfam of connectorAgg.families) acc.families.add(cfam);
    });
  }

  const rankedPeers: SharedNeighborPeer[] = Array.from(peerMap.entries()).map(([peerIdx, acc]) => {
    const eid = graph.entityIds[peerIdx];
    return {
      entityId: eid,
      canonicalName: graph.canonicalNames[peerIdx] || eid,
      entityKind: entityKindFromCode(graph.entityKinds[peerIdx], eid),
      isTier2Ref: eid.startsWith('ref_org:') || eid.startsWith('ref_person:'),
      sharedCount: acc.sharedCount,
      adamicAdarScore: Math.round(acc.adamicAdarScore * 1000) / 1000,
      isDirectNeighbor: directMap.has(peerIdx),
      degree: nodeDeg[peerIdx],
      sharedConnectors: acc.connectors
        .sort((a, b) => nodeDeg[a] - nodeDeg[b] || graph.canonicalNames[a].localeCompare(graph.canonicalNames[b]))
        .map(cIdx => ({
          entityId: graph.entityIds[cIdx],
          canonicalName: graph.canonicalNames[cIdx] || graph.entityIds[cIdx],
          degree: nodeDeg[cIdx],
        })),
      sharedFamilies: Array.from(acc.families).sort(),
    };
  });

  rankedPeers.sort((a, b) => {
    if (b.sharedCount !== a.sharedCount) return b.sharedCount - a.sharedCount;
    const da = b.adamicAdarScore - a.adamicAdarScore;
    if (Math.abs(da) > 1e-9) return da;
    const cmp = a.canonicalName.localeCompare(b.canonicalName);
    return cmp !== 0 ? cmp : a.entityId.localeCompare(b.entityId);
  });

  const centerId = graph.entityIds[centerIdx];
  return {
    found: true,
    centerEntityId: centerId,
    centerName: graph.canonicalNames[centerIdx] || centerId,
    centerKind: entityKindFromCode(graph.entityKinds[centerIdx], centerId),
    totalDirectNeighbors: directMap.size,
    hubCap,
    hubNeighborsSkippedForShared,
    sharedPeersTruncated,
    mode,
    relationshipFamilies: families,
    elapsedMs: performance.now() - t0,
    clusters,
    sharedPeers: rankedPeers.slice(0, maxSharedPeers),
  };
}

export interface RemoteGraphFallbackOptions {
  workerBaseUrl: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Resolve a safe byte-range proxy URL on an optional `deploy/entities-graph/` Cloudflare Worker
 * when full-graph cross-family streaming is configured.
 */
export function buildEntitiesGraphWorkerUrl(
  workerBaseUrl: string,
  relativeArtifactPath: string,
): string {
  const base = new URL(workerBaseUrl);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && (base.hostname === '127.0.0.1' || base.hostname === 'localhost'))) {
    throw new GraphValidationError('Entities graph worker URL must use HTTPS.');
  }
  const cleanRel = relativeArtifactPath.replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\\') || cleanRel.includes('\0')) {
    throw new GraphValidationError(`Unsafe relative artifact path: ${relativeArtifactPath}`);
  }
  const normalizedBase = base.href.endsWith('/') ? base.href : `${base.href}/`;
  const resolved = new URL(cleanRel, normalizedBase);
  if (resolved.origin !== base.origin) {
    throw new GraphValidationError('Resolved worker artifact URL escaped worker origin.');
  }
  return resolved.href;
}
