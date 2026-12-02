import type { Filter, Row } from './catalog';
import { parseExact } from './exact-json';
import { targetKeys, type Navigation } from './navigation';

/**
 * Pure TypeScript helpers for inline citation splicing, `?mark=start-end`
 * passage highlighting, Unicode code-point <-> UTF-16 offset conversion,
 * synchronous UTF-8 SHA-256 digest verification, delegated citation preview
 * positioning, and semantic-role ranking for reverse/incoming citations.
 *
 * Compatible with Lane 7A (`spicyengine/search/citations.py`), SpicyRegs
 * `native_legal_references`, and Axiom's `source-citations.ts`.
 */

export const DEFINING_ROLES: ReadonlySet<string> = new Set([
  'defining',
  'primary',
  'module_source',
  'enacting',
  'codifying',
  'authority',
]);

export const VALUE_ATOM_KINDS: ReadonlySet<string> = new Set([
  'parameter',
  'parameter_table',
  'table_cell',
  'amount',
  'effective_period',
  'unit',
  'default',
]);

export const VALUE_ROLES: ReadonlySet<string> = new Set([
  ...VALUE_ATOM_KINDS,
  'value',
  'threshold',
  'rate',
]);

export const AMENDING_ROLES: ReadonlySet<string> = new Set([
  'amending',
  'amendment',
  'formula',
  'modifying',
  'repealing',
  'superseding',
  'implementing',
]);

export const GUARD_ROLES: ReadonlySet<string> = new Set([
  'guard',
  'mention',
  'condition',
  'predicate',
  'gate',
  'filter',
  'exception',
  'definition',
  'cross_reference',
  'incidental',
  'reference',
  'citation',
]);

export const REFERENCE_ATOM_KINDS: ReadonlySet<string> = new Set([
  'import',
  'ordering',
]);

export type CitationSemanticRole =
  | 'defining'
  | 'value'
  | 'amending'
  | 'guard'
  | 'reference';

/** Lower rank sorts higher (0 = defining, 1 = value, 2 = amending, 3 = guard/mention, 4 = reference). */
export type SemanticRankTier = 0 | 1 | 2 | 3 | 4;

export interface SemanticRoleMetadata {
  role?: string;
  semanticRole?: string;
  semantic_role?: string;
  citationRole?: string;
  citation_role?: string;
  citationTier?: string;
  citation_tier?: string;
  citationRank?: number;
  citation_rank?: number;
  atomKinds?: readonly string[];
  atom_kinds?: readonly string[];
  isModuleSource?: boolean;
  is_module_source?: boolean;
  rank?: number;
}

export interface NormalizedSemanticRole {
  role: CitationSemanticRole;
  rank: SemanticRankTier;
  explicit: boolean;
}

const RANK_TO_TIER: readonly CitationSemanticRole[] = [
  'defining',
  'value',
  'amending',
  'guard',
  'reference',
];

const TIER_TO_RANK: Readonly<Record<CitationSemanticRole, SemanticRankTier>> = {
  defining: 0,
  value: 1,
  amending: 2,
  guard: 3,
  reference: 4,
};

const ROLE_LABELS: Readonly<Record<CitationSemanticRole, string>> = {
  defining: 'Defining',
  value: 'Value',
  amending: 'Amending',
  guard: 'Guard',
  reference: 'Reference',
};

