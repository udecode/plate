import { pathCompare, pathEquals } from '../core/clone';
import {
  type LeafDecorationSpan,
  resolveInlineReplaceWinners,
} from '../core/dom-html-shared';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import { decorationFacet, editOnlyFacet } from '../core/facets';
import { getPluginStore, getPluginViewStore } from '../core/plugin-stores';
import { escapeHtmlText } from '../core/render-values';
import type { Descendant, Path, Point } from '../core/types';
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
  StaticReactNode,
} from './types';

type DecorEntry = { readonly decorate: unknown; readonly pluginKey: string };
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

const cmpPt = (a: Point, b: Point) =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

function cleanDecorAttrs(
  raw: unknown
): Record<string, string | undefined> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  let out: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (
      k === 'className' ||
      v === undefined ||
      /^data-editor(?:-|$)/i.test(k)
    ) {
      continue;
    }
    const val =
      k === 'style' && v && typeof v === 'object'
        ? Object.entries(v as Record<string, unknown>)
            .filter(([, sv]) => sv != null && sv !== '')
            .map(
              ([sk, sv]) =>
                `${sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${String(sv)}`
            )
            .join(';') || undefined
        : coerceStaticString(v);
    if (val !== undefined) (out ??= {})[k] = val;
  }
  return out;
}

function collectDecorators(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  pres?: StaticKit
): DecorEntry[] {
  const out: DecorEntry[] = [];
  const seen = new Set<unknown>();
  const active = kit ?? (editor ? staticKitFromEditor(editor) : undefined);
  const eo = active?.plugins.getFacet(editOnlyFacet);
  const presMap = new Map(
    (pres?.plugins.getFacet(decorationFacet) ?? []).map((d) => [
      d.pluginKey,
      d.decorate,
    ])
  );
  for (const e of active?.plugins.getFacet(decorationFacet) ?? []) {
    if (
      editOnly(eo, e.pluginKey, 'decorate') ||
      (pres && !pres.plugins.pluginKeys.has(e.pluginKey))
    ) {
      continue;
    }
    const peer = presMap.get(e.pluginKey);
    if (
      peer &&
      typeof peer === 'object' &&
      (peer as { static?: unknown }).static === false
    ) {
      continue;
    }
    const opts = active?.plugins.pluginOptions.get(e.pluginKey)?.decorate;
    const dec =
      e.decorate &&
      typeof e.decorate === 'object' &&
      opts &&
      typeof opts === 'object'
        ? { ...e.decorate, ...opts }
        : (opts ?? e.decorate);
    if (
      !dec ||
      (typeof dec !== 'function' &&
        (typeof dec !== 'object' ||
          (dec as { static?: unknown }).static === false ||
          typeof (dec as { read?: unknown }).read !== 'function'))
    ) {
      continue;
    }
    if (!seen.has(dec)) {
      seen.add(dec);
      out.push({ decorate: dec, pluginKey: e.pluginKey });
    }
  }
  return out;
}

function runDecorators(
  list: readonly DecorEntry[],
  node: Descendant,
  path: Path,
  editor: Editor | undefined,
  visit: (rec: Record<string, unknown>, dec: unknown) => void
) {
  for (const e of list) {
    const dec = e.decorate as
      | ((n: Descendant, p: Path, ctx: unknown) => readonly unknown[])
      | { read?: (ctx: Record<string, unknown>) => readonly unknown[] };
    let raw: readonly unknown[] | undefined;
    try {
      raw =
        typeof dec === 'function'
          ? dec(node, path, { editor, static: true })
          : dec.read?.({
              editor,
              entry: [node, path],
              static: true,
              store: editor ? getPluginStore(editor, e.pluginKey) : undefined,
              viewStore: editor
                ? getPluginViewStore(editor, e.pluginKey)
                : undefined,
            });
    } catch {
      continue;
    }
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item && typeof item === 'object') {
          visit(item as Record<string, unknown>, dec);
        }
      }
    }
  }
}

export function decorationHost(item: StaticDecoration) {
  const raw = item as {
    attributes?: Readonly<Record<string, unknown>>;
    attrs?: Readonly<Record<string, unknown>>;
    className?: string;
  };
  return createStaticElement(
    item.block ? 'div' : 'span',
    {
      ...toStaticReactProps(
        cleanDecorAttrs(raw.attributes ?? raw.attrs),
        typeof raw.className === 'string' && raw.className
          ? raw.className
          : undefined,
        undefined
      ),
      ...(item.key ? { 'data-editor-decoration-key': item.key } : {}),
      ...(item.kind === 'widget'
        ? { 'data-editor-decoration-side': item.side ?? 1 }
        : {}),
      [`data-editor-decoration-${item.kind}`]: true,
    },
    item.render ? createStaticElement(item.render, {}) : null,
    item.key
  );
}

