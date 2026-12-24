import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type UnknownRecord,
  acceptsIndent,
  applyCustomNodeMapper,
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  extractPlainText,
  incrementNodeCount,
  isElementNode,
  isRecord,
  isTextNode,
  readArrayField,
  readBooleanField,
  readColumnWidths,
  readOptionalStringField,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  readTextMarks,
  recordDiagnostic,
  runImportPipeline,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';

const BLOCKNOTE_CSS_MAP: Readonly<Record<string, string>> = {
  backgroundColor: 'backgroundColor',
  textColor: 'color',
};

const TEXT_BLOCK_BASE_KEYS = 'backgroundColor textAlignment textColor';
const MEDIA_BLOCK_KEYS =
  'backgroundColor caption name previewWidth showPreview textAlignment url';

const applyBlockTextColor = (
  nodes: readonly Descendant[],
  color: unknown,
  path: string,
  sourceType: string
): Descendant[] => {
  if (!color || color === 'default') return [...nodes];
  if (nodes.length === 0) {
    return [
      {
        [IMPORT_META]: [path, sourceType],
        color,
        text: '',
      } as unknown as Descendant,
    ];
  }
  return nodes.map((node) => {
    if (isTextNode(node)) {
      return node.color === undefined ? { ...node, color } : node;
    }
    if (isElementNode(node)) {
      return {
        ...node,
        children: applyBlockTextColor(node.children, color, path, sourceType),
      };
    }
    return node;
  });
};

const readBlockColor = (props: UnknownRecord, key: string): unknown => {
  const value = props[key];
  return value == null || value === '' || value === 'default'
    ? undefined
    : value;
};

const readBlockTextAlign = (props: UnknownRecord): unknown => {
  const value = props.textAlignment;
  return value == null || value === '' || value === 'left' ? undefined : value;
};

const hasNonEmptyContent = (content: unknown): boolean =>
  (typeof content === 'string' && content.length > 0) ||
  (Array.isArray(content) && content.length > 0) ||
  isRecord(content);

