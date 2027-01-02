import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import { type Editor, type NodeKey, selectionOf } from '../../../core';
import { sameJson } from '../../../core/json';
import type { Mounted } from '../../../dom';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from '../../../react';
import { ViewContext } from '../../../react/context';
import {
  isSelectionPane,
  readActiveTableSelection,
  readAuthoredViewState,
  readFacts,
  sameTableShape,
  tableBlockOf,
  tableDomOf,
} from './dom-utils';
import { subscribeTableDom } from './passive-table';
import { createTableSurface } from './surface';

function readSelectedTable(editor: Editor) {
  const key = tableBlockOf(editor)?.key ?? null;
  const selection = selectionOf(editor);
  const count =
    selection?.kind === 'node'
      ? selection.keys.length
      : readActiveTableSelection(editor)?.cells.length;
  return {
    authoredPreview: readAuthoredViewState(editor).authoredPreview,
    cellCount: key ? count || 1 : 0,
    key,
  };
}

/** The wrapper and the table that draw a node in a pane, and null while it is not there or the pane does not `show` it. */
function useTableDom(
  mounted: Mounted | null,
  key: NodeKey | null,
  show?: typeof isSelectionPane
) {
  const editor = useEditor();
  const tableEl = useSyncExternalStore(
    useCallback(
      (notify: () => void) => subscribeTableDom(editor, mounted, notify),
      [editor, mounted]
    ),
    () => {
      if (!mounted || !key || show?.(mounted, key) === false) return null;
      const el = mounted.view.elementOf(key);
      const wrapperEl = el?.querySelector('[data-table-wrapper="true"]');
      return tableDomOf(wrapperEl)?.tableEl ?? null;
    },
    () => null
  );
  return useMemo(() => tableDomOf(tableEl), [tableEl]);
}

/**
 * Handles, insert buttons, resizing and menus for the rows and columns of the table under the pointer, or else of the
 * one with the selection. They belong to the `PlateView` around the component, so call it from a slot of one.
 */
export function useTableSurface() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const mounted = useContext(ViewContext)?.mounted ?? null;
  const surface = useMemo(
    () => createTableSurface(editor, mounted),
    [editor, mounted]
  );
  const view = useSyncExternalStore(
    surface.subscribe,
    surface.view,
    surface.view
  );
  const { authoredPreview, cellCount, key } = useEditorSelector(
    readSelectedTable,
    {
      dependsOn: ['selection', 'document', 'configuration'],
      equalityFn: sameJson,
    }
  );
  const isFixed = readOnly || authoredPreview;
  const hovered = useTableDom(mounted, view.hovered);
  const selected = useTableDom(mounted, key, isSelectionPane);
  const active = isFixed ? null : (hovered ?? selected);
  const facts = useEditorSelector((ed) => readFacts(ed, active?.key), {
    dependsOn: ['selection', 'document', 'configuration'],
    equalityFn: ({ element: a, ...own }, { element: b, ...other }) =>
      sameTableShape(a, b) && sameJson(own, other),
  });
  useLayoutEffect(
    () => (isFixed ? undefined : surface.mount()),
    [isFixed, surface]
  );
  useLayoutEffect(() => surface.sync(active, facts), [active, facts, surface]);
  return {
    ...view,
    ...surface.actions,
    /** The table that shows its controls. */
    active,
    /** How many cells are selected, in the table that shows a toolbar. */
    cellCount,
    controls: surface.controls,
    isLocked: facts.isLocked,
    /** What `LockPlugin` keeps from edits in that table. */
    locks: facts.locks,
    /** The view that the controls belong to. */
    mounted,
    selected: isFixed ? null : selected,
  };
}
