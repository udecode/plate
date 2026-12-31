'use client';

import { cn } from 'cn';
import {
  type Block,
  deleteRange,
  elementOf,
  insertText,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  selectionOf,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  authoredAccept,
  authoredChange,
  authoredPropose,
  authoredReject,
} from 'platejs/authored';
import { getEditableElement, resolveDOMNode } from 'platejs/dom';
import type { PageLayoutPage } from 'platejs/pagination';
import {
  type Editor as PlateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  BOOK_3D_PERSPECTIVE_PX,
  BOOK_AUTHOR_ID,
  BOOK_CHANGE_ID,
  BOOK_DRAG_COMMIT_THRESHOLD,
  BOOK_DRAG_VELOCITY_THRESHOLD,
  BOOK_PAGE_GEOMETRY,
  type BookChapterMeta,
  type BookCoverPhase,
  type BookDocumentAsset,
  type BookFlipDirection,
  type BookPageGeometry,
  type BookPageSlice,
  type BookRewritePreset,
  type BookTurnSpec,
  buildRewriteHunk,
  buildScrubberChapterTicks,
  clamp01,
  findPageIndexForBlock,
  formatBookTransform,
  getBookTypeClass,
  nodePlainText,
  PAGE_H,
  PAGE_W,
  resolveBookSpread,
  resolvePageBlockRange,
  resolveScrubberPageIndex,
  sampleBookCover3D,
  sampleBookLeafTurn3D,
  TURN_MS,
  valueChildren,
} from '@/registry/components/editor/book-studio-model';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (
  reader: PlateEditor | Transaction,
  root?: string
): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const comparePoints = (a: Point, b: Point): number => a.pos - b.pos;

const REWRITE_CTA_CONTENT = (
  <>
    <PlateAiIcon /> Rewrite Page 1 & watch reflow
  </>
);
const FEATURED_CHAPTER_CTA_LABEL = 'Jump to Lady Catherine’s Visit (Ch. LVI)';

function BookTitlePageActions({
  loading,
  onFeaturedChapter,
  onInspectReflow,
  onRewrite,
  pending,
  reflowFollowUpLabel,
}: {
  loading: boolean;
  onFeaturedChapter?: () => void;
  onInspectReflow?: () => void;
  onRewrite?: () => void;
  pending: boolean;
  reflowFollowUpLabel?: string | null;
}) {
  const interactive = Boolean(onRewrite && onFeaturedChapter);
  const rewriteClass =
    'rounded-full bg-(--book-ink) px-4 text-(--book-paper) hover:bg-(--book-ink)/90 has-[>svg]:px-4';
  const secondaryClass =
    'rounded-full text-(--book-muted) hover:bg-(--book-ink)/8 hover:text-(--book-ink) dark:hover:bg-(--book-ink)/8';

  if (pending) return null;

  return (
    <div
      aria-hidden={!interactive || undefined}
      className="mt-10 flex flex-col items-center gap-2 font-sans"
    >
      {reflowFollowUpLabel ? (
        interactive ? (
          <Button
            className={rewriteClass}
            size="sm"
            onClick={onInspectReflow}
            onMouseDown={(event) => event.preventDefault()}
          >
            {reflowFollowUpLabel}
          </Button>
        ) : (
          <span className={cn(buttonVariants({ size: 'sm' }), rewriteClass)}>
            {reflowFollowUpLabel}
          </span>
        )
      ) : interactive ? (
        <Button
          className={rewriteClass}
          size="sm"
          onClick={onRewrite}
          onMouseDown={(event) => event.preventDefault()}
        >
          {REWRITE_CTA_CONTENT}
        </Button>
      ) : (
        <span className={cn(buttonVariants({ size: 'sm' }), rewriteClass)}>
          {REWRITE_CTA_CONTENT}
        </span>
      )}
      {interactive ? (
        <Button
          className={secondaryClass}
          disabled={loading}
          size="sm"
          variant="ghost"
          onClick={onFeaturedChapter}
        >
          {FEATURED_CHAPTER_CTA_LABEL}
        </Button>
      ) : (
        <span
          className={cn(
            buttonVariants({ size: 'sm', variant: 'ghost' }),
            secondaryClass
          )}
        >
          {FEATURED_CHAPTER_CTA_LABEL}
        </span>
      )}
    </div>
  );
}

export function decideBookRewrite(
  editor: PlateEditor,
  action: 'accept' | 'reject',
  _newBatch = true
) {
  const change = authoredChange(editor, BOOK_CHANGE_ID);

  if (!change) return;

  if (action === 'accept') {
    authoredAccept(editor, change.id);
  } else {
    authoredReject(editor, change.id);
  }
}

/** Text offset inside top-level block `blockIndex` to a document Point, clamped to its end. */
export function blockPoint(
  editor: PlateEditor,
  blockIndex: number,
  offset: number
): Point | null {
  const blk = blocksOf(editor)[blockIndex];
  if (!blk) return null;
  const clamped = Math.max(0, Math.min(offset, blk.end - blk.start));
  return point(blk.start + clamped, blk.root);
}

export function blockIndexOfPoint(editor: PlateEditor, pt: Point): number {
  const blocks = blocksOf(editor);
  const idx = blocks.findIndex(
    (blk) => pt.pos >= blk.at && pt.pos <= blk.end + 1
  );
  return idx !== -1 ? idx : 0;
}

export function proposeBookRewrite(
  editor: PlateEditor,
  blockIndex: number,
  after: string,
  reason: string
) {
  const block = valueChildren(valueOf(editor))[blockIndex];

  if (!block || !isElementNode(block)) return false;

  const hunk = buildRewriteHunk(nodeText(block), after);

  if (!hunk) return false;

  authoredPropose(
    editor,
    (tx) => {
      const blk = blocksOf(tx)[blockIndex];
      if (!blk) return;
      const fromPos = Math.min(blk.end, blk.start + hunk.start);
      const toPos = Math.min(blk.end, blk.start + hunk.end);
      if (hunk.deleteText && toPos > fromPos) {
        deleteRange(tx, span(fromPos, toPos, blk.root));
      }
      if (hunk.insertText) {
        insertText(tx, hunk.insertText, span(fromPos, fromPos, blk.root));
      }
    },
    {
      data: { authorId: BOOK_AUTHOR_ID, reason },
      id: BOOK_CHANGE_ID,
      merge: false,
    }
  );

  return true;
}

export function pickRewriteTarget(
  children: readonly unknown[],
  slice: BookPageSlice | undefined,
  preset: BookRewritePreset
) {
  const isProse = (index: number) => {
    const type = (children[index] as { type?: string } | undefined)?.type;

    return type === 'paragraph' || type === 'blockquote';
  };

  if (preset.matchHint) {
    const hint = preset.matchHint;
    const hinted = children.findIndex(
      (node, index) => isProse(index) && nodePlainText(node).includes(hint)
    );

    if (hinted !== -1) return hinted;

    return children.findIndex((_, index) => isProse(index));
  }
  if (!slice) return -1;

  const start =
    slice.startBlockIndex >= 0
      ? slice.startBlockIndex
      : slice.firstCoveringBlockIndex;
  const end =
    slice.endBlockIndex >= 0
      ? slice.endBlockIndex
      : slice.lastCoveringBlockIndex;

  if (start < 0 || end < start) return -1;

  let fallback = -1;

  for (let i = start; i <= end; i += 1) {
    if (!isProse(i)) continue;
    if (fallback < 0) fallback = i;
    if (nodePlainText(children[i]).length > 120) return i;
  }

  return fallback;
}

