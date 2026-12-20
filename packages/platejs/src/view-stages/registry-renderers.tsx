import React, {
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';

import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  type Range,
  pathCompare,
  pathEquals,
  subscribeEditorViewState,
  type Selection,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import type {
  ExternalTextAdapter,
  ExternalTextOptions,
} from '../react/external-text-host';
import {
  type ContentRootSlotOptions,
  isBlockElementNode,
  isInjectEntryDisabledInReadOnly,
  isNativeTextControlElement,
  isSetContentRootSlot,
  isValidReactComponent,
  LazyExternalTextBridgeContext,
  matchesInjectTargetPlugin,
  type NodeWrapperDescriptor,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
} from '../react/plate-view-shared';
import { wrapElementContext } from '../react/widget-host';
import {
  getPluginInstance,
  useLiveNodePath,
  isSelectionInTargetRoot,
} from '../react/widget-subscriptions';
import type { WidgetComponentProps } from '../react/widgets';
import {
  ContentDOMHost,
  StableNodeWrapperProxy,
  getTableChildContainer,
  isSliceableElement,
  ContentDOMSliceHost,
} from './registry-content';
import { syncWidgetVoidHostEffect } from './registry-host';

export function createContentRootSlot(
  editor: Editor,
  node: ElementNode,
  inheritedRenderers: PlateViewRenderersContextValue,
  fallbackSlot: React.ReactNode,
  ownerPath?: Path,
  ownerRoot?: string
) {
  return (slotName?: string, rootOpts?: ContentRootSlotOptions) => {
    if (!slotName) return fallbackSlot;
    const nodeRec = node as Record<string, unknown>;
    const readMap = (field: 'childRoots' | 'contentRoots') => {
      const m = nodeRec[field] as Record<string, unknown> | undefined;
      return isObj(m) && Object.hasOwn(m, slotName) && isString(m[slotName])
        ? m[slotName]
        : undefined;
    };
    const rootKey =
      readMap('childRoots') ??
      readMap('contentRoots') ??
      (slotName === 'default' && isString(nodeRec.childRoot)
        ? nodeRec.childRoot
        : undefined) ??
      slotName;
    const attrs: Record<string, string | undefined> = {
      'data-editor-owner-root': ownerRoot ?? 'main',
      'data-editor-owner-slot': slotName,
      ...(rootOpts?.ariaLabel ? { 'aria-label': rootOpts.ariaLabel } : {}),
      ...(rootOpts?.id ? { id: rootOpts.id } : {}),
      ...(isSetContentRootSlot(editor, node.type, slotName)
        ? { 'data-editor-root-structure': 'set' }
        : {}),
      ...(ownerPath ? { 'data-editor-owner-path': ownerPath.join(',') } : {}),
    };
    const { PlateViewComponent } = inheritedRenderers;
    const RootSlot =
      rootOpts?.rootComponent ?? inheritedRenderers.rootComponent;
    const props = {
      attrs,
      editor,
      inheritedRenderers,
      key: `slot-${slotName}`,
      ownerPath,
      ownerRoot,
      rootKey,
      rootOpts,
      slotName,
    };
    return PlateViewComponent && RootSlot
      ? createElement(RootSlot, {
          ...props,
          PlateViewComponent,
        })
      : null;
  };
}

function isPathCoveredBySelectionInRoot(
  path: Path,
  root: string | undefined,
  sel: Selection | null
): boolean {
  if (!isSelectionInTargetRoot(sel, root)) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  const covers = ({ anchor, focus }: Range) => {
    const cmp = pathCompare(anchor.path, focus.path);
    const startPath = cmp <= 0 ? anchor.path : focus.path;
    const endPath = cmp <= 0 ? focus.path : anchor.path;
    return (
      pathCompare(startPath.slice(0, path.length), path) <= 0 &&
      pathCompare(path, endPath.slice(0, path.length)) <= 0
    );
  };
  return sel.kind === 'text'
    ? covers(sel)
    : sel.kind === 'multi-range' && sel.ranges.some(covers);
}

function renderVoidWidgetBody(
  renderVoid: (props: any) => React.ReactNode,
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  inline: boolean,
  readOnly: boolean,
  focused: boolean,
  selected: boolean,
  inheritedRenderers: PlateViewRenderersContextValue
): React.ReactElement | null {
  const attributes: Record<string, unknown> = {
    contentEditable: false,
    ...(inline
      ? { 'data-editor-inline': true }
      : {
          draggable: !readOnly,
          onPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => {
            if (readOnly || inline) return;
            const { target } = event;
            const pressInEditable =
              target instanceof HTMLElement &&
              (isNativeTextControlElement(target) || target.isContentEditable);
            event.currentTarget.style.setProperty(
              '-webkit-user-drag',
              pressInEditable ? 'none' : ''
            );
          },
        }),
    'data-node-key': String(nodeKey),
    'data-node-type': node.type,
    suppressContentEditableWarning: true,
  };
  const rendered = renderVoid({
    attributes,
    children: null,
    editor,
    element: node,
    focused,
    path,
    selected,
    slots: {
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        null,
        path,
        root
      ),
    },
  });
  if (rendered === null || rendered === undefined) return null;
  const rp = React.isValidElement(rendered)
    ? (rendered.props as Record<string, unknown> | null)
    : null;
  const hasVoidAttr = Boolean(
    rp &&
    (rp['data-editor-void'] === 'true' ||
      rp['data-node-key'] === String(nodeKey))
  );
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    hasVoidAttr
      ? rendered
      : createElement(inline ? 'span' : 'div', attributes, rendered)
  );
}

