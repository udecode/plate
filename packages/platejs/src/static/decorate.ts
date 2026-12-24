import { pathCompare, pathEquals } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import type { CompiledKit } from '../core/plugins';
import type { Descendant, Path, Point } from '../core/types';
import {
  type LeafDecorationSpan,
  renderDecoratedRawText,
  resolveInlineReplaceWinners,
  serializeAttrs,
} from '../html/core-html';
import {
  coerceStaticString,
  createStaticElement,
  mergeAttributes,
  toStaticReactProps,
} from './kit';
import type {
  StaticDecoration,
  StaticInterval,
  StaticReactNode,
} from './types';

function compareStaticPoints(a: Point, b: Point) {
  return pathCompare(a.path, b.path) || a.offset - b.offset;
}

export function renderStaticDecoratedHtml(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  commentIds: Set<string>
): string {
  const len = rawText.length;
  const rawReplaces: Array<{
    readonly end: number;
    readonly span: LeafDecorationSpan;
    readonly start: number;
  }> = [];
  const rawWidgets: Array<{
    readonly offset: number;
    readonly side: number;
    readonly span: LeafDecorationSpan;
  }> = [];
  const marks: LeafDecorationSpan[] = [];
  for (const s of spans) {
    if (s.kind === 'replace') {
      const start = Math.max(0, Math.min(len, s.anchorOffset, s.focusOffset));
      const end = Math.max(
        0,
        Math.min(len, Math.max(s.anchorOffset, s.focusOffset))
      );
      if (end > start) rawReplaces.push({ end, span: s, start });
    } else if (s.kind === 'widget') {
      rawWidgets.push({
        offset: Math.max(0, Math.min(len, s.anchorOffset)),
        side: typeof s.side === 'number' ? s.side : 1,
        span: s,
      });
    } else {
      marks.push(s);
    }
  }
  const replaces = resolveInlineReplaceWinners(rawReplaces);
  const cellRanges = marks
    .filter((m) => m.attrs?.['data-live-markdown-cell'] !== undefined)
    .map((m) => ({
      align: m.attrs?.['data-live-markdown-align'],
      end: Math.max(0, Math.min(len, Math.max(m.anchorOffset, m.focusOffset))),
      key: m.attrs?.['data-live-markdown-cell'] ?? '',
      start: Math.max(
        0,
        Math.min(len, Math.min(m.anchorOffset, m.focusOffset))
      ),
    }))
    .filter((c) => c.end > c.start)
    .sort((a, b) => a.start - b.start);
  const contentMarks = cellRanges.length
    ? marks.filter((m) => m.attrs?.['data-live-markdown-cell'] === undefined)
    : marks;
  if (!replaces.length && !rawWidgets.length && !cellRanges.length) {
    return renderDecoratedRawText(rawText, marks, commentIds);
  }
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
  const cellAt = (pos: number) =>
    cellRanges.find((c) => pos >= c.start && pos < c.end);
  const renderMarkGap = (a: number, b: number) => {
    if (b <= a) return '';
    const sub = contentMarks.flatMap((m) => {
      const s = Math.max(a, Math.min(m.anchorOffset, m.focusOffset));
      const e = Math.min(b, Math.max(m.anchorOffset, m.focusOffset));
      return e > s ? [{ ...m, anchorOffset: s - a, focusOffset: e - a }] : [];
    });
    return renderDecoratedRawText(rawText.slice(a, b), sub, commentIds);
  };
  const renderWidgetHtml = (w: (typeof widgets)[number]) =>
    `<span${serializeAttrs(
      w.span.attrs,
      w.span.className || undefined,
      undefined,
      {
        ...(w.span.key ? { 'data-editor-decoration-key': w.span.key } : {}),
        'data-editor-decoration-side': String(w.side),
        'data-editor-decoration-widget': 'true',
      }
    )}></span>`;
  const renderReplaceHtml = (r: (typeof replaces)[number]) =>
    r.span.attrs || r.span.className || r.span.key
      ? `<span${serializeAttrs(
          r.span.attrs,
          r.span.className || undefined,
          undefined,
          {
            ...(r.span.key ? { 'data-editor-decoration-key': r.span.key } : {}),
            'data-editor-decoration-replace': 'true',
          }
        )}></span>`
      : '';
  let out = '';
  let openCellKey: string | null = null;
  const syncCell = (cell: (typeof cellRanges)[number] | undefined) => {
    const nextKey = cell ? cell.key : null;
    if (nextKey === openCellKey) return;
    if (openCellKey !== null) out += '</span>';
    if (cell && nextKey !== null) {
      out += `<span${serializeAttrs(
        {
          ...(cell.align ? { 'data-live-markdown-align': cell.align } : {}),
          'data-live-markdown': 'table-cell',
          'data-live-markdown-cell': nextKey,
        },
        undefined,
        undefined,
        { 'data-editor-decoration': 'true' }
      )}>`;
    }
    openCellKey = nextKey;
  };
  const emitWidgets = (off: number, pred: (side: number) => boolean) => {
    for (const w of widgets) {
      if (w.offset === off && pred(w.side)) {
        syncCell(
          w.span.attrs?.['data-live-markdown-cell'] !== undefined
            ? undefined
            : cellAt(off)
        );
        out += renderWidgetHtml(w);
      }
    }
  };
  const emitGap = (a: number, b: number) => {
    if (b <= a) return;
    const cuts = new Set<number>([a, b]);
    for (const w of widgets) {
      if (w.offset > a && w.offset < b) cuts.add(w.offset);
    }
    for (const c of cellRanges) {
      if (c.start > a && c.start < b) cuts.add(c.start);
      if (c.end > a && c.end < b) cuts.add(c.end);
    }
    const sorted = [...cuts].sort((x, y) => x - y);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (i > 0) emitWidgets(sorted[i], () => true);
      syncCell(cellAt(sorted[i]));
      out += renderMarkGap(sorted[i], sorted[i + 1]);
    }
  };
  let cursor = 0;
  for (const r of replaces) {
    if (r.start > cursor) {
      if (cursor === 0) emitWidgets(0, () => true);
      emitGap(cursor, r.start);
    }
    emitWidgets(r.start, (side) =>
      cursor === 0 && r.start === 0 ? true : side < 0
    );
    syncCell(cellAt(r.start));
    out += renderReplaceHtml(r);
    emitWidgets(r.end, (side) => (r.end === len ? true : side >= 0));
    cursor = r.end;
  }
  if (cursor < len) {
    if (cursor === 0) emitWidgets(0, () => true);
    emitGap(cursor, len);
    emitWidgets(len, () => true);
  } else if (!len) {
    emitWidgets(0, () => true);
  }
  syncCell(undefined);
  return out;
}

