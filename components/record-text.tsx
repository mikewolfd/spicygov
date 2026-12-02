import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { decodeHTMLStrict } from 'entities/decode';
import { display } from '../lib/catalog';
import {
  PREVIEW_CARD_WIDTH,
  PREVIEW_HIDE_GRACE_MS,
  PREVIEW_SHOW_DELAY_MS,
  buildAnnotatedSegments,
  computePreviewCardPosition,
  normalizeCanonicalTier,
  normalizeSemanticRole,
  parseMarkParam,
  readMarkParams,
  resolveMarkRange,
  safeCitationHref,
  semanticRoleLabel,
  snippetOf,
  type CitationPreviewData,
  type CitationSemanticRole,
  type InlineCitationSpan,
  type OffsetUnit,
  type SplicedSegment,
  type TextRange,
} from '../lib/inline-citations';

export function recordText(column: string, value: unknown): string {
  const text = display(value);
  // Publisher titles may retain HTML entities after RSS/XML parsing. Decode one
  // layer for reading only; identifiers, URLs, filters and downloads stay exact.
  const title = column === 'title' || column.endsWith('_title') || column === 'heading';
  return title && typeof value === 'string' && text.includes('&') ? decodeHTMLStrict(text) : text;
}

export interface RecordTextProps {
  column: string;
  value: unknown;
  showOriginal?: boolean;
  /** Optional inline `(start_offset, end_offset)` citations spliced as pure React elements. */
  citations?: readonly InlineCitationSpan[];
  /** Optional `?mark=start-end` string or explicit range to highlight and scroll into view. */
  mark?: string | TextRange | null;
  /** Optional cited text (`&mt=`) to verify or unambiguously re-anchor stale mark offsets. */
  markText?: string | null;
  /** Offset unit for `mark` (`unicode_code_points` by default). */
  markUnit?: OffsetUnit;
  /** When true and `mark` is omitted, read `?mark=start-end` / `&mt=` from `window.location.search`. */
  readMarkFromUrl?: boolean;
  /** Optional click handler for inline spliced citations. Return `false` to allow default `href` navigation. */
  onCiteClick?: (citation: InlineCitationSpan) => boolean | void;
  /** Scroll the first `<mark>` into view on mount/change (default true in browsers). */
  scrollToMark?: boolean;
}

export interface ScrollableMarkElement {
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
  classList?: {
    add: (token: string) => void;
    remove: (token: string) => void;
  };
}