/** Import a BlockNote JSON `Block[]` document into canonical Plate v54 format. */
export function importBlockNote(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return runImportPipeline(
    'blocknote',
    input,
    options,
    Array.isArray(input),
    (state) => {
      const warnDroppedBackgroundColor = (
        props: UnknownRecord,
        blockPath: string,
        sourceType: string
      ) => {
        if (readBlockColor(props, 'backgroundColor') !== undefined) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${blockPath}.props.backgroundColor`,
            sourceType
          );
        }
      };

      const warnDroppedTextAlignment = (
        props: UnknownRecord,
        blockPath: string,
        sourceType: string
      ) => {
        if (readBlockTextAlign(props) !== undefined) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${blockPath}.props.textAlignment`,
            sourceType
          );
        }
      };

      const warnDroppedIndent = (
        indentDepth: number,
        blockPath: string,
        sourceType: string,
        plateType: string
      ) => {
        if (indentDepth > 0 && !acceptsIndent(state, plateType)) {
          recordDiagnostic(
            state,
            'dropped-property',
            blockPath,
            sourceType,
            'lossy',
            'indent'
          );
        }
      };

      const convertInlineContent = (
        raw: unknown,
        path: string,
        sourceType = 'blocknote'
      ): Descendant[] => {
        if (typeof raw === 'string') return [{ text: raw }];
        if (raw == null) return [];
        if (!Array.isArray(raw)) {
          recordDiagnostic(state, 'dropped-property', path, sourceType);
          return [];
        }
        const converted: Descendant[] = [];

        for (let index = 0; index < raw.length; index += 1) {
          const item = raw[index];
          const itemPath = `${path}[${index}]`;
          if (typeof item === 'string') {
            converted.push({ text: item });
            continue;
          }
          if (!isRecord(item) || typeof item.type !== 'string') {
            recordDiagnostic(state, 'unsupported-node', itemPath, 'unknown');
            continue;
          }
          const itemType = item.type;
          incrementNodeCount(state, itemPath, itemType);
          const customNodes = applyCustomNodeMapper(
            state,
            itemType,
            item,
            itemPath,
            hasNonEmptyContent(item.content),
            (nodes) =>
              withDepth(state, itemPath, itemType, () =>
                convertInlineContent(nodes, `${itemPath}.content`, itemType)
              ),
            true
          );
          if (customNodes) {
            converted.push(...customNodes);
            continue;
          }

          if (itemType === 'text') {
            warnUnknownKeys(
              state,
              item,
              itemPath,
              itemType,
              'styles text type'
            );
            if (item.styles != null && !isRecord(item.styles)) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${itemPath}.styles`,
                itemType
              );
            }
            converted.push({
              ...(isRecord(item.styles)
                ? readTextMarks(
                    state,
                    item.styles,
                    `${itemPath}.styles`,
                    BLOCKNOTE_CSS_MAP,
                    true
                  )
                : undefined),
              text: readStringField(
                state,
                item.text,
                `${itemPath}.text`,
                itemType
              ),
            });
          } else if (itemType === 'link') {
            warnUnknownKeys(
              state,
              item,
              itemPath,
              itemType,
              'content href type'
            );
            converted.push(
              createImportedElement(
                itemType,
                itemPath,
                itemType,
                { url: item.href },
                withDepth(state, itemPath, itemType, () =>
                  convertInlineContent(
                    item.content,
                    `${itemPath}.content`,
                    itemType
                  )
                ),
                { url: 'href' }
              )
            );
          } else if (itemType === 'mention') {
            warnUnknownKeys(state, item, itemPath, itemType, 'props type');
            if (item.props != null && !isRecord(item.props)) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${itemPath}.props`,
                itemType
              );
            }
            const props = isRecord(item.props) ? item.props : {};
            warnUnknownKeys(
              state,
              props,
              `${itemPath}.props`,
              itemType,
              'id label user'
            );
            const label = readOptionalStringField(
              state,
              props.label,
              `${itemPath}.props.label`,
              itemType
            );
            const ref =
              readOptionalStringField(
                state,
                props.user,
                `${itemPath}.props.user`,
                itemType
              ) ??
              readOptionalStringField(
                state,
                props.id,
                `${itemPath}.props.id`,
                itemType
              ) ??
              label;
            converted.push(
              ...createMentionOrFallback(state, itemPath, itemType, ref, label)
            );
          } else if (hasNonEmptyContent(item.content)) {
            converted.push(
              ...withDepth(state, itemPath, itemType, () =>
                convertInlineContent(
                  item.content,
                  `${itemPath}.content`,
                  itemType
                )
              )
            );
            recordDiagnostic(state, 'fallback-block', itemPath, itemType);
          } else {
            recordDiagnostic(state, 'unsupported-node', itemPath, itemType);
          }
        }

        return converted;
      };

      const convertBlocks = (
        rawBlocks: unknown,
        path: string,
        indentDepth: number
      ): Descendant[] => {
        if (!Array.isArray(rawBlocks)) return [];
        const converted: Descendant[] = [];

        for (let index = 0; index < rawBlocks.length; index += 1) {
          const rawBlock = rawBlocks[index];
          const blockPath = `${path}[${index}]`;
          if (!isRecord(rawBlock) || typeof rawBlock.type !== 'string') {
            recordDiagnostic(state, 'unsupported-node', blockPath, 'unknown');
            continue;
          }
          const sourceType = rawBlock.type;
          incrementNodeCount(state, blockPath, sourceType);

          const rawChildren = Array.isArray(rawBlock.children)
            ? rawBlock.children
            : [];
          const hasAnyChildren =
            rawChildren.length > 0 || hasNonEmptyContent(rawBlock.content);
          const customNodes = applyCustomNodeMapper(
            state,
            sourceType,
            rawBlock,
            blockPath,
            hasAnyChildren,
            (nodes) =>
              withDepth(state, blockPath, sourceType, () => {
                const isInlineList =
                  nodes === rawBlock.content ||
                  nodes.some(
                    (entry) =>
                      typeof entry === 'string' ||
                      (isRecord(entry) && !Array.isArray(entry.children))
                  );
                return isInlineList
                  ? convertInlineContent(nodes, `${blockPath}.content`)
                  : convertBlocks(
                      nodes,
                      `${blockPath}.children`,
                      indentDepth + 1
                    );
              })
          );
          if (customNodes) {
            converted.push(...customNodes);
            continue;
          }

          warnUnknownKeys(
            state,
            rawBlock,
            blockPath,
            sourceType,
            'children content id props type'
          );

          const { id } = rawBlock;
          if (rawBlock.props != null && !isRecord(rawBlock.props)) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${blockPath}.props`,
              sourceType
            );
          }
          readArrayField(
            state,
            rawBlock.children,
            `${blockPath}.children`,
            sourceType
          );
          const props = isRecord(rawBlock.props) ? rawBlock.props : {};
          const convertNested = (nextDepth: number) =>
            rawChildren.length > 0
              ? withDepth(state, blockPath, sourceType, () =>
                  convertBlocks(rawChildren, `${blockPath}.children`, nextDepth)
                )
              : [];

          if (
            sourceType === 'paragraph' ||
            sourceType === 'heading' ||
            sourceType === 'bulletListItem' ||
            sourceType === 'numberedListItem' ||
            sourceType === 'checkListItem'
          ) {
            const extraKey =
              sourceType === 'heading'
                ? ' isToggleable level'
                : sourceType === 'numberedListItem'
                  ? ' start'
                  : sourceType === 'checkListItem'
                    ? ' checked'
                    : '';
            warnUnknownKeys(
              state,
              props,
              `${blockPath}.props`,
              sourceType,
              `${TEXT_BLOCK_BASE_KEYS}${extraKey}`
            );
            warnDroppedBackgroundColor(props, blockPath, sourceType);

            const inlineChildren = applyBlockTextColor(
              convertInlineContent(
                rawBlock.content,
                `${blockPath}.content`,
                sourceType
              ),
              readBlockColor(props, 'textColor'),
              `${blockPath}.props`,
              sourceType
            );

            if (sourceType === 'heading') {
              const level = props.level ?? 1;
              const isToggleable = readBooleanField(
                state,
                props.isToggleable,
                `${blockPath}.props.isToggleable`,
                sourceType
              );
              if (isToggleable === true) {
                warnDroppedIndent(
                  indentDepth,
                  blockPath,
                  sourceType,
                  'details'
                );
                warnDroppedTextAlignment(props, blockPath, sourceType);
                converted.push(
                  createImportedElement(
                    'details',
                    blockPath,
                    sourceType,
                    { id },
                    [
                      createImportedElement(
                        'summary',
                        blockPath,
                        sourceType,
                        {
                          level:
                            typeof level === 'number' &&
                            level >= 1 &&
                            level <= 6
                              ? level
                              : 1,
                        },
                        inlineChildren
                      ),
                      ...convertNested(0),
                    ]
                  )
                );
              } else {
                warnDroppedIndent(
                  indentDepth,
                  blockPath,
                  sourceType,
                  'heading'
                );
                converted.push(
                  createImportedElement(
                    sourceType,
                    blockPath,
                    sourceType,
                    { id, level, textAlign: readBlockTextAlign(props) },
                    inlineChildren,
                    { level: 'props.level', textAlign: 'props.textAlignment' }
                  ),
                  ...convertNested(indentDepth)
                );
              }
            } else {
              const checkedVal =
                sourceType === 'checkListItem'
                  ? (readBooleanField(
                      state,
                      props.checked,
                      `${blockPath}.props.checked`,
                      sourceType
                    ) ?? false)
                  : undefined;
              converted.push(
                createImportedElement(
                  'paragraph',
                  blockPath,
                  sourceType,
                  sourceType === 'paragraph'
                    ? {
                        id,
                        indent: indentDepth || undefined,
                        textAlign: readBlockTextAlign(props),
                      }
                    : {
                        checked: checkedVal,
                        id,
                        indent: indentDepth + 1,
                        listStart:
                          sourceType === 'numberedListItem'
                            ? readSpanOrStart(
                                state,
                                props.start,
                                `${blockPath}.props.start`,
                                sourceType
                              )
                            : undefined,
                        listType:
                          sourceType === 'numberedListItem'
                            ? 'numbered'
                            : sourceType === 'checkListItem'
                              ? 'task'
                              : 'bulleted',
                        textAlign: readBlockTextAlign(props),
                      },
                  inlineChildren,
                  { textAlign: 'props.textAlignment' }
                ),
                ...convertNested(indentDepth + 1)
              );
            }
          } else if (
            sourceType === 'toggleListItem' ||
            sourceType === 'quote'
          ) {
            warnUnknownKeys(
              state,
              props,
              `${blockPath}.props`,
              sourceType,
              TEXT_BLOCK_BASE_KEYS
            );
            warnDroppedBackgroundColor(props, blockPath, sourceType);

            const isQuote = sourceType === 'quote';
            warnDroppedIndent(
              indentDepth,
              blockPath,
              sourceType,
              isQuote ? 'blockquote' : 'details'
            );
            if (!isQuote) {
              warnDroppedTextAlignment(props, blockPath, sourceType);
            }

            const inlineChildren = applyBlockTextColor(
              convertInlineContent(
                rawBlock.content,
                `${blockPath}.content`,
                sourceType
              ),
              readBlockColor(props, 'textColor'),
              `${blockPath}.props`,
              sourceType
            );
            converted.push(
              createImportedElement(
                isQuote ? 'blockquote' : 'details',
                blockPath,
                sourceType,
                { id },
                [
                  createImportedElement(
                    isQuote ? 'paragraph' : 'summary',
                    blockPath,
                    sourceType,
                    isQuote
                      ? { textAlign: readBlockTextAlign(props) }
                      : undefined,
                    inlineChildren,
                    isQuote ? { textAlign: 'props.textAlignment' } : undefined
                  ),
                  ...convertNested(0),
                ]
              )
            );
          } else if (sourceType === 'codeBlock') {
            warnUnknownKeys(
              state,
              props,
              `${blockPath}.props`,
              sourceType,
              'language'
            );
            warnDroppedIndent(indentDepth, blockPath, sourceType, 'codeBlock');
            const inlineChildren = convertInlineContent(
              rawBlock.content,
              `${blockPath}.content`,
              sourceType
            );
            if (
              inlineChildren.some(
                (node) => isTextNode(node) && Object.keys(node).length > 1
              )
            ) {
              recordDiagnostic(
                state,
                'dropped-mark',
                `${blockPath}.content`,
                sourceType
              );
            }
            converted.push(
              createImportedElement(
                sourceType,
                blockPath,
                sourceType,
                {
                  id,
                  language: readOptionalStringField(
                    state,
                    props.language,
                    `${blockPath}.props.language`,
                    sourceType
                  ),
                },
                [{ text: extractPlainText(inlineChildren, state) }]
              ),
              ...convertNested(indentDepth)
            );
          } else if (sourceType === 'divider') {
            warnUnknownKeys(state, props, `${blockPath}.props`, sourceType, '');
            warnDroppedIndent(
              indentDepth,
              blockPath,
              sourceType,
              'horizontalRule'
            );
            converted.push(
              createImportedElement('horizontalRule', blockPath, sourceType, {
                id,
              }),
              ...convertNested(indentDepth)
            );
          } else if (sourceType === 'table') {
            warnUnknownKeys(
              state,
              props,
              `${blockPath}.props`,
              sourceType,
              'backgroundColor textColor'
            );
            warnDroppedBackgroundColor(props, blockPath, sourceType);
            if (readBlockColor(props, 'textColor') !== undefined) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.props.textColor`,
                sourceType
              );
            }
            warnDroppedIndent(indentDepth, blockPath, sourceType, 'table');
            converted.push(
              withDepth(state, blockPath, sourceType, () => {
                const { content } = rawBlock;
                if (!isRecord(content) || !Array.isArray(content.rows)) {
                  recordDiagnostic(
                    state,
                    'unsupported-node',
                    `${blockPath}.content`,
                    sourceType
                  );
                  return createImportedElement(
                    sourceType,
                    blockPath,
                    sourceType,
                    { id },
                    [
                      createImportedElement(
                        'tableRow',
                        blockPath,
                        'tableRow',
                        undefined,
                        [
                          createImportedElement(
                            'tableCell',
                            blockPath,
                            'tableCell'
                          ),
                        ]
                      ),
                    ]
                  );
                }
                warnUnknownKeys(
                  state,
                  content,
                  `${blockPath}.content`,
                  sourceType,
                  'columnWidths headerCols headerRows rows type'
                );
                const headerRows =
                  typeof content.headerRows === 'number' &&
                  Number.isSafeInteger(content.headerRows) &&
                  content.headerRows >= 0
                    ? content.headerRows
                    : 0;
                if (
                  content.headerRows != null &&
                  !(
                    typeof content.headerRows === 'number' &&
                    Number.isSafeInteger(content.headerRows) &&
                    content.headerRows >= 0
                  )
                ) {
                  recordDiagnostic(
                    state,
                    'dropped-property',
                    `${blockPath}.content.headerRows`,
                    sourceType
                  );
                }
                const headerCols =
                  typeof content.headerCols === 'number' &&
                  Number.isSafeInteger(content.headerCols) &&
                  content.headerCols >= 0
                    ? content.headerCols
                    : 0;
                if (
                  content.headerCols != null &&
                  !(
                    typeof content.headerCols === 'number' &&
                    Number.isSafeInteger(content.headerCols) &&
                    content.headerCols >= 0
                  )
                ) {
                  recordDiagnostic(
                    state,
                    'dropped-property',
                    `${blockPath}.content.headerCols`,
                    sourceType
                  );
                }

                return createImportedElement(
                  sourceType,
                  blockPath,
                  sourceType,
                  {
                    columnWidths: readColumnWidths(
                      state,
                      content.columnWidths,
                      `${blockPath}.content.columnWidths`,
                      sourceType
                    ),
                    id,
                  },
                  content.rows.flatMap((rawRow, rowIndex) => {
                    const rowPath = `${blockPath}.content.rows[${rowIndex}]`;
                    if (!isRecord(rawRow) || !Array.isArray(rawRow.cells)) {
                      recordDiagnostic(
                        state,
                        'unsupported-node',
                        rowPath,
                        'tableRow'
                      );
                      return [];
                    }
                    incrementNodeCount(state, rowPath, 'tableRow');
                    const customRow = applyCustomNodeMapper(
                      state,
                      'tableRow',
                      rawRow,
                      rowPath,
                      rawRow.cells.length > 0,
                      (nodes) =>
                        withDepth(state, rowPath, 'tableRow', () =>
                          convertInlineContent(
                            nodes,
                            `${rowPath}.cells`,
                            'tableRow'
                          )
                        )
                    );
                    if (customRow) return customRow;
                    warnUnknownKeys(
                      state,
                      rawRow,
                      rowPath,
                      'tableRow',
                      'cells'
                    );

                    return [
                      createImportedElement(
                        'tableRow',
                        rowPath,
                        'tableRow',
                        undefined,
                        rawRow.cells.flatMap((rawCell, cellIndex) => {
                          const cellPath = `${rowPath}.cells[${cellIndex}]`;
                          incrementNodeCount(state, cellPath, 'tableCell');
                          if (isRecord(rawCell)) {
                            const cellType =
                              typeof rawCell.type === 'string'
                                ? rawCell.type
                                : 'tableCell';
                            const customCell = applyCustomNodeMapper(
                              state,
                              cellType,
                              rawCell,
                              cellPath,
                              hasNonEmptyContent(rawCell.content),
                              (nodes) =>
                                withDepth(state, cellPath, cellType, () =>
                                  convertInlineContent(
                                    nodes,
                                    `${cellPath}.content`,
                                    cellType
                                  )
                                )
                            );
                            if (customCell) return customCell;
                            warnUnknownKeys(
                              state,
                              rawCell,
                              cellPath,
                              cellType,
                              'content props type'
                            );
                          }
                          const cellProps =
                            isRecord(rawCell) && isRecord(rawCell.props)
                              ? rawCell.props
                              : {};
                          if (
                            isRecord(rawCell) &&
                            rawCell.props != null &&
                            !isRecord(rawCell.props)
                          ) {
                            recordDiagnostic(
                              state,
                              'dropped-property',
                              `${cellPath}.props`,
                              'tableCell'
                            );
                          }
                          if (isRecord(rawCell) && isRecord(rawCell.props)) {
                            warnUnknownKeys(
                              state,
                              cellProps,
                              `${cellPath}.props`,
                              'tableCell',
                              'backgroundColor colspan rowspan textAlignment textColor'
                            );
                          }
                          const cellInline = Array.isArray(rawCell)
                            ? convertInlineContent(
                                rawCell,
                                cellPath,
                                'tableCell'
                              )
                            : isRecord(rawCell)
                              ? convertInlineContent(
                                  rawCell.content,
                                  `${cellPath}.content`,
                                  'tableCell'
                                )
                              : (() => {
                                  recordDiagnostic(
                                    state,
                                    'unsupported-node',
                                    cellPath,
                                    'tableCell'
                                  );
                                  return [{ text: '' }];
                                })();
                          return [
                            createImportedElement(
                              'tableCell',
                              cellPath,
                              'tableCell',
                              {
                                backgroundColor: readBlockColor(
                                  cellProps,
                                  'backgroundColor'
                                ),
                                colSpan: readSpanOrStart(
                                  state,
                                  cellProps.colspan,
                                  `${cellPath}.props.colspan`,
                                  'tableCell'
                                ),
                                header:
                                  rowIndex < headerRows ||
                                  cellIndex < headerCols
                                    ? true
                                    : undefined,
                                rowSpan: readSpanOrStart(
                                  state,
                                  cellProps.rowspan,
                                  `${cellPath}.props.rowspan`,
                                  'tableCell'
                                ),
                              },
                              [
                                createImportedElement(
                                  'paragraph',
                                  cellPath,
                                  'tableCell',
                                  { textAlign: readBlockTextAlign(cellProps) },
                                  applyBlockTextColor(
                                    cellInline,
                                    readBlockColor(cellProps, 'textColor'),
                                    `${cellPath}.props`,
                                    'tableCell'
                                  ),
                                  { textAlign: 'props.textAlignment' }
                                ),
                              ],
                              { backgroundColor: 'props.backgroundColor' }
                            ),
                          ];
                        })
                      ),
                    ];
                  })
                );
              }),
              ...convertNested(indentDepth)
            );
          } else if (
            sourceType === 'image' ||
            sourceType === 'video' ||
            sourceType === 'audio' ||
            sourceType === 'file'
          ) {
            warnUnknownKeys(
              state,
              props,
              `${blockPath}.props`,
              sourceType,
              MEDIA_BLOCK_KEYS
            );
            warnDroppedBackgroundColor(props, blockPath, sourceType);
            warnDroppedTextAlignment(props, blockPath, sourceType);
            if (props.showPreview != null && props.showPreview !== true) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.props.showPreview`,
                sourceType
              );
            }

            const name = readOptionalStringField(
              state,
              props.name,
              `${blockPath}.props.name`,
              sourceType
            );
            if (
              name !== undefined &&
              (sourceType === 'video' || sourceType === 'audio')
            ) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.props.name`,
                sourceType
              );
            }
            const captionText = readStringField(
              state,
              props.caption,
              `${blockPath}.props.caption`,
              sourceType
            );
            const canIndentMedia =
              indentDepth > 0 && acceptsIndent(state, sourceType);
            if (indentDepth > 0 && !canIndentMedia) {
              recordDiagnostic(
                state,
                'dropped-property',
                blockPath,
                sourceType,
                'lossy',
                'indent'
              );
            }

            converted.push(
              createImportedElement(
                sourceType,
                blockPath,
                sourceType,
                {
                  alt: sourceType === 'image' ? name : undefined,
                  id,
                  indent: canIndentMedia ? indentDepth : undefined,
                  name: sourceType === 'file' ? name : undefined,
                  url: props.url,
                  width: readPositiveWidth(
                    state,
                    props.previewWidth,
                    `${blockPath}.props.previewWidth`,
                    sourceType
                  ),
                },
                [{ text: captionText }],
                { url: 'props.url' }
              ),
              ...convertNested(indentDepth)
            );
          } else {
            converted.push(
              ...createFallbackBlocks(
                state,
                sourceType,
                blockPath,
                [
                  ...convertInlineContent(
                    rawBlock.content,
                    `${blockPath}.content`,
                    sourceType
                  ),
                  ...convertNested(indentDepth),
                ],
                id
              )
            );
          }
        }

        return converted;
      };

      return convertBlocks(input, '$', 0);
    }
  );
}
