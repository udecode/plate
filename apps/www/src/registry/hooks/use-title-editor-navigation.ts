'use client';

import {
  allBlocks,
  isCollapsed,
  point,
  type Point,
  rangeOf,
  select,
  selectionOf,
  textOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  mountedOf,
  resolveDOMNode,
  resolveRangeRect,
} from 'platejs/dom';
import { useEditor } from 'platejs/react';
import type * as React from 'react';

export type TitleNavigationEditor = ReturnType<typeof useEditor>;

export type TitleEditorNavigationOptions = {
  /** Override the editor instance from `useEditor()`. */
  editor?: TitleNavigationEditor;
  /**
   * Optional intercept when stepping out of the title with `Enter`, `ArrowDown`,
   * or `ArrowRight` (for example, focusing a first-child database block). Return
   * `true` to claim focus and skip focusing the Plate editor.
   */
  onEnterBody?: () => boolean;
  /** Ancestor selector grouping the title textarea and editor. */
  surfaceSelector?: string;
  /** Selector for the title textarea inside the document surface. */
  titleSelector?: string;
};

const DEFAULT_SURFACE_SELECTOR = '[data-document-surface]';
const DEFAULT_TITLE_SELECTOR = 'textarea[data-document-title]';
const MIRROR_STYLE_PROPS = [
  'borderBottomWidth',
  'borderLeftWidth',
  'borderRightWidth',
  'borderTopWidth',
  'boxSizing',
  'direction',
  'fontFamily',
  'fontFeatureSettings',
  'fontKerning',
  'fontSize',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'tabSize',
  'textIndent',
  'textTransform',
  'wordSpacing',
] as const;

const MODIFIER_ONLY_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift']);

const verticalGoalX = new WeakMap<HTMLElement, number>();

type RectLike = {
  height: number;
  left: number;
  top: number;
};