export function resolvePageBlockElements(
  editor: PlateEditor,
  slices: readonly BookPageSlice[],
  pageIndex: number
): HTMLElement[] {
  const topBlocks = blocksOf(editor);
  const range = resolvePageBlockRange(slices, pageIndex, topBlocks.length);

  if (!range) return [];

  const keys: NodeKey[] = [];

  for (let i = range.start; i <= range.end; i += 1) {
    const key = topBlocks[i]?.key;
    if (key) keys.push(key);
  }

  const elements: HTMLElement[] = [];

  for (const key of keys) {
    const el = resolveDOMNode(editor, key);

    if (el && el.dataset.editorNode === 'element') {
      elements.push(el);
    }
  }

  return elements;
}

export function findPageIndexForOffsetTop(
  pages: readonly PageLayoutPage[],
  offsetTop: number
): number {
  if (pages.length === 0) return 0;

  let lo = 0;
  let hi = pages.length - 1;
  let best = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cur = pages[mid];
    const next = pages[mid + 1];

    if (!cur) break;
    const boundary = next
      ? Math.min(cur.top + cur.height - 2, next.top)
      : Number.POSITIVE_INFINITY;

    if (offsetTop + 2 >= boundary) {
      lo = mid + 1;
      best = Math.min(pages.length - 1, mid + 1);
    } else if (offsetTop + 2 < cur.top) {
      hi = mid - 1;
    } else {
      return mid;
    }
  }

  return best;
}

/** Where page coordinates start on the screen, above the margin of the first page. The zoom is 0 before it is drawn. */
export const paperOf = (editable: HTMLElement) => {
  const desk = editable.closest<HTMLElement>('[data-page-desk]') ?? editable;
  const { left, top, width } = desk.getBoundingClientRect();
  return { left, top, zoom: desk.offsetWidth && width / desk.offsetWidth };
};

/** Clones only the mounted live blocks overlapping one page in O(blocks-on-page). */
export function cloneBookPage(
  editor: PlateEditor,
  editable: HTMLElement,
  pages: readonly PageLayoutPage[],
  slices: readonly BookPageSlice[],
  pageIndex: number
) {
  const page = pages[pageIndex];
  const nextPage = pages[pageIndex + 1];
  const clones: HTMLElement[] = [];

  if (!page) return clones;

  const minTop = page.top - 2;
  const maxTop = nextPage
    ? Math.min(page.top + page.height - 2, nextPage.top - 2)
    : page.top + page.height - 2;

  const blocks = resolvePageBlockElements(editor, slices, pageIndex);

  if (blocks.length === 0) return clones;

  const { left, top, zoom } = paperOf(editable);

  for (const child of blocks) {
    const rect = zoom ? child.getBoundingClientRect() : null;
    const exactTop = rect ? (rect.top - top) / zoom : child.offsetTop;
    const exactHeight = rect ? rect.height / zoom : child.offsetHeight;

    if (exactTop >= maxTop) continue;
    if (exactTop + exactHeight <= minTop) continue;

    const exactLeft = rect ? (rect.left - left) / zoom : child.offsetLeft;
    const exactWidth = rect ? rect.width / zoom : child.offsetWidth;
    const clone = child.cloneNode(true) as HTMLElement;

    clone.removeAttribute('contenteditable');
    Object.assign(clone.style, {
      left: `${exactLeft}px`,
      margin: '0',
      position: 'absolute',
      top: `${exactTop - page.top}px`,
      transform: 'none',
      width: `${exactWidth}px`,
    });
    clones.push(clone);
  }

  return clones;
}

export function blockCharOffset(
  editor: PlateEditor,
  blockIndex: number,
  pt: Point
): number {
  const blk = blocksOf(editor)[blockIndex];
  if (!blk) return 0;
  return Math.max(0, Math.min(pt.pos - blk.start, blk.end - blk.start));
}

const isZeroWidthTextNode = (node: Text): boolean =>
  Boolean(
    node.parentElement?.closest(
      '[data-editor-zero-width], [data-editor-fragment-break="true"], [data-editor-break-hyphen="true"]'
    )
  );

const visibleTextLength = (text: string): number => {
  let count = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 0xfe_ff) count += 1;
  }

  return count;
};

const visibleIndexToDomOffset = (text: string, visibleIdx: number): number => {
  if (visibleIdx <= 0) return 0;
  let seen = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 0xfe_ff) {
      seen += 1;
      if (seen === visibleIdx) return i + 1;
    }
  }

  return text.length;
};

export function createBlockDomRange(
  blockEl: HTMLElement,
  startChar: number,
  endChar: number
): globalThis.Range | null {
  const walker = blockEl.ownerDocument.createTreeWalker(
    blockEl,
    NodeFilter.SHOW_TEXT
  );
  let consumed = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  let lastTextNode: Text | null = null;
  let current = walker.nextNode() as Text | null;

  while (current) {
    if (isZeroWidthTextNode(current)) {
      current = walker.nextNode() as Text | null;
      continue;
    }
    lastTextNode = current;
    const len = visibleTextLength(current.data);
    const nextConsumed = consumed + len;

    if (!startNode && startChar <= nextConsumed) {
      startNode = current;
      startOffset = visibleIndexToDomOffset(
        current.data,
        Math.max(0, startChar - consumed)
      );
    }
    if (endChar <= nextConsumed) {
      endNode = current;
      endOffset = visibleIndexToDomOffset(
        current.data,
        Math.max(0, endChar - consumed)
      );
      break;
    }
    consumed = nextConsumed;
    current = walker.nextNode() as Text | null;
  }

  if (!startNode) return null;
  if (!endNode) {
    const fallback = lastTextNode ?? startNode;

    endNode = fallback;
    endOffset = fallback.data.length;
  }
  const range = blockEl.ownerDocument.createRange();

  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);

  return range;
}

