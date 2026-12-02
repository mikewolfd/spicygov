import type { Filter, Row } from './catalog';
import { targetKeys, type Navigation } from './navigation';

/**
 * Pure TypeScript helpers for inline citation splicing, `?mark=start-end`
 * passage highlighting, Unicode code-point <-> UTF-16 offset conversion,
 * delegated citation preview positioning, and semantic-role ranking for
 * reverse/incoming citations.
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
 *
 * Matches SpicyEngine's combined-set precedence: all role tokens and
 * `atom_kinds` are evaluated together so e.g. `citation_role: "guard"` +
 * `atom_kinds: ["parameter"]` ranks as `value` (1), `definition` and `mention`
 * rank as `guard` (3), and `import`/`ordering` alone rank as `reference` (4).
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
  const normalizedTier = typeof rawTier === 'string' ? normalizeToken(rawTier) : '';
  const validUpstreamTier = isValidTier(normalizedTier) ? normalizedTier : null;

  if (validUpstreamRank !== null) {
    // Preserve validated upstream citation_rank/citation_tier when consistent or
    // when no contradicting local role inputs override it.
    if (!computed || computed.rank === validUpstreamRank) {
      const tier =
        validUpstreamTier && TIER_TO_RANK[validUpstreamTier] === validUpstreamRank
          ? validUpstreamTier
          : RANK_TO_TIER[validUpstreamRank];
      return { role: tier, rank: validUpstreamRank, explicit: true };
    }
    // If upstream explicitly emitted a rank/tier with semantic inputs, prefer
    // the higher-authority computed rank only when upstream omitted rank; here
    // trust validated upstream rank to stay 1:1 with SpicyEngine ordering.
    return {
      role: RANK_TO_TIER[validUpstreamRank],
      rank: validUpstreamRank,
      explicit: true,
    };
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

export type OffsetUnit = 'unicode_code_points' | 'utf16';

export interface CitationPreviewData {
  heading?: string | null;
  snippet?: string | null;
  effective?: string | null;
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
  /** Optional cited text used for verification and unambiguous stale-offset recovery. */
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
 * Only permit same-origin root-relative paths (verified against a trusted
 * HTTPS base so `//host`, `/\host`, and `///host` cannot escape origin) and
 * explicit `http:` / `https:` URLs.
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
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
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
 *    are out-of-bounds or mismatched) ONLY when the quote maps to a single
 *    unambiguous unclaimed occurrence in `body`, scanning each unique quote once.
 *
 * Returns UTF-16-normalized non-overlapping spans ready for splicing.
 */
