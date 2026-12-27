import * as C from '../core';
import type { LeafDecorationSpan } from '../core/dom-html-shared';
import * as PU from '../core/plugin-utils';
import { resolveSanitizedAttrs, serializeStyle } from '../core/render-spec';
import { orderRangePoints as orderPts } from '../core/tx-delete';
import { renderDecoratedLeaf } from './decorator-inline';
import * as DR from './decorator-runtime-cache';
import { clampOffset, syncAttr } from './dom-tree';
import { hasNativeCSSHighlights } from './highlights';
import { comparePoints } from './input-helpers';
import type { DOMSpec, HighlightRange, MountedBlockSlotView } from './types';

export { renderDecoratedLeaf };
export {
  buildRuntimeDecoratorPluginCtx,
  getInlineDecorationHostStore,
  hasDecoratorKind,
  invalidateRuntimeItems,
  isRuntimeDecoratorObserved,
  readRuntimeItems,
  resolveDecoratorRefreshBlocks,
  subscribeRuntimeDecoratorRefresh,
  syncInlineDecorationPortals,
} from './decorator-runtime-cache';

const attrValue = (key: string, value: unknown) =>
  key === 'style' && PU.isObj(value)
    ? serializeStyle(value) || undefined
    : PU.isObj(value) || typeof value === 'function'
      ? JSON.stringify(value)
      : String(value);

function sliceRangeToLeaf(
  path: C.Path,
  textLen: number,
  start: C.Point,
  end: C.Point
): readonly [number, number] | null {
  if (
    C.pathCompare(path, start.path) < 0 ||
    C.pathCompare(path, end.path) > 0
  ) {
    return null;
  }
  const a = C.pathEquals(path, start.path)
    ? clampOffset(start.offset, textLen)
    : 0;
  const b = C.pathEquals(path, end.path)
    ? clampOffset(end.offset, textLen)
    : textLen;
  return b > a ? [a, b] : null;
}

function mergeAttrRecords(
  base?: Record<string, unknown>,
  override?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!base) return override ? { ...override } : undefined;
  if (!override) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...override };
  const cn = [
    PU.nonEmptyString(base.className),
    PU.nonEmptyString(override.className),
  ]
    .filter(Boolean)
    .join(' ');
  if (cn) merged.className = cn;
  if (PU.isObj(base.style) && PU.isObj(override.style)) {
    merged.style = { ...base.style, ...override.style };
  }
  return merged;
}

function flattenDecorationAttrs(
  defaults: Record<string, unknown> | undefined,
  props: Record<string, unknown> | undefined,
  extraClass: unknown
) {
  const ec = PU.nonEmptyString(extraClass);
  const merged = mergeAttrRecords(
    defaults,
    ec ? { ...props, className: ec } : props
  );
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(merged ?? {})) {
    if (k === 'className' || v === undefined) continue;
    const str = attrValue(k, v);
    if (str !== undefined) (attrs ??= {})[k] = str;
  }
  return { attrs, className: PU.nonEmptyString(merged?.className) };
}

function resolveDefaultAttributes(
  specs: readonly unknown[],
  item: Record<string, unknown>,
  range?: { readonly anchor: C.Point; readonly focus: C.Point }
): Record<string, unknown> | undefined {
  let merged: Record<string, unknown> | undefined;
  for (const spec of specs) {
    let next: Record<string, unknown> | undefined;
    if (typeof spec === 'function') {
      try {
        next = PU.asObject(
          spec({ decoration: range ? { ...item, range } : item })
        );
      } catch {
        next = undefined;
      }
    } else next = PU.asObject(spec);
    if (next) merged = mergeAttrRecords(merged, next);
  }
  return merged;
}

const readRangeEndpoints = (item: Record<string, unknown>) => {
  const range = PU.asObject(item.range ?? item);
  const anchor = PU.asObject(range?.anchor) as C.Point | undefined;
  const focus = PU.asObject(range?.focus) as C.Point | undefined;
  return typeof anchor?.offset === 'number' && typeof focus?.offset === 'number'
    ? { anchor, focus }
    : null;
};

const hasPaintOnlyHighlights = (
  entry: { readonly decorate?: unknown; readonly pluginKey?: string },
  useHighlights: boolean
): boolean => {
  if (!useHighlights || !hasNativeCSSHighlights()) return false;
  const dec = PU.asObject(entry.decorate);
  return typeof dec?.highlights === 'function';
};