type CaretPositionDocument = {
  caretPositionFromPoint?: (
    x: number,
    y: number
  ) => { offset: number; offsetNode: Node } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

export const hasNavigationModifier = (
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
) => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

export const isSameVisualLine = (
  topA: number,
  topB: number,
  lineHeight: number
) => {
  const tolerance = Math.max(4, lineHeight * 0.45);

  return Math.abs(topA - topB) <= tolerance;
};

export const pickClosestOffsetOnLine = (
  candidates: ReadonlyArray<{ offset: number; x: number }>,
  targetX: number
): number => {
  const first = candidates[0];

  if (!first) return 0;

  let best = first;
  let bestDistance = Math.abs(best.x - targetX);

  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];

    if (!candidate) continue;

    const distance = Math.abs(candidate.x - targetX);

    if (
      distance < bestDistance ||
      (distance === bestDistance && candidate.offset < best.offset)
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best.offset;
};

const isLowSurrogate = (text: string, index: number) => {
  const code = text.charCodeAt(index);

  return code >= 0xdc_00 && code <= 0xdf_ff;
};

const isHighSurrogate = (text: string, index: number) => {
  const code = text.charCodeAt(index);

  return code >= 0xd8_00 && code <= 0xdb_ff;
};

const findGoalAnchor = (
  element: Element | null,
  surfaceSelector = DEFAULT_SURFACE_SELECTOR
): HTMLElement | null => {
  if (!element) return null;

  const surface = element.closest<HTMLElement>(surfaceSelector);

  if (surface) return surface;

  return element instanceof HTMLElement ? element : element.parentElement;
};

export const getVerticalGoalX = (
  element: Element | null,
  surfaceSelector = DEFAULT_SURFACE_SELECTOR
) => {
  const anchor = findGoalAnchor(element, surfaceSelector);

  return anchor ? verticalGoalX.get(anchor) : undefined;
};

export const setVerticalGoalX = (
  element: Element | null,
  x: number,
  surfaceSelector = DEFAULT_SURFACE_SELECTOR
) => {
  const anchor = findGoalAnchor(element, surfaceSelector);

  if (anchor && Number.isFinite(x)) {
    verticalGoalX.set(anchor, x);
  }
};

export const clearVerticalGoalX = (
  element: Element | null,
  surfaceSelector = DEFAULT_SURFACE_SELECTOR
) => {
  const anchor = findGoalAnchor(element, surfaceSelector);

  if (anchor) {
    verticalGoalX.delete(anchor);
  }
};

export const findDocumentTitleElement = (
  element: Element | null,
  surfaceSelector = DEFAULT_SURFACE_SELECTOR,
  titleSelector = DEFAULT_TITLE_SELECTOR
): HTMLTextAreaElement | null => {
  const surface = element?.closest<HTMLElement>(surfaceSelector);

  if (surface) {
    return surface.querySelector<HTMLTextAreaElement>(titleSelector);
  }

  return null;
};

const withTextareaMirror = <T>(
  textarea: HTMLTextAreaElement,
  run: (measureOffset: (offset: number) => RectLike | null) => T
): T => {
  const doc = textarea.ownerDocument;
  const view = doc.defaultView;
  const rect = textarea.getBoundingClientRect();
  const computed = view?.getComputedStyle(textarea);
  const mirror = doc.createElement('div');

  mirror.style.position = 'fixed';
  mirror.style.top = `${rect.top}px`;
  mirror.style.left = `${rect.left}px`;
  mirror.style.width = `${rect.width}px`;
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.wordBreak = 'break-word';

  if (computed) {
    for (const prop of MIRROR_STYLE_PROPS) {
      mirror.style[prop] = computed[prop];
    }
  }

  const { value } = textarea;
  const textNode = doc.createTextNode(`${value}\u200B`);
  mirror.append(textNode);
  doc.body.append(mirror);

  try {
    const measureOffset = (rawOffset: number): RectLike | null => {
      const clamped = Math.max(0, Math.min(rawOffset, value.length));
      const range = doc.createRange();
      const endOffset =
        clamped < value.length &&
        isHighSurrogate(value, clamped) &&
        clamped + 1 < value.length &&
        isLowSurrogate(value, clamped + 1)
          ? clamped + 2
          : clamped + 1;

      range.setStart(textNode, clamped);
      range.setEnd(textNode, endOffset);

      const clientRect =
        range.getClientRects()[0] ?? range.getBoundingClientRect();

      if (!clientRect || (clientRect.height === 0 && clientRect.left === 0)) {
        return null;
      }

      return {
        height: clientRect.height,
        left: clientRect.left,
        top: clientRect.top,
      };
    };

    return run(measureOffset);
  } finally {
    mirror.remove();
  }
};

export const getTextareaCaretMetrics = (
  textarea: HTMLTextAreaElement
): { isLastVisualLine: boolean; x: number } | null => {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;

  if (start === null || end === null || start !== end) return null;

  if (textarea.value.length === 0) {
    const rect = textarea.getBoundingClientRect();
    const computed =
      textarea.ownerDocument.defaultView?.getComputedStyle(textarea);
    const paddingLeft = Number.parseFloat(computed?.paddingLeft ?? '0') || 0;

    return {
      isLastVisualLine: true,
      x: rect.left + paddingLeft,
    };
  }

  return withTextareaMirror(textarea, (measureOffset) => {
    const caretRect = measureOffset(start);
    const endRect = measureOffset(textarea.value.length);

    if (!caretRect || !endRect) return null;

    return {
      isLastVisualLine: isSameVisualLine(
        caretRect.top,
        endRect.top,
        endRect.height
      ),
      x: caretRect.left,
    };
  });
};

export const findTextareaOffsetOnLastLine = (
  textarea: HTMLTextAreaElement,
  targetX: number
): number => {
  const { value } = textarea;

  if (value.length === 0) return 0;

  return withTextareaMirror(textarea, (measureOffset) => {
    const endRect = measureOffset(value.length);

    if (!endRect) return value.length;

    const candidates: Array<{ offset: number; x: number }> = [
      { offset: value.length, x: endRect.left },
    ];

    for (let offset = value.length - 1; offset >= 0; offset--) {
      if (isLowSurrogate(value, offset)) continue;

      const rect = measureOffset(offset);

      if (!rect) continue;

      if (!isSameVisualLine(rect.top, endRect.top, endRect.height)) {
        if (rect.top < endRect.top) break;
        continue;
      }

      candidates.push({ offset, x: rect.left });
    }

    return pickClosestOffsetOnLine(candidates, targetX);
  });
};

const isUsableRect = (
  rect: DOMRect | RectLike | null | undefined
): rect is RectLike =>
  Boolean(rect && (rect.height > 0 || rect.left > 0 || rect.top > 0));

const getRangeRectFallback = (range: Range): RectLike | null => {
  const firstRect = range.getClientRects()[0];

  if (isUsableRect(firstRect)) return firstRect;

  const bounding = range.getBoundingClientRect();

  if (isUsableRect(bounding)) return bounding;

  const container =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;

  if (!container) return null;

  const box = container.getBoundingClientRect();

  if (!isUsableRect(box)) return null;

  const lineHeight =
    Number.parseFloat(
      container.ownerDocument.defaultView?.getComputedStyle(container)
        .lineHeight ?? ''
    ) || box.height;

  return {
    height: Math.min(box.height, lineHeight) || box.height,
    left: box.left,
    top: box.top,
  };
};

const resolveCollapsedPointRect = (
  editor: TitleNavigationEditor,
  target: Point
): RectLike | null => {
  const rangeRect = resolveRangeRect(editor, {
    anchor: target,
    focus: target,
  });

  if (isUsableRect(rangeRect)) return rangeRect;

  const mounted = mountedOf(editor, { root: target.root });
  const domPoint = mounted?.view.toDOM(target);
  if (!domPoint) return null;
  const [node, offset] = domPoint;
  const range = node.ownerDocument?.createRange();
  if (!range) return null;
  try {
    range.setStart(node, offset);
    range.collapse(true);
    return getRangeRectFallback(range);
  } catch {
    return null;
  }
};

const getActiveEditorCaretRect = (
  editor: TitleNavigationEditor,
  targetPoint: Point
): RectLike | null => {
  const editable = getEditableElement(editor);
  const win = editable?.ownerDocument.defaultView;
  const selection = win?.getSelection();

  if (
    selection &&
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    editable?.contains(selection.anchorNode)
  ) {
    const rect = getRangeRectFallback(selection.getRangeAt(0));

    if (rect) return rect;
  }

  return resolveCollapsedPointRect(editor, targetPoint);
};

const caretDOMPointFromCoords = (
  doc: Document,
  x: number,
  y: number
): [Node, number] | null => {
  const extendedDoc: CaretPositionDocument = doc;

  if (typeof extendedDoc.caretPositionFromPoint === 'function') {
    const position = extendedDoc.caretPositionFromPoint(x, y);

    if (position?.offsetNode) {
      return [position.offsetNode, position.offset];
    }
  }

  if (typeof extendedDoc.caretRangeFromPoint === 'function') {
    const range = extendedDoc.caretRangeFromPoint(x, y);

    if (range) {
      return [range.startContainer, range.startOffset];
    }
  }

  return null;
};

const resolveFirstLinePointAtX = (
  editor: TitleNavigationEditor,
  targetX: number
): Point | null => {
  const firstBlock = allBlocks(editor)[0];

  if (!firstBlock) return null;

  const startPoint = point(firstBlock.start, firstBlock.root);

  if (textOf(editor, firstBlock.key).length === 0) return startPoint;

  const firstBlockEl = resolveDOMNode(editor, firstBlock.key);
  const startRect = resolveCollapsedPointRect(editor, startPoint);

  if (!firstBlockEl || !startRect) return startPoint;

  const blockRect = firstBlockEl.getBoundingClientRect();
  const minX = startRect.left;
  const maxX = Math.max(minX, blockRect.right - 1);
  const probeX = Math.min(Math.max(targetX, minX), maxX);
  const probeY = startRect.top + Math.max(1, startRect.height / 2);
  const domPoint = caretDOMPointFromCoords(
    firstBlockEl.ownerDocument,
    probeX,
    probeY
  );

  if (!domPoint || !firstBlockEl.contains(domPoint[0])) {
    return startPoint;
  }

  const mounted = mountedOf(editor, { root: firstBlock.root });
  const resolved = mounted?.view.fromDOM(domPoint[0], domPoint[1], 1) ?? null;

  if (
    !resolved ||
    resolved.pos < firstBlock.start ||
    resolved.pos > firstBlock.end
  ) {
    return startPoint;
  }

  // If probing near the right margin of a wrapped first line snapped to line 2,
  // step back to keep the caret on the first visual line.
  let current = resolved;

  for (let step = 0; step < 4; step++) {
    const currentRect = resolveCollapsedPointRect(editor, current);

    if (
      !currentRect ||
      isSameVisualLine(currentRect.top, startRect.top, startRect.height)
    ) {
      return current;
    }

    if (currentRect.top < startRect.top) break;
    if (current.pos <= firstBlock.start) break;

    current = point(current.pos - 1, current.root);
  }

  return current.pos >= firstBlock.start && current.pos <= firstBlock.end
    ? current
    : startPoint;
};

export const focusEditorFromTitle = (
  editor: TitleNavigationEditor,
  options: { mode: 'start' | 'vertical'; targetX?: number } = { mode: 'start' }
) => {
  const firstBlock = allBlocks(editor)[0];
  const startPoint = firstBlock
    ? point(firstBlock.start, firstBlock.root)
    : null;

  if (!startPoint) {
    focusEditor(editor);

    return;
  }

  const targetPoint =
    options.mode === 'vertical' && options.targetX !== undefined
      ? (resolveFirstLinePointAtX(editor, options.targetX) ?? startPoint)
      : startPoint;

  if (!editor.readOnly) {
    editor.update((tx) => {
      select(tx, targetPoint);
    });
  }
  focusEditor(editor);
};

export const focusTitleFromEditor = (
  titleEl: HTMLTextAreaElement,
  options: { mode: 'end' | 'vertical'; targetX?: number } = { mode: 'end' }
) => {
  const offset =
    options.mode === 'vertical' && options.targetX !== undefined
      ? findTextareaOffsetOnLastLine(titleEl, options.targetX)
      : titleEl.value.length;

  titleEl.focus({ preventScroll: true });
  titleEl.setSelectionRange(offset, offset);
  titleEl.scrollIntoView({ block: 'nearest' });
};

export const handleTitleBoundaryKeyDown = (
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  editor: TitleNavigationEditor,
  options?:
    | (() => boolean)
    | {
        onEnterBody?: () => boolean;
        surfaceSelector?: string;
      }
) => {
  if (event.nativeEvent.isComposing) return;

  const onEnterBody =
    typeof options === 'function' ? options : options?.onEnterBody;
  const surfaceSelector =
    typeof options === 'function'
      ? DEFAULT_SURFACE_SELECTOR
      : (options?.surfaceSelector ?? DEFAULT_SURFACE_SELECTOR);

  if (
    event.key !== 'ArrowUp' &&
    event.key !== 'ArrowDown' &&
    !MODIFIER_ONLY_KEYS.has(event.key)
  ) {
    clearVerticalGoalX(event.currentTarget, surfaceSelector);
  }

  const textarea = event.currentTarget;

  if (
    event.key === 'Enter' &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault();
    clearVerticalGoalX(textarea, surfaceSelector);

    if (onEnterBody?.()) return;

    focusEditorFromTitle(editor, { mode: 'start' });

    return;
  }

  if (hasNavigationModifier(event.nativeEvent)) return;

  if (event.key === 'ArrowRight') {
    if (
      textarea.selectionStart !== textarea.selectionEnd ||
      textarea.selectionStart !== textarea.value.length
    ) {
      return;
    }

    event.preventDefault();
    clearVerticalGoalX(textarea, surfaceSelector);

    if (onEnterBody?.()) return;

    focusEditorFromTitle(editor, { mode: 'start' });

    return;
  }

  if (event.key !== 'ArrowDown') return;

  const metrics = getTextareaCaretMetrics(textarea);

  if (!metrics?.isLastVisualLine) return;

  event.preventDefault();

  const targetX = getVerticalGoalX(textarea, surfaceSelector) ?? metrics.x;
  setVerticalGoalX(textarea, targetX, surfaceSelector);

  if (onEnterBody?.()) return;

  focusEditorFromTitle(editor, { mode: 'vertical', targetX });
};

const hasOpenOverlayMenu = (doc: Document) => {
  for (const el of doc.querySelectorAll(
    '[role="listbox"], [role="menu"], [data-slot="popover-content"]'
  )) {
    const rect = el.getBoundingClientRect();

    if (rect.width > 0 && rect.height > 0) {
      return true;
    }
  }

  return false;
};

export const handleEditorBoundaryKeyDown = (
  event: React.KeyboardEvent<HTMLElement>,
  editor: TitleNavigationEditor,
  options?: {
    surfaceSelector?: string;
    titleSelector?: string;
  }
) => {
  if (event.nativeEvent.isComposing) return;

  const surfaceSelector = options?.surfaceSelector ?? DEFAULT_SURFACE_SELECTOR;
  const titleSelector = options?.titleSelector ?? DEFAULT_TITLE_SELECTOR;

  if (
    event.key !== 'ArrowUp' &&
    event.key !== 'ArrowDown' &&
    !MODIFIER_ONLY_KEYS.has(event.key)
  ) {
    clearVerticalGoalX(event.currentTarget, surfaceSelector);
  }

  if (
    event.isDefaultPrevented?.() ||
    event.defaultPrevented ||
    hasNavigationModifier(event.nativeEvent)
  ) {
    return;
  }

  if (event.key !== 'ArrowUp' && event.key !== 'ArrowLeft') return;

  if (
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLTextAreaElement
  ) {
    return;
  }

  if (hasOpenOverlayMenu(event.currentTarget.ownerDocument)) return;

  const titleEl = findDocumentTitleElement(
    event.currentTarget,
    surfaceSelector,
    titleSelector
  );

  if (!titleEl || titleEl.disabled) return;

  const selection = selectionOf(editor);

  if (!selection) return;

  const firstBlock = allBlocks(editor)[0];
  if (!firstBlock) return;

  if (selection.kind === 'node') {
    if (selection.keys[0] !== firstBlock.key) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'ArrowLeft') {
      clearVerticalGoalX(titleEl, surfaceSelector);
      focusTitleFromEditor(titleEl, { mode: 'end' });

      return;
    }

    const firstBlockEl = resolveDOMNode(editor, firstBlock.key);
    const targetX =
      getVerticalGoalX(titleEl, surfaceSelector) ??
      firstBlockEl?.getBoundingClientRect().left;

    if (targetX !== undefined) {
      setVerticalGoalX(titleEl, targetX, surfaceSelector);
    }

    focusTitleFromEditor(titleEl, { mode: 'vertical', targetX });

    return;
  }

  const range = rangeOf(selection);
  if (!range || !isCollapsed(range)) {
    return;
  }

  if (
    range.anchor.root !== firstBlock.root ||
    range.anchor.pos < firstBlock.start ||
    range.anchor.pos > firstBlock.end
  ) {
    return;
  }

  const editable = getEditableElement(editor);

  if (
    !editable ||
    !(event.target instanceof Node) ||
    !editable.contains(event.target)
  ) {
    return;
  }

  const startPoint = point(firstBlock.start, firstBlock.root);

  if (event.key === 'ArrowLeft') {
    if (
      range.anchor.pos !== startPoint.pos ||
      range.anchor.root !== startPoint.root
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    clearVerticalGoalX(titleEl, surfaceSelector);
    focusTitleFromEditor(titleEl, { mode: 'end' });

    return;
  }

  const isEmptyFirstBlock = textOf(editor, firstBlock.key).length === 0;
  const startRect = resolveCollapsedPointRect(editor, startPoint);
  const caretRect = getActiveEditorCaretRect(editor, range.anchor);

  if (!isEmptyFirstBlock) {
    if (!startRect || !caretRect) return;

    if (!isSameVisualLine(caretRect.top, startRect.top, startRect.height)) {
      return;
    }
  }

  event.preventDefault();
  event.stopPropagation();

  const fallbackX = caretRect?.left ?? startRect?.left;
  const targetX = getVerticalGoalX(titleEl, surfaceSelector) ?? fallbackX;

  if (targetX !== undefined) {
    setVerticalGoalX(titleEl, targetX, surfaceSelector);
  }

  focusTitleFromEditor(titleEl, { mode: 'vertical', targetX });
};

/**
 * Coordinates keyboard caret transitions between a document title `<textarea>`
 * and the Plate editor body, preserving horizontal visual column alignment
 * across `ArrowDown`, `ArrowUp`, `ArrowRight`, `ArrowLeft`, and `Enter`.
 */
export function useTitleEditorNavigation(
  options: TitleEditorNavigationOptions = {}
) {
  const contextEditor = useEditor();
  const editor = options.editor ?? contextEditor;
  const surfaceSelector = options.surfaceSelector ?? DEFAULT_SURFACE_SELECTOR;
  const titleSelector = options.titleSelector ?? DEFAULT_TITLE_SELECTOR;
  const { onEnterBody } = options;

  return {
    clearGoalX: (element: Element | null) => {
      clearVerticalGoalX(element, surfaceSelector);
    },
    editorProps: {
      onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>) => {
        handleEditorBoundaryKeyDown(event, editor, {
          surfaceSelector,
          titleSelector,
        });
      },
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        clearVerticalGoalX(event.currentTarget, surfaceSelector);
      },
    },
    focusEditor: (focusOptions?: {
      mode: 'start' | 'vertical';
      targetX?: number;
    }) => {
      focusEditorFromTitle(editor, focusOptions);
    },
    focusTitle: (
      titleEl: HTMLTextAreaElement,
      focusOptions?: { mode: 'end' | 'vertical'; targetX?: number }
    ) => {
      focusTitleFromEditor(titleEl, focusOptions);
    },
    titleProps: {
      onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        handleTitleBoundaryKeyDown(event, editor, {
          onEnterBody,
          surfaceSelector,
        });
      },
      onPointerDown: (event: React.PointerEvent<HTMLTextAreaElement>) => {
        clearVerticalGoalX(event.currentTarget, surfaceSelector);
      },
    },
  };
}
