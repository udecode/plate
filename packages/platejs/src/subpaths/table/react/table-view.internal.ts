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
} from '../../../core';
import { isEditableFocusedElement } from '../../../dom/editing-host';
import type { WidgetHoleInfo } from '../../../dom/types';
import {
  createExternalTextSlot,
  nativeNodeViewHost,
  wrapElementContext,
} from '../../../react/node-view';
import {
  applyInjectNodeProps,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  isBlockElementNode,
  isValidReactComponent,
  NOOP,
  type PlateViewRenderersContextValue,
  resolveNodePath,
  TABLE_ROW_TYPES,
  type TableViewHostLike,
} from '../../../react/plate-view-shared';
import {
  detachHiddenTableWrapper,
  getTableChildContainer,
  retainHiddenContentDOMDetach,
  SlotContent,
  SlotSlice,
} from '../../../react/portal-slots';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { getPluginInstance } from '../../../react/widget-subscriptions';

const TABLE_CHILD_TYPES =
  /*#__PURE__*/
  new Set(
    'table-cell table-row tableCell tableHeader tableHeaderCell tableRow td th tr'.split(
      ' '
    )
  );
const NOOP_MOUNT = () => NOOP;

function getDirectChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const ordered = (
    parent as { readonly __edSliceState?: { readonly ordered: HTMLElement[] } }
  ).__edSliceState?.ordered;
  const out = ordered?.length ? [...ordered] : [];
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

function renderPart(
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  Comp: React.ComponentType<any> | undefined,
  tag: string,
  prefix: string,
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
  const key = `${prefix}-${String(nodeKey)}`;
  if (!Comp) return createElement(tag, { ...attrs, key }, childrenOut);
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

const resolveTableComp = (
  editor: Editor,
  type: string,
  nvComps?: ReadonlyMap<string, React.ComponentType<any>>,
  lookup?: (
    editor: Editor,
    type: string
  ) => React.ComponentType<any> | undefined
) => {
  const comps = facet(editor, componentFacet);
  const pick = (k: string) =>
    [nvComps?.get(k), comps.get(k), lookup?.(editor, k)].find(
      isValidReactComponent
    );
  return (
    pick(type) ??
    (TABLE_ROW_TYPES.has(type)
      ? (pick('tr') ?? pick('tableRow'))
      : TABLE_CHILD_TYPES.has(type)
        ? (pick('td') ?? pick('tableCell'))
        : undefined)
  );
};

function renderTableRowsRange(
  editor: Editor,
  node: ElementNode,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  contentDOM: HTMLElement | null,
  inherited: PlateViewRenderersContextValue,
  from: number,
  to: number,
  nvComps?: ReadonlyMap<string, React.ComponentType<any>>,
  lookup?: (
    editor: Editor,
    type: string
  ) => React.ComponentType<any> | undefined
): React.ReactNode {
  if (!contentDOM) return null;
  const rowDoms = getDirectChildren(contentDOM);
  const custom = inherited.components;
  const findComp = (t: string, fb?: React.ComponentType<any>) =>
    custom?.[t] ??
    resolveTableComp(editor, t, nvComps, lookup) ??
    fb ??
    custom?.['*'];
  const defaultRow = findComp('tr');
  const defaultCell = findComp('td');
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
    const cellDoms = getDirectChildren(rowContainer);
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
          ? createElement(SlotSlice, {
              childCount: cellNode.children.length,
              contentDOM: cellContent,
              direct: true,
            })
          : rowContainer && cellDom && cellContent === cellDom
            ? createElement(SlotSlice, {
                childCount: rowNode.children.length,
                childKey: String(cellKey),
                contentDOM: rowContainer,
                from: c,
                logicalParent: contentDOM,
                stripNodeKey: true,
                to: c,
              })
            : createElement(SlotContent, {
                contentDOM: cellContent,
                nodeType: cellNode.type,
                path: cellPath,
                readOnly,
                root,
              });
      cellsOut.push(
        renderPart(
          editor,
          cellNode,
          cellKey,
          cellPath,
          root,
          readOnly,
          findComp(cellNode.type, defaultCell),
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
      renderPart(
        editor,
        rowNode,
        rowKey,
        rowPath,
        root,
        readOnly,
        findComp(rowNode.type, defaultRow),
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

const attachTableWidgetDetachEffect = (
  editor: Editor,
  contentDOM: HTMLElement | null,
  isTableWidget: boolean,
  tableRef: React.RefObject<{ readonly path: Path; readonly readOnly: boolean }>
): (() => void) | undefined => {
  if (!isTableWidget || !contentDOM) return undefined;
  const release = retainHiddenContentDOMDetach(contentDOM);
  const sel = selectionGet(editor);
  if (
    sel?.kind === 'text' &&
    !tableRef.current.readOnly &&
    pathStartsWith(sel.anchor.path, tableRef.current.path)
  ) {
    const dh = editor.getPort(DOMHostPort);
    const edEl = dh?.editable?.() ?? null;
    if (edEl instanceof HTMLElement && isEditableFocusedElement(edEl)) {
      dh?.focus?.({ preventScroll: true });
    }
  }
  return release;
};

const hasTableAncPath = (
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
) => {
  if (!path) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const anc = nodeGet(editor, path.slice(0, len), root);
    if (isElementNode(anc) && anc.type === 'table') return true;
  }
  return false;
};

const shouldSkipTableInlineChildHole = (
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean => {
  if (!TABLE_CHILD_TYPES.has(hole.node.type)) return false;
  for (
    let cur: HTMLElement | null = hole.container, d = 0;
    cur && d < 32;
    d += 1
  ) {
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
  return hasTableAncPath(
    editor,
    resolveNodePath(editor, hole.node, hole.key, root),
    root
  );
};

const detachTableHoleIfMounted = (
  hole: WidgetHoleInfo,
  mounted: boolean
): void => {
  if (
    hole.node.type === 'table' &&
    hole.contentDOM &&
    hole.node.children.length > 0 &&
    (mounted || (HIDDEN_BOUNDARY_DETACH_COUNTS.get(hole.contentDOM) ?? 0) > 0)
  ) {
    detachHiddenTableWrapper(hole.contentDOM);
  }
};

const tableViewHost: TableViewHostLike = {
  attachTableWidgetDetachEffect,
  detachTableHoleIfMounted,
  renderTableRowsRange,
  shouldSkipTableChildWidgetHole: (editor, el, path, root, hasTable) =>
    hasTable &&
    (TABLE_ROW_TYPES.has(el.type) || TABLE_CHILD_TYPES.has(el.type)) &&
    hasTableAncPath(editor, path, root),
  shouldSkipTableInlineChildHole,
  skipHole: (editor, root, hole, liveMap, wild = liveMap.has('*')) =>
    (liveMap.has('table') || wild) &&
    shouldSkipTableInlineChildHole(editor, hole, root),
};

const fullNodeViewHost = {
  ...nativeNodeViewHost,
  detachTableHoleIfMounted,
  shouldSkipTableInlineChildHole,
  tableView: tableViewHost,
};

/** Opt-in view feature wiring table child-hole slicing and detach guards (contributed by `TablePlugin`). */
export const tableViewFeature: ViewFeature = {
  mount: NOOP_MOUNT,
  mountOptions: {
    interactions: attachViewInteractions,
    registry: fullNodeViewHost,
    tableView: tableViewHost,
  },
  name: 'tableView',
  optionsKey: 'default',
};