export function adaptVoidComponent(
  renderVoid: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return ({ contentDOM, editor, node, nodeKey }) => {
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const path = useLiveNodePath(editor, dispatcher, node, nodeKey, root);
    const inline = editor.kit.schema.isInline(node.type);

    const focused = useSyncExternalStore(
      (onChange) => {
        if (dispatcher) return dispatcher.subscribeFocus(onChange);
        const u1 = subscribeEditorViewState(editor, onChange);
        const u2 = editor.subscribe(onChange);
        return () => {
          u1();
          u2();
        };
      },
      () => Boolean(editor.api?.dom?.isFocused?.()),
      () => false
    );
    const selected = useSyncExternalStore(
      (onChange) =>
        dispatcher
          ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
          : editor.subscribe(onChange),
      () => isPathCoveredBySelectionInRoot(path, root, editor.read.selection()),
      () => false
    );

    useLayoutEffect(
      () =>
        syncWidgetVoidHostEffect(
          portalContainer,
          contentDOM,
          'void',
          inline,
          readOnly,
          true
        ),
      [contentDOM, inline, portalContainer, readOnly]
    );

    return renderVoidWidgetBody(
      renderVoid,
      editor,
      node,
      nodeKey,
      path,
      root,
      inline,
      readOnly,
      focused,
      selected,
      inheritedRenderers
    );
  };
}

function getDirectTableDomChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const sliceState = (
    parent as {
      readonly __edSliceState?: { readonly ordered: HTMLElement[] };
    }
  ).__edSliceState;
  const out =
    sliceState && sliceState.ordered.length > 0 ? sliceState.ordered : [];
  const seen = out.length > 0 ? new Set(out) : null;
  for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
    if (isSliceableElement(ch, false) && (!seen || !seen.has(ch))) {
      out.push(ch);
      seen?.add(ch);
    }
  }
  return out;
}