function serializeStaticStyleValue(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const css = Object.entries(v as Record<string, unknown>)
      .filter(([, sv]) => sv !== undefined && sv !== null && sv !== '')
      .map(([sk, sv]) => {
        const prop = sk.startsWith('--')
          ? sk
          : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return `${prop}:${String(sv)}`;
      })
      .join(';');
    return css || undefined;
  }
  return undefined;
}

export function decorationHost(item: StaticDecoration) {
  const cleanAttrs: Record<string, string | undefined> = {};
  const rawAttrs = item as {
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly attrs?: Readonly<Record<string, unknown>>;
    readonly className?: string;
  };
  const extra = rawAttrs.attributes ?? rawAttrs.attrs;
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (
        k === 'className' ||
        v === undefined ||
        /^data-editor(?:-|$)/i.test(k)
      ) {
        continue;
      }
      if (k === 'style') {
        const css = serializeStaticStyleValue(v);
        if (css) cleanAttrs.style = css;
      } else {
        cleanAttrs[k] = coerceStaticString(v);
      }
    }
  }
  const reactProps = toStaticReactProps(
    cleanAttrs,
    typeof rawAttrs.className === 'string' && rawAttrs.className
      ? rawAttrs.className
      : undefined,
    undefined
  );
  const attrs: Record<string, unknown> = {
    ...reactProps,
    'data-editor-decoration-key': item.key,
    'data-editor-decoration-side': item.side ?? 1,
    [`data-editor-decoration-${item.kind}`]: true,
  };
  return createStaticElement(
    item.block ? 'div' : 'span',
    attrs,
    item.render ? createStaticElement(item.render, {}) : null,
    item.key
  );
}

