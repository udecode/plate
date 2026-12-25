import {
  childrenGet,
  domElementSpecFacet,
  injectFacet,
  nodeKey,
  renderStaticFacet,
  rootGet,
  slotFacet,
} from '../core';
import { isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../core/types';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  escapeHtmlAttr,
  type HtmlRenderSpec,
  INLINE_CONTENT_TAGS,
  renderNodeToHtml,
  sanitizeTag,
  serializeAttrs,
  VOID_TAGS,
} from '../html/core-html';
import { sanitizeHtmlFragment } from '../html/static-html';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
  renderStaticDecoratedHtml,
} from './decorate';
import { renderStaticReactNodeToHtml } from './html-nodes';
import {
  collectPresentationComponents,
  compileStaticKit,
  createStaticElement,
  escapeHtmlText,
  isLiveEditor,
  isReactHookContextError,
  staticComponents,
  STATIC_RAW_CHILDREN_MARKER,
  type StaticKit,
  staticKitFromEditor,
  stripEditOnlyInjects,
  withOverriddenFacet,
} from './kit';
import {
  collectStaticMarkRenderConfigs,
  renderStaticTextLeafElement,
} from './leaf';
import { createStaticReadEditor, scopeStaticEditorToRoot } from './read-editor';
import type { SerializeStaticOptions } from './types';

type StaticComponentRenderer = (props: Record<string, unknown>) => unknown;

type StaticSerializeContext = Readonly<{
  componentRenderers: ReadonlyMap<string, StaticComponentRenderer>;
  editorRef: Editor | undefined;
  inertRemoteMedia: boolean;
  kit: StaticKit | undefined;
  kitWithoutWrapSlots: StaticKit | undefined;
  options: SerializeStaticOptions;
  sanitizeCustomHtml: (raw: string) => string;
  source: Editor | DocumentValue | readonly Descendant[];
  staticDecorateNode: ReturnType<typeof createStaticDecorateNode>;
  staticDecorateTextLeaf: HtmlRenderSpec['decorateTextLeaf'];
  wrapChildrenSlots:
    | ReadonlyArray<{ readonly component: unknown; readonly pluginKey: string }>
    | undefined;
}>;

