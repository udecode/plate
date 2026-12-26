import {
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type PluginDOMConfig,
  type TextNode,
} from '../core';
import { getFacetByName } from '../core/plugin-core';
import { isObj } from '../core/plugin-utils';
import { VALID_ALIGNS_RE, VOID_TAGS_RE } from '../core/render-spec-lite';
import {
  applyAttrs,
  canRenderPlainText,
  createLeafDomNode,
  isPlainTextLeaf,
  nativeMarks,
  resolveSchemaFrom,
} from './create-leaf';
import { domNodeKey as nodeKey } from './doc-read';
import {
  ATTR_CE,
  ATTR_FOREIGN,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WRAPPERS,
  getAttr,
  getSingleTextChild,
  hasAttr,
  WIDGET_DOM_HOOKS,
} from './dom-tree';
import { isIOSBrowser } from './platform';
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
  node: Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  el.__edBlockIdx = blockIndex;
  if (resolveKey) el.__edKey = resolveKey(node);
  el.__edNode = node as ElementNode;
  el.__edTextNode =
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0])
      ? getSingleTextChild(el)
      : undefined;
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
  patch?: BlockPatch,
  mode = 0
): EditorDomElement {
  const schema = resolveSchemaFrom(compiledSchema, editor);
  const insideRtl = Boolean(mode & 1);
  const deferKeys = Boolean(mode & 2);
  const patchOpen = patch?.open;
  const patchRefresh = Boolean(patch?.refresh);
  const resolveKey =
    getKey ??
    (isObj(editor) && '~state' in editor
      ? (node: Descendant) =>
          nodeKey(editor as unknown as Editor, node) as NodeKey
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
  const plainDom = canRenderPlainText(
    domSpec,
    plugins,
    schema,
    editor,
    readOnly
  );
  const domElementSpecs = getFacetByName<
    ReadonlyMap<string, NonNullable<PluginDOMConfig['element']>>
  >(plugins, 'platejs:domElementSpec');
  const ios = isIOSBrowser(doc);
  const build = (
    node: ElementNode,
    path: Path,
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
      kids.some((k) => !isTextNode(k) || k.text);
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
          VOID_TAGS_RE.test(hostTag) ||
          !spec.wrappers?.some(
            (w) => w.attrs?.['data-editor-spacer'] === 'true'
          ))) ||
      spec.attrs?.contentEditable === 'false';
    const alignVal =
      typeof node.align === 'string' && VALID_ALIGNS_RE.test(node.align)
        ? node.align
        : null;
    const dir =
      !inline && !isVoid && !component && !spec.attrs?.dir
        ? resolveBlockDirAttr(node, insideRtl, schema)
        : null;
    if (spec.foreignSurface) docsWithForeignAttr.add(doc);
    const writeMeta = (set: (k: string, v: string) => void, fresh: boolean) => {
      if (fresh) {
        set(component ? ATTR_WIDGET : ATTR_NODE, 'element');
        if (isVoid) set('data-editor-void', 'true');
      }
      set(ATTR_TYPE, node.type);
      if (key != null && (fresh || !deferKeys)) {
        set(ATTR_NODE_KEY, String(key));
        if (fresh && widget) set(ATTR_WIDGET_KEY, String(key));
      }
      if (spec.foreignSurface) set(ATTR_FOREIGN, spec.foreignSurface);
      if (ceFalse) set(ATTR_CE, 'false');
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
      !hasAttr(current, ATTR_WIDGET_KEY) &&
      !hasAttr(current, ATTR_WRAPPERS) &&
      hasAttr(current, 'data-editor-void') === Boolean(isVoid) &&
      (cursor = patchOpen(current, current, current, node))
    ) {
      el = current;
      container = current;
      patchAttrs(current, spec, (put) => writeMeta(put, false));
    } else {
      el = mk(figure ? 'figure' : hostTag);
      if (!component && !figure) {
        applyAttrs(el, spec, undefined, undefined, plugins);
      }
      if (component && tablePart) el.style.display = 'contents';
      writeMeta((k, v) => el.setAttribute(k, v), true);
      syncExtraAttrs(el, spec.attrs);
      container = el;
      if (
        widget &&
        !/^t(?:r|head|body|foot)$/.test(hostTag) &&
        WIDGET_DOM_HOOKS.createWidgetSlots
      ) {
        [container, portal] = WIDGET_DOM_HOOKS.createWidgetSlots(
          el,
          doc,
          hostTag,
          spec.tag,
          node,
          kids,
          phrasing,
          Boolean(isVoid),
          Boolean(bv),
          ios,
          tablePart,
          readOnly
        );
      } else if (
        (figure || spec.wrappers) &&
        WIDGET_DOM_HOOKS.buildRichContainer
      ) {
        container = WIDGET_DOM_HOOKS.buildRichContainer(
          doc,
          el,
          hostTag,
          spec,
          figure,
          plugins
        );
      }
      cursor = current && patchOpen?.(current, el, container, node);
    }
    if (
      (figure || !VOID_TAGS_RE.test(hostTag)) &&
      (!portal || !isVoid || bv || (!cursor && widgetHooks?.renderWidgetStatic))
    ) {
      const compact =
        plainDom &&
        !isVoid &&
        (widget
          ? kids.length === 1 && isTextNode(kids[0]) && isPlainTextLeaf(kids[0])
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
              (k) => isTextNode(k) && k.text && isPlainTextLeaf(k, true)
            ));
      let last = kids.length - 1;
      while (last >= 0 && isTextNode(kids[last]) && !kids[last].text) last -= 1;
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
          container !== el && getAttr(container, ATTR_WIDGET_CONTENT) === 'true'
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