function addInterval(items: StaticInterval[], item: StaticDecoration) {
  const from = item.block
    ? (item.from ??
      (Array.isArray(item.at) ? item.at : item.range?.anchor.path))
    : undefined;
  const a: Point | undefined = item.block
    ? from
      ? { offset: 0, path: from }
      : undefined
    : item.kind === 'widget' && item.at && 'path' in item.at
      ? item.at
      : item.range?.anchor;
  const b: Point | undefined = item.block
    ? a
      ? { offset: 0, path: item.to ?? item.range?.focus.path ?? a.path }
      : undefined
    : item.kind === 'widget' && item.at && 'path' in item.at
      ? item.at
      : item.range?.focus;
  if (!a || !b) return;
  const [start, end] = cmpPt(a, b) <= 0 ? [a, b] : [b, a];
  if (
    item.kind === 'replace' &&
    items.some(
      (o) =>
        o.item.kind === 'replace' &&
        Boolean(o.item.block) === Boolean(item.block) &&
        (item.block
          ? start.path[0] <= o.end.path[0] && o.start.path[0] <= end.path[0]
          : cmpPt(start, o.end) < 0 && cmpPt(o.start, end) < 0)
    )
  ) {
    return;
  }
  items.push({ end, item, start });
}

export function createStaticDecorateTextLeaf(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  pres?: StaticKit,
  decorations?: StaticInterval[]
) {
  const collected = collectDecorators(editor, kit, pres);
  if (!collected.length) return undefined;
  return (leaf: Descendant, path: Path) => {
    const spans: LeafDecorationSpan[] = [];
    runDecorators(collected, leaf, path, editor, (rec, dec) => {
      if (rec.kind === 'widget' || rec.kind === 'replace') {
        if (decorations) {
          addInterval(decorations, rec as unknown as StaticDecoration);
          return;
        }
        if (rec.block) return;
        const attrs = cleanDecorAttrs(rec.attributes ?? rec.attrs);
        const common = {
          ...(attrs ? { attrs } : {}),
          ...(typeof rec.className === 'string'
            ? { className: rec.className }
            : {}),
          ...(typeof rec.key === 'string' ? { key: rec.key } : {}),
          ...(rec.render ? { render: rec.render as () => unknown } : {}),
        };
        if (rec.kind === 'widget') {
          const pt =
            rec.at && typeof rec.at === 'object' && 'path' in rec.at
              ? (rec.at as Point)
              : (rec.range as { anchor?: Point } | undefined)?.anchor;
          if (
            pt &&
            Array.isArray(pt.path) &&
            pathEquals(pt.path, path) &&
            typeof pt.offset === 'number'
          ) {
            spans.push({
              anchorOffset: pt.offset,
              focusOffset: pt.offset,
              kind: 'widget',
              side: typeof rec.side === 'number' ? rec.side : 1,
              ...common,
            });
          }
          return;
        }
        const rep = (rec.range ?? rec) as { anchor?: Point; focus?: Point };
        if (
          rep.anchor &&
          rep.focus &&
          typeof rep.anchor.offset === 'number' &&
          typeof rep.focus.offset === 'number' &&
          pathEquals(rep.anchor.path, path) &&
          pathEquals(rep.focus.path, path)
        ) {
          spans.push({
            anchorOffset: rep.anchor.offset,
            atomic: rec.atomic !== false,
            focusOffset: rep.focus.offset,
            kind: 'replace',
            ...common,
          });
        }
        return;
      }
      const range = (rec.range ?? rec) as {
        anchor?: { offset?: number; path?: Path };
        focus?: { offset?: number; path?: Path };
      };
      if (
        !range.anchor ||
        !range.focus ||
        typeof range.anchor.offset !== 'number' ||
        typeof range.focus.offset !== 'number'
      ) {
        return;
      }
      if (
        Array.isArray(range.anchor.path) &&
        Array.isArray(range.focus.path) &&
        (!pathEquals(range.anchor.path, path) ||
          !pathEquals(range.focus.path, path))
      ) {
        return;
      }
      const attrs: Record<string, unknown> = {};
      mergeAttributes(attrs, rec.attributes ?? rec.attrs);
      if (typeof dec === 'object' && dec !== null) {
        const dAttrs = (dec as { attributes?: unknown }).attributes;
        mergeAttributes(
          attrs,
          typeof dAttrs === 'function'
            ? (dAttrs as (c: unknown) => unknown)({
                decoration: rec,
                editor,
                entry: [leaf, path],
              })
            : dAttrs
        );
      }
      const className =
        typeof rec.className === 'string'
          ? rec.className
          : typeof attrs.className === 'string'
            ? attrs.className
            : undefined;
      const clean = cleanDecorAttrs(attrs);
      spans.push({
        anchorOffset: range.anchor.offset,
        ...(clean ? { attrs: clean } : {}),
        ...(className ? { className } : {}),
        focusOffset: range.focus.offset,
      });
    });
    return spans;
  };
}

