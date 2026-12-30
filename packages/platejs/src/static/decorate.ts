import {
  type DecorationEntry,
  decorationFacet,
  type Editor,
  ends,
  isTextNode,
  type NodeJSON,
  span,
} from '../core';
import { escapeHtmlText } from '../core/render-values';
import {
  coerceStaticString,
  createStaticElement,
  renderStaticElementToHtml,
} from './element-writer';
import {
  mergeAttributes,
  type StaticKit,
  staticKitFromEditor,
  toStaticReactProps,
} from './kit';
import type {
  StaticDecoration,
  StaticInterval,
  StaticPath,
  StaticPoint,
  StaticReactNode,
} from './types';

type StaticEditorDecoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

export interface LeafDecorationSpan {
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
  readonly key?: string;
  readonly kind?: 'mark' | 'replace' | 'widget';
  readonly render?: unknown;
  readonly side?: number;
}

type CellRange = {
  readonly align?: string;
  readonly end: number;
  readonly key: string;
  readonly start: number;
};

type CommentLayer = {
  active: boolean;
  attrs?: Record<string, string | undefined>;
  className: string;
  readonly id: string;
};

const pathCompare = (a: StaticPath, b: StaticPath): number => {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
};

const pathEquals = (a: StaticPath, b: StaticPath): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const cmpPt = (a: StaticPoint, b: StaticPoint) =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

function resolveInlineReplaceWinners<
  T extends Readonly<{ end: number; start: number }>,
>(items: readonly T[]): T[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const winners: T[] = [];
  let cursor = -1;
  for (const item of sorted) {
    if (item.start >= cursor) {
      winners.push(item);
      cursor = item.end;
    }
  }
  return winners;
}

function collectEditorDecorations(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  root?: string
): StaticEditorDecoration[] {
  if (!editor) return [];
  const active = kit ?? staticKitFromEditor(editor);
  const entries = active.plugins.getFacet(decorationFacet);
  if (!entries.length) return [];
  const normRoot = root === 'main' ? undefined : root;
  const size = editor.doc.size(normRoot);
  const visible = [span(0, size, normRoot)];
  const out: StaticEditorDecoration[] = [];
  for (const entry of entries) {
    try {
      for (const deco of entry.decorate({
        editor,
        readOnly: true,
        scope: { editor },
        state: editor.state,
        visible,
      })) {
        out.push(deco);
      }
    } catch {
      // Ignore interactive-only decorators during static render.
    }
  }
  return out;
}

export function createStaticDecorateTextLeaf(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  _pres?: StaticKit,
  root?: string
): ((leaf: NodeJSON, path: StaticPath) => LeafDecorationSpan[]) | undefined {
  const decorations = collectEditorDecorations(editor, kit, root);
  if (!decorations.length || !editor) return undefined;

  type ResolvedMark = {
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly end: StaticPoint;
    readonly key?: string;
    readonly kind: 'mark' | 'replace' | 'widget';
    readonly start: StaticPoint;
  };
  const resolved: ResolvedMark[] = [];
  for (const d of decorations) {
    if (d.kind === 'mark') {
      const { from, root: r, to } = ends(d.range);
      const a = editor.doc.path({
        assoc: 1,
        pos: from,
        ...(r ? { root: r } : {}),
      });
      const b = editor.doc.path({
        assoc: -1,
        pos: to,
        ...(r ? { root: r } : {}),
      });
      if (!a || !b) continue;
      const attrs: Record<string, string | undefined> = {};
      let className: string | undefined;
      for (const [k, v] of Object.entries(d.spec.attrs ?? {})) {
        if (k === 'class') className = v;
        else attrs[k] = v;
      }
      resolved.push({
        ...(Object.keys(attrs).length ? { attrs } : {}),
        ...(className ? { className } : {}),
        end: { offset: b.offset, path: b.path },
        kind: 'mark',
        start: { offset: a.offset, path: a.path },
      });
    } else if (d.kind === 'find' || d.kind === 'review') {
      const { from, root: r, to } = ends(d.range);
      const a = editor.doc.path({
        assoc: 1,
        pos: from,
        ...(r ? { root: r } : {}),
      });
      const b = editor.doc.path({
        assoc: -1,
        pos: to,
        ...(r ? { root: r } : {}),
      });
      if (!a || !b) continue;
      resolved.push({
        attrs: {
          'data-editor-highlight': d.highlight ?? d.kind,
          'data-editor-highlight-key': d.key,
        },
        end: { offset: b.offset, path: b.path },
        key: d.key,
        kind: 'mark',
        start: { offset: a.offset, path: a.path },
      });
    } else if (d.kind === 'replace' && !d.block) {
      const { from, root: r, to } = ends(d.range);
      const a = editor.doc.path({
        assoc: 1,
        pos: from,
        ...(r ? { root: r } : {}),
      });
      const b = editor.doc.path({
        assoc: -1,
        pos: to,
        ...(r ? { root: r } : {}),
      });
      if (!a || !b) continue;
      resolved.push({
        end: { offset: b.offset, path: b.path },
        key: d.key,
        kind: 'replace',
        start: { offset: a.offset, path: a.path },
      });
    } else if (d.kind === 'widget' && !d.block) {
      const p = editor.doc.path(d.at);
      if (!p) continue;
      const pt = { offset: p.offset, path: p.path };
      resolved.push({ end: pt, key: d.key, kind: 'widget', start: pt });
    }
  }
  if (!resolved.length) return undefined;

  return (leaf: NodeJSON, path: StaticPath) => {
    if (!isTextNode(leaf)) return [];
    const out: LeafDecorationSpan[] = [];
    const len = leaf.text.length;
    for (const item of resolved) {
      const cStart = pathCompare(path, item.start.path);
      const cEnd = pathCompare(path, item.end.path);
      if (cStart < 0 || cEnd > 0) continue;
      const anchorOffset = cStart === 0 ? Math.min(len, item.start.offset) : 0;
      const focusOffset = cEnd === 0 ? Math.min(len, item.end.offset) : len;
      if (item.kind !== 'widget' && focusOffset <= anchorOffset) continue;
      out.push({
        anchorOffset,
        ...(item.attrs ? { attrs: item.attrs } : {}),
        ...(item.className ? { className: item.className } : {}),
        focusOffset,
        ...(item.key ? { key: item.key } : {}),
        kind: item.kind,
      });
    }
    return out;
  };
}