export function matchesWrapperDesc(
  descriptor: NodeWrapperDescriptor,
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean {
  if (!descriptor.match) return true;
  try {
    return Boolean(
      descriptor.match({
        editor,
        element: node,
        node,
        path,
        renderPath: path,
      })
    );
  } catch {
    return false;
  }
}

interface NodeWrapperApplierProps {
  readonly attributes: Record<string, unknown>;
  readonly children?: React.ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}

function subscribeNode(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  nodeKey: NodeKey,
  notify: () => void
) {
  return dispatcher
    ? dispatcher.subscribeKey(nodeKey, notify)
    : editor.subscribe(notify);
}

export function NodeWrapperApplier(
  props: NodeWrapperApplierProps
): React.ReactElement {
  // A wrapper can read plugin state even when its props and path are unchanged.
  'use no memo';

  const { children, descriptor, editor, node, nodeKey, path, root, slots } =
    props;
  const dispatcher = useContext(PortalViewDispatcherContext);
  const getSnapshot = () => {
    const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
    return entry ? editor.use(entry.handle).state.snapshot() : null;
  };
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
      const store = entry && editor.use(entry.handle).state;
      const unsubStore = store?.subscribe(onChange);
      const unsubEd = subscribeNode(editor, dispatcher, nodeKey, onChange);
      return () => {
        unsubStore?.();
        unsubEd();
      };
    },
    [descriptor.pluginKey, dispatcher, editor, nodeKey]
  );
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const livePath = useLiveNodePath(
    editor,
    dispatcher,
    node,
    nodeKey,
    root,
    path
  );
  if (!children || !matchesWrapperDesc(descriptor, editor, node, livePath)) {
    return children ?? createElement(Fragment);
  }
  const wrapperProps = {
    attributes: props.attributes,
    children,
    editor,
    element: node,
    node,
    nodeKey,
    path: livePath,
    renderPath: livePath,
    ...(slots ? { slots } : {}),
  };
  let out: React.ReactElement = children;
  if (descriptor.isFactory && typeof descriptor.component === 'function') {
    const res = (descriptor.component as (p: typeof wrapperProps) => unknown)(
      wrapperProps
    );
    if (typeof res === 'function') {
      const rawListType = (node as Record<string, unknown>).listType;
      const listTypeKey =
        isString(rawListType) ||
        typeof rawListType === 'number' ||
        typeof rawListType === 'boolean'
          ? String(rawListType)
          : '';
      out = createElement(
        StableNodeWrapperProxy,
        {
          ...wrapperProps,
          __wrapperImpl: res as (props: any) => React.ReactNode,
          key: `factory:${res.name || 'anon'}:${listTypeKey}`,
        },
        children
      );
    } else if (React.isValidElement(res)) {
      out = res;
    }
  } else {
    out = createElement(descriptor.component, wrapperProps, children);
  }
  return wrapElementContext(node, nodeKey, livePath, root, out);
}

export function mergeNodeAttrs(attrs: Record<string, unknown>, extra: unknown) {
  if (!isObj(extra)) return;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) continue;
    if (k === 'style' && isObj(v) && !Array.isArray(v)) {
      attrs.style = {
        ...(attrs.style && typeof attrs.style === 'object'
          ? attrs.style
          : undefined),
        ...v,
      };
    } else if (k === 'className' && isString(v)) {
      const prev = isString(attrs.className) ? attrs.className : '';
      attrs.className = !prev
        ? v
        : v === prev || v.startsWith(`${prev} `)
          ? v
          : prev.includes(v)
            ? prev
            : `${prev} ${v}`;
    } else if (
      k === 'ref' &&
      typeof v === 'function' &&
      typeof attrs.ref === 'function'
    ) {
      const prev = attrs.ref as (node: unknown) => void;
      attrs.ref = (node: unknown) => {
        prev(node);
        v(node);
      };
    } else {
      attrs[k] = v;
    }
  }
}
export function applyInjectNodeProps(
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void {
  if (!editor.kit.injects?.length) return;
  const isReadOnly = Boolean(readOnly || editor.read.readOnly?.());
  for (const entry of editor.kit.injects) {
    if (
      (isReadOnly &&
        isInjectEntryDisabledInReadOnly(editor, entry.pluginKey)) ||
      !matchesInjectTargetPlugin(
        entry.targetPlugins ??
          (entry.inject.targetPlugins as readonly unknown[] | undefined),
        node.type
      )
    ) {
      continue;
    }
    const cfg = entry.inject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (typeof cfg?.transformProps !== 'function') continue;
    const propKey = isString(cfg.nodeKey) ? cfg.nodeKey : undefined;
    const nodeValue = propKey !== undefined ? node[propKey] : undefined;
    if (propKey !== undefined && nodeValue === undefined) continue;
    const ctx = {
      editor,
      element: node,
      node,
      nodeProps: { ...attrs, element: node, node, path },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: attrs,
    };
    try {
      if (typeof cfg.query === 'function' && !cfg.query(ctx)) continue;
      const extra = cfg.transformProps(ctx);
      if (!isObj(extra)) continue;
      mergeNodeAttrs(attrs, extra);
    } catch {
      // Isolate third-party query/transformProps errors
    }
  }
}

export function createExternalTextSlot(
  editor: Editor,
  element: ElementNode,
  elementKey: NodeKey,
  path: Path,
  root: string | undefined,
  contentDOM: HTMLElement | null,
  renderFallbackChildren: () => React.ReactNode
) {
  return <TConfig = undefined,>(opts: ExternalTextOptions<TConfig>) =>
    React.createElement(RegistryExternalText<TConfig>, {
      adapter: opts.adapter,
      ariaLabel: opts.ariaLabel,
      config: (opts as { readonly config?: TConfig }).config as TConfig,
      contentDOM,
      editor,
      element,
      elementKey,
      fallback: opts.fallback,
      path,
      renderFallbackChildren,
      root,
    });
}

function renderTablePart(
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  Comp: React.ComponentType<any> | undefined,
  fallbackTag: string,
  keyPrefix: string,
  plugin: unknown,
  contentDOM: HTMLElement | null,
  childrenOut: React.ReactNode
): React.ReactElement {
  const attrs: Record<string, unknown> = {
    'data-editor-node': 'element',
    'data-editor-node-key': String(nodeKey),
    'data-node-key': String(nodeKey),
    'data-node-type': node.type,
  };
  applyInjectNodeProps(editor, node, path, attrs, readOnly);
  const key = `${keyPrefix}-${String(nodeKey)}`;
  if (!Comp) {
    return createElement(fallbackTag, { ...attrs, key }, childrenOut);
  }
  const slot = () => childrenOut;
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    createElement(
      Comp,
      {
        attributes: attrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: attrs,
        path,
        plugin,
        slots: {
          children: slot,
          contentBoundary: slot,
          contentRoot: slot,
          externalText: createExternalTextSlot(
            editor,
            node,
            nodeKey,
            path,
            root,
            contentDOM,
            slot
          ),
        },
      },
      childrenOut
    ),
    key
  );
}