function resolveSerializeSource(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions
): {
  editorRef: Editor | undefined;
  kit: StaticKit | undefined;
  nodes: readonly Descendant[];
  readOnly: boolean | undefined;
  resolveKey: SerializeStaticOptions['resolveKey'];
} {
  let nodes: readonly Descendant[];
  let { kit, readOnly, resolveKey } = options;
  if (!kit && options.plugins?.length) {
    kit = compileStaticKit(
      options.plugins as ReadonlyArray<import('../core').Plugin>
    );
  }
  let editorRef: Editor | undefined = options.editor;

  if (Array.isArray(source)) {
    nodes = source;
    if (!editorRef) {
      editorRef = createStaticReadEditor({ children: source }, kit);
    }
  } else if (isLiveEditor(source)) {
    const ed = source;
    editorRef = ed;
    nodes = childrenGet(ed, options.root);
    kit ??= staticKitFromEditor(ed);
    readOnly ??= ed.state.readOnly;
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        nodeKey(ed, n, options.root) ?? (0 as unknown as NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    const normRoot =
      options.root === undefined || options.root === 'main'
        ? undefined
        : options.root;
    if (!editorRef) {
      editorRef = createStaticReadEditor(doc, kit);
    }
    nodes =
      normRoot !== undefined
        ? normRoot.length > 0 &&
          isSafeObjectKey(normRoot) &&
          doc.roots &&
          Object.hasOwn(doc.roots, normRoot)
          ? doc.roots[normRoot]
          : []
        : doc.children;
  }

  return {
    editorRef: scopeStaticEditorToRoot(editorRef, options.root),
    kit,
    nodes,
    readOnly,
    resolveKey,
  };
}

function collectComponentRenderers(
  options: SerializeStaticOptions,
  kit: StaticKit | undefined
): Map<string, StaticComponentRenderer> {
  const componentRenderers = new Map<string, StaticComponentRenderer>();
  if (options.presentation !== undefined) {
    const presentationComponents = collectPresentationComponents(
      options.presentation
    );
    for (const [elType, comp] of presentationComponents.entries()) {
      componentRenderers.set(elType, comp);
    }
  } else {
    const kitComponents = kit ? staticComponents(kit.plugins) : undefined;
    if (kitComponents && kitComponents.size > 0) {
      for (const [elType, comp] of kitComponents.entries()) {
        if (typeof comp === 'function') {
          componentRenderers.set(elType, comp as StaticComponentRenderer);
        }
      }
    }
  }
  return componentRenderers;
}

function stripWrapNodeChildrenSlot(
  staticKit: StaticKit | undefined
): StaticKit | undefined {
  if (!staticKit) return undefined;
  const curSlots = staticKit.plugins.getFacet(slotFacet);
  if (!curSlots.has('wrapNodeChildren')) return staticKit;
  const filteredSlots = new Map(curSlots);
  filteredSlots.delete('wrapNodeChildren');
  return {
    ...staticKit,
    plugins: withOverriddenFacet(staticKit.plugins, slotFacet, filteredSlots),
  };
}

function getChildRootNodes(
  editorRef: Editor | undefined,
  rootKey: string
): readonly Descendant[] {
  return (
    (editorRef
      ? (childrenGet(editorRef, rootKey) ?? rootGet(editorRef, rootKey))
      : undefined) ?? []
  );
}

function applyWrapNodeChildren(
  ctx: StaticSerializeContext,
  el: ElementNode,
  path: Path,
  childrenHtml: string
): string {
  const { editorRef, wrapChildrenSlots } = ctx;
  if (!wrapChildrenSlots || wrapChildrenSlots.length === 0 || !editorRef) {
    return childrenHtml;
  }
  let wrapped = childrenHtml;
  for (const slotEntry of wrapChildrenSlots) {
    const wrapperFn = slotEntry.component;
    if (typeof wrapperFn !== 'function') continue;
    try {
      const wrapperProps = {
        attributes: {},
        children: STATIC_RAW_CHILDREN_MARKER,
        editor: editorRef,
        element: el,
        path,
      };
      const innerFn = (wrapperFn as StaticComponentRenderer)(wrapperProps);
      if (typeof innerFn === 'function') {
        const rendered = (innerFn as StaticComponentRenderer)(wrapperProps);
        const htmlOut = renderStaticReactNodeToHtml(rendered);
        if (htmlOut.length > 0) {
          wrapped = htmlOut.replace(STATIC_RAW_CHILDREN_MARKER, () => wrapped);
        }
      }
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
    }
  }
  return wrapped;
}

function buildComponentSlots(
  ctx: StaticSerializeContext,
  el: ElementNode,
  path: Path,
  childInsideInline: boolean
) {
  const renderStaticChildRange = (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => {
    if (!range || (range.from === undefined && range.to === undefined)) {
      return STATIC_RAW_CHILDREN_MARKER;
    }
    const elChildren = Array.isArray(el.children)
      ? (el.children as readonly Descendant[])
      : [];
    const from = Math.max(0, range.from ?? 0);
    const to = Math.min(
      elChildren.length - 1,
      range.to ?? elChildren.length - 1
    );
    if (to < from) return null;
    let sliceHtml = '';
    for (let i = from; i <= to; i += 1) {
      sliceHtml += renderStaticNode(
        ctx,
        elChildren[i],
        [...path, i],
        childInsideInline
      );
    }
    return createStaticElement('div', {
      dangerouslySetInnerHTML: { __html: sliceHtml },
      style: { display: 'contents' },
    });
  };

  return {
    children: renderStaticChildRange,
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
        return renderStaticChildRange({
          from: opts.scope.from,
          to: opts.scope.to,
        });
      }
      return STATIC_RAW_CHILDREN_MARKER;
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
      if (!rootKey || rootKey === ctx.options.root) return null;
      const rootNodes = getChildRootNodes(ctx.editorRef, rootKey);
      if (!Array.isArray(rootNodes) || rootNodes.length === 0) {
        return null;
      }
      const childRootHtml = serializeToHtml(ctx.source, {
        ...ctx.options,
        editor: ctx.editorRef,
        kit: ctx.kit,
        root: rootKey,
      });
      return createStaticElement('div', {
        'data-editor-content-root': rootKey,
        dangerouslySetInnerHTML: { __html: childRootHtml },
      });
    },
  };
}