/** Collects paint-only CSS.highlights ranges from installed runtime decorators. */
function readRuntimeHighlightRanges(
  editor: C.Editor,
  root: string | undefined,
  decorators: readonly DR.RuntimeDecorator[] = C.facet(
    editor,
    C.decorationFacet
  )
): readonly HighlightRange[] {
  if (!decorators.length) return [];
  let out: HighlightRange[] | null = null;
  for (const entry of decorators) {
    if (!entry || DR.isIdleFindDecorator(editor, entry)) continue;
    const dec = PU.asObject(entry.decorate);
    if (typeof dec?.highlights !== 'function') continue;
    try {
      const items = (
        dec.highlights as (ctx: {
          readonly editor: C.Editor;
          readonly root?: string;
        }) => readonly HighlightRange[]
      )({ editor, root });
      if (Array.isArray(items) && items.length) {
        out ??= [];
        for (const item of items) out.push(item);
      }
    } catch {
      // isolate decorator failures
    }
  }
  return out ?? [];
}

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: C.Editor,
  root?: string,
  useHighlights = false
): DOMSpec['decorateTextLeaf'] {
  const decorators = C.facet(editor, C.decorationFacet);
  if (!decorators.length) return undefined;
  const decorateFn: NonNullable<DOMSpec['decorateTextLeaf']> & {
    isActive?: () => boolean;
  } = (leaf, path) => {
    const spans: LeafDecorationSpan[] = [];
    const acceptedWholeReplaces: Array<{
      readonly end: C.Point;
      readonly start: C.Point;
    }> = [];
    let ancestors: Array<readonly [C.ElementNode, C.Path]> | null = null;
    const getAncestors = () => {
      if (!ancestors) {
        ancestors = [];
        for (let len = 1; len < path.length; len += 1) {
          const p = path.slice(0, len);
          const n = C.nodeGet(editor, p, root);
          if (n && C.isElementNode(n)) ancestors.push([n, p]);
        }
      }
      return ancestors;
    };
    let autoIdx = 0;
    for (const entry of decorators) {
      if (
        !entry ||
        DR.isIdleFindDecorator(editor, entry) ||
        hasPaintOnlyHighlights(entry, useHighlights)
      ) {
        continue;
      }
      const batches: Array<readonly unknown[]> = [];
      const collect = (node: C.Descendant, at: C.Path) => {
        const items = DR.readDOMItems(editor, entry, node, at, root);
        if (items.length) batches.push(items);
      };
      collect(leaf, path);
      if (entry.pluginKey !== 'code-highlight' && path.length > 1) {
        for (const [n, p] of getAncestors()) collect(n, p);
      }
      if (!batches.length) continue;
      const attrSpecs: unknown[] = [];
      const pushAttrSpec = (raw: unknown) => {
        if (
          raw !== undefined &&
          (typeof raw === 'function' || PU.isObj(raw)) &&
          !attrSpecs.includes(raw)
        ) {
          attrSpecs.push(raw);
        }
      };
      if (entry.pluginKey) {
        for (const d of decorators) {
          if (d?.pluginKey === entry.pluginKey) {
            pushAttrSpec(PU.asObject(d.decorate)?.attributes);
          }
        }
        pushAttrSpec(
          PU.asObject(
            PU.asObject(C.pluginOptions(editor, entry.pluginKey))?.decorate
          )?.attributes
        );
      }
      pushAttrSpec(PU.asObject(entry.decorate)?.attributes);
      const seen = batches.length > 1 ? new Set<string>() : null;
      const isDup = (dk: string) => {
        if (!seen) return false;
        if (seen.has(dk)) return true;
        seen.add(dk);
        return false;
      };
      const pushSpan = (
        item: Record<string, unknown>,
        anchorOffset: number,
        focusOffset: number,
        kind: 'mark' | 'replace' | 'widget',
        extra: Partial<LeafDecorationSpan>,
        range?: { readonly anchor: C.Point; readonly focus: C.Point }
      ) => {
        const { attrs, className } = flattenDecorationAttrs(
          resolveDefaultAttributes(attrSpecs, item, range),
          PU.asObject(item.attributes ?? item.attrs),
          item.className
        );
        spans.push({
          anchorOffset,
          ...(attrs && { attrs }),
          ...(className && { className }),
          focusOffset,
          kind,
          ...extra,
        });
      };
      for (const batch of batches) {
        for (const item of batch) {
          if (!PU.isObj(item) || item.block === true || item.kind === 'node') {
            continue;
          }
          const { kind } = item;
          const renderOpt =
            typeof item.render === 'function'
              ? { render: item.render as () => unknown }
              : undefined;
          if (kind === 'widget') {
            const rawAt =
              PU.isObj(item.at) && 'path' in item.at
                ? (item.at as unknown as C.Point)
                : (PU.asObject(item.range)?.anchor as C.Point | undefined);
            if (
              !rawAt ||
              !Array.isArray(rawAt.path) ||
              typeof rawAt.offset !== 'number' ||
              !C.pathEquals(rawAt.path, path)
            ) {
              continue;
            }
            const key =
              typeof item.key === 'string'
                ? item.key
                : `iw:${entry.pluginKey ?? ''}:${path.join('.')}:${rawAt.offset}:${(autoIdx += 1)}`;
            if (isDup(`w:${key}`)) continue;
            pushSpan(item, rawAt.offset, rawAt.offset, 'widget', {
              key,
              ...renderOpt,
              side: typeof item.side === 'number' ? item.side : 1,
            });
            continue;
          }
          if (kind === 'replace') {
            const pts = readRangeEndpoints(item);
            if (!pts) continue;
            const [start, end] = orderPts(
              Array.isArray(pts.anchor.path)
                ? pts.anchor
                : { offset: pts.anchor.offset, path },
              Array.isArray(pts.focus.path)
                ? pts.focus
                : { offset: pts.focus.offset, path }
            );
            if (comparePoints(start, end) >= 0) continue;
            // Whole-range first-writer arbitration prevents orphan cross-leaf tails.
            if (
              acceptedWholeReplaces.some(
                (prev) =>
                  comparePoints(start, prev.end) < 0 &&
                  comparePoints(end, prev.start) > 0
              )
            ) {
              continue;
            }
            acceptedWholeReplaces.push({ end, start });
            const sliced = sliceRangeToLeaf(path, leaf.text.length, start, end);
            if (!sliced) continue;
            const key =
              typeof item.key === 'string'
                ? item.key
                : `ir:${entry.pluginKey ?? ''}:${path.join('.')}:${sliced[0]}-${sliced[1]}:${(autoIdx += 1)}`;
            if (isDup(`r:${key}`)) continue;
            pushSpan(
              item,
              sliced[0],
              sliced[1],
              'replace',
              { atomic: item.atomic !== false, key, ...renderOpt },
              { anchor: start, focus: end }
            );
            continue;
          }
          if (kind !== undefined && kind !== 'mark') continue;
          const pts = readRangeEndpoints(item);
          if (!pts) continue;
          let aOff = pts.anchor.offset;
          let fOff = pts.focus.offset;
          let orderedRange:
            | { readonly anchor: C.Point; readonly focus: C.Point }
            | undefined;
          if (Array.isArray(pts.anchor.path) && Array.isArray(pts.focus.path)) {
            const [start, end] = orderPts(pts.anchor, pts.focus);
            orderedRange = { anchor: start, focus: end };
            const sliced = sliceRangeToLeaf(path, leaf.text.length, start, end);
            if (!sliced) continue;
            [aOff, fOff] = sliced;
          }
          const { attrs, className } = flattenDecorationAttrs(
            resolveDefaultAttributes(attrSpecs, item, orderedRange),
            PU.asObject(item.attributes ?? item.attrs),
            item.className
          );
          const dk =
            typeof item.key === 'string'
              ? `m:${item.key}:${aOff}:${fOff}`
              : `m:${aOff}:${fOff}:${className ?? ''}:${attrs ? JSON.stringify(attrs) : ''}`;
          if (isDup(dk)) continue;
          spans.push({
            anchorOffset: aOff,
            ...(attrs && { attrs }),
            ...(className && { className }),
            focusOffset: fOff,
            ...(typeof item.key === 'string' && { key: item.key }),
            kind: 'mark',
          });
        }
      }
    }
    return spans;
  };
  decorateFn.isActive = () =>
    decorators.some(
      (entry) =>
        entry &&
        !DR.isIdleFindDecorator(editor, entry) &&
        !hasPaintOnlyHighlights(entry, useHighlights)
    );
  return decorateFn;
}