export function semanticRoleLabel(role: CitationSemanticRole): string {
  return ROLE_LABELS[role];
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function isValidTier(value: string): value is CitationSemanticRole {
  return Object.hasOwn(TIER_TO_RANK, value);
}

/**
 * Parse an already-normalized canonical tier name (`defining`, `value`,
 * `amending`, `guard`, `reference`) without reinterpreting `"reference"`
 * as a raw guard-level role token.
 */
export function normalizeCanonicalTier(value?: string | null): CitationSemanticRole | null {
  if (typeof value !== 'string') return null;
  const token = normalizeToken(value);
  return isValidTier(token) ? token : null;
}

function rankCombinedRoles(
  roles: ReadonlySet<string>,
  isModuleSource: boolean,
): { role: CitationSemanticRole; rank: SemanticRankTier } {
  if (isModuleSource) return { role: 'defining', rank: 0 };
  for (const token of roles) {
    if (DEFINING_ROLES.has(token)) return { role: 'defining', rank: 0 };
  }
  for (const token of roles) {
    if (VALUE_ROLES.has(token)) return { role: 'value', rank: 1 };
  }
  for (const token of roles) {
    if (AMENDING_ROLES.has(token)) return { role: 'amending', rank: 2 };
  }
  for (const token of roles) {
    if (GUARD_ROLES.has(token)) return { role: 'guard', rank: 3 };
  }
  if (roles.size > 0 && [...roles].every((token) => REFERENCE_ATOM_KINDS.has(token))) {
    return { role: 'reference', rank: 4 };
  }
  return { role: 'guard', rank: 3 };
}

/**
 * Normalize semantic-role metadata from SpicyEngine (`citation_rank`,
 * `citation_tier`, `citation_role`, `atom_kinds`, `is_module_source`),
 * Axiom `source-citations.ts`, or SpicyGov metadata.
 */
export function normalizeSemanticRole(
  input?: SemanticRoleMetadata | string | null,
  fallbackRole: CitationSemanticRole = 'guard',
): NormalizedSemanticRole {
  const fallbackRank = TIER_TO_RANK[fallbackRole];
  if (!input) {
    return { role: fallbackRole, rank: fallbackRank, explicit: false };
  }
  if (typeof input === 'string') {
    const token = normalizeToken(input);
    if (!token) return { role: fallbackRole, rank: fallbackRank, explicit: false };
    const known =
      DEFINING_ROLES.has(token) ||
      VALUE_ROLES.has(token) ||
      AMENDING_ROLES.has(token) ||
      GUARD_ROLES.has(token) ||
      REFERENCE_ATOM_KINDS.has(token);
    if (!known) return { role: fallbackRole, rank: fallbackRank, explicit: false };
    return { ...rankCombinedRoles(new Set([token]), false), explicit: true };
  }

  const isModuleSource = input.isModuleSource === true || input.is_module_source === true;
  const roles = new Set<string>();
  const rawRoles = [
    input.semanticRole,
    input.semantic_role,
    input.citationRole,
    input.citation_role,
    input.role,
  ];
  for (const raw of rawRoles) {
    if (typeof raw === 'string' && raw.trim()) {
      const token = normalizeToken(raw);
      if (token) roles.add(token);
    }
  }
  const atomKinds = input.atomKinds ?? input.atom_kinds;
  if (Array.isArray(atomKinds)) {
    for (const kind of atomKinds) {
      if (typeof kind === 'string' && kind.trim()) {
        const token = normalizeToken(kind);
        if (token) roles.add(token);
      }
    }
  }

  const hasSemanticInputs = isModuleSource || roles.size > 0;
  const computed = hasSemanticInputs ? rankCombinedRoles(roles, isModuleSource) : null;

  const rawRank = input.citationRank ?? input.citation_rank ?? input.rank;
  const validUpstreamRank =
    typeof rawRank === 'number' && Number.isSafeInteger(rawRank) && rawRank >= 0 && rawRank <= 4
      ? (rawRank as SemanticRankTier)
      : null;

  const rawTier = input.citationTier ?? input.citation_tier;
  const validUpstreamTier = normalizeCanonicalTier(rawTier);

  if (validUpstreamRank !== null) {
    const tier =
      validUpstreamTier && TIER_TO_RANK[validUpstreamTier] === validUpstreamRank
        ? validUpstreamTier
        : RANK_TO_TIER[validUpstreamRank];
    return { role: tier, rank: validUpstreamRank, explicit: true };
  }

  if (computed) {
    return { ...computed, explicit: true };
  }

  if (validUpstreamTier) {
    return {
      role: validUpstreamTier,
      rank: TIER_TO_RANK[validUpstreamTier],
      explicit: true,
    };
  }

  return { role: fallbackRole, rank: fallbackRank, explicit: false };
}

export function semanticRoleRank(
  input?: SemanticRoleMetadata | string | null,
  fallbackRole: CitationSemanticRole = 'guard',
): SemanticRankTier {
  return normalizeSemanticRole(input, fallbackRole).rank;
}

/**
 * Stably sort items by semantic-role rank (defining/value before amending
 * before guard/mention before reference), preserving original order on ties.
 */
export function rankBySemanticRole<T>(
  items: readonly T[],
  classify: (item: T) => { rank: SemanticRankTier; tieBreaker?: number },
): T[] {
  return items
    .map((item, index) => ({ item, index, ...classify(item) }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const tbA = a.tieBreaker ?? 0;
      const tbB = b.tieBreaker ?? 0;
      if (tbA !== tbB) return tbA - tbB;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

// Pure synchronous UTF-8 SHA-256 (FIPS 180-4) so text_sha256 bindings verify
// fail-closed during synchronous React render and SSR without external deps.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const UTF8_ENCODER = new TextEncoder();

export function sha256Hex(text: string): string {
  const bytes = UTF8_ENCODER.encode(text);
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length << 3) >>> 0;
  const paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export type OffsetUnit = 'unicode_code_points' | 'utf16';

export interface CitationPreviewData {
  heading?: string | null;
  snippet?: string | null;
  effective?: string | null;
  /** Canonical semantic tier (`defining` | `value` | `amending` | `guard` | `reference`). */
  tier?: CitationSemanticRole | null;
  role?: CitationSemanticRole | string | null;
  label?: string | null;
  href?: string | null;
}

export interface InlineCitationSpan extends SemanticRoleMetadata {
  start_offset: number;
  end_offset: number;
  /** Offset coordinate unit (`unicode_code_points` by default to match SpicyEngine/SpicyDocs). */
  offset_unit?: OffsetUnit;
  /** Target citation identifier exposed via `data-cite`. */
  cite: string;
  /** Optional safe http(s) or same-origin root-relative URL. */
  href?: string;
  /** Optional cited text used for verification and globally unique stale-offset recovery. */
  citation_text?: string;
  /** Optional source field name binding this span to one specific column. */
  source_field?: string;
  /** Optional lowercase 64-hex UTF-8 SHA-256 binding this span to one text revision. */
  text_sha256?: string;
  /** Optional named readable-text rendition identifier. */
  text_rendition?: string;
  label?: string;
  preview?: CitationPreviewData;
  targetTable?: string;
  filters?: Filter[];
  /** Whether the single resolved target route represents a complete record identity (`detail=1`). */
  completeKey?: boolean;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface SplicedSegment {
  /** UTF-16 start index in the rendered string. */
  offset: number;
  /** UTF-16 exclusive end index in the rendered string. */
  end: number;
  text: string;
  kind: 'plain' | 'cite';
  citation?: InlineCitationSpan;
  marked: boolean;
  /**
   * For `kind: 'cite'` segments overlapping a mark range, local UTF-16 slice
   * `[start, end)` within `text` to highlight inside the single citation node.
   */
  markRange?: TextRange;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const TRUSTED_RELATIVE_ORIGIN = 'https://spicygov.invalid';
const HEX_SHA256 = /^(?:sha256:)?([a-f0-9]{64})$/;

/**
 * Only permit same-origin root-relative paths and explicit `http:` / `https:` URLs.
 * Re-verifies the exact returned string against the trusted base origin so dot-segment
 * collapses like `/a/..//evil.com` -> `//evil.com` are always rejected.
 */
export function safeCitationHref(href?: string | null): string | undefined {
  if (typeof href !== 'string') return undefined;
  const trimmed = href.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return undefined;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('\\')) {
      return undefined;
    }
    try {
      const resolved = new URL(trimmed, TRUSTED_RELATIVE_ORIGIN);
      if (resolved.origin !== TRUSTED_RELATIVE_ORIGIN) return undefined;
      const candidate = `${resolved.pathname}${resolved.search}${resolved.hash}`;
      if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) {
        return undefined;
      }
      const rechecked = new URL(candidate, TRUSTED_RELATIVE_ORIGIN);
      if (rechecked.origin !== TRUSTED_RELATIVE_ORIGIN || rechecked.pathname.startsWith('//')) {
        return undefined;
      }
      return candidate;
    } catch {
      return undefined;
    }
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** True when `utf16Index` falls between the high and low halves of a surrogate pair. */
export function bisectsSurrogatePair(text: string, utf16Index: number): boolean {
  if (utf16Index <= 0 || utf16Index >= text.length) return false;
  const prev = text.charCodeAt(utf16Index - 1);
  const curr = text.charCodeAt(utf16Index);
  return prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
}

/**
 * Build a lookup table mapping 0-based Unicode code-point index -> UTF-16
 * code-unit index in `text`. `table.length === codePointCount + 1`.
 */
export function buildCodePointIndexMap(text: string): Int32Array {
  const len = text.length;
  const table = new Int32Array(len + 1);
  let cp = 0;
  let i = 0;
  while (i < len) {
    table[cp++] = i;
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 2;
        continue;
      }
    }
    i += 1;
  }
  table[cp] = len;
  return table.subarray(0, cp + 1);
}

/**
 * Convert a half-open `[start, end)` range in `unit` into a verified UTF-16
 * `[start, end)` slice range against `body`, rejecting out-of-bounds indices
 * and any boundary that bisects a surrogate pair.
 */
export function toUtf16Range(
  start: number,
  end: number,
  unit: OffsetUnit,
  body: string,
  cpMap?: Int32Array,
): TextRange | null {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start
  ) {
    return null;
  }
  if (unit === 'unicode_code_points') {
    const map = cpMap ?? buildCodePointIndexMap(body);
    const cpCount = map.length - 1;
    if (end > cpCount) return null;
    const uStart = map[start];
    const uEnd = map[end];
    if (uEnd <= uStart || bisectsSurrogatePair(body, uStart) || bisectsSurrogatePair(body, uEnd)) {
      return null;
    }
    return { start: uStart, end: uEnd };
  }
  if (end > body.length) return null;
  if (bisectsSurrogatePair(body, start) || bisectsSurrogatePair(body, end)) {
    return null;
  }
  return { start, end };
}

function overlapsDisjointSorted(
  intervals: readonly TextRange[],
  start: number,
  end: number,
): boolean {
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = intervals[mid];
    if (end <= item.start) {
      hi = mid - 1;
    } else if (start >= item.end) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

interface ResolvedSpanEntry {
  span: InlineCitationSpan;
  uStart: number;
  uEnd: number;
  index: number;
  rank: SemanticRankTier;
}

function compareResolvedEntries(a: ResolvedSpanEntry, b: ResolvedSpanEntry): number {
  if (a.uStart !== b.uStart) return a.uStart - b.uStart;
  if (a.rank !== b.rank) return a.rank - b.rank;
  const lenDiff = (b.uEnd - b.uStart) - (a.uEnd - a.uStart);
  if (lenDiff !== 0) return lenDiff;
  return a.index - b.index;
}

/**
 * Resolve inline citation spans against `body` in two deterministic phases:
 * 1. Convert all declared offsets (code-point or UTF-16) and reserve verified
 *    spans first using overlap priority (`uStart` asc, semantic rank asc,
 *    longer span desc, input index asc).
 * 2. Recover stale spans (those carrying `citation_text` whose declared offsets
 *    are out-of-bounds or mismatched) ONLY when `citation_text` is globally
 *    unique in `body` (appears strictly once across the entire text, regardless
 *    of other reservations) and that unique position does not overlap any
 *    Phase-1 reservation or bisect a surrogate pair.
 *
 * Returns UTF-16-normalized non-overlapping spans ready for splicing.
 */
export function reanchorCitationSpans(
  body: string,
  spans: readonly InlineCitationSpan[],
  sharedCpMap?: Int32Array,
): InlineCitationSpan[] {
  if (!body || !spans.length) return [];
  const needsCpMap = spans.some((s) => s && (s.offset_unit ?? 'unicode_code_points') === 'unicode_code_points');
  const cpMap = needsCpMap ? (sharedCpMap ?? buildCodePointIndexMap(body)) : undefined;

  const verifiedCandidates: ResolvedSpanEntry[] = [];
  const staleByQuote = new Map<string, Array<{ span: InlineCitationSpan; index: number; rank: SemanticRankTier }>>();

  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    if (!span || typeof span.cite !== 'string' || !span.cite.trim()) continue;
    const unit: OffsetUnit = span.offset_unit ?? 'unicode_code_points';
    const range = toUtf16Range(span.start_offset, span.end_offset, unit, body, cpMap);
    const rank = semanticRoleRank(span);
    const quote = typeof span.citation_text === 'string' && span.citation_text.length > 0
      ? span.citation_text
      : null;

    if (range && (!quote || body.slice(range.start, range.end) === quote)) {
      verifiedCandidates.push({
        span: { ...span, start_offset: range.start, end_offset: range.end, offset_unit: 'utf16' },
        uStart: range.start,
        uEnd: range.end,
        index,
        rank,
      });
    } else if (quote) {
      let group = staleByQuote.get(quote);
      if (!group) {
        group = [];
        staleByQuote.set(quote, group);
      }
      group.push({ span, index, rank });
    }
  }

  // Phase 1: reserve verified spans in priority order.
  verifiedCandidates.sort(compareResolvedEntries);
  const reserved: ResolvedSpanEntry[] = [];
  const reservedRanges: TextRange[] = [];
  let cursor = 0;
  for (const entry of verifiedCandidates) {
    if (entry.uStart < cursor) continue;
    reserved.push(entry);
    reservedRanges.push({ start: entry.uStart, end: entry.uEnd });
    cursor = entry.uEnd;
  }

  if (staleByQuote.size === 0) {
    return reserved.map((entry) => entry.span);
  }

  // Phase 2: recover stale spans ONLY when the quote is globally unique in `body`.
  const recoveredCandidates: ResolvedSpanEntry[] = [];
  for (const [quote, group] of staleByQuote) {
    if (group.length !== 1) continue;
    const first = body.indexOf(quote);
    if (first === -1) continue;
    // Refuse recovery if `quote` appears more than once anywhere in `body`.
    if (body.indexOf(quote, first + 1) !== -1) continue;
    const end = first + quote.length;
    if (
      bisectsSurrogatePair(body, first) ||
      bisectsSurrogatePair(body, end) ||
      overlapsDisjointSorted(reservedRanges, first, end)
    ) {
      continue;
    }
    const only = group[0];
    recoveredCandidates.push({
      span: {
        ...only.span,
        start_offset: first,
        end_offset: end,
        offset_unit: 'utf16',
      },
      uStart: first,
      uEnd: end,
      index: only.index,
      rank: only.rank,
    });
  }

  if (recoveredCandidates.length === 0) {
    return reserved.map((entry) => entry.span);
  }

  recoveredCandidates.sort(compareResolvedEntries);
  const acceptedRecovered: ResolvedSpanEntry[] = [];
  let recCursor = 0;
  for (const entry of recoveredCandidates) {
    if (entry.uStart < recCursor) continue;
    acceptedRecovered.push(entry);
    recCursor = entry.uEnd;
  }

  return [...reserved, ...acceptedRecovered]
    .sort((a, b) => a.uStart - b.uStart)
    .map((entry) => entry.span);
}

/**
 * Single-pass `(start_offset, end_offset)` inline citation splicer.
 *
 * - Converts `unicode_code_points` (default) or `utf16` offsets cleanly once
 *   against `body` (skipping code-point map allocation when all spans are
 *   already `utf16`), rejecting out-of-bounds and surrogate-bisecting spans.
 * - Never mutates caller input; sorts deterministically.
 * - Preserves the lossless invariant: `segments.map(s => s.text).join('') === body`.
 */
export function spliceInlineCitations(
  body: string,
  spans: readonly InlineCitationSpan[],
  sharedCpMap?: Int32Array,
): SplicedSegment[] {
  if (!body) return [];
  if (!spans.length) {
    return [{ offset: 0, end: body.length, text: body, kind: 'plain', marked: false }];
  }

  const needsCpMap = spans.some((s) => s && (s.offset_unit ?? 'unicode_code_points') === 'unicode_code_points');
  const cpMap = needsCpMap ? (sharedCpMap ?? buildCodePointIndexMap(body)) : undefined;
  const valid: ResolvedSpanEntry[] = [];
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    if (!span || typeof span.cite !== 'string' || !span.cite.trim()) continue;
    const unit: OffsetUnit = span.offset_unit ?? 'unicode_code_points';
    const range = toUtf16Range(span.start_offset, span.end_offset, unit, body, cpMap);
    if (!range) continue;
    valid.push({
      span,
      uStart: range.start,
      uEnd: range.end,
      index,
      rank: semanticRoleRank(span),
    });
  }

  valid.sort(compareResolvedEntries);

  const out: SplicedSegment[] = [];
  let cursor = 0;

  for (const { span, uStart, uEnd } of valid) {
    if (uStart < cursor) {
      continue;
    }
    if (uStart > cursor) {
      out.push({
        offset: cursor,
        end: uStart,
        text: body.slice(cursor, uStart),
        kind: 'plain',
        marked: false,
      });
    }
    out.push({
      offset: uStart,
      end: uEnd,
      text: body.slice(uStart, uEnd),
      kind: 'cite',
      citation: span,
      marked: false,
    });
    cursor = uEnd;
  }

  if (cursor < body.length) {
    out.push({
      offset: cursor,
      end: body.length,
      text: body.slice(cursor),
      kind: 'plain',
      marked: false,
    });
  }

  return out;
}

/** Parse a `?mark=start-end` query parameter into a strictly valid range. */
export function parseMarkParam(raw: string | null | undefined): TextRange | null {
  if (!raw) return null;
  const match = /^(\d+)-(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) {
    return null;
  }
  return { start, end };
}

export function formatMarkParam(range: TextRange | null | undefined): string | null {
  if (
    !range ||
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.start >= range.end
  ) {
    return null;
  }
  return `${range.start}-${range.end}`;
}

export function readMarkParams(search: string): {
  range: TextRange | null;
  markText: string | null;
  markField: string | null;
} {
  const params = new URLSearchParams(search);
  return {
    range: parseMarkParam(params.get('mark')),
    markText: params.get('mt'),
    markField: params.get('markField'),
  };
}

/**
 * Validate and convert a `?mark=start-end` range (default `unicode_code_points`)
 * into a safe UTF-16 slice range against `body`. Rejects out-of-bounds indices
 * and surrogate-pair-bisecting boundaries. When `markText` (`&mt=`) is present,
 * verifies the slice matches and re-anchors only when globally unique in `body`.
 */
export function resolveMarkRange(
  range: TextRange | null | undefined,
  body: string,
  markText?: string | null,
  unit: OffsetUnit = 'unicode_code_points',
  sharedCpMap?: Int32Array,
): TextRange | null {
  if (!range || !body) return null;
  const utf16 = toUtf16Range(range.start, range.end, unit, body, sharedCpMap);
  if (!markText) return utf16;
  if (utf16 && body.slice(utf16.start, utf16.end) === markText) {
    return utf16;
  }
  const first = body.indexOf(markText);
  if (first === -1) return null;
  const end = first + markText.length;
  if (bisectsSurrogatePair(body, first) || bisectsSurrogatePair(body, end)) {
    return null;
  }
  if (body.indexOf(markText, first + 1) !== -1) {
    return null;
  }
  return { start: first, end };
}

/**
 * Apply a resolved UTF-16 mark range to spliced segments.
 * Plain segments split at mark boundaries; citation segments stay a single
 * interactive node carrying `markRange`.
 */
export function applyMarkRange(
  segments: readonly SplicedSegment[],
  range: TextRange | null | undefined,
): SplicedSegment[] {
  if (!range) {
    return segments.map((seg) => ({ ...seg, marked: false, markRange: undefined }));
  }
  const out: SplicedSegment[] = [];
  for (const seg of segments) {
    const segEnd = seg.offset + seg.text.length;
    if (range.end <= seg.offset || range.start >= segEnd) {
      out.push({ ...seg, marked: false, markRange: undefined });
      continue;
    }
    const ovStart = Math.max(range.start, seg.offset);
    const ovEnd = Math.min(range.end, segEnd);
    const toLocal = (pos: number) => pos - seg.offset;

    if (seg.kind === 'cite') {
      out.push({
        ...seg,
        marked: true,
        markRange: { start: toLocal(ovStart), end: toLocal(ovEnd) },
      });
      continue;
    }

    if (seg.offset < ovStart) {
      out.push({
        ...seg,
        offset: seg.offset,
        end: ovStart,
        text: seg.text.slice(0, toLocal(ovStart)),
        marked: false,
        markRange: undefined,
      });
    }
    out.push({
      ...seg,
      offset: ovStart,
      end: ovEnd,
      text: seg.text.slice(toLocal(ovStart), toLocal(ovEnd)),
      marked: true,
      markRange: undefined,
    });
    if (ovEnd < segEnd) {
      out.push({
        ...seg,
        offset: ovEnd,
        end: segEnd,
        text: seg.text.slice(toLocal(ovEnd)),
        marked: false,
        markRange: undefined,
      });
    }
  }
  return out;
}

export function buildAnnotatedSegments(
  body: string,
  citations: readonly InlineCitationSpan[] = [],
  mark?: string | TextRange | null,
  markText?: string | null,
  markUnit: OffsetUnit = 'unicode_code_points',
): SplicedSegment[] {
  if (!body) return [];
  const rawRange = typeof mark === 'string' ? parseMarkParam(mark) : mark ?? null;
  const needsCpMap =
    (rawRange !== null && markUnit === 'unicode_code_points') ||
    citations.some((c) => c && (c.offset_unit ?? 'unicode_code_points') === 'unicode_code_points');
  const cpMap = needsCpMap ? buildCodePointIndexMap(body) : undefined;
  const resolvedSpans = citations.length > 0 ? reanchorCitationSpans(body, citations, cpMap) : [];
  // resolvedSpans are already utf16; spliceInlineCitations skips cpMap creation.
  const spliced = spliceInlineCitations(body, resolvedSpans);
  const resolvedMark = resolveMarkRange(rawRange, body, markText, markUnit, cpMap);
  return applyMarkRange(spliced, resolvedMark);
}

const PREFERRED_MARK_FIELDS = [
  'record_entry_text',
  'text',
  'body',
  'summary',
  'description',
  'title',
] as const;

const BARE_HTTP_URL = /^https?:\/\//;

export interface SelectedMarkTarget {
  target: 'passage' | 'field';
  field: string;
}

/**
 * Choose at most ONE visible `<RecordText>` field in a record drawer to receive
 * a URL `?mark=start-end` highlight and scroll. Excludes bare `http(s)://` URL
 * values (rendered as external anchors rather than `RecordText`) and avoids
 * entity-decoded titles whose offsets changed unless `markText` matches.
 */
export function selectMarkedField(
  record: Row | null | undefined,
  columns: readonly { name: string }[],
  mark?: string | null,
  markText?: string | null,
  markField?: string | null,
  displayField?: (column: string, value: unknown) => string,
): SelectedMarkTarget | null {
  if (!record || !mark) return null;
  const range = parseMarkParam(mark);
  if (!range) return null;

  const readEligibleText = (column: string): string | null => {
    const val = record[column];
    if (typeof val !== 'string' || !val) return null;
    if (column !== 'record_entry_text' && BARE_HTTP_URL.test(val)) return null;
    const shown = displayField ? displayField(column, val) : val;
    if (shown !== val && !markText) return null;
    return shown;
  };

  if (markField) {
    const text = readEligibleText(markField);
    if (!text || !resolveMarkRange(range, text, markText)) return null;
    return {
      target: markField === 'record_entry_text' ? 'passage' : 'field',
      field: markField,
    };
  }

  const ordered: string[] = [];
  for (const preferred of PREFERRED_MARK_FIELDS) {
    if (preferred in record) ordered.push(preferred);
  }
  for (const col of columns) {
    if (col.name in record && !ordered.includes(col.name)) ordered.push(col.name);
  }
  for (const field of ordered) {
    const text = readEligibleText(field);
    if (text && resolveMarkRange(range, text, markText)) {
      return {
        target: field === 'record_entry_text' ? 'passage' : 'field',
        field,
      };
    }
  }
  return null;
}

export const PREVIEW_SHOW_DELAY_MS = 250;
export const PREVIEW_HIDE_GRACE_MS = 200;
export const PREVIEW_CARD_WIDTH = 380;
export const PREVIEW_SNIPPET_LEN = 300;

/** Flatten whitespace and truncate a passage cleanly at a word boundary. */
export function snippetOf(
  body: string | null | undefined,
  maxLen = PREVIEW_SNIPPET_LEN,
): string | null {
  if (!body) return null;
  const flat = body.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  if (flat.length <= maxLen) return flat;
  const cut = flat.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + '…';
}

export interface PreviewCardPosition {
  top: number;
  left: number;
  width: number;
  placement: 'below' | 'above';
}

/** Compute viewport-clamped fixed coordinates for a citation hover preview card. */
export function computePreviewCardPosition(
  rect: { left: number; top: number; bottom: number },
  viewport: { width: number; height: number },
  cardWidth = PREVIEW_CARD_WIDTH,
): PreviewCardPosition {
  const width = Math.max(120, Math.min(cardWidth, Math.max(120, viewport.width - 16)));
  const maxLeft = Math.max(8, viewport.width - width - 8);
  const left = Math.min(Math.max(rect.left, 8), maxLeft);
  const above = rect.bottom > viewport.height * 0.66;
  const top = above ? Math.max(8, rect.top - 8) : Math.max(8, rect.bottom + 8);
  return { top, left, width, placement: above ? 'above' : 'below' };
}

function toSafeOffset(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'bigint') {
    return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
  }
  return undefined;
}

