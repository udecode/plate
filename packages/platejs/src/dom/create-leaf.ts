import type {
  CompiledPlugins,
  CompiledSchema,
  Descendant,
  DOMLeafSpecHint,
  Editor,
  InjectFacetEntry,
  NodeKey,
  Path,
  PluginDOMConfig,
  TextNode,
} from '../core';
import type { collectCustomLeafSpecs } from '../core/dom-spec-combine';
import { FACET_RUNNER } from '../core/facet';
import { getFacetByName, getFacetEntryByName } from '../core/plugin-core';
import { isObj, isString as isStr } from '../core/plugin-utils';
import type { InjectRunner } from '../core/render-injects';
import {
  getRenderSpecRunner,
  resolveLiteAttrs,
  sanitizeLiteTag,
  VOID_TAGS_RE,
} from '../core/render-spec-lite';
import { ATTR_NODE, ATTR_NODE_KEY, hasAttr } from './dom-tree';
import type { DOMSpec } from './types';

const LEAF_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['code', 'code'],
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['superscript', 'sup'],
  ['subscript', 'sub'],
  ['highlight', 'mark'],
];
const SIMPLE_MARK_KEYS =
  /*#__PURE__*/
  new Set(LEAF_MARK_TAGS.map(([k]) => k));
export const isPlainTextLeaf = (
  leaf: Readonly<Record<string, unknown>>,
  allowMarks = false
): boolean => {
  for (const k in leaf) {
    if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
    const v = leaf[k];
    if (v === undefined || v === false) continue;
    if (!allowMarks || v !== true || !SIMPLE_MARK_KEYS.has(k)) return false;
  }
  return true;
};
export { LEAF_MARK_TAGS as nativeMarks };

export const KIT_INJECT_PATH = 1;
export const KIT_INJECT_SIBLINGS = 2;
export const KIT_INJECT_UNKEYED_NODE = 16;

const getInjectRunner = (plugins: CompiledPlugins | undefined) => {
  const tok = getFacetEntryByName(plugins, 'platejs:inject');
  return (
    tok as unknown as Record<symbol, InjectRunner | undefined> | undefined
  )?.[FACET_RUNNER];
};

export function kitInjectFlags(plugins: CompiledPlugins | undefined): number {
  const runner = getInjectRunner(plugins);
  return runner && plugins ? runner.computeKitInjectFlags(plugins) : 0;
}

export const resolveSchemaFrom = (
  schema: CompiledSchema | undefined,
  editor: unknown
): CompiledSchema | undefined =>
  schema ??
  (isObj(editor) && 'state' in editor
    ? (editor as unknown as Editor).state.schema
    : undefined);

export function canRenderPlainText(
  spec?: DOMSpec,
  plugins?: CompiledPlugins,
  schema?: CompiledSchema,
  editor?: unknown,
  readOnly = false
): boolean {
  if (
    spec?.leaf ||
    (spec?.decorateTextLeaf &&
      (
        spec.decorateTextLeaf as { readonly isActive?: () => boolean }
      ).isActive?.() !== false) ||
    getFacetByName<ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>>(
      plugins,
      'platejs:domLeafSpec'
    )?.length
  ) {
    return false;
  }
  const runner = getInjectRunner(plugins);
  return (
    !runner ||
    !plugins ||
    runner.canRenderPlainTextInjects(
      plugins,
      resolveSchemaFrom(schema, editor),
      editor,
      readOnly
    )
  );
}

type Attrs = Record<string, string | undefined>;

export function applyAttrs(
  el: HTMLElement,
  spec: DOMLeafSpecHint,
  protectedAttrs?: Attrs,
  set: (k: string, v: string) => void = (k, v) => el.setAttribute(k, v),
  plugins?: CompiledPlugins
) {
  if (!spec.attrs && !spec.style && !spec.className && !protectedAttrs) return;
  const resolve =
    getRenderSpecRunner(plugins)?.resolveSanitizedAttrs ?? resolveLiteAttrs;
  const { attrs, className, style } = resolve(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs
  );
  if (className) set('class', className);
  if (style) set('style', style);
  for (const { name, value } of attrs.values()) set(name, value);
}

const textHostEl = (el: HTMLElement, key?: NodeKey) => {
  el.setAttribute(ATTR_NODE, 'text');
  if (key != null) el.setAttribute(ATTR_NODE_KEY, String(key));
  return el;
};

