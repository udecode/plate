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
  const inline = insideInline || schema?.isInline(type);
  const fallback = inline ? 'span' : 'div';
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
    (schema?.isInline(type) || INLINE_CONTENT_TAGS.has(tag)
      ? TileFlag.Inline
      : 0) |
    (insideInline || /^(p|h[1-6])$/.test(tag) ? TileFlag.Phrasing : 0) |
    (widget ? TileFlag.Widget : 0) |
    (component ? TileFlag.Component : 0) |
    (spec.void || schema?.isVoid(type) ? TileFlag.Void : 0);
  const hostTag =
    widget && !tablePart && (component || VOID_TAGS.has(tag)) ? fallback : tag;
  return { flags, hostTag, spec, tablePart };
}

const extraAttrs = new WeakMap<HTMLElement, Set<string>>();

export function syncExtraEditorSpecAttrs(
  el: HTMLElement,
  spec: DOMElementSpecHint,
  node?: ElementNode
) {
  const prev = extraAttrs.get(el);
  if (!spec.attrs && !node?.authored && !prev) return;
  let next: Set<string> | undefined;
  const set = (key: string, value: string) => {
    if (el.getAttribute(key) !== value) el.setAttribute(key, value);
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
  if (
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    el.childNodes.length === 1 &&
    el.firstChild?.nodeType === 3
  ) {
    el.__edTextNode = el.firstChild as Text;
  }
  return el;
}

export type DOMSlot = {
  readonly container: HTMLElement;
  readonly anchor: ChildNode | null;
};

export function voidSlot(container: HTMLElement): DOMSlot {
  let anchor = container.lastElementChild;
  if (!anchor?.hasAttribute('data-editor-slot')) {
    // WebKit needs a selectable boundary beyond the non-editable decorator.
    const end = container.ownerDocument.createElement('span');
    end.setAttribute('data-editor-slot', 'end');
    end.setAttribute('aria-hidden', 'true');
    end.contentEditable = 'false';
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    container.append(end);
    anchor = end;
  }
  return { container, anchor };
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
  markLeaf?: (node: Node, path: Path, length: number) => void
): EditorDomElement {
  const schema = compiledSchema ?? kit?.schema;
  const resolveKey =
    getKey ??
    (editor as { read?: { key?: (node: Descendant) => NodeKey } } | undefined)
      ?.read?.key;
  if (isTextNode(root)) {
    const text = createLeafDomNode(
      doc,
      root,
      rootPath,
      domSpec,
      true,
      kit,
      false,
      rootInline,
      resolveKey,
      editor,
      readOnly
    );
    markLeaf?.(text, rootPath, root.text.length);
    return hydrateNewBlockElement(text, root, blockIndex, resolveKey);
  }
  const build = (
    node: ElementNode,
    path: Path,
    insideInline: boolean,
    inlineElement: boolean
  ): EditorDomElement => {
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
    if (figure || !VOID_TAGS.has(hostTag)) {
      const plain =
        !domSpec?.leaf &&
        !domSpec?.decorateTextLeaf &&
        !kit?.domLeafSpecs.length &&
        !kit?.injects.length;
      const compact =
        plain &&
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
        if (
          isTextNode(child) &&
          compact &&
          child.text &&
          !(i === last && child.text.endsWith('\n'))
        ) {
          let text: Node = doc.createTextNode(child.text);
          for (const [mark, tag] of nativeMarks) {
            if (child[mark]) {
              const wrap = doc.createElement(tag);
              wrap.append(text);
              text = wrap;
            }
          }
          if (bare && text.nodeType === 3) {
            const span = doc.createElement('span');
            span.setAttribute('data-editor-leaf', 'true');
            span.append(text);
            text = span;
          }
          bare = text.nodeType === 3;
          markLeaf?.(text, [...path, i], child.text.length);
          container.append(text);
        } else {
          const childPath = [...path, i];
          const childEl = isTextNode(child)
            ? createLeafDomNode(
                doc,
                child,
                childPath,
                domSpec,
                kids.length === 1,
                kit,
                i === last,
                inline,
                resolveKey,
                editor,
                readOnly
              )
            : build(child, childPath, phrasing, inline);
          if (container.tagName === 'TABLE' && childEl.tagName === 'TR') {
            container = container.appendChild(doc.createElement('tbody'));
          }
          if (isTextNode(child)) {
            markLeaf?.(childEl, childPath, child.text.length);
          }
          container.append(childEl);
          bare = false;
        }
      }
      if (portal && widgetHooks?.renderWidgetStatic) {
        const html = widgetHooks.renderWidgetStatic(node, container.innerHTML);
        if (html) {
          const template = doc.createElement('template');
          template.innerHTML = html;
          appendStaticContent(template.content, portal);
          if (portal.hasChildNodes()) {
            portal.setAttribute('data-widget-static', 'true');
          }
        }
      }
    }
    const result = hydrateNewBlockElement(
      el,
      node,
      node === root ? blockIndex : undefined
    );
    result.__edKey = key;
    return result;
  };
  return build(root, rootPath, rootInline, rootInline);
}