export function expandWordOffsets(
  text: string,
  offset: number
): [number, number] {
  if (text.length === 0) return [0, 0];
  const clamped = Math.min(Math.max(0, offset), text.length - 1);
  const isWord = (ch: string) => /[\p{L}\p{N}_’']/u.test(ch);

  if (!isWord(text[clamped] ?? '')) {
    return [clamped, Math.min(text.length, clamped + 1)];
  }
  let start = clamped;
  let end = clamped + 1;

  while (start > 0 && isWord(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && isWord(text[end] ?? '')) end += 1;

  return [start, end];
}

export function caretDomPositionFromPoint(
  doc: Document,
  x: number,
  y: number
): { node: Node; offset: number } | null {
  const caretPosFn = Reflect.get(doc, 'caretPositionFromPoint') as
    | ((px: number, py: number) => { offset: number; offsetNode: Node } | null)
    | undefined;

  if (typeof caretPosFn === 'function') {
    const pos = caretPosFn.call(doc, x, y);

    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  const caretRangeFn = Reflect.get(doc, 'caretRangeFromPoint') as
    | ((px: number, py: number) => globalThis.Range | null)
    | undefined;

  if (typeof caretRangeFn === 'function') {
    const range = caretRangeFn.call(doc, x, y);

    if (range) return { node: range.startContainer, offset: range.startOffset };
  }

  return null;
}

/** Maps any viewport coordinate inside a live or mirrored page to an exact Plate Point in O(blocks-on-page). */
export function resolvePointInBlocks(
  editor: PlateEditor,
  doc: Document,
  candidateBlocks: readonly HTMLElement[],
  clientX: number,
  clientY: number,
  visibleBounds?: DOMRect
): Point | null {
  const blocks = visibleBounds
    ? candidateBlocks.filter((child) => {
        const rect = child.getBoundingClientRect();

        return (
          rect.bottom > visibleBounds.top + 2 &&
          rect.top < visibleBounds.bottom - 2
        );
      })
    : candidateBlocks;

  const firstBlock = blocks[0];

  if (!firstBlock) return null;

  let bestBlock = firstBlock;
  let bestRect = bestBlock.getBoundingClientRect();
  let bestDist = Number.POSITIVE_INFINITY;

  for (const block of blocks) {
    const rect = block.getBoundingClientRect();
    const dist =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;

    if (dist < bestDist) {
      bestDist = dist;
      bestBlock = block;
      bestRect = rect;
      if (dist === 0) break;
    }
  }

  const nodeKey = bestBlock.dataset.editorNodeKey;
  const blockIndex = nodeKey
    ? blocksOf(editor).findIndex((blk) => blk.key === nodeKey)
    : -1;

  if (blockIndex < 0) return null;

  const modelBlock = valueChildren(valueOf(editor))[blockIndex];

  if (!modelBlock || !isElementNode(modelBlock)) return null;

  const plainText = nodeText(modelBlock);

  if (clientY < bestRect.top - 4 && bestBlock === blocks[0]) {
    return blockPoint(editor, blockIndex, 0);
  }
  if (clientY > bestRect.bottom + 4 && bestBlock === blocks.at(-1)) {
    return blockPoint(editor, blockIndex, plainText.length);
  }

  const clampedX = Math.min(
    Math.max(clientX, bestRect.left + 1),
    Math.max(bestRect.left + 1, bestRect.right - 1)
  );
  const clampedY = Math.min(
    Math.max(clientY, bestRect.top + 2),
    Math.max(bestRect.top + 2, bestRect.bottom - 2)
  );
  const pos = caretDomPositionFromPoint(doc, clampedX, clampedY);

  let charOffset = 0;

  if (pos && bestBlock.contains(pos.node)) {
    const walker = doc.createTreeWalker(bestBlock, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode() as Text | null;
    let found = false;

    while (current) {
      if (isZeroWidthTextNode(current)) {
        if (current === pos.node) {
          found = true;
          break;
        }
        current = walker.nextNode() as Text | null;
        continue;
      }
      if (current === pos.node) {
        charOffset += visibleTextLength(
          current.data.slice(0, Math.min(pos.offset, current.data.length))
        );
        found = true;
        break;
      }
      charOffset += visibleTextLength(current.data);
      current = walker.nextNode() as Text | null;
    }

    if (!found && pos.node instanceof globalThis.Element) {
      const before = doc.createRange();

      before.selectNodeContents(bestBlock);
      before.setEnd(pos.node, pos.offset);
      charOffset = visibleTextLength(before.toString());
    }
  } else if (clientX >= bestRect.right - 2) {
    charOffset = plainText.length;
  }

  return blockPoint(editor, blockIndex, charOffset);
}

type PageSlot = 'left' | 'right' | 'single';
export type RenderFace = (
  pageIndex: number | null,
  slot: PageSlot,
  interactive?: boolean
) => React.ReactNode;

export type MirrorSelectionRect = {
  height: number;
  left: number;
  top: number;
  width: number;
};

const mergeSelectionRects = (
  rects: readonly MirrorSelectionRect[]
): MirrorSelectionRect[] => {
  if (rects.length <= 1) return [...rects];

  const sorted = [...rects].sort(
    (a, b) => a.top - b.top || a.left - b.left || b.width - a.width
  );
  const lines: MirrorSelectionRect[][] = [];

  for (const rect of sorted) {
    const rectBottom = rect.top + rect.height;
    let placed = false;

    for (const line of lines) {
      const sample = line[0];
      const sampleBottom = sample.top + sample.height;
      const overlapY =
        Math.min(rectBottom, sampleBottom) - Math.max(rect.top, sample.top);

      if (overlapY > Math.min(rect.height, sample.height) * 0.5) {
        line.push(rect);
        placed = true;
        break;
      }
    }

    if (!placed) {
      lines.push([rect]);
    }
  }

  const merged: MirrorSelectionRect[] = [];

  for (const line of lines) {
    line.sort((a, b) => a.left - b.left || b.width - a.width);

    for (const rect of line) {
      const prev = merged.at(-1);
      const prevOnSameLine =
        prev !== undefined &&
        Math.min(prev.top + prev.height, rect.top + rect.height) -
          Math.max(prev.top, rect.top) >
          Math.min(prev.height, rect.height) * 0.5;

      if (prev && prevOnSameLine) {
        const prevRight = prev.left + prev.width;
        const rectRight = rect.left + rect.width;
        const overlapsX = rect.left < prevRight - 0.5;
        const touchesSameBand =
          rect.left <= prevRight + 1 &&
          Math.abs(rect.top - prev.top) <= 2 &&
          Math.abs(rect.top + rect.height - (prev.top + prev.height)) <= 2;

        if (overlapsX || touchesSameBand) {
          const top = Math.min(prev.top, rect.top);
          const bottom = Math.max(
            prev.top + prev.height,
            rect.top + rect.height
          );
          const left = Math.min(prev.left, rect.left);
          const right = Math.max(prevRight, rectRight);

          prev.left = left;
          prev.top = top;
          prev.width = right - left;
          prev.height = bottom - top;
          continue;
        }
      }

      merged.push({ ...rect });
    }
  }

  return merged;
};

function MirrorSelectionHighlight({
  editorFocused,
  hostRef,
  measureRef,
  pageIndex,
  scale,
  slice,
  version,
}: {
  editorFocused: boolean;
  hostRef: React.RefObject<HTMLDivElement | null>;
  measureRef: React.RefObject<(() => void) | null>;
  pageIndex: number;
  scale: number;
  slice: BookPageSlice | undefined;
  version: number;
}) {
  const editor = useEditor();
  const selection = useEditorSelector((current) => selectionOf(current));
  const [rects, setRects] = React.useState<
    ReadonlyArray<{ height: number; left: number; top: number; width: number }>
  >([]);

  const computeRects = React.useEffectEvent(() => {
    const host = hostRef.current;
    const selRange = rangeOf(selection);

    if (
      !host ||
      !editorFocused ||
      !selRange ||
      comparePoints(selRange.anchor, selRange.focus) === 0
    ) {
      setRects((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const forward = comparePoints(selRange.anchor, selRange.focus) <= 0;
    const startPt = forward ? selRange.anchor : selRange.focus;
    const endPt = forward ? selRange.focus : selRange.anchor;
    const startBlock = blockIndexOfPoint(editor, startPt);
    const endBlock = blockIndexOfPoint(editor, endPt);
    const topBlocks = blocksOf(editor);
    const topIndexByKey = new Map(
      topBlocks.map((blk, blockIdx) => [blk.key, blockIdx])
    );
    const children = valueChildren(valueOf(editor));
    const hostRect = host.getBoundingClientRect();
    const invScale = scale > 0 ? 1 / scale : 1;
    const next: Array<{
      height: number;
      left: number;
      top: number;
      width: number;
    }> = [];

    for (const child of Array.from(host.children)) {
      if (
        !(child instanceof HTMLElement) ||
        child.dataset.editorNode !== 'element'
      ) {
        continue;
      }
      const nodeKey = child.dataset.editorNodeKey as NodeKey | undefined;
      const idx = nodeKey ? topIndexByKey.get(nodeKey) : undefined;

      if (typeof idx !== 'number' || idx < startBlock || idx > endBlock) {
        continue;
      }
      const modelBlock = children[idx];

      if (!modelBlock || !isElementNode(modelBlock)) continue;
      const plainLen = nodeText(modelBlock).length;
      const fromChar =
        idx === startBlock ? blockCharOffset(editor, idx, startPt) : 0;
      const toChar =
        idx === endBlock ? blockCharOffset(editor, idx, endPt) : plainLen;

      if (toChar <= fromChar) continue;
      const domRange = createBlockDomRange(child, fromChar, toChar);

      if (!domRange) continue;
      for (const rect of Array.from(domRange.getClientRects())) {
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        next.push({
          height: rect.height * invScale,
          left: (rect.left - hostRect.left) * invScale,
          top: (rect.top - hostRect.top) * invScale,
          width: rect.width * invScale,
        });
      }
    }

    setRects(mergeSelectionRects(next));
  });

  React.useLayoutEffect(() => {
    measureRef.current = computeRects;
    computeRects();

    return () => {
      if (measureRef.current === computeRects) measureRef.current = null;
    };
  }, [editorFocused, measureRef, pageIndex, scale, selection, slice, version]);

  if (rects.length === 0) return null;

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-[1]"
      data-slot="book-mirror-selection"
    >
      {rects.map((rect, index) => (
        <span
          className="absolute rounded-[1px] bg-(--book-accent)/22"
          key={index}
          style={{
            height: rect.height,
            left: rect.left,
            top: rect.top,
            width: rect.width,
          }}
        />
      ))}
    </div>
  );
}

export function PageMirror({
  compact = false,
  diffClassName,
  editorFocused = false,
  interactive = false,
  margins = BOOK_PAGE_GEOMETRY.margins,
  pageIndex,
  pages,
  scale = 1,
  slices,
  version,
}: {
  compact?: boolean;
  diffClassName?: string;
  editorFocused?: boolean;
  interactive?: boolean;
  margins?: BookPageGeometry['margins'];
  pageIndex: number;
  pages: readonly PageLayoutPage[];
  scale?: number;
  slices: readonly BookPageSlice[];
  version: number;
}) {
  const editor = useEditor();
  const ref = React.useRef<HTMLDivElement>(null);
  const measureSelectionRef = React.useRef<(() => void) | null>(null);
  const slice = slices[pageIndex];

  React.useLayoutEffect(() => {
    const host = ref.current;
    const editable = getEditableElement(editor);

    if (!host) return;
    host.replaceChildren(
      ...(editable && slice
        ? cloneBookPage(editor, editable, pages, slices, pageIndex)
        : [])
    );
    measureSelectionRef.current?.();
  }, [editor, pageIndex, pages, slice, slices, version]);

  return (
    <>
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 select-none',
          getBookTypeClass(compact),
          diffClassName
        )}
        data-book-mirror-host={interactive ? 'true' : undefined}
        ref={ref}
        style={{
          clipPath: `inset(${margins.top}px 0 ${margins.bottom}px 0)`,
        }}
        tabIndex={-1}
      />
      {interactive && (
        <MirrorSelectionHighlight
          editorFocused={editorFocused}
          hostRef={ref}
          measureRef={measureSelectionRef}
          pageIndex={pageIndex}
          scale={scale}
          slice={slice}
          version={version}
        />
      )}
    </>
  );
}

export function RunningHead({
  chapterTitle,
  hidden,
  pageIndex,
}: {
  chapterTitle: string;
  hidden: boolean;
  pageIndex: number;
}) {
  const verso = pageIndex % 2 === 1;

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 flex h-(--book-band-h,44px) items-start bg-(--book-paper) px-(--book-pad-x,36px) pt-(--book-head-pt,20px) text-[9.5px] tracking-[0.28em] text-(--book-muted) uppercase [font-family:var(--book-serif)]',
        verso ? 'justify-start' : 'justify-end'
      )}
    >
      {hidden ? null : verso ? 'Jane Austen' : chapterTitle}
    </div>
  );
}

export function SpineShade({ pageIndex }: { pageIndex: number }) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-y-0 w-14',
        pageIndex % 2 === 1
          ? 'right-0 bg-linear-to-l from-black/[0.07] to-transparent'
          : 'left-0 bg-linear-to-r from-black/[0.06] to-transparent'
      )}
    />
  );
}

