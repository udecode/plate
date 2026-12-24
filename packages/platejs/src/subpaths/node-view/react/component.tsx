import React, { createElement, Fragment } from 'react';
import { jsx } from 'react/jsx-runtime';

import {
  type Descendant,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  injectFacet,
  isTextNode,
  nodeKey as plateNodeKey,
  type Path,
} from '../../../core';
import { editOnly } from '../../../core/edit-only';
import { isIOSBrowser, keepsIOSWidgetContents } from '../../../dom/platform';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from '../../../react/plate-view-overlay-primitives';
import {
  collectNodeWrapperDescriptors,
  ContentBoundaryOwnerContext,
  isBlockElementNode,
  type NodeWrapperDescriptor,
  type PlaceholderSlotConfig,
  type PlateViewRenderersContextValue,
} from '../../../react/plate-view-shared';
import { getPluginInstance } from '../../../react/widget-subscriptions';
import type { WidgetComponentProps } from '../../../react/widgets';
import {
  ContentDOMHost,
  ContentDOMSliceHost,
  stableContentBoundarySlot,
} from './content-hole';
import { wrapElementContext } from './host';
import { getPluginRender } from './marks';
import {
  applyInjectNodeProps,
  createContentRootSlot,
  createExternalTextSlot,
  mergeNodeAttrs,
  NodeWrapperApplier,
  renderTableRowsRange,
} from './renderers';

export interface AdaptedNodeMeta {
  readonly isInline: boolean;
  readonly isTableWidget: boolean;
  readonly isVoid: boolean;
  readonly watchEmptyInjects: boolean;
}

export function getAdaptedNodeMeta(
  editor: Editor,
  node: ElementNode,
  contentDOM: HTMLElement | null
): AdaptedNodeMeta {
  const isVoid = editor.state.schema.isVoid(node.type);
  const isInline = editor.state.schema.isInline(node.type);
  return {
    isInline,
    isTableWidget:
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
}

export const DefaultPromotedElement: React.ComponentType<any> = ({
  attributes,
  children,
  editor,
  node,
  nodeKey,
}) => {
  const nodeType = node?.type as string | undefined;
  const isInline =
    nodeType !== undefined &&
    Boolean(editor?.state?.schema?.isInline(nodeType));
  const useBlock =
    !isInline && !keepsIOSWidgetContents(nodeType, 'portal') && isIOSBrowser();
  return createElement(
    'div',
    {
      ...attributes,
      'data-editor-node': 'element',
      ...(nodeKey != null && { 'data-editor-node-key': String(nodeKey) }),
      style: {
        ...(useBlock ? undefined : { display: 'contents' }),
        ...(attributes?.style && typeof attributes.style === 'object'
          ? attributes.style
          : undefined),
      },
    },
    children
  );
};

export function renderAdaptedWidgetBody(
  TargetComponent: React.ComponentType<any>,
  sliceBlockChildren: boolean,
  props: WidgetComponentProps<any>,
  meta: AdaptedNodeMeta,
  path: Path,
  readPath: () => Path,
  effectiveContentDOM: HTMLElement | null,
  readOnly: boolean,
  _injectVersion: number,
  viewAttributes: Record<string, unknown> | undefined,
  inheritedRenderers: PlateViewRenderersContextValue,
  placeholderConfig: PlaceholderSlotConfig | undefined
): React.ReactElement {
  const { contentDOM, editor, node, nodeKey } = props;
  const { isInline, isTableWidget, isVoid } = meta;
  const { root } = inheritedRenderers;
  const rawContentSlot =
    isVoid && isInline
      ? null
      : createElement(ContentDOMHost, {
          contentDOM: effectiveContentDOM,
          nodeType: node.type,
          path,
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
  const baseAttrs: Record<string, unknown> = {
    ...(isVoid && {
      contentEditable: false,
      ...(isInline && { 'data-editor-inline': true }),
      suppressContentEditableWarning: true,
    }),
    'data-editor-node': 'element',
    'data-editor-node-key': String(nodeKey),
  };
  const renderEntry = getPluginRender(editor.state.plugins, node.type);
  const renderAttrs = renderEntry?.render?.attributes;
  if (renderAttrs) {
    mergeNodeAttrs(
      baseAttrs,
      typeof renderAttrs === 'function'
        ? renderAttrs({
            attributes: baseAttrs,
            editor,
            element: node,
            node,
            nodeKey,
            path,
          })
        : renderAttrs
    );
  }
  mergeNodeAttrs(baseAttrs, viewAttributes);
  applyInjectNodeProps(editor, node, path, baseAttrs, readOnly);
  const plugin = getPluginInstance(editor, node.type);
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
  const makeContentRoot = (fallback: React.ReactNode) =>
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
  }): React.ReactNode => {
    if (
      !isTableWidget &&
      (!range || (range.from === undefined && range.to === undefined))
    ) {
      return wrappedContentSlot;
    }
    const from = range?.from ?? 0;
    const to = range?.to ?? Math.max(0, childCount - 1);
    if (to < from || !childCount) return null;
    return isTableWidget
      ? renderTableRowsRange(
          editor,
          node,
          path,
          root,
          readOnly,
          contentDOM,
          inheritedRenderers,
          from,
          to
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
      plugin,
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
