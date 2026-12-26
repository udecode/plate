import React, {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { jsx } from 'react/jsx-runtime';

import {
  type CompiledPlugins,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  injectFacet,
  isEditorFocused,
  isTextNode,
  NODE_VIEW_FACET_NAME,
  nodeKey as plateNodeKey,
  type Path,
  pluginElementType,
  selectionGet,
  subscribeEditorViewState,
} from '../core';
import { editOnly } from '../core/edit-only';
import { VOID_TAGS } from '../core/render-spec';
import { getTextBlockDirection } from '../core/text-direction';
import { isIOSBrowser, keepsIOSWidgetContents } from '../dom/platform';
import {
  ContentDOMSliceHost,
  ContentHole,
  invertWidgetChromeEditable,
} from './content-hole';
import { EditorElement } from './element';
import {
  applyInjectNodeProps,
  createContentRootSlot,
  createExternalTextSlot,
  isPathCoveredBySelectionInRoot,
  mergeNodeAttrs,
  NodeWrapperApplier,
  stableContentBoundarySlot,
  subscribeEmptyBlockInjects,
  voidWidgetBody,
  wrapElementContext,
} from './node-slots';
import type { CompiledNodeViewEntry } from './node-view';
import { syncWidgetVoidHostEffect } from './node-view-host-sync';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-overlay-primitives';
import {
  ADAPTED_REGISTRY_WIDGETS,
  collectNodeWrapperDescriptors,
  ContentBoundaryOwnerContext,
  isBlockElementNode,
  isValidReactComponent,
  type NodeWrapperDescriptor,
  type PlaceholderSlotConfig,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  PortalViewDispatcherContext,
  resolveNodePath,
  ViewAttributesContext,
} from './plate-view-shared';
import { type ReactRenderEntry, reactRenderFacet } from './react-facets';
import { readRenderAttrs } from './widget-map';
import { getPluginInstance, useLiveNodePath } from './widget-subscriptions';
import type { WidgetComponentProps } from './widgets';

export const getPluginRender = (
  plugins: CompiledPlugins,
  typeOrKey: string
): ReactRenderEntry | undefined =>
  plugins
    .getFacet(reactRenderFacet)
    .find((r) => r.type === typeOrKey || r.pluginKey === typeOrKey);

export function getNodeViewFacetMap(
  plugins: CompiledPlugins
): ReadonlyMap<string, CompiledNodeViewEntry<any>> | undefined {
  for (const tok of plugins.facetValues.keys()) {
    if (tok.name === NODE_VIEW_FACET_NAME) return plugins.getFacet(tok);
  }
  return undefined;
}

export function findNodeViewEntry(
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor
): CompiledNodeViewEntry<any> | undefined {
  const map = getNodeViewFacetMap(plugins);
  if (!map) return undefined;
  const direct = map.get(type);
  if (direct || !editor) return direct;
  let found: CompiledNodeViewEntry<any> | undefined;
  for (const entry of map.values()) {
    if (pluginElementType(editor, entry.type) === type) found = entry;
  }
  return found;
}

export const findNodeViewComp = (
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor,
  withoutSpec = false
): ComponentType<any> | undefined => {
  const e = findNodeViewEntry(plugins, type, editor);
  return e && isValidReactComponent(e.component) && !(withoutSpec && e.spec)
    ? e.component
    : undefined;
};

const getNodeViewMeta = (
  editor: Editor,
  node: ElementNode,
  contentDOM: HTMLElement | null,
  nativeTableHole = false
) => {
  const isVoid = editor.state.schema.isVoid(node.type);
  const isInline = editor.state.schema.isInline(node.type);
  return {
    isInline,
    isTableWidget:
      !nativeTableHole &&
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0,
    isVoid,
    watchEmptyInjects: Boolean(
      facet(editor, injectFacet).length &&
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      !node.children[0].text.length
    ),
  };
};

const DefaultPromotedElement: ComponentType<any> = ({
  attributes,
  children,
  editor,
  element,
  node,
  nodeKey,
  path,
}) => {
  const renderers = useContext(PlateViewRenderersContext);
  const el = element ?? node;
  const nodeType = el?.type as string | undefined;
  const spec =
    el && nodeType
      ? (renderers.domSpec?.element?.(el, path ?? []) ??
        (editor
          ? facet(editor, domElementSpecFacet).get(nodeType)?.(el, path ?? [])
          : undefined))
      : undefined;
  const attrStyle =
    attributes?.style && typeof attributes.style === 'object'
      ? attributes.style
      : undefined;
  if (spec?.tag && !VOID_TAGS.has(spec.tag)) {
    const specAttrs = spec.attrs
      ? Object.fromEntries(
          Object.entries(spec.attrs).filter(
            ([k, v]) => k !== 'class' && v !== undefined
          )
        )
      : undefined;
    const cls = [
      nodeType === 'paragraph' || nodeType === 'p'
        ? 'editor-paragraph'
        : undefined,
      typeof spec.attrs?.class === 'string' ? spec.attrs.class : undefined,
      spec.className,
      attributes?.className,
    ]
      .filter(Boolean)
      .join(' ');
    const style =
      (spec.style && typeof spec.style === 'object') || attrStyle
        ? {
            ...(spec.style && typeof spec.style === 'object'
              ? spec.style
              : undefined),
            ...attrStyle,
          }
        : undefined;
    const common = {
      ...specAttrs,
      ...(cls && { className: cls }),
      ...(style && { style }),
    };
    return nodeType && editor?.state?.schema?.isVoid(nodeType)
      ? createElement(
          EditorElement,
          {
            ...common,
            as: spec.tag,
            attributes,
            editor,
            element: el,
            nodeKey,
            path,
          },
          children
        )
      : createElement(
          spec.tag,
          {
            ...common,
            ...attributes,
            'data-editor-node': 'element',
            ...(nodeKey != null && { 'data-editor-node-key': String(nodeKey) }),
          },
          children
        );
  }
  const useBlock =
    !(nodeType !== undefined && editor?.state?.schema?.isInline(nodeType)) &&
    !keepsIOSWidgetContents(nodeType, 'portal') &&
    isIOSBrowser();
  return (
    <div
      {...attributes}
      data-editor-node="element"
      data-editor-node-key={nodeKey != null ? String(nodeKey) : undefined}
      style={{ ...(!useBlock && { display: 'contents' }), ...attrStyle }}
    >
      {children}
    </div>
  );
};

function renderNodeViewBody(
  TargetComponent: ComponentType<any>,
  sliceBlockChildren: boolean,
  props: WidgetComponentProps<any>,
  meta: ReturnType<typeof getNodeViewMeta>,
  path: Path,
  readPath: () => Path,
  effectiveContentDOM: HTMLElement | null,
  readOnly: boolean,
  viewAttributes: Record<string, unknown> | undefined,
  inheritedRenderers: PlateViewRenderersContextValue,
  _injectVersion: number,
  placeholderConfig: PlaceholderSlotConfig | undefined,
  nodeViewComps?: ReadonlyMap<string, ComponentType<any>>
): React.ReactElement {
  const { contentDOM, editor, node, nodeKey } = props;
  const { isInline, isTableWidget, isVoid } = meta;
  const { root } = inheritedRenderers;
  const rawContentSlot =
    isVoid && isInline
      ? null
      : createElement(ContentHole, {
          contentDOM: effectiveContentDOM,
          nodeType: node.type,
          path,
          readOnly,
          root,
        });
  const contentSlot =
    !isVoid && placeholderConfig
      ? createElement(
          PlaceholderPortalWrapper,
          {
            ...placeholderConfig,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
          },
          rawContentSlot
        )
      : rawContentSlot;
  const dir =
    !isInline && !isVoid
      ? getTextBlockDirection(node, editor.state.schema)
      : undefined;
  const baseAttrs: Record<string, unknown> = {
    ...(isInline && { 'data-editor-inline': true }),
    ...(isVoid && {
      contentEditable: false,
      suppressContentEditableWarning: true,
    }),
    ...(dir ? { dir } : {}),
    'data-editor-node': 'element',
    'data-editor-node-key': String(nodeKey),
  };
  readRenderAttrs(
    editor.state.plugins,
    node.type,
    { attributes: baseAttrs, editor, element: node, node, nodeKey, path },
    baseAttrs
  );
  mergeNodeAttrs(baseAttrs, viewAttributes);
  applyInjectNodeProps(editor, node, path, baseAttrs, readOnly);

  const applyWrappers = <T extends React.ReactElement | null>(
    wrappers: readonly NodeWrapperDescriptor[],
    prefix: string,
    slotsObj: Readonly<Record<string, unknown>>,
    inner: T
  ): T => {
    let out: React.ReactElement | null = inner;
    for (let i = wrappers.length - 1; i >= 0 && out; i -= 1) {
      out = createElement(
        NodeWrapperApplier,
        {
          attributes: baseAttrs,
          descriptor: wrappers[i],
          editor,
          key: `${prefix}-${wrappers[i].pluginKey}-${i}`,
          node,
          nodeKey,
          path,
          root,
          slots: slotsObj,
        },
        out
      );
    }
    return out as T;
  };
  const makeContentRoot = (fallback: ReactNode) =>
    createContentRootSlot(
      editor,
      node,
      inheritedRenderers,
      fallback,
      path,
      root
    );
  const childWrappers = isVoid
    ? []
    : collectNodeWrapperDescriptors(editor, 'wrapNodeChildren', readOnly);
  const wrappedContentSlot = applyWrappers(
    childWrappers,
    'wnc',
    {
      contentBoundary: stableContentBoundarySlot,
      contentRoot: makeContentRoot(contentSlot),
    },
    contentSlot
  );
  const childCount = Array.isArray(node.children) ? node.children.length : 0;
  const renderChildrenRange = (range?: {
    readonly from?: number;
    readonly to?: number;
  }): ReactNode => {
    if (
      !isTableWidget &&
      (!range || (range.from === undefined && range.to === undefined))
    ) {
      return wrappedContentSlot;
    }
    const from = range?.from ?? 0;
    const to = range?.to ?? Math.max(0, childCount - 1);
    if (to < from || !childCount) return null;
    return isTableWidget && inheritedRenderers.tableView
      ? inheritedRenderers.tableView.renderTableRowsRange(
          editor,
          node,
          path,
          root,
          readOnly,
          contentDOM,
          inheritedRenderers,
          from,
          to,
          nodeViewComps,
          (ed: Editor, type: string) =>
            findNodeViewComp(ed.state.plugins, type, ed)
        )
      : createElement(ContentDOMSliceHost, {
          childCount,
          contentDOM,
          from,
          key: `slice-${from}`,
          to,
        });
  };
  const slots = {
    children: renderChildrenRange,
    contentBoundary: stableContentBoundarySlot,
    contentRoot: makeContentRoot(wrappedContentSlot),
    externalText: createExternalTextSlot(
      editor,
      node,
      nodeKey,
      path,
      root,
      effectiveContentDOM,
      () => wrappedContentSlot
    ),
  };
  const shouldSlice =
    sliceBlockChildren &&
    !isVoid &&
    !isTableWidget &&
    contentDOM !== null &&
    !childWrappers.length &&
    childCount > 1 &&
    node.children.every((ch: Descendant) => isBlockElementNode(editor, ch));
  const renderedChildren = isTableWidget
    ? renderChildrenRange()
    : shouldSlice
      ? node.children.map((ch: Descendant, idx: number) => {
          const chKey = plateNodeKey(editor, ch, root);
          return createElement(ContentDOMSliceHost, {
            childCount,
            ...(chKey !== null && { childKey: String(chKey) }),
            contentDOM,
            from: idx,
            key: `ch-${String(chKey ?? idx)}`,
            to: idx,
          });
        })
      : wrappedContentSlot;
  const renderEntry = getPluginRender(editor.state.plugins, node.type);
  const fallback =
    readOnly &&
    editOnly(
      facet(editor, editOnlyFacet),
      renderEntry?.pluginKey ?? node.type,
      'render'
    );
  const rendered = applyWrappers(
    collectNodeWrapperDescriptors(editor, 'wrapNode', readOnly),
    'wn',
    slots,
    jsx(fallback ? DefaultPromotedElement : TargetComponent, {
      attributes: baseAttrs,
      children: fallback
        ? createElement(
            Fragment,
            null,
            renderedChildren,
            ...Object.keys(node.childRoots ?? node.contentRoots ?? {}).map(
              (name) => slots.contentRoot(name)
            )
          )
        : renderedChildren,
      editor,
      element: node,
      node,
      nodeKey,
      nodeProps: baseAttrs,
      get path() {
        return readPath();
      },
      plugin: getPluginInstance(editor, node.type),
      slots,
    })
  );
  return createElement(
    ContentBoundaryOwnerContext.Provider,
    {
      value: {
        childCount,
        contentDOM: effectiveContentDOM,
        ownerPath: path,
        renderChildrenRange,
        wrappedContentSlot,
      },
    },
    wrapElementContext(node, nodeKey, path, root, rendered)
  );
}

const NOOP_UNSUB = () => () => {};
const RET_FALSE = () => false;
const NODE_VIEW_CACHES = [
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>(),
] as const;

/** Adapts a React node view component into a keyed widget portal host component. */
export function mountNodeViewComponent<T extends ElementNode = ElementNode>(
  TargetComponent: ComponentType<any>,
  sliceBlockChildren = false,
  voidOnly = false,
  nodeViewComps?: ReadonlyMap<string, ComponentType<any>>,
  nativeTableHole = false
): ComponentType<WidgetComponentProps<T>> {
  const cache = NODE_VIEW_CACHES[voidOnly ? 2 : sliceBlockChildren ? 1 : 0];
  const isCacheable =
    !nodeViewComps &&
    !nativeTableHole &&
    (typeof TargetComponent === 'function' ||
      (typeof TargetComponent === 'object' && TargetComponent !== null));
  const cached = isCacheable ? cache.get(TargetComponent as object) : undefined;
  if (cached) return cached as ComponentType<WidgetComponentProps<T>>;

  const MountedNodeView: ComponentType<WidgetComponentProps<any>> = (props) => {
    const { contentDOM, editor, node, nodeKey } = props;
    const attrs = useContext(ViewAttributesContext);
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const { root } = inheritedRenderers;
    const [access] = useState(() => {
      let observed = false;
      return {
        isObserved: () => observed,
        observe: () => {
          observed = true;
        },
      };
    });
    const trackPath =
      !voidOnly &&
      node.children.every(isTextNode) &&
      !editor.state.schema.isVoid(node.type) &&
      node.type !== 'codeBlock';
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      root,
      undefined,
      trackPath ? access.isObserved : undefined
    );
    const focused = useSyncExternalStore(
      voidOnly
        ? (onChange) => {
            if (dispatcher) return dispatcher.subscribeFocus(onChange);
            const u1 = subscribeEditorViewState(editor, onChange);
            const u2 = editor.subscribe(onChange);
            return () => {
              u1();
              u2();
            };
          }
        : NOOP_UNSUB,
      () => (voidOnly ? Boolean(isEditorFocused(editor)) : false),
      RET_FALSE
    );
    const selected = useSyncExternalStore(
      voidOnly
        ? (onChange) =>
            dispatcher
              ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
              : editor.subscribe(onChange)
        : NOOP_UNSUB,
      () =>
        voidOnly
          ? isPathCoveredBySelectionInRoot(path, root, selectionGet(editor))
          : false,
      RET_FALSE
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (!voidOnly && contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const meta = getNodeViewMeta(editor, node, contentDOM, nativeTableHole);
    const [injectVersion, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(
      () =>
        !voidOnly && meta.watchEmptyInjects
          ? subscribeEmptyBlockInjects(
              editor,
              dispatcher,
              nodeKey,
              bumpInjectTick
            )
          : undefined,
      [dispatcher, editor, meta.watchEmptyInjects, nodeKey]
    );
    useLayoutEffect(() => {
      if (!voidOnly && !meta.isVoid && contentDOM) {
        invertWidgetChromeEditable(portalContainer, contentDOM, readOnly);
      }
      return syncWidgetVoidHostEffect(
        portalContainer,
        contentDOM,
        voidOnly ? 'void' : 'nodeView',
        meta.isInline,
        readOnly,
        meta.isVoid
      );
    }, [contentDOM, meta.isInline, meta.isVoid, portalContainer, readOnly]);
    const tableRef = useRef({ path, readOnly });
    useLayoutEffect(() => {
      tableRef.current = { path, readOnly };
    });
    useLayoutEffect(
      () =>
        inheritedRenderers.tableView?.attachTableWidgetDetachEffect(
          editor,
          contentDOM,
          !voidOnly && meta.isTableWidget,
          tableRef
        ),
      [contentDOM, editor, inheritedRenderers.tableView, meta.isTableWidget]
    );
    if (voidOnly) {
      return voidWidgetBody(
        TargetComponent,
        editor,
        node,
        nodeKey,
        path,
        root,
        meta.isInline,
        readOnly,
        focused,
        selected,
        inheritedRenderers
      );
    }
    const readPath = () => {
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Lazy path-read subscription marker owned by PortalViewDispatcher.
      access.observe();
      return plateNodeKey(editor, path, root) === nodeKey
        ? path
        : (resolveNodePath(editor, node, nodeKey, root) ?? path);
    };
    // Pass injectVersion so React Compiler invalidates on focus/composition ticks.
    return renderNodeViewBody(
      TargetComponent,
      sliceBlockChildren,
      props,
      meta,
      path,
      readPath,
      contentDOM ?? preservedContentDOM,
      readOnly,
      attrs?.get(nodeKey),
      inheritedRenderers,
      injectVersion,
      placeholderConfig,
      nodeViewComps
    );
  };
  MountedNodeView.displayName = `NodeView(${TargetComponent.displayName ?? TargetComponent.name ?? 'Component'})`;
  ADAPTED_REGISTRY_WIDGETS.add(MountedNodeView);
  if (isCacheable) cache.set(TargetComponent as object, MountedNodeView);
  return MountedNodeView as ComponentType<WidgetComponentProps<T>>;
}

export const DefaultPromotedWidget =
  /*#__PURE__*/
  mountNodeViewComponent(DefaultPromotedElement);
