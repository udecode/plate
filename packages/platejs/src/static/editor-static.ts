import { childrenGet, valueGet } from '../core';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  domElementSpecFacet,
  editOnlyFacet,
  injectFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import {
  extractComponentDomSpec,
  isReactComponentLike,
  sanitizeUrl,
} from '../core/render-spec';
import {
  type Descendant,
  type DocumentValue,
  isTextNode,
  type Path,
} from '../core/types';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  sanitizeTag,
  VOID_TAGS,
} from '../html/core-html';
import { readStaticPendingMediaAttributes } from './authored';
import { decorationHost } from './decorate';
import {
  collectNoteTargets,
  type EditorStaticRenderContext,
  getDecoratorForRoot,
  getNodeDecoratorForRoot,
  getReadEditorForRoot,
  renderStaticTextNode,
  resolveEditorStaticSlotsAndComponents,
  reuseMemoizedNode,
  wrapElementChildren,
} from './editor-static-context';
import {
  compilePresentationKit,
  createStaticElement,
  defaultStaticTag,
  isLiveEditor,
  isRemoteMediaElement,
  mergeAttributes,
  mergeStaticKits,
  type StaticKit,
  staticComponents,
  staticKitFromEditor,
  staticRender,
  stripEditOnlyInjects,
  toStaticReactProps,
  validateStaticDocument,
  withOverriddenFacet,
} from './kit';
import { memoFor, prefixKey, staticView } from './read-editor';
import type {
  EditorStaticProps,
  StaticReactElement,
  StaticReactNode,
} from './types';

