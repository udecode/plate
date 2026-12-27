import {
  type LeafDecorationSpan,
  resolveInlineReplaceWinners,
} from '../core/dom-html-shared';
import { getOrInit } from '../core/plugin-utils';
import { applyAttrs, createEmptyZeroWidthSpan } from './create-leaf';
import { inlineDecoOpsImpl } from './decorator-inline-ops';
import { clampOffset, getAttr } from './dom-tree';
import { setDeco } from './input/points';
import type { EditorDomElement } from './types';

export const docsWithInlinePortals = new WeakSet<Document>();

const commentAttr = /^data-comment(?:-ids?|-active)?$/;
const BLOCK_OR_HIDDEN_DISPLAY_RE = /(?:^|;)\s*display\s*:\s*(?:block|none)\b/i;
const BLANK_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const createEdgeBuffer = (
  doc: Document,
  side: 'after' | 'before',
  offset: number
) => {
  const img = doc.createElement('img');
  for (const [k, v] of [
    ['data-editor-deco-buffer', side],
    ['data-editor-slice-offset', String(offset)],
    ['aria-hidden', 'true'],
    ['alt', ''],
  ]) {
    img.setAttribute(k, v);
  }
  img.src = BLANK_GIF;
  img.style.cssText =
    'display:inline;width:0;height:0;vertical-align:top;pointer-events:none';
  return img;
};

function createInlineDecoHost(
  doc: Document,
  span: LeafDecorationSpan,
  key: string,
  extraSemantic: Record<string, string | undefined>
): EditorDomElement {
  const el = doc.createElement('span') as EditorDomElement;
  const semantic: Record<string, string | undefined> = {
    contenteditable: 'false',
    'data-editor-decoration': 'true',
    'data-editor-decoration-key': key,
    ...extraSemantic,
  };
  if (typeof span.render === 'function') {
    semantic['data-editor-decoration-portal'] = 'true';
    semantic['data-foreign-surface'] = 'foreign-widget';
    el.__edKey = key;
    el.__edDr = span.render;
    docsWithInlinePortals.add(doc);
  }
  applyAttrs(el, { attrs: span.attrs, className: span.className }, semantic);
  return el;
}

