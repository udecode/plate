import {
  type DocumentJSON,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  nodeWrapperFacet,
  renderStaticFacet,
  span,
} from '../core';
import {
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  sanitizeTag,
  sanitizeUrl,
  VOID_TAGS,
} from '../html/engine/spec';
import { sanitizeHtmlFragment } from '../html/engine/write';
import { readStaticPendingMediaAttributes } from './authored';
import {
  collectStaticIntervals,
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
  StaticPath,
  StaticReactNode,
} from './types';

type Descendant = NodeJSON;
type DocumentValue = DocumentJSON;
type Path = StaticPath;

const pathCompare = (a: Path, b: Path): number => {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
};

const resolveStaticNodeKey = (
  reader: Editor,
  path: Path,
  root: string
): NodeKey | undefined => {
  const rootArg = root === 'main' ? undefined : root;
  const pt = reader.state.doc.point(path, 0, rootArg);
  if (!pt) return undefined;
  let match: NodeKey | undefined;
  for (const [nodeKey, at] of reader.state.doc.nodes({
    anchor: pt,
    focus: {
      assoc: -1,
      pos: pt.pos + 1,
      ...(pt.root ? { root: pt.root } : {}),
    },
  })) {
    if (at.pos === pt.pos) match = nodeKey;
  }
  return match;
};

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

const FRAGMENT_TYPE = Symbol.for('react.fragment');