function renderStaticDescendant(
  ctx: EditorStaticRenderContext,
  node: Descendant,
  path: Path,
  pathKey: string,
  currentRoot = ctx.rootName,
  visitedRoots: ReadonlySet<string> = new Set([ctx.rootName]),
  prefix?: object,
  tableWidths?: unknown
): StaticReactNode {
  let key = pathKey;
  const activeReadEditor = getReadEditorForRoot(ctx, currentRoot);
  const decorate = getDecoratorForRoot(ctx, currentRoot, activeReadEditor);
  const spans = decorate?.(node, path);
  if (isTextNode(node)) {
    return renderStaticTextNode(
      ctx,
      node,
      path,
      key,
      currentRoot,
      activeReadEditor,
      decorate,
      spans
    );
  }
  const el = node;
  key += `:${el.type}`;
  const externalFallback = ctx.externalTextFallback?.(el);
  if (externalFallback !== undefined) {
    return createStaticElement(
      'span',
      { 'data-editor-external-text': 'true' },
      externalFallback,
      key
    );
  }
  const comp = ctx.componentRenderers.get(el.type);
  if (
    !comp &&
    el.type === 'upload' &&
    ctx.effectiveKit?.plugins.getFacet(renderStaticFacet).has(el.type)
  ) {
    return null;
  }
  const remoteUrl = ctx.inert ? isRemoteMediaElement(el) : null;
  if (ctx.inert && !comp && remoteUrl !== null) {
    const label =
      typeof el.alt === 'string' && el.alt.length > 0 ? el.alt : remoteUrl;
    return createStaticElement(
      'span',
      {
        'data-inert-remote-media': 'true',
        'data-inert-src': remoteUrl,
        'data-node-type': el.type,
      },
      label,
      key
    );
  }

  const renderChildrenList = (
    childrenList: readonly Descendant[],
    fromIdx = 0
  ): StaticReactNode[] => {
    let prior = prefix;
    return childrenList.map((child, idx) => {
      const output = renderStaticDescendant(
        ctx,
        child,
        [...path, fromIdx + idx],
        `${key}.${fromIdx + idx}`,
        currentRoot,
        visitedRoots,
        prior,
        el.type === 'table' ? el.columnWidths : tableWidths
      );
      prior = prefixKey(child, prior);
      return output;
    });
  };

  const renderedChildren = renderChildrenList(el.children);
  const schema = ctx.effectiveKit?.schema;
  const component = ctx.effectiveKit
    ? staticComponents(ctx.effectiveKit.plugins).get(el.type)
    : undefined;
  const kitElementFn =
    ctx.effectiveKit &&
    editOnly(
      ctx.effectiveKit.plugins.getFacet(editOnlyFacet),
      el.type,
      'render'
    )
      ? undefined
      : ctx.effectiveKit?.plugins.getFacet(domElementSpecFacet).get(el.type);
  const baseSpec =
    isReactComponentLike(component) &&
    !extractComponentDomSpec(component) &&
    !ctx.presentationKit?.plugins.getFacet(domElementSpecFacet).has(el.type)
      ? { tag: 'div' }
      : kitElementFn
        ? kitElementFn(el, path)
        : defaultElementSpec(el, {
            includeEditorAttrs: ctx.includeEditorAttrs === true,
            insideInline: false,
            schema,
          });
  const injectedSpec =
    ctx.kitWithoutWrapSlots &&
    ctx.kitWithoutWrapSlots.plugins.getFacet(injectFacet).length > 0
      ? applyInjectsToSpec(
          baseSpec,
          el,
          path,
          ctx.kitWithoutWrapSlots.plugins,
          ctx.kitWithoutWrapSlots.schema,
          activeReadEditor
        )
      : baseSpec;
  const spec =
    (el.type === 'paragraph' || el.type === 'p') && (comp || kitElementFn)
      ? injectedSpec.className?.split(/\s+/).includes('editor-paragraph')
        ? injectedSpec
        : {
            ...injectedSpec,
            className: injectedSpec.className
              ? `editor-paragraph ${injectedSpec.className}`
              : 'editor-paragraph',
          }
      : injectedSpec;
  const {
    className: specClassName,
    style: specStyle,
    ...dynamicAttrs
  } = toStaticReactProps(spec.attrs, spec.className, spec.style);
  delete dynamicAttrs['data-editor-node'];
  delete dynamicAttrs['data-editor-path'];
  delete dynamicAttrs['data-editor-root'];
  delete dynamicAttrs['data-editor-selected'];
  delete dynamicAttrs['data-editor-selection-mode'];
  delete dynamicAttrs['data-node-type'];
  const isVoidEl = Boolean(schema?.isVoid(el.type));
  if (isVoidEl) delete dynamicAttrs['data-editor-void'];
  if (ctx.inert) delete dynamicAttrs['data-editor-inert-media'];
  const pendingMediaAttrs = readStaticPendingMediaAttributes(
    ctx.readEditor,
    el
  );
  if (pendingMediaAttrs || ctx.inert) {
    delete dynamicAttrs.src;
    delete dynamicAttrs.poster;
  }
  const elementAttrs: Record<string, unknown> = {
    'data-editor-node': 'element',
    'data-editor-path': path.join(','),
    'data-editor-root': currentRoot,
    ...(isVoidEl ? { 'data-editor-void': 'true' } : {}),
    'data-node-type': el.type,
    ...(specClassName !== undefined ? { className: specClassName } : {}),
    ...(ctx.inert ? { 'data-editor-inert-media': '' } : {}),
    ...pendingMediaAttrs,
    ...dynamicAttrs,
    ...(specStyle !== undefined ? { style: specStyle } : {}),
  };

  const drawingPlugins = ctx.drawingKit?.plugins;
  const drawingComponents = drawingPlugins
    ? staticComponents(drawingPlugins)
    : undefined;
  const pluginKey = drawingPlugins?.pluginKeys.has(el.type)
    ? el.type
    : drawingPlugins?.pluginOrder.find(
        (k) =>
          drawingPlugins.pluginOptions.get(k)?.type === el.type ||
          (comp && drawingComponents?.get(k) === comp)
      );
  if (drawingPlugins && pluginKey) {
    const attrs = staticRender(drawingPlugins, pluginKey).attributes;
    mergeAttributes(
      elementAttrs,
      typeof attrs === 'function'
        ? attrs({
            attributes: elementAttrs,
            editor: activeReadEditor,
            element: el,
            path,
          })
        : attrs,
      true
    );
  }
  const nodeDeco = getNodeDecoratorForRoot(
    ctx,
    currentRoot,
    activeReadEditor
  )?.(el, path);
  if (nodeDeco) {
    mergeAttributes(
      elementAttrs,
      toStaticReactProps(nodeDeco.attrs, nodeDeco.className, undefined)
    );
  }
  key += `:${Object.keys(elementAttrs).join(',')}`;
  const readsDocument =
    (drawingPlugins &&
      pluginKey &&
      staticRender(drawingPlugins, pluginKey).readsDocument) ??
    el.type === 'toc';
  const target =
    el.type === 'footnoteReference'
      ? 'footnoteDefinition'
      : 'footnoteReference';

  const namedRoots =
    el.childRoots && typeof el.childRoots === 'object'
      ? el.childRoots
      : el.contentRoots && typeof el.contentRoots === 'object'
        ? el.contentRoots
        : undefined;

  return reuseMemoizedNode(
    ctx.memo,
    node,
    [
      ...ctx.dependencies,
      currentRoot,
      key,
      prefix,
      tableWidths,
      comp,
      ...renderedChildren,
      readsDocument || namedRoots ? ctx.documentKey : undefined,
      typeof el.ref === 'string' &&
        ctx.noteTargets.has(`${currentRoot}:${target}:${el.ref}`),
      elementAttrs['data-editor-authored-groups'],
    ],
    () => {
      const children = wrapElementChildren(
        ctx,
        el,
        path,
        activeReadEditor,
        elementAttrs,
        spec,
        renderedChildren
      );
      const wrappedChildren = ctx.afterSlots.length
        ? [
            children,
            ...ctx.afterSlots.map((slot) =>
              createStaticElement(
                slot.component as (props: Record<string, unknown>) => unknown,
                { editor: activeReadEditor, element: el, path },
                undefined,
                `${key}.after.${slot.pluginKey}`
              )
            ),
          ]
        : children;
      let extraRoots: StaticReactNode[] | undefined;
      if (comp || namedRoots) {
        const renderChildRange = (range?: {
          readonly from?: number;
          readonly to?: number;
        }) => {
          if (!range || (range.from === undefined && range.to === undefined)) {
            return wrappedChildren;
          }
          const from = Math.max(0, range.from ?? 0);
          const to = Math.min(
            el.children.length - 1,
            range.to ?? el.children.length - 1
          );
          if (to < from) return null;
          return renderChildrenList(el.children.slice(from, to + 1), from);
        };
        const slots = {
          children: renderChildRange,
          externalText: ({
            fallback,
          }: {
            fallback?: (children: StaticReactNode) => StaticReactNode;
          }) => (fallback ? fallback(wrappedChildren) : wrappedChildren),
          contentBoundary: (opts?: {
            readonly children?: unknown;
            readonly mounted?: boolean;
            readonly renderPlaceholder?: () => unknown;
            readonly scope?: {
              readonly from?: number;
              readonly to?: number;
              readonly type?: 'children' | 'self';
            };
          }) => {
            if (opts?.mounted === false) {
              return typeof opts.renderPlaceholder === 'function'
                ? opts.renderPlaceholder()
                : null;
            }
            if (opts?.children !== undefined) return opts.children;
            if (opts?.scope?.type === 'children') {
              return renderChildRange({
                from: opts.scope.from,
                to: opts.scope.to,
              });
            }
            return wrappedChildren;
          },
          contentRoot: (slotName: string) => {
            if (typeof slotName !== 'string' || slotName.length === 0) {
              return null;
            }
            const elRec = el as Record<string, unknown>;
            const childRoots =
              elRec.childRoots && typeof elRec.childRoots === 'object'
                ? (elRec.childRoots as Record<string, unknown>)
                : undefined;
            const contentRoots =
              elRec.contentRoots && typeof elRec.contentRoots === 'object'
                ? (elRec.contentRoots as Record<string, unknown>)
                : undefined;
            const rootKey =
              (childRoots &&
              Object.hasOwn(childRoots, slotName) &&
              typeof childRoots[slotName] === 'string'
                ? childRoots[slotName]
                : undefined) ??
              (contentRoots &&
              Object.hasOwn(contentRoots, slotName) &&
              typeof contentRoots[slotName] === 'string'
                ? contentRoots[slotName]
                : undefined) ??
              slotName;
            if (!rootKey || visitedRoots.has(rootKey)) return null;
            const rootNodes =
              (ctx.docForRead.roots &&
              Object.hasOwn(ctx.docForRead.roots, rootKey)
                ? ctx.docForRead.roots[rootKey]
                : undefined) ??
              childrenGet(ctx.readEditor, rootKey) ??
              [];
            if (!Array.isArray(rootNodes) || rootNodes.length === 0) {
              return null;
            }
            const nextVisited = new Set(visitedRoots);
            nextVisited.add(rootKey);
            return createStaticElement(
              'div',
              { 'data-editor-content-root': rootKey },
              rootNodes.map((child, idx) =>
                renderStaticDescendant(
                  ctx,
                  child,
                  [idx],
                  `${key}.r.${rootKey}.${idx}`,
                  rootKey,
                  nextVisited
                )
              ),
              `${key}.r.${rootKey}`
            );
          },
        };
        if (comp) {
          return createStaticElement(
            comp,
            {
              attributes: elementAttrs,
              editor: activeReadEditor,
              element: el,
              path,
              slots,
            },
            wrappedChildren,
            key
          );
        }
        if (namedRoots) {
          extraRoots = Object.keys(namedRoots).map(slots.contentRoot);
        }
      }

      const tag =
        ctx.includeEditorAttrs !== false &&
        !kitElementFn &&
        (el.type === 'paragraph' || el.type === 'p')
          ? 'div'
          : sanitizeTag(spec.tag, defaultStaticTag(el));
      if (tag === 'a' && typeof el.url === 'string' && !elementAttrs.href) {
        const safeHref = sanitizeUrl(el.url);
        if (safeHref !== null) elementAttrs.href = safeHref;
      }
      if (VOID_TAGS.has(tag)) {
        return extraRoots
          ? createStaticElement(
              'div',
              elementAttrs,
              [
                createStaticElement(tag, {}, undefined, `${key}.void`),
                ...extraRoots,
              ],
              key
            )
          : createStaticElement(tag, elementAttrs, undefined, key);
      }
      return createStaticElement(
        tag,
        elementAttrs,
        extraRoots ? [wrappedChildren, ...extraRoots] : wrappedChildren,
        key
      );
    }
  );
}

