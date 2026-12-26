import type React from 'react';
import { createElement } from 'react';

import {
  componentFacet,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  nodeGet,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathStartsWith,
  selectionGet,
} from '../core';
import type { WidgetHoleInfo } from '../dom/types';
import {
  ContentDOMSliceHost,
  ContentHole,
  detachHiddenTableWrapper,
  getTableChildContainer,
  isEditableFocusedElement,
  retainHiddenContentDOMDetach,
} from './content-hole';
import {
  applyInjectNodeProps,
  createExternalTextSlot,
  wrapElementContext,
} from './node-slots';
import {
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  isBlockElementNode,
  isValidReactComponent,
  type PlateViewRenderersContextValue,
  resolveNodePath,
  TABLE_ROW_TYPES,
} from './plate-view-shared';
import { getPluginInstance } from './widget-subscriptions';

const TABLE_INLINE_CHILD_TYPES =
  /*#__PURE__*/
  new Set(
    'table-cell table-row tableCell tableHeader tableHeaderCell tableRow td th tr'.split(
      ' '
    )
  );

function getDirectTableDomChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const ordered = (
    parent as { readonly __edSliceState?: { readonly ordered: HTMLElement[] } }
  ).__edSliceState?.ordered;
  const out = ordered?.length ? ordered : [];
  const seen = out.length ? new Set(out) : null;
  for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
    if (
      !ch.hasAttribute('data-widget-portal') &&
      ch.getAttribute('data-editor-chrome-wrap') !== 'true' &&
      ch.getAttribute('data-editor-node') !== 'text' &&
      !seen?.has(ch)
    ) {
      out.push(ch);
      seen?.add(ch);
    }
  }
  return out;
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
  if (!Comp) return createElement(fallbackTag, { ...attrs, key }, childrenOut);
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
  type: string,
  nodeViewComps?: ReadonlyMap<string, React.ComponentType<any>>,
  lookupNodeViewComp?: (
    editor: Editor,
    type: string
  ) => React.ComponentType<any> | undefined
): React.ComponentType<any> | undefined {
  const comps = facet(editor, componentFacet);
  const pick = (k: string) =>
    [nodeViewComps?.get(k), comps.get(k), lookupNodeViewComp?.(editor, k)].find(
      isValidReactComponent
    );
  return (
    pick(type) ??
    (TABLE_ROW_TYPES.has(type)
      ? (pick('tr') ?? pick('tableRow'))
      : TABLE_INLINE_CHILD_TYPES.has(type)
        ? (pick('td') ?? pick('tableCell'))
        : undefined)
  );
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
  to: number,
  nodeViewComps?: ReadonlyMap<string, React.ComponentType<any>>,
  lookupNodeViewComp?: (
    editor: Editor,
    type: string
  ) => React.ComponentType<any> | undefined
): React.ReactNode {
  if (!contentDOM) return null;
  const rowDoms = getDirectTableDomChildren(contentDOM);
  const custom = inheritedRenderers.components;
  const findComp = (t: string, fb?: React.ComponentType<any>) =>
    custom?.[t] ??
    resolveTableComp(editor, t, nodeViewComps, lookupNodeViewComp) ??
    fb ??
    custom?.['*'];
  const defaultRowComp = findComp('tr');
  const defaultCellComp = findComp('td');
  const rowPlugin = getPluginInstance(editor, 'tr');
  const cellPlugin = getPluginInstance(editor, 'td');
  const rowsOut: React.ReactElement[] = [];
  for (
    let r = Math.max(0, from), end = Math.min(node.children.length - 1, to);
    r <= end;
    r += 1
  ) {
    const rowNode = node.children[r];
    if (!isElementNode(rowNode)) continue;
    const rowPath = [...path, r];
    const rowKey = plateNodeKey(editor, rowNode) ?? (r as unknown as NodeKey);
    const rowContainer = getTableChildContainer(rowDoms[r] ?? null);
    const cellDoms = getDirectTableDomChildren(rowContainer);
    const cellsOut: React.ReactElement[] = [];
    for (let c = 0; c < rowNode.children.length; c += 1) {
      const cellNode = rowNode.children[c];
      if (!isElementNode(cellNode)) continue;
      const cellPath = [...rowPath, c];
      const cellKey =
        plateNodeKey(editor, cellNode) ?? (c as unknown as NodeKey);
      const cellDom = cellDoms[c] ?? null;
      const cellContent = getTableChildContainer(cellDom);
      const cellSlot =
        cellContent &&
        cellNode.children.length > 0 &&
        cellNode.children.every((ch: Descendant) =>
          isBlockElementNode(editor, ch)
        )
          ? createElement(ContentDOMSliceHost, {
              childCount: cellNode.children.length,
              contentDOM: cellContent,
              direct: true,
            })
          : rowContainer && cellDom && cellContent === cellDom
            ? createElement(ContentDOMSliceHost, {
                childCount: rowNode.children.length,
                childKey: String(cellKey),
                contentDOM: rowContainer,
                from: c,
                logicalParent: contentDOM,
                stripNodeKey: true,
                to: c,
              })
            : createElement(ContentHole, {
                contentDOM: cellContent,
                nodeType: cellNode.type,
                path: cellPath,
                readOnly,
                root,
              });
      cellsOut.push(
        renderTablePart(
          editor,
          cellNode,
          cellKey,
          cellPath,
          root,
          readOnly,
          findComp(cellNode.type, defaultCellComp),
          cellNode.header === true ||
            cellNode.type === 'th' ||
            cellNode.type === 'tableHeaderCell'
            ? 'th'
            : 'td',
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
        findComp(rowNode.type, defaultRowComp),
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

export function attachTableWidgetDetachEffect(
  editor: Editor,
  contentDOM: HTMLElement | null,
  isTableWidget: boolean,
  tableRef: React.RefObject<{ readonly path: Path; readonly readOnly: boolean }>
): (() => void) | undefined {
  if (!isTableWidget || !contentDOM) return undefined;
  const release = retainHiddenContentDOMDetach(contentDOM);
  const sel = selectionGet(editor);
  if (
    sel?.kind === 'text' &&
    !tableRef.current.readOnly &&
    pathStartsWith(sel.anchor.path, tableRef.current.path)
  ) {
    const domHost = editor.getPort(DOMHostPort);
    const editableEl = domHost?.editable?.() ?? null;
    if (
      editableEl instanceof HTMLElement &&
      isEditableFocusedElement(editableEl)
    ) {
      domHost?.focus?.({ preventScroll: true });
    }
  }
  return release;
}

function hasLogicalTableAncestor(el: HTMLElement | null): boolean {
  for (let cur = el, d = 0; cur && d < 32; d += 1) {
    if (
      cur.tagName === 'TABLE' ||
      cur.getAttribute('data-node-type') === 'table'
    ) {
      return true;
    }
    cur =
      cur.parentElement ??
      (cur as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
  }
  return false;
}

const hasModelTableAncestorPath = (
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
): boolean => {
  if (!path) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const anc = nodeGet(editor, path.slice(0, len), root);
    if (isElementNode(anc) && anc.type === 'table') return true;
  }
  return false;
};

export const shouldSkipTableInlineChildHole = (
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean =>
  TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
  (hasLogicalTableAncestor(hole.container) ||
    hasModelTableAncestorPath(
      editor,
      resolveNodePath(editor, hole.node, hole.key, root),
      root
    ));

export const skipTableHole = (
  editor: Editor,
  root: string | undefined,
  hole: WidgetHoleInfo,
  liveMap: ReadonlyMap<string, unknown>,
  wild = liveMap.has('*')
): boolean =>
  (liveMap.has('table') || wild) &&
  shouldSkipTableInlineChildHole(editor, hole, root);

export const shouldSkipTableChildWidgetHole = (
  editor: Editor,
  el: ElementNode,
  path: Path,
  root: string | undefined,
  hasTable: boolean
): boolean =>
  hasTable &&
  (TABLE_ROW_TYPES.has(el.type) || TABLE_INLINE_CHILD_TYPES.has(el.type)) &&
  hasModelTableAncestorPath(editor, path, root);

export function detachTableHoleIfMounted(
  hole: WidgetHoleInfo,
  mounted: boolean
): void {
  if (
    hole.node.type === 'table' &&
    hole.contentDOM &&
    hole.node.children.length > 0 &&
    (mounted || (HIDDEN_BOUNDARY_DETACH_COUNTS.get(hole.contentDOM) ?? 0) > 0)
  ) {
    detachHiddenTableWrapper(hole.contentDOM);
  }
}
