import {
  type ChunkDiffSpan,
  type Descendant,
  type Editor,
  isElementNode,
  isProtectedEditorAttr,
  type LeafDecorationSpan,
  type NodeKey,
  type Path,
  pathEquals,
  blockAt as plateBlockAt,
  childrenGet,
  nodesPath,
} from '../core';
import {
  asObject,
  getOrInit,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import { applyAttrs } from './create-leaf';
import { syncAttr } from './dom-tree';
import type { DOMSpec, MountedBlockSlotView } from './types';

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
  values: WeakMap<Descendant, Map<string, readonly unknown[]>>;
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

const clearSubtreeCache = (
  values: WeakMap<Descendant, Map<string, readonly unknown[]>>,
  node: Descendant
) => {
  values.delete(node);
  if (isElementNode(node)) {
    for (const child of node.children) clearSubtreeCache(values, child);
  }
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
  }
  if (rawKeys) {
    for (const key of rawKeys) {
      const p = nodesPath(editor, key as NodeKey, root);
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
    if (block) clearSubtreeCache(source.values, block);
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
  refreshInPlace: (opts?: unknown) => void,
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
  cache = true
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
  const paths = source
    ? getOrInit(source.values, node, () => new Map())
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
  path: Path
) => {
  try {
    return readRuntimeItems(editor, pluginKey, decorate, node, path, true);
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

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: Editor
): DOMSpec['decorateTextLeaf'] {
  const decorators = editor._runtimeDecorators;
  if (!decorators?.length) return undefined;
  return (leaf, path) => {
    const spans: LeafDecorationSpan[] = [];
    for (const entry of decorators) {
      const defaults = asObject(asObject(entry.decorate)?.attributes);
      for (const item of readDOMItems(editor, entry, leaf, path)) {
        if (!isObj(item)) continue;
        const range = asObject(item.range ?? item);
        const anchor = asObject(range?.anchor);
        const focus = asObject(range?.focus);
        if (
          typeof anchor?.offset !== 'number' ||
          typeof focus?.offset !== 'number' ||
          (Array.isArray(anchor.path) &&
            Array.isArray(focus.path) &&
            (!pathEquals(anchor.path, path) || !pathEquals(focus.path, path)))
        ) {
          continue;
        }
        const props = asObject(item.attributes ?? item.attrs);
        const className = [
          nonEmptyString(defaults?.className),
          nonEmptyString(item.className) ?? nonEmptyString(props?.className),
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
        spans.push({
          anchorOffset: anchor.offset,
          ...(attrs && { attrs }),
          ...(className && { className }),
          focusOffset: focus.offset,
        });
      }
    }
    return spans;
  };
}

export function createRuntimeNodeDecoratorSync({
  editor,
  root,
  runtimeDecorators,
  slotView,
}: {
  readonly editor: Editor;
  readonly root: string | undefined;
  readonly runtimeDecorators: readonly RuntimeDecorator[];
  readonly slotView: MountedBlockSlotView;
}) {
  const nodeDecorators = runtimeDecorators.filter(({ decorate }) =>
    hasDecoratorKind(decorate, 'node')
  );
  let applied = new Map<HTMLElement, Map<string, string>>();
  const collectBlock = (
    i: number,
    block: Descendant,
    desired: Map<HTMLElement, Map<string, string>>
  ) => {
    for (const entry of nodeDecorators) {
      for (const item of readDOMItems(editor, entry, block, [i])) {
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
    clear: () => applied.clear(),
    sync(dirty?: Iterable<number> | readonly ChunkDiffSpan[] | null) {
      if (!nodeDecorators.length) return;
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
        } else {
          dirtyIndices = dirty as readonly number[];
        }
      } else if (dirty) {
        dirtyIndices = dirty as Iterable<number>;
      }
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

export function renderDecoratedLeaf(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>
): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const cuts = new Set([0, text.length]);
  const ranges = spans
    .flatMap((span, order) => {
      const start = Math.max(0, Math.min(span.anchorOffset, span.focusOffset));
      const end = Math.min(
        text.length,
        Math.max(span.anchorOffset, span.focusOffset)
      );
      if (end <= start) return [];
      cuts.add(start);
      cuts.add(end);
      const comments =
        span.attrs?.['data-comment-id']?.split(/\s+/).filter(Boolean) ?? [];
      for (const id of comments) ids.add(id);
      return [{ start, end, span, comments, order }];
    })
    .sort((a, b) => a.start - b.start);
  let active: typeof ranges = [];
  let cursor = 0;
  let start = 0;
  for (const end of [...cuts].sort((a, b) => a - b)) {
    if (end <= start) continue;
    active = active.filter((r) => r.end > start);
    while (cursor < ranges.length && ranges[cursor].start <= start) {
      active.push(ranges[cursor]);
      cursor += 1;
    }
    active.sort((a, b) => a.order - b.order);
    const layers = new Map<
      string,
      {
        attrs: Record<string, string | undefined>;
        semantic: Record<string, string | undefined>;
        classes: string[];
      }
    >();
    for (const { span, comments } of active) {
      for (const id of comments.length ? comments : ['']) {
        let layer = layers.get(id);
        if (!layer) {
          layer = {
            attrs: {},
            semantic: { 'data-editor-decoration': 'true' },
            classes: [],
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
    frag.append(chunk);
    start = end;
  }
  return frag;
}

export const runtimeDecoratorOps = {
  createNodeSync: createRuntimeNodeDecoratorSync,
  createTextLeaf: createRuntimeDecorateTextLeaf,
  observe: observeRuntimeDecorators,
  renderLeaf: renderDecoratedLeaf,
};