function addStaticDecoration(items: StaticInterval[], item: StaticDecoration) {
  let a: Point | undefined;
  let b: Point | undefined;
  if (item.block) {
    const from =
      item.from ?? (Array.isArray(item.at) ? item.at : item.range?.anchor.path);
    if (!from) return;
    const to = item.to ?? item.range?.focus.path ?? from;
    a = { path: from, offset: 0 };
    b = { path: to, offset: 0 };
  } else if (item.kind === 'widget' && item.at && 'path' in item.at) {
    a = item.at;
    b = item.at;
  } else {
    a = item.range?.anchor;
    b = item.range?.focus;
  }
  if (!a || !b) return;
  const [start, end] = compareStaticPoints(a, b) <= 0 ? [a, b] : [b, a];
  if (
    item.kind === 'replace' &&
    items.some(
      (other) =>
        other.item.kind === 'replace' &&
        !!other.item.block === !!item.block &&
        (item.block
          ? start.path[0] <= other.end.path[0] &&
            other.start.path[0] <= end.path[0]
          : compareStaticPoints(start, other.end) < 0 &&
            compareStaticPoints(other.start, end) < 0)
    )
  ) {
    return;
  }
  items.push({ start, end, item });
}

export function createStaticDecorateTextLeaf(
  editor: Editor | undefined,
  kit: CompiledKit | undefined,
  presentation?: CompiledKit,
  decorations?: StaticInterval[]
) {
  const collected: Array<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }> = [];
  const seen = new Set<unknown>();
  const addDecorator = (pluginKey: string, dec: unknown): void => {
    if (!dec || (typeof dec !== 'function' && typeof dec !== 'object')) return;
    if (
      typeof dec === 'object' &&
      (dec as { readonly static?: unknown }).static === false
    ) {
      return;
    }
    if (
      typeof dec !== 'function' &&
      typeof (dec as { readonly read?: unknown }).read !== 'function'
    ) {
      return;
    }
    if (seen.has(dec)) return;
    seen.add(dec);
    collected.push({ decorate: dec, pluginKey });
  };
  const activeKit = kit ?? editor?.kit;
  for (const entry of activeKit?.pluginsOrdered ?? []) {
    if (editOnly(entry, 'decorate')) continue;
    const peer = presentation?.pluginsByKey.get(entry.key);
    if (presentation && !peer) continue;
    const base = entry.handle.spec.decorate;
    const opts = entry.options.decorate;
    const peerDec = peer?.options.decorate ?? peer?.handle.spec.decorate;
    if (
      peerDec &&
      typeof peerDec === 'object' &&
      'static' in peerDec &&
      peerDec.static === false
    ) {
      continue;
    }
    addDecorator(
      entry.key,
      base && typeof base === 'object' && opts && typeof opts === 'object'
        ? { ...base, ...opts }
        : (opts ?? base)
    );
  }
  if (collected.length === 0) return undefined;

  return (leaf: Descendant, path: Path) => {
    const spans: Array<import('../html/core-html').LeafDecorationSpan> = [];
    for (const entry of collected) {
      const dec = entry.decorate as
        | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly attributes?: Record<string, unknown>;
            readonly read?: (ctx: {
              readonly editor: Editor | undefined;
              readonly entry: readonly [Descendant, Path];
              readonly static?: boolean;
              readonly store?: unknown;
              readonly viewStore?: unknown;
            }) => readonly unknown[];
          };
      let rawRanges: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          rawRanges = dec(leaf, path, { editor });
        } else if (dec && typeof dec.read === 'function') {
          const plugin = activeKit?.pluginsByKey.get(entry.pluginKey);
          const portal = plugin ? editor?.plugin(plugin.handle) : undefined;
          rawRanges = dec.read({
            editor,
            entry: [leaf, path],
            static: true,
            store: portal?.store,
            viewStore: portal?.viewStore,
          });
        }
      } catch {
        continue;
      }
      if (!Array.isArray(rawRanges)) continue;
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (rec.kind === 'widget' || rec.kind === 'replace') {
          if (decorations) {
            addStaticDecoration(decorations, rec as StaticDecoration);
            continue;
          }
          if (rec.block) continue;
          if (rec.kind === 'widget') {
            const atPt =
              rec.at && typeof rec.at === 'object' && 'path' in rec.at
                ? (rec.at as Point)
                : ((rec.range as { readonly anchor?: Point } | undefined)
                    ?.anchor ?? undefined);
            if (
              !atPt ||
              !Array.isArray(atPt.path) ||
              !pathEquals(atPt.path, path) ||
              typeof atPt.offset !== 'number'
            ) {
              continue;
            }
            const cleanAttrs: Record<string, string | undefined> = {};
            const rawAttrs = (rec.attributes ?? rec.attrs) as
              | Record<string, unknown>
              | undefined;
            if (rawAttrs && typeof rawAttrs === 'object') {
              for (const [k, v] of Object.entries(rawAttrs)) {
                if (
                  k !== 'className' &&
                  v !== undefined &&
                  !/^data-editor(?:-|$)/i.test(k)
                ) {
                  cleanAttrs[k] = coerceStaticString(v);
                }
              }
            }
            spans.push({
              anchorOffset: atPt.offset,
              ...(Object.keys(cleanAttrs).length && { attrs: cleanAttrs }),
              ...(typeof rec.className === 'string' && {
                className: rec.className,
              }),
              focusOffset: atPt.offset,
              ...(typeof rec.key === 'string' && { key: rec.key }),
              kind: 'widget',
              side: typeof rec.side === 'number' ? rec.side : 1,
            });
            continue;
          }
          const repRange = (rec.range ?? rec) as {
            readonly anchor?: Point;
            readonly focus?: Point;
          };
          if (
            !repRange.anchor ||
            !repRange.focus ||
            typeof repRange.anchor.offset !== 'number' ||
            typeof repRange.focus.offset !== 'number' ||
            !pathEquals(repRange.anchor.path, path) ||
            !pathEquals(repRange.focus.path, path)
          ) {
            continue;
          }
          const cleanAttrs: Record<string, string | undefined> = {};
          const rawAttrs = (rec.attributes ?? rec.attrs) as
            | Record<string, unknown>
            | undefined;
          if (rawAttrs && typeof rawAttrs === 'object') {
            for (const [k, v] of Object.entries(rawAttrs)) {
              if (
                k !== 'className' &&
                v !== undefined &&
                !/^data-editor(?:-|$)/i.test(k)
              ) {
                cleanAttrs[k] = coerceStaticString(v);
              }
            }
          }
          spans.push({
            anchorOffset: repRange.anchor.offset,
            atomic: rec.atomic !== false,
            ...(Object.keys(cleanAttrs).length && { attrs: cleanAttrs }),
            ...(typeof rec.className === 'string' && {
              className: rec.className,
            }),
            focusOffset: repRange.focus.offset,
            ...(typeof rec.key === 'string' && { key: rec.key }),
            kind: 'replace',
          });
          continue;
        }
        const range = (rec.range ?? rec) as {
          readonly anchor?: { readonly offset?: number; readonly path?: Path };
          readonly focus?: { readonly offset?: number; readonly path?: Path };
        };
        if (
          !range.anchor ||
          !range.focus ||
          typeof range.anchor.offset !== 'number' ||
          typeof range.focus.offset !== 'number'
        ) {
          continue;
        }
        const aPath = range.anchor.path;
        const fPath = range.focus.path;
        if (
          Array.isArray(aPath) &&
          Array.isArray(fPath) &&
          (aPath.length !== path.length ||
            fPath.length !== path.length ||
            !aPath.every((v, idx) => v === path[idx]) ||
            !fPath.every((v, idx) => v === path[idx]))
        ) {
          continue;
        }
        const attrs: Record<string, unknown> = {};
        mergeAttributes(attrs, rec.attributes ?? rec.attrs);
        if (typeof dec === 'object') {
          const { attributes } = dec;
          mergeAttributes(
            attrs,
            typeof attributes === 'function'
              ? (attributes as (context: unknown) => unknown)({
                  decoration: item,
                  editor,
                  entry: [leaf, path],
                })
              : attributes
          );
        }
        const className =
          typeof rec.className === 'string'
            ? rec.className
            : typeof attrs?.className === 'string'
              ? attrs.className
              : undefined;
        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (attrs) {
          cleanAttrs = {};
          for (const [k, v] of Object.entries(attrs)) {
            if (
              k === 'className' ||
              v === undefined ||
              /^data-editor(?:-|$)/i.test(k)
            ) {
              continue;
            }
            if (k === 'style' && v !== null && typeof v === 'object') {
              const css = Object.entries(v as Record<string, unknown>)
                .filter(
                  ([, sv]) => sv !== undefined && sv !== null && sv !== ''
                )
                .map(([sk, sv]) => {
                  const prop = sk.startsWith('--')
                    ? sk
                    : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
                  return `${prop}:${String(sv)}`;
                })
                .join(';');
              if (css) cleanAttrs[k] = css;
            } else {
              cleanAttrs[k] = coerceStaticString(v);
            }
          }
        }
        spans.push({
          anchorOffset: range.anchor.offset,
          ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
          ...(className ? { className } : {}),
          focusOffset: range.focus.offset,
        });
      }
    }
    return spans;
  };
}

