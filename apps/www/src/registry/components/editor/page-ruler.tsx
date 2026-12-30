'use client';

import { cn } from 'cn';
import {
  type Block,
  chainAt,
  type Editor,
  type ElementNode,
  elementOf,
  ends,
  getPluginStore,
  hasPlugin,
  indentDecrease,
  indentIncrease,
  IndentPlugin,
  indentSetParagraphIndent,
  indentSetTabStops,
  isElementNode,
  type NodeKey,
  PLUGINS,
  rangeOf,
  selectionOf,
  span,
  type Span,
  type Transaction,
} from 'platejs';
import { focusEditor, getEditableElement, resolveDOMNode } from 'platejs/dom';
import {
  DEFAULT_PAGE_SETTINGS,
  normalizePageMargins,
  type PageSettings,
  pageSettingsCodec,
  paginationSetPage,
} from 'platejs/pagination';
import {
  PaginationPlugin,
  paginationGetPage,
  usePageBox,
  usePageLayout,
  usePageOfBlock,
} from 'platejs/pagination/react';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  buildRulerTicks,
  clampRulerMarginPx,
  computeParagraphIndentDrag,
  DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  formatHandleReadout,
  formatRulerMeasurement,
  getDefaultRulerSnapPx,
  getRulerKeyDeltaPx,
  HANDLE_LABELS,
  normalizeRulerTabStops,
  resolveActiveRulerPageIndex,
  resolveRulerScale,
  RULER_PX_PER_CM,
  RULER_PX_PER_INCH,
  RULER_TAB_STOP_REMOVE_DISTANCE_PX,
  type RulerHandleKind,
  type RulerTabStop,
  type RulerTabStopAlignment,
  type RulerUnit,
  snapRulerPx,
  TAB_STOP_ALIGNMENTS,
  TAB_STOP_LABELS,
  updateRulerTabStops,
} from '@/registry/components/editor/page-ruler-math';
import { observeResize } from '@/registry/lib/resize-observer';

export {
  clampRulerMarginPx,
  computeParagraphIndentDrag,
  DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  formatRulerMeasurement,
  getDefaultRulerSnapPx,
  getRulerKeyDeltaPx,
  normalizeRulerTabStops,
  RULER_PX_PER_CM,
  RULER_PX_PER_INCH,
  RULER_TAB_STOP_REMOVE_DISTANCE_PX,
  type RulerHandleKind,
  type RulerTabStop,
  type RulerTabStopAlignment,
  type RulerUnit,
  snapRulerPx,
  updateRulerTabStops,
};

export type PageRulerProps = Readonly<{
  className?: string;
  minContentWidthPx?: number;
  onUnitChange?: (unit: RulerUnit) => void;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  snapPx?: number;
  unit?: RulerUnit;
  /** Fallback scale used only before live `usePageBox()` geometry is measured. */
  zoom?: number;
}>;

export type PageVerticalRulerProps = Readonly<{
  className?: string;
  minContentHeightPx?: number;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  snapPx?: number;
  unit?: RulerUnit;
  /** Fallback scale used only before live `usePageBox()` geometry is measured. */
  zoom?: number;
}>;

type ParagraphIndentSnapshot = Readonly<{
  /** Stored `tabStops` reference, normalized at render so the selector stays stable. */
  rawTabStops: unknown;
  firstLineOffsetPx: number;
  indentMax: number | null;
  isInTableCell: boolean;
  isList: boolean;
  leftIndentPx: number;
  listLevel: number;
  offsetPx: number;
  rightIndentPx: number;
  tableCellKey: NodeKey | null;
  targetBlockKey: NodeKey | null;
  topLevelBlockKey: NodeKey | null;
}>;

type BandMetrics = Readonly<{
  leftPx: number;
  rightPx: number;
  scope: 'column' | 'page' | 'table-cell';
}>;

type DragPreview = Readonly<{
  firstLineOffsetPx: number;
  guidePageX: number;
  handle: RulerHandleKind;
  leftIndentPx: number;
  leftMarginPx: number;
  listLevel: number;
  readout: string;
  removingTabStop?: boolean;
  rightIndentPx: number;
  rightMarginPx: number;
  tabStopIndex?: number;
  tabStopPositionPx?: number;
}>;

type RulerBarBounds = Readonly<{
  barBottom: number;
  barLeft: number;
  barTop: number;
  barWidth: number;
  guideBottom: number;
}>;

const isTableCellNode = (node: unknown): node is ElementNode =>
  isElementNode(node) &&
  (node.type === PLUGINS.tableCell || node.type === 'tableHeaderCell');

type PageMarginSide = 'bottom' | 'left' | 'right' | 'top';

const commitPageMargin = (
  editor: ReturnType<typeof useEditor>,
  sectionIndex: number,
  side: PageMarginSide,
  nextMarginPx: number
) => {
  const rounded = Math.round(nextMarginPx * 100) / 100;
  const currentPage = paginationGetPage(editor);
  const section = currentPage.sections?.[sectionIndex];
  const sectionMargins = section?.margins;
  const nextPage: PageSettings =
    sectionMargins !== undefined && currentPage.sections
      ? {
          ...currentPage,
          sections: currentPage.sections.map((entry, idx) =>
            idx === sectionIndex
              ? {
                  ...entry,
                  margins: {
                    ...normalizePageMargins(sectionMargins),
                    [side]: rounded,
                  },
                }
              : entry
          ),
        }
      : {
          ...currentPage,
          margins: {
            ...normalizePageMargins(
              currentPage.margins ?? DEFAULT_PAGE_SETTINGS.margins
            ),
            [side]: rounded,
          },
        };
  const validated = pageSettingsCodec.decode(nextPage);

  paginationSetPage(editor, validated);
};

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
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

const resolveIndentTarget = (
  editor: ReturnType<typeof useEditor>
): NodeKey | Span | undefined =>
  rangeOf(selectionOf(editor)) ?? blocksOf(editor)[0]?.key;

const focusEditorFromRuler = (
  editor: ReturnType<typeof useEditor>,
  target: HTMLElement
) => {
  target.blur();
  focusEditor(editor);
};

function TabStopGlyph({
  alignment,
  className,
}: {
  alignment: RulerTabStopAlignment;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        'size-2.5 fill-none stroke-current stroke-[1.6]',
        className
      )}
      viewBox="0 0 10 10"
    >
      <path
        d={
          alignment === 'left'
            ? 'M2 1v8h7'
            : alignment === 'right'
              ? 'M8 1v8H1'
              : 'M5 1v8M1 9h8'
        }
        strokeLinecap="square"
      />
    </svg>
  );
}

const observeRulerResize = (
  elements: ReadonlyArray<Element | null | undefined>,
  callback: () => void
): (() => void) => observeResize(new Set(elements), callback);

