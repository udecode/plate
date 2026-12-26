import * as C from '../core';
import { isObj } from '../core/plugin-utils';
import { sanitizeTag, VALID_ALIGNS, VOID_TAGS } from '../core/render-spec';
import * as CL from './create-leaf';
import * as DT from './dom-tree';
import { isIOSBrowser, keepsIOSWidgetContents } from './platform';
import {
  patchAttrs,
  PLAIN_TAG_RE,
  resolveBlockDirAttr,
  resolveTile,
  syncExtraAttrs,
  TileFlag,
} from './render/tiles';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export { resolveTile, TileFlag };

export const docsWithForeignAttr =
  /*#__PURE__*/
  new WeakSet<Document>();

export function hydrateNewBlockElement(
  el: EditorDomElement,
  node: C.Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: C.Descendant) => C.NodeKey
): EditorDomElement {
  el.__edBlockIdx = blockIndex;
  if (resolveKey) el.__edKey = resolveKey(node);
  el.__edNode = node as C.ElementNode;
  el.__edTextNode =
    C.isElementNode(node) &&
    node.children.length === 1 &&
    C.isTextNode(node.children[0])
      ? DT.getSingleTextChild(el)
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
  take: (key: C.NodeKey) => EditorDomElement | undefined;
}

export interface BlockPatch {
  current: EditorDomElement;
  open: (
    current: EditorDomElement,
    shell: HTMLElement,
    content: HTMLElement,
    node: C.ElementNode
  ) => ChildPatch | undefined;
  refresh: boolean;
}

