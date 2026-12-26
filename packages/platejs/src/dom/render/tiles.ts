import type {
  CompiledPlugins,
  CompiledSchema,
  DOMElementSpecHint,
  ElementNode,
  Path,
  PluginDOMConfig,
} from '../../core';
import { editOnly } from '../../core/edit-only';
import { FACET_RUNNER } from '../../core/facet';
import { injectedAnchors } from '../../core/injected-anchor';
import { getFacetByName, getFacetEntryByName } from '../../core/plugin-core';
import type { InjectRunner } from '../../core/render-injects';
import {
  defaultLiteElementSpec,
  getRenderSpecRunner,
  INLINE_TAGS_RE,
  isExtraEditorAttr,
  isProtectedEditorAttr,
  sanitizeLiteTag,
  VOID_TAGS_RE,
} from '../../core/render-spec-lite';
import { getTextBlockDirection } from '../../core/text-direction';
import { applyAttrs } from '../create-leaf';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_PORTAL,
  getAttr,
  hasAttr,
  isEditorElementHost,
  isTextHost,
  RUNTIME_STYLE_HOOK,
  syncAttr,
  withClass,
} from '../dom-tree';
import type { DOMSpec, WidgetHoleHooks } from '../types';

export const TileFlag = {
  Component: 8,
  Inline: 1,
  Phrasing: 2,
  Void: 16,
  Widget: 4,
} as const;

export const PLAIN_TAG_RE = /^(?:blockquote|div|h[1-6]|li|ol|p|pre|ul)$/;

const extraAttrs =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Set<string>>();

export function resolveTile(
  node: ElementNode,
  path: Path,
  domSpec: DOMSpec | undefined,
  plugins: CompiledPlugins | undefined,
  schema: CompiledSchema | undefined,
  widgets: WidgetHoleHooks | undefined,
  insideInline: boolean,
  readOnly: boolean,
  editor: unknown
) {
  const { type } = node;
  const inline = schema?.isInline(type);
  const fallback = inline || insideInline ? 'span' : 'div';
  const eoMap = getFacetByName<
    ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
  >(plugins, 'platejs:editOnly');
  const elSpecs = getFacetByName<
    ReadonlyMap<string, NonNullable<PluginDOMConfig['element']>>
  >(plugins, 'platejs:domElementSpec');
  const rsRunner = getRenderSpecRunner(plugins);
  const base =
    domSpec?.element?.(node, path) ??
    (readOnly && editOnly(eoMap, type, 'render')
      ? undefined
      : elSpecs?.get(type)?.(node, path)) ??
    (rsRunner?.defaultElementSpec ?? defaultLiteElementSpec)(node, {
      includeEditorAttrs: true,
      insideInline,
      schema,
    });
  const injTok = getFacetEntryByName(plugins, 'platejs:inject');
  const injRunner = (
    injTok as unknown as Record<symbol, InjectRunner | undefined> | undefined
  )?.[FACET_RUNNER];
  let spec = injRunner
    ? injRunner.applyInjectsToSpec(
        base,
        node,
        path,
        plugins,
        schema,
        editor,
        readOnly
      )
    : base;
  if (!injRunner && editor !== undefined) {
    const slotTok = getFacetEntryByName(plugins, 'platejs:slot');
    const wrapRunner = (
      slotTok as unknown as
        | Record<
            symbol,
            typeof import('../../core/dom-spec-combine').applyWrapNodeChildren
          >
        | undefined
    )?.[FACET_RUNNER];
    if (wrapRunner) {
      spec = wrapRunner(spec, node, path, plugins, editor, readOnly);
    }
  }
  if (type === 'paragraph' || type === 'p') {
    const className = withClass('editor-paragraph', spec.className);
    if (className !== spec.className) spec = { ...spec, className };
  }
  const tag = (rsRunner?.sanitizeTag ?? sanitizeLiteTag)(spec.tag, fallback);
  const widget =
    spec.widget ||
    (widgets?.widgetTypes?.()?.has(type) ??
      widgets?.isWidgetElement?.(node, path));
  const component = widget && (widgets?.hasWidgetComponent?.(node) ?? true);
  const tablePart = /^t(?:body|d|foot|h|head|r)$/.test(tag);
  return [
    (inline || INLINE_TAGS_RE.test(tag) ? 1 : 0) |
      (insideInline || /^(?:p|h[1-6])$/.test(tag) ? 2 : 0) |
      (widget ? 4 : 0) |
      (component ? 8 : 0) |
      (spec.void || schema?.isVoid(type) ? 16 : 0),
    widget && !tablePart && (component || VOID_TAGS_RE.test(tag))
      ? fallback
      : tag,
    spec,
    tablePart,
  ] as const;
}

