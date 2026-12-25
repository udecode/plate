import {
  blockAt as plateBlockAt,
  childrenGet,
  type ChunkDiffSpan,
  decorationFacet,
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodesPath,
  type Path,
  pathCompare,
  pathEquals,
  pluginOptions,
  type Point,
} from '../core';
import {
  asObject,
  getOrInit,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import { isProtectedEditorAttr } from '../core/render-spec';
import {
  resolveInlineReplaceWinners,
  type LeafDecorationSpan,
} from '../html/core-html';
import { applyAttrs, createEmptyZeroWidthSpan } from './create-leaf';
import {
  ATTR_DECORATION_REPLACE,
  ATTR_DECORATION_WIDGET,
  ATTR_LEAF_SLICE,
  childIndex,
  clampOffset,
  collectTextNodesInSubtree,
  elOf,
  getAttr,
  hasAttr,
  isTextDOM,
  isTextHost,
  isZeroWidth,
  resolveTextHostPoint,
  syncAttr,
} from './dom-tree';
import { codePointStep, comparePoints } from './input-helpers';
import {
  domTextLength,
  type InlineDecoOps,
  isElOrWidgetDom,
  setDeco,
} from './input/points';
import { wordDeleteOffset } from './motion';
import { descendDomPath, getContentContainer } from './reconciler';
import type { DOMSpec, EditorDomElement, MountedBlockSlotView } from './types';

export function buildRuntimeDecoratorPluginCtx(
  editor: Editor,
  pluginKey: string | undefined
): Record<string, unknown> {
  if (!pluginKey || !hasPlugin(editor, pluginKey)) return {};
  try {
    return {
      options: pluginOptions(editor, pluginKey),
      store: getPluginStore(editor, pluginKey),
      viewStore: getPluginViewStore(editor, pluginKey),
    };
  } catch {
    return {};
  }
}

type RuntimeRead = {
  hasObserve: boolean;
  values: WeakMap<
    Descendant,
    WeakMap<Descendant, Map<string, readonly unknown[]>>
  >;
  version: number;
};
const runtimeReads = new WeakMap<Editor, WeakMap<object, RuntimeRead>>();
const observedDecorators = new WeakMap<Editor, Map<object, number>>();
const runtimeDecoListeners = new WeakMap<
  Editor,
  Set<(decorate: object, opts?: unknown) => void>
>();

const hasObserverHooks = (decorate: unknown): boolean => {
  const obj = asObject(decorate);
  return (
    typeof obj?.observe === 'function' || typeof obj?.subscribe === 'function'
  );
};

export function resolveDecoratorRefreshBlocks(
  editor: Editor,
  root: string | undefined,
  opts: unknown
): readonly number[] | null {
  if (!isObj(opts)) return null;
  const rec = opts as {
    readonly blockIndices?: readonly number[];
    readonly clear?: boolean;
    readonly keys?: ReadonlyArray<string | number>;
    readonly nodeKeys?: 'all' | ReadonlyArray<string | number>;
  };
  if (rec.clear || rec.nodeKeys === 'all') return null;
  const rawKeys = Array.isArray(rec.nodeKeys)
    ? rec.nodeKeys
    : Array.isArray(rec.keys)
      ? rec.keys
      : null;
  const rawBlocks = Array.isArray(rec.blockIndices) ? rec.blockIndices : null;
  if (!rawKeys && !rawBlocks) return null;
  const out = new Set<number>();
  if (rawBlocks) {
    for (const i of rawBlocks) if (typeof i === 'number' && i >= 0) out.add(i);
    return [...out];
  }
  const targetRoot = root ?? 'main';
  for (const key of rawKeys ?? []) {
    const p = nodesPath(editor, key as NodeKey, targetRoot);
    if (p && typeof p[0] === 'number') out.add(p[0]);
  }
  return [...out];
}

export const invalidateRuntimeItems = (
  editor: Editor,
  decorate: object,
  opts?: unknown,
  root?: string
) => {
  const byDeco = runtimeReads.get(editor);
  const source = byDeco?.get(decorate);
  if (!byDeco || !source) return;
  const dirtyBlocks = resolveDecoratorRefreshBlocks(editor, root, opts);
  if (dirtyBlocks === null) {
    byDeco.delete(decorate);
    return;
  }
  if (!dirtyBlocks.length) {
    const rec = asObject(opts);
    if (
      (Array.isArray(rec?.nodeKeys) && rec.nodeKeys.length) ||
      (Array.isArray(rec?.keys) && rec.keys.length)
    ) {
      byDeco.delete(decorate);
    }
    return;
  }
  for (const i of dirtyBlocks) {
    const b = plateBlockAt(editor, i, root);
    if (b) source.values.delete(b);
  }
};

export const isRuntimeDecoratorObserved = (
  editor: Editor,
  decorate: object
): boolean => (observedDecorators.get(editor)?.get(decorate) ?? 0) > 0;

export function subscribeRuntimeDecoratorRefresh(
  editor: Editor,
  listener: (decorate: object, opts?: unknown) => void
): () => void {
  const set = getOrInit(runtimeDecoListeners, editor, () => new Set());
  set.add(listener);
  return () => set.delete(listener);
}

const safeCall = (fn: () => void) => {
  try {
    fn();
  } catch {
    // isolate observer / subscriber failures
  }
};

function observeRuntimeDecorators(
  editor: Editor,
  runtimeDecorators: ReadonlyArray<{
    readonly decorate?: unknown;
    readonly pluginKey?: string;
  }>,
  refreshInPlace: (opts?: {
    readonly blockIndices?: readonly number[];
  }) => void,
  root?: string
): () => void {
  const cleanups: Array<() => void> = [];
  const observed = getOrInit(observedDecorators, editor, () => new Map());
  for (const entry of runtimeDecorators) {
    const dec = entry.decorate as
      | {
          readonly observe?: (
            ctx: Record<string, unknown>
          ) => (() => void) | void;
          readonly subscribe?: (
            refresh: (opts?: unknown) => void
          ) => (() => void) | void;
        }
      | undefined;
    if (!hasObserverHooks(dec) || !dec) continue;
    const decObj = dec as object;
    const notify = (opts?: unknown) => {
      invalidateRuntimeItems(editor, decObj, opts, root);
      const dirty = resolveDecoratorRefreshBlocks(editor, root, opts);
      if (dirty === null) refreshInPlace();
      else if (dirty.length) refreshInPlace({ blockIndices: dirty });
      for (const fn of runtimeDecoListeners.get(editor) ?? []) fn(decObj, opts);
    };
    observed.set(decObj, (observed.get(decObj) ?? 0) + 1);
    cleanups.push(() => {
      const next = (observed.get(decObj) ?? 1) - 1;
      if (next <= 0) observed.delete(decObj);
      else observed.set(decObj, next);
    });
    const addCleanup = (fn: () => (() => void) | void) =>
      safeCall(() => {
        const u = fn();
        if (typeof u === 'function') cleanups.push(u);
      });
    const { observe, subscribe } = dec;
    if (typeof observe === 'function') {
      addCleanup(() =>
        observe({
          ...buildRuntimeDecoratorPluginCtx(editor, entry.pluginKey),
          editor,
          refresh: notify,
        })
      );
    }
    if (typeof subscribe === 'function') addCleanup(() => subscribe(notify));
  }
  return () => {
    for (const c of cleanups.splice(0)) safeCall(c);
  };
}

export function readRuntimeItems(
  editor: Editor,
  pluginKey: string | undefined,
  decorate: unknown,
  node: Descendant,
  path: Path,
  cache = true,
  root?: string
): readonly unknown[] {
  if (
    !decorate ||
    (typeof decorate !== 'object' && typeof decorate !== 'function')
  ) {
    return [];
  }
  const { version } = editor.state;
  const sources = cache
    ? getOrInit(runtimeReads, editor, () => new WeakMap())
    : runtimeReads.get(editor);
  let source = sources?.get(decorate);
  if (
    sources &&
    (!source || (!source.hasObserve && source.version !== version))
  ) {
    source = {
      hasObserve: source ? false : hasObserverHooks(decorate),
      values: new WeakMap(),
      version,
    };
    sources.set(decorate, source);
  }
  const blockKey =
    path.length === 1
      ? node
      : (plateBlockAt(editor, path[0], root ?? editor.state.root) ?? node);
  const paths = source
    ? getOrInit(
        getOrInit(source.values, blockKey, () => new WeakMap()),
        node,
        () => new Map()
      )
    : undefined;
  const key = `${pluginKey}:${path.join(',')}`;
  const cached = paths?.get(key);
  if (cached) return cached;
  const ctx = { ...buildRuntimeDecoratorPluginCtx(editor, pluginKey), editor };
  const items =
    typeof decorate === 'function'
      ? decorate(node, path, ctx)
      : (decorate as { read?: (ctx: unknown) => unknown }).read?.({
          ...ctx,
          entry: [node, path],
        });
  const result = Array.isArray(items) ? items : [];
  paths?.set(key, result);
  return result;
}

export const hasDecoratorKind = (decorate: unknown, kind: string): boolean => {
  const kinds = asObject(decorate)?.kinds;
  return !Array.isArray(kinds) || kinds.includes(kind);
};

type RuntimeDecorator = {
  readonly decorate: unknown;
  readonly pluginKey?: string;
};

const readDOMItems = (
  editor: Editor,
  { decorate, pluginKey }: RuntimeDecorator,
  node: Descendant,
  path: Path,
  root?: string
) => {
  try {
    return readRuntimeItems(
      editor,
      pluginKey,
      decorate,
      node,
      path,
      true,
      root
    );
  } catch {
    return [];
  }
};

export const serializeStyleAttr = (value: Record<string, unknown>) =>
  Object.entries(value)
    .filter(([, v]) => v != null && v !== '')
    .map(
      ([n, v]) =>
        `${n.startsWith('--') ? n : n.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${String(v)}`
    )
    .join(';');

const attrValue = (key: string, value: unknown) =>
  key === 'style' && isObj(value)
    ? serializeStyleAttr(value) || undefined
    : isObj(value) || typeof value === 'function'
      ? JSON.stringify(value)
      : String(value);

const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
  comparePoints(a, b) <= 0 ? [a, b] : [b, a];

function sliceRangeToLeaf(
  path: Path,
  textLen: number,
  start: Point,
  end: Point
): readonly [number, number] | null {
  if (pathCompare(path, start.path) < 0 || pathCompare(path, end.path) > 0) {
    return null;
  }
  const a = pathEquals(path, start.path)
    ? clampOffset(start.offset, textLen)
    : 0;
  const b = pathEquals(path, end.path)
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
    nonEmptyString(base.className),
    nonEmptyString(override.className),
  ]
    .filter(Boolean)
    .join(' ');
  if (cn) merged.className = cn;
  if (isObj(base.style) && isObj(override.style)) {
    merged.style = { ...base.style, ...override.style };
  }
  return merged;
}