export function renderDecoratedLeaf(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>,
  emptyBlock = false
): DocumentFragment {
  setDeco(inlineDecoOpsImpl);
  const frag = doc.createDocumentFragment();
  const markSpans: LeafDecorationSpan[] = [];
  const rawReplaces: Array<{
    readonly end: number;
    readonly key: string;
    readonly span: LeafDecorationSpan;
    readonly start: number;
  }> = [];
  const rawWidgets: Array<{
    readonly key: string;
    readonly offset: number;
    readonly side: number;
    readonly span: LeafDecorationSpan;
  }> = [];
  const clampRange = (span: LeafDecorationSpan) =>
    [
      clampOffset(Math.min(span.anchorOffset, span.focusOffset), text.length),
      clampOffset(Math.max(span.anchorOffset, span.focusOffset), text.length),
    ] as const;
  let autoKey = 0;
  for (const span of spans) {
    if (span.kind === 'replace') {
      const [start, end] = clampRange(span);
      if (end > start) {
        rawReplaces.push({
          end,
          key: span.key ?? `ir-${start}-${end}-${(autoKey += 1)}`,
          span,
          start,
        });
      }
    } else if (span.kind === 'widget') {
      const offset = clampOffset(span.anchorOffset, text.length);
      rawWidgets.push({
        key: span.key ?? `iw-${offset}-${(autoKey += 1)}`,
        offset,
        side: typeof span.side === 'number' ? span.side : 1,
        span,
      });
    } else {
      markSpans.push(span);
    }
  }

  const replaces = resolveInlineReplaceWinners(rawReplaces);
  const hasInlineItems = replaces.length > 0 || rawWidgets.length > 0;
  const widgets = hasInlineItems
    ? rawWidgets
        .filter(
          (w) =>
            !replaces.some(
              (r) =>
                (w.offset > r.start && w.offset < r.end) ||
                (w.offset === r.start && w.side > 0) ||
                (w.offset === r.end && w.side < 0)
            )
        )
        .sort((a, b) => a.offset - b.offset || a.side - b.side)
    : [];

  const createWidgetHost = (w: (typeof widgets)[number]) =>
    createInlineDecoHost(doc, w.span, w.key, {
      'data-editor-decoration-side': String(w.side),
      'data-editor-decoration-widget': 'true',
      'data-editor-widget-offset': String(w.offset),
    });

  const createReplaceHost = (r: (typeof replaces)[number]) =>
    createInlineDecoHost(doc, r.span, r.key, {
      'data-editor-decoration-replace': 'true',
      'data-editor-replace-atomic': r.span.atomic === false ? 'false' : 'true',
      'data-editor-replace-end': String(r.end),
      'data-editor-replace-start': String(r.start),
    });

  if (!text) {
    for (const w of widgets) if (w.side < 0) frag.append(createWidgetHost(w));
    frag.append(createEmptyZeroWidthSpan(doc, emptyBlock));
    for (const w of widgets) if (w.side >= 0) frag.append(createWidgetHost(w));
    return frag;
  }

  const markRanges = markSpans
    .flatMap((span, order) => {
      const [start, end] = clampRange(span);
      if (end <= start) return [];
      const comments =
        span.attrs?.['data-comment-id']?.split(/\s+/).filter(Boolean) ?? [];
      for (const id of comments) ids.add(id);
      return [{ comments, end, order, span, start }];
    })
    .sort((a, b) => a.start - b.start);

  const emitMarkSegment = (
    segStart: number,
    segEnd: number,
    annotateSlice: boolean
  ) => {
    if (segEnd <= segStart) return;
    const cuts = new Set([segStart, segEnd]);
    for (const r of markRanges) {
      if (r.end > segStart && r.start < segEnd) {
        cuts.add(Math.max(segStart, r.start));
        cuts.add(Math.min(segEnd, r.end));
      }
    }
    let start = segStart;
    for (const end of [...cuts].sort((a, b) => a - b)) {
      if (end <= start) continue;
      const active = markRanges
        .filter((r) => r.start <= start && r.end >= end)
        .sort((a, b) => a.order - b.order);
      const layers = new Map<
        string,
        {
          attrs: Record<string, string | undefined>;
          classes: string[];
          semantic: Record<string, string | undefined>;
        }
      >();
      for (const { comments, span } of active) {
        for (const id of comments.length ? comments : ['']) {
          const layer = getOrInit(layers, id, () => ({
            attrs: {},
            classes: [],
            semantic: id
              ? {
                  'data-comment': 'true',
                  'data-comment-id': id,
                  'data-editor-decoration': 'true',
                }
              : { 'data-editor-decoration': 'true' },
          }));
          if (span.className) layer.classes.push(span.className);
          for (const [key, value] of Object.entries(span.attrs ?? {})) {
            if (value === undefined) continue;
            if (id && commentAttr.test(key)) {
              if (
                key === 'data-comment-active' &&
                (value === 'true' || value === '')
              ) {
                layer.semantic[key] = 'true';
              }
            } else if (
              commentAttr.test(key) ||
              /^data-(editor-(node$|inactive-selection$|authored-)|authored(-|$))/.test(
                key
              )
            ) {
              const prev = layer.semantic[key];
              layer.semantic[key] =
                !id &&
                prev &&
                /^data-(editor-authored-(kind|groups|author|change)|authored-changes)$/.test(
                  key
                )
                  ? [
                      ...new Set(`${prev} ${value}`.split(' ').filter(Boolean)),
                    ].join(' ')
                  : value;
            } else {
              layer.attrs[key] = value;
            }
          }
        }
      }
      let chunk: Node = doc.createTextNode(text.slice(start, end));
      const wrap = (id: string) => {
        const layer = layers.get(id);
        if (!layer) return;
        const span = doc.createElement('span');
        applyAttrs(
          span,
          { attrs: layer.attrs, className: layer.classes.join(' ') },
          layer.semantic
        );
        span.append(chunk);
        chunk = span;
      };
      wrap('');
      for (const id of [...layers.keys()].reverse()) if (id) wrap(id);
      if (annotateSlice) {
        const sliceEl =
          chunk.nodeType === 1
            ? (chunk as HTMLElement)
            : doc.createElement('span');
        if (sliceEl !== chunk) sliceEl.append(chunk);
        sliceEl.setAttribute('data-editor-leaf-slice', 'true');
        sliceEl.setAttribute('data-editor-slice-start', String(start));
        sliceEl.setAttribute('data-editor-slice-end', String(end));
        chunk = sliceEl;
      }
      frag.append(chunk);
      start = end;
    }
  };

  const groupTableCells = (sourceFrag: DocumentFragment): DocumentFragment => {
    const cellSpans = markRanges.filter(
      (r) => r.span.attrs?.['data-live-markdown-cell'] !== undefined
    );
    if (!cellSpans.length) return sourceFrag;
    const grouped = doc.createDocumentFragment();
    const cellsByKey = new Map<string, HTMLElement>();
    for (const child of [...sourceFrag.childNodes]) {
      let cellKey: string | undefined;
      let cellAlign: string | null = null;
      if (child.nodeType === 1) {
        const el = child as HTMLElement;
        const directCell = getAttr(el, 'data-live-markdown-cell');
        if (directCell !== null) {
          cellKey = directCell;
          cellAlign = el.getAttribute('data-live-markdown-align');
          el.removeAttribute('data-live-markdown-cell');
          if (cellAlign) el.removeAttribute('data-live-markdown-align');
          if (getAttr(el, 'data-live-markdown') === 'table-cell') {
            el.removeAttribute('data-live-markdown');
          }
        } else {
          const s =
            getAttr(el, 'data-editor-slice-start') ??
            getAttr(el, 'data-editor-replace-start');
          const e =
            getAttr(el, 'data-editor-slice-end') ??
            getAttr(el, 'data-editor-replace-end');
          if (s !== null && e !== null) {
            const hit = cellSpans.find(
              (c) => Number(s) >= c.start && Number(e) <= c.end
            );
            cellKey = hit?.span.attrs?.['data-live-markdown-cell'];
            cellAlign = hit?.span.attrs?.['data-live-markdown-align'] ?? null;
          }
        }
      }
      if (cellKey === undefined) {
        grouped.append(child);
        continue;
      }
      const cellEl = getOrInit(cellsByKey, cellKey, () => {
        const span = doc.createElement('span');
        span.setAttribute('data-editor-decoration', 'true');
        span.setAttribute('data-live-markdown', 'table-cell');
        span.setAttribute('data-live-markdown-cell', cellKey);
        if (cellAlign) span.setAttribute('data-live-markdown-align', cellAlign);
        grouped.append(span);
        return span;
      });
      cellEl.append(child);
    }
    return grouped;
  };

  if (!hasInlineItems) {
    emitMarkSegment(0, text.length, false);
    return groupTableCells(frag);
  }

  const widgetsByOffset = new Map<number, Array<(typeof widgets)[number]>>();
  for (const w of widgets) {
    getOrInit(widgetsByOffset, w.offset, () => []).push(w);
  }
  const emitWidgetsAt = (offset: number, pred: (side: number) => boolean) => {
    for (const w of widgetsByOffset.get(offset) ?? []) {
      if (pred(w.side)) frag.append(createWidgetHost(w));
    }
  };
  const emitGapWithWidgets = (gapStart: number, gapEnd: number) => {
    if (gapEnd <= gapStart) return;
    const cuts = new Set([gapStart, gapEnd]);
    for (const w of widgets) {
      if (w.offset > gapStart && w.offset < gapEnd) cuts.add(w.offset);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (i > 0) emitWidgetsAt(sorted[i], () => true);
      emitMarkSegment(sorted[i], sorted[i + 1], true);
    }
  };

  let cursor = 0;
  let prevWasReplace = false;
  for (const r of replaces) {
    if (r.start > cursor) {
      if (cursor === 0) emitWidgetsAt(0, () => true);
      emitGapWithWidgets(cursor, r.start);
      prevWasReplace = false;
    }
    emitWidgetsAt(r.start, (side) =>
      cursor === 0 && r.start === 0 ? true : side < 0
    );
    const blockOrHidden = BLOCK_OR_HIDDEN_DISPLAY_RE.test(
      r.span.attrs?.style ?? ''
    );
    if (!blockOrHidden && (r.start === 0 || prevWasReplace)) {
      frag.append(createEdgeBuffer(doc, 'before', r.start));
    }
    frag.append(createReplaceHost(r));
    if (!blockOrHidden && r.end === text.length) {
      frag.append(createEdgeBuffer(doc, 'after', r.end));
    }
    emitWidgetsAt(r.end, (side) => (r.end === text.length ? true : side >= 0));
    cursor = r.end;
    prevWasReplace = true;
  }
  if (cursor < text.length) {
    if (cursor === 0) emitWidgetsAt(0, () => true);
    emitGapWithWidgets(cursor, text.length);
    emitWidgetsAt(text.length, () => true);
  }
  return groupTableCells(frag);
}
