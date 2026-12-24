import {
  type Descendant,
  type Editor,
  isProtectedEditorAttr,
  type LeafDecorationSpan,
  type Path,
  pathEquals,
  childrenGet,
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
  version: number;
  values: WeakMap<Descendant, Map<string, readonly unknown[]>>;
};
const runtimeReads = new WeakMap<Editor, WeakMap<object, RuntimeRead>>();
export const invalidateRuntimeItems = (editor: Editor, decorate: object) => {
  runtimeReads.get(editor)?.delete(decorate);
};

export function observeRuntimeDecorators(
  editor: Editor,
  runtimeDecorators: ReadonlyArray<{ readonly decorate?: unknown }>,
  refreshInPlace: (opts?: unknown) => void
): () => void {
  const cleanups: Array<() => void> = [];
  for (const entry of runtimeDecorators) {
    const dec = entry.decorate as
      | {
          readonly observe?: (ctx: {
            readonly editor: Editor;
            readonly refresh: (opts?: unknown) => void;
          }) => (() => void) | void;
        }
      | undefined;
    if (typeof dec?.observe !== 'function') continue;
    try {
      const unsub = dec.observe({
        editor,
        refresh: (opts?: unknown) => {
          if (entry.decorate && typeof entry.decorate === 'object') {
            invalidateRuntimeItems(editor, entry.decorate);
          }
          refreshInPlace(opts);
        },
      });
      if (typeof unsub === 'function') cleanups.push(unsub);
    } catch {
      // ignore failed observer registration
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
  if (sources && source?.version !== version) {
    sources.set(decorate, (source = { version, values: new WeakMap() }));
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
    return readRuntimeItems(editor, pluginKey, decorate, node, path, false);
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
  return {
    clear: () => applied.clear(),
    sync() {
      if (!nodeDecorators.length) return;
      const desired = new Map<HTMLElement, Map<string, string>>();
      const children = childrenGet(editor, root);
      const indices =
        slotView.isVirtualized && slotView.getMountedBlockIndices
          ? slotView.getMountedBlockIndices()
          : children.keys();
      for (const i of indices) {
        const block = children[i];
        if (!block) continue;
        for (const entry of nodeDecorators) {
          for (const item of readDOMItems(editor, entry, block, [i])) {
            if (
              !isObj(item) ||
              item.kind !== 'node' ||
              !isObj(item.attributes)
            ) {
              continue;
            }
            const { at } = item;
            if (
              at !== undefined &&
              (!Array.isArray(at) ||
                at.length !== 1 ||
                typeof at[0] !== 'number')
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
