import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { decodeHTMLStrict } from 'entities/decode';
import { display } from '../lib/catalog';
import {
  PREVIEW_CARD_WIDTH,
  PREVIEW_HIDE_GRACE_MS,
  PREVIEW_SHOW_DELAY_MS,
  buildAnnotatedSegments,
  computePreviewCardPosition,
  normalizeSemanticRole,
  parseMarkParam,
  readMarkParams,
  resolveMarkRange,
  safeCitationHref,
  semanticRoleLabel,
  snippetOf,
  type CitationPreviewData,
  type InlineCitationSpan,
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
  /** Optional cited text (`&mt=`) to verify or re-anchor stale mark offsets. */
  markText?: string | null;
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

function renderCitationNode(
  seg: SplicedSegment,
  onCiteClick?: (citation: InlineCitationSpan) => boolean | void,
): ReactNode {
  const citation = seg.citation!;
  const safeHref = safeCitationHref(citation.href);
  const roleInfo = normalizeSemanticRole(citation);
  const preview = citation.preview;
  const heading = preview?.heading ?? undefined;
  const snippet = preview?.snippet ? snippetOf(preview.snippet) ?? undefined : undefined;
  const effective = preview?.effective ?? undefined;
  const previewHref = safeCitationHref(preview?.href ?? safeHref);
  const dataAttrs = {
    'data-cite': citation.cite,
    ...(roleInfo.explicit ? { 'data-cite-role': roleInfo.role } : {}),
    ...(heading ? { 'data-cite-heading': heading } : {}),
    ...(snippet ? { 'data-cite-snippet': snippet } : {}),
    ...(effective ? { 'data-cite-effective': effective } : {}),
    ...(previewHref ? { 'data-cite-href': previewHref } : {}),
  };

  if (safeHref) {
    const external = isExternalHttpUrl(safeHref);
    return (
      <a
        className="inline-citation"
        href={safeHref}
        aria-label={citation.label}
        target={external && !onCiteClick ? '_blank' : undefined}
        rel={external && !onCiteClick ? 'noreferrer' : undefined}
        onClick={
          onCiteClick
            ? (event) => {
                if (onCiteClick(citation) !== false) event.preventDefault();
              }
            : undefined
        }
        {...dataAttrs}
      >
        {seg.text}
      </a>
    );
  }

  if (onCiteClick) {
    return (
      <button
        type="button"
        className="inline-citation"
        aria-label={citation.label}
        onClick={() => onCiteClick(citation)}
        {...dataAttrs}
      >
        {seg.text}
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
      {seg.text}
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
  readMarkFromUrl = false,
  onCiteClick,
  scrollToMark = true,
}: RecordTextProps) {
  const text = recordText(column, value);
  const original = display(value);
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
  const resolvedMark = resolveMarkRange(parsedRange, text, effectiveMarkText);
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

  const hasCitations = Boolean(citations && citations.length > 0);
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

  const segments = buildAnnotatedSegments(text, citations ?? [], resolvedMark, effectiveMarkText);
  const firstMarkOffset = segments.find((seg) => seg.marked)?.offset ?? null;

  // Render strictly via React text and elements, never raw HTML injection.
  return (
    <>
      {segments.map((seg) => {
        const inner =
          seg.kind === 'cite' && seg.citation
            ? renderCitationNode(seg, onCiteClick)
            : seg.text;
        const key = `${seg.offset}-${seg.end}-${seg.kind}-${seg.marked ? 'm' : 'p'}`;
        if (!seg.marked) {
          return seg.kind === 'cite' ? <Fragment key={key}>{inner}</Fragment> : seg.text;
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
            {inner}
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

export type CitationPreviewResolver = (
  cite: string,
  element: PreviewTriggerElement,
) => CitationPreviewData | null | Promise<CitationPreviewData | null>;

export function previewFromElementAttributes(
  element: PreviewTriggerElement,
): CitationPreviewData | null {
  const heading = element.getAttribute('data-cite-heading');
  const snippet = snippetOf(element.getAttribute('data-cite-snippet'));
  const effective = element.getAttribute('data-cite-effective');
  const role = element.getAttribute('data-cite-role');
  const href = safeCitationHref(
    element.getAttribute('data-cite-href') ?? element.getAttribute('href'),
  );
  if (!heading && !snippet && !effective && !role) return null;
  return { heading, snippet, effective, role, href: href ?? null };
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
 * for any element carrying `[data-cite]`. Caches resolved previews by `cite`
 * and drops stale async responses when focus/hover moves on.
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
  const cache = new Map<string, CitationPreviewData | null>();
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let activeTrigger: PreviewTriggerElement | null = null;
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
    onCardChange(null);
  };

  const scheduleHide = () => {
    clearTimers();
    hideTimer = setTimer(() => {
      hideNow();
    }, hideGraceMs);
  };

  async function loadPreview(
    cite: string,
    trigger: PreviewTriggerElement,
  ): Promise<CitationPreviewData | null> {
    if (cache.has(cite)) return cache.get(cite) ?? null;
    try {
      const resolved = resolvePreview ? await resolvePreview(cite, trigger) : null;
      const data = resolved ?? previewFromElementAttributes(trigger);
      const normalized =
        data && (data.heading || data.snippet || data.effective || data.role)
          ? {
              ...data,
              snippet: snippetOf(data.snippet),
              href: safeCitationHref(data.href ?? trigger.getAttribute('data-cite-href') ?? trigger.getAttribute('href')) ?? null,
            }
          : null;
      cache.set(cite, normalized);
      return normalized;
    } catch {
      cache.set(cite, null);
      return null;
    }
  }

  function activate(trigger: PreviewTriggerElement, immediate: boolean) {
    const cite = trigger.getAttribute('data-cite');
    if (!cite) return;
    clearTimers();
    const seq = ++requestSeq;
    const run = async () => {
      const data = await loadPreview(cite, trigger);
      if (seq !== requestSeq) return;
      if (!data) return;
      if (activeTrigger && activeTrigger !== trigger) clearDescribedBy();
      activeTrigger = trigger;
      trigger.setAttribute?.('aria-describedby', tooltipId);
      const pos = computePreviewCardPosition(
        trigger.getBoundingClientRect(),
        getViewport(),
        PREVIEW_CARD_WIDTH,
      );
      onCardChange({ cite, ...pos, ...data });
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

  const onKeyDown = (event: { key?: string }) => {
    if (event.key === 'Escape') {
      hideNow();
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
  showDelayMs?: number;
  hideGraceMs?: number;
}

/**
 * Pure-React event-delegating citation preview island.
 * Any `[data-cite]` element gets a keyboard- and mouse-accessible preview card.
 */
export function CitationPreviewLayer({
  resolvePreview,
  containerRef,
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
      resolvePreview: (cite, el) => resolveRef.current?.(cite, el) ?? null,
      onCardChange: setCard,
      isInsideCard: (node) =>
        Boolean(cardRef.current && node instanceof Node && cardRef.current.contains(node)),
      showDelayMs,
      hideGraceMs,
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [containerRef, tooltipId, showDelayMs, hideGraceMs]);

  if (!card) return null;

  const safeHref = safeCitationHref(card.href);
  const roleInfo = card.role ? normalizeSemanticRole(card.role) : null;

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
        {roleInfo?.explicit && (
          <span className="connection-role-badge" data-semantic-role={roleInfo.role}>
            {semanticRoleLabel(roleInfo.role)}
          </span>
        )}
        {safeHref && (
          <a
            href={safeHref}
            className="citation-preview-open"
            target={isExternalHttpUrl(safeHref) ? '_blank' : undefined}
            rel={isExternalHttpUrl(safeHref) ? 'noreferrer' : undefined}
          >
            Open →
          </a>
        )}
      </p>
      {card.heading && <p className="citation-preview-heading">{card.heading}</p>}
      {card.snippet && <p className="citation-preview-snippet">{card.snippet}</p>}
      {card.effective && <p className="citation-preview-effective">Effective {card.effective}</p>}
    </div>
  );
}