export function Bookplate({
  asset,
  loading,
  onFeaturedChapter,
  onInspectReflow,
  onRewrite,
  pending = false,
  reflowFollowUpLabel = null,
  totalWords,
}: {
  asset: BookDocumentAsset;
  loading: boolean;
  onFeaturedChapter?: () => void;
  onInspectReflow?: () => void;
  onRewrite?: () => void;
  pending?: boolean;
  reflowFollowUpLabel?: string | null;
  totalWords?: number;
}) {
  const displayWords = totalWords ?? asset.totalWords;

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-start bg-(--book-paper) px-12 pt-[198px] text-center [font-family:var(--book-serif)] text-(--book-ink)">
      <SpineShade pageIndex={1} />
      <p className="text-[10px] tracking-[0.36em] text-(--book-muted) uppercase">
        Jane Austen · 1813
      </p>
      <h1 className="mt-5 text-[38px] leading-[1.1] font-normal tracking-tight italic">
        {asset.title}
      </h1>
      <div className="my-6 flex items-center gap-2 text-(--book-accent)">
        <span className="h-px w-10 bg-current opacity-60" />
        <span className="size-1 rotate-45 bg-current" />
        <span className="h-px w-10 bg-current opacity-60" />
      </div>
      <p className="text-[13px] text-(--book-muted) tabular-nums">
        {loading
          ? 'Opening the full edition…'
          : `${asset.chapters.length} Chapters · ${displayWords.toLocaleString('en-US')} Words`}
      </p>
      <p className="mt-2 text-[9.5px] tracking-[0.26em] text-(--book-muted) uppercase">
        Public Domain · Live Plate Document
      </p>
      <BookTitlePageActions
        loading={loading}
        onFeaturedChapter={onFeaturedChapter}
        onInspectReflow={onInspectReflow}
        onRewrite={onRewrite}
        pending={pending}
        reflowFollowUpLabel={reflowFollowUpLabel}
      />
    </div>
  );
}

