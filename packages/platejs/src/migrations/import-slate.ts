import type { Descendant, ElementNode } from '../core/types';
import {
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type UnknownRecord,
  applyCustomNodeMapper,
  applyListPropsToBlock,
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  extractPlainText,
  hasMarksOrLinks,
  hasRawNonEmptyChildren,
  incrementNodeCount,
  isBlockElement,
  isRecord,
  isTextNode,
  readBooleanField,
  readColumnWidths,
  readNonEmptyString,
  readOptionalStringField,
  readPositiveNumber,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  readTextMarks,
  recordDiagnostic,
  runImportPipeline,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';

const HEADING_WORDS = 'one two three four five six'.split(' ');

const SLATE_CSS_MAP: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  backgroundColor: 'backgroundColor',
  color: 'color',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
};

const SLATE_TYPE_ALIASES: Readonly<Record<string, string>> = {
  a: 'link',
  'block-quote': 'blockquote',
  'code-block': 'codeBlock',
  code_block: 'codeBlock',
  'horizontal-rule': 'horizontalRule',
  hr: 'horizontalRule',
  img: 'image',
  'inline-equation': 'inlineEquation',
  'media-embed': 'mediaEmbed',
  p: 'paragraph',
  'thematic-break': 'horizontalRule',
  todo: 'check-list-item',
};

const LIST_KIND_BY_TYPE: Readonly<
  Record<string, 'bulleted' | 'numbered' | 'task'>
> = {
  'bulleted-list': 'bulleted',
  'check-list': 'task',
  'numbered-list': 'numbered',
  ol: 'numbered',
  'ordered-list': 'numbered',
  'task-list': 'task',
  tl: 'task',
  ul: 'bulleted',
};

const MEDIA_ELEMENT_RE = /^(?:audio|file|image|mediaEmbed|video)$/u;
const HEADING_ALIAS_RE = /^(?:h([1-6])|heading-([a-z]+))$/u;
const TABLE_SECTION_RE = /^t(?:body|foot|head)$/u;
const LIST_ITEM_CONTENT_RE = /^(?:lic|p|paragraph)$/u;

const resolveSlateAlias = (type: string): string =>
  Object.hasOwn(SLATE_TYPE_ALIASES, type) ? SLATE_TYPE_ALIASES[type] : type;

const resolveListKind = (
  type: string
): 'bulleted' | 'numbered' | 'task' | undefined =>
  Object.hasOwn(LIST_KIND_BY_TYPE, type) ? LIST_KIND_BY_TYPE[type] : undefined;

const readHeadingAliasLevel = (type: string): number | undefined => {
  const match = HEADING_ALIAS_RE.exec(type);
  if (!match) return undefined;
  if (match[1]) return Number(match[1]);
  const index = HEADING_WORDS.indexOf(match[2]);
  return index !== -1 ? index + 1 : undefined;
};

const isElementRecord = (
  value: unknown
): value is UnknownRecord & { children: unknown[] } =>
  isRecord(value) && Array.isArray(value.children);

const readNodeType = (record: UnknownRecord, fallback: string): string =>
  typeof record.type === 'string' ? record.type : fallback;

const SLATE_INLINE_TYPE_RE =
  /^(?:a|inline-equation|inlineEquation|link|mention)$/u;

const hasInlineSibling = (rawChildren: readonly unknown[]): boolean =>
  rawChildren.some(
    (child) =>
      isRecord(child) &&
      ((typeof child.text === 'string' && !Array.isArray(child.children)) ||
        (typeof child.type === 'string' &&
          SLATE_INLINE_TYPE_RE.test(child.type)))
  );