export function PageRuler({
  className,
  minContentWidthPx = DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  onUnitChange,
  scrollContainerRef,
  snapPx: snapPxOverride,
  unit: controlledUnit,
  zoom: zoomProp,
}: PageRulerProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const layout = usePageLayout();
  const pageBox = usePageBox({
    enabled: Boolean(layout && layout.pages.length > 0),
    pageIndex: 'visible',
  });
  const [internalUnit, setInternalUnit] = React.useState<RulerUnit>('in');
  const unit = controlledUnit ?? internalUnit;
  const snapPx = snapPxOverride ?? getDefaultRulerSnapPx(unit);

  const barRef = React.useRef<HTMLDivElement>(null);
  const cleanupDragRef = React.useRef<(() => void) | null>(null);
  const [dragPreview, setDragPreview] = React.useState<DragPreview | null>(
    null
  );
  const [hoveredMargin, setHoveredMargin] = React.useState<
    'left' | 'right' | null
  >(null);
  const [tabMenuPositionPx, setTabMenuPositionPx] = React.useState<
    number | null
  >(null);
  const [tabMenuAnchor, setTabMenuAnchor] =
    React.useState<HTMLSpanElement | null>(null);
  const [activePageIndex, setActivePageIndex] = React.useState(0);
  const [measuredBand, setMeasuredBand] = React.useState<BandMetrics | null>(
    null
  );
  const [barBounds, setBarBounds] = React.useState<RulerBarBounds | null>(null);

  const indentInstalled = hasPlugin(editor, IndentPlugin);
  const paginationInstalled = hasPlugin(editor, PaginationPlugin);

  const paragraph = useEditorSelector(
    (current): ParagraphIndentSnapshot => {
      const selRange = rangeOf(selectionOf(current));
      const topBlocks = blocksOf(
        current,
        selRange ? ends(selRange).root : undefined
      );
      const ancestors = selRange ? chainAt(current, selRange.focus) : [];
      const lowestBlock =
        [...ancestors]
          .reverse()
          .find(
            (blk) => current.state.schema.nodes[blk.node.type]?.inline !== true
          ) ??
        topBlocks[0] ??
        null;
      const cellBlock =
        [...ancestors].reverse().find((blk) => isTableCellNode(blk.node)) ??
        null;
      const topBlock = ancestors[0] ?? topBlocks[0] ?? null;
      const targetBlock = lowestBlock?.node ?? null;
      const tableCellKey = cellBlock?.key ?? null;
      const targetBlockKey = lowestBlock?.key ?? null;
      const topLevelBlockKey = topBlock?.key ?? null;
      const hasIndent = hasPlugin(current, IndentPlugin);
      const indentState = hasIndent
        ? getPluginStore(current, IndentPlugin).get()
        : null;
      const indentMax =
        typeof indentState?.indentMax === 'number'
          ? indentState.indentMax
          : null;
      const offsetPx =
        typeof indentState?.offset === 'number' && indentState.offset > 0
          ? indentState.offset
          : 24;

      if (!targetBlock || !isElementNode(targetBlock)) {
        return {
          rawTabStops: undefined,
          firstLineOffsetPx: 0,
          indentMax,
          isInTableCell: Boolean(tableCellKey),
          isList: false,
          leftIndentPx: 0,
          listLevel: 0,
          offsetPx,
          rightIndentPx: 0,
          tableCellKey,
          targetBlockKey: null,
          topLevelBlockKey,
        };
      }

      const isList = Boolean(targetBlock.listType);
      const listLevel = isList
        ? typeof targetBlock.indent === 'number' && targetBlock.indent > 0
          ? Math.trunc(targetBlock.indent)
          : 1
        : 0;
      const leftIndentPx = isList
        ? listLevel * offsetPx
        : typeof targetBlock.indentStart === 'number' &&
            targetBlock.indentStart > 0
          ? targetBlock.indentStart
          : typeof targetBlock.indent === 'number' && targetBlock.indent > 0
            ? targetBlock.indent * offsetPx
            : 0;
      const firstLineOffsetPx = isList
        ? -offsetPx
        : typeof targetBlock.firstLineIndent === 'number' &&
            Number.isFinite(targetBlock.firstLineIndent)
          ? targetBlock.firstLineIndent
          : 0;
      const rightIndentPx =
        typeof targetBlock.indentEnd === 'number' && targetBlock.indentEnd > 0
          ? targetBlock.indentEnd
          : 0;

      return {
        rawTabStops: targetBlock.tabStops,
        firstLineOffsetPx,
        indentMax,
        isInTableCell: Boolean(tableCellKey),
        isList,
        leftIndentPx,
        listLevel,
        offsetPx,
        rightIndentPx,
        tableCellKey,
        targetBlockKey,
        topLevelBlockKey,
      };
    },
    { dependsOn: ['document', 'selection'] }
  );
  const topBlockLocation = usePageOfBlock(paragraph.topLevelBlockKey);

  const measuredPageBox =
    pageBox && pageBox.pageRect.width > 0 ? pageBox : null;
  const scale = resolveRulerScale(measuredPageBox?.effectiveScale, zoomProp);

  const visiblePageIndex =
    layout && layout.pages.length > 0
      ? Math.max(
          0,
          Math.min(
            measuredPageBox?.pageIndex ?? activePageIndex,
            layout.pages.length - 1
          )
        )
      : 0;
  const activePage =
    layout && layout.pages.length > 0
      ? (layout.pages[visiblePageIndex] ?? layout.pages[0])
      : null;

  const pageWidthPx = activePage?.width ?? 816;
  const pageMarginLeftPx = activePage?.contentRect.left ?? 72;
  const pageMarginRightPx = activePage
    ? Math.max(
        0,
        activePage.width -
          (activePage.contentRect.left + activePage.contentRect.width)
      )
    : 72;

  React.useLayoutEffect(() => {
    if (!layout || layout.pages.length === 0) return undefined;

    const measureHost = () => {
      const bar = barRef.current;

      if (!bar) {
        setBarBounds((prev) => (prev === null ? prev : null));
        return;
      }

      const barRect = bar.getBoundingClientRect();
      const scrollRect =
        scrollContainerRef?.current?.getBoundingClientRect() ??
        pageBox?.clipRect ??
        null;
      const nextGuideBottom =
        scrollRect && scrollRect.bottom > barRect.bottom
          ? scrollRect.bottom
          : typeof window !== 'undefined'
            ? window.innerHeight
            : barRect.bottom + 600;

      setBarBounds((prev) =>
        prev &&
        Math.abs(prev.barLeft - barRect.left) < 0.5 &&
        Math.abs(prev.barTop - barRect.top) < 0.5 &&
        Math.abs(prev.barBottom - barRect.bottom) < 0.5 &&
        Math.abs(prev.barWidth - barRect.width) < 0.5 &&
        Math.abs(prev.guideBottom - nextGuideBottom) < 0.5
          ? prev
          : {
              barBottom: barRect.bottom,
              barLeft: barRect.left,
              barTop: barRect.top,
              barWidth: barRect.width,
              guideBottom: nextGuideBottom,
            }
      );

      const editable = getEditableElement(editor);
      const editableRect = editable?.getBoundingClientRect() ?? null;
      const activeEditableRect =
        editableRect && editableRect.width > 0 ? editableRect : null;
      const hasDomRect =
        measuredPageBox !== null || activeEditableRect !== null;
      const sheetLeft = measuredPageBox
        ? measuredPageBox.pageRect.left
        : (activeEditableRect?.left ?? 0);

      // Resolve active page index and active band (table cell / multi-column / page).
      const targetEl = paragraph.targetBlockKey
        ? resolveDOMNode(editor, paragraph.targetBlockKey)
        : null;
      const blockY =
        targetEl && activeEditableRect
          ? (targetEl.getBoundingClientRect().top - activeEditableRect.top) /
            scale
          : null;
      const resolvedPageIdx = resolveActiveRulerPageIndex({
        blockY,
        fallbackPageIndex: measuredPageBox?.pageIndex ?? 0,
        pages: layout.pages,
        topBlockLocation,
      });

      setActivePageIndex((prev) =>
        prev === resolvedPageIdx ? prev : resolvedPageIdx
      );

      const page = layout.pages[resolvedPageIdx] ?? layout.pages[0];

      if (!page) {
        setMeasuredBand(null);
        return;
      }

      if (paragraph.tableCellKey && hasDomRect) {
        const cellEl = resolveDOMNode(editor, paragraph.tableCellKey);

        if (cellEl) {
          const cellRect = cellEl.getBoundingClientRect();
          const style = window.getComputedStyle(cellEl);
          const padLeft = Number.parseFloat(style.paddingLeft) || 0;
          const padRight = Number.parseFloat(style.paddingRight) || 0;
          const cellLeft = Math.max(
            0,
            Math.min(page.width, (cellRect.left - sheetLeft) / scale + padLeft)
          );
          const cellRight = Math.max(
            cellLeft + 24,
            Math.min(
              page.width,
              (cellRect.right - sheetLeft) / scale - padRight
            )
          );

          setMeasuredBand((prev) =>
            prev?.scope === 'table-cell' &&
            Math.abs(prev.leftPx - cellLeft) < 0.5 &&
            Math.abs(prev.rightPx - cellRight) < 0.5
              ? prev
              : { leftPx: cellLeft, rightPx: cellRight, scope: 'table-cell' }
          );
          return;
        }
      }

      if (page.columns && page.columns.length > 1 && targetEl && hasDomRect) {
        const blockRect = targetEl.getBoundingClientRect();
        const blockX = (blockRect.left - sheetLeft) / scale + 2;
        const col =
          page.columns.find(
            (candidate) =>
              blockX >= candidate.rect.left - 4 &&
              blockX <= candidate.rect.left + candidate.rect.width + 4
          ) ?? page.columns[0];

        if (col) {
          const leftPx = col.rect.left;
          const rightPx = col.rect.left + col.rect.width;

          setMeasuredBand((prev) =>
            prev?.scope === 'column' &&
            Math.abs(prev.leftPx - leftPx) < 0.5 &&
            Math.abs(prev.rightPx - rightPx) < 0.5
              ? prev
              : { leftPx, rightPx, scope: 'column' }
          );
          return;
        }
      }

      setMeasuredBand((prev) => (prev === null ? prev : null));
    };

    measureHost();

    const unobserve = observeRulerResize(
      [barRef.current, scrollContainerRef?.current],
      measureHost
    );

    window.addEventListener('resize', measureHost, { passive: true });

    return () => {
      unobserve();
      window.removeEventListener('resize', measureHost);
    };
  }, [
    editor,
    layout,
    measuredPageBox,
    pageBox?.clipRect,
    paragraph.tableCellKey,
    paragraph.targetBlockKey,
    scale,
    scrollContainerRef,
    topBlockLocation,
  ]);

  React.useEffect(
    () => () => {
      cleanupDragRef.current?.();
    },
    []
  );

  if (!layout || !activePage) return null;

  const leftMarginPx = dragPreview?.leftMarginPx ?? pageMarginLeftPx;
  const rightMarginPx = dragPreview?.rightMarginPx ?? pageMarginRightPx;
  const bandLeftPx =
    measuredBand &&
    dragPreview?.handle !== 'left-margin' &&
    dragPreview?.handle !== 'right-margin'
      ? measuredBand.leftPx
      : leftMarginPx;
  const bandRightPx =
    measuredBand &&
    dragPreview?.handle !== 'left-margin' &&
    dragPreview?.handle !== 'right-margin'
      ? measuredBand.rightPx
      : Math.max(leftMarginPx + 1, pageWidthPx - rightMarginPx);
  const bandWidthPx = Math.max(1, bandRightPx - bandLeftPx);
  const isCellScoped = measuredBand?.scope === 'table-cell';

  const leftIndentPx = dragPreview?.leftIndentPx ?? paragraph.leftIndentPx;
  const firstLineOffsetPx =
    dragPreview?.firstLineOffsetPx ?? paragraph.firstLineOffsetPx;
  const rightIndentPx = dragPreview?.rightIndentPx ?? paragraph.rightIndentPx;

  const leftIndentPageX = Math.max(
    bandLeftPx,
    Math.min(bandRightPx, bandLeftPx + leftIndentPx)
  );
  const firstLinePageX = Math.max(
    bandLeftPx,
    Math.min(bandRightPx, bandLeftPx + leftIndentPx + firstLineOffsetPx)
  );
  const rightIndentPageX = Math.max(
    bandLeftPx,
    Math.min(bandRightPx, bandRightPx - rightIndentPx)
  );

  const scaledPageWidth = measuredPageBox
    ? measuredPageBox.pageRect.width
    : pageWidthPx * scale;
  const trackLeftPx =
    measuredPageBox && barBounds && barBounds.barWidth > 0
      ? measuredPageBox.pageRect.left - barBounds.barLeft
      : null;
  const ticks = buildRulerTicks(pageWidthPx, leftMarginPx, unit, [
    rightIndentPageX,
    pageWidthPx - rightMarginPx,
  ]);

  const commitMargin = (side: 'left' | 'right', nextMarginPx: number) => {
    if (readOnly || !paginationInstalled) return;
    commitPageMargin(editor, activePage.sectionIndex, side, nextMarginPx);
  };

  const commitParagraphIndent = (
    handle: 'first-line' | 'left-indent' | 'right-indent',
    next: Readonly<{
      firstLineOffsetPx: number;
      leftIndentPx: number;
      listLevel: number;
      rightIndentPx: number;
    }>,
    startListLevel: number,
    targetAt: NodeKey | Span | undefined
  ) => {
    if (readOnly || !indentInstalled || !targetAt) return;

    if (handle === 'left-indent' && paragraph.isList) {
      const deltaLevels = next.listLevel - startListLevel;

      if (deltaLevels === 0) return;
      editor.update((tx) => {
        const steps = Math.abs(deltaLevels);

        for (let i = 0; i < steps; i += 1) {
          if (deltaLevels > 0) {
            indentIncrease(tx, { at: targetAt });
          } else {
            indentDecrease(tx, { at: targetAt });
          }
        }
      });
      return;
    }

    if (handle === 'first-line' && paragraph.isList) return;

    editor.update((tx) => {
      if (handle === 'left-indent') {
        indentSetParagraphIndent(
          tx,
          {
            indentStart: next.leftIndentPx <= 0 ? null : next.leftIndentPx,
          },
          { at: targetAt }
        );
      } else if (handle === 'first-line') {
        indentSetParagraphIndent(
          tx,
          {
            firstLineIndent:
              next.firstLineOffsetPx === 0 ? null : next.firstLineOffsetPx,
          },
          { at: targetAt }
        );
      } else {
        indentSetParagraphIndent(
          tx,
          {
            indentEnd: next.rightIndentPx <= 0 ? null : next.rightIndentPx,
          },
          { at: targetAt }
        );
      }
    });
  };

  const beginDrag = (
    handle: Exclude<RulerHandleKind, 'tab-stop'>,
    event: React.PointerEvent<HTMLElement>
  ) => {
    if (readOnly || event.button !== 0) return;
    if (handle === 'first-line' && paragraph.isList) return;
    if (
      (handle === 'left-margin' || handle === 'right-margin') &&
      !paginationInstalled
    ) {
      return;
    }
    if (
      (handle === 'first-line' ||
        handle === 'left-indent' ||
        handle === 'right-indent') &&
      !indentInstalled
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in unit tests do not register active pointers.
    }

    cleanupDragRef.current?.();

    const dragScale = scale;
    const startClientX = event.clientX;
    const targetAt = resolveIndentTarget(editor);
    const startLeftMargin = pageMarginLeftPx;
    const startRightMargin = pageMarginRightPx;
    const startParagraph = {
      firstLineOffsetPx: paragraph.firstLineOffsetPx,
      leftIndentPx: paragraph.leftIndentPx,
      listLevel: paragraph.listLevel,
      rightIndentPx: paragraph.rightIndentPx,
    };

    const computePreview = (clientX: number, free: boolean): DragPreview => {
      const deltaPagePx = (clientX - startClientX) / dragScale;

      if (handle === 'left-margin') {
        const nextLeft = clampRulerMarginPx({
          free,
          minContentWidthPx,
          otherMarginPx: startRightMargin,
          pageWidthPx,
          rawPx: startLeftMargin + deltaPagePx,
          snapPx,
        });

        return {
          firstLineOffsetPx: startParagraph.firstLineOffsetPx,
          guidePageX: nextLeft,
          handle,
          leftIndentPx: startParagraph.leftIndentPx,
          leftMarginPx: nextLeft,
          listLevel: startParagraph.listLevel,
          readout: formatHandleReadout(handle, nextLeft, unit),
          rightIndentPx: startParagraph.rightIndentPx,
          rightMarginPx: startRightMargin,
        };
      }

      if (handle === 'right-margin') {
        const nextRight = clampRulerMarginPx({
          free,
          minContentWidthPx,
          otherMarginPx: startLeftMargin,
          pageWidthPx,
          rawPx: startRightMargin - deltaPagePx,
          snapPx,
        });

        return {
          firstLineOffsetPx: startParagraph.firstLineOffsetPx,
          guidePageX: pageWidthPx - nextRight,
          handle,
          leftIndentPx: startParagraph.leftIndentPx,
          leftMarginPx: startLeftMargin,
          listLevel: startParagraph.listLevel,
          readout: formatHandleReadout(handle, nextRight, unit),
          rightIndentPx: startParagraph.rightIndentPx,
          rightMarginPx: nextRight,
        };
      }

      const nextIndent = computeParagraphIndentDrag({
        bandWidthPx,
        deltaPx: deltaPagePx,
        free,
        handle,
        indentMax: paragraph.indentMax,
        isList: paragraph.isList,
        offsetPx: paragraph.offsetPx,
        snapPx,
        start: startParagraph,
      });

      return {
        firstLineOffsetPx: nextIndent.firstLineOffsetPx,
        guidePageX: bandLeftPx + nextIndent.guideBandOffsetPx,
        handle,
        leftIndentPx: nextIndent.leftIndentPx,
        leftMarginPx: startLeftMargin,
        listLevel: nextIndent.listLevel,
        readout: formatHandleReadout(handle, nextIndent.readoutPx, unit),
        rightIndentPx: nextIndent.rightIndentPx,
        rightMarginPx: startRightMargin,
      };
    };

    let latestPreview = computePreview(startClientX, event.altKey);

    setDragPreview(latestPreview);

    const onPointerMove = (moveEvent: PointerEvent) => {
      latestPreview = computePreview(moveEvent.clientX, moveEvent.altKey);
      setDragPreview(latestPreview);
    };

    const finish = (commit: boolean) => {
      cleanup();
      setDragPreview(null);
      if (!commit) return;

      if (handle === 'left-margin') {
        if (Math.abs(latestPreview.leftMarginPx - startLeftMargin) > 0.01) {
          commitMargin('left', latestPreview.leftMarginPx);
        }
      } else if (handle === 'right-margin') {
        if (Math.abs(latestPreview.rightMarginPx - startRightMargin) > 0.01) {
          commitMargin('right', latestPreview.rightMarginPx);
        }
      } else {
        const changed =
          Math.abs(latestPreview.leftIndentPx - startParagraph.leftIndentPx) >
            0.01 ||
          Math.abs(
            latestPreview.firstLineOffsetPx - startParagraph.firstLineOffsetPx
          ) > 0.01 ||
          Math.abs(latestPreview.rightIndentPx - startParagraph.rightIndentPx) >
            0.01 ||
          latestPreview.listLevel !== startParagraph.listLevel;

        if (changed) {
          commitParagraphIndent(
            handle,
            latestPreview,
            startParagraph.listLevel,
            targetAt
          );
        }
      }
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      latestPreview = computePreview(upEvent.clientX, upEvent.altKey);
      finish(true);
    };

    const onPointerCancel = () => {
      finish(false);
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        finish(false);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      if (cleanupDragRef.current === cleanup) {
        cleanupDragRef.current = null;
      }
    };

    cleanupDragRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  const majorPx = unit === 'cm' ? RULER_PX_PER_CM : RULER_PX_PER_INCH;
  const committedTabStops = normalizeRulerTabStops(paragraph.rawTabStops);
  const renderedTabStops =
    dragPreview?.handle === 'tab-stop' && dragPreview.tabStopIndex !== undefined
      ? committedTabStops.flatMap((stop, index) =>
          index !== dragPreview.tabStopIndex
            ? [{ index, stop }]
            : dragPreview.removingTabStop
              ? []
              : [
                  {
                    index,
                    stop: {
                      ...stop,
                      positionPx: dragPreview.tabStopPositionPx ?? 0,
                    },
                  },
                ]
        )
      : committedTabStops.map((stop, index) => ({ index, stop }));

  const handleSliderKeyDown = (
    handle: Exclude<RulerHandleKind, 'tab-stop'>,
    event: React.KeyboardEvent<HTMLElement>
  ) => {
    if (event.key === 'Escape') {
      if (dragPreview) return;
      event.preventDefault();
      focusEditorFromRuler(editor, event.currentTarget);
      return;
    }
    if (readOnly) return;

    const isMargin = handle === 'left-margin' || handle === 'right-margin';
    const isListLevelStep =
      handle === 'left-indent' &&
      paragraph.isList &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
    const deltaPx = isListLevelStep
      ? (event.key === 'ArrowRight' ? 1 : -1) * paragraph.offsetPx
      : getRulerKeyDeltaPx(event, {
          extentPx: isMargin ? pageWidthPx : bandWidthPx,
          majorPx,
          stepPx: snapPx,
          valueDirection:
            handle === 'right-margin' || handle === 'right-indent' ? -1 : 1,
        });

    if (deltaPx === null) return;
    event.preventDefault();

    if (handle === 'left-margin') {
      const next = clampRulerMarginPx({
        minContentWidthPx,
        otherMarginPx: pageMarginRightPx,
        pageWidthPx,
        rawPx: pageMarginLeftPx + deltaPx,
        snapPx,
      });

      if (Math.abs(next - pageMarginLeftPx) > 0.01) commitMargin('left', next);
      return;
    }

    if (handle === 'right-margin') {
      const next = clampRulerMarginPx({
        minContentWidthPx,
        otherMarginPx: pageMarginLeftPx,
        pageWidthPx,
        rawPx: pageMarginRightPx - deltaPx,
        snapPx,
      });

      if (Math.abs(next - pageMarginRightPx) > 0.01) {
        commitMargin('right', next);
      }
      return;
    }

    const targetAt = resolveIndentTarget(editor);
    const next = computeParagraphIndentDrag({
      bandWidthPx,
      deltaPx,
      handle,
      indentMax: paragraph.indentMax,
      isList: paragraph.isList,
      offsetPx: paragraph.offsetPx,
      snapPx,
      start: paragraph,
    });

    commitParagraphIndent(handle, next, paragraph.listLevel, targetAt);
  };

  const commitTabStops = (next: readonly RulerTabStop[]) => {
    if (readOnly || !indentInstalled) return;
    const targetAt = resolveIndentTarget(editor);

    if (!targetAt) return;
    editor.update((tx) => {
      indentSetTabStops(tx, next, { at: targetAt });
    });
  };

  const clampTabPosition = (positionPx: number, free = false) =>
    Math.max(0, Math.min(bandWidthPx, snapRulerPx(positionPx, snapPx, free)));

  const beginTabStopDrag = (
    index: number,
    event: React.PointerEvent<HTMLElement>
  ) => {
    const start = committedTabStops[index];

    if (readOnly || !indentInstalled || event.button !== 0 || !start) return;
    event.preventDefault();
    event.stopPropagation();

    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in unit tests do not register active pointers.
    }

    cleanupDragRef.current?.();

    const dragScale = scale;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const label = `${TAB_STOP_LABELS[start.alignment]} tab stop`;

    const computePreview = (
      clientX: number,
      clientY: number,
      free: boolean
    ): DragPreview => {
      const removing =
        Math.abs(clientY - startClientY) > RULER_TAB_STOP_REMOVE_DISTANCE_PX;
      const positionPx = clampTabPosition(
        start.positionPx + (clientX - startClientX) / dragScale,
        free
      );

      return {
        firstLineOffsetPx: paragraph.firstLineOffsetPx,
        guidePageX: bandLeftPx + positionPx,
        handle: 'tab-stop',
        leftIndentPx: paragraph.leftIndentPx,
        leftMarginPx: pageMarginLeftPx,
        listLevel: paragraph.listLevel,
        readout: removing
          ? `Release to remove ${label.toLowerCase()}`
          : `${label}: ${formatRulerMeasurement(positionPx, unit)}`,
        removingTabStop: removing,
        rightIndentPx: paragraph.rightIndentPx,
        rightMarginPx: pageMarginRightPx,
        tabStopIndex: index,
        tabStopPositionPx: positionPx,
      };
    };

    let latestPreview = computePreview(
      startClientX,
      startClientY,
      event.altKey
    );

    setDragPreview(latestPreview);

    const onPointerMove = (moveEvent: PointerEvent) => {
      latestPreview = computePreview(
        moveEvent.clientX,
        moveEvent.clientY,
        moveEvent.altKey
      );
      setDragPreview(latestPreview);
    };

    const finish = (commit: boolean) => {
      cleanup();
      setDragPreview(null);
      if (!commit) return;

      if (latestPreview.removingTabStop) {
        commitTabStops(
          updateRulerTabStops(committedTabStops, index, { type: 'remove' })
        );
      } else if (
        Math.abs((latestPreview.tabStopPositionPx ?? 0) - start.positionPx) >
        0.01
      ) {
        commitTabStops(
          updateRulerTabStops(committedTabStops, index, {
            positionPx: latestPreview.tabStopPositionPx,
            type: 'set',
          })
        );
      }
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      latestPreview = computePreview(
        upEvent.clientX,
        upEvent.clientY,
        upEvent.altKey
      );
      finish(true);
    };

    const onPointerCancel = () => {
      finish(false);
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        finish(false);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      if (cleanupDragRef.current === cleanup) {
        cleanupDragRef.current = null;
      }
    };

    cleanupDragRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  const handleTabStopKeyDown = (
    index: number,
    event: React.KeyboardEvent<HTMLElement>
  ) => {
    if (event.key === 'Escape') {
      if (dragPreview) return;
      event.preventDefault();
      focusEditorFromRuler(editor, event.currentTarget);
      return;
    }

    const stop = committedTabStops[index];

    if (readOnly || !stop) return;

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      commitTabStops(
        updateRulerTabStops(committedTabStops, index, { type: 'remove' })
      );
      focusEditor(editor);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      commitTabStops(
        updateRulerTabStops(committedTabStops, index, { type: 'cycle' })
      );
      return;
    }

    const deltaPx = getRulerKeyDeltaPx(event, {
      extentPx: bandWidthPx,
      majorPx,
      stepPx: snapPx,
    });

    if (deltaPx === null) return;
    event.preventDefault();
    const positionPx = clampTabPosition(stop.positionPx + deltaPx);

    if (Math.abs(positionPx - stop.positionPx) > 0.01) {
      commitTabStops(
        updateRulerTabStops(committedTabStops, index, {
          positionPx,
          type: 'set',
        })
      );
    }
  };

  const openTabMenuAt = (positionPx: number) => {
    if (readOnly || !indentInstalled) return;
    setTabMenuPositionPx(clampTabPosition(positionPx));
  };

  const handleTrackClick = (event: React.MouseEvent<HTMLElement>) => {
    if (
      (event.target as Element).closest(
        '[data-ruler-handle], [data-slot="page-ruler-tab-stop"]'
      )
    ) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const pagePx = (event.clientX - rect.left) / scale;

    if (pagePx < bandLeftPx || pagePx > bandRightPx) return;
    openTabMenuAt(pagePx - bandLeftPx);
  };

  const nextDefaultTabPx = (() => {
    const stepPx = unit === 'cm' ? RULER_PX_PER_CM : RULER_PX_PER_INCH / 2;
    const fromPx = Math.max(
      leftIndentPx,
      committedTabStops.at(-1)?.positionPx ?? 0
    );

    return Math.min(bandWidthPx, (Math.floor(fromPx / stepPx) + 1) * stepPx);
  })();

  const addTabStop = (alignment: RulerTabStopAlignment) => {
    if (tabMenuPositionPx === null) return;
    commitTabStops(
      normalizeRulerTabStops([
        ...committedTabStops,
        { alignment, positionPx: tabMenuPositionPx },
      ])
    );
    setTabMenuPositionPx(null);
  };

  const toggleUnit = () => {
    const next: RulerUnit = unit === 'in' ? 'cm' : 'in';

    if (controlledUnit === undefined) {
      setInternalUnit(next);
    }
    onUnitChange?.(next);
  };

  const leftMarginScaled =
    dragPreview?.handle === 'left-margin' || !measuredPageBox
      ? leftMarginPx * scale
      : measuredPageBox.margins.left;
  const rightMarginScaled =
    dragPreview?.handle === 'right-margin' || !measuredPageBox
      ? rightMarginPx * scale
      : measuredPageBox.margins.right;
  const rightEdgeScaled = Math.max(0, scaledPageWidth - rightMarginScaled);
  const canEditIndents = !readOnly && indentInstalled;

  const guideViewportX =
    dragPreview && measuredPageBox
      ? measuredPageBox.pageRect.left + dragPreview.guidePageX * scale
      : null;

  const marginHandle = (side: 'left' | 'right') => {
    const handle = side === 'left' ? 'left-margin' : 'right-margin';
    const valuePx = side === 'left' ? leftMarginPx : rightMarginPx;
    const otherPx = side === 'left' ? rightMarginPx : leftMarginPx;
    const edgeScaled = side === 'left' ? leftMarginScaled : rightEdgeScaled;
    const marginScaled = side === 'left' ? leftMarginScaled : rightMarginScaled;
    const active = hoveredMargin === side || dragPreview?.handle === handle;
    const hasIndentOverlap =
      side === 'left'
        ? Math.abs(leftIndentPageX * scale - edgeScaled) < 10 ||
          Math.abs(firstLinePageX * scale - edgeScaled) < 10
        : Math.abs(rightIndentPageX * scale - edgeScaled) < 10;
    const hasTabStopOverlap = renderedTabStops.some(
      ({ stop }) =>
        Math.abs(
          (bandLeftPx + Math.min(bandWidthPx, stop.positionPx)) * scale -
            edgeScaled
        ) < 11
    );
    const occluded = indentInstalled && (hasIndentOverlap || hasTabStopOverlap);
    const compact = occluded && marginScaled < 12;
    const hitLeft = !occluded
      ? Math.max(0, edgeScaled)
      : compact
        ? Math.max(0, Math.min(scaledPageWidth - 10, edgeScaled - 5))
        : side === 'left'
          ? leftMarginScaled - 12
          : rightEdgeScaled + 5;

    return (
      <React.Fragment key={handle}>
        <div
          aria-disabled={readOnly || undefined}
          aria-label={HANDLE_LABELS[handle]}
          aria-orientation="horizontal"
          aria-valuemax={Math.round(
            Math.max(0, pageWidthPx - otherPx - minContentWidthPx)
          )}
          aria-valuemin={0}
          aria-valuenow={Math.round(valuePx)}
          aria-valuetext={formatRulerMeasurement(valuePx, unit)}
          className={cn(
            'absolute z-20 outline-none',
            side === 'left' ? 'peer/left-margin' : 'peer/right-margin',
            occluded
              ? compact
                ? 'bottom-0 h-2 w-2.5'
                : 'inset-y-0 w-[7px]'
              : 'inset-y-0 w-2.5 -translate-x-1/2',
            readOnly ? 'cursor-default' : 'cursor-ew-resize'
          )}
          data-ruler-handle={handle}
          data-slot="page-ruler-handle"
          data-state={dragPreview?.handle === handle ? 'dragging' : 'idle'}
          onKeyDown={(event) => handleSliderKeyDown(handle, event)}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => beginDrag(handle, event)}
          onPointerEnter={() => setHoveredMargin(side)}
          onPointerLeave={() =>
            setHoveredMargin((prev) => (prev === side ? null : prev))
          }
          role="slider"
          style={{ left: `${hitLeft}px` }}
          tabIndex={readOnly ? -1 : 0}
          title={`${HANDLE_LABELS[handle]} (${formatRulerMeasurement(valuePx, unit)})`}
        />
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-0 z-20 w-px -translate-x-1/2 transition-colors',
            side === 'left'
              ? 'peer-focus-visible/left-margin:w-0.5 peer-focus-visible/left-margin:bg-ring'
              : 'peer-focus-visible/right-margin:w-0.5 peer-focus-visible/right-margin:bg-ring',
            active ? 'bg-primary' : 'bg-border'
          )}
          style={{ left: `${Math.max(0, edgeScaled)}px` }}
        />
      </React.Fragment>
    );
  };

  const indentHandle = (
    handle: 'first-line' | 'left-indent' | 'right-indent',
    pageX: number,
    valuePx: number
  ) => {
    const disabled = readOnly || (handle === 'first-line' && paragraph.isList);

    return (
      <div
        aria-disabled={disabled || undefined}
        aria-label={
          handle === 'first-line' ? 'First-line indent' : HANDLE_LABELS[handle]
        }
        aria-orientation="horizontal"
        aria-valuemax={Math.round(bandWidthPx)}
        aria-valuemin={0}
        aria-valuenow={Math.round(valuePx)}
        aria-valuetext={formatRulerMeasurement(Math.max(0, valuePx), unit)}
        className={cn(
          'group absolute z-30 flex w-2.5 -translate-x-1/2 justify-center rounded-[2px] text-[var(--brand-active,var(--primary))] outline-none focus-visible:ring-1 focus-visible:ring-ring dark:text-primary',
          handle === 'first-line'
            ? 'top-0 h-[7px] items-start pt-[1.5px]'
            : 'top-[7px] h-[9px] items-start',
          disabled ? 'cursor-default opacity-60' : 'cursor-ew-resize'
        )}
        data-ruler-handle={handle}
        data-slot="page-ruler-handle"
        data-state={dragPreview?.handle === handle ? 'dragging' : 'idle'}
        onKeyDown={(event) => handleSliderKeyDown(handle, event)}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => beginDrag(handle, event)}
        role="slider"
        style={{ left: `${pageX * scale}px` }}
        tabIndex={disabled ? -1 : 0}
        title={`${handle === 'first-line' ? 'First-line indent' : HANDLE_LABELS[handle]} (${formatRulerMeasurement(Math.max(0, valuePx), unit)})`}
      >
        {handle === 'first-line' ? (
          <span className="block h-[4px] w-[10px] rounded-[1px] bg-current ring-1 ring-background/80 transition-transform group-hover:scale-110" />
        ) : (
          <svg
            aria-hidden="true"
            className="h-2 w-2.5 fill-current stroke-background stroke-[0.8] transition-transform group-hover:scale-110"
            viewBox="0 0 10 8"
          >
            <polygon points="0.5,0.5 9.5,0.5 5,7.5" />
          </svg>
        )}
      </div>
    );
  };

  return (
    <div
      aria-label="Page ruler"
      className={cn(
        'relative z-20 flex h-6 shrink-0 items-center border-b border-border/80 bg-muted/40 select-none print:hidden dark:bg-muted/20',
        className
      )}
      data-ruler-band-scope={measuredBand?.scope ?? 'page'}
      data-ruler-dragging={dragPreview ? dragPreview.handle : undefined}
      data-ruler-scale={String(Math.round(scale * 1000) / 1000)}
      data-ruler-unit={unit}
      data-slot="page-ruler"
      ref={barRef}
      role="region"
    >
      <div
        className="relative h-full w-full overflow-hidden"
        data-slot="page-ruler-viewport"
      >
        <div
          className={cn(
            'relative h-full bg-background dark:bg-card',
            trackLeftPx === null && 'mx-auto',
            canEditIndents && 'cursor-default'
          )}
          data-slot="page-ruler-track"
          style={{
            ...(trackLeftPx !== null
              ? {
                  left: 0,
                  position: 'absolute',
                  top: 0,
                  transform: `translateX(${trackLeftPx}px)`,
                }
              : undefined),
            width: `${scaledPageWidth}px`,
          }}
        >
          {canEditIndents && (
            <button
              aria-label="Click ruler to add tab stop"
              className="absolute inset-0 z-10 cursor-default bg-transparent outline-none"
              data-slot="page-ruler-track-surface"
              onClick={handleTrackClick}
              onMouseDown={(event) => event.preventDefault()}
              tabIndex={-1}
              type="button"
            />
          )}
          {/* Shaded page margin zones */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 bg-muted/80 dark:bg-muted/45"
            data-slot="page-ruler-left-margin-zone"
            style={{ width: `${leftMarginScaled}px` }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 bg-muted/80 dark:bg-muted/45"
            data-slot="page-ruler-right-margin-zone"
            style={{ width: `${rightMarginScaled}px` }}
          />

          {/* Table-cell / multi-column scope shading inside the page band */}
          {isCellScoped && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 bg-muted/55 dark:bg-muted/35"
                style={{
                  left: `${leftMarginScaled}px`,
                  width: `${Math.max(0, (bandLeftPx - leftMarginPx) * scale)}px`,
                }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 bg-muted/55 dark:bg-muted/35"
                style={{
                  left: `${bandRightPx * scale}px`,
                  width: `${Math.max(0, (pageWidthPx - rightMarginPx - bandRightPx) * scale)}px`,
                }}
              />
            </>
          )}

          {/* Tick marks and unit numbers */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            data-slot="page-ruler-ticks"
          >
            {ticks.map((tick, index) => (
              <div
                key={`${tick.kind}-${index}`}
                className="absolute bottom-0 -translate-x-1/2"
                style={{ left: `${tick.xPx * scale}px` }}
              >
                {tick.label && (
                  <span className="absolute -top-[13px] left-1/2 -translate-x-1/2 text-[9px] leading-none font-medium text-muted-foreground tabular-nums">
                    {tick.label}
                  </span>
                )}
                <div
                  className={cn(
                    'w-px bg-border/90',
                    tick.kind === 'major'
                      ? 'h-2 bg-muted-foreground/45'
                      : tick.kind === 'half'
                        ? 'h-1.5 bg-muted-foreground/35'
                        : 'h-1'
                  )}
                />
              </div>
            ))}
          </div>

          {paginationInstalled && marginHandle('left')}
          {paginationInstalled && marginHandle('right')}

          {indentInstalled && (
            <>
              {indentHandle(
                'first-line',
                firstLinePageX,
                leftIndentPx + firstLineOffsetPx
              )}
              {indentHandle('left-indent', leftIndentPageX, leftIndentPx)}
              {indentHandle('right-indent', rightIndentPageX, rightIndentPx)}

              {renderedTabStops.map(({ index, stop }) => {
                const label = `${TAB_STOP_LABELS[stop.alignment]} tab stop`;
                const isDragging =
                  dragPreview?.handle === 'tab-stop' &&
                  dragPreview.tabStopIndex === index;

                return (
                  <div
                    key={index}
                    aria-disabled={readOnly || undefined}
                    aria-label={label}
                    aria-orientation="horizontal"
                    aria-roledescription="tab stop"
                    aria-valuemax={Math.round(bandWidthPx)}
                    aria-valuemin={0}
                    aria-valuenow={Math.round(stop.positionPx)}
                    aria-valuetext={`${label} at ${formatRulerMeasurement(stop.positionPx, unit)}`}
                    className={cn(
                      'group absolute bottom-0 z-30 flex h-3 w-3 -translate-x-1/2 items-end justify-center rounded-[2px] text-foreground/80 outline-none hover:text-[var(--brand-active,var(--primary))] focus-visible:ring-1 focus-visible:ring-ring dark:hover:text-primary',
                      isDragging &&
                        'text-[var(--brand-active,var(--primary))] dark:text-primary',
                      readOnly ? 'cursor-default' : 'cursor-ew-resize'
                    )}
                    data-slot="page-ruler-tab-stop"
                    data-state={isDragging ? 'dragging' : 'idle'}
                    data-tab-stop-alignment={stop.alignment}
                    onKeyDown={(event) => handleTabStopKeyDown(index, event)}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerDown={(event) => beginTabStopDrag(index, event)}
                    role="slider"
                    style={{
                      left: `${(bandLeftPx + Math.min(bandWidthPx, stop.positionPx)) * scale}px`,
                    }}
                    tabIndex={readOnly ? -1 : 0}
                    title={`${label} (${formatRulerMeasurement(stop.positionPx, unit)}). Drag down to remove.`}
                  >
                    <TabStopGlyph alignment={stop.alignment} />
                  </div>
                );
              })}

              {canEditIndents && (
                <button
                  aria-haspopup="menu"
                  aria-label="Add tab stop"
                  className="sr-only absolute bottom-0 z-40 h-4 rounded-sm bg-popover px-1 text-[10px] leading-none text-popover-foreground outline-none focus-visible:not-sr-only focus-visible:ring-1 focus-visible:ring-ring"
                  data-slot="page-ruler-add-tab-stop"
                  onClick={() => openTabMenuAt(nextDefaultTabPx)}
                  onMouseDown={(event) => event.preventDefault()}
                  style={{
                    left: `${(bandLeftPx + nextDefaultTabPx) * scale}px`,
                  }}
                  type="button"
                >
                  Add tab stop
                </button>
              )}

              {tabMenuPositionPx !== null && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 h-px w-px"
                  data-slot="page-ruler-tab-menu-anchor"
                  ref={setTabMenuAnchor}
                  style={{
                    left: `${(bandLeftPx + tabMenuPositionPx) * scale}px`,
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>

      <FloatingPopover
        onOpenChange={(open) => {
          if (!open) setTabMenuPositionPx(null);
        }}
        open={tabMenuPositionPx !== null && tabMenuAnchor !== null}
      >
        <FloatingPopoverAnchor element={tabMenuAnchor} />
        <FloatingPopoverContent
          align="start"
          aria-label="Add tab stop"
          className="w-52 p-1"
          data-slot="page-ruler-tab-menu"
          role="menu"
        >
          <div className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground tabular-nums">
            {formatRulerMeasurement(tabMenuPositionPx ?? 0, unit)}
          </div>
          {TAB_STOP_ALIGNMENTS.map((alignment) => (
            <button
              key={alignment}
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm text-popover-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground"
              data-tab-stop-alignment={alignment}
              onClick={() => addTabStop(alignment)}
              role="menuitem"
              type="button"
            >
              <TabStopGlyph
                alignment={alignment}
                className="size-3 text-muted-foreground"
              />
              Add {TAB_STOP_LABELS[alignment].toLowerCase()} tab stop
            </button>
          ))}
        </FloatingPopoverContent>
      </FloatingPopover>

      {/* Compact unit toggle chip pinned at right edge */}
      <button
        aria-label={`Ruler units: ${unit}. Switch to ${unit === 'in' ? 'cm' : 'in'}`}
        className="absolute right-1.5 z-30 hidden h-4 cursor-pointer items-center rounded border border-border/70 bg-background/90 px-1 text-[10px] leading-none font-medium text-muted-foreground uppercase transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring sm:inline-flex"
        data-slot="page-ruler-unit-toggle"
        onClick={toggleUnit}
        onMouseDown={(event) => event.preventDefault()}
        title={`Switch ruler units to ${unit === 'in' ? 'cm' : 'in'}`}
        type="button"
      >
        {unit}
      </button>

      {/* Live vertical guide line and numeric readout during drag */}
      {dragPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-50"
            data-ruler-guide={dragPreview.handle}
            data-slot="page-ruler-guide"
            style={{
              height: `${Math.max(120, (barBounds?.guideBottom ?? 600) - (barBounds?.barTop ?? 0))}px`,
              left: `${guideViewportX ?? dragPreview.guidePageX * scale}px`,
              top: `${barBounds?.barTop ?? 0}px`,
            }}
          >
            <div
              className={cn(
                'h-full w-px border-l border-dashed',
                dragPreview.removingTabStop
                  ? 'border-muted-foreground/50'
                  : 'border-primary/80'
              )}
            />
            <div
              className="absolute top-7 left-2 rounded-md border border-border bg-popover px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-popover-foreground tabular-nums shadow-sm"
              data-slot="page-ruler-readout"
            >
              {dragPreview.readout}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

type VerticalHandle = 'bottom-margin' | 'top-margin';

const getVerticalHandleLabel = (handle: VerticalHandle) =>
  handle === 'top-margin' ? 'Top margin' : 'Bottom margin';

type VerticalHostBounds = Readonly<{
  rootBottom: number;
  rootHeight: number;
  rootLeft: number;
  rootTop: number;
  scrollBottom: number | null;
  scrollTop: number | null;
}>;

/**
 * Vertical page ruler for paged layouts: subscribes to the active visible
 * page's live `PageBox` (`pageRect`, rendered top/bottom `margins`, `clipRect`,
 * and `scaleY`), moves with the page as the viewport scrolls, and drags or
 * keys top and bottom margins into `paginationPageField`.
 */
export function PageVerticalRuler({
  className,
  minContentHeightPx = DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  scrollContainerRef,
  snapPx: snapPxOverride,
  unit = 'in',
  zoom: zoomProp,
}: PageVerticalRulerProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const layout = usePageLayout();
  const paginationInstalled = hasPlugin(editor, PaginationPlugin);
  const pageBox = usePageBox({
    enabled: Boolean(paginationInstalled && layout && layout.pages.length > 0),
    pageIndex: 'visible',
  });
  const snapPx = snapPxOverride ?? getDefaultRulerSnapPx(unit);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const cleanupDragRef = React.useRef<(() => void) | null>(null);
  const [hostBounds, setHostBounds] = React.useState<VerticalHostBounds | null>(
    null
  );
  const [drag, setDrag] = React.useState<Readonly<{
    handle: VerticalHandle;
    marginPx: number;
    readout: string;
  }> | null>(null);

  React.useLayoutEffect(() => {
    if (!paginationInstalled || !layout || layout.pages.length === 0) {
      return undefined;
    }

    const measureHost = () => {
      const root = rootRef.current;

      if (!root) {
        setHostBounds((prev) => (prev === null ? prev : null));
        return;
      }

      const rootRect = root.getBoundingClientRect();
      const scrollRect =
        scrollContainerRef?.current?.getBoundingClientRect() ?? null;
      const measuredScrollRect =
        scrollRect && (scrollRect.width > 0 || scrollRect.height > 0)
          ? scrollRect
          : null;
      const next: VerticalHostBounds = {
        rootBottom: rootRect.bottom,
        rootHeight: rootRect.height,
        rootLeft: rootRect.left,
        rootTop: rootRect.top,
        scrollBottom: measuredScrollRect ? measuredScrollRect.bottom : null,
        scrollTop: measuredScrollRect ? measuredScrollRect.top : null,
      };

      setHostBounds((prev) =>
        prev &&
        Math.abs(prev.rootTop - next.rootTop) < 0.5 &&
        Math.abs(prev.rootBottom - next.rootBottom) < 0.5 &&
        Math.abs(prev.rootHeight - next.rootHeight) < 0.5 &&
        Math.abs(prev.rootLeft - next.rootLeft) < 0.5 &&
        prev.scrollTop === next.scrollTop &&
        prev.scrollBottom === next.scrollBottom
          ? prev
          : next
      );
    };

    measureHost();

    const unobserve = observeRulerResize(
      [rootRef.current, scrollContainerRef?.current],
      measureHost
    );

    window.addEventListener('resize', measureHost, { passive: true });

    return () => {
      unobserve();
      window.removeEventListener('resize', measureHost);
    };
  }, [layout, pageBox, paginationInstalled, scrollContainerRef]);

  React.useEffect(
    () => () => {
      cleanupDragRef.current?.();
    },
    []
  );

  const activePageIndex =
    layout && layout.pages.length > 0
      ? Math.max(0, Math.min(pageBox?.pageIndex ?? 0, layout.pages.length - 1))
      : 0;
  const page =
    layout && layout.pages.length > 0
      ? (layout.pages[activePageIndex] ?? null)
      : null;

  if (!layout || !page || !paginationInstalled) return null;

  const scale = resolveRulerScale(pageBox?.effectiveScale, zoomProp);
  const pageHeightPx = page.height;
  const topMarginPx = page.contentRect.top;
  const bottomMarginPx = Math.max(
    0,
    page.height - (page.contentRect.top + page.contentRect.height)
  );
  const shownTop = drag?.handle === 'top-margin' ? drag.marginPx : topMarginPx;
  const shownBottom =
    drag?.handle === 'bottom-margin' ? drag.marginPx : bottomMarginPx;
  const ticks = buildRulerTicks(pageHeightPx, shownTop, unit);
  const majorPx = unit === 'cm' ? RULER_PX_PER_CM : RULER_PX_PER_INCH;

  // In a real browser (non-zero host height), wait for live `pageBox` geometry
  // instead of painting a viewport-pinned fallback track at y=0.
  const waitingForPageBox =
    pageBox === null && Boolean(hostBounds && hostBounds.rootHeight > 0);
  const rootTop = hostBounds?.rootTop ?? 0;
  const rootBottom = hostBounds?.rootBottom ?? 0;
  const rootHeight = hostBounds?.rootHeight ?? 0;
  const rawClipTop = hostBounds?.scrollTop ?? pageBox?.clipRect?.top ?? rootTop;
  const rawClipBottom =
    hostBounds?.scrollBottom ?? pageBox?.clipRect?.bottom ?? rootBottom;
  const clipTopViewport =
    rootHeight > 0 ? Math.max(rawClipTop, rootTop) : rawClipTop;
  const clipBottomViewport =
    rootHeight > 0 ? Math.min(rawClipBottom, rootBottom) : rawClipBottom;
  const hasViewportClip =
    hostBounds !== null &&
    (rootHeight > 0 ||
      hostBounds.scrollTop !== null ||
      pageBox?.clipRect !== null);
  const viewportTopPx = hasViewportClip ? clipTopViewport - rootTop : 0;
  const viewportHeightPx = hasViewportClip
    ? Math.max(0, clipBottomViewport - clipTopViewport)
    : 0;
  const trackTopPx = pageBox ? pageBox.pageRect.top - clipTopViewport : 0;
  const trackHeightPx = pageBox
    ? pageBox.pageRect.height
    : pageHeightPx * scale;
  const topMarginZoneHeightPx =
    drag?.handle === 'top-margin'
      ? drag.marginPx * scale
      : pageBox
        ? pageBox.margins.top
        : shownTop * scale;
  const bottomMarginZoneHeightPx =
    drag?.handle === 'bottom-margin'
      ? drag.marginPx * scale
      : pageBox
        ? pageBox.margins.bottom
        : shownBottom * scale;

  const clampMargin = (handle: VerticalHandle, rawPx: number, free = false) =>
    clampRulerMarginPx({
      free,
      minContentWidthPx: minContentHeightPx,
      otherMarginPx: handle === 'top-margin' ? bottomMarginPx : topMarginPx,
      pageWidthPx: pageHeightPx,
      rawPx,
      snapPx,
    });

  const commit = (handle: VerticalHandle, nextPx: number) => {
    const current = handle === 'top-margin' ? topMarginPx : bottomMarginPx;

    if (readOnly || Math.abs(nextPx - current) <= 0.01) return;
    commitPageMargin(
      editor,
      page.sectionIndex,
      handle === 'top-margin' ? 'top' : 'bottom',
      nextPx
    );
  };

  const beginDrag = (
    handle: VerticalHandle,
    event: React.PointerEvent<HTMLElement>
  ) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in unit tests do not register active pointers.
    }

    cleanupDragRef.current?.();

    const startClientY = event.clientY;
    const startPx = handle === 'top-margin' ? topMarginPx : bottomMarginPx;
    const direction = handle === 'top-margin' ? 1 : -1;
    const compute = (clientY: number, free: boolean) => {
      const marginPx = clampMargin(
        handle,
        startPx + (direction * (clientY - startClientY)) / scale,
        free
      );

      return {
        handle,
        marginPx,
        readout: `${getVerticalHandleLabel(handle)}: ${formatRulerMeasurement(marginPx, unit)}`,
      };
    };
    let latest = compute(startClientY, event.altKey);

    setDrag(latest);

    const onPointerMove = (moveEvent: PointerEvent) => {
      latest = compute(moveEvent.clientY, moveEvent.altKey);
      setDrag(latest);
    };
    const finish = (shouldCommit: boolean) => {
      cleanup();
      setDrag(null);
      if (shouldCommit) commit(handle, latest.marginPx);
    };
    const onPointerUp = (upEvent: PointerEvent) => {
      latest = compute(upEvent.clientY, upEvent.altKey);
      finish(true);
    };
    const onPointerCancel = () => finish(false);
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        finish(false);
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      if (cleanupDragRef.current === cleanup) cleanupDragRef.current = null;
    };

    cleanupDragRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  const handleKeyDown = (
    handle: VerticalHandle,
    event: React.KeyboardEvent<HTMLElement>
  ) => {
    if (event.key === 'Escape') {
      if (drag) return;
      event.preventDefault();
      focusEditorFromRuler(editor, event.currentTarget);
      return;
    }
    if (readOnly) return;

    const deltaPx = getRulerKeyDeltaPx(event, {
      axis: 'y',
      extentPx: pageHeightPx,
      majorPx,
      stepPx: snapPx,
      valueDirection: handle === 'top-margin' ? 1 : -1,
    });

    if (deltaPx === null) return;
    event.preventDefault();
    const current = handle === 'top-margin' ? topMarginPx : bottomMarginPx;

    commit(
      handle,
      clampMargin(
        handle,
        current + (handle === 'top-margin' ? deltaPx : -deltaPx)
      )
    );
  };

  const handleSlider = (handle: VerticalHandle) => {
    const valuePx = handle === 'top-margin' ? shownTop : shownBottom;
    const otherPx = handle === 'top-margin' ? shownBottom : shownTop;
    const edgePx =
      handle === 'top-margin'
        ? topMarginZoneHeightPx
        : Math.max(0, trackHeightPx - bottomMarginZoneHeightPx);

    return (
      <div
        aria-disabled={readOnly || undefined}
        aria-label={getVerticalHandleLabel(handle)}
        aria-orientation="vertical"
        aria-valuemax={Math.round(
          Math.max(0, pageHeightPx - otherPx - minContentHeightPx)
        )}
        aria-valuemin={0}
        aria-valuenow={Math.round(valuePx)}
        aria-valuetext={formatRulerMeasurement(valuePx, unit)}
        className={cn(
          'group absolute inset-x-0 z-20 flex h-2.5 -translate-y-1/2 items-center outline-none',
          readOnly ? 'cursor-default' : 'cursor-ns-resize'
        )}
        data-ruler-handle={handle}
        data-slot="page-vertical-ruler-handle"
        data-state={drag?.handle === handle ? 'dragging' : 'idle'}
        onKeyDown={(event) => handleKeyDown(handle, event)}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => beginDrag(handle, event)}
        role="slider"
        style={{ top: `${edgePx}px` }}
        tabIndex={readOnly ? -1 : 0}
        title={`${getVerticalHandleLabel(handle)} (${formatRulerMeasurement(valuePx, unit)})`}
      >
        <span
          aria-hidden="true"
          className={cn(
            'ml-auto h-px w-2 bg-border transition-[width,background-color] group-hover:w-full group-hover:bg-primary group-focus-visible:h-0.5 group-focus-visible:w-full group-focus-visible:bg-ring',
            drag?.handle === handle && 'w-full bg-primary'
          )}
        />
      </div>
    );
  };

  const guideViewportY = drag
    ? (pageBox?.pageRect.top ?? rootTop) +
      (drag.handle === 'top-margin'
        ? drag.marginPx
        : pageHeightPx - drag.marginPx) *
        scale
    : null;

  return (
    <div
      aria-label="Vertical page ruler"
      className={cn(
        'pointer-events-none absolute inset-y-0 left-0 z-20 hidden w-5 select-none md:flex print:hidden',
        className
      )}
      data-page-index={String(activePageIndex)}
      data-ruler-dragging={drag?.handle}
      data-ruler-scale={String(Math.round(scale * 1000) / 1000)}
      data-ruler-unit={unit}
      data-slot="page-vertical-ruler"
      ref={rootRef}
      role="region"
    >
      <div
        className="absolute inset-x-0 overflow-hidden"
        data-slot="page-vertical-ruler-viewport"
        style={
          hasViewportClip
            ? {
                height: `${viewportHeightPx}px`,
                top: `${viewportTopPx}px`,
              }
            : { inset: 0 }
        }
      >
        {!waitingForPageBox && (
          <div
            className="pointer-events-auto absolute inset-x-0 border-y border-r border-border/80 bg-background dark:bg-card"
            data-slot="page-vertical-ruler-track"
            style={{
              height: `${trackHeightPx}px`,
              top: `${trackTopPx}px`,
            }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 bg-muted/80 dark:bg-muted/45"
              data-slot="page-vertical-ruler-top-margin-zone"
              style={{ height: `${topMarginZoneHeightPx}px` }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 bg-muted/80 dark:bg-muted/45"
              data-slot="page-vertical-ruler-bottom-margin-zone"
              style={{ height: `${bottomMarginZoneHeightPx}px` }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              data-slot="page-vertical-ruler-ticks"
            >
              {ticks.map((tick, index) => (
                <div
                  key={`${tick.kind}-${index}`}
                  className="absolute right-0 -translate-y-1/2"
                  style={{ top: `${tick.xPx * scale}px` }}
                >
                  {tick.label && (
                    <span className="absolute top-1/2 right-[11px] -translate-y-1/2 text-[9px] leading-none font-medium text-muted-foreground tabular-nums">
                      {tick.label}
                    </span>
                  )}
                  <div
                    className={cn(
                      'h-px bg-border/90',
                      tick.kind === 'major'
                        ? 'w-2 bg-muted-foreground/45'
                        : tick.kind === 'half'
                          ? 'w-1.5 bg-muted-foreground/35'
                          : 'w-1'
                    )}
                  />
                </div>
              ))}
            </div>
            {handleSlider('top-margin')}
            {handleSlider('bottom-margin')}
          </div>
        )}
      </div>

      {drag &&
        guideViewportY !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed right-0 z-50"
            data-ruler-guide={drag.handle}
            data-slot="page-vertical-ruler-guide"
            style={{
              left: `${hostBounds?.rootLeft ?? 0}px`,
              top: `${guideViewportY}px`,
            }}
          >
            <div className="h-px w-full border-t border-dashed border-primary/80" />
            <div
              className="absolute top-2 left-6 rounded-md border border-border bg-popover px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-popover-foreground tabular-nums shadow-sm"
              data-slot="page-vertical-ruler-readout"
            >
              {drag.readout}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
