import type { Descendant, ElementNode } from '../core/types';
import {
  type ExternalDocumentFormat,
  IMPORT_META,
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type ImportState,
  SAFE_REL_RE,
  type UnknownRecord,
  applyCustomMarkMapper,
  applyCustomNodeMapper,
  applyListPropsToBlock,
  applyStandardMark,
  createFallbackBlocks,
  createImportedElement,
  incrementNodeCount,
  isBlockElement,
  isRecord,
  isTextNode,
  readArrayField,
  readBooleanField,
  readOptionalStringField,
  readPositiveNumber,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  runImportPipeline,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';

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

const TEXT_STYLE_KEYS = [
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
] as const;

const resolvePmAlias = (type: string): string =>
  Object.hasOwn(PM_TYPE_ALIASES, type) ? PM_TYPE_ALIASES[type] : type;

export type PmExtraNodeConverter = (
  state: ImportState,
  sourceType: string,
  rawNode: UnknownRecord,
  nodePath: string,
  rawChildren: readonly unknown[],
  convertNodes: (
    nodes: unknown,
    path: string,
    listIndent: number,
    inlineContext?: boolean
  ) => Descendant[],
  convertNode: (
    rawNode: unknown,
    nodePath: string,
    listIndent: number,
    inlineContext?: boolean
  ) => Descendant[]
) => Descendant[] | undefined;

export const readPmAttrs = (
  state: ImportState,
  node: UnknownRecord,
  path: string,
  sourceType: string,
  allowedKeys?: string
): UnknownRecord => {
  if (node.attrs == null) return {};
  if (!isRecord(node.attrs)) {
    recordDiagnostic(state, 'dropped-property', `${path}.attrs`, sourceType);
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

const warnDroppedNodeMarks = (
  state: ImportState,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string
): void => {
  if (!Array.isArray(rawNode.marks) || rawNode.marks.length === 0) return;
  for (let index = 0; index < rawNode.marks.length; index += 1) {
    const rawMark = rawNode.marks[index];
    const markType =
      isRecord(rawMark) && typeof rawMark.type === 'string'
        ? rawMark.type
        : sourceType;
    recordDiagnostic(
      state,
      'dropped-mark',
      `${nodePath}.marks[${index}]`,
      markType
    );
  }
};

const collectFallbackCodeText = (node: UnknownRecord): string => {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  return node.content
    .map((child) => (isRecord(child) ? collectFallbackCodeText(child) : ''))
    .join('');
};

const wrapListItemRuns = (
  state: ImportState,
  nodes: readonly Descendant[],
  itemPath: string,
  itemType: string
): ElementNode[] => {
  const blocks: ElementNode[] = [];
  let inlineRun: Descendant[] = [];

  const flushInline = () => {
    if (inlineRun.length === 0) return;
    blocks.push(
      createImportedElement(
        'paragraph',
        itemPath,
        itemType,
        undefined,
        inlineRun
      ) as ElementNode
    );
    inlineRun = [];
  };

  for (const node of nodes) {
    if (isBlockElement(node, state)) {
      flushInline();
      blocks.push(node);
    } else {
      inlineRun.push(node);
    }
  }
  flushInline();
  return blocks;
};

export const importPmDocument = (
  format: ExternalDocumentFormat,
  input: unknown,
  options: ImportExternalDocumentOptions | undefined,
  extraNode?: PmExtraNodeConverter
): ImportExternalDocumentResult =>
  runImportPipeline(
    format,
    input,
    options,
    isRecord(input) &&
      input.type === 'doc' &&
      (input.content === undefined || Array.isArray(input.content)),
    (state) => {
      warnUnknownKeys(
        state,
        input as UnknownRecord,
        '$',
        format,
        'content type'
      );

      const readPmMarks = (rawMarks: unknown, path: string) => {
        const marks: UnknownRecord = { [IMPORT_META]: [path, 'text'] };
        let linkMark:
          | { href: unknown; path: string; target?: string }
          | undefined;

        if (rawMarks != null && !Array.isArray(rawMarks)) {
          recordDiagnostic(state, 'dropped-mark', `${path}.marks`, 'text');
        } else if (Array.isArray(rawMarks)) {
          for (let index = 0; index < rawMarks.length; index += 1) {
            const rawMark = rawMarks[index];
            const markPath = `${path}.marks[${index}]`;
            if (!isRecord(rawMark) || typeof rawMark.type !== 'string') {
              recordDiagnostic(state, 'dropped-mark', markPath, 'mark');
              continue;
            }
            const markType = rawMark.type;
            warnUnknownKeys(state, rawMark, markPath, markType, 'attrs type');
            const customMark = applyCustomMarkMapper(
              state,
              markType,
              rawMark,
              markPath
            );
            if (customMark) {
              Object.assign(marks, customMark);
            } else if (markType === 'link') {
              const attrs = readPmAttrs(
                state,
                rawMark,
                markPath,
                markType,
                'class href rel target'
              );
              const rel = readOptionalStringField(
                state,
                attrs.rel,
                `${markPath}.attrs.rel`,
                markType
              );
              if (rel && !SAFE_REL_RE.test(rel)) {
                recordDiagnostic(
                  state,
                  'dropped-property',
                  `${markPath}.attrs.rel`,
                  markType
                );
              }
              if (
                readOptionalStringField(
                  state,
                  attrs.class,
                  `${markPath}.attrs.class`,
                  markType
                )
              ) {
                recordDiagnostic(
                  state,
                  'dropped-property',
                  `${markPath}.attrs.class`,
                  markType
                );
              }
              linkMark = {
                href: attrs.href,
                path: `${markPath}.attrs`,
                target: readOptionalStringField(
                  state,
                  attrs.target,
                  `${markPath}.attrs.target`,
                  markType
                ),
              };
            } else if (markType === 'highlight') {
              const attrs = readPmAttrs(
                state,
                rawMark,
                markPath,
                markType,
                'color'
              );
              marks.highlight = true;
              if (attrs.color != null) marks.backgroundColor = attrs.color;
            } else if (markType === 'textStyle') {
              const attrs = readPmAttrs(
                state,
                rawMark,
                markPath,
                markType,
                'backgroundColor color fontFamily fontSize'
              );
              for (const key of TEXT_STYLE_KEYS) {
                if (attrs[key] != null) marks[key] = attrs[key];
              }
            } else if (applyStandardMark(marks, markType, state, markPath)) {
              readPmAttrs(state, rawMark, markPath, markType, '');
            } else {
              recordDiagnostic(state, 'dropped-mark', markPath, markType);
            }
          }
        }

        return { linkMark, marks };
      };

      const convertNode = (
        rawNode: unknown,
        nodePath: string,
        listIndent: number,
        inlineContext?: boolean
      ): Descendant[] => {
        if (!isRecord(rawNode) || typeof rawNode.type !== 'string') {
          recordDiagnostic(state, 'unsupported-node', nodePath, 'unknown');
          return [];
        }

        const sourceType = rawNode.type;
        const canonicalType = resolvePmAlias(sourceType);
        incrementNodeCount(state, nodePath, sourceType);

        const childrenPath = `${nodePath}.content`;
        const rawChildren = Array.isArray(rawNode.content)
          ? rawNode.content
          : [];
        const customNodes = applyCustomNodeMapper(
          state,
          sourceType,
          rawNode,
          nodePath,
          rawChildren.length > 0,
          (nodes) =>
            withDepth(state, nodePath, sourceType, () =>
              convertNodes(nodes, childrenPath, listIndent, inlineContext)
            ),
          inlineContext
        );
        if (customNodes) return customNodes;

        if (canonicalType === 'text' || canonicalType === 'hardBreak') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            canonicalType === 'text'
              ? 'attrs marks text type'
              : 'attrs marks type'
          );
          readPmAttrs(state, rawNode, nodePath, sourceType, '');
          const { linkMark, marks } = readPmMarks(rawNode.marks, nodePath);
          const leaf = {
            ...marks,
            text:
              canonicalType === 'text'
                ? readStringField(
                    state,
                    rawNode.text,
                    `${nodePath}.text`,
                    sourceType
                  )
                : '\n',
          } as Descendant;
          return [
            linkMark
              ? createImportedElement(
                  'link',
                  linkMark.path,
                  'link',
                  { target: linkMark.target, url: linkMark.href },
                  [leaf],
                  { url: 'href' }
                )
              : leaf,
          ];
        }

        warnUnknownKeys(
          state,
          rawNode,
          nodePath,
          sourceType,
          'attrs content marks text type'
        );
        if (rawNode.marks != null && !Array.isArray(rawNode.marks)) {
          recordDiagnostic(
            state,
            'dropped-mark',
            `${nodePath}.marks`,
            sourceType
          );
        } else {
          warnDroppedNodeMarks(state, rawNode, nodePath, sourceType);
        }
        if (rawNode.content != null && !Array.isArray(rawNode.content)) {
          recordDiagnostic(state, 'dropped-property', childrenPath, sourceType);
        }

        if (canonicalType === 'paragraph' || canonicalType === 'heading') {
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          const attrs = readPmAttrs(
            state,
            rawNode,
            nodePath,
            sourceType,
            canonicalType === 'heading' ? 'level textAlign' : 'textAlign'
          );
          return [
            createImportedElement(
              canonicalType,
              nodePath,
              sourceType,
              {
                level:
                  canonicalType === 'heading' ? (attrs.level ?? 1) : undefined,
                textAlign: attrs.textAlign,
              },
              convertNodes(rawChildren, childrenPath, listIndent, true),
              canonicalType === 'heading'
                ? { level: 'attrs.level', textAlign: 'attrs.textAlign' }
                : { textAlign: 'attrs.textAlign' }
            ),
          ];
        }
        if (canonicalType === 'blockquote') {
          readPmAttrs(state, rawNode, nodePath, sourceType, '');
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          return [
            createImportedElement(
              canonicalType,
              nodePath,
              sourceType,
              undefined,
              withDepth(state, nodePath, sourceType, () =>
                convertNodes(rawChildren, childrenPath, 0)
              )
            ),
          ];
        }
        if (canonicalType === 'codeBlock') {
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          const attrs = readPmAttrs(
            state,
            rawNode,
            nodePath,
            sourceType,
            'language params'
          );
          const langKey = attrs.language !== undefined ? 'language' : 'params';
          const codeText = rawChildren
            .map((child, childIndex) => {
              const childPath = `${childrenPath}[${childIndex}]`;
              if (!isRecord(child)) {
                recordDiagnostic(
                  state,
                  'unsupported-node',
                  childPath,
                  'unknown'
                );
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
              recordDiagnostic(
                state,
                'fallback-block',
                childPath,
                rawChildType
              );
              return collectFallbackCodeText(child);
            })
            .join('');
          return [
            createImportedElement(
              canonicalType,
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
        }
        if (canonicalType === 'horizontalRule') {
          readPmAttrs(state, rawNode, nodePath, sourceType, '');
          if (rawChildren.length > 0) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          return [createImportedElement(canonicalType, nodePath, sourceType)];
        }
        if (canonicalType === 'image') {
          if (rawChildren.length > 0) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          const attrs = readPmAttrs(
            state,
            rawNode,
            nodePath,
            sourceType,
            'alt src title width'
          );
          return [
            createImportedElement(
              canonicalType,
              nodePath,
              sourceType,
              {
                alt: readOptionalStringField(
                  state,
                  attrs.alt,
                  `${nodePath}.attrs.alt`,
                  sourceType
                ),
                url: attrs.src,
                width: readPositiveWidth(
                  state,
                  attrs.width,
                  `${nodePath}.attrs.width`,
                  sourceType,
                  true
                ),
              },
              [
                {
                  text: readStringField(
                    state,
                    attrs.title,
                    `${nodePath}.attrs.title`,
                    sourceType
                  ),
                },
              ],
              { url: 'attrs.src' }
            ),
          ];
        }
        if (
          canonicalType === 'bulletList' ||
          canonicalType === 'orderedList' ||
          canonicalType === 'taskList'
        ) {
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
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
          readBooleanField(
            state,
            attrs.tight,
            `${nodePath}.attrs.tight`,
            sourceType
          );
          const startKey = attrs.start !== undefined ? 'start' : 'order';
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
            for (
              let itemIndex = 0;
              itemIndex < rawChildren.length;
              itemIndex += 1
            ) {
              const rawItem = rawChildren[itemIndex];
              const itemPath = `${childrenPath}[${itemIndex}]`;
              if (!isRecord(rawItem) || typeof rawItem.type !== 'string') {
                recordDiagnostic(
                  state,
                  'unsupported-node',
                  itemPath,
                  'unknown'
                );
                continue;
              }
              incrementNodeCount(state, itemPath, rawItem.type);

              const rawItemChildren = Array.isArray(rawItem.content)
                ? rawItem.content
                : [];
              const customItem = applyCustomNodeMapper(
                state,
                rawItem.type,
                rawItem,
                itemPath,
                rawItemChildren.length > 0,
                (nodes) =>
                  withDepth(state, itemPath, rawItem.type as string, () =>
                    convertNodes(nodes, `${itemPath}.content`, nextIndent)
                  )
              );
              if (customItem) {
                listConverted.push(...customItem);
                continue;
              }

              if (!PM_LIST_ITEM_RE.test(rawItem.type)) {
                recordDiagnostic(
                  state,
                  'fallback-block',
                  itemPath,
                  rawItem.type
                );
              }
              warnUnknownKeys(
                state,
                rawItem,
                itemPath,
                rawItem.type,
                'attrs content marks type'
              );
              warnDroppedNodeMarks(state, rawItem, itemPath, rawItem.type);
              readArrayField(
                state,
                rawItem.content,
                `${itemPath}.content`,
                rawItem.type
              );

              const isTask = listType === 'task' || rawItem.type === 'taskItem';
              const itemAttrs = readPmAttrs(
                state,
                rawItem,
                itemPath,
                rawItem.type,
                isTask ? 'checked' : ''
              );
              const checkedVal = isTask
                ? (readBooleanField(
                    state,
                    itemAttrs.checked,
                    `${itemPath}.attrs.checked`,
                    rawItem.type
                  ) ?? false)
                : undefined;
              const rawConverted = convertNodes(
                rawItemChildren,
                `${itemPath}.content`,
                nextIndent
              );
              const itemBlocks = wrapListItemRuns(
                state,
                rawConverted,
                itemPath,
                rawItem.type
              );
              const blocksToEmit =
                itemBlocks.length > 0
                  ? itemBlocks
                  : [
                      createImportedElement(
                        'paragraph',
                        itemPath,
                        rawItem.type
                      ) as ElementNode,
                    ];
              let markedFirst = false;
              for (const block of blocksToEmit) {
                if (!markedFirst && !block.listType) {
                  markedFirst = true;
                  listConverted.push(
                    applyListPropsToBlock(
                      state,
                      block,
                      {
                        checked: checkedVal,
                        indent: nextIndent,
                        listStart,
                        listType: isTask ? 'task' : listType,
                      },
                      itemPath,
                      rawItem.type
                    )
                  );
                  listStart = undefined;
                } else if (!block.listType && block.indent === undefined) {
                  listConverted.push(
                    applyListPropsToBlock(
                      state,
                      block,
                      { indent: nextIndent },
                      itemPath,
                      rawItem.type
                    )
                  );
                } else {
                  listConverted.push(block);
                }
              }
            }
          });
          return listConverted;
        }
        if (canonicalType === 'table') {
          readPmAttrs(state, rawNode, nodePath, sourceType, '');
          if (rawNode.text != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.text`,
              sourceType
            );
          }
          const extraTableBlocks: Descendant[] = [];
          const tableNode = withDepth(state, nodePath, sourceType, () => {
            let columnWidths: Array<number | null> | undefined;
            const rows = rawChildren.flatMap((rawRow, rowIndex) => {
              const rowPath = `${childrenPath}[${rowIndex}]`;
              if (!isRecord(rawRow) || typeof rawRow.type !== 'string') {
                recordDiagnostic(state, 'unsupported-node', rowPath, 'unknown');
                return [];
              }
              incrementNodeCount(state, rowPath, rawRow.type);
              const rawRowChildren = Array.isArray(rawRow.content)
                ? rawRow.content
                : [];
              const customRow = applyCustomNodeMapper(
                state,
                rawRow.type,
                rawRow,
                rowPath,
                rawRowChildren.length > 0,
                (nodes) =>
                  withDepth(state, rowPath, rawRow.type as string, () =>
                    convertNodes(nodes, `${rowPath}.content`, 0)
                  )
              );
              if (customRow) return customRow;

              if (!PM_ROW_RE.test(rawRow.type)) {
                const fallbackInner = convertNodes(
                  rawRowChildren,
                  `${rowPath}.content`,
                  0
                );
                extraTableBlocks.push(
                  ...createFallbackBlocks(
                    state,
                    rawRow.type,
                    rowPath,
                    fallbackInner
                  )
                );
                return [];
              }

              warnUnknownKeys(
                state,
                rawRow,
                rowPath,
                rawRow.type,
                'attrs content marks type'
              );
              warnDroppedNodeMarks(state, rawRow, rowPath, rawRow.type);
              readPmAttrs(state, rawRow, rowPath, rawRow.type, '');
              readArrayField(
                state,
                rawRow.content,
                `${rowPath}.content`,
                rawRow.type
              );

              const rowWidths: Array<number | null> = [];
              const cells = rawRowChildren.flatMap((rawCell, cellIndex) => {
                const cellPath = `${rowPath}.content[${cellIndex}]`;
                if (!isRecord(rawCell) || typeof rawCell.type !== 'string') {
                  recordDiagnostic(
                    state,
                    'unsupported-node',
                    cellPath,
                    'unknown'
                  );
                  return [];
                }
                incrementNodeCount(state, cellPath, rawCell.type);
                const rawCellChildren = Array.isArray(rawCell.content)
                  ? rawCell.content
                  : [];
                const customCell = applyCustomNodeMapper(
                  state,
                  rawCell.type,
                  rawCell,
                  cellPath,
                  rawCellChildren.length > 0,
                  (nodes) =>
                    withDepth(state, cellPath, rawCell.type as string, () =>
                      convertNodes(nodes, `${cellPath}.content`, 0)
                    )
                );
                if (customCell) return customCell;

                if (!PM_CELL_RE.test(rawCell.type)) {
                  recordDiagnostic(
                    state,
                    'fallback-block',
                    cellPath,
                    rawCell.type
                  );
                }
                warnUnknownKeys(
                  state,
                  rawCell,
                  cellPath,
                  rawCell.type,
                  'attrs content marks type'
                );
                warnDroppedNodeMarks(state, rawCell, cellPath, rawCell.type);
                readArrayField(
                  state,
                  rawCell.content,
                  `${cellPath}.content`,
                  rawCell.type
                );

                const cellAttrs = readPmAttrs(
                  state,
                  rawCell,
                  cellPath,
                  rawCell.type,
                  'backgroundColor colspan colwidth rowspan'
                );
                const colSpan = readSpanOrStart(
                  state,
                  cellAttrs.colspan,
                  `${cellPath}.attrs.colspan`,
                  rawCell.type
                );
                const rowSpan = readSpanOrStart(
                  state,
                  cellAttrs.rowspan,
                  `${cellPath}.attrs.rowspan`,
                  rawCell.type
                );
                const spanCount = colSpan ?? 1;
                if (Array.isArray(cellAttrs.colwidth)) {
                  if (cellAttrs.colwidth.length > spanCount) {
                    recordDiagnostic(
                      state,
                      'dropped-property',
                      `${cellPath}.attrs.colwidth`,
                      rawCell.type
                    );
                  }
                  for (let c = 0; c < spanCount; c += 1) {
                    const width = cellAttrs.colwidth[c];
                    const positiveWidth = readPositiveNumber(width);
                    if (positiveWidth !== undefined) {
                      rowWidths.push(positiveWidth);
                    } else if (width == null || width === 0) {
                      rowWidths.push(null);
                    } else {
                      recordDiagnostic(
                        state,
                        'dropped-property',
                        `${cellPath}.attrs.colwidth[${c}]`,
                        rawCell.type
                      );
                      rowWidths.push(null);
                    }
                  }
                } else if (cellAttrs.colwidth == null) {
                  for (let c = 0; c < spanCount; c += 1) {
                    rowWidths.push(null);
                  }
                } else {
                  recordDiagnostic(
                    state,
                    'dropped-property',
                    `${cellPath}.attrs.colwidth`,
                    rawCell.type
                  );
                  for (let c = 0; c < spanCount; c += 1) {
                    rowWidths.push(null);
                  }
                }
                return [
                  createImportedElement(
                    'tableCell',
                    cellPath,
                    rawCell.type,
                    {
                      backgroundColor: cellAttrs.backgroundColor,
                      colSpan,
                      header: /header$/iu.test(rawCell.type) ? true : undefined,
                      rowSpan,
                    },
                    convertNodes(rawCellChildren, `${cellPath}.content`, 0),
                    { backgroundColor: 'attrs.backgroundColor' }
                  ),
                ];
              });
              if (!columnWidths && rowWidths.some((w) => w !== null)) {
                columnWidths = rowWidths;
              }
              return [
                createImportedElement(
                  'tableRow',
                  rowPath,
                  rawRow.type,
                  undefined,
                  cells
                ),
              ];
            });

            return createImportedElement(
              canonicalType,
              nodePath,
              sourceType,
              columnWidths ? { columnWidths } : undefined,
              rows
            );
          });
          return [tableNode, ...extraTableBlocks];
        }

        const extraConverted = extraNode?.(
          state,
          sourceType,
          rawNode,
          nodePath,
          rawChildren,
          convertNodes,
          convertNode
        );
        if (extraConverted) return extraConverted;
        if (rawChildren.length > 0) {
          const inner = withDepth(state, nodePath, sourceType, () =>
            convertNodes(rawChildren, childrenPath, 0, inlineContext)
          );
          if (inlineContext) {
            recordDiagnostic(state, 'fallback-block', nodePath, sourceType);
            return inner;
          }
          return createFallbackBlocks(state, sourceType, nodePath, inner);
        }
        if (typeof rawNode.text === 'string' && rawNode.text) {
          return createFallbackBlocks(state, sourceType, nodePath, [
            { text: rawNode.text },
          ]);
        }
        recordDiagnostic(state, 'unsupported-node', nodePath, sourceType);
        return [];
      };

      const convertNodes = (
        rawNodes: unknown,
        path: string,
        listIndent: number,
        inlineContext?: boolean
      ): Descendant[] => {
        if (!Array.isArray(rawNodes)) return [];
        const converted: Descendant[] = [];
        for (let index = 0; index < rawNodes.length; index += 1) {
          converted.push(
            ...convertNode(
              rawNodes[index],
              `${path}[${index}]`,
              listIndent,
              inlineContext
            )
          );
        }
        return converted;
      };

      const result = convertNodes(
        (input as UnknownRecord).content,
        '$.content',
        0
      );
      return result.length === 1 &&
        isTextNode(result[0]) &&
        result[0].text === ''
        ? []
        : result;
    }
  );
