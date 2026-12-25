import {
  applyInjectsToSpec,
  type CompiledPlugins,
  type CompiledSchema,
  defaultElementSpec,
  type Descendant,
  domElementSpecFacet,
  type DOMElementSpecHint,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  INLINE_CONTENT_TAGS,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey,
  type Path,
  sanitizeTag,
  type TextNode,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core';
import { editOnly } from '../core/edit-only';
import { injectedAnchors } from '../core/injected-anchor';
import { isExtraEditorAttr } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import {
  applyAttrs,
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
  hasAttr,
  withClass,
} from './dom-tree';
import { isIOSBrowser, keepsIOSWidgetContents } from './platform';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export const TileFlag = {
  Component: 8,
  Inline: 1,
  Phrasing: 2,
  Void: 16,
  Widget: 4,
} as const;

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

export const extraAttrs =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Set<string>>();

function syncExtraEditorSpecAttrs(
  el: HTMLElement,
  spec: { readonly attrs?: DOMElementSpecHint['attrs'] }
) {
  const { attrs } = spec;
  if (!attrs) return;
  let next: Set<string> | undefined;
  const set = (k: string, v: string) => {
    el.setAttribute(k, v);
    (next ??= new Set()).add(k);
  };
  const anchor = injectedAnchors.get(attrs);
  if (anchor) set('id', anchor);
  for (const [k, v] of Object.entries(attrs)) {
    const name = k.toLowerCase();
    if (v !== undefined && isExtraEditorAttr(name)) set(name, v);
  }
  if (next) extraAttrs.set(el, next);
}

/** Pre-allocates all EditorDomElement expandos in fixed order for a single V8 hidden class. */
export function initEditorDomElementSlots(
  el: EditorDomElement,
  blockIdx: number | undefined,
  key: NodeKey | undefined,
  node: Descendant | undefined
): EditorDomElement {
  el.__edBlockIdx = blockIdx;
  el.__edKey = key;
  el.__edNode = node;
  el.__edTextNode = undefined;
  if (el.__edWidgetContent === undefined) el.__edWidgetContent = null;
  return el;
}

/** Associates adopted or newly created elements with their model identity. */
export function hydrateNewBlockElement(
  el: EditorDomElement,
  node: Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  initEditorDomElementSlots(
    el,
    blockIndex,
    resolveKey ? resolveKey(node) : el.__edKey,
    node
  );
  el.__edTextNode =
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0])
      ? getSingleTextChild(el)
      : undefined;
  return el;
}

function slot(
  parent: HTMLElement,
  tag: string,
  attr?: string,
  contents = true
) {
  const el = parent.ownerDocument.createElement(tag);
  if (attr) el.setAttribute(attr, 'true');
  if (contents && tag !== 'span') el.style.display = 'contents';
  parent.append(el);
  return el;
}

export interface ChildPatch {
  finish: () => void;
  place: (child: Node, stationary?: boolean) => void;
  take: (key: NodeKey) => EditorDomElement | undefined;
}

