import * as C from '../core';
import { isPlainTextLeaf, LEAF_MARK_TAGS } from '../core/dom-html-shared';
import { isFunction, isObj, isString as isStr } from '../core/plugin-utils';
import * as RS from '../core/render-spec';
import { ATTR_NODE, ATTR_NODE_KEY, hasAttr } from './dom-tree';
import type { DOMSpec } from './types';

export { isPlainTextLeaf, LEAF_MARK_TAGS as nativeMarks };

export const KIT_INJECT_PATH = 1;
export const KIT_INJECT_SIBLINGS = 2;
export const KIT_INJECT_UNKEYED_NODE = 16;

const KIT_FLAGS =
  /*#__PURE__*/
  new WeakMap<C.CompiledPlugins, number>();

const EDITOR_PLAIN_PROBE =
  /*#__PURE__*/
  new WeakMap<object, { flags: number; plugins: C.CompiledPlugins }>();

export function kitInjectFlags(plugins: C.CompiledPlugins | undefined): number {
  if (!plugins) return 0;
  let f = KIT_FLAGS.get(plugins);
  if (f !== undefined) return f;
  f = 0;
  for (const { inject } of plugins.getFacet(C.injectFacet)) {
    const cfg = isObj(inject.nodeProps)
      ? (inject.nodeProps as {
          readonly dependsOnPath?: boolean;
          readonly dependsOnSiblings?: boolean;
          readonly nodeKey?: string;
        })
      : undefined;
    const dp =
      (inject as { readonly dependsOnPath?: boolean }).dependsOnPath ||
      cfg?.dependsOnPath;
    const ds = cfg?.dependsOnSiblings;
    if (dp) f |= 1;
    if (ds) f |= 2;
    if (cfg && !isStr(cfg.nodeKey)) f |= KIT_INJECT_UNKEYED_NODE;
    if (!inject.isElement && !inject.isBlock) {
      f |= dp || ds ? 8 : isStr(cfg?.nodeKey) ? 0 : 4;
    }
  }
  KIT_FLAGS.set(plugins, f);
  return f;
}

export const resolveSchemaFrom = (
  schema: C.CompiledSchema | undefined,
  editor: unknown
): C.CompiledSchema | undefined =>
  schema ??
  (isObj(editor) && 'state' in editor
    ? (editor as unknown as C.Editor).state.schema
    : undefined);

const isEmptyLeafHint = (
  s:
    | (C.DOMLeafSpecHint & {
        readonly placement?: string;
        readonly textHost?: C.DOMLeafSpecHint;
        readonly textKey?: string;
      })
    | null
    | undefined
): boolean => {
  if (!s) return true;
  if (s.tags?.length || s.className || s.textHost || s.placement || s.textKey) {
    return false;
  }
  if (s.style) {
    for (const k in s.style) {
      if (s.style[k] !== undefined) return false;
    }
  }
  if (s.attrs) {
    for (const k in s.attrs) {
      if (s.attrs[k] !== undefined) return false;
    }
  }
  return true;
};

export function canRenderPlainText(
  spec?: DOMSpec,
  plugins?: C.CompiledPlugins,
  schema?: C.CompiledSchema,
  editor?: unknown,
  readOnly = false
): boolean {
  if (
    spec?.leaf ||
    (spec?.decorateTextLeaf &&
      (
        spec.decorateTextLeaf as { readonly isActive?: () => boolean }
      ).isActive?.() !== false)
  ) {
    return false;
  }
  if (!plugins) return true;
  const f = kitInjectFlags(plugins);
  if (f & 8) return false;
  const leafSpecs = plugins.getFacet(C.domLeafSpecFacet);
  if (!(f & 4) && !leafSpecs.length) return true;
  const probeBit = readOnly ? 4 : 1;
  const modBit = readOnly ? 8 : 2;
  const cached = isObj(editor) ? EDITOR_PLAIN_PROBE.get(editor) : undefined;
  if (cached && cached.plugins === plugins && cached.flags & probeBit) {
    return !(cached.flags & modBit);
  }
  const probeLeaf: C.TextNode = { text: 'a' };
  let mod = false;
  for (const fn of leafSpecs) {
    const hint = (fn as (...a: unknown[]) => C.DOMLeafSpecHint)(
      probeLeaf,
      probeLeaf,
      [0, 0],
      readOnly
    );
    if (!isEmptyLeafHint(hint)) {
      mod = true;
      break;
    }
  }
  if (!mod && f & 4) {
    const s = resolveSchemaFrom(schema, editor);
    if (!s) return false;
    mod = RS.injectProps(
      {},
      probeLeaf,
      [0, 0],
      plugins,
      s,
      editor,
      readOnly,
      () => false
    ).modified;
  }
  if (isObj(editor)) {
    const nextFlags =
      (cached && cached.plugins === plugins ? cached.flags : 0) |
      probeBit |
      (mod ? modBit : 0);
    EDITOR_PLAIN_PROBE.set(editor, { flags: nextFlags, plugins });
  }
  return !mod;
}

