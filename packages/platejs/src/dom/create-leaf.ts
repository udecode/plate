import {
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  domLeafSpecFacet,
  type DOMLeafSpecHint,
  type Editor,
  injectFacet,
  type NodeKey,
  type Path,
  type TextNode,
} from '../core';
import { isFunction, isObj, isString as isStr } from '../core/plugin-utils';
import {
  injectProps,
  resolveSanitizedAttrs,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
import { isPlainTextLeaf, LEAF_MARK_TAGS } from '../html/html-scan';
import { ATTR_NODE, ATTR_NODE_KEY } from './dom-tree';
import type { DOMSpec } from './types';

export { isPlainTextLeaf, LEAF_MARK_TAGS as nativeMarks };

export const resolveSchemaFrom = (
  schema: CompiledSchema | undefined,
  editor: unknown
): CompiledSchema | undefined =>
  schema ??
  (isObj(editor) && 'state' in editor
    ? (editor as unknown as Editor).state.schema
    : undefined);

export const canRenderPlainText = (spec?: DOMSpec, plugins?: CompiledPlugins) =>
  !spec?.leaf &&
  !spec?.decorateTextLeaf &&
  !plugins?.getFacet(domLeafSpecFacet).length &&
  !plugins?.getFacet(injectFacet).length;

type Attrs = Record<string, string | undefined>;

export function applyAttrs(
  el: HTMLElement,
  spec: DOMLeafSpecHint,
  protectedAttrs?: Attrs
) {
  if (!spec.attrs && !spec.style && !spec.className && !protectedAttrs) return;
  const resolved = resolveSanitizedAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs
  );
  if (resolved.className) el.className = resolved.className;
  if (resolved.style) el.setAttribute('style', resolved.style);
  for (const { name, value } of resolved.attrs.values()) {
    el.setAttribute(name, value);
  }
}

function textHostElement(el: HTMLElement, key?: NodeKey) {
  el.setAttribute(ATTR_NODE, 'text');
  if (key != null) el.setAttribute(ATTR_NODE_KEY, String(key));
  return el;
}

export function createEmptyZeroWidthSpan(doc: Document, emptyBlock: boolean) {
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', emptyBlock ? 'n' : 'z');
  zw.setAttribute('data-editor-length', '0');
  zw.append(emptyBlock ? doc.createElement('br') : '\uFEFF');
  return zw;
}