function resolveTableComp(
  editor: Editor,
  type: string
): React.ComponentType<any> | undefined {
  const comps = editor.kit.components;
  if (!comps) return undefined;
  const direct = comps.get(type);
  if (isValidReactComponent(direct)) return direct;
  const aliasKey = TABLE_ROW_TYPES.has(type)
    ? 'tr'
    : TABLE_INLINE_CHILD_TYPES.has(type)
      ? 'td'
      : null;
  const alias = aliasKey ? comps.get(aliasKey) : undefined;
  return isValidReactComponent(alias) ? alias : undefined;
}

export function renderTableRowsRange(
  editor: Editor,
  node: ElementNode,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  contentDOM: HTMLElement | null,
  inheritedRenderers: PlateViewRenderersContextValue,
  from: number,
  to: number
): React.ReactNode {
  if (!contentDOM) return null;
  const rowDoms = getDirectTableDomChildren(contentDOM);
  const fallbackRenderElement = isValidReactComponent(
    inheritedRenderers.renderElement
  )
    ? (inheritedRenderers.renderElement as React.ComponentType<any>)
    : undefined;
  const defaultRowComp =
    resolveTableComp(editor, 'tr') ?? fallbackRenderElement;
  const defaultCellComp =
    resolveTableComp(editor, 'td') ?? fallbackRenderElement;
  const rowPlugin = getPluginInstance(editor, 'tr');
  const cellPlugin = getPluginInstance(editor, 'td');
  const rowsOut: React.ReactElement[] = [];
  const start = Math.max(0, from);
  const end = Math.min(node.children.length - 1, to);
  for (let r = start; r <= end; r += 1) {
    const rowNode = node.children[r];
    if (!isElementNode(rowNode)) continue;
    const rowPath = [...path, r];
    const rowKey = editor.read.key(rowNode) ?? (r as unknown as NodeKey);
    const rowContainer = getTableChildContainer(rowDoms[r] ?? null);
    const cellDoms = getDirectTableDomChildren(rowContainer);
    const RowComp = resolveTableComp(editor, rowNode.type) ?? defaultRowComp;
    const cellsOut: React.ReactElement[] = [];
    for (let c = 0; c < rowNode.children.length; c += 1) {
      const cellNode = rowNode.children[c];
      if (!isElementNode(cellNode)) continue;
      const cellPath = [...rowPath, c];
      const cellKey = editor.read.key(cellNode) ?? (c as unknown as NodeKey);
      const cellDom = cellDoms[c] ?? null;
      const cellContent = getTableChildContainer(cellDom);
      const CellComp =
        resolveTableComp(editor, cellNode.type) ?? defaultCellComp;
      const cellHasBlockChildren =
        cellContent !== null &&
        cellNode.children.length > 0 &&
        cellNode.children.every((ch: Descendant) =>
          isBlockElementNode(editor, ch)
        );
      const cellSlot = cellHasBlockChildren
        ? createElement(ContentDOMSliceHost, {
            childCount: cellNode.children.length,
            contentDOM: cellContent,
            direct: true,
          })
        : rowContainer !== null && cellDom !== null && cellContent === cellDom
          ? createElement(ContentDOMSliceHost, {
              childCount: rowNode.children.length,
              childKey: String(cellKey),
              contentDOM: rowContainer,
              from: c,
              logicalParent: contentDOM,
              stripNodeKey: true,
              to: c,
            })
          : createElement(ContentDOMHost, {
              contentDOM: cellContent,
              nodeType: cellNode.type,
              path: cellPath,
            });
      const cellTag =
        cellNode.header === true ||
        cellNode.type === 'th' ||
        cellNode.type === 'tableHeaderCell'
          ? 'th'
          : 'td';
      cellsOut.push(
        renderTablePart(
          editor,
          cellNode,
          cellKey,
          cellPath,
          root,
          readOnly,
          CellComp,
          cellTag,
          'tc',
          cellPlugin,
          cellContent,
          cellSlot
        )
      );
    }
    rowsOut.push(
      renderTablePart(
        editor,
        rowNode,
        rowKey,
        rowPath,
        root,
        readOnly,
        RowComp,
        'tr',
        'tr',
        rowPlugin,
        rowContainer,
        cellsOut
      )
    );
  }
  return rowsOut;
}