type Attrs = Record<string, string | undefined>;

export function applyAttrs(
  el: HTMLElement,
  spec: C.DOMLeafSpecHint,
  protectedAttrs?: Attrs,
  set: (k: string, v: string) => void = (k, v) => el.setAttribute(k, v)
) {
  if (!spec.attrs && !spec.style && !spec.className && !protectedAttrs) return;
  const { attrs, className, style } = RS.resolveSanitizedAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs
  );
  if (className) set('class', className);
  if (style) set('style', style);
  for (const { name, value } of attrs.values()) set(name, value);
}

const textHostEl = (el: HTMLElement, key?: C.NodeKey) => {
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

const AUTHORED_RE = /^data-editor-authored-/i;
const COMMENT_RE = /^data-comment(?:-ids?|-active)?$/i;
const SEMANTIC_RE = /^data-(comment|authored|suggestion)(?:-|$)/i;
const hasDef = (...os: Array<Record<string, unknown> | undefined>) => {
  for (const o of os) {
    for (const k in o) if (o[k] !== undefined) return true;
  }
  return false;
};

export function createLeafDomNode(
  doc: Document,
  leaf: C.TextNode,
  path: C.Path,
  domSpec: DOMSpec | undefined,
  soleChild: boolean,
  plugins?: C.CompiledPlugins,
  trailing = false,
  inline = false,
  resolveKey?: (node: C.Descendant) => C.NodeKey,
  editor?: unknown,
  readOnly = false,
  schema?: C.CompiledSchema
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
  const specs = plugins?.getFacet(C.domLeafSpecFacet) ?? [];
  const hasInjects = Boolean(plugins?.getFacet(C.injectFacet).length);
  const custom = Boolean(override || specs.length);
  if (!custom && !hasInjects && isPlainTextLeaf(leaf)) {
    if (isString) setStr(host);
    host.append(inner);
    return host;
  }
  const semantic: Attrs = {};
  const authored: Attrs = {};
  const attrs: Attrs = {};
  const style: Record<string, string | number | undefined> = {};
  const classes: string[] = [];
  if (isStr(leaf.color)) style.color = leaf.color;
  if (isStr(leaf.backgroundColor)) style.backgroundColor = leaf.backgroundColor;
  const tags: HTMLElement[] = [];
  let textHost: C.DOMLeafSpecHint | undefined;
  let placement: string | undefined;
  for (const fn of override
    ? [override, ...specs.filter((f) => f !== override)]
    : specs) {
    const spec = (
      fn as (...a: unknown[]) => C.DOMLeafSpecHint & {
        placement?: string;
        textHost?: C.DOMLeafSpecHint;
        textKey?: string;
      }
    )(leaf, leaf, path, readOnly);
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-leaf' || spec.placement === 'custom-text') {
      placement ??= spec.placement;
    }
    if (spec.textKey && !hasAttr(host, ATTR_NODE_KEY)) {
      host.setAttribute(ATTR_NODE_KEY, String(spec.textKey));
    }
    const prev = tags.length;
    for (const t of spec.tags ?? []) {
      const tag = RS.sanitizeTag(isStr(t) ? t : t.tag, 'span');
      if (RS.VOID_TAGS.has(tag)) continue;
      const existing = tags.find((v, i) => i < prev && v.localName === tag);
      const el = existing ?? mk(tag);
      if (!isStr(t) && !el.attributes.length) applyAttrs(el, t);
      if (!existing) tags.push(el);
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v !== undefined && !(ids.size && COMMENT_RE.test(k))) {
        (AUTHORED_RE.test(k) ? authored : attrs)[k] = v;
      }
    }
    if (spec.className) classes.push(spec.className);
    Object.assign(style, spec.style);
  }
  let mergedClass = classes.join(' ');
  const resolvedSchema = resolveSchemaFrom(schema, editor);
  if (hasInjects && plugins && resolvedSchema) {
    const injected = RS.injectProps(
      { attrs, className: mergedClass, style },
      leaf,
      path,
      plugins,
      resolvedSchema,
      editor,
      readOnly,
      (key, value) => {
        if (isFunction(value)) return ((placement ??= 'custom-leaf'), true);
        let v = String(value);
        if (AUTHORED_RE.test(key)) return ((authored[key] = v), true);
        const m = SEMANTIC_RE.exec(key);
        if (!m) return false;
        if (ids.size && m[1].toLowerCase() === 'comment') {
          if (!/^data-comment-ids?$/i.test(key)) return true;
          v = v
            .split(/\s+/)
            .filter((id) => id && !ids.has(id))
            .join(' ');
          if (!v) return true;
        }
        semantic[key] = v;
        return true;
      }
    );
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
  applyAttrs(host, textHost ?? {}, hostAuthored ? authored : undefined);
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
      { ...semantic, 'data-editor-leaf': 'true' }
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