function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = HEX_SHA256.exec(value.trim());
  return match ? match[1] : undefined;
}

/**
 * Parse a row's `citation_occurrences` value whether stored as a decoded array
 * or as strict JSON text (using `parseExact` with depth and unique-key checks).
 */
export function parseRowCitationOccurrences(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = parseExact(raw, true);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

interface CandidateRouteResolution {
  status: 'single' | 'ambiguous' | 'none';
  candidateCount: number;
  targetTable?: string;
  filters?: Filter[];
  href?: string;
  completeKey?: boolean;
}

/**
 * Build the canonical Explorer route URL for an inline citation destination
 * (matching `makeHref` parameter order, including `detail=1` and optional
 * `from` breadcrumb context so plain clicks and modified/direct anchor opens
 * reach the exact same location state).
 */
export function buildCitationRouteHref(
  targetTable: string,
  filters: readonly Filter[],
  completeKey?: boolean,
  fromLabel?: string,
): string {
  const params = new URLSearchParams({ table: targetTable });
  if (completeKey) params.set('detail', '1');
  if (filters.length) params.set('where', JSON.stringify(filters));
  if (fromLabel) params.set('from', fromLabel);
  return `/?${params}`;
}

/**
 * Shared click callback for Explorer and SourceConnections inline citations so
 * plain primary clicks forward the exact `(targetTable, filters, detail)` route
 * encoded in the anchor `href`.
 */
export function createCitationClickHandler(
  onOpen: (
    id: string,
    filters: Filter[],
    connection?: import('./navigation').Connection,
    detail?: boolean,
  ) => void,
): (citation: InlineCitationSpan) => boolean {
  return (citation) => {
    if (citation.targetTable && citation.filters) {
      onOpen(citation.targetTable, citation.filters, undefined, citation.completeKey === true);
      return true;
    }
    return false;
  };
}

function resolveCandidateRoute(
  rec: Record<string, unknown>,
  row: Row | undefined,
  navigationSpec: Navigation | undefined,
  fromLabel?: string,
): CandidateRouteResolution {
  if (!navigationSpec || !row) return { status: 'none', candidateCount: 0 };
  const status = rec.target_status;
  if (status !== undefined && status !== 'found' && status !== 'ambiguous') {
    return { status: 'none', candidateCount: 0 };
  }
  const candidateKeys = Array.isArray(rec.candidate_keys) ? rec.candidate_keys : [];
  const elementsToTry =
    navigationSpec.candidates && candidateKeys.length > 0
      ? candidateKeys
          .filter((k): k is Record<string, unknown> => Boolean(k && typeof k === 'object' && !Array.isArray(k)))
          .map((identity) => ({ ...rec, ...identity }))
      : [rec];

  const seen = new Set<string>();
  const matches: Array<{ targetTable: string; filters: Filter[]; href: string; completeKey: boolean }> = [];

  for (const element of elementsToTry) {
    for (const target of navigationSpec.targets) {
      if (target.table.startsWith('@') || target.available === false) continue;
      if (target.directions?.forward.available === false) continue;
      const values = targetKeys(target, element, row);
      if (!values) continue;
      const dedupeKey = JSON.stringify([target.table, values]);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const filters: Filter[] = target.columns.map((column, i) => ({
        column,
        value: values[i],
      }));
      const completeKey = target.completeKey === true;
      matches.push({
        targetTable: target.table,
        filters,
        href: buildCitationRouteHref(target.table, filters, completeKey, fromLabel),
        completeKey,
      });
    }
  }

  // Never silently pick candidate 0 when target_status is 'ambiguous' or multiple distinct routes match.
  if (status === 'ambiguous' || matches.length > 1) {
    return {
      status: 'ambiguous',
      candidateCount: Math.max(matches.length, candidateKeys.length),
    };
  }
  if (matches.length === 1) {
    return { status: 'single', candidateCount: 1, ...matches[0] };
  }
  return { status: 'none', candidateCount: 0 };
}

const ENGINE_RELATIVE_ROUTE = /^\/(?:passage|page)(?:$|[/?#])/;

function normalizeEngineOrigin(rawOrigin: string | undefined): string | undefined {
  if (!rawOrigin || typeof rawOrigin !== 'string') return undefined;
  const trimmed = rawOrigin.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
      return undefined;
    }
    if (parsed.username || parsed.password) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Resolve a producer occurrence URL safely:
 * - SpicyEngine-relative routes (`/passage`, `/page`, or relative paths on
 *   Engine occurrences) resolve against an explicitly configured `engineOrigin`
 *   and stay descriptive (`undefined`) when no Engine origin is configured so
 *   SpicyGov's static site never emits broken Engine-relative routes.
 * - Other URLs pass through `safeCitationHref`.
 */
export function resolveOccurrenceHref(
  rawUrl: string | null | undefined,
  options: { engineOrigin?: string; isEngineShape?: boolean } = {},
): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const isEngineRelative =
    ENGINE_RELATIVE_ROUTE.test(trimmed) ||
    (options.isEngineShape === true && trimmed.startsWith('/') && !trimmed.startsWith('/?'));
  if (isEngineRelative) {
    const safeRelative = safeCitationHref(trimmed);
    if (!safeRelative || !safeRelative.startsWith('/')) return undefined;
    const origin = normalizeEngineOrigin(options.engineOrigin);
    if (!origin) return undefined;
    try {
      const resolved = new URL(safeRelative, origin);
      if (resolved.origin !== origin) return undefined;
      return resolved.toString();
    } catch {
      return undefined;
    }
  }
  return safeCitationHref(trimmed);
}

export interface OccurrenceExtractionOptions {
  /** Bind spans to this exact displayed column/field name. */
  targetField?: string;
  /** Exact displayed body string for `targetField` or `targetRendition` (required for rendition SHA-256 verification). */
  targetText?: string;
  /** Bind rendition-scoped spans to this exact named rendition (`uslm-block-boundaries/1`, etc.). */
  targetRendition?: string;
  /** Verify producer `text_sha256` / `text_rendition_sha256` matches this digest when present. */
  expectedTextSha256?: string;
  /** Require every admitted occurrence to carry a valid `text_sha256` matching the target text. */
  requireTextSha256?: boolean;
  /** Optional configured SpicyEngine origin (`https://...`) for resolving Engine-relative `/passage` and `/page` URLs. */
  engineOrigin?: string;
  /** Optional source dataset label carried in both anchor `from` URL param and SPA `browse` navigation. */
  fromLabel?: string;
  /** Optional parent row used to verify rendition bindings and construct candidate routes. */
  row?: Row;
  /** Optional owning Navigation spec for turning `target_candidates` into Explorer routes. */
  navigationSpec?: Navigation;
  /** Optional custom href resolver fallback. */
  hrefFor?: (cite: string, raw: Record<string, unknown>) => string | undefined;
}

/**
 * Adapt producer citation occurrence payloads into verified `InlineCitationSpan`s.
 *
 * - Fails closed on missing, malformed, or mismatched `text_sha256` /
 *   `text_rendition_sha256` digests for producer records (always hashing
 *   verified `targetText` bytes for rendition targets, never accepting caller-supplied
 *   digest overrides in place of rendition text).
 * - Never silently picks candidate 0 for ambiguous legal targets (defers them
 *   to `SourceConnections`'s full candidate list).
 * - Chooses ONE destination per citation so `href` and click behavior match,
 *   and leaves Engine-relative `/passage`/`/page` URLs descriptive when no
 *   `engineOrigin` is configured.
 */
export function extractInlineCitationsFromOccurrences(
  occurrences: readonly unknown[],
  optionsOrHrefFor?:
    | OccurrenceExtractionOptions
    | ((cite: string, raw: Record<string, unknown>) => string | undefined),
): InlineCitationSpan[] {
  const options: OccurrenceExtractionOptions =
    typeof optionsOrHrefFor === 'function' ? { hrefFor: optionsOrHrefFor } : (optionsOrHrefFor ?? {});
  return extractOccurrencesInternal(occurrences, options);
}

function extractOccurrencesInternal(
  occurrences: readonly unknown[],
  options: OccurrenceExtractionOptions,
  internalGetBodySha?: () => string | undefined,
): InlineCitationSpan[] {
  // If caller supplied a non-empty expectedTextSha256 that is malformed, fail closed immediately.
  const hasExpectedShaInput =
    options.expectedTextSha256 !== undefined && options.expectedTextSha256 !== null && options.expectedTextSha256 !== '';
  const expectedSha = hasExpectedShaInput ? normalizeSha256(options.expectedTextSha256) : undefined;
  if (hasExpectedShaInput && !expectedSha) {
    return [];
  }

  const isRenditionTarget = Boolean(options.targetRendition);
  // Rendition verification MUST hash non-empty supplied `targetText` bytes directly;
  // never trust a cached/override digest without actual rendition text.
  if (isRenditionTarget && (typeof options.targetText !== 'string' || options.targetText.length === 0)) {
    return [];
  }

  let computedBodySha: string | undefined;
  let bodyShaComputed = false;
  const getBodySha = (): string | undefined => {
    if (bodyShaComputed) return computedBodySha;
    bodyShaComputed = true;
    if (!isRenditionTarget && internalGetBodySha) {
      const provided = internalGetBodySha();
      computedBodySha = provided ? normalizeSha256(provided) : undefined;
      return computedBodySha;
    }
    const text =
      options.targetText ??
      (options.targetField && options.row && typeof options.row[options.targetField] === 'string'
        ? (options.row[options.targetField] as string)
        : undefined);
    if (text === undefined) return undefined;
    computedBodySha = sha256Hex(text);
    return computedBodySha;
  };

  // If both expectedSha and actual displayed text are known, verify the row digest itself matches the text.
  if (expectedSha) {
    const actualBodySha = getBodySha();
    if (actualBodySha && expectedSha !== actualBodySha) {
      return [];
    }
  }

  const rowRendition =
    typeof options.row?.text_rendition === 'string' ? options.row.text_rendition : undefined;
  const hasRowRenditionSha =
    options.row?.text_rendition_sha256 !== undefined && options.row?.text_rendition_sha256 !== null;
  const rowRenditionSha = hasRowRenditionSha ? normalizeSha256(options.row?.text_rendition_sha256) : undefined;

  const spans: InlineCitationSpan[] = [];

  for (const item of occurrences) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    // 1. Check source_field binding when present (SpicyEngine occurrences).
    const sourceField =
      typeof rec.source_field === 'string' && rec.source_field.trim()
        ? rec.source_field.trim()
        : undefined;
    const isEngineShape = rec.source_field !== undefined || rec.cited_reference !== undefined;
    if (options.targetField) {
      if (sourceField && sourceField !== options.targetField) continue;
      if (isEngineShape && !sourceField) continue;
    }

    // 2. Determine offset pair and offset unit based on producer shape & target coordinate system.
    const isNativeLegalCandidate =
      rec.cite_kind !== undefined ||
      rec.normalized_key !== undefined ||
      rec.target_table_selected !== undefined ||
      rec.rendition_span_start !== undefined;
    let start: number | undefined;
    let end: number | undefined;
    let offsetUnit: OffsetUnit = 'unicode_code_points';

    if (isRenditionTarget) {
      const itemRendition =
        typeof rec.text_rendition === 'string' ? rec.text_rendition : rowRendition;
      if (itemRendition !== options.targetRendition) continue;
      const itemRenditionSha =
        rec.text_rendition_sha256 !== undefined && rec.text_rendition_sha256 !== null
          ? normalizeSha256(rec.text_rendition_sha256)
          : rowRenditionSha;
      // Fail closed unless full rendition text bytes are verified against `text_rendition_sha256`.
      if (!itemRenditionSha) continue;
      if (expectedSha && itemRenditionSha !== expectedSha) continue;
      const actualBodySha = getBodySha();
      if (!actualBodySha || itemRenditionSha !== actualBodySha) continue;
      start = toSafeOffset(rec.rendition_span_start ?? rec.text_span_start);
      end = toSafeOffset(rec.rendition_span_end ?? rec.text_span_end);
    } else {
      if (
        isNativeLegalCandidate &&
        options.targetField &&
        !sourceField &&
        options.targetField !== 'text'
      ) {
        continue;
      }
      start = toSafeOffset(rec.span_start ?? rec.start_offset ?? rec.startOffset);
      end = toSafeOffset(rec.span_end ?? rec.end_offset ?? rec.endOffset);
      if (rec.offset_unit === 'utf16') {
        offsetUnit = 'utf16';
      }
    }

    if (start === undefined || end === undefined || end <= start) {
      continue;
    }

    // 3. Fail closed on missing, malformed, or mismatched `text_sha256` (for non-rendition targets;
    //    rendition targets already strictly verified `text_rendition_sha256` against full rendition bytes above).
    let itemSha: string | undefined;
    if (!isRenditionTarget) {
      const hasItemSha = rec.text_sha256 !== undefined && rec.text_sha256 !== null && rec.text_sha256 !== '';
      itemSha = hasItemSha ? normalizeSha256(rec.text_sha256) : undefined;
      if (hasItemSha && !itemSha) {
        continue;
      }
      const mustVerifyItemSha =
        options.requireTextSha256 === true || isEngineShape || isNativeLegalCandidate;
      if (mustVerifyItemSha && !itemSha) {
        continue;
      }
      if (itemSha) {
        if (expectedSha && itemSha !== expectedSha) continue;
        const actualBodySha = getBodySha();
        if (actualBodySha && itemSha !== actualBodySha) continue;
        if (!expectedSha && !actualBodySha) continue;
      }
    }

    // 4. Resolve canonical citation identifier (`data-cite`).
    const rawCite =
      rec.cited_reference ??
      rec.cite ??
      rec.normalized_key ??
      rec.target_key ??
      rec.other_citation_path ??
      rec.citation_path ??
      rec.target_citation ??
      rec.selector ??
      rec.normalized_citation ??
      rec.raw_citation;
    if (typeof rawCite !== 'string' || !rawCite.trim()) continue;
    const cite = rawCite.trim();

    // 5. Choose ONE navigation destination per citation so anchor href and click
    //    behavior can never diverge; preserve ambiguity without selecting candidate 0.
    const route = resolveCandidateRoute(rec, options.row, options.navigationSpec, options.fromLabel);
    let safeHref: string | undefined;
    let internalRoute:
      | { targetTable: string; filters: Filter[]; completeKey: boolean }
      | undefined;

    if (route.status === 'ambiguous') {
      safeHref = undefined;
    } else if (route.status === 'single' && route.targetTable && route.filters && route.href) {
      const checked = safeCitationHref(route.href);
      if (checked) {
        safeHref = checked;
        internalRoute = {
          targetTable: route.targetTable,
          filters: route.filters,
          completeKey: route.completeKey === true,
        };
      }
    } else {
      const rawExternal =
        typeof rec.url === 'string'
          ? rec.url
          : typeof rec.href === 'string'
            ? rec.href
            : options.hrefFor?.(cite, rec);
      safeHref = resolveOccurrenceHref(rawExternal, {
        engineOrigin: options.engineOrigin,
        isEngineShape,
      });
    }

    // 6. Extract matched quote & preview metadata.
    const citationText =
      typeof rec.matched_text === 'string' && rec.matched_text.length > 0
        ? rec.matched_text
        : typeof rec.citation_text === 'string' && rec.citation_text.length > 0
          ? rec.citation_text
          : typeof rec.span_text === 'string' && rec.span_text.length > 0
            ? rec.span_text
            : undefined;
    const heading =
      typeof rec.other_heading === 'string'
        ? rec.other_heading
        : typeof rec.heading === 'string'
          ? rec.heading
          : typeof rec.target_table_selected === 'string' && typeof rec.normalized_key === 'string'
            ? rec.normalized_key
            : undefined;
    const ambiguityNote =
      route.status === 'ambiguous'
        ? `Ambiguous target (${route.candidateCount} candidates) — choose a candidate in Source references.`
        : undefined;
    const snippet =
      ambiguityNote ??
      (typeof rec.snippet === 'string'
        ? snippetOf(rec.snippet)
        : typeof rec.excerpt === 'string'
          ? snippetOf(rec.excerpt)
          : typeof rec.reason === 'string'
            ? snippetOf(rec.reason)
            : undefined);
    const effective =
      typeof rec.effective_date === 'string'
        ? rec.effective_date
        : typeof rec.effective === 'string'
          ? rec.effective
          : typeof rec.edition === 'string'
            ? rec.edition
            : undefined;

    const roleInfo = normalizeSemanticRole(rec as SemanticRoleMetadata);
    const atomKinds = Array.isArray(rec.atom_kinds)
      ? rec.atom_kinds.filter((k): k is string => typeof k === 'string')
      : undefined;

    spans.push({
      start_offset: start,
      end_offset: end,
      offset_unit: offsetUnit,
      cite,
      ...(safeHref ? { href: safeHref } : {}),
      ...(citationText ? { citation_text: citationText } : {}),
      ...(sourceField ? { source_field: sourceField } : {}),
      ...(itemSha ? { text_sha256: itemSha } : {}),
      ...(roleInfo.explicit
        ? {
            role: roleInfo.role,
            citation_rank: roleInfo.rank,
            citation_tier: roleInfo.role,
          }
        : {}),
      ...(atomKinds?.length ? { atom_kinds: atomKinds } : {}),
      ...(rec.is_module_source === true ? { is_module_source: true } : {}),
      ...(internalRoute ? internalRoute : {}),
      ...(heading || snippet || effective || roleInfo.explicit
        ? {
            preview: {
              heading: heading ?? null,
              snippet: snippet ?? null,
              effective: effective ?? null,
              tier: roleInfo.explicit ? roleInfo.role : null,
              role: roleInfo.explicit ? roleInfo.role : null,
              href: safeHref ?? null,
            },
          }
        : {}),
    });
  }
  return spans;
}

/**
 * Extract a row-level rendition span from a SpicyRegs `native_legal_references`
 * observation (`text_span_start`/`text_span_end`/`span_text`) bound to the full
 * verified `targetText` of a named rendition (verifying `sha256Hex(targetText)`
 * against `text_rendition_sha256` and exact `span_text` slice equality).
 */
export function extractRowRenditionCitation(
  row: Row,
  options: { targetRendition: string; targetText: string; expectedTextSha256?: string },
): InlineCitationSpan | null {
  if (row.text_rendition !== options.targetRendition) return null;
  if (row.text_offset_unit && row.text_offset_unit !== 'unicode_code_points') return null;
  if (typeof options.targetText !== 'string') return null;

  const rowSha = normalizeSha256(row.text_rendition_sha256);
  if (!rowSha) return null;

  const hasExpectedSha =
    options.expectedTextSha256 !== undefined && options.expectedTextSha256 !== null && options.expectedTextSha256 !== '';
  const expectedSha = hasExpectedSha ? normalizeSha256(options.expectedTextSha256) : undefined;
  if (hasExpectedSha && !expectedSha) return null;

  if (expectedSha && rowSha !== expectedSha) return null;
  if (sha256Hex(options.targetText) !== rowSha) return null;

  const start = toSafeOffset(row.text_span_start);
  const end = toSafeOffset(row.text_span_end);
  if (start === undefined || end === undefined || end <= start) return null;

  const utf16Range = toUtf16Range(start, end, 'unicode_code_points', options.targetText);
  if (!utf16Range) return null;
  const actualSlice = options.targetText.slice(utf16Range.start, utf16Range.end);
  if (typeof row.span_text === 'string' && row.span_text !== actualSlice) return null;

  const rawHref = typeof row.href === 'string' ? row.href.trim() : '';
  const cite =
    rawHref ||
    (typeof row.source_path === 'string' && row.source_path.trim()
      ? row.source_path.trim()
      : undefined);
  if (!cite) return null;

  // Raw XML hrefs like `/us/usc/t26/s152` are citation identifiers, not Explorer HTTP routes.
  const navigableHref = /^https?:\/\/|^\/\?/i.test(rawHref) ? safeCitationHref(rawHref) : undefined;
  return {
    start_offset: start,
    end_offset: end,
    offset_unit: 'unicode_code_points',
    cite,
    ...(navigableHref ? { href: navigableHref } : {}),
    citation_text: actualSlice,
    text_sha256: rowSha,
    text_rendition: options.targetRendition,
  };
}

export interface ParsedOutgoingOccurrences {
  spec: Navigation;
  occurrences: readonly unknown[];
  state?: string;
  values?: unknown[];
}

function rowDigestForField(row: Row, field: string): string | undefined {
  const specific = row[`${field}_sha256`];
  if (specific !== undefined && specific !== null) {
    return typeof specific === 'string' ? specific : '__invalid_digest__';
  }
  if (field === 'text' || field === 'record_entry_text') {
    const generic = row.text_sha256;
    if (generic !== undefined && generic !== null) {
      return typeof generic === 'string' ? generic : '__invalid_digest__';
    }
  }
  return undefined;
}

/**
 * Automatic Explorer adapter: extract field-bound inline citations for `field`
 * from pre-parsed outgoing navigation occurrences and row-level
 * `citation_occurrences` (both decoded arrays and strict JSON strings).
 *
 * Rows that carry only a rendition-level `span_text` slice without full
 * verified rendition bytes (such as `native_legal_references` `native_reference`
 * rows where `text` is null) intentionally remain unlinked inline and stay
 * navigable through `SourceConnections`'s verified candidate list.
 */
export function extractFieldInlineCitations(
  row: Row,
  field: string,
  parsedOutgoing: readonly ParsedOutgoingOccurrences[],
  options: Omit<OccurrenceExtractionOptions, 'targetField' | 'row' | 'navigationSpec'> = {},
): InlineCitationSpan[] {
  const rawFieldVal = row[field];
  if (typeof rawFieldVal !== 'string' || !rawFieldVal) return [];

  const expectedTextSha256 = options.expectedTextSha256 ?? rowDigestForField(row, field);
  const targetText = options.targetText ?? rawFieldVal;
  let cachedSha: string | undefined;
  const getBodySha256 = () => (cachedSha ??= sha256Hex(targetText));

  const spans: InlineCitationSpan[] = [];
  for (const entry of parsedOutgoing) {
    if (!entry.occurrences.length) continue;
    spans.push(
      ...extractOccurrencesInternal(
        entry.occurrences,
        {
          ...options,
          targetField: field,
          targetText,
          expectedTextSha256,
          requireTextSha256: options.requireTextSha256 ?? true,
          row,
          navigationSpec: entry.spec,
        },
        getBodySha256,
      ),
    );
  }

  const directOccurrences = parseRowCitationOccurrences(row.citation_occurrences);
  if (directOccurrences.length > 0) {
    spans.push(
      ...extractOccurrencesInternal(
        directOccurrences,
        {
          ...options,
          targetField: field,
          targetText,
          expectedTextSha256,
          requireTextSha256: options.requireTextSha256 ?? true,
          row,
        },
        getBodySha256,
      ),
    );
  }

  return spans;
}

/**
 * Group a record's inline citation occurrences by destination field ONCE per
 * render (parsing string-backed `citation_occurrences` once via `parseExact`
 * and lazily computing each indexed field's UTF-8 SHA-256 at most once across
 * all outgoing and direct occurrence groups).
 */
export function indexRecordInlineCitations(
  row: Row,
  columns: readonly { name: string }[],
  parsedOutgoing: readonly ParsedOutgoingOccurrences[],
  displayField?: (column: string, value: unknown) => string,
  options: { engineOrigin?: string; fromLabel?: string } = {},
): Map<string, InlineCitationSpan[]> {
  const byField = new Map<string, InlineCitationSpan[]>();
  const stringFields = new Set<string>();
  for (const col of columns) {
    if (typeof row[col.name] === 'string' && (row[col.name] as string).length > 0) {
      stringFields.add(col.name);
    }
  }
  if (typeof row.record_entry_text === 'string' && row.record_entry_text.length > 0) {
    stringFields.add('record_entry_text');
  }
  if (stringFields.size === 0) return byField;

  const directOccurrences = parseRowCitationOccurrences(row.citation_occurrences);
  const hasAny =
    directOccurrences.length > 0 ||
    parsedOutgoing.some((entry) => entry.occurrences.length > 0);
  if (!hasAny) return byField;

  // Group direct occurrences (`citation_occurrences`) by declared source_field once.
  const directByField = new Map<string, unknown[]>();
  for (const item of directOccurrences) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const sf = (item as Record<string, unknown>).source_field;
    if (typeof sf === 'string' && sf.trim()) {
      const key = sf.trim();
      let list = directByField.get(key);
      if (!list) {
        list = [];
        directByField.set(key, list);
      }
      list.push(item);
    }
  }

  // Group outgoing navigation occurrences by destination field once so unrelated
  // drawer columns do not rescan `target_candidates`.
  const outgoingByField = new Map<string, Array<{ spec: Navigation; items: unknown[] }>>();
  const addOutgoingForField = (field: string, spec: Navigation, item: unknown) => {
    let groups = outgoingByField.get(field);
    if (!groups) {
      groups = [];
      outgoingByField.set(field, groups);
    }
    let last = groups[groups.length - 1];
    if (!last || last.spec !== spec) {
      last = { spec, items: [] };
      groups.push(last);
    }
    last.items.push(item);
  };
  for (const entry of parsedOutgoing) {
    for (const item of entry.occurrences) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const sf = typeof rec.source_field === 'string' && rec.source_field.trim() ? rec.source_field.trim() : undefined;
      if (sf) {
        addOutgoingForField(sf, entry.spec, item);
      } else if (
        rec.cite_kind !== undefined ||
        rec.normalized_key !== undefined ||
        rec.target_table_selected !== undefined ||
        rec.rendition_span_start !== undefined
      ) {
        addOutgoingForField('text', entry.spec, item);
      }
    }
  }

  for (const field of stringFields) {
    const outgoingGroups = outgoingByField.get(field);
    const fieldDirect = directByField.get(field);
    if (!outgoingGroups?.length && !fieldDirect?.length) continue;

    const rawText = row[field] as string;
    // Never apply raw producer offsets to a title whose text changed after HTML entity decoding.
    if (displayField && displayField(field, rawText) !== rawText) continue;

    const expectedTextSha256 = rowDigestForField(row, field);
    // Lazily hash this displayed field at most ONCE across all outgoing & direct occurrence groups.
    let fieldBodySha: string | undefined;
    const getBodySha256 = () => (fieldBodySha ??= sha256Hex(rawText));

    const spans: InlineCitationSpan[] = [];
    if (outgoingGroups) {
      for (const group of outgoingGroups) {
        spans.push(
          ...extractOccurrencesInternal(
            group.items,
            {
              targetField: field,
              targetText: rawText,
              expectedTextSha256,
              requireTextSha256: true,
              engineOrigin: options.engineOrigin,
              fromLabel: options.fromLabel,
              row,
              navigationSpec: group.spec,
            },
            getBodySha256,
          ),
        );
      }
    }
    if (fieldDirect?.length) {
      spans.push(
        ...extractOccurrencesInternal(
          fieldDirect,
          {
            targetField: field,
            targetText: rawText,
            expectedTextSha256,
            requireTextSha256: true,
            engineOrigin: options.engineOrigin,
            fromLabel: options.fromLabel,
            row,
          },
          getBodySha256,
        ),
      );
    }
    if (spans.length > 0) {
      byField.set(field, spans);
    }
  }
  return byField;
}