function resolveDirtyBlockIndices(
  dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null
): Iterable<number> | null {
  if (!dirty) return null;
  if (!Array.isArray(dirty)) return dirty as Iterable<number>;
  if (!dirty.length || typeof dirty[0] !== 'object') {
    return dirty as readonly number[];
  }
  const spans = dirty as readonly C.ChunkDiffSpan[];
  let total = 0;
  for (const s of spans) {
    if (s.prevEnd - s.prevStart !== s.nextEnd - s.nextStart) return null;
    total += s.nextEnd - s.nextStart;
  }
  if (total > 64) return null;
  const list: number[] = [];
  for (const s of spans) {
    for (let i = s.nextStart; i < s.nextEnd; i += 1) list.push(i);
  }
  return list;
}

function createRuntimeNodeDecoratorSync({
  editable,
  editor,
  root,
  runtimeDecorators,
  slotView,
}: {
  readonly editable?: HTMLElement;
  readonly editor: C.Editor;
  readonly root: string | undefined;
  readonly runtimeDecorators: readonly DR.RuntimeDecorator[];
  readonly slotView: MountedBlockSlotView;
}) {
  const nodeDecorators = runtimeDecorators.filter(
    ({ decorate, pluginKey }) =>
      pluginKey !== 'find' && DR.hasDecoratorKind(decorate, 'node')
  );
  const inlineStore = editable ? DR.getOrCreateInlineHostStore(editable) : null;
  const applied = new Map<HTMLElement, Map<string, string>>();
  const collectBlock = (
    i: number,
    block: C.Descendant,
    desired: Map<HTMLElement, Map<string, string>>
  ) => {
    for (const entry of nodeDecorators) {
      for (const item of DR.readDOMItems(editor, entry, block, [i], root)) {
        if (
          !PU.isObj(item) ||
          item.kind !== 'node' ||
          !PU.isObj(item.attributes)
        ) {
          continue;
        }
        const { at } = item;
        if (
          at !== undefined &&
          (!Array.isArray(at) || at.length !== 1 || typeof at[0] !== 'number')
        ) {
          continue;
        }
        const el = slotView.getBlockElement(at?.[0] ?? i);
        if (!el) continue;
        const rawAttrs: Record<string, string | undefined> = {};
        for (const [key, value] of Object.entries(item.attributes)) {
          const lower = key.toLowerCase();
          if (
            value == null ||
            value === false ||
            key === 'className' ||
            lower === 'class' ||
            lower === 'role'
          ) {
            continue;
          }
          const str = value === true ? '' : attrValue(key, value);
          if (str !== undefined) rawAttrs[key] = str;
        }
        const sanitized = resolveSanitizedAttrs(rawAttrs);
        if (sanitized.attrs.size || sanitized.style) {
          const target = PU.getOrInit(desired, el, () => new Map());
          for (const { name, value } of sanitized.attrs.values()) {
            target.set(name, value);
          }
          if (sanitized.style) {
            const prev = target.get('style');
            target.set(
              'style',
              prev ? `${prev}${sanitized.style}` : sanitized.style
            );
          }
        }
      }
    }
  };
  return {
    clear: () => {
      applied.clear();
      inlineStore?.clear();
    },
    sync(dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null) {
      const dirtyIndices = resolveDirtyBlockIndices(dirty);
      if (editable) {
        DR.syncInlineDecorationPortals(
          editable,
          slotView.getBlockElement,
          dirtyIndices
        );
      }
      if (!nodeDecorators.length) return;
      const desired = new Map<HTMLElement, Map<string, string>>();
      const touched = new Set<HTMLElement>(
        dirtyIndices ? undefined : applied.keys()
      );
      const children = dirtyIndices ? null : C.childrenGet(editor, root);
      const indices =
        dirtyIndices ??
        (slotView.isVirtualized && slotView.getMountedBlockIndices
          ? slotView.getMountedBlockIndices()
          : (children?.keys() ?? []));
      for (const i of indices) {
        if (dirtyIndices) {
          const el = slotView.getBlockElement(i);
          if (el) touched.add(el);
        }
        const block = children ? children[i] : C.blockAt(editor, i, root);
        if (block) collectBlock(i, block, desired);
      }
      for (const el of desired.keys()) touched.add(el);
      for (const el of touched) {
        const prev = applied.get(el);
        const next = desired.get(el);
        for (const key of prev?.keys() ?? []) {
          if (!next?.has(key)) el.removeAttribute(key);
        }
        if (next?.size) {
          for (const [key, value] of next) syncAttr(el, key, value);
          applied.set(el, next);
        } else applied.delete(el);
      }
    },
  };
}

export const runtimeDecoratorOps = {
  createNodeSync: createRuntimeNodeDecoratorSync,
  createTextLeaf: createRuntimeDecorateTextLeaf,
  readHighlights: readRuntimeHighlightRanges,
  observe: DR.observeRuntimeDecorators,
  renderLeaf: renderDecoratedLeaf,
};
