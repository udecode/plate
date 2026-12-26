import {
  type BlockProps,
  type BlockTileSpecEntry,
  type CompiledPlugins,
  type CompiledSchema,
  contributionFacet,
  domElementSpecFacet,
  type DOMElementSpecHint,
  editOnlyFacet,
  type ElementNode,
  type Path,
  slotFacet,
  type TileSpec,
} from '../../core';
import { editOnly } from '../../core/edit-only';
import { injectedAnchors } from '../../core/injected-anchor';
import { isString } from '../../core/plugin-utils';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  isExtraEditorAttr,
  isProtectedEditorAttr,
  sanitizeTag,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../../core/render-spec';
import { getTextBlockDirection } from '../../core/text-direction';
import type { CompiledTileTable, Tile } from '../contracts';
import {
  applyAttrs,
  KIT_INJECT_PATH,
  KIT_INJECT_SIBLINGS,
  KIT_INJECT_UNKEYED_NODE,
  kitInjectFlags,
} from '../create-leaf';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET_PORTAL,
  getAttr,
  hasAttr,
  isEditorElementHost,
  isTextHost,
  preserveRuntimeStyles,
  syncAttr,
  syncRuntimeStyle,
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
const PLAIN_TYPE_RE = /^(?:blockquote|h[1-6]|heading|p|paragraph)$/;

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
  const base =
    domSpec?.element?.(node, path) ??
    (readOnly && editOnly(plugins?.getFacet(editOnlyFacet), type, 'render')
      ? undefined
      : plugins?.getFacet(domElementSpecFacet).get(type)?.(node, path)) ??
    defaultElementSpec(node, {
      includeEditorAttrs: true,
      insideInline,
      schema,
    });
  let spec = applyInjectsToSpec(
    base,
    node,
    path,
    plugins,
    schema,
    editor,
    readOnly
  );
  if (type === 'paragraph' || type === 'p') {
    const className = withClass('editor-paragraph', spec.className);
    if (className !== spec.className) spec = { ...spec, className };
  }
  const tag = sanitizeTag(spec.tag, fallback);
  const widget =
    spec.widget ||
    (widgets?.widgetTypes?.()?.has(type) ??
      widgets?.isWidgetElement?.(node, path));
  const component = widget && (widgets?.hasWidgetComponent?.(node) ?? true);
  const tablePart = /^t(?:body|d|foot|h|head|r)$/.test(tag);
  return [
    (inline || INLINE_CONTENT_TAGS.has(tag) ? 1 : 0) |
      (insideInline || /^(?:p|h[1-6])$/.test(tag) ? 2 : 0) |
      (widget ? 4 : 0) |
      (component ? 8 : 0) |
      (spec.void || schema?.isVoid(type) ? 16 : 0),
    widget && !tablePart && (component || VOID_TAGS.has(tag)) ? fallback : tag,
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
    if (syncRuntimeStyle(el, virtual, pendingStyle)) written.add('style');
  } else {
    const nEl = next as HTMLElement;
    preserveRuntimeStyles(el, nEl, virtual);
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

const tileCacheKey = (props: BlockProps): string =>
  props.type === 'heading'
    ? `heading:${typeof props.level === 'number' || typeof props.level === 'string' ? props.level : 1}`
    : props.type;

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

interface CompiledTileTableExtended extends CompiledTileTable {
  readonly resolvePlain: (node: ElementNode) => Tile | null;
}

export function createCompiledTileTable(
  doc: Document,
  domSpec?: DOMSpec,
  plugins?: CompiledPlugins,
  schema?: CompiledSchema,
  widgetHooks?: WidgetHoleHooks,
  readOnly = false,
  editor?: unknown
): CompiledTileTableExtended {
  const cache = new Map<string, Tile>();
  const blocked =
    Boolean(domSpec?.element) ||
    Boolean(
      kitInjectFlags(plugins) &
      (KIT_INJECT_PATH | KIT_INJECT_SIBLINGS | KIT_INJECT_UNKEYED_NODE)
    ) ||
    Boolean(plugins?.getFacet(slotFacet).get('wrapNodeChildren')?.length);
  const resolve = (props: BlockProps): Tile => {
    const k = tileCacheKey(props);
    const hit = cache.get(k);
    if (hit) return hit;
    const { type } = props;
    const entry = plugins
      ?.getFacet(contributionFacet)
      .find(
        (e) =>
          e.id === 'view.block-spec' &&
          (e.value as BlockTileSpecEntry | undefined)?.type === type
      )?.value as BlockTileSpecEntry | undefined;
    const [rFlags, rHostTag, rSpec] = resolveTile(
      { children: [{ text: 'a' }], ...props },
      [0],
      domSpec,
      plugins,
      schema,
      widgetHooks,
      false,
      readOnly,
      editor
    );
    const spec: TileSpec = entry ? entry.block(props) : rSpec;
    const tag = entry ? sanitizeTag(spec.tag, rHostTag) : rHostTag;
    const plainTextEligible =
      !blocked &&
      !(rFlags & 21) &&
      !spec.wrappers?.length &&
      PLAIN_TAG_RE.test(tag) &&
      spec.plainTextEligible !== false &&
      (Boolean(entry) ||
        !plugins?.getFacet(domElementSpecFacet).has(type) ||
        PLAIN_TYPE_RE.test(type));
    const proto = doc.createElement(tag);
    applyAttrs(
      proto,
      entry ? { className: spec.className, style: spec.style } : rSpec
    );
    if (entry && spec.attrs) {
      for (const [ak, v] of Object.entries(spec.attrs)) {
        if (v !== undefined && v !== false) {
          proto.setAttribute(ak, v === true ? '' : String(v));
        }
      }
    }
    proto.setAttribute(ATTR_NODE, 'element');
    proto.setAttribute(ATTR_TYPE, type);
    const tile: Tile = {
      clone: (d) =>
        (proto.ownerDocument === d
          ? proto.cloneNode(false)
          : d.importNode(proto, false)) as HTMLElement,
      patch: (el, prev, next) =>
        plainTextEligible &&
        prev.type === next.type &&
        (next.type !== 'heading' || prev.level === next.level) &&
        (prev.align === next.align ||
          (syncAttr(
            el,
            'data-align',
            isString(next.align) && VALID_ALIGNS.has(next.align)
              ? next.align
              : null
          ),
          true)),
      plainTextEligible,
      proto,
      spec,
      tag,
    };
    cache.set(k, tile);
    return tile;
  };
  return {
    get: (type) => cache.get(type),
    resolve,
    resolvePlain(node) {
      const tile = resolve(node);
      return tile.plainTextEligible &&
        isPlainBlockProps(node, tile.spec.dependsOn)
        ? tile
        : null;
    },
  };
}
