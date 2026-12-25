import React, { createElement, Fragment, useContext } from 'react';
import { jsx } from 'react/jsx-runtime';

import {
  type Editor,
  type ElementNode,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Range,
  type Selection,
  subscribeEditorViewState,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { forEachInjectProp, isUnsafeReactAttr } from '../core/render-spec';
import { ContentBoundaryHost, type ContentBoundaryProps } from './content-hole';
import {
  type ContentRootSlotOptions,
  ElementProvider,
  isNativeTextControlElement,
  isSetContentRootSlot,
  LazyExternalTextBridgeContext,
  type NodeWrapperDescriptor,
  type PlateViewRenderersContextValue,
  type PortalViewDispatcher,
  resolveNodePath,
  PortalViewDispatcherContext,
  subscribeRootFocus,
} from './plate-view-shared';
import {
  hasMatchingNodeWrapper,
  matchesWrapperDesc,
  mergeNodeAttrs,
  StableNodeWrapperProxy,
} from './widget-map';
import {
  isSelectionInTargetRoot,
  useLiveNodePath,
} from './widget-subscriptions';

export { hasMatchingNodeWrapper, mergeNodeAttrs };

export function stableContentBoundarySlot(
  props: ContentBoundaryProps
): React.ReactElement | null {
  return createElement(ContentBoundaryHost, props);
}

export function wrapElementContext(
  element: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  children: React.ReactNode,
  key?: string
): React.ReactElement {
  return createElement(
    ElementProvider,
    { ...(key ? { key } : {}), value: { element, nodeKey, path, root } },
    children
  );
}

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

export function isPathCoveredBySelectionInRoot(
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

export function voidWidgetBody(
  Component: React.ComponentType<any>,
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
  const rendered = jsx(Component, {
    attributes,
    editor,
    element: node,
    focused,
    get path() {
      return plateNodeKey(editor, path, root) === nodeKey
        ? path
        : (resolveNodePath(editor, node, nodeKey, root) ?? path);
    },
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
  return wrapElementContext(node, nodeKey, path, root, rendered);
}

export function NodeWrapperApplier(props: {
  readonly attributes: Record<string, unknown>;
  readonly children?: React.ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}): React.ReactElement {
  'use no memo';

  const { children, descriptor, editor, node, nodeKey, path, root, slots } =
    props;
  const dispatcher = useContext(PortalViewDispatcherContext);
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
  const wrapperProps = Object.defineProperty(
    {
      attributes: props.attributes,
      children,
      editor,
      element: node,
      node,
      nodeKey,
      renderPath: livePath,
      ...(slots ? { slots } : {}),
    },
    'path',
    {
      configurable: true,
      enumerable: true,
      get: () =>
        plateNodeKey(editor, livePath, root) === nodeKey
          ? livePath
          : (resolveNodePath(editor, node, nodeKey, root) ?? livePath),
    }
  ) as unknown as Record<string, unknown> & { path: Path };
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
      out = jsx(
        StableNodeWrapperProxy,
        {
          children,
          impl: res as (p: any) => React.ReactNode,
          wrapperProps,
        },
        `factory:${res.name || 'anon'}:${listTypeKey}`
      );
    } else if (React.isValidElement(res)) {
      out = res;
    }
  } else {
    out = jsx(descriptor.component, wrapperProps);
  }
  return wrapElementContext(node, nodeKey, livePath, root, out);
}

export function applyInjectNodeProps(
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void {
  forEachInjectProp(
    editor.state.plugins,
    editor.state.schema,
    node,
    path,
    true,
    Boolean(readOnly || editor?.state.readOnly),
    editor,
    () => attrs,
    (k, v) => {
      if (!isUnsafeReactAttr(k)) {
        mergeNodeAttrs(attrs, { [k]: v });
      }
    }
  );
}

export function subscribeEmptyBlockInjects(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  nodeKey: NodeKey,
  bump: () => void
): () => void {
  const stopNode = dispatcher
    ? dispatcher.subscribeKey(nodeKey, bump)
    : editor.subscribe((commit) => {
        if (commit.selectionChanged || commit.docChanged) bump();
      });
  const stopFocus = dispatcher
    ? dispatcher.subscribeFocus(bump)
    : subscribeEditorViewState(editor, bump);
  const stopRoot = subscribeRootFocus(editor, bump);
  return () => {
    stopNode();
    stopFocus();
    stopRoot();
  };
}

type ExternalTextBodyProps<TConfig> = {
  readonly adapter: any;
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
};

function NodeViewExternalText<TConfig = undefined>(
  props: ExternalTextBodyProps<TConfig>
): React.ReactNode {
  const bridge = useContext(LazyExternalTextBridgeContext);
  const mod = bridge?.host ?? null;
  const realRuntime = bridge?.real ?? null;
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

export function createExternalTextSlot(
  editor: Editor,
  element: ElementNode,
  elementKey: NodeKey,
  path: Path,
  root: string | undefined,
  contentDOM: HTMLElement | null,
  renderFallbackChildren: () => React.ReactNode
) {
  return <TConfig = undefined,>(opts: {
    readonly adapter: any;
    readonly ariaLabel: string;
    readonly config?: TConfig;
    readonly fallback?: (children: React.ReactNode) => React.ReactNode;
  }) =>
    createElement(NodeViewExternalText<TConfig>, {
      ...opts,
      config: opts.config as TConfig,
      contentDOM,
      editor,
      element,
      elementKey,
      path,
      renderFallbackChildren,
      root,
    });
}