function StaticNamedRootHost(props: {
  readonly comp: (p: unknown) => StaticReactNode;
  readonly compProps: unknown;
  readonly consumedRoots: Set<string>;
  readonly namedRootNames: readonly string[];
  readonly renderRoot: (name: string) => StaticReactNode;
}): StaticReactNode {
  props.consumedRoots.clear();
  const out = props.comp(props.compProps);
  const extra = props.namedRootNames
    .filter((name) => !props.consumedRoots.has(name))
    .map(props.renderRoot)
    .filter((item) => item != null);
  return extra.length > 0
    ? createStaticElement(FRAGMENT_TYPE, {}, [
        createStaticElement(FRAGMENT_TYPE, {}, out, 'main'),
        ...extra,
      ])
    : out;
}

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
  const componentRenderers = collectComponentRenderers(
    presentation,
    activeKit,
    presentationKit
  );
  const drawingComponents = drawingKit
    ? staticComponents(drawingKit.plugins)
    : undefined;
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
  const nodeKeysByRoot = new Map<string, Map<NodeJSON, NodeKey>>();
  const getNodeKeys = (name: string, reader: Editor) => {
    let map = nodeKeysByRoot.get(name);
    if (map) return map;
    map = new Map<NodeJSON, NodeKey>();
    const rootNodes =
      name === rootName ? nodes : readDocRootNodes(docForRead, name);
    const flatEls: ElementNode[] = [];
    const collectEls = (list: readonly Descendant[]) => {
      for (const item of list) {
        if (!isElementNode(item)) continue;
        flatEls.push(item);
        collectEls(item.children);
      }
    };
    collectEls(rootNodes);
    const docRoot = name === 'main' ? undefined : name;
    const size = reader.doc.size(docRoot);
    let idx = 0;
    if (size > 0) {
      for (const [k, , n] of reader.doc.nodes(span(0, size, docRoot))) {
        if (!isElementNode(n)) continue;
        const target = flatEls[idx];
        idx += 1;
        if (target) map.set(target, k);
      }
    }
    nodeKeysByRoot.set(name, map);
    return map;
  };
  const wrappers = effectiveKit?.plugins.getFacet(nodeWrapperFacet) ?? [];
  const wrapStaticElement = (
    rendered: StaticReactNode,
    el: ElementNode,
    activeReader: Editor,
    currentRoot: string,
    elementAttrs: Record<string, unknown>,
    key: string
  ): StaticReactNode => {
    if (!wrappers.length || rendered === null) return rendered;
    const nodeKey =
      getNodeKeys(currentRoot, activeReader).get(el) ?? (key as NodeKey);
    let out: StaticReactNode = rendered;
    for (const entry of wrappers) {
      if (entry.targets && !entry.targets.includes(el.type)) continue;
      const Wrapper = entry.wrap({
        attributes: elementAttrs,
        children: out,
        editor: activeReader,
        element: el,
        nodeKey,
      });
      if (!Wrapper) continue;
      const wrapProps: Record<string, unknown> = {
        attributes: elementAttrs,
        children: out,
        editor: activeReader,
        element: el,
        nodeKey,
      };
      out = isSerializeMode
        ? (invokeStaticComponent(Wrapper, wrapProps) as StaticReactNode)
        : createStaticElement(
            Wrapper,
            wrapProps,
            out === null ? undefined : out,
            `${key}.w`
          );
    }
    return out;
  };
  const decorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateTextLeaf>
  >();
  const nodeDecorators = new Map<
    string,
    ReturnType<typeof createStaticDecorateNode>
  >();
  const intervals = new Map<string, StaticInterval[]>();

  const pluginKeys = activeKit?.plugins.keys;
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
      const collected = collectStaticIntervals(reader, effectiveKit, name);
      intervals.set(name, collected.get(name) ?? []);
      decorators.set(
        name,
        createStaticDecorateTextLeaf(
          reader,
          effectiveKit,
          presentation === undefined
            ? undefined
            : (presentationKit ?? emptyStaticCompilation()),
          name
        )
      );
    }
    return decorators.get(name);
  };
  const getNodeDecor = (name: string, reader: Editor) => {
    if (!nodeDecorators.has(name)) {
      nodeDecorators.set(
        name,
        createStaticDecorateNode(reader, effectiveKit, presentationKit, name)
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
                  includeEditorAttrs === undefined
                    ? emitElementEditorAttrs
                    : includeEditorAttrs,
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

    const { hasElementRenderer, spec: resolvedSpec } = resolveStaticElementSpec(
      {
        editor: activeReader,
        el,
        includeEditorAttrs,
        insideInline,
        kit: effectiveKit,
        kitWithoutWrapSlots,
        path,
        presentationKit,
        skipEditOnlyRender: !isSerializeMode,
      }
    );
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

    const resolvedCls = resolvedSpec.attrs?.class;
    const spec =
      !isSerializeMode &&
      (el.type === 'paragraph' || el.type === 'p') &&
      (comp || hasElementRenderer)
        ? resolvedCls?.split(/\s+/).includes('editor-paragraph')
          ? resolvedSpec
          : {
              ...resolvedSpec,
              attrs: {
                ...resolvedSpec.attrs,
                class: resolvedCls
                  ? `editor-paragraph ${resolvedCls}`
                  : 'editor-paragraph',
              },
            }
        : resolvedSpec;

    const {
      className: specCls,
      style: specStyle,
      ...dynAttrs
    } = toStaticReactProps(spec.attrs, undefined, undefined);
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
    const isVoidEl = Boolean(effectiveKit?.schema.nodes.get(el.type)?.void);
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
    const pluginKey = drawingPlugins?.keys.has(el.type)
      ? el.type
      : [...(drawingPlugins?.keys ?? [])].find(
          (k) =>
            drawingPlugins?.options.get(k)?.type === el.type ||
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
        const wrappedChildren: StaticReactNode = renderedChildren;

        const renderBase = (): StaticReactNode => {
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
            const consumedRoots = new Set<string>();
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
                consumedRoots.add(slotName);
                const rk = resolveRootKey(el, slotName);
                if (!rk || visited.has(rk)) return null;
                consumedRoots.add(rk);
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
              const nodeKey = resolveStaticNodeKey(
                activeReader,
                path,
                currentRoot
              );
              const compProps = {
                attributes: elementAttrs,
                children: wrappedChildren,
                editor: activeReader,
                element: el,
                ...(nodeKey ? { nodeKey } : {}),
                path,
                slots,
              };
              const namedRootNames = namedRoots ? Object.keys(namedRoots) : [];
              if (!isSerializeMode) {
                if (namedRootNames.length > 0) {
                  return createStaticElement(
                    StaticNamedRootHost,
                    {
                      comp,
                      compProps,
                      consumedRoots,
                      namedRootNames,
                      renderRoot: slots.contentRoot,
                    },
                    undefined,
                    key
                  );
                }
                return createStaticElement(
                  comp,
                  compProps,
                  wrappedChildren,
                  key
                );
              }
              try {
                const out = invokeStaticComponent(
                  comp,
                  compProps
                ) as StaticReactNode;
                if (namedRootNames.length > 0) {
                  const extra = namedRootNames
                    .filter((name) => !consumedRoots.has(name))
                    .map(slots.contentRoot)
                    .filter((item) => item != null);
                  if (extra.length > 0) {
                    return createStaticElement(
                      FRAGMENT_TYPE,
                      {},
                      [out, ...extra],
                      key
                    );
                  }
                }
                return out;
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
            !hasElementRenderer &&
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
        };
        return wrapStaticElement(
          renderBase(),
          el,
          activeReader,
          currentRoot,
          elementAttrs,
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
