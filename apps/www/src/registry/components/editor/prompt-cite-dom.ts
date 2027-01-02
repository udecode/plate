import {
  createPromptCiteSelector,
  findPromptCiteText,
  type PromptCite,
  type PromptCiteSource,
} from 'platejs/agent/prompt';

const CITE_COMMENT_HIGHLIGHT = 'prompt-cite-comment';
const CITE_COMMENT_HIGHLIGHT_ATTR = 'data-prompt-cite-comment-highlights';
const CITE_JUMP_HIGHLIGHT = 'prompt-cite-jump';
const CITE_JUMP_HIGHLIGHT_ATTR = 'data-prompt-cite-jump-highlights';
const CITE_STYLE_ATTR = 'data-prompt-cite-styles';
const JUMP_HIGHLIGHT_MS = 2200;

/** Live DOM anchor for a cited span inside a scrollable message or document container. */
export type PromptCiteSourceAnchor = Readonly<{
  range: Range;
  source: HTMLElement;
  viewport: HTMLElement;
}>;

const ensureCiteHighlightStyles = (doc: Document) => {
  if (!doc.head || doc.head.querySelector(`style[${CITE_STYLE_ATTR}]`)) return;

  const style = doc.createElement('style');

  style.setAttribute(CITE_STYLE_ATTR, '');
  style.textContent = [
    `:root[${CITE_COMMENT_HIGHLIGHT_ATTR}] ::highlight(${CITE_COMMENT_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary, #2563eb) 22%, transparent); }`,
    `:root[${CITE_JUMP_HIGHLIGHT_ATTR}] ::highlight(${CITE_JUMP_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary, #2563eb) 28%, transparent); }`,
    `[data-cite-highlighted="true"] { background-color: color-mix(in oklab, var(--primary, #2563eb) 10%, transparent); transition: background-color 300ms ease; }`,
    `[data-prompt-cite-highlight="true"] { outline: 2px solid var(--editor-primary, var(--primary)); outline-offset: 2px; border-radius: 6px; }`,
  ].join('\n');
  doc.head.appendChild(style);
};

type TextRun = {
  end: number;
  node: Text;
  start: number;
};

const isIgnoredTextNode = (node: Text, source: HTMLElement): boolean => {
  for (
    let el = node.parentElement;
    el && el !== source;
    el = el.parentElement
  ) {
    if (el.hasAttribute('data-cite-ignore')) return true;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);

    if (style?.userSelect === 'none' || style?.display === 'none') return true;
  }

  return false;
};

const collectSourceTextRuns = (
  source: HTMLElement
): { runs: TextRun[]; text: string } => {
  const doc = source.ownerDocument;
  const walker = doc.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  let text = '';

  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text;

    if (textNode.data.length === 0 || isIgnoredTextNode(textNode, source)) {
      continue;
    }

    const start = text.length;

    text += textNode.data;
    runs.push({ end: text.length, node: textNode, start });
  }

  return { runs, text };
};

const rawOffsetForDomPoint = (
  runs: readonly TextRun[],
  container: Node,
  offset: number
): number | null => {
  if (container.nodeType === Node.TEXT_NODE) {
    const run = runs.find((candidate) => candidate.node === container);

    if (!run) return null;

    return run.start + Math.max(0, Math.min(offset, run.node.data.length));
  }

  const doc = container.ownerDocument;

  if (!doc) return null;

  const probe = doc.createRange();

  probe.setStart(container, offset);
  probe.collapse(true);

  for (const run of runs) {
    const nodeRange = doc.createRange();

    nodeRange.selectNodeContents(run.node);
    if (probe.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0) {
      return run.start;
    }
    if (probe.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0) {
      return run.end;
    }
  }

  return runs.at(-1)?.end ?? 0;
};

const normalizedToRawOffset = (rawText: string, normalizedOffset: number) => {
  let norm = 0;
  let inSpace = false;

  for (let i = 0; i < rawText.length; i += 1) {
    if (norm >= normalizedOffset) return i;

    const isSpace = /\s/.test(rawText[i] ?? '');

    if (isSpace) {
      if (!inSpace) {
        norm += 1;
        inSpace = true;
      }
    } else {
      norm += 1;
      inSpace = false;
    }
  }

  return rawText.length;
};

