import type { Descendant, ElementNode } from '../core/types';
import {
  IMPORT_META,
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type ImportState,
  SAFE_REL_RE,
  type UnknownRecord,
  applyCustomMarkMapper,
  applyCustomNodeMapper,
  applyListPropsToBlock,
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  incrementNodeCount,
  isBlockElement,
  isRecord,
  readArrayField,
  readBooleanField,
  readColumnWidths,
  readNonEmptyString,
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

const LEXICAL_ALIGNMENTS = [
  '',
  'left',
  'center',
  'right',
  'justify',
  'start',
  'end',
] as const;

const LEXICAL_FORMAT_BITS = [
  'bold',
  'italic',
  'strikethrough',
  'underline',
  'code',
  'subscript',
  'superscript',
  'highlight',
] as const;

const LEXICAL_CSS_MAP: Readonly<Record<string, string>> = {
  'background-color': 'backgroundColor',
  color: 'color',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
};

const LEXICAL_TEXT_KEYS = 'detail format mode style text type version';
const LEXICAL_PARAGRAPH_KEYS =
  'children direction format indent textFormat textStyle type version';

const CSS_PROPERTY_NAME_RE = /^-?[a-z][a-z0-9-]*$/u;
const LEXICAL_BLOCK_CAPTION_RE = /^(?:heading|listitem|paragraph|quote)$/u;

const extractCaptionTextAndCheckFormatting = (
  state: ImportState,
  rawNodes: unknown,
  path: string
): { hadFormatting: boolean; text: string } => {
  let hadFormatting = false;
  const walk = (nodes: unknown, curPath: string): string => {
    if (!Array.isArray(nodes)) return '';
    const parts: string[] = [];
    let hasBlock = false;
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const nodePath = `${curPath}[${index}]`;
      if (!isRecord(node)) continue;
      if (node.type === 'linebreak') {
        warnUnknownKeys(state, node, nodePath, 'linebreak', 'type version');
        parts.push('\n');
      } else if (node.type === 'tab') {
        warnUnknownKeys(
          state,
          node,
          nodePath,
          'tab',
          'detail format mode style text type version'
        );
        parts.push('\t');
      } else if (typeof node.text === 'string') {
        warnUnknownKeys(state, node, nodePath, 'text', LEXICAL_TEXT_KEYS);
        if (
          (typeof node.format === 'number' && node.format > 0) ||
          Boolean(readNonEmptyString(node.style))
        ) {
          hadFormatting = true;
        }
        parts.push(node.text);
      } else if (Array.isArray(node.children)) {
        warnUnknownKeys(
          state,
          node,
          nodePath,
          typeof node.type === 'string' ? node.type : 'caption',
          'children direction format indent isUnlinked rel target textFormat textStyle type url version'
        );
        if (
          typeof node.type === 'string' &&
          LEXICAL_BLOCK_CAPTION_RE.test(node.type)
        ) {
          hasBlock = true;
        } else if (node.type === 'link' || node.type === 'autolink') {
          hadFormatting = true;
        }
        parts.push(walk(node.children, `${nodePath}.children`));
      } else if (node.type === 'link' || node.type === 'autolink') {
        hadFormatting = true;
      }
    }
    return parts.join(hasBlock ? '\n' : '');
  };
  const text = walk(rawNodes, path);
  return { hadFormatting, text };
};

const hasDescendantText = (nodes: readonly unknown[]): boolean => {
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (typeof node.text === 'string' && node.text.length > 0) return true;
    if (Array.isArray(node.children) && hasDescendantText(node.children)) {
      return true;
    }
  }
  return false;
};

const checkLexicalDirection = (
  state: ImportState,
  record: UnknownRecord,
  path: string,
  sourceType: string
): void => {
  const dir = record.direction;
  if (dir != null && dir !== '' && dir !== 'ltr') {
    recordDiagnostic(
      state,
      'dropped-property',
      `${path}.direction`,
      sourceType
    );
  }
};

const warnNonEmptyAttr = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): void => {
  if (value != null && value !== '' && value !== 0) {
    recordDiagnostic(state, 'dropped-property', path, sourceType);
  }
};

const collectFallbackText = (node: UnknownRecord): string => {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';
  return node.children
    .map((child) => (isRecord(child) ? collectFallbackText(child) : ''))
    .join('');
};

