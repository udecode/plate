import {
  applyKitInjectsToSpec,
  type CompiledKit,
  type CompiledSchema,
  CORE_INTERNAL_EDITOR_ATTRS,
  defaultElementSpec,
  type Descendant,
  type DOMElementSpecHint,
  type ElementNode,
  INLINE_CONTENT_TAGS,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type TextNode,
  SAFE_HTML_TAGS,
  sanitizeTag,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core';
import { editOnly } from '../core/edit-only';
import { injectedAnchors } from '../core/injected-anchor';
import {
  applyAttrs,
  authoredAttrs,
  canRenderPlainText,
  createLeafDomNode,
  isPlainTextLeaf,
  nativeMarks,
} from './create-leaf';
import {
  ATTR_CE,
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  ATTR_WRAPPERS,
  getSingleTextChild,
  syncAttr,
} from './dom-tree';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export enum TileFlag {
  Inline = 1,
  Phrasing = 2,
  Widget = 4,
  Component = 8,
  Void = 16,
}

export function resolveTile(
  node: ElementNode,
  path: Path,
  domSpec: DOMSpec | undefined,
  kit: CompiledKit | undefined,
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
    (readOnly && editOnly(kit?.pluginsByKey.get(type), 'render')
      ? undefined
      : kit?.domElementSpecs.get(type)?.(node, path)) ??
    defaultElementSpec(node, {
      includeEditorAttrs: true,
      insideInline,
      schema,
    });
  let spec = applyKitInjectsToSpec(base, node, path, kit, editor, readOnly);
  if (
    (type === 'paragraph' || type === 'p') &&
    !spec.className?.split(/\s+/).includes('editor-paragraph')
  ) {
    spec = {
      ...spec,
      className: spec.className
        ? `editor-paragraph ${spec.className}`
        : 'editor-paragraph',
    };
  }
  const tag = sanitizeTag(spec.tag, fallback);
  const widget =
    spec.widget ||
    (widgets?.widgetTypes?.()?.has(type) ??
      widgets?.isWidgetElement?.(node, path));
  const component = widget && (widgets?.hasWidgetComponent?.(node) ?? true);
  const tablePart = /^(tr|td|th|thead|tbody|tfoot)$/.test(tag);
  const flags =
    (inline || INLINE_CONTENT_TAGS.has(tag) ? TileFlag.Inline : 0) |
    (insideInline || /^(p|h[1-6])$/.test(tag) ? TileFlag.Phrasing : 0) |
    (widget ? TileFlag.Widget : 0) |
    (component ? TileFlag.Component : 0) |
    (spec.void || schema?.isVoid(type) ? TileFlag.Void : 0);
  const hostTag =
    widget && !tablePart && (component || VOID_TAGS.has(tag)) ? fallback : tag;
  return { flags, hostTag, spec, tablePart };
}

export const extraAttrs = new WeakMap<HTMLElement, Set<string>>();

export function syncExtraEditorSpecAttrs(
  el: HTMLElement,
  spec: DOMElementSpecHint,
  node?: ElementNode
) {
  const prev = extraAttrs.get(el);
  if (!spec.attrs && !node?.authored && !prev) return;
  let next: Set<string> | undefined;
  const set = (key: string, value: string) => {
    syncAttr(el, key, value);
    (next ??= new Set()).add(key);
  };
  const anchor = spec.attrs && injectedAnchors.get(spec.attrs);
  if (anchor) set('id', anchor);
  let authored = false;
  for (const [key, value] of Object.entries(spec.attrs ?? {})) {
    const name = key.toLowerCase();
    if (
      value !== undefined &&
      /^data-editor-[a-z0-9_:-]+$/.test(name) &&
      name !== 'data-editor-value' &&
      !CORE_INTERNAL_EDITOR_ATTRS.has(name)
    ) {
      if (name.startsWith('data-editor-authored-')) authored = true;
      set(name, value);
    }
  }
  if (!authored && node?.authored) {
    for (const [k, v] of Object.entries(authoredAttrs(node.authored))) {
      set(k, v);
    }
  }
  if (prev) {
    for (const key of prev) if (!next?.has(key)) el.removeAttribute(key);
  }
  if (next) extraAttrs.set(el, next);
  else if (prev) extraAttrs.delete(el);
}

/** Associates adopted or newly created elements with their model identity. */
export function hydrateNewBlockElement(
  el: EditorDomElement,
  node: Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  el.__edBlockIdx = blockIndex;
  el.__edNode = node;
  if (resolveKey) el.__edKey = resolveKey(node);
  el.__edTextNode =
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0])
      ? getSingleTextChild(el)
      : undefined;
  return el;
}

function slot(parent: HTMLElement, tag: string, attr?: string) {
  const el = parent.ownerDocument.createElement(tag);
  if (attr) el.setAttribute(attr, 'true');
  if (tag !== 'span') el.style.display = 'contents';
  parent.append(el);
  return el;
}

