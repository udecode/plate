'use client';

import { cn } from 'cn';
import {
  ElementApi,
  type NodeKey,
  PLUGINS,
  type Element as PlateElement,
} from 'platejs';
import {
  type PageMargins,
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
} from 'platejs/pagination';
import { PaginationPlugin, usePageLayout } from 'platejs/pagination/react';
import {
  IndentPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

export type RulerUnit = 'cm' | 'in';

export type RulerHandleKind =
  | 'first-line'
  | 'left-indent'
  | 'left-margin'
  | 'right-indent'
  | 'right-margin';

export type PageRulerProps = Readonly<{
  className?: string;
  minContentWidthPx?: number;
  onUnitChange?: (unit: RulerUnit) => void;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  snapPx?: number;
  unit?: RulerUnit;
  zoom?: number;
}>;

export const RULER_PX_PER_INCH = 96;
export const RULER_PX_PER_CM = 96 / 2.54;
export const DEFAULT_RULER_MIN_CONTENT_WIDTH_PX = 96;

type NormalizedMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type ParagraphIndentSnapshot = Readonly<{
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
  rightIndentPx: number;
  rightMarginPx: number;
}>;

type TrackGeometry = Readonly<{
  barBottom: number;
  barLeft: number;
  barTop: number;
  guideBottom: number;
  scale: number;
  trackLeftPx: number | null;
}>;

const DEFAULT_MARGINS: NormalizedMargins = {
  bottom: 72,
  left: 72,
  right: 72,
  top: 72,
};

const normalizeMargins = (
  margins: PageMargins | undefined
): NormalizedMargins =>
  margins === undefined
    ? DEFAULT_MARGINS
    : typeof margins === 'number'
      ? { bottom: margins, left: margins, right: margins, top: margins }
      : {
          bottom: margins.bottom,
          left: margins.left,
          right: margins.right,
          top: margins.top,
        };

export function getDefaultRulerSnapPx(unit: RulerUnit): number {
  return unit === 'cm' ? RULER_PX_PER_CM / 4 : RULER_PX_PER_INCH / 8;
}

export function snapRulerPx(px: number, snapPx: number, free = false): number {
  if (free || !Number.isFinite(snapPx) || snapPx <= 0) {
    return Math.round(px);
  }

  return Math.round(Math.round(px / snapPx) * snapPx * 100) / 100;
}

export function formatRulerMeasurement(px: number, unit: RulerUnit): string {
  const safePx = Number.isFinite(px) ? Math.max(0, px) : 0;

  return unit === 'cm'
    ? `${(safePx / RULER_PX_PER_CM).toFixed(2)} cm`
    : `${(safePx / RULER_PX_PER_INCH).toFixed(2)} in`;
}

export function clampRulerMarginPx({
  minContentWidthPx = DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  otherMarginPx,
  pageWidthPx,
  rawPx,
  snapPx,
  free = false,
}: Readonly<{
  free?: boolean;
  minContentWidthPx?: number;
  otherMarginPx: number;
  pageWidthPx: number;
  rawPx: number;
  snapPx: number;
}>): number {
  const safeMinContent = Math.min(Math.max(1, minContentWidthPx), pageWidthPx);
  const maxMargin = Math.max(0, pageWidthPx - otherMarginPx - safeMinContent);
  const snapped = snapRulerPx(rawPx, snapPx, free);

  return Math.max(0, Math.min(maxMargin, snapped));
}

export function computeParagraphIndentDrag({
  bandWidthPx,
  deltaPx,
  free = false,
  handle,
  indentMax,
  isList,
  offsetPx,
  snapPx,
  start,
}: Readonly<{
  bandWidthPx: number;
  deltaPx: number;
  free?: boolean;
  handle: 'first-line' | 'left-indent' | 'right-indent';
  indentMax: number | null;
  isList: boolean;
  offsetPx: number;
  snapPx: number;
  start: Readonly<{
    firstLineOffsetPx: number;
    leftIndentPx: number;
    listLevel: number;
    rightIndentPx: number;
  }>;
}>): Readonly<{
  firstLineOffsetPx: number;
  guideBandOffsetPx: number;
  leftIndentPx: number;
  listLevel: number;
  readoutPx: number;
  rightIndentPx: number;
}> {
  const safeBandWidth = Math.max(1, bandWidthPx);
  const minParagraphWidth = Math.min(48, Math.max(24, safeBandWidth * 0.25));
  const safeOffset = offsetPx > 0 ? offsetPx : 24;

  if (handle === 'left-indent') {
    if (isList) {
      const maxLeft = Math.max(
        safeOffset,
        safeBandWidth - start.rightIndentPx - minParagraphWidth
      );
      const maxLevelByWidth = Math.max(1, Math.floor(maxLeft / safeOffset));
      const maxLevel =
        indentMax !== null && indentMax > 0
          ? Math.min(maxLevelByWidth, Math.trunc(indentMax))
          : maxLevelByWidth;
      const nextLevel = Math.max(
        1,
        Math.min(
          maxLevel,
          Math.round((start.leftIndentPx + deltaPx) / safeOffset)
        )
      );
      const nextLeft = nextLevel * safeOffset;

      return {
        firstLineOffsetPx: -safeOffset,
        guideBandOffsetPx: nextLeft,
        leftIndentPx: nextLeft,
        listLevel: nextLevel,
        readoutPx: nextLeft,
        rightIndentPx: start.rightIndentPx,
      };
    }

    const minLeft = Math.max(0, -start.firstLineOffsetPx);
    const maxByBody = Math.max(
      0,
      safeBandWidth - start.rightIndentPx - minParagraphWidth
    );
    const maxByFirstLine = Math.max(
      0,
      safeBandWidth -
        start.rightIndentPx -
        minParagraphWidth -
        start.firstLineOffsetPx
    );
    const maxByIndentMax =
      indentMax !== null && indentMax >= 0
        ? indentMax * safeOffset
        : Number.POSITIVE_INFINITY;
    const maxLeft = Math.max(
      minLeft,
      Math.min(maxByBody, maxByFirstLine, maxByIndentMax)
    );
    const snapped = snapRulerPx(start.leftIndentPx + deltaPx, snapPx, free);
    const nextLeft = Math.max(minLeft, Math.min(maxLeft, snapped));

    return {
      firstLineOffsetPx: start.firstLineOffsetPx,
      guideBandOffsetPx: nextLeft,
      leftIndentPx: nextLeft,
      listLevel: start.listLevel,
      readoutPx: nextLeft,
      rightIndentPx: start.rightIndentPx,
    };
  }

  if (handle === 'first-line') {
    if (isList) {
      const absPx = Math.max(0, start.leftIndentPx + start.firstLineOffsetPx);

      return {
        firstLineOffsetPx: start.firstLineOffsetPx,
        guideBandOffsetPx: absPx,
        leftIndentPx: start.leftIndentPx,
        listLevel: start.listLevel,
        readoutPx: absPx,
        rightIndentPx: start.rightIndentPx,
      };
    }

    const startAbs = start.leftIndentPx + start.firstLineOffsetPx;
    const maxAbs = Math.max(
      0,
      safeBandWidth - start.rightIndentPx - minParagraphWidth
    );
    const snappedAbs = snapRulerPx(startAbs + deltaPx, snapPx, free);
    const nextAbs = Math.max(0, Math.min(maxAbs, snappedAbs));
    const nextOffset = Math.round((nextAbs - start.leftIndentPx) * 100) / 100;

    return {
      firstLineOffsetPx: nextOffset,
      guideBandOffsetPx: nextAbs,
      leftIndentPx: start.leftIndentPx,
      listLevel: start.listLevel,
      readoutPx: nextAbs,
      rightIndentPx: start.rightIndentPx,
    };
  }

  const maxLeftEdge = Math.max(
    start.leftIndentPx,
    start.leftIndentPx + start.firstLineOffsetPx
  );
  const maxRight = Math.max(0, safeBandWidth - maxLeftEdge - minParagraphWidth);
  const snappedRight = snapRulerPx(start.rightIndentPx - deltaPx, snapPx, free);
  const nextRight = Math.max(0, Math.min(maxRight, snappedRight));

  return {
    firstLineOffsetPx: start.firstLineOffsetPx,
    guideBandOffsetPx: safeBandWidth - nextRight,
    leftIndentPx: start.leftIndentPx,
    listLevel: start.listLevel,
    readoutPx: nextRight,
    rightIndentPx: nextRight,
  };
}

function buildRulerTicks(
  pageWidthPx: number,
  originPx: number,
  unit: RulerUnit
) {
  const majorStep = unit === 'cm' ? RULER_PX_PER_CM : RULER_PX_PER_INCH;
  const subDivisions = unit === 'cm' ? 4 : 8;
  const minorStep = majorStep / subDivisions;
  const minIndex = Math.ceil(-originPx / minorStep);
  const maxIndex = Math.floor((pageWidthPx - originPx) / minorStep);
  const ticks: Array<{
    kind: 'half' | 'major' | 'minor';
    label?: string;
    xPx: number;
  }> = [];

  for (let i = minIndex; i <= maxIndex; i += 1) {
    const xPx = originPx + i * minorStep;

    if (xPx < 0 || xPx > pageWidthPx) continue;
    const remainder = Math.abs(i) % subDivisions;

    if (remainder === 0) {
      const majorValue = Math.abs(Math.round(i / subDivisions));
      const nearEdge = xPx < 8 || xPx > pageWidthPx - 8;

      ticks.push({
        kind: 'major',
        label: majorValue === 0 || nearEdge ? undefined : String(majorValue),
        xPx,
      });
    } else if (remainder === subDivisions / 2) {
      ticks.push({ kind: 'half', xPx });
    } else {
      ticks.push({ kind: 'minor', xPx });
    }
  }

  return ticks;
}

const isScrollableElement = (el: HTMLElement): boolean => {
  const style = window.getComputedStyle(el);

  return (
    /(auto|scroll|overlay)/.test(style.overflowX) ||
    /(auto|scroll|overlay)/.test(style.overflowY)
  );
};

const isTableCellNode = (node: unknown): node is PlateElement =>
  ElementApi.isElement(node) &&
  (node.type === PLUGINS.tableCell || node.type === 'tableHeaderCell');

const HANDLE_LABELS: Readonly<Record<RulerHandleKind, string>> = {
  'first-line': 'First line',
  'left-indent': 'Left indent',
  'left-margin': 'Left margin',
  'right-indent': 'Right indent',
  'right-margin': 'Right margin',
};

const formatHandleReadout = (
  handle: RulerHandleKind,
  valuePx: number,
  unit: RulerUnit
): string =>
  `${HANDLE_LABELS[handle]}: ${formatRulerMeasurement(valuePx, unit)}`;

const subscribeRulerObservers = ({
  bar,
  editable,
  measure,
  scheduleMeasure,
  scrollContainer,
}: Readonly<{
  bar: HTMLElement | null;
  editable: HTMLElement | null;
  measure: () => void;
  scheduleMeasure: () => void;
  scrollContainer: HTMLElement | null;
}>): (() => void) => {
  const observer =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleMeasure)
      : null;

  if (observer) {
    if (bar) observer.observe(bar);
    if (editable) observer.observe(editable);
    // The paged shell can narrow without resizing the sheet, such as when the
    // floating discussion column makes room, which still moves the page.
    if (editable?.parentElement) observer.observe(editable.parentElement);
    if (scrollContainer) observer.observe(scrollContainer);
  }

  const scrollTargets = new Set<EventTarget>();

  if (scrollContainer) {
    scrollTargets.add(scrollContainer);
  }

  let cursor = editable?.parentElement ?? null;
  const zoomObservers: MutationObserver[] = [];

  while (cursor && cursor !== document.documentElement) {
    if (isScrollableElement(cursor)) {
      scrollTargets.add(cursor);
    }
    if (
      cursor.hasAttribute('data-editor-zoom') ||
      cursor.hasAttribute('data-page-zoom') ||
      cursor.hasAttribute('data-paper-zoom-content')
    ) {
      const mut = new MutationObserver(scheduleMeasure);

      mut.observe(cursor, {
        attributeFilter: ['data-editor-zoom', 'data-page-zoom', 'style'],
        attributes: true,
      });
      zoomObservers.push(mut);
    }
    cursor = cursor.parentElement;
  }

  scrollTargets.add(window);
  for (const target of scrollTargets) {
    target.addEventListener('scroll', measure, { passive: true });
  }
  window.addEventListener('resize', scheduleMeasure, { passive: true });

  return () => {
    observer?.disconnect();
    for (const mut of zoomObservers) mut.disconnect();
    for (const target of scrollTargets) {
      target.removeEventListener('scroll', measure);
    }
    window.removeEventListener('resize', scheduleMeasure);
  };
};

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
  const [activePageIndex, setActivePageIndex] = React.useState(0);
  const [measuredBand, setMeasuredBand] = React.useState<BandMetrics | null>(
    null
  );
  const [geometry, setGeometry] = React.useState<TrackGeometry>({
    barBottom: 0,
    barLeft: 0,
    barTop: 0,
    guideBottom: 0,
    scale: zoomProp && zoomProp > 0 ? zoomProp : 1,
    trackLeftPx: null,
  });

  const indentInstalled = editor.plugin(IndentPlugin).installed;
  const paginationInstalled = editor.plugin(PaginationPlugin).installed;

  const paragraph = useEditorSelector(
    (current): ParagraphIndentSnapshot => {
      const selection = current.read.selection();
      const blocks = selection
        ? current.read.nodes.blocks({ mode: 'lowest' })
        : [];
      const fallbackChild = current.read.children()[0];
      const targetBlock =
        blocks[0]?.[0] ??
        (ElementApi.isElement(fallbackChild) ? fallbackChild : null);
      const cellEntry = selection
        ? current.read.nodes.above({ match: isTableCellNode })
        : undefined;
      const tableCellKey =
        cellEntry && ElementApi.isElement(cellEntry[0])
          ? current.key(cellEntry[0])
          : null;
      const targetBlockKey =
        targetBlock && ElementApi.isElement(targetBlock)
          ? current.key(targetBlock)
          : null;
      const hasIndent = current.plugin(IndentPlugin).installed;
      const { indentMax = null, offset = 24 } = hasIndent
        ? current.plugin(IndentPlugin).store.get()
        : { indentMax: null, offset: 24 };
      const offsetPx = typeof offset === 'number' && offset > 0 ? offset : 24;

      if (!targetBlock || !ElementApi.isElement(targetBlock)) {
        return {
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
      };
    },
    { dependsOn: ['document', 'selection'] }
  );

  const activePage =
    layout && layout.pages.length > 0
      ? (layout.pages[Math.min(activePageIndex, layout.pages.length - 1)] ??
        layout.pages[0])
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

    const measure = () => {
      const bar = barRef.current;
      const editable = editor.api.dom.editable();
      const fallbackScale =
        zoomProp && Number.isFinite(zoomProp) && zoomProp > 0 ? zoomProp : 1;

      if (!bar || !editable) {
        setGeometry((prev) =>
          prev.scale === fallbackScale && prev.trackLeftPx === null
            ? prev
            : {
                ...prev,
                scale: fallbackScale,
                trackLeftPx: null,
              }
        );
        return;
      }

      const barRect = bar.getBoundingClientRect();
      const editableRect = editable.getBoundingClientRect();
      const basePageWidth =
        layout.pages[Math.min(activePageIndex, layout.pages.length - 1)]
          ?.width ??
        layout.pages[0]?.width ??
        816;
      const hasDomRect = editableRect.width > 0 && barRect.width > 0;
      const nextScale =
        hasDomRect && basePageWidth > 0
          ? Math.max(0.1, Math.min(4, editableRect.width / basePageWidth))
          : fallbackScale;
      const nextTrackLeft = hasDomRect
        ? editableRect.left - barRect.left
        : null;
      const scrollEl = scrollContainerRef?.current;
      const scrollRect = scrollEl?.getBoundingClientRect();
      const nextGuideBottom =
        scrollRect && scrollRect.bottom > barRect.bottom
          ? scrollRect.bottom
          : typeof window !== 'undefined'
            ? window.innerHeight
            : barRect.bottom + 600;

      setGeometry((prev) =>
        Math.abs(prev.scale - nextScale) < 1e-4 &&
        prev.trackLeftPx === nextTrackLeft &&
        Math.abs(prev.barLeft - barRect.left) < 0.5 &&
        Math.abs(prev.barTop - barRect.top) < 0.5 &&
        Math.abs(prev.barBottom - barRect.bottom) < 0.5 &&
        Math.abs(prev.guideBottom - nextGuideBottom) < 0.5
          ? prev
          : {
              barBottom: barRect.bottom,
              barLeft: barRect.left,
              barTop: barRect.top,
              guideBottom: nextGuideBottom,
              scale: nextScale,
              trackLeftPx: nextTrackLeft,
            }
      );

      // Resolve active page index and active band (table cell / multi-column / page).
      let resolvedPageIdx = 0;
      const targetEl = paragraph.targetBlockKey
        ? editor.api.dom.resolveDOMNode(paragraph.targetBlockKey)
        : null;

      if (targetEl && hasDomRect) {
        const blockRect = targetEl.getBoundingClientRect();
        const blockY = (blockRect.top - editableRect.top) / nextScale;
        const matchedIdx = layout.pages.findIndex(
          (page) => blockY >= page.top - 4 && blockY <= page.top + page.height
        );

        if (matchedIdx !== -1) {
          resolvedPageIdx = matchedIdx;
        }
      }

      setActivePageIndex((prev) =>
        prev === resolvedPageIdx ? prev : resolvedPageIdx
      );

      const page = layout.pages[resolvedPageIdx] ?? layout.pages[0];

      if (!page) {
        setMeasuredBand(null);
        return;
      }

      if (paragraph.tableCellKey && hasDomRect) {
        const cellEl = editor.api.dom.resolveDOMNode(paragraph.tableCellKey);

        if (cellEl) {
          const cellRect = cellEl.getBoundingClientRect();
          const style = window.getComputedStyle(cellEl);
          const padLeft = Number.parseFloat(style.paddingLeft) || 0;
          const padRight = Number.parseFloat(style.paddingRight) || 0;
          const cellLeft = Math.max(
            0,
            Math.min(
              page.width,
              (cellRect.left - editableRect.left) / nextScale + padLeft
            )
          );
          const cellRight = Math.max(
            cellLeft + 24,
            Math.min(
              page.width,
              (cellRect.right - editableRect.left) / nextScale - padRight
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
        const blockX = (blockRect.left - editableRect.left) / nextScale + 2;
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

    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    measure();

    const unsubscribe = subscribeRulerObservers({
      bar: barRef.current,
      editable: editor.api.dom.editable(),
      measure,
      scheduleMeasure,
      scrollContainer: scrollContainerRef?.current ?? null,
    });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      unsubscribe();
    };
  }, [
    activePageIndex,
    editor,
    layout,
    paragraph.tableCellKey,
    paragraph.targetBlockKey,
    scrollContainerRef,
    zoomProp,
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

  const { scale } = geometry;
  const scaledPageWidth = pageWidthPx * scale;
  const ticks = buildRulerTicks(pageWidthPx, leftMarginPx, unit);

  const commitMargin = (side: 'left' | 'right', nextMarginPx: number) => {
    if (readOnly || !paginationInstalled) return;
    const rounded = Math.round(nextMarginPx * 100) / 100;
    const currentPage = editor.plugin(PaginationPlugin).api.getPage();
    const { sectionIndex } = activePage;
    const section = currentPage.sections?.[sectionIndex];
    let nextPage: PageSettings;

    if (section?.margins !== undefined && currentPage.sections) {
      const nextSectionMargins = {
        ...normalizeMargins(section.margins),
        [side]: rounded,
      };

      nextPage = {
        ...currentPage,
        sections: currentPage.sections.map((entry, idx) =>
          idx === sectionIndex
            ? { ...entry, margins: nextSectionMargins }
            : entry
        ),
      };
    } else {
      const nextMargins = {
        ...normalizeMargins(currentPage.margins),
        [side]: rounded,
      };

      nextPage = { ...currentPage, margins: nextMargins };
    }

    const validated = pageSettingsCodec.decode(nextPage);

    editor.update({ history: 'new-batch' }, (tx) => {
      tx.setField(paginationPageField, validated);
    });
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
    targetAt: ReturnType<typeof editor.read.selection> | [number] | undefined
  ) => {
    if (readOnly || !indentInstalled || !targetAt) return;

    if (handle === 'left-indent' && paragraph.isList) {
      const deltaLevels = next.listLevel - startListLevel;

      if (deltaLevels === 0) return;
      editor.update({ history: 'new-batch' }, (tx) => {
        const indentTx = tx.plugin(IndentPlugin);
        const steps = Math.abs(deltaLevels);

        for (let i = 0; i < steps; i += 1) {
          if (deltaLevels > 0) {
            indentTx.increase({ at: targetAt });
          } else {
            indentTx.decrease({ at: targetAt });
          }
        }
      });
      return;
    }

    if (handle === 'first-line' && paragraph.isList) return;

    editor.update({ history: 'new-batch' }, (tx) => {
      const indentTx = tx.plugin(IndentPlugin);

      if (handle === 'left-indent') {
        indentTx.setParagraphIndent(
          {
            indentStart: next.leftIndentPx <= 0 ? null : next.leftIndentPx,
          },
          { at: targetAt }
        );
      } else if (handle === 'first-line') {
        indentTx.setParagraphIndent(
          {
            firstLineIndent:
              next.firstLineOffsetPx === 0 ? null : next.firstLineOffsetPx,
          },
          { at: targetAt }
        );
      } else {
        indentTx.setParagraphIndent(
          {
            indentEnd: next.rightIndentPx <= 0 ? null : next.rightIndentPx,
          },
          { at: targetAt }
        );
      }
    });
  };

  const beginDrag = (
    handle: RulerHandleKind,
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

    const barRect = barRef.current?.getBoundingClientRect();
    const editableRect = editor.api.dom.editable()?.getBoundingClientRect();
    const dragScale =
      barRect && editableRect && editableRect.width > 0 && pageWidthPx > 0
        ? Math.max(0.1, Math.min(4, editableRect.width / pageWidthPx))
        : scale;
    const startClientX = event.clientX;
    const savedSelection = editor.read.selection();
    const targetAt =
      savedSelection ??
      (editor.read.children().length > 0 ? ([0] as [number]) : undefined);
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

  const handleSliderKeyDown = (
    handle: RulerHandleKind,
    event: React.KeyboardEvent<HTMLElement>
  ) => {
    if (readOnly) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const stepMultiplier = event.shiftKey ? 4 : 1;
    const stepPx =
      handle === 'left-indent' && paragraph.isList
        ? paragraph.offsetPx
        : snapPx * stepMultiplier;
    const deltaPx = direction * stepPx;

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

    const targetAt =
      editor.read.selection() ??
      (editor.read.children().length > 0 ? ([0] as [number]) : undefined);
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

  const toggleUnit = () => {
    const next: RulerUnit = unit === 'in' ? 'cm' : 'in';

    if (controlledUnit === undefined) {
      setInternalUnit(next);
    }
    onUnitChange?.(next);
  };

  const leftMarginScaled = leftMarginPx * scale;
  const rightMarginScaled = rightMarginPx * scale;
  const rightEdgeScaled = scaledPageWidth - rightMarginScaled;
  const leftMarginHandleLeft =
    leftMarginScaled >= 12 ? leftMarginScaled - 12 : 0;
  const leftMarginHandleCompact = leftMarginScaled < 12;
  const rightMarginHandleLeft =
    rightMarginScaled >= 12
      ? rightEdgeScaled + 5
      : Math.max(0, scaledPageWidth - 7);
  const rightMarginHandleCompact = rightMarginScaled < 12;

  const guideViewportX =
    dragPreview && geometry.trackLeftPx !== null
      ? geometry.barLeft + geometry.trackLeftPx + dragPreview.guidePageX * scale
      : null;

  return (
    <div
      aria-label="Page ruler"
      className={cn(
        'relative z-20 flex h-7 shrink-0 items-center border-b border-border/80 bg-muted/40 select-none print:hidden dark:bg-muted/20',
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
            geometry.trackLeftPx === null && 'mx-auto'
          )}
          data-slot="page-ruler-track"
          style={{
            ...(geometry.trackLeftPx !== null
              ? {
                  left: 0,
                  position: 'absolute',
                  top: 0,
                  transform: `translateX(${geometry.trackLeftPx}px)`,
                }
              : undefined),
            width: `${scaledPageWidth}px`,
          }}
        >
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

          {/* Crisp margin boundary hairlines */}
          <div
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0 w-px transition-colors',
              hoveredMargin === 'left' || dragPreview?.handle === 'left-margin'
                ? 'bg-primary'
                : 'bg-border'
            )}
            style={{ left: `${leftMarginScaled}px` }}
          />
          <div
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0 w-px transition-colors',
              hoveredMargin === 'right' ||
                dragPreview?.handle === 'right-margin'
                ? 'bg-primary'
                : 'bg-border'
            )}
            style={{ left: `${rightEdgeScaled}px` }}
          />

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
                  <span className="absolute -top-[16px] left-1/2 -translate-x-1/2 text-[9px] leading-none font-medium text-muted-foreground tabular-nums">
                    {tick.label}
                  </span>
                )}
                <div
                  className={cn(
                    'w-px bg-border/90',
                    tick.kind === 'major'
                      ? 'h-2.5 bg-muted-foreground/45'
                      : tick.kind === 'half'
                        ? 'h-2 bg-muted-foreground/35'
                        : 'h-1'
                  )}
                />
              </div>
            ))}
          </div>

          {/* Left page margin boundary handle */}
          {paginationInstalled && (
            <div
              aria-disabled={readOnly || undefined}
              aria-label="Left margin"
              aria-valuemax={Math.round(
                Math.max(0, pageWidthPx - rightMarginPx - minContentWidthPx)
              )}
              aria-valuemin={0}
              aria-valuenow={Math.round(leftMarginPx)}
              aria-valuetext={formatRulerMeasurement(leftMarginPx, unit)}
              className={cn(
                'absolute z-20 flex items-center justify-end outline-none focus-visible:ring-1 focus-visible:ring-ring',
                leftMarginHandleCompact ? 'bottom-0 h-1.5' : 'inset-y-0',
                readOnly ? 'cursor-default' : 'cursor-ew-resize'
              )}
              data-ruler-handle="left-margin"
              data-slot="page-ruler-handle"
              data-state={
                dragPreview?.handle === 'left-margin' ? 'dragging' : 'idle'
              }
              onKeyDown={(event) => handleSliderKeyDown('left-margin', event)}
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => beginDrag('left-margin', event)}
              onPointerEnter={() => setHoveredMargin('left')}
              onPointerLeave={() =>
                setHoveredMargin((prev) => (prev === 'left' ? null : prev))
              }
              role="slider"
              style={{
                left: `${leftMarginHandleLeft}px`,
                width: '7px',
              }}
              tabIndex={readOnly ? -1 : 0}
              title={`Left margin (${formatRulerMeasurement(leftMarginPx, unit)})`}
            />
          )}

          {/* Right page margin boundary handle */}
          {paginationInstalled && (
            <div
              aria-disabled={readOnly || undefined}
              aria-label="Right margin"
              aria-valuemax={Math.round(
                Math.max(0, pageWidthPx - leftMarginPx - minContentWidthPx)
              )}
              aria-valuemin={0}
              aria-valuenow={Math.round(rightMarginPx)}
              aria-valuetext={formatRulerMeasurement(rightMarginPx, unit)}
              className={cn(
                'absolute z-20 flex items-center justify-start outline-none focus-visible:ring-1 focus-visible:ring-ring',
                rightMarginHandleCompact ? 'bottom-0 h-1.5' : 'inset-y-0',
                readOnly ? 'cursor-default' : 'cursor-ew-resize'
              )}
              data-ruler-handle="right-margin"
              data-slot="page-ruler-handle"
              data-state={
                dragPreview?.handle === 'right-margin' ? 'dragging' : 'idle'
              }
              onKeyDown={(event) => handleSliderKeyDown('right-margin', event)}
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => beginDrag('right-margin', event)}
              onPointerEnter={() => setHoveredMargin('right')}
              onPointerLeave={() =>
                setHoveredMargin((prev) => (prev === 'right' ? null : prev))
              }
              role="slider"
              style={{
                left: `${rightMarginHandleLeft}px`,
                width: '7px',
              }}
              tabIndex={readOnly ? -1 : 0}
              title={`Right margin (${formatRulerMeasurement(rightMarginPx, unit)})`}
            />
          )}

          {/* Paragraph-level handles */}
          {indentInstalled && (
            <>
              {/* First-line indent bar (top lane) */}
              <div
                aria-disabled={readOnly || paragraph.isList || undefined}
                aria-label="First-line indent"
                aria-valuemax={Math.round(bandWidthPx)}
                aria-valuemin={0}
                aria-valuenow={Math.round(leftIndentPx + firstLineOffsetPx)}
                aria-valuetext={formatRulerMeasurement(
                  Math.max(0, leftIndentPx + firstLineOffsetPx),
                  unit
                )}
                className={cn(
                  'group absolute top-0.5 z-30 flex h-2.5 w-2.5 -translate-x-1/2 items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  readOnly || paragraph.isList
                    ? 'cursor-default opacity-60'
                    : 'cursor-ew-resize'
                )}
                data-ruler-handle="first-line"
                data-slot="page-ruler-handle"
                data-state={
                  dragPreview?.handle === 'first-line' ? 'dragging' : 'idle'
                }
                onKeyDown={(event) => handleSliderKeyDown('first-line', event)}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => beginDrag('first-line', event)}
                role="slider"
                style={{ left: `${firstLinePageX * scale}px` }}
                tabIndex={readOnly || paragraph.isList ? -1 : 0}
                title={`First-line indent (${formatRulerMeasurement(
                  Math.max(0, leftIndentPx + firstLineOffsetPx),
                  unit
                )})`}
              >
                <span className="block h-[4px] w-[10px] rounded-[1px] bg-primary ring-1 ring-background/80 transition-transform group-hover:scale-110" />
              </div>

              {/* Left indent triangle (bottom lane; drags coupled with first-line) */}
              <div
                aria-disabled={readOnly || undefined}
                aria-label="Left indent"
                aria-valuemax={Math.round(bandWidthPx)}
                aria-valuemin={0}
                aria-valuenow={Math.round(leftIndentPx)}
                aria-valuetext={formatRulerMeasurement(leftIndentPx, unit)}
                className={cn(
                  'group absolute top-[12px] z-30 flex h-3 w-2.5 -translate-x-1/2 items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  readOnly ? 'cursor-default opacity-60' : 'cursor-ew-resize'
                )}
                data-ruler-handle="left-indent"
                data-slot="page-ruler-handle"
                data-state={
                  dragPreview?.handle === 'left-indent' ? 'dragging' : 'idle'
                }
                onKeyDown={(event) => handleSliderKeyDown('left-indent', event)}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => beginDrag('left-indent', event)}
                role="slider"
                style={{ left: `${leftIndentPageX * scale}px` }}
                tabIndex={readOnly ? -1 : 0}
                title={`Left indent (${formatRulerMeasurement(leftIndentPx, unit)})`}
              >
                <svg
                  aria-hidden="true"
                  className="size-2.5 fill-primary stroke-background stroke-[0.8] transition-transform group-hover:scale-110"
                  viewBox="0 0 10 8"
                >
                  <polygon points="5,0.5 9.5,7.5 0.5,7.5" />
                </svg>
              </div>

              {/* Right indent triangle (bottom lane) */}
              <div
                aria-disabled={readOnly || undefined}
                aria-label="Right indent"
                aria-valuemax={Math.round(bandWidthPx)}
                aria-valuemin={0}
                aria-valuenow={Math.round(rightIndentPx)}
                aria-valuetext={formatRulerMeasurement(rightIndentPx, unit)}
                className={cn(
                  'group absolute top-[12px] z-30 flex h-3 w-2.5 -translate-x-1/2 items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  readOnly ? 'cursor-default opacity-60' : 'cursor-ew-resize'
                )}
                data-ruler-handle="right-indent"
                data-slot="page-ruler-handle"
                data-state={
                  dragPreview?.handle === 'right-indent' ? 'dragging' : 'idle'
                }
                onKeyDown={(event) =>
                  handleSliderKeyDown('right-indent', event)
                }
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => beginDrag('right-indent', event)}
                role="slider"
                style={{ left: `${rightIndentPageX * scale}px` }}
                tabIndex={readOnly ? -1 : 0}
                title={`Right indent (${formatRulerMeasurement(rightIndentPx, unit)})`}
              >
                <svg
                  aria-hidden="true"
                  className="size-2.5 fill-primary stroke-background stroke-[0.8] transition-transform group-hover:scale-110"
                  viewBox="0 0 10 8"
                >
                  <polygon points="5,0.5 9.5,7.5 0.5,7.5" />
                </svg>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Compact unit toggle chip pinned at right edge */}
      <button
        aria-label={`Ruler units: ${unit}. Switch to ${unit === 'in' ? 'cm' : 'in'}`}
        className="absolute right-1.5 z-30 hidden h-4.5 cursor-pointer items-center rounded border border-border/70 bg-background/90 px-1 text-[10px] leading-none font-medium text-muted-foreground uppercase transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring sm:inline-flex"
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
              height: `${Math.max(120, geometry.guideBottom - geometry.barTop)}px`,
              left: `${guideViewportX ?? dragPreview.guidePageX * scale}px`,
              top: `${geometry.barTop}px`,
            }}
          >
            <div className="h-full w-px border-l border-dashed border-primary/80" />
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