export function createStaticDecorateNode(
  editor: Editor | undefined,
  kit: CompiledKit | undefined,
  presentation?: CompiledKit
):
  | ((
      node: Descendant,
      path: Path
    ) => { attrs: Record<string, string>; className?: string } | undefined)
  | undefined {
  const collected: Array<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }> = [];
  const seen = new Set<unknown>();
  const activeKit = kit ?? editor?.kit;
  for (const entry of activeKit?.pluginsOrdered ?? []) {
    if (editOnly(entry, 'decorate')) continue;
    const peer = presentation?.pluginsByKey.get(entry.key);
    if (presentation && !peer) continue;
    const base = entry.handle.spec.decorate;
    const opts = entry.options.decorate;
    const peerDec = peer?.options.decorate ?? peer?.handle.spec.decorate;
    if (
      peerDec &&
      typeof peerDec === 'object' &&
      'static' in peerDec &&
      peerDec.static === false
    ) {
      continue;
    }
    const dec =
      base && typeof base === 'object' && opts && typeof opts === 'object'
        ? { ...base, ...opts }
        : (opts ?? base);
    if (!dec || (typeof dec !== 'function' && typeof dec !== 'object')) {
      continue;
    }
    if (
      typeof dec === 'object' &&
      ((dec as { readonly static?: unknown }).static === false ||
        typeof (dec as { readonly read?: unknown }).read !== 'function')
    ) {
      continue;
    }
    if (seen.has(dec)) continue;
    seen.add(dec);
    collected.push({ decorate: dec, pluginKey: entry.key });
  }
  if (!collected.length) return undefined;

  return (node: Descendant, path: Path) => {
    let attrs: Record<string, string> | undefined;
    const classes: string[] = [];
    for (const entry of collected) {
      const dec = entry.decorate as
        | ((n: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly read?: (ctx: {
              readonly editor: Editor | undefined;
              readonly entry: readonly [Descendant, Path];
              readonly static?: boolean;
              readonly store?: unknown;
              readonly viewStore?: unknown;
            }) => readonly unknown[];
          };
      let raw: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          raw = dec(node, path, { editor, static: true });
        } else if (typeof dec.read === 'function') {
          const plugin = activeKit?.pluginsByKey.get(entry.pluginKey);
          const portal = plugin ? editor?.plugin(plugin.handle) : undefined;
          raw = dec.read({
            editor,
            entry: [node, path],
            static: true,
            store: portal?.store,
            viewStore: portal?.viewStore,
          });
        }
      } catch {
        continue;
      }
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (rec.kind !== 'node') continue;
        if (Array.isArray(rec.at) && !pathEquals(rec.at as Path, path)) {
          continue;
        }
        if (typeof rec.className === 'string' && rec.className) {
          classes.push(rec.className);
        }
        const rawAttrs = (rec.attributes ?? rec.attrs) as
          | Record<string, unknown>
          | undefined;
        if (rawAttrs && typeof rawAttrs === 'object') {
          for (const [k, v] of Object.entries(rawAttrs)) {
            if (
              k === 'className' ||
              v === undefined ||
              /^data-editor(?:-|$)/i.test(k)
            ) {
              continue;
            }
            if (k === 'style') {
              const css = serializeStaticStyleValue(v);
              if (css) (attrs ??= {}).style = css;
              continue;
            }
            const s = coerceStaticString(v);
            if (s !== undefined) {
              (attrs ??= {})[k] = s;
            }
          }
        }
      }
    }
    if (!attrs && !classes.length) return undefined;
    return {
      attrs: attrs ?? {},
      ...(classes.length ? { className: classes.join(' ') } : {}),
    };
  };
}