// The static widget hook returns markup. Only copy allowlisted elements and
// sanitized attributes out of the inert template, never its original nodes.
function appendStaticContent(source: Node, target: HTMLElement) {
  for (const child of source.childNodes) {
    if (child.nodeType === 3) target.append(child.textContent ?? '');
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    const tag = element.localName;
    if (
      /^(iframe|math|noembed|noframes|noscript|object|plaintext|script|style|svg|template|textarea|title|xmp)$/.test(
        tag
      )
    ) {
      continue;
    }
    let parent = target;
    if (SAFE_HTML_TAGS.has(tag)) {
      parent = target.ownerDocument.createElement(tag);
      applyAttrs(parent, {
        attrs: Object.fromEntries(
          Array.from(element.attributes, (a) => [a.name, a.value])
        ),
      });
      target.append(parent);
    }
    appendStaticContent(child, parent);
  }
}

/** Restore a widget fallback using the same inert allowlist as the initial mount. */
export function setStaticContent(portal: HTMLElement, html: string) {
  const template = portal.ownerDocument.createElement('template');
  template.innerHTML = html;
  portal.replaceChildren();
  appendStaticContent(template.content, portal);
  if (portal.hasChildNodes()) {
    portal.setAttribute('data-widget-static', 'true');
  }
}

export interface ChildPatch {
  take: (key: NodeKey) => EditorDomElement | undefined;
  place: (child: Node) => void;
  finish: () => void;
}

export interface BlockPatch {
  current: EditorDomElement;
  refresh: boolean;
  open: (
    current: EditorDomElement,
    shell: HTMLElement,
    content: HTMLElement,
    node: ElementNode
  ) => ChildPatch | undefined;
}

