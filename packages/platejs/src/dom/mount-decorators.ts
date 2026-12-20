import {
  type Descendant,
  type Editor,
  type LeafDecorationSpan,
  type Path,
  pathEquals,
} from '../core';
import {
  asObject,
  getOrInit,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import { syncAttr } from './dom-tree';
import type { DOMSpec, MountedBlockSlotView } from './types';

export function buildRuntimeDecoratorPluginCtx(
  editor: Editor,
  pluginKey: string | undefined
): Record<string, unknown> {
  if (!pluginKey) return {};
  const entry = editor.kit.pluginsByKey.get(pluginKey);
  if (!entry) return {};
  try {
    const inst = editor.plugin(entry.handle);
    return {
      api: inst.api,
      options: inst.options,
      plugin: entry.handle,
      read: inst.read,
      store: inst.store,
      viewStore: inst.viewStore,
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
export function invalidateRuntimeItems(editor: Editor, decorate: object) {
  runtimeReads.get(editor)?.delete(decorate);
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
  let sources = runtimeReads.get(editor);
  if (!sources && cache) runtimeReads.set(editor, (sources = new WeakMap()));
  const version = editor.read.version();
  let source = sources?.get(decorate);
  if (sources && source?.version !== version) {
    sources.set(decorate, (source = { version, values: new WeakMap() }));
  }
  let paths = source?.values.get(node);
  if (source && !paths) source.values.set(node, (paths = new Map()));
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

const PROTECTED_NODE_DECO_ATTRS = new Set([
  'contenteditable',
  'data-editor',
  'data-editor-inline',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-root',
  'data-editor-virtualized',
  'data-editor-void',
  'data-foreign-surface',
  'data-node-key',
  'data-node-type',
  'data-widget-content',
  'data-widget-key',
  'data-widget-portal',
  'role',
]);

export function hasDecoratorKind(decorate: unknown, kind: string): boolean {
  const kinds = asObject(decorate)?.kinds;
  return !Array.isArray(kinds) || kinds.includes(kind);
}

type RuntimeDecorator = {
  readonly decorate: unknown;
  readonly pluginKey?: string;
};

function readDOMItems(
  editor: Editor,
  { decorate, pluginKey }: RuntimeDecorator,
  node: Descendant,
  path: Path
) {
  try {
    return readRuntimeItems(editor, pluginKey, decorate, node, path, false);
  } catch {
    return [];
  }
}

export function serializeStyleAttr(value: Record<string, unknown>) {
  const declarations = Object.entries(value)
    .filter(([, v]) => v != null && v !== '')
    .map(([name, v]) => {
      const prop = name.startsWith('--')
        ? name
        : name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return `${prop}:${String(v)}`;
    });
  return declarations.join(';');
}
function attributeValue(key: string, value: unknown) {
  if (key === 'style' && isObj(value)) {
    return serializeStyleAttr(value) || undefined;
  }
  return isObj(value) || typeof value === 'function'
    ? JSON.stringify(value)
    : String(value);
}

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
        for (const [key, value] of Object.entries(merged)) {
          if (key === 'className' || value === undefined) continue;
          const str = attributeValue(key, value);
          if (str !== undefined) (attrs ??= {})[key] = str;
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
      const children = editor.read.children(root);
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
              if (
                value == null ||
                value === false ||
                key === 'className' ||
                /^on/i.test(key) ||
                PROTECTED_NODE_DECO_ATTRS.has(key.toLowerCase())
              ) {
                continue;
              }
              const str = value === true ? '' : attributeValue(key, value);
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