export function renderStaticDecoratedText(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  keyPrefix: string,
  includeStringSpan?: boolean,
  inline: readonly StaticInterval[] = [],
  path: Path = []
): StaticReactNode {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const valid: Array<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }> = [];
  const rawSpanReplaces: Array<{
    readonly end: number;
    readonly span: LeafDecorationSpan;
    readonly start: number;
  }> = [];
  const spanWidgets: Array<{
    readonly offset: number;
    readonly span: LeafDecorationSpan;
  }> = [];
  for (const s of spans) {
    if (s.kind === 'replace') {
      const start = Math.max(0, Math.min(len, s.anchorOffset, s.focusOffset));
      const end = Math.min(len, Math.max(s.anchorOffset, s.focusOffset));
      if (end > start) rawSpanReplaces.push({ end, span: s, start });
      continue;
    }
    if (s.kind === 'widget') {
      spanWidgets.push({
        offset: Math.max(0, Math.min(len, s.anchorOffset)),
        span: s,
      });
      continue;
    }
    const start = Math.max(0, Math.min(s.anchorOffset, s.focusOffset));
    const end = Math.min(len, Math.max(s.anchorOffset, s.focusOffset));
    if (end <= start) continue;
    cuts.add(start);
    cuts.add(end);
    valid.push({ ...s, anchorOffset: start, focusOffset: end });
  }
  const spanOverlays = [
    ...resolveInlineReplaceWinners(rawSpanReplaces).map(
      ({ end, span, start }, idx) => ({
        first: true,
        from: start,
        item: {
          ...(span.attrs ? { attrs: span.attrs } : {}),
          ...(span.className ? { className: span.className } : {}),
          key: span.key ?? `${keyPrefix}.r.${idx}`,
          kind: 'replace' as const,
        } as StaticDecoration,
        to: end,
      })
    ),
    ...spanWidgets.map(({ offset, span }, idx) => ({
      first: true,
      from: offset,
      item: {
        ...(span.attrs ? { attrs: span.attrs } : {}),
        ...(span.className ? { className: span.className } : {}),
        key: span.key ?? `${keyPrefix}.w.${idx}`,
        kind: 'widget' as const,
        side: span.side ?? 1,
      } as StaticDecoration,
      to: offset,
    })),
  ];
  const overlays = [
    ...inline.map(({ item, start, end }) => ({
      item,
      from: pathEquals(start.path, path) ? start.offset : 0,
      to: pathEquals(end.path, path) ? end.offset : len,
      first: pathEquals(start.path, path),
    })),
    ...spanOverlays,
  ];
  for (const { from, to } of overlays) {
    if (from >= 0 && from <= len) cuts.add(from);
    if (to >= 0 && to <= len) cuts.add(to);
  }
  if (!overlays.length && valid.length === 0) {
    return includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-string': 'true',
            'data-editor-start': 0,
            'data-editor-end': rawText.length,
          },
          rawText.length > 0 ? rawText : '\uFEFF',
          `${keyPrefix}.s`
        )
      : rawText;
  }
  const cellRanges = valid
    .filter((s) => s.attrs?.['data-live-markdown-cell'] !== undefined)
    .map((s) => ({
      align: s.attrs?.['data-live-markdown-align'],
      end: s.focusOffset,
      key: s.attrs?.['data-live-markdown-cell'] ?? '',
      start: s.anchorOffset,
    }))
    .sort((a, b) => a.start - b.start);
  const contentValid = cellRanges.length
    ? valid.filter((s) => s.attrs?.['data-live-markdown-cell'] === undefined)
    : valid;
  const cellAt = (pos: number) =>
    cellRanges.find((c) => pos >= c.start && pos < c.end);
  const points = Array.from(cuts).sort((a, b) => a - b);
  const parts: StaticReactNode[] = [];
  let activeCell: (typeof cellRanges)[number] | undefined;
  let activeCellParts: StaticReactNode[] = [];
  const flushCell = () => {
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
        activeCellParts,
        `${keyPrefix}.cell.${activeCell.key}`
      )
    );
    activeCell = undefined;
    activeCellParts = [];
  };
  const pushPart = (
    node: StaticReactNode,
    cell: (typeof cellRanges)[number] | undefined
  ) => {
    if (!cellRanges.length) {
      parts.push(node);
      return;
    }
    if (cell?.key !== activeCell?.key) {
      flushCell();
      activeCell = cell;
    }
    if (activeCell) activeCellParts.push(node);
    else parts.push(node);
  };
  for (let i = 0; i < points.length; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    let hidden = false;
    for (const { item, from, to, first } of overlays) {
      if (item.kind === 'replace' && start >= from && start < to) hidden = true;
      if (first && start === from) {
        const rawItem = item as {
          readonly attrs?: Readonly<Record<string, unknown>>;
        };
        const isEmptyCellWidget =
          item.kind === 'widget' &&
          rawItem.attrs?.['data-live-markdown-cell'] !== undefined;
        pushPart(
          decorationHost(item),
          isEmptyCellWidget ? undefined : cellAt(from)
        );
      }
    }
    if (hidden || end === undefined) continue;
    if (end <= start) continue;
    const chunk = rawText.slice(start, end);
    let mergedAttrs: Record<string, string | undefined> | undefined;
    let mergedClass = '';
    const commentLayers: Array<{
      active: boolean;
      attrs?: Record<string, string | undefined>;
      className: string;
      readonly id: string;
    }> = [];
    for (const s of contentValid) {
      if (s.anchorOffset <= start && s.focusOffset >= end) {
        const rawCommentId = s.attrs?.['data-comment-id'];
        if (typeof rawCommentId === 'string' && rawCommentId.length > 0) {
          const commentIds = rawCommentId.split(/\s+/).filter(Boolean);
          const active = s.attrs?.['data-comment-active'];
          const isActive = active === 'true' || active === '';
          let extraAttrs: Record<string, string | undefined> | undefined;
          if (s.attrs) {
            for (const [k, v] of Object.entries(s.attrs)) {
              if (
                v === undefined ||
                k === 'data-comment' ||
                k === 'data-comment-id' ||
                k === 'data-comment-ids' ||
                k === 'data-comment-active'
              ) {
                continue;
              }
              extraAttrs ??= {};
              extraAttrs[k] = v;
            }
          }
          for (const cid of commentIds) {
            const existing = commentLayers.find((layer) => layer.id === cid);
            if (existing) {
              if (isActive) existing.active = true;
              if (s.className) {
                existing.className = existing.className
                  ? `${existing.className} ${s.className}`
                  : s.className;
              }
              if (extraAttrs) {
                existing.attrs = Object.assign(
                  existing.attrs ?? {},
                  extraAttrs
                );
              }
            } else {
              commentLayers.push({
                active: isActive,
                ...(extraAttrs ? { attrs: { ...extraAttrs } } : {}),
                className: s.className ?? '',
                id: cid,
              });
            }
          }
          continue;
        }
        if (s.attrs) {
          mergedAttrs = Object.assign(mergedAttrs ?? {}, s.attrs);
        }
        if (s.className) {
          mergedClass = mergedClass
            ? `${mergedClass} ${s.className}`
            : s.className;
        }
      }
    }
    let rendered: StaticReactNode = includeStringSpan
      ? createStaticElement(
          'span',
          {
            'data-editor-string': 'true',
            'data-editor-start': start,
            'data-editor-end': end,
          },
          chunk,
          `${keyPrefix}.s.${i}`
        )
      : chunk;
    if (mergedAttrs || mergedClass) {
      rendered = createStaticElement(
        'span',
        {
          'data-editor-decoration': 'true',
          ...toStaticReactProps(
            mergedAttrs,
            mergedClass || undefined,
            undefined
          ),
        },
        rendered,
        `${keyPrefix}.d.${i}`
      );
    }
    for (let ci = commentLayers.length - 1; ci >= 0; ci -= 1) {
      const layer = commentLayers[ci];
      rendered = createStaticElement(
        'span',
        {
          'data-comment': 'true',
          'data-comment-id': layer.id,
          ...(layer.active ? { 'data-comment-active': 'true' } : {}),
          'data-editor-decoration': 'true',
          ...toStaticReactProps(
            layer.attrs,
            layer.className || undefined,
            undefined
          ),
        },
        rendered,
        `${keyPrefix}.c.${i}.${ci}`
      );
    }
    pushPart(rendered, cellAt(start));
  }
  flushCell();
  return parts;
}
