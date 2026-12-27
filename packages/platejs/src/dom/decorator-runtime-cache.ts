import * as C from '../core';
import { asObject, getOrInit, isObj } from '../core/plugin-utils';
import { docsWithInlinePortals } from './decorator-inline';
import { hasNativeCSSHighlights } from './highlights';
import type { EditorDomElement } from './types';

export type RuntimeDecorator = {
  readonly decorate: unknown;
  readonly pluginKey?: string;
};

export function buildRuntimeDecoratorPluginCtx(
  editor: C.Editor,
  pluginKey: string | undefined
): Record<string, unknown> {
  if (!pluginKey || !C.hasPlugin(editor, pluginKey)) return {};
  try {
    return {
      options: C.pluginOptions(editor, pluginKey),
      store: C.getPluginStore(editor, pluginKey),
      viewStore: C.getPluginViewStore(editor, pluginKey),
    };
  } catch {
    return {};
  }
}

type RuntimeRead = {
  hasObserve: boolean;
  values: WeakMap<
    C.Descendant,
    WeakMap<C.Descendant, Map<string, readonly unknown[]>>
  >;
  version: number;
};

const runtimeReads = new WeakMap<C.Editor, WeakMap<object, RuntimeRead>>();
const observedDecorators = new WeakMap<C.Editor, Map<object, number>>();
const activatedDecoratorVersions = new WeakMap<
  C.Editor,
  WeakMap<object, number>
>();
const runtimeDecoListeners = new WeakMap<
  C.Editor,
  Set<(decorate: object, opts?: unknown) => void>
>();

const readFindStore = (editor: C.Editor) =>
  C.hasPlugin(editor, 'find')
    ? (C.getPluginStore(editor, 'find').get() as
        | {
            readonly count?: number;
            readonly query?: string;
            readonly version?: number;
          }
        | undefined)
    : undefined;

export const isIdleFindDecorator = (
  editor: C.Editor,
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

const safeCall = (fn: () => void) => {
  try {
    fn();
  } catch {
    // isolate observer / subscriber failures
  }
};

export function resolveDecoratorRefreshBlocks(
  editor: C.Editor,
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
    const p = C.nodesPath(editor, key as C.NodeKey, targetRoot);
    if (p && typeof p[0] === 'number') out.add(p[0]);
  }
  return [...out];
}

export const invalidateRuntimeItems = (
  editor: C.Editor,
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
    const b = C.blockAt(editor, i, root);
    if (b) source.values.delete(b);
  }
};

export const isRuntimeDecoratorObserved = (
  editor: C.Editor,
  decorate: object
): boolean => (observedDecorators.get(editor)?.get(decorate) ?? 0) > 0;

export function subscribeRuntimeDecoratorRefresh(
  editor: C.Editor,
  listener: (decorate: object, opts?: unknown) => void
): () => void {
  const set = getOrInit(runtimeDecoListeners, editor, () => new Set());
  set.add(listener);
  return () => set.delete(listener);
}

export function observeRuntimeDecorators(
  editor: C.Editor,
  runtimeDecorators: ReadonlyArray<{
    readonly decorate?: unknown;
    readonly pluginKey?: string;
  }>,
  refreshInPlace: (opts?: {
    readonly blockIndices?: readonly number[];
  }) => void,
  root?: string,
  syncHighlights?: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  const observed = getOrInit(observedDecorators, editor, () => new Map());
  for (const entry of runtimeDecorators) {
    const dec = entry.decorate as
      | {
          readonly highlights?: unknown;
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
    const isHighlightOnly =
      Boolean(syncHighlights) &&
      typeof dec.highlights === 'function' &&
      hasNativeCSSHighlights();
    const notify = (opts?: unknown) => {
      if (entry.pluginKey === 'find') {
        const ver = readFindStore(editor)?.version ?? 0;
        getOrInit(activatedDecoratorVersions, editor, () => new WeakMap()).set(
          decObj,
          ver
        );
      }
      if (isHighlightOnly && syncHighlights) {
        syncHighlights();
        for (const fn of runtimeDecoListeners.get(editor) ?? []) {
          fn(decObj, opts);
        }
        return;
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
  editor: C.Editor,
  pluginKey: string | undefined,
  decorate: unknown,
  node: C.Descendant,
  path: C.Path,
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
      : (C.blockAt(editor, path[0], root ?? editor.state.root) ?? node);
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

export const readDOMItems = (
  editor: C.Editor,
  { decorate, pluginKey }: RuntimeDecorator,
  node: C.Descendant,
  path: C.Path,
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

interface InlineDecorationHostEntry {
  readonly element: HTMLElement;
  readonly key: string;
  readonly render: () => unknown;
}

export interface InlineDecorationHostStore {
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

export function getOrCreateInlineHostStore(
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
      if (idx !== undefined) getOrInit(byBlock, idx, () => new Set()).add(k);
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
