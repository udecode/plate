import { pathCompare } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  type DOMWrapperHint,
  editOnlyFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import {
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  sanitizeTag,
  sanitizeUrl,
  VOID_TAGS,
} from '../core/render-spec';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../core/types';
import { sanitizeHtmlFragment } from '../html/engine/write';
import { readStaticPendingMediaAttributes } from './authored';
import {
  createStaticDecorateNode,
  createStaticDecorateTextLeaf,
  decorationHost,
} from './decorate';
import {
  createStaticElement,
  invokeStaticComponent,
  renderStaticElementToHtml,
} from './element-writer';
import {
  collectComponentRenderers,
  compilePresentationKit,
  createStaticReadEditor,
  emptyStaticCompilation,
  isReactHookContextError,
  isRemoteMediaElement,
  memoFor,
  mergeAttributes,
  mergeStaticKits,
  prefixKey,
  readDocRootNodes,
  readEditorNodeAt,
  resolveStaticElementSpec,
  staticComponents,
  type StaticKit,
  staticRender,
  staticView,
  stripEditOnlyInjects,
  stripWrapNodeChildrenSlot,
  toStaticReactProps,
  withDocumentRead,
} from './kit';
import { collectMarkConfigs, renderStaticLeaf } from './leaf';
import type {
  SerializeStaticOptions,
  StaticInterval,
  StaticReactNode,
} from './types';

const resolveRootKey = (el: ElementNode, slotName: string): string => {
  const rec = el as Record<string, unknown>;
  for (const f of ['childRoots', 'contentRoots'] as const) {
    const m = rec[f];
    if (
      m &&
      typeof m === 'object' &&
      Object.hasOwn(m, slotName) &&
      typeof (m as Record<string, unknown>)[slotName] === 'string'
    ) {
      return (m as Record<string, string>)[slotName];
    }
  }
  return slotName;
};

const getNamedRoots = (
  el: ElementNode
): Record<string, unknown> | undefined => {
  const rec = el as Record<string, unknown>;
  return rec.childRoots && typeof rec.childRoots === 'object'
    ? (rec.childRoots as Record<string, unknown>)
    : rec.contentRoots && typeof rec.contentRoots === 'object'
      ? (rec.contentRoots as Record<string, unknown>)
      : undefined;
};

const wrapIn = (
  wrappers: readonly DOMWrapperHint[],
  children: StaticReactNode
): StaticReactNode => {
  let out = children;
  for (const { attrs, className, style, tag } of [...wrappers].reverse()) {
    const safe = sanitizeTag(tag, 'div');
    if (!VOID_TAGS.has(safe)) {
      out = createStaticElement(
        safe,
        toStaticReactProps(attrs, className, style),
        out
      );
    }
  }
  return out;
};

const wrapBySlots = (
  slots: ReadonlyArray<{ readonly component: unknown }>,
  props: Readonly<{
    attributes: Record<string, unknown>;
    children: StaticReactNode;
    editor: Editor;
    element: ElementNode;
    path: Path;
  }>
): StaticReactNode => {
  const { editor, element, path } = props;
  let { children } = props;
  for (const { component } of slots) {
    if (typeof component !== 'function') continue;
    try {
      const given = { ...props, children };
      const inner: unknown = component(given);
      const out: unknown = typeof inner === 'function' ? inner(given) : null;
      if (out !== null && out !== undefined) {
        children = out as StaticReactNode;
        continue;
      }
    } catch {
      // Fall back to declarative domSpec when the React wrapper needs hooks.
    }
    const { domSpec } = component as { domSpec?: unknown };
    if (typeof domSpec !== 'function') continue;
    try {
      const wrappers: unknown = domSpec.call(component, {
        editor,
        element,
        path,
      });
      if (Array.isArray(wrappers)) {
        children = wrapIn(
          wrappers.filter((it) => typeof it?.tag === 'string'),
          children
        );
      }
    } catch {
      // Omit wrappers that cannot evaluate statically.
    }
  }
  return children;
};

const collectNoteTargets = (
  nodes: readonly Descendant[],
  rootName: string,
  doc: DocumentValue
): ReadonlySet<string> => {
  const targets = new Set<string>();
  const scan = (items: readonly Descendant[], name: string) => {
    for (const node of items) {
      if (!isElementNode(node)) continue;
      if (typeof node.ref === 'string') {
        targets.add(`${name}:${node.type}:${node.ref}`);
      }
      scan(node.children, name);
    }
  };
  scan(nodes, rootName);
  for (const [name, root] of Object.entries(doc.roots ?? {})) scan(root, name);
  return targets;
};