const domPointAtRawOffset = (
  runs: readonly TextRun[],
  rawOffset: number,
  bias: 'end' | 'start'
): { node: Text; offset: number } | null => {
  for (const run of runs) {
    const hit =
      bias === 'start'
        ? rawOffset >= run.start && rawOffset < run.end
        : rawOffset > run.start && rawOffset <= run.end;

    if (hit) {
      return { node: run.node, offset: rawOffset - run.start };
    }
  }

  const last = runs.at(-1);

  return last ? { node: last.node, offset: last.node.data.length } : null;
};

const citeSourceOf = (node: Node): HTMLElement | null =>
  (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    '[data-cite-source]'
  ) ?? null;

const parseSourceKind = (value: string | undefined): PromptCiteSource => {
  if (value === 'document' || value === 'artifact') return value;

  return 'assistant';
};

/** Captures a DOM selection inside a `[data-cite-source]` element within `viewport`. */
export function capturePromptCiteSelection(
  viewport: HTMLElement,
  selection: Selection | null
): { cite: PromptCite; sourceAnchor: PromptCiteSourceAnchor } | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const source = citeSourceOf(range.startContainer);

  if (
    !source ||
    source !== citeSourceOf(range.endContainer) ||
    !viewport.contains(source)
  ) {
    return null;
  }

  const sourceId = source.dataset.citeSource?.trim();

  if (!sourceId) return null;

  const { runs, text } = collectSourceTextRuns(source);

  if (runs.length === 0) return null;

  const rawStart = rawOffsetForDomPoint(
    runs,
    range.startContainer,
    range.startOffset
  );
  const rawEnd = rawOffsetForDomPoint(
    runs,
    range.endContainer,
    range.endOffset
  );

  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  const selector = createPromptCiteSelector(text, rawStart, rawEnd);

  if (!selector) return null;

  const blockId = source.dataset.citeBlockId?.trim() || undefined;
  const label = source.dataset.citeLabel?.trim() || undefined;
  const cite: PromptCite = {
    ...(blockId ? { blockId } : {}),
    ...(label ? { label } : {}),
    ...selector,
    source: parseSourceKind(source.dataset.citeKind),
    sourceId,
  };

  return {
    cite,
    sourceAnchor: {
      range: range.cloneRange(),
      source,
      viewport,
    },
  };
}

/** Resolves a `PromptCite` back to a live DOM `Range` inside its `source` element. */
export function resolvePromptCiteRange(
  source: HTMLElement,
  cite: PromptCite
): Range | null {
  const { runs, text } = collectSourceTextRuns(source);

  if (runs.length === 0) return null;

  const located = findPromptCiteText(text, cite);

  if (!located) return null;

  const rawStart = normalizedToRawOffset(text, located.start);
  const rawEnd = normalizedToRawOffset(text, located.end);
  const startPoint = domPointAtRawOffset(runs, rawStart, 'start');
  const endPoint = domPointAtRawOffset(runs, rawEnd, 'end');

  if (!startPoint || !endPoint) return null;

  const range = source.ownerDocument.createRange();

  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);

  return range.collapsed ? null : range;
}

const findSourceElement = (
  root: ParentNode,
  cite: PromptCite
): HTMLElement | null => {
  const candidates = root.querySelectorAll<HTMLElement>('[data-cite-source]');

  for (const el of candidates) {
    if (el.dataset.citeSource === cite.sourceId) return el;
  }
  if (cite.blockId) {
    const blocks = root.querySelectorAll<HTMLElement>('[data-block-id]');

    for (const el of blocks) {
      if (el.dataset.blockId === cite.blockId) return el;
    }
  }

  return null;
};

/** Locates a live `PromptCiteSourceAnchor` for `cite` inside `container`. */
export function findPromptCiteSourceAnchor(
  container: HTMLElement | null,
  cite: PromptCite
): PromptCiteSourceAnchor | null {
  if (!container) return null;

  const source = findSourceElement(container, cite);

  if (!source) return null;

  const range = resolvePromptCiteRange(source, cite);

  if (!range) return null;

  return { range, source, viewport: container };
}

/**
 * Highlights a cited source span via CSS Custom Highlights while its comment
 * popover is open, repairing the range on DOM mutations.
 */