export type TurnSpec = BookTurnSpec;

function useSettleAnimation(
  initial: number,
  onSettle: (committed: boolean) => void,
  onFrame: (progress: number) => void
) {
  const progressRef = React.useRef(initial);
  const frameRef = React.useRef(0);
  const settleRef = React.useRef(onSettle);
  const frameCbRef = React.useRef(onFrame);

  React.useLayoutEffect(() => {
    settleRef.current = onSettle;
    frameCbRef.current = onFrame;
  });

  const cancel = () => {
    cancelAnimationFrame(frameRef.current);
  };
  const set = (value: number) => {
    progressRef.current = value;
    frameCbRef.current(value);
  };
  const animateTo = (target: 0 | 1) => {
    cancelAnimationFrame(frameRef.current);
    const from = progressRef.current;
    const start = performance.now();
    const duration = Math.max(140, TURN_MS * Math.abs(target - from));
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / duration);

      set(from + (target - from) * (1 - (1 - k) ** 3));
      if (k < 1) frameRef.current = requestAnimationFrame(tick);
      else settleRef.current(target === 1);
    };

    frameRef.current = requestAnimationFrame(tick);
  };

  React.useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return { animateTo, cancel, progressRef, set };
}

/** Tracks one pointer drag and releases into a commit-or-snap-back animation. */
function trackDrag(
  pointerId: number,
  toProgress: (clientX: number) => number,
  onProgress: (value: number) => void,
  onRelease: (commit: boolean) => void,
  readProgress: () => number
) {
  let lastX = Number.NaN;
  let lastTime = performance.now();
  let velocity = 0;
  let moved = false;
  const startProgress = readProgress();

  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const now = performance.now();
    const value = toProgress(event.clientX);

    if (!Number.isNaN(lastX)) {
      velocity =
        (toProgress(event.clientX) - toProgress(lastX)) *
        (PAGE_W / Math.max(1, now - lastTime));
    }
    if (Math.abs(value - startProgress) > 0.01) moved = true;
    lastX = event.clientX;
    lastTime = now;
    onProgress(value);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    const value = readProgress();
    const forward = startProgress < 0.5;
    const freshVelocity = performance.now() - lastTime <= 120 ? velocity : 0;

    if (!moved) {
      onRelease(forward);
    } else if (forward) {
      onRelease(
        value > BOOK_DRAG_COMMIT_THRESHOLD ||
          freshVelocity > BOOK_DRAG_VELOCITY_THRESHOLD
      );
    } else {
      onRelease(
        value > 1 - BOOK_DRAG_COMMIT_THRESHOLD &&
          freshVelocity > -BOOK_DRAG_VELOCITY_THRESHOLD
      );
    }
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    onRelease(startProgress >= 0.5);
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', onCancel);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', onCancel);

  return cleanup;
}

