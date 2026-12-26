import type { Descendant } from '../core/types';
import {
  collectRawPlainText,
  createFallbackBlocks,
  createImportedElement,
  dropProp,
  emitListItemBlocks,
  incrementNodeCount,
  isRecord,
  pickKey,
  readArrayField,
  readBooleanField,
  readOptionalStringField,
  readSpanOrStart,
  readStringField,
  readWidthEntry,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

const PM_LIST_ITEM_RE = /^(?:li|listItem|list_item|taskItem|task_item)$/u;
const PM_ROW_RE = /^(?:tableRow|table_row|tr)$/u;
const PM_CELL_RE = /^(?:tableCell|tableHeader|table_cell|table_header|td|th)$/u;

const PM_TYPE_ALIASES: Readonly<Record<string, string>> = {
  bullet_list: 'bulletList',
  code_block: 'codeBlock',
  hard_break: 'hardBreak',
  horizontal_rule: 'horizontalRule',
  ordered_list: 'orderedList',
};

export type PmConvertNodes = (
  nodes: unknown,
  path: string,
  listIndent: number,
  inlineContext?: boolean
) => Descendant[];

export const resolvePmAlias = (type: string): string =>
  Object.hasOwn(PM_TYPE_ALIASES, type) ? PM_TYPE_ALIASES[type] : type;

export const readPmAttrs = (
  state: ImportState,
  node: UnknownRecord,
  path: string,
  sourceType: string,
  allowedKeys?: string
): UnknownRecord => {
  if (node.attrs == null) return {};
  if (!isRecord(node.attrs)) {
    dropProp(state, `${path}.attrs`, sourceType);
    return {};
  }
  if (allowedKeys !== undefined) {
    warnUnknownKeys(
      state,
      node.attrs,
      `${path}.attrs`,
      sourceType,
      allowedKeys
    );
  }
  return node.attrs;
};

export const warnDroppedNodeMarks = (
  state: ImportState,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string
): void => {
  if (!Array.isArray(rawNode.marks) || rawNode.marks.length === 0) return;
  for (let i = 0; i < rawNode.marks.length; i += 1) {
    const rawMark = rawNode.marks[i];
    const markType =
      isRecord(rawMark) && typeof rawMark.type === 'string'
        ? rawMark.type
        : sourceType;
    recordDiagnostic(
      state,
      'dropped-mark',
      `${nodePath}.marks[${i}]`,
      markType
    );
  }
};

export const convertPmCodeBlock = (
  state: ImportState,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string,
  rawChildren: readonly unknown[]
): Descendant[] => {
  const childrenPath = `${nodePath}.content`;
  const attrs = readPmAttrs(
    state,
    rawNode,
    nodePath,
    sourceType,
    'language params'
  );
  const langKey = pickKey(attrs, 'language', 'params');
  const codeText = rawChildren
    .map((child, childIndex) => {
      const childPath = `${childrenPath}[${childIndex}]`;
      if (!isRecord(child)) {
        recordDiagnostic(state, 'unsupported-node', childPath, 'unknown');
        return '';
      }
      const rawChildType =
        typeof child.type === 'string' ? child.type : 'unknown';
      incrementNodeCount(state, childPath, rawChildType);
      if (Array.isArray(child.marks) && child.marks.length > 0) {
        recordDiagnostic(
          state,
          'dropped-mark',
          `${childPath}.marks`,
          sourceType
        );
      }
      const childType = resolvePmAlias(rawChildType);
      if (childType === 'hardBreak') {
        warnUnknownKeys(
          state,
          child,
          childPath,
          rawChildType,
          'attrs marks type'
        );
        return '\n';
      }
      if (childType === 'text') {
        warnUnknownKeys(
          state,
          child,
          childPath,
          rawChildType,
          'attrs marks text type'
        );
        readPmAttrs(state, child, childPath, rawChildType, '');
        return readStringField(
          state,
          child.text,
          `${childPath}.text`,
          rawChildType
        );
      }
      recordDiagnostic(state, 'fallback-block', childPath, rawChildType);
      return collectRawPlainText(child, 'content');
    })
    .join('');

  return [
    createImportedElement(
      'codeBlock',
      nodePath,
      sourceType,
      {
        language: readOptionalStringField(
          state,
          attrs[langKey],
          `${nodePath}.attrs.${langKey}`,
          sourceType
        ),
      },
      [{ text: codeText }]
    ),
  ];
};

export const convertPmList = (
  state: ImportState,
  canonicalType: string,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string,
  rawChildren: readonly unknown[],
  listIndent: number,
  convertNodes: PmConvertNodes
): Descendant[] => {
  const childrenPath = `${nodePath}.content`;
  const listType =
    canonicalType === 'taskList'
      ? 'task'
      : canonicalType === 'orderedList'
        ? 'numbered'
        : 'bulleted';
  const attrs = readPmAttrs(
    state,
    rawNode,
    nodePath,
    sourceType,
    listType === 'numbered' ? 'order start tight' : 'tight'
  );
  readBooleanField(state, attrs.tight, `${nodePath}.attrs.tight`, sourceType);
  const startKey = pickKey(attrs, 'start', 'order');
  let listStart =
    listType === 'numbered'
      ? readSpanOrStart(
          state,
          attrs[startKey],
          `${nodePath}.attrs.${startKey}`,
          sourceType
        )
      : undefined;
  const nextIndent = listIndent + 1;
  const listConverted: Descendant[] = [];

  withDepth(state, nodePath, sourceType, () => {
    for (let i = 0; i < rawChildren.length; i += 1) {
      const itemPath = `${childrenPath}[${i}]`;
      listConverted.push(
        ...dispatchTypedNode(
          state,
          rawChildren[i],
          itemPath,
          (nodes, _rec, itemType) =>
            withDepth(state, itemPath, itemType, () =>
              convertNodes(nodes, `${itemPath}.content`, nextIndent)
            ),
          (rawItem, itemType) => {
            if (!PM_LIST_ITEM_RE.test(itemType)) {
              recordDiagnostic(state, 'fallback-block', itemPath, itemType);
            }
            warnUnknownKeys(
              state,
              rawItem,
              itemPath,
              itemType,
              'attrs content marks type'
            );
            warnDroppedNodeMarks(state, rawItem, itemPath, itemType);
            const rawItemChildren = readArrayField(
              state,
              rawItem.content,
              `${itemPath}.content`,
              itemType
            );
            const isTask = listType === 'task' || itemType === 'taskItem';
            const itemAttrs = readPmAttrs(
              state,
              rawItem,
              itemPath,
              itemType,
              isTask ? 'checked' : ''
            );
            const checked = isTask
              ? (readBooleanField(
                  state,
                  itemAttrs.checked,
                  `${itemPath}.attrs.checked`,
                  itemType
                ) ?? false)
              : undefined;
            const rawConverted = convertNodes(
              rawItemChildren,
              `${itemPath}.content`,
              nextIndent
            );
            const { blocks, consumedStart } = emitListItemBlocks(
              state,
              rawConverted,
              {
                checked,
                indent: nextIndent,
                listStart,
                listType: isTask ? 'task' : listType,
              },
              itemPath,
              itemType
            );
            if (consumedStart) listStart = undefined;
            return blocks;
          }
        )
      );
    }
  });
  return listConverted;
};

const convertPmTableCell = (
  state: ImportState,
  rawCellInput: unknown,
  cellPath: string,
  rowWidths: Array<number | null>,
  convertNodes: PmConvertNodes
): Descendant[] =>
  dispatchTypedNode(
    state,
    rawCellInput,
    cellPath,
    (nodes, _rec, cellType) =>
      withDepth(state, cellPath, cellType, () =>
        convertNodes(nodes, `${cellPath}.content`, 0)
      ),
    (rawCell, cellType) => {
      if (!PM_CELL_RE.test(cellType)) {
        recordDiagnostic(state, 'fallback-block', cellPath, cellType);
      }
      warnUnknownKeys(
        state,
        rawCell,
        cellPath,
        cellType,
        'attrs content marks type'
      );
      warnDroppedNodeMarks(state, rawCell, cellPath, cellType);
      const rawCellChildren = readArrayField(
        state,
        rawCell.content,
        `${cellPath}.content`,
        cellType
      );
      const cellAttrs = readPmAttrs(
        state,
        rawCell,
        cellPath,
        cellType,
        'backgroundColor colspan colwidth rowspan'
      );
      const colSpan = readSpanOrStart(
        state,
        cellAttrs.colspan,
        `${cellPath}.attrs.colspan`,
        cellType
      );
      const rowSpan = readSpanOrStart(
        state,
        cellAttrs.rowspan,
        `${cellPath}.attrs.rowspan`,
        cellType
      );
      const spanCount = colSpan ?? 1;
      const cw = cellAttrs.colwidth;
      if (Array.isArray(cw)) {
        if (cw.length > spanCount) {
          dropProp(state, `${cellPath}.attrs.colwidth`, cellType);
        }
        for (let c = 0; c < spanCount; c += 1) {
          rowWidths.push(
            readWidthEntry(
              state,
              cw[c],
              `${cellPath}.attrs.colwidth[${c}]`,
              cellType,
              true
            )
          );
        }
      } else {
        if (cw != null) dropProp(state, `${cellPath}.attrs.colwidth`, cellType);
        for (let c = 0; c < spanCount; c += 1) rowWidths.push(null);
      }
      return [
        createImportedElement(
          'tableCell',
          cellPath,
          cellType,
          {
            backgroundColor: cellAttrs.backgroundColor,
            colSpan,
            header: /header$/iu.test(cellType) ? true : undefined,
            rowSpan,
          },
          convertNodes(rawCellChildren, `${cellPath}.content`, 0),
          { backgroundColor: 'attrs.backgroundColor' }
        ),
      ];
    }
  );

export const convertPmTable = (
  state: ImportState,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string,
  rawChildren: readonly unknown[],
  convertNodes: PmConvertNodes
): Descendant[] => {
  readPmAttrs(state, rawNode, nodePath, sourceType, '');
  const extraBlocks: Descendant[] = [];
  const tableNode = withDepth(state, nodePath, sourceType, () => {
    let columnWidths: Array<number | null> | undefined;
    const rows = rawChildren.flatMap((rawRowInput, rowIndex) => {
      const rp = `${nodePath}.content[${rowIndex}]`;
      return dispatchTypedNode(
        state,
        rawRowInput,
        rp,
        (nodes, _rec, rt) =>
          withDepth(state, rp, rt, () =>
            convertNodes(nodes, `${rp}.content`, 0)
          ),
        (rawRow, rt) => {
          const rowKids = Array.isArray(rawRow.content) ? rawRow.content : [];
          if (!PM_ROW_RE.test(rt)) {
            const fb = convertNodes(rowKids, `${rp}.content`, 0);
            extraBlocks.push(...createFallbackBlocks(state, rt, rp, fb));
            return [];
          }
          warnUnknownKeys(state, rawRow, rp, rt, 'attrs content marks type');
          warnDroppedNodeMarks(state, rawRow, rp, rt);
          readPmAttrs(state, rawRow, rp, rt, '');
          readArrayField(state, rawRow.content, `${rp}.content`, rt);
          const rowWidths: Array<number | null> = [];
          const cells = rowKids.flatMap((c, i) =>
            convertPmTableCell(
              state,
              c,
              `${rp}.content[${i}]`,
              rowWidths,
              convertNodes
            )
          );
          if (!columnWidths && rowWidths.some((w) => w !== null)) {
            columnWidths = rowWidths;
          }
          return [createImportedElement('tableRow', rp, rt, undefined, cells)];
        }
      );
    });
    const props = columnWidths ? { columnWidths } : undefined;
    return createImportedElement('table', nodePath, sourceType, props, rows);
  });
  return [tableNode, ...extraBlocks];
};