function appendChildRootsHtml(
  ctx: StaticSerializeContext,
  el: ElementNode,
  childrenHtml: string
): string {
  let result = childrenHtml;
  const elRec = el as Record<string, unknown>;
  const rawChildRoots =
    (elRec.childRoots && typeof elRec.childRoots === 'object'
      ? (elRec.childRoots as Record<string, unknown>)
      : undefined) ??
    (elRec.contentRoots && typeof elRec.contentRoots === 'object'
      ? (elRec.contentRoots as Record<string, unknown>)
      : undefined);
  if (!rawChildRoots) return result;

  for (const rootKey of Object.values(rawChildRoots)) {
    if (
      typeof rootKey !== 'string' ||
      rootKey.length === 0 ||
      rootKey === ctx.options.root
    ) {
      continue;
    }
    const rootNodes = getChildRootNodes(ctx.editorRef, rootKey);
    if (Array.isArray(rootNodes) && rootNodes.length > 0) {
      const childRootHtml = serializeToHtml(ctx.source, {
        ...ctx.options,
        editor: ctx.editorRef,
        kit: ctx.kit,
        root: rootKey,
      });
      result += `<div data-editor-content-root="${escapeHtmlAttr(rootKey)}">${childRootHtml}</div>`;
    }
  }
  return result;
}

