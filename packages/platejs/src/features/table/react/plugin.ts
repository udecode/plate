import {
  TableCellPlugin,
  TablePlugin as CoreTablePlugin,
  TableRowPlugin as CoreTableRowPlugin,
  tablePasteCells,
  type TablePluginOptions,
} from '..';
import { definePlugin, type Editor, keymap, provide } from '../../../core';
import {
  domEvents,
  isComposingKeyEvent,
  resolveDOMNode,
  resolveWindow,
  usesAppleDOMHotkeys,
  viewFacet,
} from '../../../dom';
import {
  isPaneFixed,
  isRtlDomElement,
  readActiveTableSelection,
} from './dom-utils';
import {
  ARROWS,
  extendCellSelection,
  navigateTable,
  selectAllInTable,
  writeSelectedCells,
} from './navigate';
import { syncTables } from './passive-table';
import { startCellDrag } from './selection-drag';

const isArrow = (key: string): key is keyof typeof ARROWS =>
  Object.hasOwn(ARROWS, key);

/** The key as it reads from left to right. */
function logicalKey(editor: Editor, key: string) {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return key;
  const view = readActiveTableSelection(editor);
  if (!view || !isRtlDomElement(resolveDOMNode(editor, view.tableKey))) {
    return key;
  }
  return key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
}

function runTableKey(editor: Editor, event: KeyboardEvent): boolean {
  const { altKey, ctrlKey, metaKey, shiftKey } = event;
  // Android and some input methods send no key.
  const key = logicalKey(editor, event.key ?? '');
  const isApple = usesAppleDOMHotkeys(resolveWindow(editor) ?? undefined);
  const isPlain = !altKey && !ctrlKey && !metaKey;
  const isOption = altKey && !ctrlKey && !metaKey && isApple;
  const isMod = !altKey && !shiftKey && (isApple ? metaKey : ctrlKey);
  if (isMod && key.toLowerCase() === 'a') return selectAllInTable(editor);
  if (isPlain && shiftKey && isArrow(key)) {
    return extendCellSelection(editor, key);
  }
  const isVertical = key === 'ArrowUp' || key === 'ArrowDown';
  return (
    (isPlain || (isOption && isVertical)) &&
    (!shiftKey || key === 'Tab') &&
    (isArrow(key) ||
      ['Enter', 'Escape', 'Tab'].includes(key) ||
      isComposingKeyEvent(event)) &&
    !!navigateTable(editor, event, key)
  );
}

const tabKey = (shiftKey: boolean) => ({
  handler: ({ editor }: Readonly<{ editor: Editor }>) =>
    navigateTable(editor, { shiftKey }, 'Tab') ?? false,
  keys: shiftKey ? 'shift+tab' : 'tab',
  priority: 10,
});

/** React plugin for table rows, with selection of cells by dragging across them. */
export const TableRowPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [TableCellPlugin, domEvents({ mousedown: startCellDrag })],
    key: CoreTableRowPlugin.key,
    options: {},
    requires: [CoreTableRowPlugin, TableCellPlugin],
  });

/** React plugin for table blocks with column widths, keyboard navigation and cell selection. */
export const TablePlugin =
  /*#__PURE__*/
  definePlugin<TablePluginOptions>({
    build: () => [
      keymap(CoreTablePlugin.key, { tab: tabKey(false), untab: tabKey(true) }),
      provide(viewFacet, syncTables),
      domEvents({
        copy: writeSelectedCells,
        cut: writeSelectedCells,
        keydown: ({ editor, event, mounted }) =>
          !event.defaultPrevented &&
          !editor.readOnly &&
          // Tab adds a row after the last cell. The other keys only select.
          !(event.key === 'Tab' && isPaneFixed(mounted)) &&
          !event.isComposing &&
          runTableKey(editor, event),
        paste: ({ editor, event, mounted }) =>
          !event.defaultPrevented &&
          !isPaneFixed(mounted) &&
          !!event.clipboardData &&
          tablePasteCells(editor, event.clipboardData),
      }),
    ],
    key: CoreTablePlugin.key,
    options: {},
    requires: [CoreTablePlugin, TableRowPlugin],
  });
