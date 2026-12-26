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
import { resolveSanitizedAttrs, serializeStyle } from '../core/render-spec';
import type { LeafDecorationSpan } from '../html/core-html';
import {
  docsWithInlinePortals,
  orderPts,
  renderDecoratedLeaf,
} from './decorator-inline';
import { clampOffset, syncAttr } from './dom-tree';
import { comparePoints } from './input-helpers';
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
const activatedDecoratorVersions = new WeakMap<
  Editor,
  WeakMap<object, number>
>();
const runtimeDecoListeners = new WeakMap<
  Editor,
  Set<(decorate: object, opts?: unknown) => void>
>();

const readFindStore = (editor: Editor) =>
  hasPlugin(editor, 'find')
    ? (getPluginStore(editor, 'find').get() as
        | {
            readonly count?: number;
            readonly query?: string;
            readonly version?: number;
          }
        | undefined)
    : undefined;

const isIdleFindDecorator = (
  editor: Editor,
  entry: { readonly decorate?: unknown; readonly pluginKey?: string }
): boolean => {
  if (entry.pluginKey !== 'find' || !entry.decorate) return false;
  const st = readFindStore(editor);
  if (!st) return true;
  const versions = activatedDecoratorVersions.get(editor);
  const activatedAt = versions?.get(entry.decorate);
  if (activatedAt !== undefined) {
    if (st.version !== activatedAt && !st.count && !st.query) {
      versions?.delete(entry.decorate);
      return true;
    }
    return false;
  }
  return !st.count && !st.query;
};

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
  const targetRoot = root ?? editor.state.root ?? 'main';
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
      if (entry.pluginKey === 'find') {
        const ver = readFindStore(editor)?.version ?? 0;
        getOrInit(activatedDecoratorVersions, editor, () => new WeakMap()).set(
          decObj,
          ver
        );
      }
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

export { serializeStyle as serializeStyleAttr };

const attrValue = (key: string, value: unknown) =>
  key === 'style' && isObj(value)
    ? serializeStyle(value) || undefined
    : isObj(value) || typeof value === 'function'
      ? JSON.stringify(value)
      : String(value);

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
  const decorateFn: NonNullable<DOMSpec['decorateTextLeaf']> & {
    isActive?: () => boolean;
  } = (leaf, path) => {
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
      if (!entry || isIdleFindDecorator(editor, entry)) continue;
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
  decorateFn.isActive = () =>
    decorators.some((entry) => entry && !isIdleFindDecorator(editor, entry));
  return decorateFn;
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
  const nodeDecorators = runtimeDecorators.filter(
    ({ decorate, pluginKey }) =>
      pluginKey !== 'find' && hasDecoratorKind(decorate, 'node')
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
          const target = getOrInit(desired, el, () => new Map());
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

export { renderDecoratedLeaf };

export const runtimeDecoratorOps = {
  createNodeSync: createRuntimeNodeDecoratorSync,
  createTextLeaf: createRuntimeDecorateTextLeaf,
  observe: observeRuntimeDecorators,
  renderLeaf: renderDecoratedLeaf,
};