export interface MarkScrollEnvironment {
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  setTimeout: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * Defer scrolling by one animation frame so drawer/sheet layout settles before
 * bringing the first `<mark>` into view, then apply a brief highlight flash.
 */
export function scheduleMarkScroll(
  el: ScrollableMarkElement | null,
  env: MarkScrollEnvironment,
  flashDurationMs = 1600,
): () => void {
  if (!el) return () => {};
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  const raf = env.requestAnimationFrame(() => {
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    el.classList?.add('record-text-mark-flash');
    flashTimer = env.setTimeout(() => {
      el.classList?.remove('record-text-mark-flash');
    }, flashDurationMs);
  });
  return () => {
    env.cancelAnimationFrame(raf);
    if (flashTimer !== null) env.clearTimeout(flashTimer);
  };
}

function isExternalHttpUrl(href: string): boolean {
  return href.startsWith('http://') || href.startsWith('https://');
}

function renderCitationChildren(
  seg: SplicedSegment,
  firstMarkOffset: number | null,
  firstMarkRef: { current: HTMLElement | null },
): ReactNode {
  if (!seg.marked || !seg.markRange) return seg.text;
  const { start, end } = seg.markRange;
  const pre = start > 0 ? seg.text.slice(0, start) : '';
  const mid = seg.text.slice(start, end);
  const post = end < seg.text.length ? seg.text.slice(end) : '';
  const markAbsStart = seg.offset + start;
  const markAbsEnd = seg.offset + end;
  return (
    <>
      {pre}
      <mark
        ref={
          markAbsStart === firstMarkOffset
            ? (el) => {
                firstMarkRef.current = el;
              }
            : undefined
        }
        className="record-text-mark"
        data-mark-start={markAbsStart}
        data-mark-end={markAbsEnd}
      >
        {mid}
      </mark>
      {post}
    </>
  );
}

export interface CitationClickEventLike {
  defaultPrevented?: boolean;
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault: () => void;
}

/**
 * Preserve normal browser modifier/middle-clicks (`metaKey`, `ctrlKey`,
 * `shiftKey`, `altKey`, `button !== 0`) on inline citation anchors while
 * letting SPA routing handle plain primary clicks.
 */
export function handleInlineCitationClick(
  event: CitationClickEventLike,
  citation: InlineCitationSpan,
  onCiteClick: (citation: InlineCitationSpan) => boolean | void,
): boolean {
  if (
    event.defaultPrevented ||
    (event.button !== undefined && event.button !== 0) ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  if (onCiteClick(citation) !== false) {
    event.preventDefault();
    return true;
  }
  return false;
}

function renderCitationNode(
  seg: SplicedSegment,
  firstMarkOffset: number | null,
  firstMarkRef: { current: HTMLElement | null },
  onCiteClick?: (citation: InlineCitationSpan) => boolean | void,
): ReactNode {
  const citation = seg.citation!;
  const safeHref = safeCitationHref(citation.href);
  const hasInternalRoute = Boolean(citation.targetTable && citation.filters);
  const roleInfo = normalizeSemanticRole(citation);
  const preview = citation.preview;
  const heading = preview?.heading ?? undefined;
  const snippet = preview?.snippet ? snippetOf(preview.snippet) ?? undefined : undefined;
  const effective = preview?.effective ?? undefined;
  const previewHref = safeCitationHref(preview?.href ?? safeHref);
  const dataAttrs = {
    'data-cite': citation.cite,
    ...(roleInfo.explicit ? { 'data-cite-role': roleInfo.role, 'data-cite-tier': roleInfo.role } : {}),
    ...(heading ? { 'data-cite-heading': heading } : {}),
    ...(snippet ? { 'data-cite-snippet': snippet } : {}),
    ...(effective ? { 'data-cite-effective': effective } : {}),
    ...(previewHref ? { 'data-cite-href': previewHref } : {}),
  };
  const children = renderCitationChildren(seg, firstMarkOffset, firstMarkRef);

  if (safeHref) {
    const external = isExternalHttpUrl(safeHref);
    // Intercept plain primary clicks only for internal Explorer-routed links (or
    // explicit same-origin handlers); keep external HTTP(S) anchors native.
    const shouldIntercept = Boolean(onCiteClick && (hasInternalRoute || !external));
    return (
      <a
        className="inline-citation"
        href={safeHref}
        aria-label={citation.label}
        target={external && !shouldIntercept ? '_blank' : undefined}
        rel={external && !shouldIntercept ? 'noreferrer' : undefined}
        onClick={
          shouldIntercept && onCiteClick
            ? (event) => {
                handleInlineCitationClick(event, citation, onCiteClick);
              }
            : undefined
        }
        {...dataAttrs}
      >
        {children}
      </a>
    );
  }

  // Only render a button when this specific citation owns an actionable route;
  // ambiguous or descriptive citations stay non-navigating focusable triggers.
  if (onCiteClick && hasInternalRoute) {
    return (
      <button
        type="button"
        className="inline-citation"
        aria-label={citation.label}
        onClick={() => onCiteClick(citation)}
        {...dataAttrs}
      >
        {children}
      </button>
    );
  }

  return (
    <span
      className="inline-citation"
      tabIndex={0}
      aria-label={citation.label}
      {...dataAttrs}
    >
      {children}
    </span>
  );
}

export function RecordText({
  column,
  value,
  showOriginal = false,
  citations,
  mark,
  markText,
  markUnit = 'unicode_code_points',
  readMarkFromUrl = false,
  onCiteClick,
  scrollToMark = true,
}: RecordTextProps) {
  const text = recordText(column, value);
  const original = display(value);
  const textChangedByDecode = text !== original;
  const firstMarkRef = useRef<HTMLElement | null>(null);

  let effectiveMark: string | TextRange | null = mark ?? null;
  let effectiveMarkText: string | null = markText ?? null;
  if (effectiveMark === null && readMarkFromUrl && typeof window !== 'undefined') {
    const fromUrl = readMarkParams(window.location.search);
    if (!fromUrl.markField || fromUrl.markField === column) {
      effectiveMark = fromUrl.range;
      effectiveMarkText = effectiveMarkText ?? fromUrl.markText;
    }
  }

  const parsedRange =
    typeof effectiveMark === 'string' ? parseMarkParam(effectiveMark) : effectiveMark;
  // Never slice raw offsets onto an entity-decoded title whose length changed unless verified by quote.
  const safeParsedRange = textChangedByDecode && !effectiveMarkText ? null : parsedRange;
  const resolvedMark = resolveMarkRange(safeParsedRange, text, effectiveMarkText, markUnit);
  const markKey = resolvedMark ? `${resolvedMark.start}-${resolvedMark.end}` : null;

  useEffect(() => {
    if (!scrollToMark || !markKey || typeof window === 'undefined') return;
    return scheduleMarkScroll(firstMarkRef.current, {
      requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
      cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (id) => clearTimeout(id),
    });
  }, [scrollToMark, markKey]);

  // Never apply raw offsets to entity-decoded titles whose character length shifted.
  const safeCitations = textChangedByDecode ? [] : (citations ?? []);
  const hasCitations = safeCitations.length > 0;
  const shouldAnnotate = hasCitations || resolvedMark !== null;

  if (!shouldAnnotate) {
    // Render as React text, never as HTML, including entity-encoded markup.
    return (
      <>
        {text}
        {showOriginal && text !== original && (
          <details className="record-original-text">
            <summary>Original source text</summary>
            <p>{original}</p>
          </details>
        )}
      </>
    );
  }

  const segments = buildAnnotatedSegments(text, safeCitations, resolvedMark, effectiveMarkText, 'utf16');
  const firstMarkSegment = segments.find((seg) => seg.marked);
  const firstMarkOffset = firstMarkSegment
    ? firstMarkSegment.kind === 'cite' && firstMarkSegment.markRange
      ? firstMarkSegment.offset + firstMarkSegment.markRange.start
      : firstMarkSegment.offset
    : null;

  // Render strictly via React text and elements, never raw HTML injection.
  return (
    <>
      {segments.map((seg) => {
        const key = `${seg.offset}-${seg.end}-${seg.kind}-${seg.marked ? 'm' : 'p'}`;
        if (seg.kind === 'cite' && seg.citation) {
          return (
            <Fragment key={key}>
              {renderCitationNode(seg, firstMarkOffset, firstMarkRef, onCiteClick)}
            </Fragment>
          );
        }
        if (!seg.marked) {
          return seg.text;
        }
        return (
          <mark
            key={key}
            ref={
              seg.offset === firstMarkOffset
                ? (el) => {
                    firstMarkRef.current = el;
                  }
                : undefined
            }
            className="record-text-mark"
            data-mark-start={seg.offset}
            data-mark-end={seg.end}
          >
            {seg.text}
          </mark>
        );
      })}
      {showOriginal && text !== original && (
        <details className="record-original-text">
          <summary>Original source text</summary>
          <p>{original}</p>
        </details>
      )}
    </>
  );
}

export interface PreviewTriggerElement {
  getAttribute(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  closest?(selector: string): PreviewTriggerElement | null;
  getBoundingClientRect(): { left: number; top: number; bottom: number };
}

export interface CitationPreviewCardState extends CitationPreviewData {
  cite: string;
  top: number;
  left: number;
  width: number;
  placement: 'below' | 'above';
}

/**
 * Pure citation-ID preview resolver safely cacheable by `cite`.
 * Trigger-specific metadata stays on `data-cite-*` attributes and is read
 * fresh per trigger without entering the shared citation cache.
 */
export type CitationPreviewResolver = (
  cite: string,
) => CitationPreviewData | null | Promise<CitationPreviewData | null>;

function resolvePreviewTier(
  tier?: CitationSemanticRole | string | null,
  role?: CitationSemanticRole | string | null,
): CitationSemanticRole | null {
  const fromTier = normalizeCanonicalTier(tier);
  if (fromTier) return fromTier;
  const fromRoleTier = normalizeCanonicalTier(role);
  if (fromRoleTier) return fromRoleTier;
  if (typeof role === 'string' && role.trim()) {
    const info = normalizeSemanticRole(role);
    return info.explicit ? info.role : null;
  }
  return null;
}

export function previewFromElementAttributes(
  element: PreviewTriggerElement,
): CitationPreviewData | null {
  const heading = element.getAttribute('data-cite-heading');
  const snippet = snippetOf(element.getAttribute('data-cite-snippet'));
  const effective = element.getAttribute('data-cite-effective');
  const tier = resolvePreviewTier(
    element.getAttribute('data-cite-tier'),
    element.getAttribute('data-cite-role'),
  );
  const href = safeCitationHref(
    element.getAttribute('data-cite-href') ?? element.getAttribute('href'),
  );
  if (!heading && !snippet && !effective && !tier) return null;
  return { heading, snippet, effective, tier, role: tier, href: href ?? null };
}

export interface PreviewControllerTarget {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export interface CitationPreviewControllerOptions {
  target: PreviewControllerTarget;
  tooltipId: string;
  resolvePreview?: CitationPreviewResolver;
  onCardChange: (card: CitationPreviewCardState | null) => void;
  isInsideCard?: (node: unknown) => boolean;
  getViewport?: () => { width: number; height: number };
  showDelayMs?: number;
  hideGraceMs?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * Delegated hover + keyboard (`focusin`/`focusout`/`Escape`) preview controller
 * for any element carrying `[data-cite]`.
 *
 * - Keeps trigger-specific `data-cite-*` metadata out of the shared resolver
 *   cache so two triggers sharing one `data-cite` ID never leak display fields.
 * - Clears any visible preview when moving to a different trigger or to a
 *   trigger with no preview data.
 * - Drops superseded async responses before writing to cache or UI state.
 * - Exposes `dismissIfOpen()` for Radix Sheet `onEscapeKeyDown` integration.
 */
export function createCitationPreviewController({
  target,
  tooltipId,
  resolvePreview,
  onCardChange,
  isInsideCard = () => false,
  getViewport = () => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  }),
  showDelayMs = PREVIEW_SHOW_DELAY_MS,
  hideGraceMs = PREVIEW_HIDE_GRACE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (handle) => clearTimeout(handle),
}: CitationPreviewControllerOptions) {
  const resolverCache = new Map<string, CitationPreviewData | null>();
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let activeTrigger: PreviewTriggerElement | null = null;
  let isOpen = false;
  let requestSeq = 0;

  const clearTimers = () => {
    if (showTimer !== null) clearTimer(showTimer);
    if (hideTimer !== null) clearTimer(hideTimer);
    showTimer = null;
    hideTimer = null;
  };

  const clearDescribedBy = () => {
    if (activeTrigger?.getAttribute('aria-describedby') === tooltipId) {
      activeTrigger.removeAttribute?.('aria-describedby');
    }
    activeTrigger = null;
  };

  const hideNow = () => {
    requestSeq++;
    clearTimers();
    clearDescribedBy();
    isOpen = false;
    onCardChange(null);
  };

  const dismissIfOpen = (): boolean => {
    if (!isOpen) return false;
    hideNow();
    return true;
  };

  const scheduleHide = () => {
    clearTimers();
    hideTimer = setTimer(() => {
      hideNow();
    }, hideGraceMs);
  };

  async function loadResolvedPreview(
    cite: string,
    seq: number,
  ): Promise<CitationPreviewData | null> {
    if (!resolvePreview) return null;
    if (resolverCache.has(cite)) return resolverCache.get(cite) ?? null;
    try {
      const resolved = await resolvePreview(cite);
      const tier = resolved ? resolvePreviewTier(resolved.tier, resolved.role) : null;
      const normalized =
        resolved && (resolved.heading || resolved.snippet || resolved.effective || tier)
          ? {
              heading: resolved.heading ?? null,
              snippet: snippetOf(resolved.snippet),
              effective: resolved.effective ?? null,
              tier,
              role: tier,
              label: resolved.label ?? null,
              href: safeCitationHref(resolved.href) ?? null,
            }
          : null;
      if (seq === requestSeq) {
        resolverCache.set(cite, normalized);
      }
      return normalized;
    } catch {
      return null;
    }
  }

  function mergeTriggerPreview(
    resolved: CitationPreviewData | null,
    trigger: PreviewTriggerElement,
  ): CitationPreviewData | null {
    const local = previewFromElementAttributes(trigger);
    const heading = local?.heading ?? resolved?.heading ?? null;
    const snippet = local?.snippet ?? resolved?.snippet ?? null;
    const effective = local?.effective ?? resolved?.effective ?? null;
    const tier = local?.tier ?? resolved?.tier ?? null;
    const href =
      safeCitationHref(
        local?.href ??
          resolved?.href ??
          trigger.getAttribute('data-cite-href') ??
          trigger.getAttribute('href'),
      ) ?? null;
    if (!heading && !snippet && !effective && !tier) return null;
    return { heading, snippet, effective, tier, role: tier, href };
  }

  function activate(trigger: PreviewTriggerElement, immediate: boolean) {
    const cite = trigger.getAttribute('data-cite');
    if (!cite) return;
    clearTimers();
    if (activeTrigger && activeTrigger !== trigger) {
      clearDescribedBy();
      isOpen = false;
      onCardChange(null);
    }
    const seq = ++requestSeq;
    const run = async () => {
      const resolved = await loadResolvedPreview(cite, seq);
      if (seq !== requestSeq) return;
      const merged = mergeTriggerPreview(resolved, trigger);
      if (!merged) {
        clearDescribedBy();
        isOpen = false;
        onCardChange(null);
        return;
      }
      if (activeTrigger && activeTrigger !== trigger) clearDescribedBy();
      activeTrigger = trigger;
      trigger.setAttribute?.('aria-describedby', tooltipId);
      const pos = computePreviewCardPosition(
        trigger.getBoundingClientRect(),
        getViewport(),
        PREVIEW_CARD_WIDTH,
      );
      isOpen = true;
      onCardChange({ cite, ...pos, ...merged });
    };
    if (immediate || showDelayMs <= 0) {
      void run();
    } else {
      showTimer = setTimer(() => {
        void run();
      }, showDelayMs);
    }
  }

  function findTrigger(event: { target?: unknown }): PreviewTriggerElement | null {
    const raw = event.target as PreviewTriggerElement | null | undefined;
    return raw?.closest?.('[data-cite]') ?? null;
  }

  const onMouseOver = (event: { target?: unknown }) => {
    const trigger = findTrigger(event);
    if (!trigger) return;
    activate(trigger, false);
  };

  const onMouseOut = (event: { target?: unknown; relatedTarget?: unknown }) => {
    const from = findTrigger(event);
    if (!from) return;
    if (event.relatedTarget && isInsideCard(event.relatedTarget)) return;
    scheduleHide();
  };

  const onFocusIn = (event: { target?: unknown }) => {
    const trigger = findTrigger(event);
    if (!trigger) return;
    activate(trigger, true);
  };

  const onFocusOut = (event: { target?: unknown; relatedTarget?: unknown }) => {
    const from = findTrigger(event);
    if (!from) return;
    if (event.relatedTarget && isInsideCard(event.relatedTarget)) return;
    hideNow();
  };

  const onKeyDown = (event: { key?: string; preventDefault?: () => void }) => {
    if (event.key === 'Escape' && dismissIfOpen()) {
      event.preventDefault?.();
    }
  };

  target.addEventListener('mouseover', onMouseOver);
  target.addEventListener('mouseout', onMouseOut);
  target.addEventListener('focusin', onFocusIn);
  target.addEventListener('focusout', onFocusOut);
  target.addEventListener('keydown', onKeyDown);

  return {
    cancelHide: () => {
      if (hideTimer !== null) {
        clearTimer(hideTimer);
        hideTimer = null;
      }
    },
    dismissIfOpen,
    hideNow,
    destroy: () => {
      hideNow();
      target.removeEventListener('mouseover', onMouseOver);
      target.removeEventListener('mouseout', onMouseOut);
      target.removeEventListener('focusin', onFocusIn);
      target.removeEventListener('focusout', onFocusOut);
      target.removeEventListener('keydown', onKeyDown);
    },
  };
}

export interface CitationPreviewLayerProps {
  resolvePreview?: CitationPreviewResolver;
  containerRef?: { current: HTMLElement | null };
  /** Ref populated with a `() => boolean` handler for Sheet `onEscapeKeyDown` dismissal. */
  dismissRef?: { current: (() => boolean) | null };
  showDelayMs?: number;
  hideGraceMs?: number;
}

/**
 * Pure-React event-delegating descriptive tooltip island (WAI-ARIA Tooltip Pattern).
 * Navigation lives on the `[data-cite]` trigger itself so the tooltip contains no
 * unreachable focusable elements and stays keyboard-accessible via Escape/focus.
 */
export function CitationPreviewLayer({
  resolvePreview,
  containerRef,
  dismissRef,
  showDelayMs = PREVIEW_SHOW_DELAY_MS,
  hideGraceMs = PREVIEW_HIDE_GRACE_MS,
}: CitationPreviewLayerProps) {
  const [card, setCard] = useState<CitationPreviewCardState | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<ReturnType<typeof createCitationPreviewController> | null>(null);
  const resolveRef = useRef(resolvePreview);
  resolveRef.current = resolvePreview;
  const tooltipId = useId();

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const eventTarget: PreviewControllerTarget = containerRef?.current ?? document;
    const controller = createCitationPreviewController({
      target: eventTarget,
      tooltipId,
      resolvePreview: (cite) => resolveRef.current?.(cite) ?? null,
      onCardChange: setCard,
      isInsideCard: (node) =>
        Boolean(cardRef.current && node instanceof Node && cardRef.current.contains(node)),
      showDelayMs,
      hideGraceMs,
    });
    controllerRef.current = controller;
    if (dismissRef) dismissRef.current = controller.dismissIfOpen;
    return () => {
      if (dismissRef && dismissRef.current === controller.dismissIfOpen) {
        dismissRef.current = null;
      }
      controller.destroy();
      controllerRef.current = null;
    };
  }, [containerRef, dismissRef, tooltipId, showDelayMs, hideGraceMs]);

  if (!card) return null;

  const badgeTier = resolvePreviewTier(card.tier, card.role);

  return (
    <div
      id={tooltipId}
      ref={cardRef}
      role="tooltip"
      data-testid="citation-preview"
      className="citation-preview-card"
      style={{
        position: 'fixed',
        top: card.top,
        left: card.left,
        width: card.width,
        transform: card.placement === 'above' ? 'translateY(-100%)' : undefined,
      }}
      onMouseEnter={() => controllerRef.current?.cancelHide()}
      onMouseLeave={() => controllerRef.current?.hideNow()}
    >
      <p className="citation-preview-header">
        <span className="citation-preview-cite">{card.cite}</span>
        {badgeTier && (
          <span className="connection-role-badge" data-semantic-role={badgeTier}>
            {semanticRoleLabel(badgeTier)}
          </span>
        )}
      </p>
      {card.heading && <p className="citation-preview-heading">{card.heading}</p>}
      {card.snippet && <p className="citation-preview-snippet">{card.snippet}</p>}
      {card.effective && <p className="citation-preview-effective">Effective {card.effective}</p>}
    </div>
  );
}