export function observePromptCiteCommentHighlight({
  anchor,
  cite,
  onUnavailable,
}: {
  anchor: PromptCiteSourceAnchor;
  cite: PromptCite;
  onUnavailable: () => void;
}): () => void {
  const { range, source, viewport } = anchor;
  const doc = source.ownerDocument;
  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  let highlight: Highlight | null = null;
  let stopped = false;

  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (!highlight || !registry) return;
    highlight.delete(range);
    if (
      highlight.size === 0 &&
      registry.get(CITE_COMMENT_HIGHLIGHT) === highlight
    ) {
      registry.delete(CITE_COMMENT_HIGHLIGHT);
      doc.documentElement.removeAttribute(CITE_COMMENT_HIGHLIGHT_ATTR);
    }
  };

  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };

  const validate = (sourceChanged: boolean): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();

      return false;
    }
    if (
      sourceChanged ||
      range.collapsed ||
      !source.contains(range.startContainer) ||
      !source.contains(range.endContainer)
    ) {
      const repaired = resolvePromptCiteRange(source, cite);

      if (!repaired) {
        unavailable();

        return false;
      }
      range.setStart(repaired.startContainer, repaired.startOffset);
      range.setEnd(repaired.endContainer, repaired.endOffset);
    }

    return true;
  };

  const observer = new MutationObserver((records) => {
    if (stopped) return;
    const sourceChanged = records.some((record) =>
      source.contains(record.target)
    );

    validate(sourceChanged);
  });

  if (!validate(false)) return dispose;

  ensureCiteHighlightStyles(doc);
  if (typeof Highlight !== 'undefined' && registry) {
    const existing = registry.get(CITE_COMMENT_HIGHLIGHT);

    highlight = existing ?? new Highlight();
    highlight.add(range);
    if (!existing) registry.set(CITE_COMMENT_HIGHLIGHT, highlight);
    doc.documentElement.setAttribute(CITE_COMMENT_HIGHLIGHT_ATTR, '');
  }
  observer.observe(viewport, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  return dispose;
}

const activeJumpCleanup = new WeakMap<Document, () => void>();

/**
 * Scrolls `source` into centered view and pulses a highlight on it for
 * `durationMs`, clearing any prior pulse in the same document.
 */
export function pulseJumpTarget(
  source: HTMLElement,
  range: Range | null,
  attribute: 'data-cite-highlighted' | 'data-prompt-cite-highlight',
  durationMs: number
) {
  const doc = source.ownerDocument;
  const view = doc.defaultView;

  activeJumpCleanup.get(doc)?.();
  ensureCiteHighlightStyles(doc);

  const reducedMotion =
    view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  source.scrollIntoView({
    behavior: reducedMotion ? 'auto' : 'smooth',
    block: 'center',
  });

  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  let highlight: Highlight | null = null;

  if (range && typeof Highlight !== 'undefined' && registry) {
    highlight = new Highlight(range);
    registry.set(CITE_JUMP_HIGHLIGHT, highlight);
    doc.documentElement.setAttribute(CITE_JUMP_HIGHLIGHT_ATTR, '');
  }
  source.setAttribute(attribute, 'true');

  const cleanup = () => {
    clearTimeout(timer);
    if (highlight && registry?.get(CITE_JUMP_HIGHLIGHT) === highlight) {
      registry.delete(CITE_JUMP_HIGHLIGHT);
      doc.documentElement.removeAttribute(CITE_JUMP_HIGHLIGHT_ATTR);
    }
    source.removeAttribute(attribute);
    if (activeJumpCleanup.get(doc) === cleanup) {
      activeJumpCleanup.delete(doc);
    }
  };

  const timer = setTimeout(cleanup, durationMs);

  activeJumpCleanup.set(doc, cleanup);
}

/**
 * Scrolls to `cite`'s source inside `container` and briefly pulses a highlight
 * over the exact cited span using CSS Custom Highlights.
 */
export function scrollAndHighlightCite(
  container: HTMLElement | null,
  cite: PromptCite
): boolean {
  if (!container) return false;

  const source = findSourceElement(container, cite);

  if (!source) return false;

  pulseJumpTarget(
    source,
    resolvePromptCiteRange(source, cite),
    'data-cite-highlighted',
    JUMP_HIGHLIGHT_MS
  );

  return true;
}