export function TurnLayer({
  onDisplayPageChange,
  onSettle,
  pageCount,
  pageHeight = PAGE_H,
  pageWidth = PAGE_W,
  renderFace,
  scale,
  spread,
  turn,
}: {
  onDisplayPageChange?: (pageIndex: number) => void;
  onSettle: (committed: boolean) => void;
  pageCount: number;
  pageHeight?: number;
  pageWidth?: number;
  renderFace: RenderFace;
  scale: number;
  spread: boolean;
  turn: TurnSpec;
}) {
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const leafRef = React.useRef<HTMLDivElement>(null);
  const frontShadeRef = React.useRef<HTMLDivElement>(null);
  const glintRef = React.useRef<HTMLDivElement>(null);
  const backHighlightRef = React.useRef<HTMLDivElement>(null);
  const reportedPageRef = React.useRef(turn.drag ? turn.from : turn.to);
  const displayPageCbRef = React.useRef(onDisplayPageChange);

  React.useLayoutEffect(() => {
    displayPageCbRef.current = onDisplayPageChange;
  });

  const reportDisplayPage = (pageIndex: number) => {
    if (reportedPageRef.current === pageIndex) return;
    reportedPageRef.current = pageIndex;
    displayPageCbRef.current?.(pageIndex);
  };

  const next = turn.direction === 'next';
  const leafLeft = spread && next ? pageWidth : 0;
  const poseDirection = spread ? turn.direction : 'next';

  const applyPose = (value: number) => {
    const pose = sampleBookLeafTurn3D(
      spread || next ? value : 1 - value,
      poseDirection
    );
    const { origin } = pose;
    const shadowWidth = (pageWidth * pose.castShadowWidthPct) / 100;

    if (castShadowRef.current) {
      castShadowRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${pose.castShadowOpacity}), transparent)`;
      castShadowRef.current.style.left = `${origin === 'left' ? leafLeft : pageWidth - shadowWidth}px`;
      castShadowRef.current.style.width = `${shadowWidth}px`;
    }
    if (leafRef.current) {
      leafRef.current.style.transform = `translateZ(${pose.liftZPx}px) rotateY(${pose.rotateYDeg}deg)`;
    }
    if (frontShadeRef.current) {
      frontShadeRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${pose.frontShade}), rgb(0 0 0 / ${pose.frontShade * 0.25}))`;
    }
    if (glintRef.current) {
      glintRef.current.style.opacity = String(pose.edgeGlintOpacity);
    }
    if (backHighlightRef.current) {
      backHighlightRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${pose.backHighlight}), transparent 65%)`;
    }
  };

  const { animateTo, progressRef, set } = useSettleAnimation(
    0,
    onSettle,
    applyPose
  );
  const start = React.useEffectEvent(() => {
    applyPose(0);
    if (!turn.drag) {
      animateTo(1);

      return undefined;
    }

    const { pointerId, startX } = turn.drag;
    const dragSpan = pageWidth * scale * (spread ? 1.6 : 1.1);
    const sign = turn.direction === 'next' ? -1 : 1;

    return trackDrag(
      pointerId,
      (clientX) => clamp01(((clientX - startX) * sign) / dragSpan),
      (value) => {
        set(value);
        reportDisplayPage(value >= 0.5 ? turn.to : turn.from);
      },
      (commit) => {
        reportDisplayPage(commit ? turn.to : turn.from);
        animateTo(commit ? 1 : 0);
      },
      () => progressRef.current
    );
  });

  React.useEffect(() => start(), []);

  const from = resolveBookSpread(turn.from, pageCount);
  const to = resolveBookSpread(turn.to, pageCount);
  const initialPose = sampleBookLeafTurn3D(
    spread || next ? 0 : 1,
    poseDirection
  );
  const { origin } = initialPose;
  const initialShadowWidth = (pageWidth * initialPose.castShadowWidthPct) / 100;

  let underlay: React.ReactNode;
  let front: React.ReactNode;
  let back: React.ReactNode;

  if (spread) {
    underlay = (
      <>
        <div className="absolute inset-y-0 left-0 w-1/2">
          {renderFace(next ? from.leftPageIndex : to.leftPageIndex, 'left')}
        </div>
        <div className="absolute inset-y-0 right-0 w-1/2">
          {renderFace(next ? to.rightPageIndex : from.rightPageIndex, 'right')}
        </div>
      </>
    );
    front = renderFace(
      next ? from.rightPageIndex : from.leftPageIndex,
      next ? 'right' : 'left'
    );
    back = renderFace(
      next ? to.leftPageIndex : to.rightPageIndex,
      next ? 'left' : 'right'
    );
  } else {
    underlay = renderFace(next ? turn.to : turn.from, 'single');
    front = renderFace(next ? turn.from : turn.to, 'single');
    back = (
      <div className="absolute inset-0 bg-(--book-paper)">
        <div className="absolute inset-0 -scale-x-100 opacity-[0.06]">
          {front}
        </div>
      </div>
    );
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 print:hidden"
      data-slot="book-turn"
      style={{ perspective: `${BOOK_3D_PERSPECTIVE_PX}px` }}
    >
      {underlay}
      <div
        className="absolute inset-y-0"
        ref={castShadowRef}
        style={{
          background: `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${initialPose.castShadowOpacity}), transparent)`,
          left: origin === 'left' ? leafLeft : pageWidth - initialShadowWidth,
          width: initialShadowWidth,
        }}
      />
      <div
        className="absolute top-0 transform-3d"
        ref={leafRef}
        style={{
          height: pageHeight,
          left: leafLeft,
          transform: `translateZ(${initialPose.liftZPx}px) rotateY(${initialPose.rotateYDeg}deg)`,
          transformOrigin: origin === 'left' ? '0 50%' : '100% 50%',
          width: pageWidth,
        }}
      >
        <div className="absolute inset-0 overflow-hidden backface-hidden">
          {front}
          <div
            className="absolute inset-0"
            ref={frontShadeRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${initialPose.frontShade}), rgb(0 0 0 / ${initialPose.frontShade * 0.25}))`,
            }}
          />
          <div
            className={cn(
              'absolute inset-y-0 w-px bg-white',
              origin === 'left' ? 'right-0' : 'left-0'
            )}
            ref={glintRef}
            style={{ opacity: initialPose.edgeGlintOpacity }}
          />
        </div>
        <div className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden backface-hidden">
          {back}
          <div
            className="absolute inset-0"
            ref={backHighlightRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${initialPose.backHighlight}), transparent 65%)`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

type CoverMode = BookCoverPhase;

export function CoverLayer({
  asset,
  bookRef,
  drag = null,
  loading = false,
  mode,
  onOpenStart,
  onSettle,
  pageWidth = PAGE_W,
  pending = false,
  reflowFollowUpLabel = null,
  scale,
  spread,
  totalWords,
}: {
  asset: BookDocumentAsset;
  bookRef: React.RefObject<HTMLDivElement | null>;
  drag?: TurnSpec['drag'];
  loading?: boolean;
  mode: CoverMode;
  onOpenStart?: () => void;
  onSettle: (open: boolean) => void;
  pageWidth?: number;
  pending?: boolean;
  reflowFollowUpLabel?: string | null;
  scale: number;
  spread: boolean;
  totalWords?: number;
}) {
  const initialProgress = mode === 'closing' ? 1 : 0;
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const coverBtnRef = React.useRef<HTMLButtonElement>(null);
  const sheenRef = React.useRef<HTMLSpanElement>(null);
  const tiltRef = React.useRef({ x: 0, y: 0 });
  const draggingRef = React.useRef(Boolean(drag));
  const dragCleanup = React.useRef<(() => void) | null>(null);

  const applyCoverPose = (value: number) => {
    const pose = sampleBookCover3D(value);
    const resting = mode === 'closed' && value === 0 && !draggingRef.current;
    const tilt = resting ? tiltRef.current : { x: 0, y: 0 };

    if (bookRef.current) {
      bookRef.current.style.transform = formatBookTransform(
        scale,
        spread ? `${(-pageWidth / 2) * (1 - value)}px` : '0px'
      );
    }
    if (castShadowRef.current) {
      castShadowRef.current.style.opacity = String(pose.castShadowOpacity);
      castShadowRef.current.style.transform = `scaleX(${pose.castShadowReachPct / 100})`;
    }
    if (coverBtnRef.current) {
      coverBtnRef.current.style.transform = `rotateY(${pose.rotateYDeg + tilt.y}deg) rotateX(${tilt.x}deg)`;
    }
    if (sheenRef.current) {
      sheenRef.current.style.opacity = String(pose.sheenOpacity);
      sheenRef.current.style.transform = `translateX(${pose.sheenXPercent * 1.5}%)`;
    }
  };

  const { animateTo, cancel, progressRef, set } = useSettleAnimation(
    initialProgress,
    onSettle,
    applyCoverPose
  );
  const start = React.useEffectEvent(() => {
    applyCoverPose(initialProgress);
    if (mode === 'opening') animateTo(1);
    if (mode === 'closing') {
      if (drag) {
        const { pointerId, startX } = drag;

        draggingRef.current = true;
        dragCleanup.current = trackDrag(
          pointerId,
          (clientX) =>
            clamp01(1 - (clientX - startX) / (pageWidth * scale * 1.3)),
          set,
          (keepOpen) => {
            draggingRef.current = false;
            animateTo(keepOpen ? 1 : 0);
          },
          () => progressRef.current
        );
      } else {
        animateTo(0);
      }
    }

    return () => dragCleanup.current?.();
  });

  React.useEffect(() => start(), []);

  const initialPose = sampleBookCover3D(initialProgress);

  return (
    <div
      className="pointer-events-auto absolute inset-y-0 z-40 print:hidden"
      data-slot="book-cover"
      style={{
        left: spread ? pageWidth : 0,
        perspective: `${BOOK_3D_PERSPECTIVE_PX}px`,
        width: pageWidth,
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 origin-left bg-linear-to-r from-black to-transparent"
        ref={castShadowRef}
        style={{
          opacity: initialPose.castShadowOpacity,
          transform: `scaleX(${initialPose.castShadowReachPct / 100})`,
        }}
      />
      <button
        aria-label="Open the book"
        className="absolute inset-0 cursor-grab touch-none outline-none transform-3d focus-visible:ring-2 focus-visible:ring-[#c9a85c] active:cursor-grabbing"
        ref={coverBtnRef}
        style={{
          transform: `rotateY(${initialPose.rotateYDeg}deg) rotateX(0deg)`,
          transformOrigin: '0 50%',
        }}
        type="button"
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'ArrowRight' ||
            event.key === 'PageDown' ||
            event.key === 'j'
          ) {
            event.preventDefault();
            onOpenStart?.();
            animateTo(1);
          }
        }}
        onPointerDown={(event) => {
          if (mode !== 'closed' || event.button !== 0) return;
          event.preventDefault();
          dragCleanup.current?.();
          cancel();
          draggingRef.current = true;
          tiltRef.current = { x: 0, y: 0 };
          onOpenStart?.();
          const startX = event.clientX;

          dragCleanup.current = trackDrag(
            event.pointerId,
            (clientX) =>
              clamp01((startX - clientX) / (pageWidth * scale * 1.3)),
            set,
            (commit) => {
              draggingRef.current = false;
              animateTo(commit ? 1 : 0);
            },
            () => progressRef.current
          );
        }}
        onPointerLeave={() => {
          if (draggingRef.current) return;
          tiltRef.current = { x: 0, y: 0 };
          applyCoverPose(progressRef.current);
        }}
        onPointerMove={(event) => {
          if (
            mode !== 'closed' ||
            draggingRef.current ||
            progressRef.current !== 0
          ) {
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();

          tiltRef.current = {
            x: ((event.clientY - rect.top) / rect.height - 0.5) * -5,
            y: ((event.clientX - rect.left) / rect.width - 0.5) * 6,
          };
          applyCoverPose(0);
        }}
      >
        <span className="absolute -inset-y-1.5 -right-1.5 left-0 flex flex-col items-center justify-center overflow-hidden rounded-e-[5px] bg-[#1c2e2a] bg-[repeating-linear-gradient(0deg,rgb(255_255_255/0.025)_0_1px,transparent_1px_3px),repeating-linear-gradient(90deg,rgb(0_0_0/0.08)_0_1px,transparent_1px_3px)] [font-family:var(--book-serif)] text-[#d8bd7a] shadow-[inset_6px_0_10px_rgb(0_0_0/0.35),0_18px_40px_rgb(0_0_0/0.35)] backface-hidden">
          <span className="absolute inset-5 rounded-[3px] border border-[#c9a85c]/60" />
          <span className="absolute inset-7 rounded-[2px] border border-[#c9a85c]/30" />
          <span className="text-xs tracking-[0.5em] uppercase opacity-80">
            A Novel
          </span>
          <span className="mt-6 text-center text-[34px] leading-[1.15] tracking-[0.12em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55),0_-1px_0_rgb(255_255_255/0.08)]">
            Pride
            <br />
            <span className="text-[16px] tracking-[0.4em]">and</span>
            <br />
            Prejudice
          </span>
          <span className="my-7 h-px w-16 bg-[#c9a85c]/70" />
          <span className="text-[12px] tracking-[0.42em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55)]">
            Jane Austen
          </span>
          <span
            className="pointer-events-none absolute inset-y-0 left-0 w-2/3 bg-linear-to-r from-transparent via-white to-transparent mix-blend-soft-light"
            ref={sheenRef}
            style={{
              opacity: initialPose.sheenOpacity,
              transform: `translateX(${initialPose.sheenXPercent * 1.5}%)`,
            }}
          />
          <span className="absolute inset-y-0 left-0 w-3 bg-linear-to-r from-black/40 to-transparent" />
        </span>
        <span className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden shadow-[0_14px_30px_-14px_rgb(0_0_0/0.36),0_2px_6px_rgb(0_0_0/0.1)] backface-hidden">
          {spread ? (
            <Bookplate
              asset={asset}
              loading={loading}
              pending={pending}
              reflowFollowUpLabel={reflowFollowUpLabel}
              totalWords={totalWords}
            />
          ) : (
            <span className="absolute inset-0 bg-(--book-paper)" />
          )}
        </span>
      </button>
    </div>
  );
}

export function PageStack({
  activePage,
  disabled = false,
  layers,
  onScrub,
  pageCount,
  side,
  width,
}: {
  activePage: number;
  disabled?: boolean;
  layers: number;
  onScrub: (delta: number) => void;
  pageCount: number;
  side: 'left' | 'right';
  width: number;
}) {
  const [delta, setDelta] = React.useState<number | null>(null);
  const minDelta = -activePage;
  const maxDelta = Math.max(0, pageCount - 1 - activePage);
  const clampDelta = (raw: number) =>
    Math.min(maxDelta, Math.max(minDelta, raw));

  const visibleLayers = Math.max(1, Math.min(layers, Math.floor(width / 2)));

  return (
    <div
      aria-hidden
      className={cn(
        'absolute top-1 bottom-1 flex touch-none overflow-hidden bg-(--book-paper) shadow-[0_6px_14px_rgb(0_0_0/0.14)] print:hidden',
        disabled
          ? 'pointer-events-none'
          : 'pointer-events-auto cursor-ns-resize',
        side === 'left' ? 'rounded-s-[3px]' : 'rounded-e-[3px]'
      )}
      data-book-stack={side}
      style={{
        ...(side === 'left' ? { right: '100%' } : { left: '100%' }),
        width,
      }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        const { pointerId } = event;
        const target = event.currentTarget;

        target.setPointerCapture(pointerId);
        const startY = event.clientY;

        setDelta(0);
        const move = (moveEvent: PointerEvent) => {
          if (moveEvent.pointerId !== pointerId) return;
          setDelta(clampDelta(Math.round((moveEvent.clientY - startY) / 3)));
        };
        const cleanup = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', cancel);
          target.removeEventListener('lostpointercapture', cancel);
          setDelta(null);
        };
        const cancel = (cancelEvent: PointerEvent) => {
          if (cancelEvent.pointerId !== pointerId) return;
          cleanup();
        };
        const up = (upEvent: PointerEvent) => {
          if (upEvent.pointerId !== pointerId) return;
          const amount = clampDelta(Math.round((upEvent.clientY - startY) / 3));

          cleanup();
          if (amount !== 0) onScrub(amount);
        };

        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', cancel);
        target.addEventListener('lostpointercapture', cancel);
      }}
    >
      {Array.from({ length: visibleLayers }, (_, idx) => (
        <span
          className={cn(
            'h-full flex-1 bg-(--book-paper)',
            side === 'left'
              ? 'border-s border-(--book-edge)'
              : 'border-e border-(--book-edge)'
          )}
          key={idx}
        />
      ))}
      {delta !== null && delta !== 0 && (
        <span className="absolute top-1/2 left-1/2 -translate-1/2 rounded-full bg-foreground px-2 py-0.5 font-sans text-[11px] whitespace-nowrap text-background tabular-nums">
          {`${delta > 0 ? '+' : ''}${delta} pp.`}
        </span>
      )}
    </div>
  );
}

export function ForeEdgeScrubber({
  activePage,
  chapters,
  chapterPageIndices,
  dark = false,
  describePage,
  onCommit,
  onStep,
  pageCount,
}: {
  activePage: number;
  chapterPageIndices: readonly number[];
  chapters: readonly BookChapterMeta[];
  dark?: boolean;
  describePage: (pageIndex: number) => { text: string; title: string };
  onCommit: (pageIndex: number) => void;
  onStep: (direction: BookFlipDirection) => void;
  pageCount: number;
}) {
  const [scrub, setScrub] = React.useState<{
    page: number;
    percent: number;
  } | null>(null);
  const ticks = buildScrubberChapterTicks(
    chapters,
    chapterPageIndices,
    pageCount
  );
  const thumb = pageCount > 1 ? (activePage / (pageCount - 1)) * 100 : 0;
  const preview = scrub ? describePage(scrub.page) : null;

  const read = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const inset = Math.min(8, rect.width * 0.02);
    const trackSpan = Math.max(1, rect.width - inset * 2);
    const ratio = clamp01((event.clientX - (rect.left + inset)) / trackSpan);

    return {
      page: resolveScrubberPageIndex(ratio, pageCount),
      percent: ratio * 100,
    };
  };

  return (
    <div
      className={cn(
        'relative mx-auto w-full max-w-[920px] px-4 pt-1 pb-3 print:hidden',
        scrub ? 'z-30' : 'z-10'
      )}
    >
      <div
        aria-label="Scrub through the book"
        aria-valuemax={pageCount}
        aria-valuemin={1}
        aria-valuenow={activePage + 1}
        className={cn(
          'group relative h-7 cursor-ew-resize touch-none rounded-[3px] bg-(--book-paper) bg-[repeating-linear-gradient(90deg,var(--book-edge)_0_1px,transparent_1px_3px)] focus-visible:ring-2 focus-visible:ring-(--book-accent) focus-visible:outline-none sm:h-6',
          dark
            ? 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.45),0_1px_0_rgb(255_255_255/0.06)]'
            : 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.12),0_1px_0_rgb(255_255_255/0.5)]'
        )}
        role="slider"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            onStep('next');
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            onStep('prev');
          } else if (event.key === 'Home') {
            event.preventDefault();
            onCommit(0);
          } else if (event.key === 'End') {
            event.preventDefault();
            onCommit(pageCount - 1);
          }
        }}
        onLostPointerCapture={() => setScrub(null)}
        onMouseDown={(event) => event.preventDefault()}
        onPointerCancel={() => setScrub(null)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setScrub(read(event));
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            setScrub(read(event));
          }
        }}
        onPointerUp={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = read(event);

          setScrub(null);
          onCommit(next.page);
        }}
      >
        <div
          className={cn(
            'absolute inset-y-0 left-0 rounded-s-[3px] bg-linear-to-r',
            dark
              ? 'from-white/[0.05] to-white/[0.12]'
              : 'from-black/[0.04] to-black/[0.09]'
          )}
          style={{ width: `${thumb}%` }}
        />
        {ticks.map((tick) => (
          <span
            className="absolute top-0 h-2 w-px bg-(--book-accent)/70"
            key={tick.chapterNumber}
            style={{ left: `${tick.percent}%` }}
          />
        ))}
        <span
          className={cn(
            'pointer-events-none absolute -top-1.5 -bottom-1.5 flex w-6 -translate-x-1/2 items-center justify-center',
            !scrub && 'transition-[left] duration-150'
          )}
          style={{ left: `${scrub ? scrub.percent : thumb}%` }}
        >
          <span className="h-full w-1 rounded-full bg-(--book-accent) shadow-[0_0_0_2px_var(--book-paper)]" />
        </span>
      </div>
      {scrub && preview && (
        <div
          className={cn(
            'pointer-events-none absolute bottom-full mb-2 w-64 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg',
            dark && 'dark'
          )}
          style={{
            left: `clamp(8rem, ${scrub.percent}%, calc(100% - 8rem))`,
          }}
        >
          <p className="truncate text-xs font-medium text-muted-foreground tabular-nums">
            {`${preview.title} · Page ${scrub.page + 1} of ${pageCount}`}
          </p>
          <p className="mt-1 line-clamp-2 h-[35px] overflow-hidden font-serif text-[12.5px] leading-[17.5px]">
            {preview.text}
          </p>
        </div>
      )}
    </div>
  );
}

export type FindMatch = {
  blockIndex: number;
  endOffset: number;
  offset: number;
  snippet: [string, string, string];
};

export function findBookMatches(
  editor: PlateEditor,
  value: ReturnType<typeof valueOf>,
  query: string,
  limit = 60
): { matches: FindMatch[]; needleLength: number; total: number } {
  const needle = query.trim().toLowerCase();

  if (needle.length < 2) return { matches: [], needleLength: 0, total: 0 };
  const matches: FindMatch[] = [];
  let total = 0;

  valueChildren(value).forEach((node, blockIndex) => {
    if (!isElementNode(node)) return;

    const visibleText = nodeText(node);
    const lower = visibleText.toLowerCase();
    let visOffset = lower.indexOf(needle);

    while (visOffset >= 0) {
      total += 1;
      if (matches.length < limit) {
        matches.push({
          blockIndex,
          endOffset: visOffset + needle.length,
          offset: visOffset,
          snippet: [
            visibleText.slice(Math.max(0, visOffset - 48), visOffset),
            visibleText.slice(visOffset, visOffset + needle.length),
            visibleText.slice(
              visOffset + needle.length,
              visOffset + needle.length + 64
            ),
          ],
        });
      }
      visOffset = lower.indexOf(needle, visOffset + needle.length);
    }
  });

  return { matches, needleLength: needle.length, total };
}

export function FindResults({
  onPick,
  query,
  slices,
}: {
  onPick: (match: FindMatch) => void;
  query: string;
  slices: readonly BookPageSlice[];
}) {
  const selector = React.useCallback(
    (current: PlateEditor) => findBookMatches(current, valueOf(current), query),
    [query]
  );
  const { matches, needleLength, total } = useEditorSelector(selector, {
    dependsOn: 'document',
  });

  if (needleLength < 2) {
    return (
      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
        Search all 61 chapters of the live document.
      </p>
    );
  }

  return (
    <div>
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground tabular-nums">
        {total === 0
          ? 'No matches'
          : `${total.toLocaleString('en-US')} matches${total > matches.length ? ` · first ${matches.length}` : ''}`}
      </p>
      <div className="max-h-80 overflow-y-auto p-1">
        {matches.map((match) => {
          const page = findPageIndexForBlock(slices, match.blockIndex);
          const title = slices[page]?.chapterTitle ?? 'Chapter I';

          return (
            <button
              className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              key={`${match.blockIndex}:${match.offset}`}
              type="button"
              onClick={() => onPick(match)}
            >
              <span className="block text-xs text-muted-foreground tabular-nums">
                {`${title} · p. ${page + 1}`}
              </span>
              <span className="line-clamp-2 font-serif text-[12.5px] leading-snug">
                {match.snippet[0]}
                <mark className="rounded-xs bg-amber-200/80 px-px text-foreground dark:bg-amber-400/40">
                  {match.snippet[1]}
                </mark>
                {match.snippet[2]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function readScrollMetrics(
  frame: HTMLElement,
  editable: HTMLElement | null
): Readonly<{ fitZoom: number; offset: number }> {
  if (!editable) return { fitZoom: 1, offset: 0 };
  const frameRect = frame.getBoundingClientRect();
  const { top, zoom } = paperOf(editable);
  const rawOffset = top - frameRect.top + frame.scrollTop;

  return {
    fitZoom: zoom || 1,
    offset: Number.isFinite(rawOffset) ? rawOffset : 0,
  };
}