export const resolveBlockDirAttr = (
  node: ElementNode,
  insideRtl: boolean,
  schema?: CompiledSchema
): 'ltr' | 'rtl' | null => {
  const dir = getTextBlockDirection(node, schema);
  return dir === 'rtl' || (insideRtl && dir) ? dir : null;
};

export function syncExtraAttrs(
  el: HTMLElement,
  attrs: DOMElementSpecHint['attrs'],
  put?: (name: string, value: string) => void
): Set<string> | undefined {
  let set: Set<string> | undefined;
  if (attrs) {
    const write = put ?? ((k: string, v: string) => el.setAttribute(k, v));
    const add = (k: string, v: string) => {
      write(k, v);
      (set ??= new Set()).add(k);
    };
    const anchor = injectedAnchors.get(attrs);
    if (anchor) add('id', anchor);
    for (const [k, v] of Object.entries(attrs)) {
      const l = k.toLowerCase();
      if (v !== undefined && isExtraEditorAttr(l)) add(l, v);
    }
  }
  if (!put) {
    if (set) extraAttrs.set(el, set);
    else extraAttrs.delete(el);
  }
  return set;
}

export function patchAttrs(
  el: HTMLElement,
  next: HTMLElement | DOMElementSpecHint,
  writeExtra?: (put: (k: string, v: string) => void) => void
): void {
  const virtual = hasAttr(el, 'data-virtual-slot');
  let set: Set<string> | undefined;
  let nextExtra: Set<string> | undefined;
  let nextIsText = false;
  let keepCompact = false;
  let pendingStyle: string | undefined;
  if (writeExtra) {
    const written = new Set<string>();
    set = written;
    const put = (k: string, v: string) => {
      const lower = k.toLowerCase();
      written.add(lower);
      if (lower === 'style') {
        pendingStyle = v;
        return;
      }
      syncAttr(el, k, v);
    };
    const spec = next as DOMElementSpecHint;
    applyAttrs(el, spec, undefined, put);
    nextExtra = syncExtraAttrs(el, spec.attrs, put);
    writeExtra(put);
    if (RUNTIME_STYLE_HOOK.sync) {
      if (RUNTIME_STYLE_HOOK.sync(el, virtual, pendingStyle)) {
        written.add('style');
      }
    } else if (virtual) {
      written.add('style');
    } else if (pendingStyle !== undefined) {
      syncAttr(el, 'style', pendingStyle);
    }
  } else {
    const nEl = next as HTMLElement;
    if (RUNTIME_STYLE_HOOK.preserve) {
      RUNTIME_STYLE_HOOK.preserve(el, nEl, virtual);
    } else if (virtual) {
      for (const p of ['position', 'top', 'inset-inline', 'transform']) {
        const v = el.style.getPropertyValue(p);
        if (v) nEl.style.setProperty(p, v);
      }
    }
    nextExtra = extraAttrs.get(nEl);
    nextIsText = isTextHost(nEl);
    keepCompact = isTextHost(el) && !nEl.attributes.length;
  }
  const elHost = isEditorElementHost(el);
  const elExtra = elHost ? extraAttrs.get(el) : undefined;
  for (const n of el.getAttributeNames()) {
    if (
      !(set ? set.has(n) : hasAttr(next as HTMLElement, n)) &&
      !(virtual && (n === 'data-index' || n === 'data-virtual-slot')) &&
      !(nextIsText && n.startsWith('data-editor-text-flow')) &&
      !(keepCompact && (n === ATTR_NODE || n === ATTR_NODE_KEY)) &&
      !(
        elHost &&
        isProtectedEditorAttr(n) &&
        !elExtra?.has(n) &&
        !n.startsWith('data-editor-authored-')
      )
    ) {
      el.removeAttribute(n);
    }
  }
  if (nextExtra) extraAttrs.set(el, nextExtra);
  else extraAttrs.delete(el);
  if (!writeExtra) {
    const nEl = next as HTMLElement;
    const key = !hasAttr(el, ATTR_NODE_KEY) && getAttr(nEl, ATTR_NODE_KEY);
    const sel = key ? `[${ATTR_NODE_KEY}="${key}"]` : '';
    const innerOwner =
      sel &&
      (el.querySelector(
        `[${ATTR_WIDGET_PORTAL}] ${sel}:not([${ATTR_NODE}="text"])`
      ) ||
        el.parentElement?.closest(sel));
    for (const { name, value } of nEl.attributes) {
      if (!innerOwner || (name !== ATTR_NODE_KEY && name !== ATTR_NODE)) {
        syncAttr(el, name, value);
      }
    }
  }
}

export function isPlainBlockProps(
  node: ElementNode,
  allowed?: readonly string[]
): boolean {
  for (const p in node) {
    if (
      p !== 'type' &&
      p !== 'children' &&
      p !== 'id' &&
      (node.type !== 'heading' || p !== 'level') &&
      !allowed?.includes(p) &&
      node[p] !== undefined
    ) {
      return false;
    }
  }
  return true;
}