/** Builds an editor subtree directly in the editable's owner document. */
export function createBlockElement(
  doc: Document,
  root: Descendant,
  blockIndex: number | undefined,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getKey?: (node: Descendant) => NodeKey,
  compiledSchema?: CompiledSchema,
  kit?: CompiledKit,
  rootPath: Path = blockIndex === undefined ? [] : [blockIndex],
  readOnly = false,
  rootInline = false,
  editor?: unknown,
  patch?: BlockPatch
): EditorDomElement {
  const schema = compiledSchema ?? kit?.schema;
  const resolveKey =
    getKey ??
    (editor as { read?: { key?: (node: Descendant) => NodeKey } } | undefined)
      ?.read?.key;
  const leaf = (
    node: TextNode,
    path: Path,
    sole: boolean,
    trailing: boolean,
    inline: boolean
  ) =>
    createLeafDomNode(
      doc,
      node,
      path,
      domSpec,
      sole,
      kit,
      trailing,
      inline,
      resolveKey,
      editor,
      readOnly
    );
  if (isTextNode(root)) {
    return hydrateNewBlockElement(
      leaf(root, rootPath, true, false, rootInline),
      root,
      blockIndex,
      resolveKey
    );
  }
  const build = (
    node: ElementNode,
    path: Path,
    insideInline: boolean,
    inlineElement: boolean,
    current?: EditorDomElement
  ): EditorDomElement => {
    if (current?.__edNode === node && !patch?.refresh) return current;
    const { flags, hostTag, spec, tablePart } = resolveTile(
      node,
      path,
      domSpec,
      kit,
      schema,
      widgetHooks,
      insideInline,
      readOnly,
      editor
    );
    const widget = flags & TileFlag.Widget;
    const component = flags & TileFlag.Component;
    const isVoid = flags & TileFlag.Void;
    const phrasing = Boolean(flags & (TileFlag.Inline | TileFlag.Phrasing));
    const inline = inlineElement || Boolean(flags & TileFlag.Inline);
    const kids = node.children;
    const figure =
      hostTag === 'img' &&
      !isVoid &&
      kids.some((k) => !isTextNode(k) || k.text);
    const el = doc.createElement(figure ? 'figure' : hostTag);
    const key = resolveKey?.(node);
    if (!component && !figure) applyAttrs(el, spec);
    if (component && tablePart) el.style.display = 'contents';
    el.setAttribute(component ? ATTR_WIDGET : ATTR_NODE, 'element');
    el.setAttribute(ATTR_TYPE, node.type);
    if (key != null) {
      el.setAttribute(ATTR_NODE_KEY, String(key));
      if (widget) el.setAttribute(ATTR_WIDGET_KEY, String(key));
    }
    if (spec.foreignSurface) el.setAttribute(ATTR_FOREIGN, spec.foreignSurface);
    if (isVoid) el.setAttribute('data-editor-void', 'true');
    if (isVoid || spec.attrs?.contentEditable === 'false') {
      el.setAttribute(ATTR_CE, 'false');
    }
    if (typeof node.align === 'string' && VALID_ALIGNS.has(node.align)) {
      el.setAttribute('data-align', node.align);
    }
    syncExtraEditorSpecAttrs(el, spec, node);

    let container = el;
    let portal: HTMLElement | undefined;
    if (widget && !/^(tr|thead|tbody|tfoot)$/.test(hostTag)) {
      const slotTag = phrasing || hostTag === 'pre' ? 'span' : 'div';
      portal = slot(el, slotTag, ATTR_WIDGET_PORTAL);
      if (isVoid) portal.setAttribute(ATTR_CE, 'false');
      if (isVoid || !kids.length) container = doc.createElement('div');
      else {
        container =
          (spec.tag === 'table' || node.type === 'table') &&
          isElementNode(kids[0]) &&
          /^(tr|tableRow|table-row|tbody|thead|tfoot|colgroup|caption)$/.test(
            kids[0].type
          )
            ? slot(slot(el, 'table'), 'tbody', ATTR_WIDGET_CONTENT)
            : slot(el, slotTag, ATTR_WIDGET_CONTENT);
        if (readOnly) container.setAttribute(ATTR_CE, 'false');
      }
    } else if (figure) {
      const image = doc.createElement('img');
      applyAttrs(image, spec);
      container = doc.createElement('figcaption');
      el.append(image, container);
    } else if (!VOID_TAGS.has(hostTag) && spec.wrappers) {
      for (const wrapper of spec.wrappers) {
        const tag = sanitizeTag(wrapper.tag);
        if (VOID_TAGS.has(tag)) continue;
        const child = doc.createElement(tag);
        applyAttrs(child, wrapper);
        container.append(child);
        container = child;
      }
      if (container !== el) {
        el.setAttribute(ATTR_WRAPPERS, 'true');
        container.setAttribute('data-dom-content', 'true');
      }
    }
    const cursor = current && patch?.open(current, el, container, node);
    if (
      (figure || !VOID_TAGS.has(hostTag)) &&
      (!portal || !isVoid || (!cursor && widgetHooks?.renderWidgetStatic))
    ) {
      const compact =
        canRenderPlainText(domSpec, kit) &&
        !isVoid &&
        (widget
          ? kids.length === 1 && isTextNode(kids[0]) && isPlainTextLeaf(kids[0])
          : !node.indent &&
            !node.align &&
            !insideInline &&
            !(flags & TileFlag.Inline) &&
            !domSpec?.element &&
            !spec.wrappers &&
            !spec.attrs &&
            !spec.style &&
            !node.authored &&
            (/^(paragraph|p|h[1-6]|code_block|blockquote|li|ol|ul)$/.test(
              node.type
            ) ||
              kit?.domElementSpecs.has(node.type)) &&
            /^(p|div|h[1-6]|pre|blockquote|li|ol|ul)$/.test(hostTag) &&
            kids.every(
              (k) => isTextNode(k) && k.text && isPlainTextLeaf(k, true)
            ));
      const last = kids.findLastIndex(
        (k) => !isTextNode(k) || k.text.length > 0
      );
      let bare = false;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        let part: Node;
        if (
          compact &&
          isTextNode(child) &&
          child.text &&
          !(i === last && child.text.endsWith('\n'))
        ) {
          part = doc.createTextNode(child.text);
          for (const [mark, tag] of nativeMarks) {
            if (child[mark]) {
              const wrap = doc.createElement(tag);
              wrap.append(part);
              part = wrap;
            }
          }
          if (bare && part.nodeType === 3) {
            const span = doc.createElement('span');
            span.setAttribute('data-editor-leaf', 'true');
            span.append(part);
            part = span;
          }
        } else {
          const childPath = [...path, i];
          part = isTextNode(child)
            ? leaf(child, childPath, kids.length === 1, i === last, inline)
            : build(
                child,
                childPath,
                phrasing,
                inline,
                cursor && resolveKey
                  ? cursor.take(resolveKey(child))
                  : undefined
              );
        }
        bare = part.nodeType === 3;
        if (cursor) cursor.place(part);
        else {
          if (container.tagName === 'TABLE' && part.nodeName === 'TR') {
            container = container.appendChild(doc.createElement('tbody'));
          }
          container.append(part);
        }
      }
      if (!cursor && portal && widgetHooks?.renderWidgetStatic) {
        const html = widgetHooks.renderWidgetStatic(node, container.innerHTML);
        if (html) {
          setStaticContent(portal, html);
        }
      }
    }
    cursor?.finish();
    const result = hydrateNewBlockElement(
      cursor && current ? current : el,
      node,
      node === root ? blockIndex : undefined
    );
    result.__edKey = key;
    return result;
  };
  return build(root, rootPath, rootInline, rootInline, patch?.current);
}
