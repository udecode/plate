import {
  type ChunkDiffSpan,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isProtectedEditorAttr,
  isTextNode,
  type LeafDecorationSpan,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  blockAt as plateBlockAt,
  childrenGet,
  nodeGet,
  nodesPath,
} from '../core';
import {
  asObject,
  getOrInit,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import { resolveInlineReplaceWinners } from '../html/core-html';
import { applyAttrs } from './create-leaf';
import {
  ATTR_DECORATION_REPLACE,
  ATTR_DECORATION_WIDGET,
  ATTR_LEAF_SLICE,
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
import { codePointStep } from './input-helpers';
import { type InlineDecoOps, isElOrWidgetDom, setDeco } from './input/points';
import { wordDeleteOffset } from './motion';
import { descendDomPath, getContentContainer } from './reconciler';
import type { DOMSpec, EditorDomElement, MountedBlockSlotView } from './types';

export function buildRuntimeDecoratorPluginCtx(
  editor: Editor,
  pluginKey: string | undefined
): Record<string, unknown> {
  const entry = pluginKey ? editor.kit.pluginsByKey.get(pluginKey) : undefined;
  if (!entry) return {};
  try {
    const portal = editor.plugin(entry.handle);
    const { options, store, viewStore } = portal;
    return {
      api: Reflect.get(portal, 'api'),
      options,
      plugin: entry.handle,
      read: Reflect.get(portal, 'read'),
      store,
      viewStore,
    };
  } catch {
    return {};
  }
}

type RuntimeRead = {
  hasObserve: boolean;
  version: number;
  values: WeakMap<
    Descendant,
    WeakMap<Descendant, Map<string, readonly unknown[]>>
  >;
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
  if (!opts || typeof opts !== 'object') return null;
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
    for (const idx of rawBlocks) {
      if (typeof idx === 'number' && idx >= 0) out.add(idx);
    }
    return [...out];
  }
  if (rawKeys) {
    const targetRoot = root ?? 'main';
    for (const key of rawKeys) {
      const p = nodesPath(editor, key as NodeKey, targetRoot);
      if (p && typeof p[0] === 'number') out.add(p[0]);
    }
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
  if (!byDeco) return;
  const source = byDeco.get(decorate);
  if (!source) return;
  const dirtyBlocks = resolveDecoratorRefreshBlocks(editor, root, opts);
  if (dirtyBlocks === null) {
    byDeco.delete(decorate);
    return;
  }
  if (!dirtyBlocks.length) {
    const rec = asObject(opts);
    const hadKeys =
      (Array.isArray(rec?.nodeKeys) && rec.nodeKeys.length > 0) ||
      (Array.isArray(rec?.keys) && rec.keys.length > 0);
    if (hadKeys) byDeco.delete(decorate);
    return;
  }
  for (const idx of dirtyBlocks) {
    const block = plateBlockAt(editor, idx, root);
    if (block) source.values.delete(block);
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
  return () => {
    set.delete(listener);
  };
}

export function observeRuntimeDecorators(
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
    if (
      !dec ||
      (typeof dec.observe !== 'function' && typeof dec.subscribe !== 'function')
    ) {
      continue;
    }
    const decObj = dec as object;
    const notify = (opts?: unknown) => {
      invalidateRuntimeItems(editor, decObj, opts, root);
      const dirty = resolveDecoratorRefreshBlocks(editor, root, opts);
      if (dirty === null) refreshInPlace();
      else if (dirty.length) refreshInPlace({ blockIndices: dirty });
      const listeners = runtimeDecoListeners.get(editor);
      if (listeners?.size) {
        for (const fn of listeners) fn(decObj, opts);
      }
    };
    observed.set(decObj, (observed.get(decObj) ?? 0) + 1);
    cleanups.push(() => {
      const next = (observed.get(decObj) ?? 1) - 1;
      if (next <= 0) observed.delete(decObj);
      else observed.set(decObj, next);
    });
    if (typeof dec.observe === 'function') {
      try {
        const unsub = dec.observe({
          ...buildRuntimeDecoratorPluginCtx(editor, entry.pluginKey),
          editor,
          refresh: notify,
        });
        if (typeof unsub === 'function') cleanups.push(unsub);
      } catch {
        // ignore failed observer registration
      }
    }
    if (typeof dec.subscribe === 'function') {
      try {
        const unsub = dec.subscribe(notify);
        if (typeof unsub === 'function') cleanups.push(unsub);
      } catch {
        // ignore failed subscriber registration
      }
    }
  }
  return () => {
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // ignore observer cleanup failure
      }
    }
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
  if (sources) {
    if (!source) {
      sources.set(
        decorate,
        (source = {
          hasObserve: hasObserverHooks(decorate),
          values: new WeakMap(),
          version,
        })
      );
    } else if (!source.hasObserve && source.version !== version) {
      sources.set(
        decorate,
        (source = {
          hasObserve: false,
          values: new WeakMap(),
          version,
        })
      );
    }
  }
  const blockKey =
    path.length === 1
      ? node
      : (plateBlockAt(editor, path[0], root ?? editor.state.root) ?? node);
  const byNode = source
    ? getOrInit(source.values, blockKey, () => new WeakMap())
    : undefined;
  const paths = byNode ? getOrInit(byNode, node, () => new Map()) : undefined;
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

const comparePts = (a: Point, b: Point) =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

const orderPts = (a: Point, b: Point): readonly [Point, Point] =>
  comparePts(a, b) <= 0 ? [a, b] : [b, a];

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
    ? Math.max(0, Math.min(start.offset, textLen))
    : 0;
  const b = pathEquals(path, end.path)
    ? Math.max(0, Math.min(end.offset, textLen))
    : textLen;
  return b > a ? [a, b] : null;
}

function flattenDecorationAttrs(
  defaults: Record<string, unknown> | undefined,
  props: Record<string, unknown> | undefined,
  extraClass: unknown
) {
  const className = [
    nonEmptyString(defaults?.className),
    nonEmptyString(extraClass) ?? nonEmptyString(props?.className),
  ]
    .filter(Boolean)
    .join(' ');
  const merged = { ...defaults, ...props };
  if (isObj(defaults?.style) && isObj(props?.style)) {
    merged.style = { ...defaults.style, ...props.style };
  }
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(merged)) {
    if (k === 'className' || v === undefined) continue;
    const str = attrValue(k, v);
    if (str !== undefined) (attrs ??= {})[k] = str;
  }
  return { attrs, className: className || undefined };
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

function evalAttributesSpec(
  raw: unknown,
  item: Record<string, unknown>,
  range?: { readonly anchor: Point; readonly focus: Point }
): Record<string, unknown> | undefined {
  if (typeof raw === 'function') {
    try {
      return asObject(
        raw({
          decoration: range ? { ...item, range } : item,
        })
      );
    } catch {
      return undefined;
    }
  }
  return asObject(raw);
}

function resolveDefaultAttributes(
  specs: readonly unknown[],
  item: Record<string, unknown>,
  range?: { readonly anchor: Point; readonly focus: Point }
): Record<string, unknown> | undefined {
  let merged: Record<string, unknown> | undefined;
  for (const spec of specs) {
    const next = evalAttributesSpec(spec, item, range);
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
      for (const fn of [...listeners]) {
        try {
          fn();
        } catch {
          // isolate subscriber failures
        }
      }
    };
    const publish = () => {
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
      publish,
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
      if (blockEl) {
        for (const el of blockEl.querySelectorAll<EditorDomElement>(
          '[data-editor-decoration-portal="true"]'
        )) {
          if (el.closest('[data-editor]') !== editable) continue;
          const k = el.getAttribute('data-editor-decoration-key');
          const render = el.__edDr;
          if (!k || typeof render !== 'function') continue;
          found.add(k);
          const existing = active.get(k);
          if (
            !existing ||
            existing.element !== el ||
            existing.render !== render
          ) {
            active.set(k, { element: el, key: k, render });
            touched = true;
          }
        }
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
    for (const el of editable.querySelectorAll<EditorDomElement>(
      '[data-editor-decoration-portal="true"]'
    )) {
      if (el.closest('[data-editor]') !== editable) continue;
      const k = el.getAttribute('data-editor-decoration-key');
      const render = el.__edDr;
      if (!k || typeof render !== 'function') continue;
      active.set(k, { element: el, key: k, render });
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
  inlineStore.publish();
}

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: Editor,
  root?: string
): DOMSpec['decorateTextLeaf'] {
  const decorators = editor._runtimeDecorators;
  if (!decorators?.length) return undefined;
  return (leaf, path) => {
    const spans: LeafDecorationSpan[] = [];
    const acceptedWholeReplaces: Array<{
      readonly end: Point;
      readonly start: Point;
    }> = [];
    let ancestors: Array<readonly [ElementNode, Path]> | null = null;
    const getAncestors = () => {
      if (ancestors) return ancestors;
      ancestors = [];
      for (let len = 1; len < path.length; len += 1) {
        const p = path.slice(0, len);
        const n = nodeGet(editor, p, root);
        if (n && isElementNode(n)) ancestors.push([n, p]);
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
        for (const d of editor._runtimeDecorators ?? []) {
          if (d?.pluginKey === entry.pluginKey) {
            pushAttrSpec(asObject(d.decorate)?.attributes);
          }
        }
        const plugin = editor.kit.pluginsByKey.get(entry.pluginKey);
        pushAttrSpec(asObject(asObject(plugin?.options)?.decorate)?.attributes);
      }
      pushAttrSpec(asObject(entry.decorate)?.attributes);
      const seen = batches.length > 1 ? new Set<string>() : null;
      for (const batch of batches) {
        for (const item of batch) {
          if (!isObj(item) || item.block === true || item.kind === 'node') {
            continue;
          }
          const { kind } = item;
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
            if (seen) {
              const dk = `w:${key}`;
              if (seen.has(dk)) continue;
              seen.add(dk);
            }
            const defaults = resolveDefaultAttributes(attrSpecs, item);
            const { attrs, className } = flattenDecorationAttrs(
              defaults,
              asObject(item.attributes ?? item.attrs),
              item.className
            );
            spans.push({
              anchorOffset: rawAt.offset,
              ...(attrs && { attrs }),
              ...(className && { className }),
              focusOffset: rawAt.offset,
              key,
              kind: 'widget',
              ...(typeof item.render === 'function' && {
                render: item.render as () => unknown,
              }),
              side: typeof item.side === 'number' ? item.side : 1,
            });
            continue;
          }
          if (kind === 'replace') {
            const range = asObject(item.range ?? item);
            const anchor = asObject(range?.anchor) as Point | undefined;
            const focus = asObject(range?.focus) as Point | undefined;
            if (
              typeof anchor?.offset !== 'number' ||
              typeof focus?.offset !== 'number'
            ) {
              continue;
            }
            const startPt: Point = Array.isArray(anchor.path)
              ? anchor
              : { offset: anchor.offset, path };
            const endPt: Point = Array.isArray(focus.path)
              ? focus
              : { offset: focus.offset, path };
            const [start, end] = orderPts(startPt, endPt);
            if (comparePts(start, end) >= 0) continue;
            // Whole-range first-writer arbitration prevents orphan cross-leaf tails.
            let overlaps = false;
            for (const prev of acceptedWholeReplaces) {
              if (
                comparePts(start, prev.end) < 0 &&
                comparePts(end, prev.start) > 0
              ) {
                overlaps = true;
                break;
              }
            }
            if (overlaps) continue;
            acceptedWholeReplaces.push({ end, start });
            const sliced = sliceRangeToLeaf(path, leaf.text.length, start, end);
            if (!sliced) continue;
            const key =
              typeof item.key === 'string'
                ? item.key
                : `ir:${entry.pluginKey ?? ''}:${path.join('.')}:${sliced[0]}-${sliced[1]}:${(autoIdx += 1)}`;
            if (seen) {
              const dk = `r:${key}`;
              if (seen.has(dk)) continue;
              seen.add(dk);
            }
            const defaults = resolveDefaultAttributes(attrSpecs, item, {
              anchor: start,
              focus: end,
            });
            const { attrs, className } = flattenDecorationAttrs(
              defaults,
              asObject(item.attributes ?? item.attrs),
              item.className
            );
            spans.push({
              anchorOffset: sliced[0],
              atomic: item.atomic !== false,
              ...(attrs && { attrs }),
              ...(className && { className }),
              focusOffset: sliced[1],
              key,
              kind: 'replace',
              ...(typeof item.render === 'function' && {
                render: item.render as () => unknown,
              }),
            });
            continue;
          }
          if (kind !== undefined && kind !== 'mark') continue;
          const range = asObject(item.range ?? item);
          const anchor = asObject(range?.anchor) as Point | undefined;
          const focus = asObject(range?.focus) as Point | undefined;
          if (
            typeof anchor?.offset !== 'number' ||
            typeof focus?.offset !== 'number'
          ) {
            continue;
          }
          let aOff = anchor.offset;
          let fOff = focus.offset;
          let orderedRange:
            | { readonly anchor: Point; readonly focus: Point }
            | undefined;
          if (Array.isArray(anchor.path) && Array.isArray(focus.path)) {
            const [start, end] = orderPts(anchor, focus);
            orderedRange = { anchor: start, focus: end };
            const sliced = sliceRangeToLeaf(path, leaf.text.length, start, end);
            if (!sliced) continue;
            [aOff, fOff] = sliced;
          }
          const defaults = resolveDefaultAttributes(
            attrSpecs,
            item,
            orderedRange
          );
          const { attrs, className } = flattenDecorationAttrs(
            defaults,
            asObject(item.attributes ?? item.attrs),
            item.className
          );
          if (seen) {
            const dk =
              typeof item.key === 'string'
                ? `m:${item.key}:${aOff}:${fOff}`
                : `m:${aOff}:${fOff}:${className ?? ''}:${attrs ? JSON.stringify(attrs) : ''}`;
            if (seen.has(dk)) continue;
            seen.add(dk);
          }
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

export function createRuntimeNodeDecoratorSync({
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
  let applied = new Map<HTMLElement, Map<string, string>>();
  const syncInlinePortals = (dirtyIndices: Iterable<number> | null) => {
    if (editable) {
      syncInlineDecorationPortals(
        editable,
        slotView.getBlockElement,
        dirtyIndices
      );
    }
  };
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
      let dirtyIndices: Iterable<number> | null = null;
      if (Array.isArray(dirty)) {
        if (dirty.length && typeof dirty[0] === 'object') {
          let sameCount = true;
          let total = 0;
          for (const s of dirty as readonly ChunkDiffSpan[]) {
            if (s.prevEnd - s.prevStart !== s.nextEnd - s.nextStart) {
              sameCount = false;
              break;
            }
            total += s.nextEnd - s.nextStart;
          }
          if (sameCount && total <= 64) {
            const list: number[] = [];
            for (const s of dirty as readonly ChunkDiffSpan[]) {
              for (let i = s.nextStart; i < s.nextEnd; i += 1) list.push(i);
            }
            dirtyIndices = list;
          }
        } else if (dirty.length) {
          dirtyIndices = dirty as readonly number[];
        }
      } else if (dirty) {
        dirtyIndices = dirty as Iterable<number>;
      }
      syncInlinePortals(dirtyIndices);
      if (!nodeDecorators.length) return;
      if (dirtyIndices) {
        const desired = new Map<HTMLElement, Map<string, string>>();
        const touched = new Set<HTMLElement>();
        for (const i of dirtyIndices) {
          const el = slotView.getBlockElement(i);
          if (el) touched.add(el);
          const block = plateBlockAt(editor, i, root);
          if (block) collectBlock(i, block, desired);
        }
        for (const el of desired.keys()) touched.add(el);
        for (const el of touched) {
          const prev = applied.get(el);
          const next = desired.get(el);
          if (prev) {
            for (const key of prev.keys()) {
              if (!next?.has(key)) el.removeAttribute(key);
            }
          }
          if (next?.size) {
            for (const [key, value] of next) syncAttr(el, key, value);
            applied.set(el, next);
          } else {
            applied.delete(el);
          }
        }
        return;
      }
      const desired = new Map<HTMLElement, Map<string, string>>();
      const children = childrenGet(editor, root);
      const indices =
        slotView.isVirtualized && slotView.getMountedBlockIndices
          ? slotView.getMountedBlockIndices()
          : children.keys();
      for (const i of indices) {
        const block = children[i];
        if (block) collectBlock(i, block, desired);
      }
      for (const [el, attrs] of applied) {
        const next = desired.get(el);
        for (const key of attrs.keys()) {
          if (!next?.has(key)) el.removeAttribute(key);
        }
      }
      for (const [el, attrs] of desired) {
        for (const [key, value] of attrs) syncAttr(el, key, value);
      }
      applied = desired;
    },
  };
}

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
  img.setAttribute('data-editor-deco-buffer', side);
  img.setAttribute('data-editor-slice-offset', String(offset));
  img.setAttribute('aria-hidden', 'true');
  img.setAttribute('alt', '');
  img.src = BLANK_GIF;
  img.style.cssText =
    'display:inline;width:0;height:0;vertical-align:top;pointer-events:none';
  return img;
};

const createEmptyZeroWidthSpan = (doc: Document, emptyBlock: boolean) => {
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', emptyBlock ? 'n' : 'z');
  zw.setAttribute('data-editor-length', '0');
  zw.append(emptyBlock ? doc.createElement('br') : '\uFEFF');
  return zw;
};

const DECO_INLINE_SEL = `[${ATTR_LEAF_SLICE}],[${ATTR_DECORATION_REPLACE}],[${ATTR_DECORATION_WIDGET}]`;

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

function numAttr(el: Element, name: string): number {
  const raw = getAttr(el, name);
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? v : -1;
}

function domTextLen(t: globalThis.Text): number {
  const p = t.parentElement;
  if (!p) return t.length;
  if (isZeroWidth(p)) return 0;
  const d = getAttr(p, 'data-editor-length');
  const v = d === null ? -1 : +d;
  return v >= 0 ? v : t.length;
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
    if (atEnd) {
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        const ch = kids[i];
        if (ch.nodeType === 1) {
          const v = resolveSlicePartOffset(ch as Element, true);
          if (v >= 0) return v;
        }
      }
    } else {
      for (const ch of kids) {
        if (ch.nodeType === 1) {
          const v = resolveSlicePartOffset(ch as Element, false);
          if (v >= 0) return v;
        }
      }
    }
  }
  if (isZeroWidth(part)) return 0;
  return -1;
}

function collectLeafParts(host: HTMLElement): ChildNode[] {
  const out: ChildNode[] = [];
  for (const ch of host.childNodes) {
    if (
      ch.nodeType === 1 &&
      hasAttr(ch as Element, 'data-live-markdown-cell') &&
      !hasAttr(ch as Element, ATTR_DECORATION_WIDGET)
    ) {
      for (const inner of ch.childNodes) out.push(inner);
    } else {
      out.push(ch);
    }
  }
  return out;
}

function domBoundaryPoint(
  el: Element,
  after: boolean,
  fallbackHost: HTMLElement
): readonly [Node, number] {
  const parent = el.parentNode ?? fallbackHost;
  let idx = 0;
  for (let cur = parent.firstChild; cur && cur !== el; cur = cur.nextSibling) {
    idx += 1;
  }
  return [parent, after ? idx + 1 : idx];
}

function fromSliceHost(
  host: HTMLElement,
  node: Node,
  offset: number
): number | null {
  if (
    node === host ||
    (node.nodeType === 1 &&
      hasAttr(node as Element, 'data-live-markdown-cell') &&
      !hasAttr(node as Element, ATTR_DECORATION_WIDGET) &&
      host.contains(node))
  ) {
    const kids = node.childNodes;
    if (!kids.length) return 0;
    if (offset < kids.length) {
      const at = kids[offset];
      if (at.nodeType === 1) {
        const v = resolveSlicePartOffset(at as Element, false);
        if (v >= 0) return v;
      }
    }
    if (offset > 0) {
      const prev = kids[Math.min(offset, kids.length) - 1];
      if (prev.nodeType === 1) {
        const v = resolveSlicePartOffset(prev as Element, true);
        if (v >= 0) return v;
      }
    }
    return 0;
  }
  const el = elOf(node);
  const part = el?.closest<HTMLElement>(DECO_INLINE_SEL);
  if (!part || !host.contains(part)) return null;
  if (hasAttr(part, ATTR_LEAF_SLICE)) {
    const start = numAttr(part, 'data-editor-slice-start');
    const end = numAttr(part, 'data-editor-slice-end');
    if (start < 0 || end < 0) return null;
    if (isTextDOM(node)) {
      const texts: globalThis.Text[] = [];
      collectTextNodesInSubtree(part, texts);
      let acc = 0;
      for (const t of texts) {
        if (t === node) {
          return Math.max(start, Math.min(end, start + acc + offset));
        }
        acc += domTextLen(t);
      }
      return Math.max(start, Math.min(end, start + offset));
    }
    return offset > 0 ? end : start;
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
  for (let i = 0; i < kids.length; i += 1) {
    const ch = kids[i];
    if (ch.nodeType !== 1) continue;
    const el = ch as HTMLElement;
    const bufSide = getAttr(el, 'data-editor-deco-buffer');
    if (bufSide) {
      const bo = numAttr(el, 'data-editor-slice-offset');
      if (bo >= 0) {
        const pt = domBoundaryPoint(el, bufSide === 'after', host);
        if (offset === bo) {
          const nextEl =
            kids[i + 1]?.nodeType === 1 ? (kids[i + 1] as Element) : null;
          const hasNextSlice = Boolean(
            preferAfter &&
            bufSide === 'before' &&
            nextEl &&
            hasAttr(nextEl, ATTR_LEAF_SLICE) &&
            numAttr(nextEl, 'data-editor-slice-start') === bo
          );
          if (!hasNextSlice) return pt;
        }
        noteFallback(Math.abs(offset - bo), pt);
      }
      continue;
    }
    if (hasAttr(el, ATTR_LEAF_SLICE)) {
      const s = numAttr(el, 'data-editor-slice-start');
      const e = numAttr(el, 'data-editor-slice-end');
      if (s < 0 || e < 0) continue;
      const texts: globalThis.Text[] = [];
      collectTextNodesInSubtree(el, texts);
      const pointAtLocal = (local: number): readonly [Node, number] => {
        if (!texts.length) return [el, 0];
        let rem = local;
        for (let ti = 0; ti < texts.length; ti += 1) {
          const t = texts[ti];
          const len = domTextLen(t);
          if (
            rem < len ||
            (rem === len && (!preferAfter || ti === texts.length - 1))
          ) {
            return [t, Math.min(rem, t.length)];
          }
          rem -= len;
        }
        const last = texts.at(-1);
        return last ? [last, last.length] : [el, 0];
      };
      if (offset >= s && offset <= e) {
        if (preferAfter && offset === e) {
          let hasLaterAtEnd = false;
          for (let j = i + 1; j < kids.length; j += 1) {
            const k = kids[j];
            if (
              k.nodeType === 1 &&
              hasAttr(k as Element, ATTR_LEAF_SLICE) &&
              numAttr(k as Element, 'data-editor-slice-start') === e
            ) {
              hasLaterAtEnd = true;
              break;
            }
          }
          if (hasLaterAtEnd) continue;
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
      const rs = numAttr(el, 'data-editor-replace-start');
      const re = numAttr(el, 'data-editor-replace-end');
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
    if (directTextHost.querySelector(DECO_INLINE_SEL)) {
      const sliceOff = fromSliceHost(directTextHost, node, offset);
      if (sliceOff !== null) {
        return {
          offset: clampOffset(sliceOff, leaf.text.length),
          path: [...owner.path, childIdx],
        };
      }
    } else if (isTextDOM(node)) {
      const hostTexts: globalThis.Text[] = [];
      collectTextNodesInSubtree(directTextHost, hostTexts);
      let acc = 0;
      for (const t of hostTexts) {
        if (t === node) {
          return {
            offset: clampOffset(
              acc + (domTextLen(t) ? offset : 0),
              leaf.text.length
            ),
            path: [...owner.path, childIdx],
          };
        }
        acc += domTextLen(t);
      }
    }
    return null;
  },
  toDOM(container, model, index, offset, preferAfter) {
    const targetLeaf = model.children[index];
    if (!targetLeaf || !isTextNode(targetLeaf)) return null;
    const hosts = leafHostsIn(container);
    const ord = textOrdinalForChildIndex(model.children, index);
    const textHost = hosts[ord];
    if (!textHost) return null;
    const clamped = clampOffset(offset, targetLeaf.text.length);
    if (textHost.querySelector(DECO_INLINE_SEL)) {
      const slicePt = toSliceHost(textHost, clamped, preferAfter);
      if (slicePt) return slicePt;
    }
    const hostTexts: globalThis.Text[] = [];
    collectTextNodesInSubtree(textHost, hostTexts);
    if (hostTexts.length) {
      let rem = clamped;
      for (let ti = 0; ti < hostTexts.length; ti += 1) {
        const t = hostTexts[ti];
        const len = domTextLen(t);
        if (
          rem < len ||
          (rem === len && (!preferAfter || ti === hostTexts.length - 1))
        ) {
          return [t, len ? Math.min(rem, t.length) : t.length];
        }
        rem -= len;
      }
      const last = hostTexts.at(-1);
      return last ? [last, last.length] : null;
    }
    return null;
  },
};

function readReplaceIntervals(
  blockEl: HTMLElement | null,
  blockModel: Descendant | null,
  path: Path
): {
  readonly intervals: ReadonlyArray<{
    readonly atomic: boolean;
    readonly end: number;
    readonly start: number;
  }>;
  readonly text: string;
} | null {
  if (!blockEl || !blockModel || path.length < 2) return null;
  const relPath = path.slice(1);
  const descended = descendDomPath(blockEl, blockModel, relPath, false);
  if (!descended || !isElementNode(descended.model)) return null;
  const index = relPath.at(-1) ?? 0;
  const leaf = descended.model.children[index];
  if (!leaf || !isTextNode(leaf)) return null;
  const hosts = leafHostsIn(getContentContainer(descended.dom));
  const textHost =
    hosts[textOrdinalForChildIndex(descended.model.children, index)];
  if (!textHost) return null;
  const els = textHost.querySelectorAll<HTMLElement>(
    `[${ATTR_DECORATION_REPLACE}="true"]`
  );
  if (!els.length) return null;
  const intervals: Array<{ atomic: boolean; end: number; start: number }> = [];
  for (const el of els) {
    const start = numAttr(el, 'data-editor-replace-start');
    const end = numAttr(el, 'data-editor-replace-end');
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

const inlineDecoOpsImpl: InlineDecoOps = {
  ...inlineSlicePointOps,
  del(getBlockEl, getBlock, sel, forward, word) {
    const collapsed =
      pathEquals(sel.anchor.path, sel.focus.path) &&
      sel.anchor.offset === sel.focus.offset;
    if (!collapsed) {
      const [from, to] = orderPts(sel.anchor, sel.focus);
      let nextFrom = from;
      let nextTo = to;
      let changed = false;
      const fData = readReplaceIntervals(
        getBlockEl(from.path[0]),
        getBlock(from.path[0]),
        from.path
      );
      if (fData) {
        for (const iv of fData.intervals) {
          if (iv.atomic && from.offset > iv.start && from.offset < iv.end) {
            nextFrom = { offset: iv.start, path: from.path };
            changed = true;
            break;
          }
        }
      }
      const tData = readReplaceIntervals(
        getBlockEl(to.path[0]),
        getBlock(to.path[0]),
        to.path
      );
      if (tData) {
        for (const iv of tData.intervals) {
          if (iv.atomic && to.offset > iv.start && to.offset < iv.end) {
            nextTo = { offset: iv.end, path: to.path };
            changed = true;
            break;
          }
        }
      }
      return changed ? { anchor: nextFrom, focus: nextTo, kind: 'text' } : null;
    }
    const p = sel.focus;
    const data = readReplaceIntervals(
      getBlockEl(p.path[0]),
      getBlock(p.path[0]),
      p.path
    );
    if (!data) return null;
    const { intervals, text } = data;
    if (word) {
      let target = wordDeleteOffset(text, p.offset, forward);
      for (const iv of intervals) {
        if (!iv.atomic) continue;
        if (target > iv.start && target < iv.end) {
          target = forward ? iv.end : iv.start;
        }
      }
      if (target !== p.offset) {
        return forward
          ? { anchor: p, focus: { offset: target, path: p.path }, kind: 'text' }
          : {
              anchor: { offset: target, path: p.path },
              focus: p,
              kind: 'text',
            };
      }
      return null;
    }
    for (const iv of intervals) {
      if (!iv.atomic) continue;
      if (
        forward
          ? p.offset >= iv.start && p.offset < iv.end
          : p.offset > iv.start && p.offset <= iv.end
      ) {
        return {
          anchor: { offset: iv.start, path: p.path },
          focus: { offset: iv.end, path: p.path },
          kind: 'text',
        };
      }
    }
    return null;
  },
  slice(node) {
    const sl = node?.parentElement?.closest<HTMLElement>(
      `[${ATTR_LEAF_SLICE}]`
    );
    if (!sl) return null;
    const s = numAttr(sl, 'data-editor-slice-start');
    const e = numAttr(sl, 'data-editor-slice-end');
    return [Math.max(s, 0), e >= 0 ? e : undefined];
  },
  step(blockEl, blockModel, p, forward, word) {
    const data = readReplaceIntervals(blockEl, blockModel, p.path);
    if (!data) return null;
    const { intervals, text } = data;
    if (word) {
      let target = wordDeleteOffset(text, p.offset, forward);
      for (const iv of intervals) {
        if (!iv.atomic) continue;
        if (target > iv.start && target < iv.end) {
          target = forward ? iv.end : iv.start;
        }
      }
      return target === p.offset ? null : { offset: target, path: p.path };
    }
    for (const iv of intervals) {
      if (iv.atomic) {
        if (forward && p.offset >= iv.start && p.offset < iv.end) {
          return { offset: iv.end, path: p.path };
        }
        if (!forward && p.offset > iv.start && p.offset <= iv.end) {
          return { offset: iv.start, path: p.path };
        }
      } else if (
        forward
          ? p.offset >= iv.start && p.offset <= iv.end && p.offset < text.length
          : p.offset >= iv.start && p.offset <= iv.end && p.offset > 0
      ) {
        const step = codePointStep(text, p.offset, forward);
        return {
          offset: p.offset + (forward ? step : -step),
          path: p.path,
        };
      }
    }
    return null;
  },
};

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
  let autoKey = 0;
  for (const span of spans) {
    if (span.kind === 'replace') {
      const start = Math.max(0, Math.min(span.anchorOffset, span.focusOffset));
      const end = Math.min(
        text.length,
        Math.max(span.anchorOffset, span.focusOffset)
      );
      if (end > start) {
        autoKey += 1;
        rawReplaces.push({
          end,
          key: span.key ?? `ir-${start}-${end}-${autoKey}`,
          span,
          start,
        });
      }
    } else if (span.kind === 'widget') {
      const offset = Math.max(0, Math.min(text.length, span.anchorOffset));
      autoKey += 1;
      rawWidgets.push({
        key: span.key ?? `iw-${offset}-${autoKey}`,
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

  const createWidgetHost = (w: (typeof widgets)[number]) => {
    const el = doc.createElement('span') as EditorDomElement;
    const semantic: Record<string, string | undefined> = {
      contenteditable: 'false',
      'data-editor-decoration': 'true',
      'data-editor-decoration-key': w.key,
      'data-editor-decoration-side': String(w.side),
      'data-editor-decoration-widget': 'true',
      'data-editor-widget-offset': String(w.offset),
    };
    if (typeof w.span.render === 'function') {
      semantic['data-editor-decoration-portal'] = 'true';
      semantic['data-foreign-surface'] = 'foreign-widget';
      el.__edKey = w.key;
      el.__edDr = w.span.render;
      docsWithInlinePortals.add(doc);
    }
    applyAttrs(
      el,
      { attrs: w.span.attrs, className: w.span.className },
      semantic
    );
    return el;
  };

  const createReplaceHost = (r: (typeof replaces)[number]) => {
    const el = doc.createElement('span') as EditorDomElement;
    const semantic: Record<string, string | undefined> = {
      contenteditable: 'false',
      'data-editor-decoration': 'true',
      'data-editor-decoration-key': r.key,
      'data-editor-decoration-replace': 'true',
      'data-editor-replace-atomic': r.span.atomic === false ? 'false' : 'true',
      'data-editor-replace-end': String(r.end),
      'data-editor-replace-start': String(r.start),
    };
    if (typeof r.span.render === 'function') {
      semantic['data-editor-decoration-portal'] = 'true';
      semantic['data-foreign-surface'] = 'foreign-widget';
      el.__edKey = r.key;
      el.__edDr = r.span.render;
      docsWithInlinePortals.add(doc);
    }
    applyAttrs(
      el,
      { attrs: r.span.attrs, className: r.span.className },
      semantic
    );
    return el;
  };

  if (!text) {
    for (const w of widgets) {
      if (w.side < 0) frag.append(createWidgetHost(w));
    }
    frag.append(createEmptyZeroWidthSpan(doc, emptyBlock));
    for (const w of widgets) {
      if (w.side >= 0) frag.append(createWidgetHost(w));
    }
    return frag;
  }

  const markRanges = markSpans
    .flatMap((span, order) => {
      const start = Math.max(0, Math.min(span.anchorOffset, span.focusOffset));
      const end = Math.min(
        text.length,
        Math.max(span.anchorOffset, span.focusOffset)
      );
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
      if (r.end <= segStart || r.start >= segEnd) continue;
      cuts.add(Math.max(segStart, r.start));
      cuts.add(Math.min(segEnd, r.end));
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
          let layer = layers.get(id);
          if (!layer) {
            layer = {
              attrs: {},
              classes: [],
              semantic: { 'data-editor-decoration': 'true' },
            };
            layers.set(id, layer);
            if (id) {
              Object.assign(layer.semantic, {
                'data-comment': 'true',
                'data-comment-id': id,
              });
            }
          }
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
            } else layer.attrs[key] = value;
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
            : (() => {
                const s = doc.createElement('span');
                s.append(chunk);
                return s;
              })();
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
    const cellForRange = (s: number, e: number) =>
      cellSpans.find((c) => s >= c.start && e <= c.end);
    for (const child of [...sourceFrag.childNodes]) {
      let cellKey: string | undefined;
      let cellAlign: string | null = null;
      if (child.nodeType === 1) {
        const el = child as HTMLElement;
        const directCell = el.getAttribute('data-live-markdown-cell');
        if (directCell !== null) {
          cellKey = directCell;
          cellAlign = el.getAttribute('data-live-markdown-align');
          el.removeAttribute('data-live-markdown-cell');
          if (cellAlign) el.removeAttribute('data-live-markdown-align');
          if (el.getAttribute('data-live-markdown') === 'table-cell') {
            el.removeAttribute('data-live-markdown');
          }
        } else {
          const sAttr =
            el.getAttribute('data-editor-slice-start') ??
            el.getAttribute('data-editor-replace-start');
          const eAttr =
            el.getAttribute('data-editor-slice-end') ??
            el.getAttribute('data-editor-replace-end');
          if (sAttr !== null && eAttr !== null) {
            const hit = cellForRange(Number(sAttr), Number(eAttr));
            cellKey = hit?.span.attrs?.['data-live-markdown-cell'];
            cellAlign = hit?.span.attrs?.['data-live-markdown-align'] ?? null;
          }
        }
      }
      if (cellKey !== undefined) {
        let cellEl = cellsByKey.get(cellKey);
        if (!cellEl) {
          cellEl = doc.createElement('span');
          cellEl.setAttribute('data-editor-decoration', 'true');
          cellEl.setAttribute('data-live-markdown', 'table-cell');
          cellEl.setAttribute('data-live-markdown-cell', cellKey);
          if (cellAlign) {
            cellEl.setAttribute('data-live-markdown-align', cellAlign);
          }
          cellsByKey.set(cellKey, cellEl);
          grouped.append(cellEl);
        }
        cellEl.append(child);
      } else {
        grouped.append(child);
      }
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
    const list = widgetsByOffset.get(offset);
    if (!list) return;
    for (const w of list) {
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
      const a = sorted[i];
      const b = sorted[i + 1];
      if (i > 0) emitWidgetsAt(a, () => true);
      emitMarkSegment(a, b, true);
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