type ExternalTextHostModule = typeof import('../react/external-text-host');

function renderExternalTextBody<TConfig>(
  props: {
    readonly adapter: ExternalTextAdapter<TConfig>;
    readonly ariaLabel: string;
    readonly config: TConfig;
    readonly contentDOM: HTMLElement | null;
    readonly editor: Editor;
    readonly element: ElementNode;
    readonly elementKey: NodeKey;
    readonly fallback?: (children: React.ReactNode) => React.ReactNode;
    readonly path: Path;
    readonly renderFallbackChildren: () => React.ReactNode;
    readonly root: string | undefined;
  },
  mod: ExternalTextHostModule | null,
  bridge: import('../react/plate-view-shared').ExternalTextBridgeLike | null
): React.ReactNode {
  const realRuntime = bridge?.getReal() ?? null;
  if (!mod || (bridge && !realRuntime)) {
    const fallbackChildren = props.renderFallbackChildren();
    return props.fallback ? props.fallback(fallbackChildren) : fallbackChildren;
  }
  const node = createElement(
    mod.EditableExternalText as React.ComponentType<any>,
    props
  );
  return realRuntime
    ? createElement(
        mod.ExternalTextRuntimeContext.Provider,
        { value: realRuntime },
        node
      )
    : node;
}

function RegistryExternalText<TConfig = undefined>(props: {
  readonly adapter: ExternalTextAdapter<TConfig>;
  readonly ariaLabel: string;
  readonly config: TConfig;
  readonly contentDOM: HTMLElement | null;
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly elementKey: NodeKey;
  readonly fallback?: (children: React.ReactNode) => React.ReactNode;
  readonly path: Path;
  readonly renderFallbackChildren: () => React.ReactNode;
  readonly root: string | undefined;
}): React.ReactNode {
  const bridge = useContext(LazyExternalTextBridgeContext);
  const mod = bridge?.host ?? null;
  return renderExternalTextBody(props, mod, bridge);
}