export function createStaticDecorateNode(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  _pres?: StaticKit,
  root?: string
):
  | ((
      node: NodeJSON,
      path: StaticPath
    ) => { attrs: Record<string, string>; className?: string } | undefined)
  | undefined {
  const decorations = collectEditorDecorations(editor, kit, root);
  if (!decorations.length || !editor) return undefined;
  const byPath = new Map<
    string,
    { attrs: Record<string, string>; className?: string }
  >();
  for (const d of decorations) {
    if (d.kind !== 'node') continue;
    const found = editor.doc.node(d.node);
    if (!found) continue;
    const loc = editor.doc.path(found.at);
    if (!loc) continue;
    const key = loc.path.join(',');
    const prev = byPath.get(key) ?? { attrs: {} };
    for (const [k, v] of Object.entries(d.attrs)) {
      if (k === 'class') {
        prev.className = prev.className ? `${prev.className} ${v}` : v;
      } else {
        prev.attrs[k] = v;
      }
    }
    byPath.set(key, prev);
  }
  if (!byPath.size) return undefined;
  return (_node: NodeJSON, path: StaticPath) => byPath.get(path.join(','));
}

export function collectStaticIntervals(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  rootName: string
): Map<string, StaticInterval[]> {
  const byRoot = new Map<string, StaticInterval[]>();
  const decorations = collectEditorDecorations(editor, kit, rootName);
  if (!decorations.length || !editor) return byRoot;
  const list: StaticInterval[] = [];
  for (const d of decorations) {
    if (d.kind === 'replace' && d.block) {
      const { from, root: r, to } = ends(d.range);
      const a = editor.doc.path({
        assoc: 1,
        pos: from,
        ...(r ? { root: r } : {}),
      });
      const b = editor.doc.path({
        assoc: -1,
        pos: to,
        ...(r ? { root: r } : {}),
      });
      if (!a || !b) continue;
      const start: StaticPoint = { offset: a.offset, path: a.path };
      const end: StaticPoint = { offset: b.offset, path: b.path };
      list.push({
        end: cmpPt(start, end) <= 0 ? end : start,
        item: { block: true, key: d.key, kind: 'replace' },
        start: cmpPt(start, end) <= 0 ? start : end,
      });
    } else if (d.kind === 'widget' && d.block) {
      const p = editor.doc.path(d.at);
      if (!p) continue;
      const pt: StaticPoint = { offset: p.offset, path: p.path };
      list.push({
        end: pt,
        item: { block: true, key: d.key, kind: 'widget' },
        start: pt,
      });
    }
  }
  if (list.length) byRoot.set(rootName, list);
  return byRoot;
}