function flattenDecorationAttrs(
  defaults: Record<string, unknown> | undefined,
  props: Record<string, unknown> | undefined,
  extraClass: unknown
) {
  const ec = nonEmptyString(extraClass);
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
  return { attrs, className: nonEmptyString(merged?.className) };
}

function resolveDefaultAttributes(
  specs: readonly unknown[],
  item: Record<string, unknown>,
  range?: { readonly anchor: Point; readonly focus: Point }
): Record<string, unknown> | undefined {
  let merged: Record<string, unknown> | undefined;
  for (const spec of specs) {
    let next: Record<string, unknown> | undefined;
    if (typeof spec === 'function') {
      try {
        next = asObject(
          spec({ decoration: range ? { ...item, range } : item })
        );
      } catch {
        next = undefined;
      }
    } else next = asObject(spec);
    if (next) merged = mergeAttrRecords(merged, next);
  }
  return merged;
}

interface InlineDecorationHostEntry {
  readonly element: HTMLElement;
  readonly key: string;
  readonly render: () => unknown;
}

interface InlineDecorationHostStore {
  readonly getSnapshot: () => readonly InlineDecorationHostEntry[];
  readonly subscribe: (listener: () => void) => () => void;
}

const EMPTY_INLINE_HOSTS: readonly InlineDecorationHostEntry[] =
  /*#__PURE__*/
  Object.freeze([]);
