import type { Descendant, Editor, Path } from '../core';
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

function serializeStyleAttr(styleObj: Record<string, unknown>): string {
  return Object.entries(styleObj)
    .filter(([, sv]) => sv !== undefined && sv !== null && sv !== '')
    .map(([sk, sv]) => {
      const prop = sk.startsWith('--')
        ? sk
        : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return `${prop}:${String(sv)}`;
    })
    .join(';');
}

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: Editor
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return undefined;
  return (
    leaf: import('../core').TextNode,
    path: Path
  ): ReadonlyArray<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }> => {
    const spans: Array<{
      readonly anchorOffset: number;
      readonly attrs?: Readonly<Record<string, string | undefined>>;
      readonly className?: string;
      readonly focusOffset: number;
    }> = [];
    for (const entry of runtimeDecorators) {
      const dec = entry.decorate as
        | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly attributes?: Readonly<Record<string, unknown>>;
            readonly read?: (ctx: {
              readonly editor: Editor;
              readonly entry: readonly [Descendant, Path];
            }) => readonly unknown[];
          };
      const specAttrs =
        dec &&
        typeof dec === 'object' &&
        dec.attributes &&
        typeof dec.attributes === 'object'
          ? (dec.attributes as Record<string, unknown>)
          : undefined;
      let rawRanges: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          rawRanges = dec(leaf, path, { editor });
        } else if (dec && typeof dec.read === 'function') {
          rawRanges = dec.read({ editor, entry: [leaf, path] });
        }
      } catch {
        continue;
      }
      if (!Array.isArray(rawRanges)) continue;
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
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
        const itemAttrs =
          (rec.attributes as Record<string, unknown> | undefined) ??
          (rec.attrs as Record<string, unknown> | undefined);
        const specClassName =
          typeof specAttrs?.className === 'string' &&
          specAttrs.className.length > 0
            ? specAttrs.className
            : undefined;
        const itemClassName =
          typeof rec.className === 'string' && rec.className.length > 0
            ? rec.className
            : typeof itemAttrs?.className === 'string' &&
                itemAttrs.className.length > 0
              ? itemAttrs.className
              : undefined;
        const className =
          specClassName && itemClassName
            ? `${specClassName} ${itemClassName}`
            : (itemClassName ?? specClassName);
        let mergedAttrs: Record<string, unknown> | undefined;
        if (specAttrs && itemAttrs) {
          mergedAttrs = { ...specAttrs, ...itemAttrs };
          if (
            specAttrs.style &&
            itemAttrs.style &&
            typeof specAttrs.style === 'object' &&
            typeof itemAttrs.style === 'object'
          ) {
            mergedAttrs.style = {
              ...(specAttrs.style as Record<string, unknown>),
              ...(itemAttrs.style as Record<string, unknown>),
            };
          }
        } else {
          mergedAttrs = itemAttrs ?? specAttrs;
        }
        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (mergedAttrs) {
          for (const [k, v] of Object.entries(mergedAttrs)) {
            if (k === 'className' || v === undefined) continue;
            if (k === 'style' && v !== null && typeof v === 'object') {
              const css = serializeStyleAttr(v as Record<string, unknown>);
              if (css) {
                cleanAttrs ??= {};
                cleanAttrs[k] = css;
              }
            } else {
              cleanAttrs ??= {};
              cleanAttrs[k] =
                typeof v === 'string' ||
                typeof v === 'number' ||
                typeof v === 'boolean' ||
                typeof v === 'bigint' ||
                v === null
                  ? String(v)
                  : typeof v === 'symbol'
                    ? v.toString()
                    : JSON.stringify(v);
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

export function createRuntimeNodeDecoratorSync(params: {
  readonly editor: Editor;
  readonly root: string | undefined;
  readonly runtimeDecorators: ReadonlyArray<{
    readonly decorate: unknown;
    readonly pluginKey?: string;
  }>;
  readonly slotView: MountedBlockSlotView;
}): { readonly clear: () => void; readonly sync: () => void } {
  const { editor, root, runtimeDecorators, slotView } = params;
  const hasRuntimeDecorators = runtimeDecorators.length > 0;
  const appliedNodeDecoAttrs = new Map<HTMLElement, Set<string>>();
  const syncRuntimeNodeDecorations = () => {
    if (!hasRuntimeDecorators && appliedNodeDecoAttrs.size === 0) return;
    const desiredByEl = new Map<HTMLElement, Map<string, string>>();
    if (hasRuntimeDecorators) {
      const children = editor.read.children(root);
      const indices: Iterable<number> =
        slotView.isVirtualized && slotView.getMountedBlockIndices
          ? slotView.getMountedBlockIndices()
          : Array.from({ length: children.length }, (_, idx) => idx);
      for (const i of indices) {
        const block = children[i];
        if (!block) continue;
        const blockPath: Path = [i];
        for (const entry of runtimeDecorators) {
          let rawItems: readonly unknown[];
          try {
            rawItems = readRuntimeItems(
              editor,
              entry.pluginKey,
              entry.decorate,
              block,
              blockPath,
              false
            );
          } catch {
            continue;
          }
          if (!Array.isArray(rawItems) || rawItems.length === 0) continue;
          for (const item of rawItems) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            if (rec.kind !== 'node') continue;
            const rawAttrs = rec.attributes;
            if (!rawAttrs || typeof rawAttrs !== 'object') continue;
            let targetIdx = i;
            if (rec.at !== undefined) {
              if (
                !Array.isArray(rec.at) ||
                rec.at.length !== 1 ||
                typeof rec.at[0] !== 'number'
              ) {
                continue;
              }
              targetIdx = rec.at[0];
            }
            const targetEl = slotView.getBlockElement(targetIdx);
            if (!targetEl) continue;
            let desired = desiredByEl.get(targetEl);
            for (const [k, v] of Object.entries(
              rawAttrs as Record<string, unknown>
            )) {
              const lower = k.toLowerCase();
              if (
                k === 'className' ||
                lower.startsWith('on') ||
                PROTECTED_NODE_DECO_ATTRS.has(lower) ||
                v === undefined ||
                v === null ||
                v === false
              ) {
                continue;
              }
              let attrVal: string;
              if (k === 'style' && typeof v === 'object') {
                attrVal = serializeStyleAttr(v as Record<string, unknown>);
                if (!attrVal) continue;
              } else {
                attrVal =
                  v === true
                    ? ''
                    : typeof v === 'string' ||
                        typeof v === 'number' ||
                        typeof v === 'bigint'
                      ? String(v)
                      : typeof v === 'symbol'
                        ? v.toString()
                        : JSON.stringify(v);
              }
              if (!desired) {
                desired = new Map<string, string>();
                desiredByEl.set(targetEl, desired);
              }
              desired.set(k, attrVal);
            }
          }
        }
      }
    }
    for (const [el, prevAttrs] of appliedNodeDecoAttrs) {
      const desired = desiredByEl.get(el);
      if (!desired) {
        for (const k of prevAttrs) {
          el.removeAttribute(k);
        }
        appliedNodeDecoAttrs.delete(el);
        continue;
      }
      for (const k of prevAttrs) {
        if (!desired.has(k)) {
          el.removeAttribute(k);
        }
      }
    }
    for (const [el, desired] of desiredByEl) {
      for (const [k, v] of desired) {
        if (el.getAttribute(k) !== v) {
          el.setAttribute(k, v);
        }
      }
      appliedNodeDecoAttrs.set(el, new Set(desired.keys()));
    }
  };

  return {
    clear: () => {
      appliedNodeDecoAttrs.clear();
    },
    sync: syncRuntimeNodeDecorations,
  };
}
