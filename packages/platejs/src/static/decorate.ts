import { pathCompare, pathEquals } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import type { CompiledKit } from '../core/plugins';
import type { Descendant, Path, Point } from '../core/types';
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

export function decorationHost(item: StaticDecoration) {
  return createStaticElement(
    item.block ? 'div' : 'span',
    {
      'data-editor-decoration-key': item.key,
      'data-editor-decoration-side': item.side ?? 1,
      [`data-editor-decoration-${item.kind}`]: true,
    },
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
    const spans: Array<{
      readonly anchorOffset: number;
      readonly attrs?: Readonly<Record<string, string | undefined>>;
      readonly className?: string;
      readonly focusOffset: number;
    }> = [];
    for (const entry of collected) {
      const dec = entry.decorate as
        | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly attributes?: Record<string, unknown>;
            readonly read?: (ctx: {
              readonly store?: unknown;
              readonly editor: Editor | undefined;
              readonly entry: readonly [Descendant, Path];
            }) => readonly unknown[];
          };
      let rawRanges: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          rawRanges = dec(leaf, path, { editor });
        } else if (dec && typeof dec.read === 'function') {
          const plugin = activeKit?.pluginsByKey.get(entry.pluginKey);
          rawRanges = dec.read({
            editor,
            entry: [leaf, path],
            store: plugin ? editor?.plugin(plugin.handle).store : undefined,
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
          }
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

export function renderStaticDecoratedText(
  rawText: string,
  spans: ReadonlyArray<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }>,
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
  for (const s of spans) {
    const start = Math.max(0, Math.min(s.anchorOffset, s.focusOffset));
    const end = Math.min(len, Math.max(s.anchorOffset, s.focusOffset));
    if (end <= start) continue;
    cuts.add(start);
    cuts.add(end);
    valid.push({ ...s, anchorOffset: start, focusOffset: end });
  }
  const overlays = inline.map(({ item, start, end }) => ({
    item,
    from: pathEquals(start.path, path) ? start.offset : 0,
    to: pathEquals(end.path, path) ? end.offset : len,
    first: pathEquals(start.path, path),
  }));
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
  const points = Array.from(cuts).sort((a, b) => a - b);
  const parts: StaticReactNode[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    let hidden = false;
    for (const { item, from, to, first } of overlays) {
      if (item.kind === 'replace' && start >= from && start < to) hidden = true;
      if (first && start === from) parts.push(decorationHost(item));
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
    for (const s of valid) {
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
    parts.push(rendered);
  }
  return parts;
}