const AUTHORED_ATTR_RE = /^data-editor-authored-/i;
const COMMENT_ATTR_RE = /^data-comment(?:-ids?|-active)?$/i;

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
  const nodeKey = resolveKey?.(leaf);
  const host = textHostElement(doc.createElement('span'), nodeKey);
  const { text } = leaf;
  const extra = trailing && text.endsWith('\n');
  const spans = domSpec?.decorateTextLeaf?.(leaf, path);
  const renderDecorated = domSpec?.renderDecoratedLeaf;
  const decorated = Boolean(spans?.length && renderDecorated);
  const ids = new Set<string>();
  const isString = text.length > 0 && !decorated;
  const setString = (el: HTMLElement) => {
    el.setAttribute('data-editor-string', 'true');
    if (extra) el.setAttribute('data-editor-length', String(text.length));
  };
  let inner: Node;
  if (decorated && renderDecorated && spans) {
    inner = renderDecorated(doc, text, spans, ids, soleChild && !inline);
    if (extra) {
      const trail = doc.createElement('span');
      trail.setAttribute('data-editor-string', 'true');
      trail.setAttribute('data-editor-length', '0');
      trail.textContent = '\n';
      inner.appendChild(trail);
    }
  } else if (!text) {
    inner = createEmptyZeroWidthSpan(doc, soleChild && !inline);
  } else {
    inner = doc.createTextNode(extra ? `${text}\n` : text);
  }
  const override = domSpec?.leaf;
  const specs = plugins?.getFacet(domLeafSpecFacet) ?? [];
  const hasInjects = Boolean(plugins?.getFacet(injectFacet).length);
  const custom = Boolean(override || specs.length);
  if (!custom && !hasInjects && isPlainTextLeaf(leaf)) {
    if (isString) setString(host);
    host.append(inner);
    return host;
  }
  const semantic: Attrs = {};
  const authored: Attrs = {};
  const attrs: Attrs = {};
  const style: Record<string, string | number | undefined> = {};
  const classes: string[] = [];
  if (isStr(leaf.color)) style.color = leaf.color;
  if (isStr(leaf.backgroundColor)) {
    style.backgroundColor = leaf.backgroundColor;
  }
  const tags: HTMLElement[] = [];
  let textHost: DOMLeafSpecHint | undefined;
  let placement: string | undefined;
  const fns = override
    ? [override, ...specs.filter((f) => f !== override)]
    : specs;
  for (const fn of fns) {
    const spec = (
      fn as (...a: unknown[]) => DOMLeafSpecHint & {
        placement?: string;
        textHost?: DOMLeafSpecHint;
        textKey?: string;
      }
    )(leaf, leaf, path, readOnly);
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-leaf' || spec.placement === 'custom-text') {
      placement ??= spec.placement;
    }
    if (spec.textKey && !host.hasAttribute(ATTR_NODE_KEY)) {
      host.setAttribute(ATTR_NODE_KEY, String(spec.textKey));
    }
    const prev = tags.length;
    for (const t of spec.tags ?? []) {
      const tag = sanitizeTag(isStr(t) ? t : t.tag, 'span');
      if (VOID_TAGS.has(tag)) continue;
      const existing = tags.find((v, i) => i < prev && v.localName === tag);
      const el = existing ?? doc.createElement(tag);
      if (typeof t !== 'string' && !el.attributes.length) applyAttrs(el, t);
      if (!existing) tags.push(el);
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v === undefined || (ids.size && COMMENT_ATTR_RE.test(k))) continue;
      (AUTHORED_ATTR_RE.test(k) ? authored : attrs)[k] = v;
    }
    if (spec.className) classes.push(spec.className);
    Object.assign(style, spec.style);
  }
  let mergedClass = classes.join(' ');
  const resolvedSchema = resolveSchemaFrom(schema, editor);
  if (hasInjects && plugins && resolvedSchema) {
    const injected = injectProps(
      { attrs, className: mergedClass, style },
      leaf,
      path,
      plugins,
      resolvedSchema,
      editor,
      readOnly,
      (key, value) => {
        if (isFunction(value)) {
          placement ??= 'custom-leaf';
          return true;
        }
        let v = String(value);
        if (AUTHORED_ATTR_RE.test(key)) {
          authored[key] = v;
          return true;
        }
        if (!/^data-(comment|authored|suggestion)(-|$)/i.test(key)) {
          return false;
        }
        if (ids.size && /^data-comment(-|$)/i.test(key)) {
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
      const el = doc.createElement(tag);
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
  const hasValues = (o?: Record<string, unknown>) =>
    Boolean(o && Object.values(o).some((v) => v !== undefined));
  const hasProps =
    Boolean(mergedClass) || [attrs, style, semantic, authored].some(hasValues);
  const hasTextHostProps =
    Boolean(textHost?.className) ||
    hasValues(textHost?.attrs) ||
    hasValues(textHost?.style);
  if (
    (isString || (decorated && custom)) &&
    !placement &&
    !hasProps &&
    !tags.length &&
    !hasTextHostProps
  ) {
    if (isString) setString(host);
    if (custom) host.setAttribute('data-editor-leaf', 'true');
    host.append(inner);
    return host;
  }
  if (isString) {
    const first = tags[0];
    if (first && /^(code|sub|sup|mark|kbd)$/.test(first.localName)) {
      setString(first);
    } else {
      const s = doc.createElement('span');
      setString(s);
      s.append(inner);
      inner = s;
    }
  }
  for (const tag of tags) {
    tag.append(inner);
    inner = tag;
  }
  if (hasProps || (custom && isString) || decorated) {
    const leafSpan = doc.createElement('span');
    applyAttrs(
      leafSpan,
      { attrs, className: mergedClass, style },
      { ...semantic, 'data-editor-leaf': 'true' }
    );
    leafSpan.append(inner);
    if (decorated && !managed) return textHostElement(leafSpan, nodeKey);
    inner = leafSpan;
  } else if (!managed && tags.length) {
    return textHostElement(inner as HTMLElement, nodeKey);
  }
  host.append(inner);
  return host;
}