/** Import a Lexical JSON editor state (`{ root: SerializedRootNode }`) into canonical Plate v54 format. */
export function importLexical(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  const validEnvelope =
    isRecord(input) &&
    isRecord(input.root) &&
    input.root.type === 'root' &&
    Array.isArray(input.root.children);

  return runImportPipeline(
    'lexical',
    input,
    options,
    validEnvelope,
    (state) => {
      warnUnknownKeys(state, input as UnknownRecord, '$', 'lexical', 'root');
      const root = (input as UnknownRecord).root as UnknownRecord;
      warnUnknownKeys(
        state,
        root,
        '$.root',
        'root',
        'children direction format indent type version'
      );
      checkLexicalDirection(state, root, '$.root', 'root');
      warnNonEmptyAttr(state, root.format, '$.root.format', 'root');
      warnNonEmptyAttr(state, root.indent, '$.root.indent', 'root');

      const readAlignment = (value: unknown) =>
        typeof value === 'number' &&
        value >= 0 &&
        value < LEXICAL_ALIGNMENTS.length &&
        LEXICAL_ALIGNMENTS[value]
          ? LEXICAL_ALIGNMENTS[value]
          : value;

      const readIndent = (value: unknown, path: string, sourceType: string) => {
        if (value == null || value === 0) return undefined;
        const positive = readPositiveNumber(value, true);
        if (positive !== undefined) return positive;
        recordDiagnostic(state, 'dropped-property', path, sourceType);
        return undefined;
      };

      const readLexicalTextMarks = (
        node: UnknownRecord,
        path: string
      ): UnknownRecord => {
        const marks: UnknownRecord = { [IMPORT_META]: [path, 'text'] };
        const formatMask = readPositiveNumber(node.format, true);
        if (formatMask) {
          for (let bitIndex = 0; bitIndex < 8; bitIndex += 1) {
            if (!(formatMask & (1 << bitIndex))) continue;
            const markName = LEXICAL_FORMAT_BITS[bitIndex];
            const customMark = applyCustomMarkMapper(
              state,
              markName,
              { bit: 1 << bitIndex, type: markName },
              `${path}.format`
            );
            if (customMark) {
              Object.assign(marks, customMark);
            } else if (bitIndex === 5) {
              marks.script = 'sub';
            } else if (bitIndex === 6) {
              if (marks.script === 'sub') {
                recordDiagnostic(
                  state,
                  'dropped-mark',
                  `${path}.format`,
                  'text'
                );
              }
              marks.script = 'sup';
            } else {
              marks[markName] = true;
            }
          }
          if (formatMask & ~255) {
            recordDiagnostic(state, 'dropped-mark', `${path}.format`, 'text');
          }
        } else if (node.format != null && node.format !== 0) {
          recordDiagnostic(state, 'dropped-mark', `${path}.format`, 'text');
        }

        if (node.style != null && typeof node.style !== 'string') {
          recordDiagnostic(state, 'dropped-property', `${path}.style`, 'text');
        }
        const styleText = readNonEmptyString(node.style);
        if (styleText) {
          for (const declaration of styleText.split(';')) {
            const colonIndex = declaration.indexOf(':');
            if (colonIndex === -1 && !declaration.trim()) continue;
            const property =
              colonIndex > 0
                ? declaration.slice(0, colonIndex).trim().toLowerCase()
                : '';
            if (!CSS_PROPERTY_NAME_RE.test(property)) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${path}.style`,
                'text',
                'lossy'
              );
              continue;
            }
            const rawValue = declaration.slice(colonIndex + 1).trim();
            const customMark = applyCustomMarkMapper(
              state,
              property,
              { property, type: property, value: rawValue },
              `${path}.style`
            );
            if (customMark) {
              Object.assign(marks, customMark);
            } else if (Object.hasOwn(LEXICAL_CSS_MAP, property)) {
              marks[LEXICAL_CSS_MAP[property]] = rawValue;
            } else {
              recordDiagnostic(
                state,
                'dropped-property',
                `${path}.style`,
                'text'
              );
            }
          }
        }

        return marks;
      };

      const convertList = (
        rawList: UnknownRecord,
        path: string,
        depthLevel: number
      ): Descendant[] => {
        warnUnknownKeys(
          state,
          rawList,
          path,
          'list',
          'children direction format indent listType start tag type version'
        );
        checkLexicalDirection(state, rawList, path, 'list');
        warnNonEmptyAttr(state, rawList.format, `${path}.format`, 'list');
        warnNonEmptyAttr(state, rawList.indent, `${path}.indent`, 'list');

        if (
          rawList.listType != null &&
          rawList.listType !== 'bullet' &&
          rawList.listType !== 'number' &&
          rawList.listType !== 'check'
        ) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.listType`,
            'list'
          );
        }
        const listType =
          rawList.listType === 'number'
            ? 'numbered'
            : rawList.listType === 'check'
              ? 'task'
              : 'bulleted';
        if (
          listType !== 'numbered' &&
          rawList.start != null &&
          rawList.start !== 1
        ) {
          recordDiagnostic(state, 'dropped-property', `${path}.start`, 'list');
        }
        let listStart =
          listType === 'numbered'
            ? readSpanOrStart(state, rawList.start, `${path}.start`, 'list')
            : undefined;
        const converted: Descendant[] = [];
        const items = readArrayField(
          state,
          rawList.children,
          `${path}.children`,
          'list'
        );

        for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
          const rawItem = items[itemIndex];
          const itemPath = `${path}.children[${itemIndex}]`;
          if (!isRecord(rawItem) || typeof rawItem.type !== 'string') {
            recordDiagnostic(state, 'unsupported-node', itemPath, 'unknown');
            continue;
          }
          incrementNodeCount(state, itemPath, rawItem.type);

          const rawItemChildren = Array.isArray(rawItem.children)
            ? rawItem.children
            : [];
          const customItem = applyCustomNodeMapper(
            state,
            rawItem.type,
            rawItem,
            itemPath,
            rawItemChildren.length > 0,
            (nodes) =>
              withDepth(state, itemPath, rawItem.type as string, () =>
                convertNodes(nodes, `${itemPath}.children`, true)
              )
          );
          if (customItem) {
            converted.push(...customItem);
            continue;
          }

          if (rawItem.type === 'list') {
            converted.push(
              ...withDepth(state, itemPath, 'list', () =>
                convertList(rawItem, itemPath, depthLevel + 1)
              )
            );
            continue;
          }

          if (rawItem.type !== 'listitem') {
            recordDiagnostic(state, 'fallback-block', itemPath, rawItem.type);
          }
          warnUnknownKeys(
            state,
            rawItem,
            itemPath,
            rawItem.type,
            listType === 'task'
              ? 'checked children direction format indent type value version'
              : 'children direction format indent type value version'
          );
          checkLexicalDirection(state, rawItem, itemPath, rawItem.type);
          readArrayField(
            state,
            rawItem.children,
            `${itemPath}.children`,
            rawItem.type
          );

          const inlineChildren: unknown[] = [];
          const nestedLists: Array<[UnknownRecord, string]> = [];
          for (
            let childIndex = 0;
            childIndex < rawItemChildren.length;
            childIndex += 1
          ) {
            const child = rawItemChildren[childIndex];
            if (isRecord(child) && child.type === 'list') {
              nestedLists.push([child, `${itemPath}.children[${childIndex}]`]);
            } else {
              inlineChildren.push(child);
            }
          }

          const itemIndent =
            readIndent(rawItem.indent, `${itemPath}.indent`, rawItem.type) ?? 0;
          const effectiveIndent = Math.max(depthLevel, itemIndent + 1);
          const checkedVal =
            listType === 'task'
              ? (readBooleanField(
                  state,
                  rawItem.checked,
                  `${itemPath}.checked`,
                  rawItem.type
                ) ?? false)
              : undefined;
          if (inlineChildren.length > 0 || nestedLists.length === 0) {
            const convertedChildren = convertNodes(
              inlineChildren,
              `${itemPath}.children`,
              true
            );
            const hasBlocks = convertedChildren.some((c) =>
              isBlockElement(c, state)
            );
            if (hasBlocks) {
              let markedFirst = false;
              let run: Descendant[] = [];
              const flushRun = () => {
                if (run.length === 0) return;
                const p = createImportedElement(
                  'paragraph',
                  itemPath,
                  rawItem.type as string,
                  { textAlign: readAlignment(rawItem.format) },
                  run,
                  { textAlign: 'format' }
                ) as ElementNode;
                converted.push(
                  applyListPropsToBlock(
                    state,
                    p,
                    markedFirst
                      ? { indent: effectiveIndent }
                      : {
                          checked: checkedVal,
                          indent: effectiveIndent,
                          listStart,
                          listType,
                        },
                    itemPath,
                    rawItem.type as string
                  )
                );
                if (!markedFirst) {
                  markedFirst = true;
                  listStart = undefined;
                }
                run = [];
              };
              for (const child of convertedChildren) {
                if (isBlockElement(child, state)) {
                  flushRun();
                  converted.push(
                    applyListPropsToBlock(
                      state,
                      child,
                      markedFirst
                        ? { indent: effectiveIndent }
                        : {
                            checked: checkedVal,
                            indent: effectiveIndent,
                            listStart,
                            listType,
                          },
                      itemPath,
                      rawItem.type
                    )
                  );
                  if (!markedFirst) {
                    markedFirst = true;
                    listStart = undefined;
                  }
                } else {
                  run.push(child);
                }
              }
              flushRun();
            } else {
              converted.push(
                createImportedElement(
                  'paragraph',
                  itemPath,
                  rawItem.type,
                  {
                    checked: checkedVal,
                    indent: effectiveIndent,
                    listStart,
                    listType,
                    textAlign: readAlignment(rawItem.format),
                  },
                  convertedChildren,
                  { textAlign: 'format' }
                )
              );
              listStart = undefined;
            }
          }
          for (const [subList, subListPath] of nestedLists) {
            converted.push(
              ...withDepth(state, subListPath, 'list', () =>
                convertList(subList, subListPath, depthLevel + 1)
              )
            );
          }
        }

        return converted;
      };

      const convertNode = (
        rawNode: unknown,
        nodePath: string,
        inlineContext?: boolean
      ): Descendant[] => {
        if (!isRecord(rawNode) || typeof rawNode.type !== 'string') {
          recordDiagnostic(state, 'unsupported-node', nodePath, 'unknown');
          return [];
        }

        const sourceType = rawNode.type;
        incrementNodeCount(state, nodePath, sourceType);

        const rawChildren = Array.isArray(rawNode.children)
          ? rawNode.children
          : [];
        const childrenPath = `${nodePath}.children`;
        const customNodes = applyCustomNodeMapper(
          state,
          sourceType,
          rawNode,
          nodePath,
          rawChildren.length > 0,
          (nodes) =>
            withDepth(state, nodePath, sourceType, () =>
              convertNodes(nodes, childrenPath, inlineContext)
            ),
          inlineContext
        );
        if (customNodes) return customNodes;

        if (rawNode.children != null && !Array.isArray(rawNode.children)) {
          recordDiagnostic(state, 'dropped-property', childrenPath, sourceType);
        }

        if (sourceType === 'text') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            LEXICAL_TEXT_KEYS
          );
          warnNonEmptyAttr(
            state,
            rawNode.detail,
            `${nodePath}.detail`,
            sourceType
          );
          if (
            rawNode.mode != null &&
            rawNode.mode !== 'normal' &&
            rawNode.mode !== 0
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.mode`,
              sourceType
            );
          }
          return [
            {
              ...readLexicalTextMarks(rawNode, nodePath),
              text: readStringField(
                state,
                rawNode.text,
                `${nodePath}.text`,
                sourceType
              ),
            },
          ];
        }
        if (sourceType === 'linebreak' || sourceType === 'tab') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            sourceType === 'tab'
              ? 'detail format mode style text type version'
              : 'type version'
          );
          if (sourceType === 'tab') {
            warnNonEmptyAttr(
              state,
              rawNode.format,
              `${nodePath}.format`,
              sourceType
            );
            warnNonEmptyAttr(
              state,
              rawNode.style,
              `${nodePath}.style`,
              sourceType
            );
          }
          return [{ text: sourceType === 'tab' ? '\t' : '\n' }];
        }
        if (sourceType === 'link' || sourceType === 'autolink') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'children direction format indent isUnlinked rel target type url version'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
          const rel = readOptionalStringField(
            state,
            rawNode.rel,
            `${nodePath}.rel`,
            sourceType
          );
          if (rel && !SAFE_REL_RE.test(rel)) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.rel`,
              sourceType
            );
          }
          if (rawNode.isUnlinked != null && rawNode.isUnlinked !== false) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.isUnlinked`,
              sourceType
            );
          }
          return [
            createImportedElement(
              'link',
              nodePath,
              sourceType,
              {
                target: readOptionalStringField(
                  state,
                  rawNode.target,
                  `${nodePath}.target`,
                  sourceType
                ),
                url: rawNode.url,
              },
              withDepth(state, nodePath, sourceType, () =>
                convertNodes(rawChildren, childrenPath, true)
              )
            ),
          ];
        }
        if (sourceType === 'mention') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'detail format mentionName mode ref style text type version'
          );
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.style,
            `${nodePath}.style`,
            sourceType
          );
          const label = readOptionalStringField(
            state,
            rawNode.text,
            `${nodePath}.text`,
            sourceType
          );
          const refKey =
            rawNode.mentionName !== undefined ? 'mentionName' : 'ref';
          const ref =
            readOptionalStringField(
              state,
              rawNode[refKey],
              `${nodePath}.${refKey}`,
              sourceType
            ) ?? label;
          return createMentionOrFallback(
            state,
            nodePath,
            sourceType,
            ref,
            label
          );
        }
        if (sourceType === 'equation') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'equation inline latex type version'
          );
          const isInline = readBooleanField(
            state,
            rawNode.inline,
            `${nodePath}.inline`,
            sourceType
          );
          const eqKey = rawNode.equation !== undefined ? 'equation' : 'latex';
          return [
            createImportedElement(
              isInline === true ? 'inlineEquation' : sourceType,
              nodePath,
              sourceType,
              {
                latex: readStringField(
                  state,
                  rawNode[eqKey],
                  `${nodePath}.${eqKey}`,
                  sourceType
                ),
              }
            ),
          ];
        }
        if (sourceType === 'image') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'alt altText caption showCaption src type url version width'
          );
          const rawCaption = rawNode.caption;
          let captionText = '';
          if (typeof rawCaption === 'string') {
            captionText = rawCaption;
          } else if (
            isRecord(rawCaption) &&
            isRecord(rawCaption.editorState) &&
            isRecord(rawCaption.editorState.root)
          ) {
            warnUnknownKeys(
              state,
              rawCaption,
              `${nodePath}.caption`,
              sourceType,
              'editorState'
            );
            warnUnknownKeys(
              state,
              rawCaption.editorState,
              `${nodePath}.caption.editorState`,
              sourceType,
              'root'
            );
            warnUnknownKeys(
              state,
              rawCaption.editorState.root,
              `${nodePath}.caption.editorState.root`,
              sourceType,
              'children direction format indent type version'
            );
            const extracted = extractCaptionTextAndCheckFormatting(
              state,
              rawCaption.editorState.root.children,
              `${nodePath}.caption.editorState.root.children`
            );
            captionText = extracted.text;
            if (extracted.hadFormatting) {
              recordDiagnostic(
                state,
                'dropped-mark',
                `${nodePath}.caption`,
                sourceType
              );
            }
          } else if (rawCaption != null) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${nodePath}.caption`,
              sourceType
            );
          }
          const altKey = rawNode.altText !== undefined ? 'altText' : 'alt';
          return [
            createImportedElement(
              sourceType,
              nodePath,
              sourceType,
              {
                alt: readOptionalStringField(
                  state,
                  rawNode[altKey],
                  `${nodePath}.${altKey}`,
                  sourceType
                ),
                url: rawNode.src ?? rawNode.url,
                width: readPositiveWidth(
                  state,
                  rawNode.width,
                  `${nodePath}.width`,
                  sourceType
                ),
              },
              [{ text: captionText }],
              { url: rawNode.src !== undefined ? 'src' : 'url' }
            ),
          ];
        }
        if (sourceType === 'paragraph' || sourceType === 'heading') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            sourceType === 'heading'
              ? 'children direction format indent tag type version'
              : LEXICAL_PARAGRAPH_KEYS
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          if (sourceType === 'paragraph') {
            const hasText = hasDescendantText(rawChildren);
            if (
              rawNode.textFormat != null &&
              rawNode.textFormat !== 0 &&
              (typeof rawNode.textFormat !== 'number' || !hasText)
            ) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${nodePath}.textFormat`,
                sourceType
              );
            }
            if (
              rawNode.textStyle != null &&
              rawNode.textStyle !== '' &&
              (typeof rawNode.textStyle !== 'string' || !hasText)
            ) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${nodePath}.textStyle`,
                sourceType
              );
            }
          } else {
            warnNonEmptyAttr(
              state,
              rawNode.indent,
              `${nodePath}.indent`,
              sourceType
            );
          }
          const rawTag =
            sourceType === 'heading'
              ? typeof rawNode.tag === 'string'
                ? rawNode.tag.trim().replace(/^h/iu, '')
                : rawNode.tag == null
                  ? 1
                  : rawNode.tag
              : undefined;
          return [
            createImportedElement(
              sourceType,
              nodePath,
              sourceType,
              {
                indent:
                  sourceType === 'paragraph'
                    ? readIndent(
                        rawNode.indent,
                        `${nodePath}.indent`,
                        sourceType
                      )
                    : undefined,
                level: rawTag,
                textAlign: readAlignment(rawNode.format),
              },
              convertNodes(rawChildren, childrenPath, true),
              sourceType === 'heading'
                ? { level: 'tag', textAlign: 'format' }
                : { textAlign: 'format' }
            ),
          ];
        }
        if (sourceType === 'quote') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'children direction format indent type version'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
          return [
            createImportedElement(
              'blockquote',
              nodePath,
              sourceType,
              undefined,
              convertNodes(rawChildren, childrenPath, true)
            ),
          ];
        }
        if (sourceType === 'code') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'children direction format indent language type version'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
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
              const childType =
                typeof child.type === 'string' ? child.type : 'text';
              incrementNodeCount(state, childPath, childType);
              if (childType === 'linebreak' || childType === 'tab') {
                warnUnknownKeys(
                  state,
                  child,
                  childPath,
                  childType,
                  childType === 'tab'
                    ? 'detail format mode style text type version'
                    : 'type version'
                );
                return childType === 'tab' ? '\t' : '\n';
              }
              if (typeof child.format === 'number' && child.format > 0) {
                recordDiagnostic(
                  state,
                  'dropped-mark',
                  `${childPath}.format`,
                  sourceType
                );
              }
              if (childType === 'text' || childType === 'code-highlight') {
                warnUnknownKeys(
                  state,
                  child,
                  childPath,
                  childType,
                  'detail format highlightType mode style text type version'
                );
                return readStringField(
                  state,
                  child.text,
                  `${childPath}.text`,
                  childType
                );
              }
              recordDiagnostic(state, 'fallback-block', childPath, childType);
              return collectFallbackText(child);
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
                  rawNode.language,
                  `${nodePath}.language`,
                  sourceType
                ),
              },
              [{ text: codeText }]
            ),
          ];
        }
        if (sourceType === 'horizontalrule') {
          warnUnknownKeys(state, rawNode, nodePath, sourceType, 'type version');
          return [
            createImportedElement('horizontalRule', nodePath, sourceType),
          ];
        }
        if (sourceType === 'list') {
          return withDepth(state, nodePath, sourceType, () =>
            convertList(rawNode, nodePath, 1)
          );
        }
        if (sourceType === 'table') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'children colWidths direction format indent type version'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
          return [
            withDepth(state, nodePath, sourceType, () =>
              createImportedElement(
                sourceType,
                nodePath,
                sourceType,
                {
                  columnWidths: readColumnWidths(
                    state,
                    rawNode.colWidths,
                    `${nodePath}.colWidths`,
                    sourceType
                  ),
                },
                rawChildren.flatMap((rawRow, rowIndex) => {
                  const rowPath = `${childrenPath}[${rowIndex}]`;
                  if (!isRecord(rawRow) || typeof rawRow.type !== 'string') {
                    recordDiagnostic(
                      state,
                      'unsupported-node',
                      rowPath,
                      'unknown'
                    );
                    return [];
                  }
                  incrementNodeCount(state, rowPath, rawRow.type);
                  const rawRowChildren = Array.isArray(rawRow.children)
                    ? rawRow.children
                    : [];
                  const customRow = applyCustomNodeMapper(
                    state,
                    rawRow.type,
                    rawRow,
                    rowPath,
                    rawRowChildren.length > 0,
                    (nodes) =>
                      withDepth(state, rowPath, rawRow.type as string, () =>
                        convertNodes(nodes, `${rowPath}.children`)
                      )
                  );
                  if (customRow) return customRow;

                  if (rawRow.type !== 'tablerow') {
                    recordDiagnostic(
                      state,
                      'fallback-block',
                      rowPath,
                      rawRow.type
                    );
                  }
                  warnUnknownKeys(
                    state,
                    rawRow,
                    rowPath,
                    rawRow.type,
                    'children direction format height indent type version'
                  );
                  checkLexicalDirection(state, rawRow, rowPath, rawRow.type);
                  warnNonEmptyAttr(
                    state,
                    rawRow.format,
                    `${rowPath}.format`,
                    rawRow.type
                  );
                  warnNonEmptyAttr(
                    state,
                    rawRow.indent,
                    `${rowPath}.indent`,
                    rawRow.type
                  );
                  readArrayField(
                    state,
                    rawRow.children,
                    `${rowPath}.children`,
                    rawRow.type
                  );

                  return [
                    createImportedElement(
                      'tableRow',
                      rowPath,
                      rawRow.type,
                      {
                        height: readPositiveWidth(
                          state,
                          rawRow.height,
                          `${rowPath}.height`,
                          rawRow.type
                        ),
                      },
                      rawRowChildren.flatMap((rawCell, cellIndex) => {
                        const cellPath = `${rowPath}.children[${cellIndex}]`;
                        if (
                          !isRecord(rawCell) ||
                          typeof rawCell.type !== 'string'
                        ) {
                          recordDiagnostic(
                            state,
                            'unsupported-node',
                            cellPath,
                            'unknown'
                          );
                          return [];
                        }
                        incrementNodeCount(state, cellPath, rawCell.type);
                        const rawCellChildren = Array.isArray(rawCell.children)
                          ? rawCell.children
                          : [];
                        const customCell = applyCustomNodeMapper(
                          state,
                          rawCell.type,
                          rawCell,
                          cellPath,
                          rawCellChildren.length > 0,
                          (nodes) =>
                            withDepth(
                              state,
                              cellPath,
                              rawCell.type as string,
                              () => convertNodes(nodes, `${cellPath}.children`)
                            )
                        );
                        if (customCell) return customCell;

                        if (rawCell.type !== 'tablecell') {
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
                          'backgroundColor children colSpan direction format headerState indent rowSpan type version'
                        );
                        checkLexicalDirection(
                          state,
                          rawCell,
                          cellPath,
                          rawCell.type
                        );
                        warnNonEmptyAttr(
                          state,
                          rawCell.format,
                          `${cellPath}.format`,
                          rawCell.type
                        );
                        warnNonEmptyAttr(
                          state,
                          rawCell.indent,
                          `${cellPath}.indent`,
                          rawCell.type
                        );
                        readArrayField(
                          state,
                          rawCell.children,
                          `${cellPath}.children`,
                          rawCell.type
                        );
                        if (
                          rawCell.headerState != null &&
                          typeof rawCell.headerState !== 'number'
                        ) {
                          recordDiagnostic(
                            state,
                            'dropped-property',
                            `${cellPath}.headerState`,
                            rawCell.type
                          );
                        }
                        return [
                          createImportedElement(
                            'tableCell',
                            cellPath,
                            rawCell.type,
                            {
                              backgroundColor: rawCell.backgroundColor,
                              colSpan: readSpanOrStart(
                                state,
                                rawCell.colSpan,
                                `${cellPath}.colSpan`,
                                rawCell.type
                              ),
                              header:
                                typeof rawCell.headerState === 'number' &&
                                rawCell.headerState > 0
                                  ? true
                                  : undefined,
                              rowSpan: readSpanOrStart(
                                state,
                                rawCell.rowSpan,
                                `${cellPath}.rowSpan`,
                                rawCell.type
                              ),
                            },
                            convertNodes(
                              rawCellChildren,
                              `${cellPath}.children`
                            )
                          ),
                        ];
                      })
                    ),
                  ];
                })
              )
            ),
          ];
        }
        if (sourceType === 'youtube' || sourceType === 'embed') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'direction format indent type url version videoID'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
          const videoId = readOptionalStringField(
            state,
            rawNode.videoID,
            `${nodePath}.videoID`,
            sourceType
          );
          return [
            createImportedElement(
              'mediaEmbed',
              nodePath,
              sourceType,
              {
                provider: sourceType === 'youtube' ? 'youtube' : undefined,
                url:
                  rawNode.url ??
                  (videoId
                    ? `https://www.youtube.com/watch?v=${videoId}`
                    : undefined),
              },
              undefined,
              { url: rawNode.url !== undefined ? 'url' : 'videoID' }
            ),
          ];
        }
        if (sourceType === 'collapsible-container') {
          warnUnknownKeys(
            state,
            rawNode,
            nodePath,
            sourceType,
            'children direction format indent open type version'
          );
          checkLexicalDirection(state, rawNode, nodePath, sourceType);
          warnNonEmptyAttr(
            state,
            rawNode.format,
            `${nodePath}.format`,
            sourceType
          );
          warnNonEmptyAttr(
            state,
            rawNode.indent,
            `${nodePath}.indent`,
            sourceType
          );
          const summaryChildren: Descendant[] = [];
          const bodyChildren: Descendant[] = [];
          withDepth(state, nodePath, sourceType, () => {
            for (
              let childIndex = 0;
              childIndex < rawChildren.length;
              childIndex += 1
            ) {
              const child = rawChildren[childIndex];
              const childPath = `${childrenPath}[${childIndex}]`;
              if (!isRecord(child)) {
                recordDiagnostic(
                  state,
                  'unsupported-node',
                  childPath,
                  'unknown'
                );
                continue;
              }
              if (child.type === 'collapsible-title') {
                warnUnknownKeys(
                  state,
                  child,
                  childPath,
                  'collapsible-title',
                  'children direction format indent type version'
                );
                checkLexicalDirection(
                  state,
                  child,
                  childPath,
                  'collapsible-title'
                );
                const titleRaw = readArrayField(
                  state,
                  child.children,
                  `${childPath}.children`,
                  'collapsible-title'
                );
                summaryChildren.push(
                  ...convertNodes(titleRaw, `${childPath}.children`, true)
                );
              } else if (child.type === 'collapsible-content') {
                warnUnknownKeys(
                  state,
                  child,
                  childPath,
                  'collapsible-content',
                  'children direction format indent type version'
                );
                checkLexicalDirection(
                  state,
                  child,
                  childPath,
                  'collapsible-content'
                );
                const contentRaw = readArrayField(
                  state,
                  child.children,
                  `${childPath}.children`,
                  'collapsible-content'
                );
                bodyChildren.push(
                  ...convertNodes(contentRaw, `${childPath}.children`)
                );
              } else {
                bodyChildren.push(...convertNode(child, childPath));
              }
            }
          });
          return [
            createImportedElement(
              'details',
              nodePath,
              sourceType,
              {
                open: readBooleanField(
                  state,
                  rawNode.open,
                  `${nodePath}.open`,
                  sourceType
                ),
              },
              [
                createImportedElement(
                  'summary',
                  nodePath,
                  'collapsible-title',
                  undefined,
                  summaryChildren
                ),
                ...bodyChildren,
              ]
            ),
          ];
        }
        if (rawChildren.length > 0) {
          const inner = withDepth(state, nodePath, sourceType, () =>
            convertNodes(rawChildren, childrenPath, inlineContext)
          );
          if (inlineContext) {
            recordDiagnostic(state, 'fallback-block', nodePath, sourceType);
            return inner;
          }
          return createFallbackBlocks(state, sourceType, nodePath, inner);
        }
        recordDiagnostic(state, 'unsupported-node', nodePath, sourceType);
        return [];
      };

      const convertNodes = (
        rawNodes: unknown,
        path: string,
        inlineContext?: boolean
      ): Descendant[] => {
        if (!Array.isArray(rawNodes)) return [];
        const converted: Descendant[] = [];
        for (let index = 0; index < rawNodes.length; index += 1) {
          converted.push(
            ...convertNode(rawNodes[index], `${path}[${index}]`, inlineContext)
          );
        }
        return converted;
      };

      return convertNodes(root.children, '$.root.children');
    }
  );
}
