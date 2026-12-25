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
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
} from './plate-view-shared';
import { getPluginInstance } from './widget-subscriptions';

function isSliceableElement(el: Element, allowText: boolean): boolean {
  if (el.hasAttribute('data-widget-portal')) return false;
  if (el.getAttribute('data-editor-chrome-wrap') === 'true') return false;
  if (el.getAttribute('data-editor-node') === 'text') return allowText;
  return true;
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
  type: string,
  nodeViewComps?: ReadonlyMap<string, React.ComponentType<any>>,
  lookupNodeViewComp?: (
    editor: Editor,
    type: string
  ) => React.ComponentType<any> | undefined
): React.ComponentType<any> | undefined {
  const comps = facet(editor, componentFacet);
  const pick = (k: string) => {
    for (const c of [
      nodeViewComps?.get(k),
      comps.get(k),
      lookupNodeViewComp?.(editor, k),
    ]) {
      if (isValidReactComponent(c)) return c;
    }
    return undefined;
  };
  const direct = pick(type);
  if (direct) return direct;
  if (TABLE_ROW_TYPES.has(type)) return pick('tr') ?? pick('tableRow');
  if (TABLE_INLINE_CHILD_TYPES.has(type)) {
    return pick('td') ?? pick('tableCell');
  }
  return undefined;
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
  const defaultRowComp =
    custom?.tr ??
    resolveTableComp(editor, 'tr', nodeViewComps, lookupNodeViewComp) ??
    custom?.['*'];
  const defaultCellComp =
    custom?.td ??
    resolveTableComp(editor, 'td', nodeViewComps, lookupNodeViewComp) ??
    custom?.['*'];
  const rowPlugin = getPluginInstance(editor, 'tr');
  const cellPlugin = getPluginInstance(editor, 'td');
  const rowsOut: React.ReactElement[] = [];
  const start = Math.max(0, from);
  const end = Math.min(node.children.length - 1, to);
  for (let r = start; r <= end; r += 1) {
    const rowNode = node.children[r];
    if (!isElementNode(rowNode)) continue;
    const rowPath = [...path, r];
    const rowKey = plateNodeKey(editor, rowNode) ?? (r as unknown as NodeKey);
    const rowContainer = getTableChildContainer(rowDoms[r] ?? null);
    const cellDoms = getDirectTableDomChildren(rowContainer);
    const RowComp =
      custom?.[rowNode.type] ??
      resolveTableComp(
        editor,
        rowNode.type,
        nodeViewComps,
        lookupNodeViewComp
      ) ??
      defaultRowComp;
    const cellsOut: React.ReactElement[] = [];
    for (let c = 0; c < rowNode.children.length; c += 1) {
      const cellNode = rowNode.children[c];
      if (!isElementNode(cellNode)) continue;
      const cellPath = [...rowPath, c];
      const cellKey =
        plateNodeKey(editor, cellNode) ?? (c as unknown as NodeKey);
      const cellDom = cellDoms[c] ?? null;
      const cellContent = getTableChildContainer(cellDom);
      const CellComp =
        custom?.[cellNode.type] ??
        resolveTableComp(
          editor,
          cellNode.type,
          nodeViewComps,
          lookupNodeViewComp
        ) ??
        defaultCellComp;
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
          : createElement(ContentHole, {
              contentDOM: cellContent,
              nodeType: cellNode.type,
              path: cellPath,
              readOnly,
              root,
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
  let cur: HTMLElement | null = el;
  let depth = 0;
  while (cur && depth < 32) {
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
    depth += 1;
  }
  return false;
}

function hasModelTableAncestorPath(
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
): boolean {
  if (!path || path.length <= 1) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const ancestor = nodeGet(editor, path.slice(0, len), root);
    if (ancestor && isElementNode(ancestor) && ancestor.type === 'table') {
      return true;
    }
  }
  return false;
}

export function shouldSkipTableInlineChildHole(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  return (
    TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
    (hasLogicalTableAncestor(hole.container) ||
      hasModelTableAncestorPath(
        editor,
        resolveNodePath(editor, hole.node, hole.key, root),
        root
      ))
  );
}

export function skipTableHole(
  editor: Editor,
  root: string | undefined,
  hole: WidgetHoleInfo,
  liveMap: ReadonlyMap<string, unknown>,
  wild = liveMap.has('*')
): boolean {
  return (
    (liveMap.has('table') || wild) &&
    shouldSkipTableInlineChildHole(editor, hole, root)
  );
}

export function shouldSkipTableChildWidgetHole(
  editor: Editor,
  el: ElementNode,
  path: Path,
  root: string | undefined,
  hasTable: boolean
): boolean {
  return (
    hasTable &&
    (TABLE_ROW_TYPES.has(el.type) || TABLE_INLINE_CHILD_TYPES.has(el.type)) &&
    hasModelTableAncestorPath(editor, path, root)
  );
}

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
