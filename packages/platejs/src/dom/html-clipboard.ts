import {
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  domElementSpecFacet,
  domLeafSpecFacet,
  type Editor,
  type ElementNode,
  HtmlCodecPort,
  injectFacet,
  isTextNode,
  type Path,
} from '../core';
import { BLOCK_PHRASING_TAGS, LEAF_MARK_TAGS } from '../core/dom-html-shared';
import type { DOMElementSpecHint } from '../core/facets';
import { isString } from '../core/plugin-utils';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  resolveSanitizedAttrs,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { toTrustedHtml } from './trusted-html';

export { encodeEditorFragment } from '../core/transfer-formats';

const joinCls = (a?: string, b?: string) =>
  a && b ? `${a} ${b}` : a || b || '';

function serializeAttrs(
  attrs?: Readonly<Record<string, string | undefined>>,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>
): string {
  const res = resolveSanitizedAttrs(attrs, className, style);
  let out = '';
  if (res.className) out += ` class="${escapeHtmlAttr(res.className)}"`;
  if (res.style) out += ` style="${escapeHtmlAttr(res.style)}"`;
  for (const { name, value } of res.attrs.values()) {
    out += ` ${name}="${escapeHtmlAttr(value)}"`;
  }
  return out;
}

/** The tag and attributes that an element has on the page. */
export function clipboardElementSpec(
  node: ElementNode,
  path: Path,
  plugins: CompiledPlugins | undefined,
  schema: CompiledSchema | undefined,
  insideInline = false
): DOMElementSpecHint {
  const spec =
    plugins?.getFacet(domElementSpecFacet).get(node.type)?.(node, path) ??
    defaultElementSpec(node, {
      includeEditorAttrs: false,
      insideInline,
      schema,
    });
  return plugins?.getFacet(injectFacet).length && schema
    ? applyInjectsToSpec(spec, node, path, plugins, schema)
    : spec;
}

function serializeBasicNodeHtml(
  node: Descendant,
  path: Path,
  plugins: CompiledPlugins | undefined,
  schema: CompiledSchema | undefined,
  insideInline = false
): string {
  if (isTextNode(node)) {
    let out = escapeHtmlText(node.text);
    const style: Record<string, string | number | undefined> = {};
    for (const k of ['color', 'backgroundColor']) {
      if (isString(node[k])) style[k] = node[k];
    }
    let cls = '';
    const attrs: Record<string, string | undefined> = {};
    for (const fn of plugins?.getFacet(domLeafSpecFacet) ?? []) {
      const s = fn(node, node, path);
      for (const t of s.tags ?? []) {
        const safe = sanitizeTag(isString(t) ? t : t.tag, 'span');
        if (!VOID_TAGS.has(safe)) {
          out = `<${safe}${isString(t) ? '' : serializeAttrs(t.attrs, t.className, t.style)}>${out}</${safe}>`;
        }
      }
      if (s.className) cls = joinCls(cls, s.className);
      if (s.style) Object.assign(style, s.style);
      if (s.attrs) Object.assign(attrs, s.attrs);
    }
    for (const [k, tag] of LEAF_MARK_TAGS) {
      if (node[k] != null && node[k] !== false) out = `<${tag}>${out}</${tag}>`;
    }
    const spanAttrs = serializeAttrs(
      Object.keys(attrs).length ? attrs : undefined,
      cls || undefined,
      Object.keys(style).length ? style : undefined
    );
    return spanAttrs ? `<span${spanAttrs}>${out}</span>` : out;
  }
  const spec = clipboardElementSpec(node, path, plugins, schema, insideInline);
  const tag = sanitizeTag(
    spec.tag,
    insideInline || schema?.isInline(node.type) ? 'span' : 'div'
  );
  const childInline =
    insideInline ||
    BLOCK_PHRASING_TAGS.has(tag) ||
    INLINE_CONTENT_TAGS.has(tag) ||
    schema?.isInline(node.type) === true;
  let childrenHtml = '';
  for (let i = 0; i < node.children.length; i += 1) {
    childrenHtml += serializeBasicNodeHtml(
      node.children[i],
      [...path, i],
      plugins,
      schema,
      childInline
    );
  }
  const attrs = serializeAttrs(spec.attrs, spec.className, spec.style);
  return VOID_TAGS.has(tag)
    ? `<${tag}${attrs}>`
    : `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}

export function isClipboardNode(
  doc: Document,
  target: EventTarget | null
): target is Node {
  return !!doc.defaultView && target instanceof doc.defaultView.Node;
}

export function parseClipboardHtmlDoc(
  doc: Document,
  html: string
): Document | null {
  const docCtor = doc.defaultView?.Document;
  if (typeof docCtor?.parseHTMLUnsafe === 'function') {
    return docCtor.parseHTMLUnsafe(toTrustedHtml(html, doc.defaultView));
  }
  const inertDoc = doc.implementation?.createHTMLDocument?.('');
  if (!inertDoc) return null;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  inertDoc.body.innerHTML = toTrustedHtml(
    bodyMatch ? bodyMatch[1] : html.replace(/<meta\b[^>]*>/gi, ''),
    doc.defaultView
  );
  return inertDoc;
}

/**
 * Serializes clipboard slice nodes into standalone HTML using registered plugin HTML encoders
 * (when loaded) or core spec HTML serialization without pulling `platejs/html` into `dom`.
 */
export function serializeClipboardSliceHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = []
): string {
  const codec = !basePath.length && editor.getPort(HtmlCodecPort);
  if (codec) {
    try {
      return codec.serialize(nodes).replaceAll('\uFEFF', '');
    } catch {
      // Fall back to basic spec HTML when a strict export codec requires an explicit authored projection.
    }
  }
  return nodes
    .map((node, i) =>
      serializeBasicNodeHtml(
        node,
        [...basePath, i],
        editor.state.plugins,
        editor.state.schema
      ).replaceAll('\uFEFF', '')
    )
    .join('');
}

const OPENING_HTML_TAG_RE = /<([a-z][a-z0-9-]*)(\s[^>]*?)?(\s*\/?)>/i;

/**
 * Attaches `data-editor-fragment` metadata to clipboard HTML so browsers preserve it across
 * OS clipboard round-trips (using an inner `<span>` for inline fragments and first element for blocks).
 */
export function attachFragmentMetadataToHtml(
  html: string,
  encoded: string,
  formatKey = 'x-editor-fragment',
  inlineFragment = false
): string {
  const escapedEncoded = escapeHtmlAttr(encoded);
  const escapedFormat = escapeHtmlAttr(formatKey);
  const attrs = ` data-editor-fragment="${escapedEncoded}" data-editor-fragment-format="${escapedFormat}"`;
  if (inlineFragment) {
    return `<span${attrs}>${html}</span>`;
  }
  const match = OPENING_HTML_TAG_RE.exec(html);
  if (!match) {
    return `<span${attrs}>${html}</span>`;
  }
  const fullTag = match[0];
  const insertAt = fullTag.endsWith('/>')
    ? fullTag.length - 2
    : fullTag.length - 1;
  const marked = `${fullTag.slice(0, insertAt)}${attrs}${fullTag.slice(insertAt)}`;
  return `${html.slice(0, match.index)}${marked}${html.slice(match.index + fullTag.length)}`;
}