export function createStaticDecorateNode(
  editor: Editor | undefined,
  kit: StaticKit | undefined,
  pres?: StaticKit
) {
  const collected = collectDecorators(editor, kit, pres);
  if (!collected.length) return undefined;
  return (node: Descendant, path: Path) => {
    let attrs: Record<string, string> | undefined;
    const classes: string[] = [];
    runDecorators(collected, node, path, editor, (rec) => {
      if (
        rec.kind !== 'node' ||
        (Array.isArray(rec.at) && !pathEquals(rec.at as Path, path))
      ) {
        return;
      }
      if (typeof rec.className === 'string' && rec.className) {
        classes.push(rec.className);
      }
      for (const [k, v] of Object.entries(
        cleanDecorAttrs(rec.attributes ?? rec.attrs) ?? {}
      )) {
        if (v !== undefined) (attrs ??= {})[k] = v;
      }
    });
    return attrs || classes.length
      ? {
          attrs: attrs ?? {},
          ...(classes.length ? { className: classes.join(' ') } : {}),
        }
      : undefined;
  };
}

/** Renders inline decoration spans/widgets/replaces into StaticReactNode elements. */
export function renderStaticDecoratedText(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  keyPrefix: string,
  includeStringSpan?: boolean,
  inline: readonly StaticInterval[] = [],
  path: Path = [],
  commentIdsOut?: Set<string>
): StaticReactNode {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const marks: LeafDecorationSpan[] = [];
  const rawReplaces: Array<{
    end: number;
    span: LeafDecorationSpan;
    start: number;
  }> = [];
  const rawWidgets: Array<{
    offset: number;
    side: number;
    span: LeafDecorationSpan;
  }> = [];
  for (const s of spans) {
    const start = Math.max(0, Math.min(len, s.anchorOffset, s.focusOffset));
    const end = Math.max(
      0,
      Math.min(len, Math.max(s.anchorOffset, s.focusOffset))
    );
    if (s.kind === 'replace') {
      if (end > start) rawReplaces.push({ end, span: s, start });
    } else if (s.kind === 'widget') {
      rawWidgets.push({
        offset: Math.max(0, Math.min(len, s.anchorOffset)),
        side: typeof s.side === 'number' ? s.side : 1,
        span: s,
      });
    } else if (end > start) {
      cuts.add(start);
      cuts.add(end);
      marks.push({ ...s, anchorOffset: start, focusOffset: end });
    }
  }
  const replaces = resolveInlineReplaceWinners(rawReplaces);
  const widgets = rawWidgets
    .filter(
      (w) =>
        !replaces.some(
          (r) =>
            (w.offset > r.start && w.offset < r.end) ||
            (w.offset === r.start && w.side > 0) ||
            (w.offset === r.end && w.side < 0)
        )
    )
    .sort((a, b) => a.offset - b.offset || a.side - b.side);
  const cellRanges: CellRange[] = [];
  const contentMarks: LeafDecorationSpan[] = [];
  for (const m of marks) {
    if (m.attrs?.['data-live-markdown-cell'] !== undefined) {
      cellRanges.push({
        align: m.attrs['data-live-markdown-align'],
        end: m.focusOffset,
        key: m.attrs['data-live-markdown-cell'] ?? '',
        start: m.anchorOffset,
      });
    } else contentMarks.push(m);
  }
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
    ...replaces.map(({ end, span, start }, i) => ({
      first: true,
      from: start,
      item: {
        ...(span.attrs ? { attrs: span.attrs } : {}),
        ...(span.className ? { className: span.className } : {}),
        ...(span.render ? { render: span.render } : {}),
        key: span.key ?? `${keyPrefix}.r.${i}`,
        kind: 'replace' as const,
      } as StaticDecoration,
      to: end,
    })),
    ...widgets.map(({ offset, side, span }, i) => ({
      first: true,
      from: offset,
      item: {
        ...(span.attrs ? { attrs: span.attrs } : {}),
        ...(span.className ? { className: span.className } : {}),
        ...(span.render ? { render: span.render } : {}),
        key: span.key ?? `${keyPrefix}.w.${i}`,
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
          (o.item as { attrs?: Record<string, unknown> }).attrs?.[
            'data-live-markdown-cell'
          ] !== undefined;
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
            (extra ??= {})[k] = v;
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