/** Import a Slate JSON document (`Descendant[]` or `{ children }`) into canonical Plate v54 format. */
export function importSlate(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  const rootChildren = Array.isArray(input)
    ? input
    : isRecord(input) && Array.isArray(input.children)
      ? input.children
      : null;

  return runImportPipeline(
    'slate',
    input,
    options,
    rootChildren !== null,
    (state) => {
      if (isRecord(input)) {
        warnUnknownKeys(state, input, '$', 'slate', 'children');
      }

      const warnSlateKeys = (
        record: UnknownRecord,
        path: string,
        sourceType: string,
        extraKeys = ''
      ) => {
        warnUnknownKeys(
          state,
          record,
          path,
          sourceType,
          `children id type ${extraKeys}`
        );
      };

      const extractCodeText = (
        rawChildren: readonly unknown[],
        path: string,
        sourceType: string
      ): string => {
        const lines: string[] = [];
        let currentLine = '';

        for (let index = 0; index < rawChildren.length; index += 1) {
          const child = rawChildren[index];
          const childPath = `${path}[${index}]`;
          if (!isRecord(child)) {
            recordDiagnostic(state, 'unsupported-node', childPath, 'unknown');
            continue;
          }
          if (
            typeof child.text === 'string' &&
            !Array.isArray(child.children)
          ) {
            if (
              Object.keys(child).some(
                (markKey) =>
                  markKey !== 'text' &&
                  child[markKey] !== undefined &&
                  child[markKey] !== false
              )
            ) {
              recordDiagnostic(state, 'dropped-mark', childPath, sourceType);
            }
            currentLine += child.text;
          } else if (Array.isArray(child.children)) {
            warnSlateKeys(child, childPath, readNodeType(child, 'code-line'));
            if (currentLine) {
              lines.push(currentLine);
              currentLine = '';
            }
            lines.push(
              extractCodeText(
                child.children,
                `${childPath}.children`,
                sourceType
              )
            );
          } else {
            recordDiagnostic(state, 'unsupported-node', childPath, sourceType);
          }
        }

        if (currentLine) lines.push(currentLine);
        return lines.join('\n');
      };

      const convertList = (
        rawList: UnknownRecord,
        path: string,
        listType: 'bulleted' | 'numbered' | 'task',
        indent: number
      ): Descendant[] => {
        const listSourceType = readNodeType(rawList, 'list');
        warnSlateKeys(rawList, path, listSourceType, 'listStart start');
        if (readNonEmptyString(rawList.id) !== undefined) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.id`,
            listSourceType
          );
        }
        const startKey = rawList.start !== undefined ? 'start' : 'listStart';
        let listStart: number | undefined;
        if (listType === 'numbered') {
          listStart = readSpanOrStart(
            state,
            rawList[startKey],
            `${path}.${startKey}`,
            listSourceType
          );
        } else if (rawList[startKey] != null && rawList[startKey] !== 1) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.${startKey}`,
            listSourceType
          );
        }
        const converted: Descendant[] = [];
        const items = Array.isArray(rawList.children) ? rawList.children : [];

        for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
          const rawItem = items[itemIndex];
          const itemPath = `${path}.children[${itemIndex}]`;
          if (!isElementRecord(rawItem)) {
            recordDiagnostic(state, 'unsupported-node', itemPath, 'list-item');
            continue;
          }

          const itemType = readNodeType(rawItem, 'list-item');
          incrementNodeCount(state, itemPath, itemType);

          const customItem = applyCustomNodeMapper(
            state,
            itemType,
            rawItem,
            itemPath,
            rawItem.children.length > 0,
            (nodes) =>
              withDepth(state, itemPath, itemType, () =>
                convertNodes(nodes, `${itemPath}.children`, indent)
              )
          );
          if (customItem) {
            converted.push(...customItem);
            continue;
          }

          warnSlateKeys(rawItem, itemPath, itemType, 'checked');

          const checkedProp = readBooleanField(
            state,
            rawItem.checked,
            `${itemPath}.checked`,
            itemType
          );
          const isTask =
            listType === 'task' ||
            resolveSlateAlias(itemType) === 'check-list-item' ||
            checkedProp !== undefined;

          const itemBlocks: ElementNode[] = [];
          let inlineRun: Descendant[] = [];
          let usedItemId = false;
          const itemHasId = readNonEmptyString(rawItem.id) !== undefined;
          const takeItemId = () => {
            if (!usedItemId && itemHasId) {
              usedItemId = true;
              return rawItem.id;
            }
            return undefined;
          };
          const flushInline = () => {
            if (inlineRun.length === 0) return;
            itemBlocks.push(
              createImportedElement(
                'paragraph',
                itemPath,
                itemType,
                { id: itemBlocks.length === 0 ? takeItemId() : undefined },
                inlineRun
              ) as ElementNode
            );
            inlineRun = [];
          };

          for (
            let childIndex = 0;
            childIndex < rawItem.children.length;
            childIndex += 1
          ) {
            const child = rawItem.children[childIndex];
            const childPath = `${itemPath}.children[${childIndex}]`;
            const subListType =
              isRecord(child) && typeof child.type === 'string'
                ? resolveListKind(child.type)
                : undefined;
            if (subListType) {
              flushInline();
              const subList = child as UnknownRecord;
              for (const subBlock of withDepth(
                state,
                childPath,
                subList.type as string,
                () => convertList(subList, childPath, subListType, indent + 1)
              )) {
                if (isBlockElement(subBlock, state)) {
                  itemBlocks.push(subBlock);
                }
              }
            } else if (
              isElementRecord(child) &&
              typeof child.type === 'string' &&
              LIST_ITEM_CONTENT_RE.test(child.type)
            ) {
              flushInline();
              warnSlateKeys(child, childPath, child.type, 'align textAlign');
              const childHasId = readNonEmptyString(child.id) !== undefined;
              const blockId = childHasId
                ? child.id
                : itemBlocks.length === 0
                  ? takeItemId()
                  : undefined;
              itemBlocks.push(
                createImportedElement(
                  'paragraph',
                  childPath,
                  child.type,
                  {
                    id: blockId,
                    textAlign: child.textAlign ?? child.align,
                  },
                  convertNodes(
                    child.children,
                    `${childPath}.children`,
                    indent,
                    true
                  ),
                  {
                    textAlign:
                      child.textAlign !== undefined ? 'textAlign' : 'align',
                  }
                ) as ElementNode
              );
            } else {
              for (const convertedChild of convertNode(
                child,
                childPath,
                indent
              )) {
                if (isBlockElement(convertedChild, state)) {
                  flushInline();
                  if (
                    itemBlocks.length === 0 &&
                    convertedChild.id === undefined &&
                    itemHasId &&
                    !usedItemId
                  ) {
                    usedItemId = true;
                    itemBlocks.push({
                      ...convertedChild,
                      id: rawItem.id,
                    } as ElementNode);
                  } else {
                    itemBlocks.push(convertedChild);
                  }
                } else {
                  inlineRun.push(convertedChild);
                }
              }
            }
          }
          flushInline();

          const blocksToEmit =
            itemBlocks.length > 0
              ? itemBlocks
              : [
                  createImportedElement('paragraph', itemPath, itemType, {
                    id: takeItemId(),
                  }) as ElementNode,
                ];
          if (itemHasId && !usedItemId) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${itemPath}.id`,
              itemType
            );
          }

          let markedFirst = false;
          for (const block of blocksToEmit) {
            if (!markedFirst && !block.listType) {
              markedFirst = true;
              converted.push(
                applyListPropsToBlock(
                  state,
                  block,
                  {
                    checked: isTask ? (checkedProp ?? false) : undefined,
                    indent,
                    listStart,
                    listType: isTask ? 'task' : listType,
                  },
                  itemPath,
                  itemType
                )
              );
              listStart = undefined;
            } else if (!block.listType && block.indent === undefined) {
              converted.push(
                applyListPropsToBlock(
                  state,
                  block,
                  { indent },
                  itemPath,
                  itemType
                )
              );
            } else {
              converted.push(block);
            }
          }
        }

        return converted;
      };

      const convertNode = (
        rawNode: unknown,
        nodePath: string,
        listIndent: number,
        inlineContext?: boolean
      ): Descendant[] => {
        if (!isRecord(rawNode)) {
          recordDiagnostic(state, 'unsupported-node', nodePath, 'unknown');
          return [];
        }
        if (
          typeof rawNode.text === 'string' &&
          !Array.isArray(rawNode.children)
        ) {
          incrementNodeCount(state, nodePath, 'text');
          return [
            {
              ...readTextMarks(state, rawNode, nodePath, SLATE_CSS_MAP),
              text: rawNode.text,
            },
          ];
        }
        if (!isElementRecord(rawNode)) {
          recordDiagnostic(
            state,
            'unsupported-node',
            nodePath,
            readNodeType(rawNode, 'unknown')
          );
          return [];
        }

        const sourceType = readNodeType(rawNode, 'paragraph');
        const canonicalType = resolveSlateAlias(sourceType);
        incrementNodeCount(state, nodePath, sourceType);

        const rawChildren = rawNode.children;
        const childrenPath = `${nodePath}.children`;
        const convertChildNodes = (nextIndent: number, childInline?: boolean) =>
          withDepth(state, nodePath, sourceType, () =>
            convertNodes(rawChildren, childrenPath, nextIndent, childInline)
          );
        const emitElement = (
          type: string,
          props?: UnknownRecord,
          children?: readonly unknown[],
          keyMap?: Readonly<Record<string, string>>
        ) =>
          createImportedElement(
            type,
            nodePath,
            sourceType,
            props,
            children,
            keyMap
          );
        const checkKeys = (extraKeys = '') =>
          warnSlateKeys(rawNode, nodePath, sourceType, extraKeys);

        const customNodes = applyCustomNodeMapper(
          state,
          sourceType,
          rawNode,
          nodePath,
          hasRawNonEmptyChildren(rawChildren),
          (nodes) =>
            withDepth(state, nodePath, sourceType, () =>
              convertNodes(nodes, childrenPath, listIndent, inlineContext)
            ),
          inlineContext
        );
        if (customNodes) return customNodes;

        const { id } = rawNode;
        const textAlign = rawNode.textAlign ?? rawNode.align;
        const alignKey =
          rawNode.textAlign !== undefined ? 'textAlign' : 'align';
        const headingAliasLevel = readHeadingAliasLevel(canonicalType);
        const listKind = resolveListKind(sourceType);

        if (
          canonicalType === 'paragraph' ||
          canonicalType === 'heading' ||
          headingAliasLevel !== undefined
        ) {
          const isHeading =
            canonicalType === 'heading' || headingAliasLevel !== undefined;
          checkKeys(
            isHeading
              ? 'align level textAlign'
              : 'align checked indent listStart listType textAlign'
          );
          const rawListType = rawNode.listType;
          const validListType =
            rawListType === 'bulleted' ||
            rawListType === 'numbered' ||
            rawListType === 'task'
              ? rawListType
              : undefined;
          if (!isHeading && rawListType != null && !validListType) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.listType`,
              sourceType
            );
          }
          const validIndent = readPositiveNumber(rawNode.indent, true);
          if (
            !isHeading &&
            rawNode.indent != null &&
            rawNode.indent !== 0 &&
            validIndent === undefined
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.indent`,
              sourceType
            );
          }
          const validListStart = !isHeading
            ? readSpanOrStart(
                state,
                rawNode.listStart,
                `${nodePath}.listStart`,
                sourceType
              )
            : undefined;
          const props = isHeading
            ? {
                id,
                level: headingAliasLevel ?? rawNode.level ?? 1,
                textAlign,
              }
            : {
                checked: readBooleanField(
                  state,
                  rawNode.checked,
                  `${nodePath}.checked`,
                  sourceType
                ),
                id,
                indent: validIndent,
                listStart: validListStart,
                listType: validListType,
                textAlign,
              };
          return [
            emitElement(
              isHeading ? 'heading' : 'paragraph',
              props,
              convertChildNodes(listIndent, true),
              { textAlign: alignKey }
            ),
          ];
        }
        if (canonicalType === 'blockquote') {
          checkKeys();
          return [
            emitElement(
              canonicalType,
              { id },
              convertChildNodes(0, hasInlineSibling(rawChildren))
            ),
          ];
        }
        if (canonicalType === 'callout') {
          checkKeys('backgroundColor icon variant');
          return [
            emitElement(
              canonicalType,
              {
                backgroundColor: rawNode.backgroundColor,
                icon: readOptionalStringField(
                  state,
                  rawNode.icon,
                  `${nodePath}.icon`,
                  sourceType
                ),
                id,
                variant: readOptionalStringField(
                  state,
                  rawNode.variant,
                  `${nodePath}.variant`,
                  sourceType
                ),
              },
              convertChildNodes(0, hasInlineSibling(rawChildren))
            ),
          ];
        }
        if (canonicalType === 'details') {
          checkKeys('open');
          return [
            emitElement(
              canonicalType,
              {
                id,
                open: readBooleanField(
                  state,
                  rawNode.open,
                  `${nodePath}.open`,
                  sourceType
                ),
              },
              convertChildNodes(0)
            ),
          ];
        }
        if (canonicalType === 'summary') {
          checkKeys('level');
          const summaryLevel = readPositiveNumber(rawNode.level, true);
          if (
            rawNode.level != null &&
            (summaryLevel === undefined || summaryLevel > 6)
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.level`,
              sourceType
            );
          }
          return [
            emitElement(
              canonicalType,
              {
                id,
                level:
                  summaryLevel && summaryLevel <= 6 ? summaryLevel : undefined,
              },
              convertChildNodes(0, true)
            ),
          ];
        }
        if (canonicalType === 'codeBlock') {
          checkKeys('lang language');
          const langKey = rawNode.language !== undefined ? 'language' : 'lang';
          return [
            emitElement(
              canonicalType,
              {
                id,
                language: readOptionalStringField(
                  state,
                  rawNode[langKey],
                  `${nodePath}.${langKey}`,
                  sourceType
                ),
              },
              [
                {
                  text: extractCodeText(rawChildren, childrenPath, sourceType),
                },
              ]
            ),
          ];
        }
        if (canonicalType === 'horizontalRule') {
          checkKeys();
          if (hasRawNonEmptyChildren(rawChildren)) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          return [emitElement(canonicalType, { id })];
        }
        if (listKind) {
          return withDepth(state, nodePath, sourceType, () =>
            convertList(rawNode, nodePath, listKind, listIndent + 1)
          );
        }
        if (canonicalType === 'check-list-item') {
          checkKeys('checked indent');
          const checkedVal =
            readBooleanField(
              state,
              rawNode.checked,
              `${nodePath}.checked`,
              sourceType
            ) ?? false;
          const validIndent = readPositiveNumber(rawNode.indent, true);
          if (
            rawNode.indent != null &&
            rawNode.indent !== 0 &&
            validIndent === undefined
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.indent`,
              sourceType
            );
          }
          return [
            emitElement(
              'paragraph',
              {
                checked: checkedVal,
                id,
                indent: validIndent ?? listIndent + 1,
                listType: 'task',
              },
              convertChildNodes(listIndent, true)
            ),
          ];
        }
        if (canonicalType === 'table') {
          checkKeys('colSizes columnWidths');
          return [
            withDepth(state, nodePath, sourceType, () => {
              const rows: Descendant[] = [];
              const collectRows = (
                items: readonly unknown[],
                rowsPath: string
              ) => {
                for (let rowIndex = 0; rowIndex < items.length; rowIndex += 1) {
                  const item = items[rowIndex];
                  const itemPath = `${rowsPath}[${rowIndex}]`;
                  if (!isElementRecord(item)) {
                    recordDiagnostic(
                      state,
                      'unsupported-node',
                      itemPath,
                      'tableRow'
                    );
                    continue;
                  }
                  const rowType = readNodeType(item, '');
                  if (TABLE_SECTION_RE.test(rowType)) {
                    warnSlateKeys(item, itemPath, rowType);
                    if (readNonEmptyString(item.id) !== undefined) {
                      recordDiagnostic(
                        state,
                        'dropped-property',
                        `${itemPath}.id`,
                        rowType
                      );
                    }
                    collectRows(item.children, `${itemPath}.children`);
                    continue;
                  }
                  const resolvedRowType = rowType || 'tableRow';
                  incrementNodeCount(state, itemPath, resolvedRowType);
                  const customRow = applyCustomNodeMapper(
                    state,
                    resolvedRowType,
                    item,
                    itemPath,
                    hasRawNonEmptyChildren(item.children),
                    (nodes) =>
                      withDepth(state, itemPath, resolvedRowType, () =>
                        convertNodes(nodes, `${itemPath}.children`, 0)
                      )
                  );
                  if (customRow) {
                    rows.push(...customRow);
                    continue;
                  }
                  warnSlateKeys(item, itemPath, resolvedRowType, 'height size');
                  const heightKey =
                    item.height !== undefined ? 'height' : 'size';
                  rows.push(
                    createImportedElement(
                      'tableRow',
                      itemPath,
                      resolvedRowType,
                      {
                        height: readPositiveWidth(
                          state,
                          item[heightKey],
                          `${itemPath}.${heightKey}`,
                          resolvedRowType
                        ),
                        id: item.id,
                      },
                      item.children.flatMap((rawCell, cellIndex) => {
                        const cellPath = `${itemPath}.children[${cellIndex}]`;
                        if (!isElementRecord(rawCell)) {
                          recordDiagnostic(
                            state,
                            'unsupported-node',
                            cellPath,
                            'tableCell'
                          );
                          return [];
                        }
                        const cellType = readNodeType(rawCell, 'tableCell');
                        incrementNodeCount(state, cellPath, cellType);
                        const customCell = applyCustomNodeMapper(
                          state,
                          cellType,
                          rawCell,
                          cellPath,
                          hasRawNonEmptyChildren(rawCell.children),
                          (nodes) =>
                            withDepth(state, cellPath, cellType, () =>
                              convertNodes(nodes, `${cellPath}.children`, 0)
                            )
                        );
                        if (customCell) return customCell;
                        warnSlateKeys(
                          rawCell,
                          cellPath,
                          cellType,
                          'background backgroundColor colSpan colspan header rowSpan rowspan'
                        );
                        const colKey =
                          rawCell.colSpan !== undefined ? 'colSpan' : 'colspan';
                        const rowKey =
                          rawCell.rowSpan !== undefined ? 'rowSpan' : 'rowspan';
                        const headerFlag = readBooleanField(
                          state,
                          rawCell.header,
                          `${cellPath}.header`,
                          cellType
                        );
                        return [
                          createImportedElement(
                            'tableCell',
                            cellPath,
                            cellType,
                            {
                              backgroundColor:
                                rawCell.backgroundColor ?? rawCell.background,
                              colSpan: readSpanOrStart(
                                state,
                                rawCell[colKey],
                                `${cellPath}.${colKey}`,
                                cellType
                              ),
                              header:
                                cellType === 'table-header' ||
                                cellType === 'th' ||
                                headerFlag === true
                                  ? true
                                  : undefined,
                              id: rawCell.id,
                              rowSpan: readSpanOrStart(
                                state,
                                rawCell[rowKey],
                                `${cellPath}.${rowKey}`,
                                cellType
                              ),
                            },
                            convertNodes(
                              rawCell.children,
                              `${cellPath}.children`,
                              0,
                              hasInlineSibling(rawCell.children)
                            ),
                            {
                              backgroundColor:
                                rawCell.backgroundColor !== undefined
                                  ? 'backgroundColor'
                                  : 'background',
                            }
                          ),
                        ];
                      })
                    )
                  );
                }
              };
              collectRows(rawChildren, childrenPath);
              const widthsKey =
                rawNode.columnWidths !== undefined
                  ? 'columnWidths'
                  : 'colSizes';
              return emitElement(
                sourceType,
                {
                  columnWidths: readColumnWidths(
                    state,
                    rawNode[widthsKey],
                    `${nodePath}.${widthsKey}`,
                    sourceType,
                    true
                  ),
                  id,
                },
                rows
              );
            }),
          ];
        }
        if (canonicalType === 'link') {
          checkKeys('href target url');
          return [
            emitElement(
              canonicalType,
              {
                id,
                target: readOptionalStringField(
                  state,
                  rawNode.target,
                  `${nodePath}.target`,
                  sourceType
                ),
                url: rawNode.url ?? rawNode.href,
              },
              convertChildNodes(listIndent, true),
              { url: rawNode.url !== undefined ? 'url' : 'href' }
            ),
          ];
        }
        if (MEDIA_ELEMENT_RE.test(canonicalType)) {
          checkKeys('alt caption name provider src url width');
          const rawCaption = rawNode.caption;
          if (rawCaption !== undefined && hasRawNonEmptyChildren(rawChildren)) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          } else if (
            rawCaption === undefined &&
            canonicalType !== 'image' &&
            hasRawNonEmptyChildren(rawChildren)
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          let captionText = '';
          if (typeof rawCaption === 'string') {
            captionText = rawCaption;
          } else if (Array.isArray(rawCaption)) {
            const captionNodes = convertNodes(
              rawCaption,
              `${nodePath}.caption`,
              0,
              true
            );
            if (hasMarksOrLinks(captionNodes)) {
              recordDiagnostic(
                state,
                'dropped-mark',
                `${nodePath}.caption`,
                sourceType
              );
            }
            captionText = extractPlainText(captionNodes, state);
          } else if (rawCaption != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.caption`,
              sourceType
            );
          } else if (canonicalType === 'image') {
            const captionNodes = convertChildNodes(0, true);
            if (hasMarksOrLinks(captionNodes)) {
              recordDiagnostic(state, 'dropped-mark', childrenPath, sourceType);
            }
            captionText = extractPlainText(captionNodes, state);
          }
          return [
            emitElement(
              canonicalType,
              {
                alt: readOptionalStringField(
                  state,
                  rawNode.alt,
                  `${nodePath}.alt`,
                  sourceType
                ),
                id,
                name: readOptionalStringField(
                  state,
                  rawNode.name,
                  `${nodePath}.name`,
                  sourceType
                ),
                provider: readOptionalStringField(
                  state,
                  rawNode.provider,
                  `${nodePath}.provider`,
                  sourceType
                ),
                url: rawNode.url ?? rawNode.src,
                width: readPositiveWidth(
                  state,
                  rawNode.width,
                  `${nodePath}.width`,
                  sourceType,
                  true
                ),
              },
              [{ text: captionText }],
              { url: rawNode.url !== undefined ? 'url' : 'src' }
            ),
          ];
        }
        if (canonicalType === 'mention') {
          checkKeys('character label ref value');
          if (hasRawNonEmptyChildren(rawChildren)) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          const label =
            readOptionalStringField(
              state,
              rawNode.label,
              `${nodePath}.label`,
              sourceType
            ) ??
            readOptionalStringField(
              state,
              rawNode.character,
              `${nodePath}.character`,
              sourceType
            );
          const ref =
            readOptionalStringField(
              state,
              rawNode.ref,
              `${nodePath}.ref`,
              sourceType
            ) ??
            readOptionalStringField(
              state,
              rawNode.character,
              `${nodePath}.character`,
              sourceType
            ) ??
            readOptionalStringField(
              state,
              rawNode.value,
              `${nodePath}.value`,
              sourceType
            ) ??
            readNonEmptyString(rawNode.id);
          return createMentionOrFallback(
            state,
            nodePath,
            sourceType,
            ref,
            label,
            id
          );
        }
        if (
          canonicalType === 'equation' ||
          canonicalType === 'inlineEquation'
        ) {
          checkKeys('latex tex texExpression');
          if (hasRawNonEmptyChildren(rawChildren)) {
            recordDiagnostic(
              state,
              'dropped-property',
              childrenPath,
              sourceType
            );
          }
          const eqKey =
            rawNode.latex !== undefined
              ? 'latex'
              : rawNode.texExpression !== undefined
                ? 'texExpression'
                : 'tex';
          return [
            emitElement(canonicalType, {
              id,
              latex: readStringField(
                state,
                rawNode[eqKey],
                `${nodePath}.${eqKey}`,
                sourceType
              ),
            }),
          ];
        }
        return createFallbackBlocks(
          state,
          sourceType,
          nodePath,
          convertChildNodes(listIndent, inlineContext),
          id
        );
      };

      const convertNodes = (
        rawNodes: readonly unknown[],
        path: string,
        listIndent: number,
        inlineContext?: boolean
      ): Descendant[] => {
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
        rootChildren ?? [],
        Array.isArray(input) ? '$' : '$.children',
        0
      );
      return result.length === 1 &&
        isTextNode(result[0]) &&
        result[0].text === ''
        ? []
        : result;
    }
  );
}