export function createEmptyZeroWidthSpan(doc: Document, emptyBlock: boolean) {
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', emptyBlock ? 'n' : 'z');
  zw.setAttribute('data-editor-length', '0');
  zw.append(emptyBlock ? doc.createElement('br') : '\uFEFF');
  return zw;
}

const hasDef = (...os: Array<Record<string, unknown> | undefined>) =>
  os.some((o) => {
    for (const k in o) if (o[k] !== undefined) return true;
    return false;
  });

export function createLeafDomNode(
  doc: Document,
  leaf: TextNode,
  path: Path,
  domSpec: DOMSpec | undefined,
  soleChild: boolean,
  plugins?: CompiledPlugins,
  trailing = false,
  inline = false,
  resolveKey?: (node: Descendant) => NodeKey,
  editor?: unknown,
  readOnly = false,
  schema?: CompiledSchema
): HTMLElement {
  const mk = (t: string) => doc.createElement(t);
  const nodeKey = resolveKey?.(leaf);
  const host = textHostEl(mk('span'), nodeKey);
  const { text } = leaf;
  const extra = trailing && text.endsWith('\n');
  const spans = domSpec?.decorateTextLeaf?.(leaf, path);
  const renderDeco = domSpec?.renderDecoratedLeaf;
  const decorated = Boolean(spans?.length && renderDeco);
  const ids = new Set<string>();
  const isString = Boolean(text) && !decorated;
  const setStr = (el: HTMLElement, zero?: boolean) => {
    el.setAttribute('data-editor-string', 'true');
    if (zero || extra) {
      el.setAttribute('data-editor-length', zero ? '0' : String(text.length));
    }
  };
  let inner: Node;
  if (decorated && renderDeco && spans) {
    inner = renderDeco(doc, text, spans, ids, soleChild && !inline);
    if (extra) {
      const trail = mk('span');
      setStr(trail, true);
      trail.textContent = '\n';
      inner.appendChild(trail);
    }
  } else {
    inner = text
      ? doc.createTextNode(extra ? `${text}\n` : text)
      : createEmptyZeroWidthSpan(doc, soleChild && !inline);
  }
  const override = domSpec?.leaf;
  const leafTok = getFacetEntryByName(plugins, 'platejs:domLeafSpec');
  const specs = leafTok
    ? (plugins?.getFacet<ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>>(
        leafTok
      ) ?? [])
    : [];
  const injectTok = getFacetEntryByName(plugins, 'platejs:inject');
  const hasInjects = Boolean(
    injectTok &&
    plugins?.getFacet<readonly InjectFacetEntry[]>(injectTok).length
  );
  const custom = Boolean(override || specs.length);
  if (!custom && !hasInjects && isPlainTextLeaf(leaf)) {
    if (isString) setStr(host);
    host.append(inner);
    return host;
  }
  const semantic: Attrs = {};
  let authored: Attrs = {};
  let attrs: Attrs = {};
  const style: Record<string, string | number | undefined> = {};
  let classes: string[] = [];
  if (isStr(leaf.color)) style.color = leaf.color;
  if (isStr(leaf.backgroundColor)) style.backgroundColor = leaf.backgroundColor;
  const tags: HTMLElement[] = [];
  let textHost: DOMLeafSpecHint | undefined;
  let placement: string | undefined;
  if (custom) {
    const collector = (
      leafTok as unknown as
        | Record<
            symbol,
            { readonly collectCustomLeafSpecs?: typeof collectCustomLeafSpecs }
          >
        | undefined
    )?.[FACET_RUNNER]?.collectCustomLeafSpecs;
    if (collector) {
      const res = collector(leaf, path, readOnly, override, specs, ids, style);
      ({ attrs, authored, classes, placement, textHost } = res);
      if (res.textKey && !hasAttr(host, ATTR_NODE_KEY)) {
        host.setAttribute(ATTR_NODE_KEY, res.textKey);
      }
      for (const { spec, tag } of res.tags) {
        const el = mk(tag);
        if (spec) applyAttrs(el, spec, undefined, undefined, plugins);
        tags.push(el);
      }
    } else if (override) {
      const spec = (
        override as (...a: unknown[]) => DOMLeafSpecHint & {
          placement?: string;
          textHost?: DOMLeafSpecHint;
          textKey?: string;
        }
      )(leaf, leaf, path, readOnly);
      ({ textHost } = spec);
      if (
        spec.placement === 'custom-leaf' ||
        spec.placement === 'custom-text'
      ) {
        ({ placement } = spec);
      }
      if (spec.textKey && !hasAttr(host, ATTR_NODE_KEY)) {
        host.setAttribute(ATTR_NODE_KEY, String(spec.textKey));
      }
      const sanTag =
        getRenderSpecRunner(plugins)?.sanitizeTag ?? sanitizeLiteTag;
      for (const t of spec.tags ?? []) {
        const tag = sanTag(isStr(t) ? t : t.tag, 'span');
        if (!VOID_TAGS_RE.test(tag)) {
          const el = mk(tag);
          if (!isStr(t)) applyAttrs(el, t, undefined, undefined, plugins);
          tags.push(el);
        }
      }
      Object.assign(attrs, spec.attrs);
      if (spec.className) classes.push(spec.className);
      Object.assign(style, spec.style);
    }
  }
  let mergedClass = classes.join(' ');
  const resolvedSchema = resolveSchemaFrom(schema, editor);
  const injectRunner = (
    injectTok as unknown as Record<symbol, InjectRunner | undefined> | undefined
  )?.[FACET_RUNNER];
  if (hasInjects && injectRunner && plugins && resolvedSchema) {
    const injected = injectRunner.injectLeafProps(
      { attrs, className: mergedClass, style },
      leaf,
      path,
      plugins,
      resolvedSchema,
      editor,
      readOnly,
      ids,
      authored,
      semantic
    );
    placement ??= injected.placement;
    Object.assign(attrs, injected.attrs);
    Object.assign(style, injected.style);
    mergedClass = injected.className ?? mergedClass;
  }
  for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i--) {
    const [mark, tag] = LEAF_MARK_TAGS[i];
    if (
      leaf[mark] != null &&
      leaf[mark] !== false &&
      !tags.some((el) => el.localName === tag)
    ) {
      const el = mk(tag);
      if (tag === 'code') el.className = 'editor-code';
      tags.unshift(el);
    }
  }
  const managed = custom || Boolean(placement);
  if (placement) {
    host.setAttribute('data-editor-dom-sync-reason', placement);
    (
      domSpec as { __edMarkHosts?: Set<HTMLElement> } | undefined
    )?.__edMarkHosts?.add(host);
  } else if (custom) host.setAttribute('data-editor-dom-sync', 'true');
  const hostAuthored =
    !placement &&
    Boolean(authored['data-editor-authored-change']) &&
    (custom || !decorated);
  if (!hostAuthored) Object.assign(semantic, authored);
  applyAttrs(
    host,
    textHost ?? {},
    hostAuthored ? authored : undefined,
    undefined,
    plugins
  );
  const hasProps =
    Boolean(mergedClass) || hasDef(attrs, style, semantic, authored);
  if (
    (isString || (decorated && custom)) &&
    !placement &&
    !hasProps &&
    !tags.length &&
    !textHost?.className &&
    !hasDef(textHost?.attrs, textHost?.style)
  ) {
    if (isString) setStr(host);
    if (custom) host.setAttribute('data-editor-leaf', 'true');
    host.append(inner);
    return host;
  }
  if (isString) {
    const first = tags[0];
    if (first && /^(code|sub|sup|mark|kbd)$/.test(first.localName)) {
      setStr(first);
    } else {
      const s = mk('span');
      setStr(s);
      s.append(inner);
      inner = s;
    }
  }
  for (const tag of tags) {
    tag.append(inner);
    inner = tag;
  }
  if (hasProps || (custom && isString) || decorated) {
    const leafSpan = mk('span');
    applyAttrs(
      leafSpan,
      { attrs, className: mergedClass, style },
      { ...semantic, 'data-editor-leaf': 'true' },
      undefined,
      plugins
    );
    leafSpan.append(inner);
    if (decorated && !managed) return textHostEl(leafSpan, nodeKey);
    inner = leafSpan;
  } else if (!managed && tags.length) {
    return textHostEl(inner as HTMLElement, nodeKey);
  }
  host.append(inner);
  return host;
}