export function createBlockElement(
  doc: Document,
  root: C.Descendant,
  blockIndex: number | undefined,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  getKey?: (node: C.Descendant) => C.NodeKey,
  compiledSchema?: C.CompiledSchema,
  plugins?: C.CompiledPlugins,
  rootPath: C.Path = blockIndex === undefined ? [] : [blockIndex],
  readOnly = false,
  rootInline = false,
  editor?: unknown,
  patch?: BlockPatch,
  mode = 0
): EditorDomElement {
  const schema = CL.resolveSchemaFrom(compiledSchema, editor);
  const insideRtl = Boolean(mode & 1);
  const deferKeys = Boolean(mode & 2);
  const patchOpen = patch?.open;
  const patchRefresh = Boolean(patch?.refresh);
  const resolveKey =
    getKey ??
    (isObj(editor) && '~state' in editor
      ? (node: C.Descendant) =>
          C.nodeKey(editor as unknown as C.Editor, node) as C.NodeKey
      : undefined);
  const leaf = (
    node: C.TextNode,
    path: C.Path,
    sole: boolean,
    trailing: boolean,
    inline: boolean
  ) =>
    CL.createLeafDomNode(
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
  if (C.isTextNode(root)) {
    return hydrateNewBlockElement(
      leaf(root, rootPath, true, false, rootInline),
      root,
      blockIndex,
      resolveKey
    );
  }
  const mk = (t: string) => doc.createElement(t);
  const plainDom = CL.canRenderPlainText(
    domSpec,
    plugins,
    schema,
    editor,
    readOnly
  );
  const domElementSpecs = plugins?.getFacet(C.domElementSpecFacet);
  const ios = isIOSBrowser(doc);
  const build = (
    node: C.ElementNode,
    path: C.Path,
    insideInline: boolean,
    inlineElement: boolean,
    current?: EditorDomElement
  ): EditorDomElement => {
    if (current?.__edNode === node && !patchRefresh) return current;
    const [flags, hostTag, spec, tablePart] = resolveTile(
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
    const widget = flags & 4;
    const component = flags & 8;
    const isVoid = flags & 16;
    const phrasing = Boolean(flags & 3);
    const inline = inlineElement || Boolean(flags & 1);
    const kids = node.children;
    const figure =
      hostTag === 'img' &&
      !isVoid &&
      kids.some((k) => !C.isTextNode(k) || k.text);
    const key =
      deferKeys &&
      node === root &&
      !(flags & 21) &&
      !inlineElement &&
      !figure &&
      !tablePart &&
      !spec.wrappers?.length &&
      !spec.foreignSurface &&
      !node.childRoots &&
      !current
        ? undefined
        : resolveKey?.(node);
    const bv = widget && isVoid && !inline && !widgetHooks?.ensureVoidSpacer;
    const ceFalse =
      (isVoid &&
        !bv &&
        (widget ||
          inline ||
          VOID_TAGS.has(hostTag) ||
          !spec.wrappers?.some(
            (w) => w.attrs?.['data-editor-spacer'] === 'true'
          ))) ||
      spec.attrs?.contentEditable === 'false';
    const alignVal =
      typeof node.align === 'string' && VALID_ALIGNS.has(node.align)
        ? node.align
        : null;
    const dir =
      !inline && !isVoid && !component && !spec.attrs?.dir
        ? resolveBlockDirAttr(node, insideRtl, schema)
        : null;
    if (spec.foreignSurface) docsWithForeignAttr.add(doc);
    const writeMeta = (set: (k: string, v: string) => void, fresh: boolean) => {
      if (fresh) {
        set(component ? DT.ATTR_WIDGET : DT.ATTR_NODE, 'element');
        if (isVoid) set('data-editor-void', 'true');
      }
      set(DT.ATTR_TYPE, node.type);
      if (key != null && (fresh || !deferKeys)) {
        set(DT.ATTR_NODE_KEY, String(key));
        if (fresh && widget) set(DT.ATTR_WIDGET_KEY, String(key));
      }
      if (spec.foreignSurface) set(DT.ATTR_FOREIGN, spec.foreignSurface);
      if (ceFalse) set(DT.ATTR_CE, 'false');
      if (alignVal) set('data-align', alignVal);
      if (dir) set('dir', dir);
    };

    let cursor: ChildPatch | undefined;
    let el: EditorDomElement;
    let container: HTMLElement;
    let portal: HTMLElement | undefined;

    if (
      current &&
      patchOpen &&
      !widget &&
      !figure &&
      !spec.wrappers?.length &&
      current.localName === hostTag &&
      current.__edKey === key &&
      !DT.hasAttr(current, DT.ATTR_WIDGET_KEY) &&
      !DT.hasAttr(current, DT.ATTR_WRAPPERS) &&
      DT.hasAttr(current, 'data-editor-void') === Boolean(isVoid) &&
      (cursor = patchOpen(current, current, current, node))
    ) {
      el = current;
      container = current;
      patchAttrs(current, spec, (put) => writeMeta(put, false));
    } else {
      el = mk(figure ? 'figure' : hostTag);
      if (!component && !figure) CL.applyAttrs(el, spec);
      if (component && tablePart) el.style.display = 'contents';
      writeMeta((k, v) => el.setAttribute(k, v), true);
      syncExtraAttrs(el, spec.attrs);
      container = el;
      if (widget && !/^t(?:r|head|body|foot)$/.test(hostTag)) {
        const slotTag = phrasing || hostTag === 'pre' ? 'span' : 'div';
        portal = slot(
          el,
          slotTag,
          DT.ATTR_WIDGET_PORTAL,
          !bv &&
            (!ios || tablePart || keepsIOSWidgetContents(node.type, 'portal'))
        );
        if (isVoid) portal.setAttribute(DT.ATTR_CE, 'false');
        container = bv
          ? slot(el, 'div', DT.ATTR_WIDGET_CONTENT, false)
          : isVoid || !kids.length
            ? mk('div')
            : (spec.tag === 'table' || node.type === 'table') &&
                C.isElementNode(kids[0]) &&
                /^(?:t(?:r|able-?[Rr]ow|body|head|foot)|colgroup|caption)$/.test(
                  kids[0].type
                )
              ? slot(slot(el, 'table'), 'tbody', DT.ATTR_WIDGET_CONTENT)
              : slot(
                  el,
                  slotTag,
                  DT.ATTR_WIDGET_CONTENT,
                  !ios || keepsIOSWidgetContents(node.type, 'content')
                );
        if (bv) container.setAttribute('data-editor-spacer', 'true');
        if (readOnly && DT.hasAttr(container, DT.ATTR_WIDGET_CONTENT)) {
          container.setAttribute(DT.ATTR_CE, 'false');
        }
      } else if (figure) {
        const image = mk('img');
        CL.applyAttrs(image, spec);
        el.append(image, (container = mk('figcaption')));
      } else if (!VOID_TAGS.has(hostTag) && spec.wrappers) {
        for (const w of spec.wrappers) {
          const tag = sanitizeTag(w.tag);
          if (VOID_TAGS.has(tag)) continue;
          const child = mk(tag);
          CL.applyAttrs(child, w);
          syncExtraAttrs(child, w.attrs);
          container.append(child);
          container = child;
        }
        if (container !== el) {
          el.setAttribute(DT.ATTR_WRAPPERS, 'true');
          container.setAttribute('data-dom-content', 'true');
        }
      }
      cursor = current && patchOpen?.(current, el, container, node);
    }
    if (
      (figure || !VOID_TAGS.has(hostTag)) &&
      (!portal || !isVoid || bv || (!cursor && widgetHooks?.renderWidgetStatic))
    ) {
      const compact =
        plainDom &&
        !isVoid &&
        (widget
          ? kids.length === 1 &&
            C.isTextNode(kids[0]) &&
            CL.isPlainTextLeaf(kids[0])
          : !node.indent &&
            !insideInline &&
            !(flags & 1) &&
            !domSpec?.element &&
            !spec.wrappers &&
            !spec.attrs &&
            !spec.style &&
            !node.authored &&
            (/^(?:p(?:aragraph)?|h[1-6]|code_block|blockquote|li|[ou]l)$/.test(
              node.type
            ) ||
              domElementSpecs?.has(node.type)) &&
            PLAIN_TAG_RE.test(hostTag) &&
            kids.every(
              (k) => C.isTextNode(k) && k.text && CL.isPlainTextLeaf(k, true)
            ));
      let last = kids.length - 1;
      while (last >= 0 && C.isTextNode(kids[last]) && !kids[last].text) {
        last -= 1;
      }
      let bare = false;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        let part: Node;
        if (
          compact &&
          C.isTextNode(child) &&
          child.text &&
          !(i === last && child.text.endsWith('\n'))
        ) {
          part = doc.createTextNode(child.text);
          for (const [mark, tag] of CL.nativeMarks) {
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
          part = C.isTextNode(child)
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
            DT.getAttr(container, DT.ATTR_WIDGET_CONTENT) === 'true'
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