export function decorationHost(item: StaticDecoration): StaticReactNode {
  const attrs: Record<string, unknown> = {
    'data-editor-decoration': 'true',
    'data-editor-decoration-kind': item.kind,
    ...(item.key ? { 'data-editor-decoration-key': item.key } : {}),
  };
  if (item.attrs) mergeAttributes(attrs, item.attrs);
  if (item.attributes) mergeAttributes(attrs, item.attributes);
  if (item.className) {
    attrs.className =
      typeof attrs.className === 'string' && attrs.className
        ? `${attrs.className} ${item.className}`
        : item.className;
  }
  const rendered =
    typeof item.render === 'function'
      ? (item.render as () => StaticReactNode)()
      : typeof item.render === 'string'
        ? item.render
        : null;
  return createStaticElement(
    item.block ? 'div' : 'span',
    attrs,
    rendered,
    item.key ?? null
  );
}

export function renderStaticDecoratedText(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  keyPrefix: string,
  includeStringSpan = false,
  inline: readonly StaticInterval[] = [],
  path: StaticPath = [],
  commentIdsOut?: Set<string>
): StaticReactNode {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const rawReplaces: Array<{
    end: number;
    span: LeafDecorationSpan;
    start: number;
  }> = [];
  const widgets: Array<{
    offset: number;
    side: number;
    span: LeafDecorationSpan;
  }> = [];
  const contentMarks: LeafDecorationSpan[] = [];
  const cellRanges: CellRange[] = [];

  for (const s of spans) {
    if (s.kind === 'replace') {
      const start = Math.max(0, Math.min(len, s.anchorOffset));
      const end = Math.max(start, Math.min(len, s.focusOffset));
      if (end > start) rawReplaces.push({ end, span: s, start });
    } else if (s.kind === 'widget') {
      const offset = Math.max(0, Math.min(len, s.anchorOffset));
      widgets.push({ offset, side: s.side ?? 1, span: s });
    } else if (s.attrs?.['data-live-markdown'] === 'table-cell') {
      const start = Math.max(0, Math.min(len, s.anchorOffset));
      const end = Math.max(start, Math.min(len, s.focusOffset));
      if (end > start) {
        cellRanges.push({
          ...(s.attrs['data-live-markdown-align']
            ? { align: s.attrs['data-live-markdown-align'] }
            : {}),
          end,
          key: s.attrs['data-live-markdown-cell'] ?? `${start}:${end}`,
          start,
        });
        cuts.add(start);
        cuts.add(end);
      }
    } else {
      const start = Math.max(0, Math.min(len, s.anchorOffset));
      const end = Math.max(start, Math.min(len, s.focusOffset));
      if (end > start) {
        contentMarks.push(s);
        cuts.add(start);
        cuts.add(end);
      }
    }
  }

  const replaces = resolveInlineReplaceWinners(rawReplaces);
  cellRanges.sort((a, b) => a.start - b.start);
  const cellAt = (pos: number) =>
    cellRanges.find((c) => pos >= c.start && pos < c.end);
  const overlays = [
    ...inline.map(({ end, item, start }) => ({
      first: pathEquals(start.path, path),
      from: pathEquals(start.path, path) ? start.offset : 0,
      item,
      to: pathEquals(end.path, path) ? end.offset : len,
    })),
    ...replaces.map(({ end, span: sp, start }, i) => ({
      first: true,
      from: start,
      item: {
        ...(sp.attrs ? { attrs: sp.attrs } : {}),
        ...(sp.className ? { className: sp.className } : {}),
        ...(sp.render ? { render: sp.render } : {}),
        key: sp.key ?? `${keyPrefix}.r.${i}`,
        kind: 'replace' as const,
      } as StaticDecoration,
      to: end,
    })),
    ...widgets.map(({ offset, side, span: sp }, i) => ({
      first: true,
      from: offset,
      item: {
        ...(sp.attrs ? { attrs: sp.attrs } : {}),
        ...(sp.className ? { className: sp.className } : {}),
        ...(sp.render ? { render: sp.render } : {}),
        key: sp.key ?? `${keyPrefix}.w.${i}`,
        kind: 'widget' as const,
        side,
      } as StaticDecoration,
      to: offset,
    })),
  ];
  for (const o of overlays) {
    if (o.from >= 0 && o.from <= len) cuts.add(o.from);
    if (o.to >= 0 && o.to <= len) cuts.add(o.to);
  }
  if (!overlays.length && !contentMarks.length && !cellRanges.length) {
    return includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-end': len,
            'data-editor-start': 0,
            'data-editor-string': 'true',
          },
          rawText || '\uFEFF',
          `${keyPrefix}.s`
        )
      : rawText;
  }

  const points = [...cuts].sort((a, b) => a - b);
  const parts: StaticReactNode[] = [];
  let activeCell: CellRange | undefined;
  let cellParts: StaticReactNode[] = [];
  const flush = () => {
    if (!activeCell) return;
    parts.push(
      createStaticElement(
        'span',
        {
          'data-editor-decoration': 'true',
          'data-live-markdown': 'table-cell',
          'data-live-markdown-cell': activeCell.key,
          ...(activeCell.align
            ? { 'data-live-markdown-align': activeCell.align }
            : {}),
        },
        cellParts,
        `${keyPrefix}.cell.${activeCell.key}`
      )
    );
    activeCell = undefined;
    cellParts = [];
  };
  const push = (node: StaticReactNode, cell?: CellRange) => {
    if (!cellRanges.length) {
      parts.push(node);
      return;
    }
    if (cell?.key !== activeCell?.key) {
      flush();
      activeCell = cell;
    }
    (activeCell ? cellParts : parts).push(node);
  };
  const emitted = new Set<object>();
  for (let i = 0; i < points.length; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    let hidden = false;
    for (const o of overlays) {
      if (o.item.kind === 'replace' && start >= o.from && start < o.to) {
        hidden = true;
      }
      if (o.first && start === o.from && !emitted.has(o)) {
        emitted.add(o);
        const isEmptyCell =
          o.item.kind === 'widget' &&
          o.item.attrs?.['data-live-markdown-cell'] !== undefined;
        push(decorationHost(o.item), isEmptyCell ? undefined : cellAt(o.from));
      }
    }
    if (hidden || end === undefined || end <= start) continue;
    let attrs: Record<string, string | undefined> | undefined;
    let className = '';
    const comments: CommentLayer[] = [];
    for (const s of contentMarks) {
      if (s.anchorOffset > start || s.focusOffset < end) continue;
      const rawId = s.attrs?.['data-comment-id'];
      if (typeof rawId === 'string' && rawId) {
        const active =
          s.attrs?.['data-comment-active'] === 'true' ||
          s.attrs?.['data-comment-active'] === '';
        let extra: Record<string, string | undefined> | undefined;
        for (const [k, v] of Object.entries(s.attrs ?? {})) {
          if (
            v !== undefined &&
            !/^data-comment(?:$|-(?:id|ids|active)$)/.test(k)
          ) {
            (extra ??= {})[k] = coerceStaticString(v);
          }
        }
        for (const id of rawId.split(/\s+/).filter(Boolean)) {
          commentIdsOut?.add(id);
          const cur = comments.find((c) => c.id === id);
          if (cur) {
            if (active) cur.active = true;
            if (s.className) {
              cur.className = cur.className
                ? `${cur.className} ${s.className}`
                : s.className;
            }
            if (extra) cur.attrs = Object.assign(cur.attrs ?? {}, extra);
          } else {
            comments.push({
              active,
              ...(extra ? { attrs: { ...extra } } : {}),
              className: s.className ?? '',
              id,
            });
          }
        }
      } else {
        if (s.attrs) attrs = Object.assign(attrs ?? {}, s.attrs);
        if (s.className) {
          className = className ? `${className} ${s.className}` : s.className;
        }
      }
    }
    let node: StaticReactNode = includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-end': end,
            'data-editor-start': start,
            'data-editor-string': 'true',
          },
          rawText.slice(start, end),
          `${keyPrefix}.s.${i}`
        )
      : rawText.slice(start, end);
    if (attrs || className) {
      node = createStaticElement(
        'span',
        {
          'data-editor-decoration': 'true',
          ...toStaticReactProps(attrs, className || undefined, undefined),
        },
        node,
        `${keyPrefix}.d.${i}`
      );
    }
    for (let ci = comments.length - 1; ci >= 0; ci -= 1) {
      const c = comments[ci];
      node = createStaticElement(
        'span',
        {
          'data-comment': 'true',
          ...(c.active ? { 'data-comment-active': 'true' } : {}),
          'data-comment-id': c.id,
          'data-editor-decoration': 'true',
          ...toStaticReactProps(c.attrs, c.className || undefined, undefined),
        },
        node,
        `${keyPrefix}.c.${i}.${ci}`
      );
    }
    push(node, cellAt(start));
  }
  flush();
  return parts;
}

export function renderStaticDecoratedHtml(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  commentIds: Set<string>
): string {
  return spans.length
    ? renderStaticElementToHtml(
        renderStaticDecoratedText(
          rawText,
          spans,
          'h',
          false,
          [],
          [],
          commentIds
        )
      )
    : escapeHtmlText(rawText);
}