/** Builds the memoized static React element tree for `EditorStatic` and rich `renderStaticHtml`. */
export function buildStaticTree(opts: {
  readonly activeKit: StaticKit | undefined;
  readonly docForRead: DocumentValue;
  readonly editor: Editor | undefined;
  readonly emitElementEditorAttrs: boolean;
  readonly externalTextFallback?: SerializeStaticOptions['externalTextFallback'];
  readonly includeEditorAttrs?: boolean;
  readonly includeStringSpan?: boolean;
  readonly inert: boolean;
  readonly isSerializeMode?: boolean;
  readonly nodes: readonly Descendant[];
  readonly presentation: unknown;
  readonly renderWidgetStatic?: SerializeStaticOptions['renderWidgetStatic'];
  readonly rootEditorSource: Editor;
  readonly rootName: string;
}) {
  const {
    activeKit,
    docForRead,
    editor,
    emitElementEditorAttrs,
    externalTextFallback,
    includeEditorAttrs,
    includeStringSpan,
    inert,
    isSerializeMode = false,
    nodes,
    presentation,
    renderWidgetStatic,
    rootEditorSource,
    rootName,
  } = opts;
  const presentationKit = compilePresentationKit(presentation);
  const effectiveKit = stripEditOnlyInjects(
    mergeStaticKits(activeKit, presentationKit)
  );
  const drawingKit = presentation === undefined ? activeKit : presentationKit;
  const kitWithoutWrapSlots = stripWrapNodeChildrenSlot(effectiveKit);
  const drawingEditOnly = drawingKit?.plugins.getFacet(editOnlyFacet);
  const drawingSlots = drawingKit?.plugins.getFacet(slotFacet);
  const slotsFor = (name: string) =>
    drawingSlots
      ?.get(name)
      ?.filter(
        (s) =>
          !editOnly(drawingEditOnly, s.pluginKey, 'slots') &&
          (presentation === undefined || typeof s.component === 'function')
      );
  const wrapChildrenSlots = slotsFor('wrapNodeChildren') ?? [];
  const afterSlots = slotsFor('afterNodeChildren') ?? [];
  const componentRenderers = collectComponentRenderers(
    presentation,
    activeKit,
    presentationKit
  );
  const drawingComponents = drawingKit
    ? staticComponents(drawingKit.plugins)
    : undefined;
  for (const key of drawingKit?.plugins.pluginOrder ?? []) {
    if (editOnly(drawingEditOnly, key, 'render')) {
      const target = drawingComponents?.get(key);
      for (const [k, c] of componentRenderers) {
        if (c === target) componentRenderers.delete(k);
      }
    }
  }
  const markConfigs = collectMarkConfigs(drawingKit);
  const documentKey = staticView(editor, docForRead, activeKit);
  const memo = !isSerializeMode && editor ? memoFor(editor) : undefined;
  const peers = Array.isArray(presentation) ? presentation : [presentation];
  const deps = [
    activeKit,
    ...peers,
    inert,
    includeStringSpan,
    externalTextFallback,
    docForRead.records,
    docForRead.meta,
  ];
  const scopedEditors = new Map<string, Editor>([[rootName, rootEditorSource]]);
  const decorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateTextLeaf>
  >();
  const nodeDecorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateNode>
  >();
  const intervals = new Map<string, StaticInterval[]>();

  const pluginKeys = activeKit?.plugins.pluginKeys;
  const noteTargets =
    pluginKeys?.has('footnote') || pluginKeys?.has('footnoteReference')
      ? collectNoteTargets(nodes, rootName, docForRead)
      : undefined;

  const getReader = (r: string) => {
    const cached = scopedEditors.get(r);
    if (cached) return cached;
    const next = createStaticReadEditor(
      { ...docForRead, children: readDocRootNodes(docForRead, r) },
      effectiveKit,
      r
    );
    scopedEditors.set(r, next);
    return next;
  };
  const getDecor = (name: string, reader: Editor) => {
    if (!decorators.has(name)) {
      const items: StaticInterval[] = [];
      intervals.set(name, items);
      decorators.set(
        name,
        createStaticDecorateTextLeaf(
          reader,
          effectiveKit,
          presentation === undefined
            ? undefined
            : (presentationKit ?? emptyStaticCompilation()),
          items
        )
      );
    }
    return decorators.get(name);
  };
  const getNodeDecor = (name: string, reader: Editor) => {
    if (!nodeDecorators.has(name)) {
      nodeDecorators.set(
        name,
        createStaticDecorateNode(reader, effectiveKit, presentationKit)
      );
    }
    return nodeDecorators.get(name);
  };
  const reuse = (
    node: Descendant,
    nodeDeps: readonly unknown[],
    draw: () => StaticReactNode
  ): StaticReactNode => {
    if (!memo) return draw();
    const last = memo.get(node);
    if (
      last &&
      last.deps.length === nodeDeps.length &&
      nodeDeps.every((v, i) => Object.is(last.deps[i], v))
    ) {
      return last.result;
    }
    const res = draw();
    memo.set(node, { deps: nodeDeps, result: res });
    return res;
  };

  const renderNode = (
    node: Descendant,
    path: Path,
    pathKey: string,
    currentRoot = rootName,
    visited: ReadonlySet<string> = new Set([rootName]),
    prefix?: object,
    tableWidths?: unknown,
    insideInline = false
  ): StaticReactNode => {
    const activeReader = getReader(currentRoot);
    const decorate = getDecor(currentRoot, activeReader);
    const spans = decorate?.(node, path);
    if (isTextNode(node)) {
      const inline = intervals
        .get(currentRoot)
        ?.filter(
          ({ end, item, start }) =>
            !item.block &&
            pathCompare(start.path, path) <= 0 &&
            pathCompare(path, end.path) <= 0
        );
      const parent =
        !node.text.endsWith('\n') || path.length === 1
          ? undefined
          : readEditorNodeAt(activeReader, path.slice(0, -1));
      const extraBreak =
        !isSerializeMode &&
        node.text.endsWith('\n') &&
        (decorate || includeEditorAttrs !== false) &&
        parent &&
        isElementNode(parent) &&
        path.at(-1) === parent.children.length - 1;
      return reuse(
        node,
        [
          ...deps,
          pathKey,
          currentRoot,
          extraBreak,
          inline?.length ? inline : null,
          spans?.length ? JSON.stringify(spans) : null,
          node.authored ? documentKey : undefined,
        ],
        () => {
          const rendered = withDocumentRead(
            rootEditorSource === editor ? undefined : editor,
            () =>
              renderStaticLeaf({
                componentRenderers,
                decorateTextLeaf: spans ? () => spans : undefined,
                effectiveKit: drawingKit,
                includeEditorAttrs:
                  emitElementEditorAttrs || includeEditorAttrs === true,
                includeStringSpan,
                injectKit: effectiveKit,
                inline,
                key: pathKey,
                leaf: node,
                markConfigs,
                path,
                readEditor: activeReader,
                rootName: currentRoot,
              })
          );
          return extraBreak
            ? [
                rendered,
                createStaticElement(
                  'span',
                  { 'data-editor-prevent-deserialization': true },
                  '\n',
                  `${pathKey}.break`
                ),
              ]
            : rendered;
        }
      );
    }

    const el = node;
    let key = `${pathKey}:${el.type}`;
    const ext = externalTextFallback?.(el);
    if (ext !== undefined) {
      return isSerializeMode
        ? createStaticElement('pre', { 'data-external-text': 'true' }, ext, key)
        : createStaticElement(
            'span',
            { 'data-editor-external-text': 'true' },
            ext,
            key
          );
    }
    const comp = componentRenderers.get(el.type);
    if (
      !isSerializeMode &&
      !comp &&
      el.type === 'upload' &&
      effectiveKit?.plugins.getFacet(renderStaticFacet).has(el.type)
    ) {
      return null;
    }
    const remoteUrl = inert ? isRemoteMediaElement(el) : null;
    if (!isSerializeMode && inert && !comp && remoteUrl !== null) {
      return createStaticElement(
        'span',
        {
          'data-inert-remote-media': 'true',
          'data-inert-src': remoteUrl,
          'data-node-type': el.type,
        },
        typeof el.alt === 'string' && el.alt ? el.alt : remoteUrl,
        key
      );
    }

    const { kitElementFn, spec: resolvedSpec } = resolveStaticElementSpec({
      editor: activeReader,
      el,
      includeEditorAttrs,
      insideInline,
      kit: effectiveKit,
      kitWithoutWrapSlots,
      path,
      presentationKit,
      skipEditOnlyRender: !isSerializeMode,
    });
    const tagHint = sanitizeTag(
      resolvedSpec.tag,
      defaultElementSpec(el, { insideInline, schema: effectiveKit?.schema }).tag
    );
    const childInline = insideInline || INLINE_CONTENT_TAGS.has(tagHint);

    const renderList = (
      list: readonly Descendant[],
      from = 0
    ): StaticReactNode[] => {
      let prior = prefix;
      return list.map((child, idx) => {
        const out = renderNode(
          child,
          [...path, from + idx],
          `${key}.${from + idx}`,
          currentRoot,
          visited,
          prior,
          el.type === 'table' ? el.columnWidths : tableWidths,
          childInline
        );
        prior = prefixKey(child, prior);
        return out;
      });
    };
    const renderedChildren = renderList(el.children);

    const spec =
      !isSerializeMode &&
      (el.type === 'paragraph' || el.type === 'p') &&
      (comp || kitElementFn)
        ? resolvedSpec.className?.split(/\s+/).includes('editor-paragraph')
          ? resolvedSpec
          : {
              ...resolvedSpec,
              className: resolvedSpec.className
                ? `editor-paragraph ${resolvedSpec.className}`
                : 'editor-paragraph',
            }
        : resolvedSpec;

    const {
      className: specCls,
      style: specStyle,
      ...dynAttrs
    } = toStaticReactProps(spec.attrs, spec.className, spec.style);
    if (emitElementEditorAttrs) {
      for (const r of [
        'data-editor-node',
        'data-editor-path',
        'data-editor-root',
        'data-editor-selected',
        'data-editor-selection-mode',
        'data-node-type',
      ]) {
        delete dynAttrs[r];
      }
    }
    const isVoidEl = Boolean(effectiveKit?.schema.isVoid(el.type));
    if (emitElementEditorAttrs && isVoidEl) delete dynAttrs['data-editor-void'];
    if (emitElementEditorAttrs && inert) {
      delete dynAttrs['data-editor-inert-media'];
    }
    const pendingMedia = readStaticPendingMediaAttributes(rootEditorSource, el);
    if (pendingMedia || (emitElementEditorAttrs && inert)) {
      delete dynAttrs.src;
      delete dynAttrs.poster;
    }
    const elementAttrs: Record<string, unknown> = {
      ...(emitElementEditorAttrs
        ? {
            'data-editor-node': 'element',
            'data-editor-path': path.join(','),
            'data-editor-root': currentRoot,
            ...(isVoidEl ? { 'data-editor-void': 'true' } : {}),
            'data-node-type': el.type,
            ...(inert ? { 'data-editor-inert-media': '' } : {}),
          }
        : {}),
      ...(specCls !== undefined ? { className: specCls } : {}),
      ...pendingMedia,
      ...dynAttrs,
      ...(specStyle !== undefined ? { style: specStyle } : {}),
    };
    const drawingPlugins = drawingKit?.plugins;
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
              editor: activeReader,
              element: el,
              path,
            })
          : attrs,
        true
      );
    }
    const nodeDeco = getNodeDecor(currentRoot, activeReader)?.(el, path);
    if (nodeDeco) {
      mergeAttributes(
        elementAttrs,
        toStaticReactProps(nodeDeco.attrs, nodeDeco.className, undefined)
      );
    }
    key += `:${Object.keys(elementAttrs).join(',')}`;
    const readsDoc =
      (drawingPlugins &&
        pluginKey &&
        staticRender(drawingPlugins, pluginKey).readsDocument) ??
      el.type === 'toc';
    const noteTarget =
      el.type === 'footnoteReference'
        ? 'footnoteDefinition'
        : 'footnoteReference';
    const namedRoots = getNamedRoots(el);

    return reuse(
      node,
      [
        ...deps,
        currentRoot,
        key,
        prefix,
        tableWidths,
        comp,
        ...renderedChildren,
        readsDoc || namedRoots ? documentKey : undefined,
        typeof el.ref === 'string' &&
          noteTargets?.has(`${currentRoot}:${noteTarget}:${el.ref}`),
        elementAttrs['data-editor-authored-groups'],
      ],
      () => {
        const wrapped = wrapIn(
          spec.wrappers ?? [],
          wrapBySlots(wrapChildrenSlots, {
            attributes: elementAttrs,
            children: renderedChildren,
            editor: activeReader,
            element: el,
            path,
          })
        );
        const wrappedChildren = afterSlots.length
          ? [
              wrapped,
              ...afterSlots.map((slot) =>
                createStaticElement(
                  slot.component,
                  { editor: activeReader, element: el, path },
                  undefined,
                  `${key}.after.${slot.pluginKey}`
                )
              ),
            ]
          : wrapped;

        let extraRoots: StaticReactNode[] | undefined;
        if (comp || namedRoots) {
          const renderRange = (range?: { from?: number; to?: number }) => {
            if (
              !range ||
              (range.from === undefined && range.to === undefined)
            ) {
              return wrappedChildren;
            }
            const from = Math.max(0, range.from ?? 0);
            const to = Math.min(
              el.children.length - 1,
              range.to ?? el.children.length - 1
            );
            return to < from
              ? null
              : renderList(el.children.slice(from, to + 1), from);
          };
          const slots = {
            children: renderRange,
            contentBoundary: (o?: {
              children?: unknown;
              mounted?: boolean;
              renderPlaceholder?: () => unknown;
              scope?: {
                from?: number;
                to?: number;
                type?: 'children' | 'self';
              };
            }) =>
              o?.mounted === false
                ? typeof o.renderPlaceholder === 'function'
                  ? o.renderPlaceholder()
                  : null
                : o?.children !== undefined
                  ? o.children
                  : o?.scope?.type === 'children'
                    ? renderRange({ from: o.scope.from, to: o.scope.to })
                    : wrappedChildren,
            contentRoot: (slotName: string) => {
              if (typeof slotName !== 'string' || !slotName) return null;
              const rk = resolveRootKey(el, slotName);
              if (!rk || visited.has(rk)) return null;
              const rNodes = readDocRootNodes(docForRead, rk);
              if (!rNodes.length) return null;
              const nextVisited = new Set(visited);
              nextVisited.add(rk);
              return createStaticElement(
                'div',
                { 'data-editor-content-root': rk },
                rNodes.map((child, idx) =>
                  renderNode(
                    child,
                    [idx],
                    `${key}.r.${rk}.${idx}`,
                    rk,
                    nextVisited
                  )
                ),
                `${key}.r.${rk}`
              );
            },
            externalText: ({
              fallback,
            }: {
              fallback?: (c: StaticReactNode) => StaticReactNode;
            }) => (fallback ? fallback(wrappedChildren) : wrappedChildren),
          };
          if (comp) {
            const compProps = {
              attributes: elementAttrs,
              children: wrappedChildren,
              editor: activeReader,
              element: el,
              path,
              slots,
            };
            if (!isSerializeMode) {
              return createStaticElement(comp, compProps, wrappedChildren, key);
            }
            try {
              return invokeStaticComponent(comp, compProps) as StaticReactNode;
            } catch (error) {
              if (!isReactHookContextError(error)) throw error;
            }
          }
          if (namedRoots) {
            extraRoots = Object.keys(namedRoots).map(slots.contentRoot);
          }
        }

        const customStatic = effectiveKit?.plugins
          .getFacet(renderStaticFacet)
          .get(el.type);
        const customHtml =
          customStatic || renderWidgetStatic
            ? customStatic
              ? customStatic.render(
                  el,
                  renderStaticElementToHtml(wrappedChildren, {
                    inertRemoteMedia: inert,
                  }),
                  customStatic.options
                )
              : renderWidgetStatic?.(
                  el,
                  renderStaticElementToHtml(wrappedChildren, {
                    inertRemoteMedia: inert,
                  })
                )
            : undefined;
        if (typeof customHtml === 'string') {
          const safe = sanitizeHtmlFragment(customHtml, {
            inertRemoteMedia: inert,
          });
          if (!safe) return null;
          return createStaticElement(
            insideInline ? 'span' : 'div',
            {
              dangerouslySetInnerHTML: { __html: safe },
              style: { display: 'contents' },
            },
            undefined,
            key
          );
        }

        const tag =
          emitElementEditorAttrs &&
          includeEditorAttrs !== false &&
          !kitElementFn &&
          (el.type === 'paragraph' || el.type === 'p')
            ? 'div'
            : tagHint;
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
  };

  let prefix: object | undefined;
  const tree = nodes.map((node, i) => {
    const rendered = renderNode(
      node,
      [i],
      String(i),
      rootName,
      undefined,
      prefix
    );
    prefix = prefixKey(node, prefix);
    const blocks = intervals
      .get(rootName)
      ?.filter(
        ({ end, item, start }) =>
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

  return { drawingKit, tree };
}