export function reanchorCitationSpans(
  body: string,
  spans: readonly InlineCitationSpan[],
): InlineCitationSpan[] {
  if (!body || !spans.length) return [];
  const cpMap = buildCodePointIndexMap(body);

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

  // Phase 2: recover stale spans only when unambiguous, scanning each unique quote once.
  const recoveredCandidates: ResolvedSpanEntry[] = [];
  for (const [quote, group] of staleByQuote) {
    if (group.length !== 1) continue;
    const unclaimed: TextRange[] = [];
    let searchFrom = 0;
    while (searchFrom <= body.length - quote.length) {
      const idx = body.indexOf(quote, searchFrom);
      if (idx === -1) break;
      const end = idx + quote.length;
      if (
        !bisectsSurrogatePair(body, idx) &&
        !bisectsSurrogatePair(body, end) &&
        !overlapsDisjointSorted(reservedRanges, idx, end)
      ) {
        unclaimed.push({ start: idx, end });
        if (unclaimed.length > 1) break;
      }
      searchFrom = idx + 1;
    }
    if (unclaimed.length === 1) {
      const target = unclaimed[0];
      const only = group[0];
      recoveredCandidates.push({
        span: {
          ...only.span,
          start_offset: target.start,
          end_offset: target.end,
          offset_unit: 'utf16',
        },
        uStart: target.start,
        uEnd: target.end,
        index: only.index,
        rank: only.rank,
      });
    }
  }

  if (recoveredCandidates.length === 0) {
    return reserved.map((entry) => entry.span);
  }

  // Keep Phase-1 reserved spans protected; accept non-overlapping Phase-2 recoveries by priority.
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
 *   against `body`, rejecting out-of-bounds and surrogate-pair-bisecting spans.
 * - Never mutates caller input; sorts deterministically.
 * - Skips overlapping spans without corrupting text or blocking valid later spans.
 * - Preserves the lossless invariant: `segments.map(s => s.text).join('') === body`.
 */
export function spliceInlineCitations(
  body: string,
  spans: readonly InlineCitationSpan[],
): SplicedSegment[] {
  if (!body) return [];
  if (!spans.length) {
    return [{ offset: 0, end: body.length, text: body, kind: 'plain', marked: false }];
  }

  const cpMap = buildCodePointIndexMap(body);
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
 * verifies the slice matches and re-anchors only when unambiguous (unique match
 * in `body`), dropping the mark rather than highlighting unrelated text.
 */
export function resolveMarkRange(
  range: TextRange | null | undefined,
  body: string,
  markText?: string | null,
  unit: OffsetUnit = 'unicode_code_points',
): TextRange | null {
  if (!range || !body) return null;
  const utf16 = toUtf16Range(range.start, range.end, unit, body);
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
  // Ensure recovery is unambiguous when offsets are stale.
  if (body.indexOf(markText, first + 1) !== -1) {
    return null;
  }
  return { start: first, end };
}

/**
 * Apply a resolved UTF-16 mark range to spliced segments.
 *
 * - Plain segments straddling `range` split into `(pre, marked, post)`.
 * - Citation segments NEVER split into multiple interactive nodes: partial or
 *   full overlaps stay a single `kind: 'cite'` segment carrying `markRange`
 *   so keyboard tab order retains strictly one anchor/button per citation.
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
  const resolvedSpans = citations.length > 0 ? reanchorCitationSpans(body, citations) : [];
  const spliced = spliceInlineCitations(body, resolvedSpans);
  const rawRange = typeof mark === 'string' ? parseMarkParam(mark) : mark ?? null;
  const resolvedMark = resolveMarkRange(rawRange, body, markText, markUnit);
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

export interface SelectedMarkTarget {
  target: 'passage' | 'field';
  field: string;
}

/**
 * Choose at most ONE visible field in a record drawer to receive a URL
 * `?mark=start-end` highlight and scroll, avoiding duplicate highlights across
 * raw fields and the Congressional Record passage block.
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
  const readText = (column: string): string | null => {
    const val = record[column];
    if (typeof val !== 'string' || !val) return null;
    return displayField ? displayField(column, val) : val;
  };

  if (markField) {
    const text = readText(markField);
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
    const text = readText(field);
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

function resolveCandidateRoute(
  rec: Record<string, unknown>,
  row: Row | undefined,
  navigationSpec: Navigation | undefined,
): { targetTable: string; filters: Filter[]; href: string } | undefined {
  if (!navigationSpec || !row) return undefined;
  const status = rec.target_status;
  if (status !== undefined && status !== 'found' && status !== 'ambiguous') {
    return undefined;
  }
  const candidateKeys = Array.isArray(rec.candidate_keys) ? rec.candidate_keys : [];
  const elementsToTry =
    navigationSpec.candidates && candidateKeys.length > 0
      ? candidateKeys
          .filter((k): k is Record<string, unknown> => Boolean(k && typeof k === 'object' && !Array.isArray(k)))
          .map((identity) => ({ ...rec, ...identity }))
      : [rec];

  for (const element of elementsToTry) {
    for (const target of navigationSpec.targets) {
      if (target.table.startsWith('@') || target.available === false) continue;
      if (target.directions?.forward.available === false) continue;
      const values = targetKeys(target, element, row);
      if (!values) continue;
      const filters: Filter[] = target.columns.map((column, i) => ({
        column,
        value: values[i],
      }));
      const params = new URLSearchParams({ table: target.table });
      if (target.completeKey === true) params.set('detail', '1');
      if (filters.length) params.set('where', JSON.stringify(filters));
      const href = `/?${params}`;
      return { targetTable: target.table, filters, href };
    }
  }
  return undefined;
}

export interface OccurrenceExtractionOptions {
  /** Bind spans to this exact displayed column/field name. */
  targetField?: string;
  /** Bind rendition-scoped spans to this exact named rendition (`uslm-block-boundaries/1`, etc.). */
  targetRendition?: string;
  /** Verify producer `text_sha256` / `text_rendition_sha256` matches this digest when present. */
  expectedTextSha256?: string;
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
 * Explicitly supports:
 * - SpicyEngine occurrences (`span_start`, `span_end`, `cited_reference`,
 *   `matched_text`, `source_field`, `text_sha256`, `url`, `citation_rank`,
 *   `citation_tier`, `citation_role`, `atom_kinds`, `is_module_source`).
 * - SpicyRegs `native_legal_references` `target_candidates` (`span_start`/`span_end`
 *   in `row.text`, or `rendition_span_start`/`rendition_span_end` bound to
 *   `text_rendition` + `text_rendition_sha256`, handling Parquet `bigint` offsets).
 * - Normalized `InlineCitationSpan` objects (`start_offset`, `end_offset`, `cite`).
 */
export function extractInlineCitationsFromOccurrences(
  occurrences: readonly unknown[],
  optionsOrHrefFor?:
    | OccurrenceExtractionOptions
    | ((cite: string, raw: Record<string, unknown>) => string | undefined),
): InlineCitationSpan[] {
  const options: OccurrenceExtractionOptions =
    typeof optionsOrHrefFor === 'function' ? { hrefFor: optionsOrHrefFor } : (optionsOrHrefFor ?? {});
  const expectedSha = normalizeSha256(options.expectedTextSha256);
  const rowRendition =
    typeof options.row?.text_rendition === 'string' ? options.row.text_rendition : undefined;
  const rowRenditionSha = normalizeSha256(options.row?.text_rendition_sha256);
  const spans: InlineCitationSpan[] = [];

  for (const item of occurrences) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    // 1. Check source_field binding when present (SpicyEngine occurrences).
    const sourceField =
      typeof rec.source_field === 'string' && rec.source_field.trim()
        ? rec.source_field.trim()
        : undefined;
    if (options.targetField && sourceField && sourceField !== options.targetField) {
      continue;
    }

    // 2. Determine offset pair and offset unit based on producer shape & target coordinate system.
    const isRenditionTarget = Boolean(options.targetRendition);
    let start: number | undefined;
    let end: number | undefined;
    let offsetUnit: OffsetUnit = 'unicode_code_points';

    if (isRenditionTarget) {
      // Rendition targets require matching rendition identity and (when provided) digest.
      const itemRendition =
        typeof rec.text_rendition === 'string' ? rec.text_rendition : rowRendition;
      if (itemRendition && itemRendition !== options.targetRendition) continue;
      const itemRenditionSha = normalizeSha256(rec.text_rendition_sha256) ?? rowRenditionSha;
      if (expectedSha && itemRenditionSha && itemRenditionSha !== expectedSha) continue;
      start = toSafeOffset(rec.rendition_span_start ?? rec.text_span_start);
      end = toSafeOffset(rec.rendition_span_end ?? rec.text_span_end);
    } else {
      // Field-local spans: never mix rendition_span_* into a note/field body.
      const isNativeLegalCandidate =
        rec.cite_kind !== undefined ||
        rec.normalized_key !== undefined ||
        rec.target_table_selected !== undefined ||
        rec.rendition_span_start !== undefined;
      if (
        isNativeLegalCandidate &&
        options.targetField &&
        !sourceField &&
        options.targetField !== 'text'
      ) {
        // SpicyRegs `native_legal_references.target_candidates[].span_start/end` index `row.text`.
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

    // 3. Check text_sha256 digest binding when both producer and target supply one.
    const itemSha = normalizeSha256(rec.text_sha256);
    if (expectedSha && itemSha && itemSha !== expectedSha) {
      continue;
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

    // 5. Resolve route/href safely (rejecting unsafe schemes & cross-origin backslash tricks).
    const route = resolveCandidateRoute(rec, options.row, options.navigationSpec);
    const rawHref =
      typeof rec.url === 'string'
        ? rec.url
        : typeof rec.href === 'string'
          ? rec.href
          : route?.href ?? options.hrefFor?.(cite, rec);
    const safeHref = safeCitationHref(rawHref);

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
    const snippet =
      typeof rec.snippet === 'string'
        ? snippetOf(rec.snippet)
        : typeof rec.excerpt === 'string'
          ? snippetOf(rec.excerpt)
          : typeof rec.reason === 'string'
            ? snippetOf(rec.reason)
            : undefined;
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
      ...(route ? { targetTable: route.targetTable, filters: route.filters } : {}),
      ...(heading || snippet || effective || roleInfo.explicit
        ? {
            preview: {
              heading: heading ?? null,
              snippet: snippet ?? null,
              effective: effective ?? null,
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
 * observation (`text_span_start`/`text_span_end`/`span_text`) bound to a target
 * named rendition and SHA-256 digest.
 */
export function extractRowRenditionCitation(
  row: Row,
  options: { targetRendition: string; expectedTextSha256?: string },
): InlineCitationSpan | null {
  if (row.text_rendition !== options.targetRendition) return null;
  if (row.text_offset_unit && row.text_offset_unit !== 'unicode_code_points') return null;
  const rowSha = normalizeSha256(row.text_rendition_sha256);
  const expectedSha = normalizeSha256(options.expectedTextSha256);
  if (expectedSha && rowSha && rowSha !== expectedSha) return null;

  const start = toSafeOffset(row.text_span_start);
  const end = toSafeOffset(row.text_span_end);
  if (start === undefined || end === undefined || end <= start) return null;

  const cite =
    typeof row.href === 'string' && row.href.trim()
      ? row.href.trim()
      : typeof row.source_path === 'string' && row.source_path.trim()
        ? row.source_path.trim()
        : undefined;
  if (!cite) return null;

  const safeHref = safeCitationHref(typeof row.href === 'string' ? row.href : undefined);
  return {
    start_offset: start,
    end_offset: end,
    offset_unit: 'unicode_code_points',
    cite,
    ...(safeHref ? { href: safeHref } : {}),
    ...(typeof row.span_text === 'string' && row.span_text.length > 0 ? { citation_text: row.span_text } : {}),
    ...(rowSha ? { text_sha256: rowSha } : {}),
    text_rendition: options.targetRendition,
  };
}

export interface ParsedOutgoingOccurrences {
  spec: Navigation;
  occurrences: readonly unknown[];
}

/**
 * Automatic Explorer adapter: extract field-bound inline citations for `field`
 * from pre-parsed outgoing navigation occurrences (and optional row-level
 * `citation_occurrences` / `target_candidates` arrays when present).
 */
export function extractFieldInlineCitations(
  row: Row,
  field: string,
  parsedOutgoing: readonly ParsedOutgoingOccurrences[],
  options: Omit<OccurrenceExtractionOptions, 'targetField' | 'row' | 'navigationSpec'> = {},
): InlineCitationSpan[] {
  if (typeof row[field] !== 'string' || !row[field]) return [];
  const expectedTextSha256 =
    options.expectedTextSha256 ??
    (typeof row[`${field}_sha256`] === 'string'
      ? (row[`${field}_sha256`] as string)
      : typeof row.text_sha256 === 'string'
        ? row.text_sha256
        : undefined);

  const spans: InlineCitationSpan[] = [];
  for (const entry of parsedOutgoing) {
    if (!entry.occurrences.length) continue;
    spans.push(
      ...extractInlineCitationsFromOccurrences(entry.occurrences, {
        ...options,
        targetField: field,
        expectedTextSha256,
        row,
        navigationSpec: entry.spec,
      }),
    );
  }

  // Also adapt direct SpicyEngine `citation_occurrences` arrays when present on a record.
  if (Array.isArray(row.citation_occurrences) && row.citation_occurrences.length > 0) {
    spans.push(
      ...extractInlineCitationsFromOccurrences(row.citation_occurrences, {
        ...options,
        targetField: field,
        expectedTextSha256,
        row,
      }),
    );
  }

  return spans;
}
