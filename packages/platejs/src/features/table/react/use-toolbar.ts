import { useEffect, useState } from 'react';

import {
  tableCanSplit,
  type TableElement,
  tableLockState,
  TableMap,
  tableSerialize,
  UNLOCKED_TABLE_LOCK_STATE,
} from '..';
import { type Editor, hasEdits, hasPlugin } from '../../../core';
import { sameJson } from '../../../core/json';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react';
import {
  isTableGridLocked,
  readActiveTableSelection,
  readAuthoredViewState,
  sameTableShape,
  tableBlockOf,
  type TableDom,
} from './dom-utils';

const EXPANDED_DELAY_MS = 150;

/** The table that a toolbar is for, and whether that toolbar shows the buttons of one cell or of several. */
type Options = Readonly<{ singleCell?: boolean; tableNodeKey?: string }>;

/**
 * Opens the toolbar of a table with the selection, a moment later for several cells, which a drag may still change. Once
 * dismissed it stays closed until a press in the table, or a selection that did not come from the page.
 */
export function useTableFloatingToolbar(
  { wrapperEl }: TableDom,
  cellCount: number
) {
  const editor = useEditor();
  const [isDismissed, setIsDismissed] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const singleCell = cellCount <= 1;
  useEffect(() => {
    if (singleCell) return undefined;
    const timer = setTimeout(() => setIsReady(true), EXPANDED_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setIsReady(false);
    };
  }, [singleCell]);
  useEffect(() => {
    if (!isDismissed) return undefined;
    const onPress = ({ button, ctrlKey }: PointerEvent) => {
      if (!button && !ctrlKey) setIsDismissed(false);
    };
    wrapperEl.addEventListener('pointerdown', onPress, true);
    const stop = editor.subscribe((receipt) => {
      const { after, before, change } = receipt;
      const isPlaced =
        before.selection !== after.selection &&
        !hasEdits(receipt) &&
        !change.tags.includes('dom:selection') &&
        !change.tags.includes('dom:padding-click');
      if (isPlaced) setIsDismissed(false);
    });
    return () => {
      wrapperEl.removeEventListener('pointerdown', onPress, true);
      stop();
    };
  }, [editor, isDismissed, wrapperEl]);
  return {
    dismiss: () => setIsDismissed(true),
    isOpen: !isDismissed,
    showContent: !isDismissed && (singleCell || isReady),
    singleCell,
  };
}

function readToolbar(editor: Editor, { singleCell, tableNodeKey }: Options) {
  const table = tableBlockOf(editor, tableNodeKey);
  const installed = hasPlugin(editor, 'table');
  const isSelected =
    installed && readActiveTableSelection(editor)?.tableKey === table?.key;
  const at =
    singleCell !== undefined && table && !isSelected
      ? { at: table.key }
      : undefined;
  return {
    authoredPreview: readAuthoredViewState(editor).authoredPreview,
    canSubdivide:
      installed &&
      singleCell !== false &&
      tableCanSplit(editor, { columns: 2 }),
    canUnmerge: installed && tableCanSplit(editor),
    columns: table ? TableMap.get(table.node).width : 0,
    element: table?.node ?? (null as TableElement | null),
    installed,
    isGridLocked: !!table && isTableGridLocked(table.node),
    lockState: installed
      ? tableLockState(editor, at)
      : UNLOCKED_TABLE_LOCK_STATE,
    tableKey: table?.key,
  };
}

const readDocRtl = () =>
  typeof document !== 'undefined' &&
  (document.documentElement.dir || document.body?.dir || '').toLowerCase() ===
    'rtl';

/** Reads what a toolbar can do with the table around the selection, or with one that it names. */
export function useTableToolbarState(options: Options = {}) {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const [copied, setCopied] = useState<'csv' | 'markdown' | null>(null);
  const [rtl, setRtl] = useState(readDocRtl);
  const { element, lockState, ...state } = useEditorSelector(
    (current) => readToolbar(current, options),
    {
      dependsOn: ['selection', 'document', 'configuration'],
      equalityFn: ({ element: a, ...own }, { element: b, ...other }) =>
        sameTableShape(a, b) && sameJson(own, other),
    }
  );
  const { singleCell } = options;
  const rows = element?.children.length ?? 0;
  const tableSelected = element !== null;
  const isDisabled = readOnly || state.authoredPreview;
  const canMutateTable = tableSelected && !state.isGridLocked && !isDisabled;
  // A floating toolbar stays open over a suggested change, and leaves it to the locks of the selection.
  const canEdit =
    singleCell === undefined ? canMutateTable : tableSelected && !isDisabled;
  const canSplit = canEdit && singleCell !== false && state.canSubdivide;
  const canSplitRows = canSplit && !lockState.splitCellRowsLocked;
  const canSplitColumns = canSplit && !lockState.splitCellColumnsLocked;
  return {
    canAlignCell: canMutateTable && !lockState.cellFormatLocked,
    canDeleteCol: canEdit && state.columns > 1 && !lockState.columnDeleteLocked,
    canDeleteRow: canEdit && rows > 1 && !lockState.rowDeleteLocked,
    canDeleteTable: canEdit && !lockState.tableContainsLocked,
    canFormatCell:
      !state.isGridLocked && !isDisabled && !lockState.cellFormatLocked,
    canInsertColAfter: canEdit && !lockState.columnInsertAfterLocked,
    canInsertColBefore: canEdit && !lockState.columnInsertBeforeLocked,
    canInsertRowAfter: canEdit && !lockState.rowInsertAfterLocked,
    canInsertRowBefore: canEdit && !lockState.rowInsertBeforeLocked,
    canMerge:
      canEdit && singleCell !== true && !lockState.selectionContentLocked,
    canMutateTable,
    canSort: canMutateTable && rows > 1 && !lockState.sortLocked,
    canSplitCell: canSplitRows || canSplitColumns,
    canSplitColumns,
    canSplitRows,
    canStyleTable: canMutateTable && !lockState.tableLocked,
    canUnmerge: canEdit && state.canUnmerge && !lockState.unmergeLocked,
    copied,
    copy: (format: 'csv' | 'markdown') => {
      const text =
        editor &&
        state.tableKey &&
        tableSerialize(editor, { at: state.tableKey, format });
      if (text) {
        void navigator.clipboard?.writeText(text.replaceAll('\r\n', '\n'));
      }
      setCopied(format);
    },
    element,
    installed: state.installed,
    isDisabled,
    lockState,
    refreshRtl: () => setRtl(readDocRtl()),
    rtl,
    tableSelected,
  };
}