function renderStaticNode(
  ctx: StaticSerializeContext,
  node: Descendant,
  path: Path,
  insideInline: boolean
): string {
  if (isTextNode(node)) {
    const leafEl = renderStaticTextLeafElement(
      node,
      path,
      ctx.options.root ?? 'main',
      path.join('.'),
      ctx.staticDecorateTextLeaf,
      ctx.componentRenderers,
      ctx.kit,
      ctx.editorRef,
      false,
      ctx.options.includeEditorAttrs === true
    );
    return renderStaticReactNodeToHtml(leafEl);
  }

  const el = node;
  const externalFallback = ctx.options.externalTextFallback?.(el);
  if (externalFallback !== undefined) {
    return `<pre data-external-text="true">${escapeHtmlText(externalFallback)}</pre>`;
  }

  const schema = ctx.kit?.schema;
  const kitElementFn = ctx.kit?.plugins
    .getFacet(domElementSpecFacet)
    .get(el.type);
  const baseSpec = kitElementFn
    ? kitElementFn(el, path)
    : defaultElementSpec(el, {
        includeEditorAttrs: ctx.options.includeEditorAttrs === true,
        insideInline,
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
          ctx.editorRef
        )
      : baseSpec;
  const nodeDeco = ctx.staticDecorateNode?.(el, path);
  const spec = nodeDeco
    ? {
        ...injectedSpec,
        attrs: { ...injectedSpec.attrs, ...nodeDeco.attrs },
        ...(nodeDeco.className
          ? {
              className: injectedSpec.className
                ? `${injectedSpec.className} ${nodeDeco.className}`
                : nodeDeco.className,
            }
          : {}),
      }
    : injectedSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const childInsideInline = insideInline || INLINE_CONTENT_TAGS.has(tag);

  let rawChildrenHtml = '';
  const kids = el.children;
  for (let i = 0; i < kids.length; i += 1) {
    rawChildrenHtml += renderStaticNode(
      ctx,
      kids[i],
      [...path, i],
      childInsideInline
    );
  }
  const childrenHtml = applyWrapNodeChildren(ctx, el, path, rawChildrenHtml);

  const comp = ctx.componentRenderers.get(el.type);
  if (comp) {
    try {
      const injectedAttrs: Record<string, unknown> = {
        ...spec.attrs,
        ...(spec.className ? { className: spec.className } : {}),
        ...(spec.style ? { style: spec.style } : {}),
      };
      const rendered = comp({
        attributes: injectedAttrs,
        children: STATIC_RAW_CHILDREN_MARKER,
        editor: ctx.editorRef,
        element: el,
        path,
        slots: buildComponentSlots(ctx, el, path, childInsideInline),
      });
      const htmlOut = renderStaticReactNodeToHtml(rendered);
      if (htmlOut.length > 0) {
        return htmlOut.replace(STATIC_RAW_CHILDREN_MARKER, () => childrenHtml);
      }
    } catch (error) {
      if (!isReactHookContextError(error)) throw error;
      const onHookError = (
        ctx.options as { readonly _onReactHookError?: () => void }
      )._onReactHookError;
      onHookError?.();
    }
  }

  const customStatic = ctx.kit?.plugins
    .getFacet(renderStaticFacet)
    .get(el.type);
  if (customStatic) {
    const rendered = customStatic.render(
      el,
      childrenHtml,
      customStatic.options
    );
    if (typeof rendered === 'string') {
      return ctx.sanitizeCustomHtml(rendered);
    }
  }

  const fallbackChildrenHtml = appendChildRootsHtml(ctx, el, childrenHtml);
  const attrOpts = ctx.inertRemoteMedia
    ? ({ inertRemoteMedia: true } as const)
    : undefined;
  const attrs = serializeAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    undefined,
    attrOpts
  );
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${fallbackChildrenHtml}</${tag}>`;
}

/**
 * 100% DOM-free and React-free static HTML serializer sharing the single
 * sanitized HTML renderer in Layer 0 (`html/core-html.ts`).
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  const { editorRef, kit, nodes, readOnly, resolveKey } =
    resolveSerializeSource(source, options);
  const componentRenderers = collectComponentRenderers(options, kit);
  const wrapChildrenSlots = kit?.plugins
    .getFacet(slotFacet)
    .get('wrapNodeChildren');
  const hasWrapSlots = Boolean(
    wrapChildrenSlots && wrapChildrenSlots.length > 0
  );
  const inertRemoteMedia = options.inertRemoteMedia === true;
  const sanitizeCustomHtml = inertRemoteMedia
    ? (raw: string) => sanitizeHtmlFragment(raw, { inertRemoteMedia: true })
    : sanitizeHtmlFragment;
  const staticDecorateTextLeaf = createStaticDecorateTextLeaf(editorRef, kit);
  const staticDecorateNode = createStaticDecorateNode(editorRef, kit);
  const staticKit = stripEditOnlyInjects(kit);
  const staticDomSpec: HtmlRenderSpec | undefined =
    staticDecorateTextLeaf || staticDecorateNode
      ? {
          ...(staticDecorateTextLeaf
            ? {
                decorateTextLeaf: staticDecorateTextLeaf,
                renderText: renderStaticDecoratedHtml,
              }
            : {}),
          ...(staticDecorateNode
            ? {
                element: (el, path) => {
                  const base =
                    staticKit?.plugins
                      .getFacet(domElementSpecFacet)
                      .get(el.type)?.(el, path) ??
                    defaultElementSpec(el, {
                      includeEditorAttrs: options.includeEditorAttrs === true,
                      insideInline: Boolean(
                        staticKit?.schema.isInline(el.type)
                      ),
                      schema: staticKit?.schema,
                    });
                  const nodeDeco = staticDecorateNode(el, path);
                  if (!nodeDeco) return base;
                  return {
                    ...base,
                    attrs: { ...base.attrs, ...nodeDeco.attrs },
                    ...(nodeDeco.className
                      ? {
                          className: base.className
                            ? `${base.className} ${nodeDeco.className}`
                            : nodeDeco.className,
                        }
                      : {}),
                  };
                },
              }
            : {}),
        }
      : undefined;

  const markRenderConfigs = collectStaticMarkRenderConfigs(staticKit);
  if (
    componentRenderers.size === 0 &&
    !hasWrapSlots &&
    markRenderConfigs.size === 0
  ) {
    let html = '';
    for (let i = 0; i < nodes.length; i += 1) {
      html += renderNodeToHtml(
        nodes[i],
        [i],
        {
          ...(staticDomSpec ? { domSpec: staticDomSpec } : {}),
          editor: editorRef,
          externalTextFallback: options.externalTextFallback,
          includeEditorAttrs: options.includeEditorAttrs === true,
          inertRemoteMedia,
          plugins: staticKit?.plugins,
          readOnly,
          renderWidgetStatic: options.renderWidgetStatic,
          resolveKey,
          sanitizeCustomHtml,
          schema: staticKit?.schema,
          widgetTypes: options.widgetTypes,
        },
        false,
        false
      );
    }
    return html;
  }

  const ctx: StaticSerializeContext = {
    componentRenderers,
    editorRef,
    inertRemoteMedia,
    kit,
    kitWithoutWrapSlots: stripWrapNodeChildrenSlot(staticKit),
    options,
    sanitizeCustomHtml,
    source,
    staticDecorateNode,
    staticDecorateTextLeaf,
    wrapChildrenSlots,
  };

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderStaticNode(ctx, nodes[i], [i], false);
  }
  return html;
}