export interface BlockPatch {
  current: EditorDomElement;
  open: (
    current: EditorDomElement,
    shell: HTMLElement,
    content: HTMLElement,
    node: ElementNode
  ) => ChildPatch | undefined;
  refresh: boolean;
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
  plugins?: CompiledPlugins,
  rootPath: Path = blockIndex === undefined ? [] : [blockIndex],
  readOnly = false,
  rootInline = false,
  editor?: unknown,
  patch?: BlockPatch
): EditorDomElement {
  const schema =
    compiledSchema ??
    (editor && typeof editor === 'object' && 'state' in editor
      ? (editor as Editor).state.schema
      : undefined);
  const resolveKey =
    getKey ??
    (editor && typeof editor === 'object' && '~state' in editor
      ? (node: Descendant) => nodeKey(editor as Editor, node) as NodeKey
      : undefined);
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
      plugins,
      trailing,
      inline,
      resolveKey,
      editor,
      readOnly,
      schema
    );
  if (isTextNode(root)) {
    return hydrateNewBlockElement(
      leaf(root, rootPath, true, false, rootInline),
      root,
      blockIndex,
      resolveKey
    );
  }
  const mk = (t: string) => doc.createElement(t);
  const plainDom = canRenderPlainText(domSpec, plugins);
  const domElementSpecs = plugins?.getFacet(domElementSpecFacet);
  const ios = isIOSBrowser(doc);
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
      plugins,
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
    const el = mk(figure ? 'figure' : hostTag);
    const key = resolveKey?.(node);
    const set = (k: string, v: string) => el.setAttribute(k, v);
    if (!component && !figure) applyAttrs(el, spec);
    if (component && tablePart) el.style.display = 'contents';
    set(component ? ATTR_WIDGET : ATTR_NODE, 'element');
    set(ATTR_TYPE, node.type);
    if (key != null) {
      set(ATTR_NODE_KEY, String(key));
      if (widget) set(ATTR_WIDGET_KEY, String(key));
    }
    if (spec.foreignSurface) set(ATTR_FOREIGN, spec.foreignSurface);
    const bv = widget && isVoid && !inline && !widgetHooks?.ensureVoidSpacer;
    if (isVoid) set('data-editor-void', 'true');
    if (
      (isVoid &&
        !bv &&
        (widget ||
          inline ||
          VOID_TAGS.has(hostTag) ||
          !spec.wrappers?.some(
            (w) => w.attrs?.['data-editor-spacer'] === 'true'
          ))) ||
      spec.attrs?.contentEditable === 'false'
    ) {
      set(ATTR_CE, 'false');
    }
    if (typeof node.align === 'string' && VALID_ALIGNS.has(node.align)) {
      set('data-align', node.align);
    }
    const dir =
      !inline && !isVoid && !component && !spec.attrs?.dir
        ? getTextBlockDirection(node, schema)
        : undefined;
    if (dir) set('dir', dir);
    syncExtraEditorSpecAttrs(el, spec);

    let container = el;
    let portal: HTMLElement | undefined;
    if (widget && !/^(tr|thead|tbody|tfoot)$/.test(hostTag)) {
      const slotTag = phrasing || hostTag === 'pre' ? 'span' : 'div';
      const keepPortalContents =
        !bv &&
        (!ios || tablePart || keepsIOSWidgetContents(node.type, 'portal'));
      const keepContentContents =
        !ios || keepsIOSWidgetContents(node.type, 'content');
      portal = slot(el, slotTag, ATTR_WIDGET_PORTAL, keepPortalContents);
      if (isVoid) portal.setAttribute(ATTR_CE, 'false');
      if (bv) {
        container = slot(el, 'div', ATTR_WIDGET_CONTENT, false);
        container.setAttribute('data-editor-spacer', 'true');
      } else if (isVoid || !kids.length) container = mk('div');
      else {
        container =
          (spec.tag === 'table' || node.type === 'table') &&
          isElementNode(kids[0]) &&
          /^(tr|tableRow|table-row|tbody|thead|tfoot|colgroup|caption)$/.test(
            kids[0].type
          )
            ? slot(slot(el, 'table'), 'tbody', ATTR_WIDGET_CONTENT)
            : slot(el, slotTag, ATTR_WIDGET_CONTENT, keepContentContents);
      }
      if (readOnly && hasAttr(container, ATTR_WIDGET_CONTENT)) {
        container.setAttribute(ATTR_CE, 'false');
      }
    } else if (figure) {
      const image = mk('img');
      applyAttrs(image, spec);
      container = mk('figcaption');
      el.append(image, container);
    } else if (!VOID_TAGS.has(hostTag) && spec.wrappers) {
      for (const wrapper of spec.wrappers) {
        const tag = sanitizeTag(wrapper.tag);
        if (VOID_TAGS.has(tag)) continue;
        const child = mk(tag);
        applyAttrs(child, wrapper);
        syncExtraEditorSpecAttrs(child, wrapper);
        container.append(child);
        container = child;
      }
      if (container !== el) {
        set(ATTR_WRAPPERS, 'true');
        container.setAttribute('data-dom-content', 'true');
      }
    }
    const cursor = current && patch?.open(current, el, container, node);
    if (
      (figure || !VOID_TAGS.has(hostTag)) &&
      (!portal || !isVoid || bv || (!cursor && widgetHooks?.renderWidgetStatic))
    ) {
      const compact =
        plainDom &&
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
              domElementSpecs?.has(node.type)) &&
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
              const wrap = mk(tag);
              wrap.append(part);
              part = wrap;
            }
          }
          if (bare && part.nodeType === 3) {
            const span = mk('span');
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
            container = container.appendChild(mk('tbody'));
          }
          container.append(part);
        }
      }
      if (
        !cursor &&
        portal &&
        widgetHooks?.renderWidgetStatic &&
        widgetHooks.applyStaticFallback
      ) {
        widgetHooks.applyStaticFallback(
          portal,
          el,
          container !== el &&
            container.getAttribute(ATTR_WIDGET_CONTENT) === 'true'
            ? container
            : null,
          node,
          Boolean(isVoid),
          readOnly,
          widgetHooks.renderWidgetStatic
        );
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
