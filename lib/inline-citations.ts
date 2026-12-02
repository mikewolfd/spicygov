import type { Filter } from './catalog';

/**
 * Pure TypeScript helpers for inline citation splicing, `?mark=start-end`
 * passage highlighting, delegated citation preview positioning, and
 * semantic-role ranking for reverse/incoming citations.
 *
 * Compatible with Lane 7A (`spicyengine`) semantic-role tiers and Axiom's
 * `source-citations.ts` atom-kind ranking.
 */

export const VALUE_ATOM_KINDS: ReadonlySet<string> = new Set([
  'parameter',
  'parameter_table',
  'table_cell',
  'amount',
  'effective_period',
  'unit',
  'default',
  'threshold',
  'rate',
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
  | 'mention';

/** Lower rank sorts higher (0 = primary defining authority, 4 = incidental mention). */
export type SemanticRankTier = 0 | 1 | 2 | 3 | 4;

export interface SemanticRoleMetadata {
  role?: string;
  semanticRole?: string;
  semantic_role?: string;
  citationRole?: string;
  citation_role?: string;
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

const ROLE_ALIAS_MAP: Readonly<Record<string, { role: CitationSemanticRole; rank: SemanticRankTier }>> = {
  defining: { role: 'defining', rank: 0 },
  definition: { role: 'defining', rank: 0 },
  module_source: { role: 'defining', rank: 0 },
  primary: { role: 'defining', rank: 0 },
  authority: { role: 'defining', rank: 0 },
  enacting: { role: 'defining', rank: 0 },

  value: { role: 'value', rank: 1 },
  parameter: { role: 'value', rank: 1 },
  parameter_table: { role: 'value', rank: 1 },
  table_cell: { role: 'value', rank: 1 },
  amount: { role: 'value', rank: 1 },
  unit: { role: 'value', rank: 1 },
  default: { role: 'value', rank: 1 },
  threshold: { role: 'value', rank: 1 },
  rate: { role: 'value', rank: 1 },
  effective_period: { role: 'value', rank: 1 },

  amending: { role: 'amending', rank: 2 },
  amendment: { role: 'amending', rank: 2 },
  modifying: { role: 'amending', rank: 2 },
  formula: { role: 'amending', rank: 2 },
  repealing: { role: 'amending', rank: 2 },
  superseding: { role: 'amending', rank: 2 },

  guard: { role: 'guard', rank: 3 },
  condition: { role: 'guard', rank: 3 },
  predicate: { role: 'guard', rank: 3 },
  gate: { role: 'guard', rank: 3 },
  filter: { role: 'guard', rank: 3 },
  exception: { role: 'guard', rank: 3 },
  cross_reference: { role: 'guard', rank: 3 },

  mention: { role: 'mention', rank: 4 },
  reference: { role: 'mention', rank: 4 },
  citation: { role: 'mention', rank: 4 },
  import: { role: 'mention', rank: 4 },
  ordering: { role: 'mention', rank: 4 },
  incidental: { role: 'mention', rank: 4 },
};

const RANK_TO_ROLE: readonly CitationSemanticRole[] = [
  'defining',
  'value',
  'amending',
  'guard',
  'mention',
];

const ROLE_LABELS: Readonly<Record<CitationSemanticRole, string>> = {
  defining: 'Defining',
  value: 'Value',
  amending: 'Amending',
  guard: 'Guard',
  mention: 'Mention',
};

export function semanticRoleLabel(role: CitationSemanticRole): string {
  return ROLE_LABELS[role];
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function classifyAtomKinds(
  kinds: readonly string[],
  isModuleSource: boolean,
): { role: CitationSemanticRole; rank: SemanticRankTier } | null {
  if (isModuleSource) return { role: 'defining', rank: 0 };
  const normalized = kinds
    .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    .map(normalizeToken);
  if (!normalized.length) return null;
  if (normalized.some((k) => ROLE_ALIAS_MAP[k]?.rank === 0)) {
    return { role: 'defining', rank: 0 };
  }
  if (normalized.some((k) => VALUE_ATOM_KINDS.has(k))) {
    return { role: 'value', rank: 1 };
  }
  if (
    normalized.some(
      (k) => k === 'formula' || ROLE_ALIAS_MAP[k]?.rank === 2,
    )
  ) {
    return { role: 'amending', rank: 2 };
  }
  if (normalized.some((k) => ROLE_ALIAS_MAP[k]?.rank === 3)) {
    return { role: 'guard', rank: 3 };
  }
  if (normalized.some((k) => !REFERENCE_ATOM_KINDS.has(k))) {
    return { role: 'guard', rank: 3 };
  }
  return { role: 'mention', rank: 4 };
}

/**
 * Normalize semantic-role metadata from either camelCase (`spicygov`),
 * snake_case (`spicyengine` Lane 7A), or Axiom `source-citations.ts`
 * (`is_module_source` + `atom_kinds` / `rank`).
 */
export function normalizeSemanticRole(
  input?: SemanticRoleMetadata | string | null,
  fallbackRole: CitationSemanticRole = 'mention',
): NormalizedSemanticRole {
  const fallbackRank = ROLE_ALIAS_MAP[fallbackRole].rank;
  if (!input) {
    return { role: fallbackRole, rank: fallbackRank, explicit: false };
  }
  if (typeof input === 'string') {
    const mapped = ROLE_ALIAS_MAP[normalizeToken(input)];
    return mapped
      ? { ...mapped, explicit: true }
      : { role: fallbackRole, rank: fallbackRank, explicit: false };
  }

  const isModuleSource = input.isModuleSource === true || input.is_module_source === true;
  if (isModuleSource) {
    return { role: 'defining', rank: 0, explicit: true };
  }

  const rawRole =
    input.semanticRole ??
    input.semantic_role ??
    input.citationRole ??
    input.citation_role ??
    input.role;
  if (typeof rawRole === 'string' && rawRole.trim()) {
    const mapped = ROLE_ALIAS_MAP[normalizeToken(rawRole)];
    if (mapped) return { ...mapped, explicit: true };
  }

  const atomKinds = input.atomKinds ?? input.atom_kinds;
  if (Array.isArray(atomKinds) && atomKinds.length > 0) {
    const classified = classifyAtomKinds(atomKinds, false);
    if (classified) return { ...classified, explicit: true };
  }

  if (
    typeof input.rank === 'number' &&
    Number.isSafeInteger(input.rank) &&
    input.rank >= 0 &&
    input.rank <= 4
  ) {
    const tier = input.rank as SemanticRankTier;
    return { role: RANK_TO_ROLE[tier], rank: tier, explicit: true };
  }

  return { role: fallbackRole, rank: fallbackRank, explicit: false };
}

export function semanticRoleRank(
  input?: SemanticRoleMetadata | string | null,
  fallbackRole: CitationSemanticRole = 'mention',
): SemanticRankTier {
  return normalizeSemanticRole(input, fallbackRole).rank;
}

/**
 * Stably sort items by semantic-role rank (defining/value before amending
 * before guard/mention), preserving original relative order on ties.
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
  /** Target citation identifier exposed via `data-cite`. */
  cite: string;
  /** Optional safe http(s) or root-relative URL. Unsafe schemes are rejected. */
  href?: string;
  /** Optional cited text used for stale-offset re-anchoring when provided. */
  citation_text?: string;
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
  offset: number;
  end: number;
  text: string;
  kind: 'plain' | 'cite';
  citation?: InlineCitationSpan;
  marked: boolean;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Only permit root-relative paths (`/foo`, never `//evil.test`) and explicit
 * http(s) URLs. Never emit `javascript:`, `data:`, `vbscript:`, or other schemes.
 */
export function safeCitationHref(href?: string | null): string | undefined {
  if (typeof href !== 'string') return undefined;
  const trimmed = href.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return undefined;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? undefined : trimmed;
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

/**
 * Re-anchor citation spans that carry `citation_text` against `body`.
 * Spans whose offsets already match `citation_text` stay unchanged; stale
 * offsets re-anchor to the first unclaimed occurrence; spans whose text no
 * longer appears in `body` are omitted. Spans without `citation_text` pass
 * through untouched for bounds-checked splicing.
 */
export function reanchorCitationSpans(
  body: string,
  spans: readonly InlineCitationSpan[],
): InlineCitationSpan[] {
  if (!body || !spans.length) return [];
  const claimed: TextRange[] = [];
  const indexed = spans.map((span, index) => ({ span, index }));
  indexed.sort((a, b) => {
    const sa = Number.isSafeInteger(a.span.start_offset) ? a.span.start_offset : Number.MAX_SAFE_INTEGER;
    const sb = Number.isSafeInteger(b.span.start_offset) ? b.span.start_offset : Number.MAX_SAFE_INTEGER;
    return sa !== sb ? sa - sb : a.index - b.index;
  });

  const out: InlineCitationSpan[] = [];
  for (const { span } of indexed) {
    const text = span.citation_text;
    if (!text) {
      out.push(span);
      continue;
    }
    const exactInBounds =
      Number.isSafeInteger(span.start_offset) &&
      Number.isSafeInteger(span.end_offset) &&
      span.start_offset >= 0 &&
      span.end_offset <= body.length &&
      span.end_offset > span.start_offset &&
      body.slice(span.start_offset, span.end_offset) === text;
    if (exactInBounds) {
      const overlaps = claimed.some(
        (r) => span.start_offset < r.end && span.end_offset > r.start,
      );
      if (!overlaps) {
        claimed.push({ start: span.start_offset, end: span.end_offset });
        out.push(span);
        continue;
      }
    }
    let idx = body.indexOf(text);
    while (idx !== -1) {
      const end = idx + text.length;
      const taken = claimed.some((r) => idx < r.end && end > r.start);
      if (!taken) {
        claimed.push({ start: idx, end });
        out.push({ ...span, start_offset: idx, end_offset: end });
        break;
      }
      idx = body.indexOf(text, idx + 1);
    }
  }
  return out;
}

/**
 * Single-pass `(start_offset, end_offset)` inline citation splicer.
 *
 * - Never mutates caller input; sorts deterministically.
 * - Silently skips out-of-bounds, non-integer, zero-width, negative, or
 *   overlapping spans without corrupting text or blocking valid later spans.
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

  const valid = spans
    .map((span, index) => ({ span, index }))
    .filter(
      ({ span }) =>
        span &&
        typeof span.cite === 'string' &&
        span.cite.trim().length > 0 &&
        Number.isSafeInteger(span.start_offset) &&
        Number.isSafeInteger(span.end_offset) &&
        span.start_offset >= 0 &&
        span.end_offset <= body.length &&
        span.end_offset > span.start_offset,
    )
    .sort((a, b) => {
      if (a.span.start_offset !== b.span.start_offset) {
        return a.span.start_offset - b.span.start_offset;
      }
      const rankDiff = semanticRoleRank(a.span) - semanticRoleRank(b.span);
      if (rankDiff !== 0) return rankDiff;
      const lenDiff =
        (b.span.end_offset - b.span.start_offset) -
        (a.span.end_offset - a.span.start_offset);
      if (lenDiff !== 0) return lenDiff;
      return a.index - b.index;
    });

  const out: SplicedSegment[] = [];
  let cursor = 0;

  for (const { span } of valid) {
    if (span.start_offset < cursor) {
      continue;
    }
    if (span.start_offset > cursor) {
      out.push({
        offset: cursor,
        end: span.start_offset,
        text: body.slice(cursor, span.start_offset),
        kind: 'plain',
        marked: false,
      });
    }
    out.push({
      offset: span.start_offset,
      end: span.end_offset,
      text: body.slice(span.start_offset, span.end_offset),
      kind: 'cite',
      citation: span,
      marked: false,
    });
    cursor = span.end_offset;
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
 * Validate a `?mark=start-end` range against `body`. When `markText` (`&mt=`)
 * is present, verify the slice matches and re-anchor on the first occurrence
 * if offsets are stale; drop the mark rather than highlighting unrelated text.
 */
export function resolveMarkRange(
  range: TextRange | null | undefined,
  body: string,
  markText?: string | null,
): TextRange | null {
  if (!range || !body) return null;
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.start >= range.end
  ) {
    return null;
  }
  const inBounds = range.end <= body.length;
  if (!markText) return inBounds ? range : null;
  if (inBounds && body.slice(range.start, range.end) === markText) {
    return range;
  }
  const index = body.indexOf(markText);
  if (index === -1) return null;
  return { start: index, end: index + markText.length };
}

/**
 * Split any segment straddling `range` into `(pre, overlap, post)` with
 * `marked: true` on the overlap while keeping citation metadata intact.
 */
export function applyMarkRange(
  segments: readonly SplicedSegment[],
  range: TextRange | null | undefined,
): SplicedSegment[] {
  if (!range) {
    return segments.map((seg) => ({ ...seg, marked: false }));
  }
  const out: SplicedSegment[] = [];
  for (const seg of segments) {
    const segEnd = seg.offset + seg.text.length;
    if (range.end <= seg.offset || range.start >= segEnd) {
      out.push({ ...seg, marked: false });
      continue;
    }
    const ovStart = Math.max(range.start, seg.offset);
    const ovEnd = Math.min(range.end, segEnd);
    const toLocal = (pos: number) => pos - seg.offset;
    if (seg.offset < ovStart) {
      out.push({
        ...seg,
        offset: seg.offset,
        end: ovStart,
        text: seg.text.slice(0, toLocal(ovStart)),
        marked: false,
      });
    }
    out.push({
      ...seg,
      offset: ovStart,
      end: ovEnd,
      text: seg.text.slice(toLocal(ovStart), toLocal(ovEnd)),
      marked: true,
    });
    if (ovEnd < segEnd) {
      out.push({
        ...seg,
        offset: ovEnd,
        end: segEnd,
        text: seg.text.slice(toLocal(ovEnd)),
        marked: false,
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
): SplicedSegment[] {
  if (!body) return [];
  const anchored = citations.some((c) => typeof c.citation_text === 'string' && c.citation_text.length > 0)
    ? reanchorCitationSpans(body, citations)
    : citations;
  const spliced = spliceInlineCitations(body, anchored);
  const rawRange = typeof mark === 'string' ? parseMarkParam(mark) : mark ?? null;
  const resolved = resolveMarkRange(rawRange, body, markText);
  return applyMarkRange(spliced, resolved);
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

/**
 * Extract valid inline citation spans from heterogeneous source-occurrence
 * objects (e.g. Lane 7A `citation_occurrences` or `native_legal_references`).
 */
export function extractInlineCitationsFromOccurrences(
  occurrences: readonly unknown[],
  hrefFor?: (cite: string, raw: Record<string, unknown>) => string | undefined,
): InlineCitationSpan[] {
  const spans: InlineCitationSpan[] = [];
  for (const item of occurrences) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const start = rec.start_offset ?? rec.startOffset;
    const end = rec.end_offset ?? rec.endOffset;
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start
    ) {
      continue;
    }
    const rawCite =
      rec.cite ??
      rec.other_citation_path ??
      rec.citation_path ??
      rec.target_citation ??
      rec.selector ??
      rec.normalized_citation ??
      rec.raw_citation;
    if (typeof rawCite !== 'string' || !rawCite.trim()) continue;
    const cite = rawCite.trim();
    const rawHref = typeof rec.href === 'string' ? rec.href : hrefFor?.(cite, rec);
    const safeHref = safeCitationHref(rawHref);
    const heading =
      typeof rec.other_heading === 'string'
        ? rec.other_heading
        : typeof rec.heading === 'string'
          ? rec.heading
          : undefined;
    const snippet =
      typeof rec.snippet === 'string'
        ? snippetOf(rec.snippet)
        : typeof rec.excerpt === 'string'
          ? snippetOf(rec.excerpt)
          : undefined;
    const effective =
      typeof rec.effective_date === 'string'
        ? rec.effective_date
        : typeof rec.effective === 'string'
          ? rec.effective
          : undefined;
    const roleInfo = normalizeSemanticRole(rec as SemanticRoleMetadata);
    spans.push({
      start_offset: start,
      end_offset: end,
      cite,
      ...(safeHref ? { href: safeHref } : {}),
      ...(typeof rec.citation_text === 'string' ? { citation_text: rec.citation_text } : {}),
      ...(roleInfo.explicit ? { role: roleInfo.role } : {}),
      ...(Array.isArray(rec.atom_kinds) ? { atom_kinds: rec.atom_kinds.filter((k): k is string => typeof k === 'string') } : {}),
      ...(rec.is_module_source === true ? { is_module_source: true } : {}),
      ...(heading || snippet || effective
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