const docsWithInlinePortals = new WeakSet<Document>();

type InternalInlineHostStore = InlineDecorationHostStore & {
  readonly active: Map<string, InlineDecorationHostEntry>;
  readonly byBlock: Map<number, Set<string>>;
  readonly clear: () => void;
  readonly publish: () => void;
};

const inlineHostStores = new WeakMap<HTMLElement, InternalInlineHostStore>();

function getOrCreateInlineHostStore(
  editable: HTMLElement
): InternalInlineHostStore {
  return getOrInit(inlineHostStores, editable, () => {
    const active = new Map<string, InlineDecorationHostEntry>();
    const byBlock = new Map<number, Set<string>>();
    const listeners = new Set<() => void>();
    let snap: readonly InlineDecorationHostEntry[] = EMPTY_INLINE_HOSTS;
    const notify = () => {
      for (const fn of [...listeners]) safeCall(fn);
    };
    return {
      active,
      byBlock,
      clear() {
        if (!active.size && snap === EMPTY_INLINE_HOSTS) return;
        active.clear();
        byBlock.clear();
        snap = EMPTY_INLINE_HOSTS;
        notify();
      },
      getSnapshot: () => snap,
      publish() {
        const next = active.size
          ? Array.from(active.values())
          : EMPTY_INLINE_HOSTS;
        if (
          next.length === snap.length &&
          next.every(
            (e, i) =>
              e.element === snap[i]?.element &&
              e.key === snap[i]?.key &&
              e.render === snap[i]?.render
          )
        ) {
          return;
        }
        snap = next;
        notify();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
}

export function getInlineDecorationHostStore(
  editable: HTMLElement
): InlineDecorationHostStore {
  return getOrCreateInlineHostStore(editable);
}

function scanPortalHosts(
  scope: HTMLElement,
  editable: HTMLElement,
  active: Map<string, InlineDecorationHostEntry>,
  found?: Set<string>,
  byBlock?: Map<number, Set<string>>,
  topBlockIndex?: Map<Element, number>
): boolean {
  let touched = false;
  for (const el of scope.querySelectorAll<EditorDomElement>(
    '[data-editor-decoration-portal="true"]'
  )) {
    if (el.closest('[data-editor]') !== editable) continue;
    const k = el.getAttribute('data-editor-decoration-key');
    const render = el.__edDr;
    if (!k || typeof render !== 'function') continue;
    found?.add(k);
    const existing = active.get(k);
    if (!existing || existing.element !== el || existing.render !== render) {
      active.set(k, { element: el, key: k, render });
      touched = true;
    }
    if (byBlock && topBlockIndex) {
      let topBlock: Element | null = null;
      for (
        let cur: Element | null = el.parentElement;
        cur && cur !== editable;
        cur = cur.parentElement
      ) {
        if (cur.getAttribute('data-editor-node') === 'element') topBlock = cur;
      }
      const idx = topBlock ? topBlockIndex.get(topBlock) : undefined;
      if (idx !== undefined) {
        getOrInit(byBlock, idx, () => new Set()).add(k);
      }
    }
  }
  return touched;
}

export function syncInlineDecorationPortals(
  editable: HTMLElement,
  getBlockElement?: (index: number) => HTMLElement | null,
  dirtyIndices?: Iterable<number> | null
): void {
  const inlineStore = getOrCreateInlineHostStore(editable);
  if (
    !inlineStore.active.size &&
    !docsWithInlinePortals.has(editable.ownerDocument)
  ) {
    return;
  }
  const { active, byBlock } = inlineStore;
  if (dirtyIndices && getBlockElement) {
    let touched = false;
    for (const i of dirtyIndices) {
      const prev = byBlock.get(i);
      const blockEl = getBlockElement(i);
      const found = new Set<string>();
      if (blockEl && scanPortalHosts(blockEl, editable, active, found)) {
        touched = true;
      }
      if (prev) {
        for (const k of prev) {
          if (!found.has(k)) {
            active.delete(k);
            touched = true;
          }
        }
      }
      if (found.size) byBlock.set(i, found);
      else byBlock.delete(i);
    }
    if (!touched) return;
  } else {
    active.clear();
    byBlock.clear();
    const topBlockIndex = new Map<Element, number>();
    let blockOrd = 0;
    for (const ch of editable.children) {
      if (ch.getAttribute('data-editor-node') === 'element') {
        topBlockIndex.set(ch, blockOrd);
        blockOrd += 1;
      }
    }
    scanPortalHosts(
      editable,
      editable,
      active,
      undefined,
      byBlock,
      topBlockIndex
    );
  }
  inlineStore.publish();
}

const readRangeEndpoints = (item: Record<string, unknown>) => {
  const range = asObject(item.range ?? item);
  const anchor = asObject(range?.anchor) as Point | undefined;
  const focus = asObject(range?.focus) as Point | undefined;
  return typeof anchor?.offset === 'number' && typeof focus?.offset === 'number'
    ? { anchor, focus }
    : null;
};

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): DOMSpec['decorateTextLeaf'] {
  const decorators = facet(editor, decorationFacet);
  if (!decorators.length) return undefined;
  return (leaf, path) => {
    const spans: LeafDecorationSpan[] = [];
    const acceptedWholeReplaces: Array<{
      readonly end: Point;
      readonly start: Point;
    }> = [];
    let ancestors: Array<readonly [ElementNode, Path]> | null = null;
    const getAncestors = () => {
      if (!ancestors) {
        ancestors = [];
        for (let len = 1; len < path.length; len += 1) {
          const p = path.slice(0, len);
          const n = nodeGet(editor, p, root);
          if (n && isElementNode(n)) ancestors.push([n, p]);
        }
      }
      return ancestors;
    };
    let autoIdx = 0;
    for (const entry of decorators) {
      if (!entry) continue;
      const batches: Array<readonly unknown[]> = [];
      const collect = (node: Descendant, at: Path) => {
        const items = readDOMItems(editor, entry, node, at, root);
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
          (typeof raw === 'function' || isObj(raw)) &&
          !attrSpecs.includes(raw)
        ) {
          attrSpecs.push(raw);
        }
      };
      if (entry.pluginKey) {
        for (const d of decorators) {
          if (d?.pluginKey === entry.pluginKey) {
            pushAttrSpec(asObject(d.decorate)?.attributes);
          }
        }
        pushAttrSpec(
          asObject(asObject(pluginOptions(editor, entry.pluginKey))?.decorate)
            ?.attributes
        );
      }
      pushAttrSpec(asObject(entry.decorate)?.attributes);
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
        range?: { readonly anchor: Point; readonly focus: Point }
      ) => {
        const { attrs, className } = flattenDecorationAttrs(
          resolveDefaultAttributes(attrSpecs, item, range),
          asObject(item.attributes ?? item.attrs),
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
          if (!isObj(item) || item.block === true || item.kind === 'node') {
            continue;
          }
          const { kind } = item;
          const renderOpt =
            typeof item.render === 'function'
              ? { render: item.render as () => unknown }
              : undefined;
          if (kind === 'widget') {
            const rawAt =
              isObj(item.at) && 'path' in item.at
                ? (item.at as unknown as Point)
                : (asObject(item.range)?.anchor as Point | undefined);
            if (
              !rawAt ||
              !Array.isArray(rawAt.path) ||
              typeof rawAt.offset !== 'number' ||
              !pathEquals(rawAt.path, path)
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
            | { readonly anchor: Point; readonly focus: Point }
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
            asObject(item.attributes ?? item.attrs),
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
}

function resolveDirtyBlockIndices(
  dirty?: Iterable<number> | readonly ChunkDiffSpan[] | null
): Iterable<number> | null {
  if (!dirty) return null;
  if (!Array.isArray(dirty)) return dirty as Iterable<number>;
  if (!dirty.length || typeof dirty[0] !== 'object') {
    return dirty as readonly number[];
  }
  const spans = dirty as readonly ChunkDiffSpan[];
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
  readonly editor: Editor;
  readonly root: string | undefined;
  readonly runtimeDecorators: readonly RuntimeDecorator[];
  readonly slotView: MountedBlockSlotView;
}) {
  const nodeDecorators = runtimeDecorators.filter(({ decorate }) =>
    hasDecoratorKind(decorate, 'node')
  );
  const inlineStore = editable ? getOrCreateInlineHostStore(editable) : null;
  const applied = new Map<HTMLElement, Map<string, string>>();
  const collectBlock = (
    i: number,
    block: Descendant,
    desired: Map<HTMLElement, Map<string, string>>
  ) => {
    for (const entry of nodeDecorators) {
      for (const item of readDOMItems(editor, entry, block, [i], root)) {
        if (!isObj(item) || item.kind !== 'node' || !isObj(item.attributes)) {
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
        for (const [key, value] of Object.entries(item.attributes)) {
          const lower = key.toLowerCase();
          if (
            value == null ||
            value === false ||
            key === 'className' ||
            lower === 'role' ||
            lower.startsWith('on') ||
            isProtectedEditorAttr(lower)
          ) {
            continue;
          }
          const str = value === true ? '' : attrValue(key, value);
          if (str !== undefined) {
            getOrInit(desired, el, () => new Map()).set(key, str);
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
    sync(dirty?: Iterable<number> | readonly ChunkDiffSpan[] | null) {
      const dirtyIndices = resolveDirtyBlockIndices(dirty);
      if (editable) {
        syncInlineDecorationPortals(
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
      const children = dirtyIndices ? null : childrenGet(editor, root);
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
        const block = children ? children[i] : plateBlockAt(editor, i, root);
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

const commentAttr = /^data-comment(?:-ids?|-active)?$/;
const BLOCK_OR_HIDDEN_DISPLAY_RE = /(?:^|;)\s*display\s*:\s*(?:block|none)\b/i;
const BLANK_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const DECO_INLINE_SEL = `[${ATTR_LEAF_SLICE}],[${ATTR_DECORATION_REPLACE}],[${ATTR_DECORATION_WIDGET}]`;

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

const textHostAt = (
  container: HTMLElement,
  children: readonly Descendant[],
  index: number
) => leafHostsIn(container)[textOrdinalForChildIndex(children, index)];

function leafHostsIn(container: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const walk = (el: HTMLElement) => {
    for (const ch of el.children as Iterable<HTMLElement>) {
      if (isTextHost(ch)) out.push(ch);
      else if (!isElOrWidgetDom(ch)) walk(ch);
    }
  };
  walk(container);
  return out;
}

function textChildIndexAtOrdinal(
  children: readonly Descendant[],
  ordinal: number
): number {
  for (let i = 0, rem = ordinal; i < children.length; i += 1) {
    if (!isElementNode(children[i])) {
      if (rem === 0) return i;
      rem -= 1;
    }
  }
  return -1;
}

function textOrdinalForChildIndex(
  children: readonly Descendant[],
  childIdx: number
): number {
  let ord = 0;
  for (let i = 0; i < childIdx && i < children.length; i += 1) {
    if (!isElementNode(children[i])) ord += 1;
  }
  return ord;
}

const numAttr = (el: Element, name: string): number => {
  const raw = getAttr(el, name);
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? v : -1;
};

const attrRange = (
  el: Element,
  kind: 'replace' | 'slice'
): readonly [number, number] => [
  numAttr(el, `data-editor-${kind}-start`),
  numAttr(el, `data-editor-${kind}-end`),
];

function textOffsetInSubtree(
  container: HTMLElement,
  target: globalThis.Text,
  offset: number,
  zeroForEmpty: boolean
): number | null {
  const texts: globalThis.Text[] = [];
  collectTextNodesInSubtree(container, texts);
  let acc = 0;
  for (const t of texts) {
    if (t === target) {
      return acc + (zeroForEmpty && !domTextLength(t) ? 0 : offset);
    }
    acc += domTextLength(t);
  }
  return null;
}

function domPointInSubtree(
  container: HTMLElement,
  localOffset: number,
  preferAfter: boolean,
  emptyToLength = false
): readonly [Node, number] | null {
  const texts: globalThis.Text[] = [];
  collectTextNodesInSubtree(container, texts);
  if (!texts.length) return null;
  let rem = localOffset;
  for (let i = 0; i < texts.length; i += 1) {
    const t = texts[i];
    const len = domTextLength(t);
    if (
      rem < len ||
      (rem === len && (!preferAfter || i === texts.length - 1))
    ) {
      return [t, emptyToLength && !len ? t.length : Math.min(rem, t.length)];
    }
    rem -= len;
  }
  const last = texts.at(-1);
  return last ? [last, last.length] : null;
}

function resolveSlicePartOffset(part: Element, atEnd: boolean): number {
  const buf = numAttr(part, 'data-editor-slice-offset');
  if (buf >= 0) return buf;
  if (hasAttr(part, ATTR_LEAF_SLICE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-slice-end' : 'data-editor-slice-start'
    );
  }
  if (hasAttr(part, ATTR_DECORATION_REPLACE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-replace-end' : 'data-editor-replace-start'
    );
  }
  if (hasAttr(part, ATTR_DECORATION_WIDGET)) {
    return numAttr(part, 'data-editor-widget-offset');
  }
  if (hasAttr(part, 'data-live-markdown-cell')) {
    const kids = part.childNodes;
    for (
      let i = atEnd ? kids.length - 1 : 0;
      atEnd ? i >= 0 : i < kids.length;
      i += atEnd ? -1 : 1
    ) {
      const ch = kids[i];
      if (ch.nodeType === 1) {
        const v = resolveSlicePartOffset(ch as Element, atEnd);
        if (v >= 0) return v;
      }
    }
  }
  return isZeroWidth(part) ? 0 : -1;
}

const isCellWrap = (node: Node): node is Element =>
  node.nodeType === 1 &&
  hasAttr(node as Element, 'data-live-markdown-cell') &&
  !hasAttr(node as Element, ATTR_DECORATION_WIDGET);

function collectLeafParts(host: HTMLElement): ChildNode[] {
  const out: ChildNode[] = [];
  for (const ch of host.childNodes) {
    if (isCellWrap(ch)) out.push(...ch.childNodes);
    else out.push(ch);
  }
  return out;
}

function domBoundaryPoint(
  el: Element,
  after: boolean,
  fallbackHost: HTMLElement
): readonly [Node, number] {
  const parent = el.parentNode ?? fallbackHost;
  const idx = childIndex(parent, el);
  return [parent, after ? idx + 1 : idx];
}

function fromSliceHost(
  host: HTMLElement,
  node: Node,
  offset: number
): number | null {
  if (node === host || (isCellWrap(node) && host.contains(node))) {
    const kids = node.childNodes;
    if (!kids.length) return 0;
    const at = offset < kids.length ? kids[offset] : null;
    if (at?.nodeType === 1) {
      const v = resolveSlicePartOffset(at as Element, false);
      if (v >= 0) return v;
    }
    const prev = offset > 0 ? kids[Math.min(offset, kids.length) - 1] : null;
    const pv =
      prev?.nodeType === 1 ? resolveSlicePartOffset(prev as Element, true) : -1;
    return Math.max(pv, 0);
  }
  const part = elOf(node)?.closest<HTMLElement>(DECO_INLINE_SEL);
  if (!part || !host.contains(part)) return null;
  if (hasAttr(part, ATTR_LEAF_SLICE)) {
    const [start, end] = attrRange(part, 'slice');
    if (start < 0 || end < 0) return null;
    return isTextDOM(node)
      ? Math.max(
          start,
          Math.min(
            end,
            start + (textOffsetInSubtree(part, node, offset, false) ?? offset)
          )
        )
      : offset > 0
        ? end
        : start;
  }
  const v = resolveSlicePartOffset(part, offset > 0);
  return v >= 0 ? v : null;
}

function toSliceHost(
  host: HTMLElement,
  offset: number,
  preferAfter: boolean
): readonly [Node, number] | null {
  const kids = collectLeafParts(host);
  let fallback: readonly [Node, number] | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  const noteFallback = (dist: number, pt: readonly [Node, number]) => {
    if (dist < bestDist) {
      bestDist = dist;
      fallback = pt;
    }
  };
  const isSliceAt = (n: ChildNode | undefined, start: number) =>
    Boolean(
      n?.nodeType === 1 &&
      hasAttr(n as Element, ATTR_LEAF_SLICE) &&
      numAttr(n as Element, 'data-editor-slice-start') === start
    );
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i];
    if (ch.nodeType !== 1) continue;
    const el = ch as HTMLElement;
    const bufSide = getAttr(el, 'data-editor-deco-buffer');
    if (bufSide) {
      const bo = numAttr(el, 'data-editor-slice-offset');
      if (bo >= 0) {
        const pt = domBoundaryPoint(el, bufSide === 'after', host);
        if (
          offset === bo &&
          !(preferAfter && bufSide === 'before' && isSliceAt(kids[i + 1], bo))
        ) {
          return pt;
        }
        noteFallback(Math.abs(offset - bo), pt);
      }
      continue;
    }
    if (hasAttr(el, ATTR_LEAF_SLICE)) {
      const [s, e] = attrRange(el, 'slice');
      if (s < 0 || e < 0) continue;
      const pointAtLocal = (local: number): readonly [Node, number] =>
        domPointInSubtree(el, local, preferAfter) ?? [el, 0];
      if (offset >= s && offset <= e) {
        if (preferAfter && offset === e) {
          let hasLater = false;
          for (let j = i + 1; j < kids.length && !hasLater; j += 1) {
            hasLater = isSliceAt(kids[j], e);
          }
          if (hasLater) continue;
        }
        return pointAtLocal(offset - s);
      }
      noteFallback(
        offset < s ? s - offset : offset - e,
        pointAtLocal(offset < s ? 0 : e - s)
      );
      continue;
    }
    if (hasAttr(el, ATTR_DECORATION_REPLACE)) {
      const [rs, re] = attrRange(el, 'replace');
      if (rs >= 0 && re >= 0) {
        noteFallback(
          offset < rs ? rs - offset : offset > re ? offset - re : 0,
          domBoundaryPoint(el, offset > rs, host)
        );
      }
      continue;
    }
    if (isZeroWidth(el)) {
      const zwPt = resolveTextHostPoint(el, 0);
      if (zwPt) return zwPt;
    }
  }
  return fallback ?? [host, 0];
}

const inlineSlicePointOps: Pick<InlineDecoOps, 'fromDOM' | 'toDOM'> = {
  fromDOM(blockEl, node, offset, resolveChain) {
    const directTextHost = elOf(node)?.closest<HTMLElement>(
      '[data-editor-node="text"]'
    );
    if (!directTextHost || !blockEl.contains(directTextHost)) return null;
    const owner = resolveChain(directTextHost.parentElement);
    if (!owner) return null;
    const ord = leafHostsIn(getContentContainer(owner.domEl)).indexOf(
      directTextHost
    );
    const childIdx =
      ord !== -1 ? textChildIndexAtOrdinal(owner.model.children, ord) : -1;
    const leaf = childIdx >= 0 ? owner.model.children[childIdx] : null;
    if (!leaf || !isTextNode(leaf)) return null;
    const resolved = directTextHost.querySelector(DECO_INLINE_SEL)
      ? fromSliceHost(directTextHost, node, offset)
      : isTextDOM(node)
        ? textOffsetInSubtree(directTextHost, node, offset, true)
        : null;
    return resolved !== null
      ? {
          offset: clampOffset(resolved, leaf.text.length),
          path: [...owner.path, childIdx],
        }
      : null;
  },
  toDOM(container, model, index, offset, preferAfter) {
    const targetLeaf = model.children[index];
    if (!targetLeaf || !isTextNode(targetLeaf)) return null;
    const textHost = textHostAt(container, model.children, index);
    if (!textHost) return null;
    const clamped = clampOffset(offset, targetLeaf.text.length);
    if (textHost.querySelector(DECO_INLINE_SEL)) {
      const slicePt = toSliceHost(textHost, clamped, preferAfter);
      if (slicePt) return slicePt;
    }
    return domPointInSubtree(textHost, clamped, preferAfter, true);
  },
};

type ReplaceInterval = {
  readonly atomic: boolean;
  readonly end: number;
  readonly start: number;
};

function readReplaceIntervals(
  blockEl: HTMLElement | null,
  blockModel: Descendant | null,
  path: Path
): {
  readonly intervals: readonly ReplaceInterval[];
  readonly text: string;
} | null {
  if (!blockEl || !blockModel || path.length < 2) return null;
  const relPath = path.slice(1);
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  if (!descended || !isElementNode(descended.model)) return null;
  const index = relPath.at(-1) ?? 0;
  const leaf = descended.model.children[index];
  if (!leaf || !isTextNode(leaf)) return null;
  const textHost = textHostAt(
    getContentContainer(descended.dom),
    descended.model.children,
    index
  );
  const els = textHost?.querySelectorAll<HTMLElement>(
    `[${ATTR_DECORATION_REPLACE}="true"]`
  );
  if (!els?.length) return null;
  const intervals: ReplaceInterval[] = [];
  for (const el of els) {
    const [start, end] = attrRange(el, 'replace');
    if (start >= 0 && end > start) {
      intervals.push({
        atomic: getAttr(el, 'data-editor-replace-atomic') !== 'false',
        end,
        start,
      });
    }
  }
  return intervals.length ? { intervals, text: leaf.text } : null;
}

function clampAtomicWordTarget(
  text: string,
  offset: number,
  forward: boolean,
  intervals: readonly ReplaceInterval[]
): number {
  let target = wordDeleteOffset(text, offset, forward);
  for (const iv of intervals) {
    if (iv.atomic && target > iv.start && target < iv.end) {
      target = forward ? iv.end : iv.start;
    }
  }
  return target;
}

const findAtomicBoundary = (
  intervals: readonly ReplaceInterval[],
  offset: number,
  forward: boolean
) =>
  intervals.find(
    (iv) =>
      iv.atomic &&
      (forward
        ? offset >= iv.start && offset < iv.end
        : offset > iv.start && offset <= iv.end)
  );

const inlineDecoOpsImpl: InlineDecoOps = {
  ...inlineSlicePointOps,
  del(getBlockEl, getBlock, sel, forward, word) {
    const readAt = (path: Path) =>
      readReplaceIntervals(getBlockEl(path[0]), getBlock(path[0]), path);
    if (
      !pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset
    ) {
      const [from, to] = orderPts(sel.anchor, sel.focus);
      const expandEdge = (pt: Point, isEnd: boolean) => {
        const hit = readAt(pt.path)?.intervals.find(
          (iv) => iv.atomic && pt.offset > iv.start && pt.offset < iv.end
        );
        return hit
          ? { offset: isEnd ? hit.end : hit.start, path: pt.path }
          : pt;
      };
      const [nextFrom, nextTo] = [
        expandEdge(from, false),
        expandEdge(to, true),
      ];
      return nextFrom !== from || nextTo !== to
        ? { anchor: nextFrom, focus: nextTo, kind: 'text' }
        : null;
    }
    const p = sel.focus;
    const data = readAt(p.path);
    if (!data) return null;
    if (word) {
      const target = clampAtomicWordTarget(
        data.text,
        p.offset,
        forward,
        data.intervals
      );
      if (target === p.offset) return null;
      const tPt = { offset: target, path: p.path };
      return {
        anchor: forward ? p : tPt,
        focus: forward ? tPt : p,
        kind: 'text',
      };
    }
    const iv = findAtomicBoundary(data.intervals, p.offset, forward);
    return iv
      ? {
          anchor: { offset: iv.start, path: p.path },
          focus: { offset: iv.end, path: p.path },
          kind: 'text',
        }
      : null;
  },
  slice(node) {
    const sl = node?.parentElement?.closest<HTMLElement>(
      `[${ATTR_LEAF_SLICE}]`
    );
    if (!sl) return null;
    const [s, e] = attrRange(sl, 'slice');
    return [Math.max(s, 0), e >= 0 ? e : undefined];
  },
  step(blockEl, blockModel, p, forward, word) {
    const data = readReplaceIntervals(blockEl, blockModel, p.path);
    if (!data) return null;
    if (word) {
      const target = clampAtomicWordTarget(
        data.text,
        p.offset,
        forward,
        data.intervals
      );
      return target === p.offset ? null : { offset: target, path: p.path };
    }
    const atomic = findAtomicBoundary(data.intervals, p.offset, forward);
    if (atomic) {
      return { offset: forward ? atomic.end : atomic.start, path: p.path };
    }
    const nonAtomic = data.intervals.find(
      (iv) =>
        !iv.atomic &&
        p.offset >= iv.start &&
        p.offset <= iv.end &&
        (forward ? p.offset < data.text.length : p.offset > 0)
    );
    if (!nonAtomic) return null;
    const step = codePointStep(data.text, p.offset, forward);
    return { offset: p.offset + (forward ? step : -step), path: p.path };
  },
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

export const runtimeDecoratorOps = {
  createNodeSync: createRuntimeNodeDecoratorSync,
  createTextLeaf: createRuntimeDecorateTextLeaf,
  observe: observeRuntimeDecorators,
  renderLeaf: renderDecoratedLeaf,
};