/** Server-safe React component that statically renders a Plate document without DOM state. */
export function EditorStatic({
  children: _children,
  className,
  document: docProp,
  editor,
  externalTextFallback,
  fragment,
  includeEditorAttrs,
  includeStringSpan,
  inertRemoteMedia,
  kit: kitProp,
  presentation,
  readOnly: _readOnly,
  renderWidgetStatic: _renderWidgetStatic,
  resolveKey: _resolveKey,
  root,
  value,
  widgetTypes: _widgetTypes,
  ...props
}: EditorStaticProps): StaticReactElement {
  const source = fragment ?? value ?? docProp ?? editor;
  if (fragment && docProp) {
    throw new TypeError('Pass either fragment or document');
  }
  const rootName = root ?? editor?.state?.root ?? 'main';
  let nodes: readonly Descendant[] = [];
  let activeKit = kitProp ?? (editor ? staticKitFromEditor(editor) : undefined);
  let docForRead: DocumentValue = { children: [] };

  if (Array.isArray(source)) {
    nodes = source;
    docForRead = { children: source };
  } else if (isLiveEditor(source)) {
    const ed = source;
    nodes = childrenGet(ed, root);
    activeKit ??= staticKitFromEditor(ed);
    docForRead = valueGet(ed);
  } else if (source && typeof source === 'object' && 'children' in source) {
    const doc = source;
    docForRead = doc;
    nodes =
      root !== undefined && root !== 'main'
        ? doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : []
        : doc.children;
  }

  if (activeKit && (fragment || docProp)) {
    validateStaticDocument(activeKit, docForRead, Boolean(fragment));
  }
  const presentationKit = compilePresentationKit(presentation);
  const effectiveKit = stripEditOnlyInjects(
    mergeStaticKits(activeKit, presentationKit)
  );
  const drawingKit = presentation === undefined ? activeKit : presentationKit;
  const { afterSlots, componentRenderers, wrapChildrenSlots } =
    resolveEditorStaticSlotsAndComponents(
      activeKit,
      presentationKit,
      drawingKit,
      presentation,
      editor
    );

  const kitWithoutWrapSlots: StaticKit | undefined = effectiveKit
    ? (() => {
        const curSlots = effectiveKit.plugins.getFacet(slotFacet);
        if (!curSlots.has('wrapNodeChildren')) return effectiveKit;
        const filteredSlots = new Map(curSlots);
        filteredSlots.delete('wrapNodeChildren');
        return {
          ...effectiveKit,
          plugins: withOverriddenFacet(
            effectiveKit.plugins,
            slotFacet,
            filteredSlots
          ),
        };
      })()
    : undefined;

  const rootEditorSource: Editor =
    editor && !fragment && !value && !docProp
      ? editor
      : staticView(editor, docForRead, activeKit);
  const scopedEditorsByRoot = new Map<string, Editor>();
  const inert = inertRemoteMedia === true;
  const peers = Array.isArray(presentation) ? presentation : [presentation];
  const ctx: EditorStaticRenderContext = {
    afterSlots,
    componentRenderers,
    decorators: new Map(),
    nodeDecorators: new Map(),
    dependencies: [
      activeKit,
      ...peers,
      inert,
      includeStringSpan,
      externalTextFallback,
      docForRead.records,
      docForRead.meta,
    ],
    docForRead,
    documentKey: staticView(editor, docForRead, activeKit),
    drawingKit,
    editor,
    effectiveKit,
    externalTextFallback,
    includeEditorAttrs,
    includeStringSpan,
    inert,
    intervals: new Map(),
    kitWithoutWrapSlots,
    memo: editor ? memoFor(editor) : undefined,
    noteTargets: collectNoteTargets(activeKit, nodes, docForRead, rootName),
    presentation,
    presentationKit,
    readEditor: rootEditorSource,
    rootEditorSource,
    rootName,
    scopedEditorsByRoot,
    wrapChildrenSlots,
  };
  scopedEditorsByRoot.set(rootName, rootEditorSource);

  const contentAttrs: Record<string, unknown> = {
    className: drawingKit ? 'editor-editor' : undefined,
  };
  if (drawingKit) {
    for (const key of drawingKit.plugins.pluginOrder) {
      if (drawingKit.plugins.pluginOptions.get(key)?.enabled !== false) {
        mergeAttributes(
          contentAttrs,
          staticRender(drawingKit.plugins, key).contentAttributes
        );
      }
    }
  }
  mergeAttributes(contentAttrs, { ...props, className });

  let prefix: object | undefined;
  const tree = nodes.map((node, i) => {
    const rendered = renderStaticDescendant(
      ctx,
      node,
      [i],
      String(i),
      rootName,
      undefined,
      prefix
    );
    prefix = prefixKey(node, prefix);
    const blocks = ctx.intervals
      .get(rootName)
      ?.filter(
        ({ item, start, end }) =>
          item.block && start.path[0] <= i && end.path[0] >= i
      );
    if (!blocks?.length) return rendered;
    const fold = blocks.find(({ item }) => item.kind === 'replace');
    const widgets = blocks.filter(({ item }) => item.kind === 'widget');
    return [
      ...widgets
        .filter(({ item }) => (item.side ?? 1) < 0)
        .map(({ item }) => decorationHost(item)),
      fold
        ? fold.start.path[0] === i
          ? decorationHost(fold.item)
          : null
        : rendered,
      ...widgets
        .filter(({ item }) => (item.side ?? 1) >= 0)
        .map(({ item }) => decorationHost(item)),
    ];
  });

  return createStaticElement(
    'div',
    {
      ...contentAttrs,
      'data-editor': 'true',
      'data-editor-node': 'value',
      'data-editor-static': 'true',
    },
    tree
  );
}
