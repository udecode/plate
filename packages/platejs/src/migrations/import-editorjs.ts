import { decodeHtmlEntities } from '../core/render-values';
import type { Descendant } from '../core/types';
import {
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type ImportState,
  SAFE_REL_RE,
  type UnknownRecord,
  applyCustomMarkMapper,
  applyCustomNodeMapper,
  applyStandardMark,
  createFallbackBlocks,
  createImportedElement,
  incrementNodeCount,
  isRecord,
  readArrayField,
  readBooleanField,
  readNonEmptyString,
  readOptionalStringField,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  runImportPipeline,
  throwLimitExceeded,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';

const STRIP_HTML_TAG_RE = /^(?:embed|iframe|object|script|style|svg)$/u;
const VOID_HTML_TAG_RE =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/u;

const EDITORJS_DATA_KEYS: Readonly<Record<string, string>> = {
  attaches: 'caption file title url',
  checklist: 'items meta style',
  code: 'code language',
  delimiter: '',
  embed: 'caption embed service source width',
  header: 'alignment level text',
  image: 'caption file stretched url withBackground withBorder',
  list: 'items meta style',
  paragraph: 'alignment text',
  quote: 'alignment caption text',
  simpleImage: 'caption file stretched url withBackground withBorder',
  table: 'content stretched withHeadings',
  warning: 'message title',
};

const ALIGNMENT_TUNE_KEYS = 'alignment anyTuneName';
const CHAR_SLASH = 47;
const CHAR_EQ = 61;
const CHAR_GT = 62;

const isAsciiLetter = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const isTagNameChar = (code: number): boolean =>
  isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45;

const isAsciiSpace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13 || code === 12;

const findTagClose = (html: string, start: number): number => {
  let quote = 0;
  for (let i = start; i < html.length; i += 1) {
    const code = html.charCodeAt(i);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
};

const parseTagBody = (
  html: string,
  nameStart: number,
  closeIndex: number
): {
  attrs: Record<string, string>;
  selfClosing: boolean;
  tag: string;
} => {
  let cursor = nameStart;
  while (cursor < closeIndex && isTagNameChar(html.charCodeAt(cursor))) {
    cursor += 1;
  }
  const tag = html.slice(nameStart, cursor).toLowerCase();
  const attrs: Record<string, string> = Object.create(null);
  let selfClosing = false;

  while (cursor < closeIndex) {
    while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor >= closeIndex) break;
    if (html.charCodeAt(cursor) === CHAR_SLASH) {
      cursor += 1;
      while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor >= closeIndex) selfClosing = true;
      continue;
    }
    const attrStart = cursor;
    while (
      cursor < closeIndex &&
      !isAsciiSpace(html.charCodeAt(cursor)) &&
      html.charCodeAt(cursor) !== CHAR_EQ &&
      html.charCodeAt(cursor) !== CHAR_SLASH
    ) {
      cursor += 1;
    }
    if (cursor === attrStart) {
      cursor += 1;
      continue;
    }
    const attrName = html.slice(attrStart, cursor).toLowerCase();
    while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    let attrValue = '';
    if (cursor < closeIndex && html.charCodeAt(cursor) === CHAR_EQ) {
      cursor += 1;
      while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < closeIndex) {
        const quote = html.charCodeAt(cursor);
        if (quote === 34 || quote === 39) {
          cursor += 1;
          const valStart = cursor;
          while (cursor < closeIndex && html.charCodeAt(cursor) !== quote) {
            cursor += 1;
          }
          attrValue = decodeHtmlEntities(html.slice(valStart, cursor));
          if (cursor < closeIndex && html.charCodeAt(cursor) === quote) {
            cursor += 1;
          }
        } else {
          const valStart = cursor;
          while (
            cursor < closeIndex &&
            !isAsciiSpace(html.charCodeAt(cursor))
          ) {
            cursor += 1;
          }
          attrValue = decodeHtmlEntities(html.slice(valStart, cursor));
        }
      }
    }
    attrs[attrName] = attrValue;
  }

  return { attrs, selfClosing, tag };
};

const findClosingStripTagEnd = (
  html: string,
  tag: string,
  fromIndex: number
): number => {
  const tagLen = tag.length;
  let pos = fromIndex;
  while (pos < html.length) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return html.length;
    const nameStart = idx + 2;
    const nameEnd = nameStart + tagLen;
    if (
      nameEnd <= html.length &&
      html.slice(nameStart, nameEnd).toLowerCase() === tag
    ) {
      const nextCode = html.charCodeAt(nameEnd);
      if (nextCode === CHAR_GT) return nameEnd + 1;
      if (isAsciiSpace(nextCode) || nextCode === CHAR_SLASH) {
        const gt = html.indexOf('>', nameEnd);
        return gt === -1 ? html.length : gt + 1;
      }
    }
    pos = idx + 2;
  }
  return html.length;
};

interface HtmlTagFrame {
  href?: string;
  marks: UnknownRecord;
  ownHref?: string;
  ownMarks?: UnknownRecord;
  ownTarget?: string;
  tag: string;
  target?: string;
}

const recomputeTagFrames = (frames: HtmlTagFrame[], fromIndex: number) => {
  for (let i = fromIndex; i < frames.length; i += 1) {
    const prev = i > 0 ? frames[i - 1] : undefined;
    const frame = frames[i];
    frame.marks = prev
      ? frame.ownMarks
        ? { ...prev.marks, ...frame.ownMarks }
        : { ...prev.marks }
      : frame.ownMarks
        ? { ...frame.ownMarks }
        : {};
    frame.href = frame.ownHref !== undefined ? frame.ownHref : prev?.href;
    frame.target = frame.ownHref !== undefined ? frame.ownTarget : prev?.target;
  }
};

const parseInlineHtml = (
  state: ImportState,
  html: string,
  path: string,
  sourceType: string
): Descendant[] => {
  if (!html) return [{ text: '' }];
  const converted: Descendant[] = [];
  const openTags: HtmlTagFrame[] = [];

  const pushText = (text: string) => {
    if (!text) return;
    incrementNodeCount(state, path, 'htmlText');
    const top = openTags.at(-1);
    const leaf = (
      top && Object.keys(top.marks).length > 0
        ? { ...top.marks, text }
        : { text }
    ) as Descendant;
    converted.push(
      top?.href !== undefined
        ? createImportedElement(
            'link',
            path,
            'a',
            { target: top.target, url: top.href },
            [leaf],
            { url: '' }
          )
        : leaf
    );
  };

  let textStart = 0;
  for (let cursor = 0; cursor < html.length;) {
    const openIndex = html.indexOf('<', cursor);
    if (openIndex === -1) {
      pushText(decodeHtmlEntities(html.slice(textStart)));
      break;
    }

    const isComment = html.startsWith('<!--', openIndex);
    const nextCode = html.charCodeAt(openIndex + 1);
    const isCloseTag =
      nextCode === CHAR_SLASH && isAsciiLetter(html.charCodeAt(openIndex + 2));
    const isStartTag = isAsciiLetter(nextCode);

    if (!isComment && !isCloseTag && !isStartTag) {
      // Ordinary `<` (e.g. `if a < b and c > d`): keep scanning as literal text.
      cursor = openIndex + 1;
      continue;
    }

    if (openIndex > textStart) {
      pushText(decodeHtmlEntities(html.slice(textStart, openIndex)));
    }

    if (isComment) {
      const commentEnd = html.indexOf('-->', openIndex + 4);
      cursor = commentEnd === -1 ? html.length : commentEnd + 3;
      textStart = cursor;
      continue;
    }

    const closeIndex = findTagClose(html, openIndex + 1);
    if (closeIndex === -1) {
      pushText(decodeHtmlEntities(html.slice(openIndex)));
      break;
    }

    incrementNodeCount(state, path, 'htmlTag');
    cursor = closeIndex + 1;
    textStart = cursor;

    if (isCloseTag) {
      let nameEnd = openIndex + 2;
      while (nameEnd < closeIndex && isTagNameChar(html.charCodeAt(nameEnd))) {
        nameEnd += 1;
      }
      const closingTag = html.slice(openIndex + 2, nameEnd).toLowerCase();
      for (
        let stackIndex = openTags.length - 1;
        stackIndex >= 0;
        stackIndex -= 1
      ) {
        if (openTags[stackIndex].tag === closingTag) {
          openTags.splice(stackIndex, 1);
          if (stackIndex < openTags.length) {
            recomputeTagFrames(openTags, stackIndex);
          }
          break;
        }
      }
      continue;
    }

    const {
      attrs,
      selfClosing: parsedSelfClosing,
      tag,
    } = parseTagBody(html, openIndex + 1, closeIndex);
    const isVoid = parsedSelfClosing || VOID_HTML_TAG_RE.test(tag);

    if (STRIP_HTML_TAG_RE.test(tag)) {
      recordDiagnostic(
        state,
        'unsafe-url',
        path,
        sourceType,
        'lossless',
        `<${tag}>`
      );
      if (!isVoid) {
        cursor = findClosingStripTagEnd(html, tag, cursor);
        textStart = cursor;
      }
      continue;
    }

    if (tag === 'br') {
      pushText('\n');
      continue;
    }

    if (!isVoid && openTags.length >= state.maxDepth) {
      throwLimitExceeded(state, path, tag);
    }

    const prev = openTags.at(-1);
    if (tag === 'a') {
      for (const attrKey in attrs) {
        if (attrKey === 'href' || attrKey === 'target') continue;
        if (attrKey === 'rel') {
          const relVal = readNonEmptyString(attrs.rel);
          if (!relVal || SAFE_REL_RE.test(relVal)) continue;
        }
        recordDiagnostic(
          state,
          'dropped-property',
          `${path}.a.${attrKey}`,
          'a'
        );
      }
      if (!isVoid) {
        const ownHref = attrs.href ?? '';
        const ownTarget = readNonEmptyString(attrs.target);
        openTags.push({
          href: ownHref,
          marks: prev ? { ...prev.marks } : {},
          ownHref,
          ownTarget,
          tag,
          target: ownTarget,
        });
      }
      continue;
    }

    const customMark = applyCustomMarkMapper(
      state,
      tag,
      { attrs: { ...attrs }, type: tag },
      path
    );
    const addedMarks: UnknownRecord = customMark ? { ...customMark } : {};
    if (!customMark) {
      if (!applyStandardMark(addedMarks, tag)) {
        recordDiagnostic(state, 'dropped-mark', path, tag);
      } else {
        if (
          addedMarks.script &&
          prev?.marks.script &&
          prev.marks.script !== addedMarks.script
        ) {
          recordDiagnostic(state, 'dropped-mark', path, tag);
        }
        for (const attrKey in attrs) {
          if (
            attrKey === 'class' &&
            ((tag === 'mark' && attrs.class === 'cdx-marker') ||
              (tag === 'code' && attrs.class === 'inline-code'))
          ) {
            continue;
          }
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.${tag}.${attrKey}`,
            tag
          );
        }
      }
    }
    if (!isVoid) {
      openTags.push({
        href: prev?.href,
        marks: prev ? { ...prev.marks, ...addedMarks } : addedMarks,
        ownMarks: addedMarks,
        tag,
        target: prev?.target,
      });
    }
  }

  return converted.length > 0 ? converted : [{ text: '' }];
};

/** Import an Editor.js JSON output document (`{ blocks }`) into canonical Plate v54 format. */
export function importEditorJs(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return runImportPipeline(
    'editorjs',
    input,
    options,
    isRecord(input) && Array.isArray(input.blocks),
    (state) => {
      warnUnknownKeys(
        state,
        input as UnknownRecord,
        '$',
        'editorjs',
        'blocks time version'
      );

      const scanBlockTunes = (
        rawBlock: UnknownRecord,
        blockPath: string,
        sourceType: string,
        supportsAlignment: boolean
      ): { path: string; value: unknown } | undefined => {
        if (rawBlock.tunes == null) return undefined;
        if (!isRecord(rawBlock.tunes)) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${blockPath}.tunes`,
            sourceType
          );
          return undefined;
        }
        warnUnknownKeys(
          state,
          rawBlock.tunes,
          `${blockPath}.tunes`,
          sourceType,
          supportsAlignment ? ALIGNMENT_TUNE_KEYS : ''
        );
        if (!supportsAlignment) return undefined;

        const tuneKey =
          rawBlock.tunes.alignment !== undefined
            ? 'alignment'
            : rawBlock.tunes.anyTuneName !== undefined
              ? 'anyTuneName'
              : undefined;
        if (!tuneKey) return undefined;

        const tuneValue = rawBlock.tunes[tuneKey];
        if (!isRecord(tuneValue)) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${blockPath}.tunes.${tuneKey}`,
            sourceType
          );
          return undefined;
        }
        warnUnknownKeys(
          state,
          tuneValue,
          `${blockPath}.tunes.${tuneKey}`,
          sourceType,
          'alignment'
        );
        return {
          path: `${blockPath}.tunes.${tuneKey}.alignment`,
          value: tuneValue.alignment,
        };
      };

      const convertListItems = (
        items: readonly unknown[],
        listType: 'bulleted' | 'numbered' | 'task',
        indent: number,
        path: string,
        initialStart?: number
      ): Descendant[] => {
        const converted: Descendant[] = [];
        let listStart = initialStart;

        for (let index = 0; index < items.length; index += 1) {
          const item = items[index];
          const itemPath = `${path}[${index}]`;
          incrementNodeCount(state, itemPath, 'listItem');

          const paragraphProps: UnknownRecord = {
            indent,
            listStart,
            listType,
          };

          if (typeof item === 'string') {
            if (listType === 'task') paragraphProps.checked = false;
            converted.push(
              createImportedElement(
                'paragraph',
                itemPath,
                'list',
                paragraphProps,
                parseInlineHtml(state, item, itemPath, 'list')
              )
            );
            listStart = undefined;
          } else if (isRecord(item)) {
            warnUnknownKeys(
              state,
              item,
              itemPath,
              'list',
              'checked content items meta text'
            );
            const textKey = item.content !== undefined ? 'content' : 'text';
            const rawText = readStringField(
              state,
              item[textKey],
              `${itemPath}.${textKey}`,
              'list'
            );
            const meta = isRecord(item.meta) ? item.meta : undefined;
            if (item.meta != null && !meta) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${itemPath}.meta`,
                'list'
              );
            }
            if (meta) {
              warnUnknownKeys(
                state,
                meta,
                `${itemPath}.meta`,
                'list',
                listType === 'task' ? 'checked' : ''
              );
            }
            if (listType === 'task') {
              const metaChecked =
                meta?.checked !== undefined
                  ? readBooleanField(
                      state,
                      meta.checked,
                      `${itemPath}.meta.checked`,
                      'list'
                    )
                  : undefined;
              const itemChecked =
                metaChecked === undefined
                  ? readBooleanField(
                      state,
                      item.checked,
                      `${itemPath}.checked`,
                      'list'
                    )
                  : undefined;
              paragraphProps.checked = metaChecked ?? itemChecked ?? false;
            }
            converted.push(
              createImportedElement(
                'paragraph',
                itemPath,
                'list',
                paragraphProps,
                parseInlineHtml(
                  state,
                  rawText,
                  `${itemPath}.${textKey}`,
                  'list'
                )
              )
            );
            listStart = undefined;
            const nestedItems = readArrayField(
              state,
              item.items,
              `${itemPath}.items`,
              'list'
            );
            if (nestedItems.length > 0) {
              converted.push(
                ...withDepth(state, itemPath, 'list', () =>
                  convertListItems(
                    nestedItems,
                    listType,
                    indent + 1,
                    `${itemPath}.items`
                  )
                )
              );
            }
          } else {
            recordDiagnostic(state, 'unsupported-node', itemPath, 'list');
          }
        }

        return converted;
      };

      const convertBlocks = (
        rawBlocks: readonly unknown[],
        blocksPath: string
      ): Descendant[] => {
        const blocks: Descendant[] = [];

        for (
          let blockIndex = 0;
          blockIndex < rawBlocks.length;
          blockIndex += 1
        ) {
          const rawBlock = rawBlocks[blockIndex];
          const blockPath = `${blocksPath}[${blockIndex}]`;
          if (!isRecord(rawBlock) || typeof rawBlock.type !== 'string') {
            recordDiagnostic(state, 'unsupported-node', blockPath, 'unknown');
            continue;
          }

          const sourceType = rawBlock.type;
          incrementNodeCount(state, blockPath, sourceType);

          const dataRecord = isRecord(rawBlock.data)
            ? rawBlock.data
            : undefined;
          const hasNestedChildren = Boolean(
            dataRecord &&
            ((Array.isArray(dataRecord.blocks) &&
              dataRecord.blocks.length > 0) ||
              (Array.isArray(dataRecord.items) && dataRecord.items.length > 0))
          );
          const customNodes = applyCustomNodeMapper(
            state,
            sourceType,
            rawBlock,
            blockPath,
            hasNestedChildren,
            (nodes) =>
              withDepth(state, blockPath, sourceType, () => {
                if (nodes.every((entry) => typeof entry === 'string')) {
                  return nodes.flatMap((entry, entryIndex) =>
                    parseInlineHtml(
                      state,
                      entry,
                      `${blockPath}.children[${entryIndex}]`,
                      sourceType
                    )
                  );
                }
                return convertBlocks(nodes, `${blockPath}.children`);
              })
          );
          if (customNodes) {
            blocks.push(...customNodes);
            continue;
          }

          warnUnknownKeys(
            state,
            rawBlock,
            blockPath,
            sourceType,
            'data id tunes type'
          );

          const { id } = rawBlock;
          const data = dataRecord ?? {};
          if (rawBlock.data != null && !dataRecord) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${blockPath}.data`,
              sourceType
            );
          }

          const allowedDataKeys = Object.hasOwn(EDITORJS_DATA_KEYS, sourceType)
            ? EDITORJS_DATA_KEYS[sourceType]
            : undefined;
          if (allowedDataKeys !== undefined) {
            warnUnknownKeys(
              state,
              data,
              `${blockPath}.data`,
              sourceType,
              allowedDataKeys
            );
          }

          const supportsAlignment =
            sourceType === 'paragraph' ||
            sourceType === 'header' ||
            sourceType === 'quote';
          const tuneAlignment =
            allowedDataKeys !== undefined
              ? scanBlockTunes(
                  rawBlock,
                  blockPath,
                  sourceType,
                  supportsAlignment
                )
              : undefined;
          const textAlign =
            data.alignment !== undefined
              ? data.alignment
              : tuneAlignment?.value;
          const textAlignPath =
            data.alignment !== undefined
              ? `${blockPath}.data.alignment`
              : (tuneAlignment?.path ?? `${blockPath}.data.alignment`);

          if (sourceType === 'paragraph' || sourceType === 'header') {
            const rawText = readStringField(
              state,
              data.text,
              `${blockPath}.data.text`,
              sourceType
            );
            blocks.push(
              createImportedElement(
                sourceType === 'header' ? 'heading' : sourceType,
                blockPath,
                sourceType,
                {
                  id,
                  level:
                    sourceType === 'header' ? (data.level ?? 2) : undefined,
                  textAlign,
                },
                parseInlineHtml(
                  state,
                  rawText,
                  `${blockPath}.data.text`,
                  sourceType
                ),
                sourceType === 'header'
                  ? { level: 'data.level', textAlign: textAlignPath }
                  : { textAlign: textAlignPath }
              )
            );
          } else if (sourceType === 'list' || sourceType === 'checklist') {
            if (
              data.style != null &&
              data.style !== 'ordered' &&
              data.style !== 'unordered' &&
              data.style !== 'checklist'
            ) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.data.style`,
                sourceType
              );
            }
            const listType =
              sourceType === 'checklist' || data.style === 'checklist'
                ? 'task'
                : data.style === 'ordered'
                  ? 'numbered'
                  : 'bulleted';
            let initialStart: number | undefined;
            if (data.meta != null && !isRecord(data.meta)) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.data.meta`,
                sourceType
              );
            } else if (isRecord(data.meta)) {
              warnUnknownKeys(
                state,
                data.meta,
                `${blockPath}.data.meta`,
                sourceType,
                listType === 'numbered' ? 'counterType start' : ''
              );
              if (listType === 'numbered') {
                if (
                  data.meta.counterType != null &&
                  data.meta.counterType !== 'numeric'
                ) {
                  recordDiagnostic(
                    state,
                    'dropped-property',
                    `${blockPath}.data.meta.counterType`,
                    sourceType
                  );
                }
                initialStart = readSpanOrStart(
                  state,
                  data.meta.start,
                  `${blockPath}.data.meta.start`,
                  sourceType
                );
              }
            }
            const listItems = readArrayField(
              state,
              data.items,
              `${blockPath}.data.items`,
              sourceType
            );
            blocks.push(
              ...convertListItems(
                listItems,
                listType,
                1,
                `${blockPath}.data.items`,
                initialStart
              )
            );
          } else if (sourceType === 'quote') {
            const rawText = readStringField(
              state,
              data.text,
              `${blockPath}.data.text`,
              sourceType
            );
            const caption = readStringField(
              state,
              data.caption,
              `${blockPath}.data.caption`,
              sourceType
            );
            const quoteChildren = [
              createImportedElement(
                'paragraph',
                blockPath,
                sourceType,
                { textAlign },
                parseInlineHtml(
                  state,
                  rawText,
                  `${blockPath}.data.text`,
                  sourceType
                ),
                { textAlign: textAlignPath }
              ),
            ];
            if (caption.trim()) {
              quoteChildren.push(
                createImportedElement(
                  'paragraph',
                  blockPath,
                  sourceType,
                  undefined,
                  parseInlineHtml(
                    state,
                    caption,
                    `${blockPath}.data.caption`,
                    sourceType
                  )
                )
              );
            }
            blocks.push(
              createImportedElement(
                'blockquote',
                blockPath,
                sourceType,
                { id },
                quoteChildren
              )
            );
          } else if (sourceType === 'code') {
            blocks.push(
              createImportedElement(
                'codeBlock',
                blockPath,
                sourceType,
                {
                  id,
                  language: readOptionalStringField(
                    state,
                    data.language,
                    `${blockPath}.data.language`,
                    sourceType
                  ),
                },
                [
                  {
                    text: readStringField(
                      state,
                      data.code,
                      `${blockPath}.data.code`,
                      sourceType
                    ),
                  },
                ]
              )
            );
          } else if (sourceType === 'delimiter') {
            blocks.push(
              createImportedElement('horizontalRule', blockPath, sourceType, {
                id,
              })
            );
          } else if (sourceType === 'table') {
            if (data.stretched != null && data.stretched !== false) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.data.stretched`,
                sourceType
              );
            }
            const withHeadings =
              readBooleanField(
                state,
                data.withHeadings,
                `${blockPath}.data.withHeadings`,
                sourceType
              ) === true;
            const rawContent = readArrayField(
              state,
              data.content,
              `${blockPath}.data.content`,
              sourceType
            );
            const rows: Descendant[] = [];
            for (
              let rowIndex = 0;
              rowIndex < rawContent.length;
              rowIndex += 1
            ) {
              const rawRow = rawContent[rowIndex];
              const rowPath = `${blockPath}.data.content[${rowIndex}]`;
              if (!Array.isArray(rawRow)) {
                recordDiagnostic(state, 'unsupported-node', rowPath, 'table');
                continue;
              }
              incrementNodeCount(state, rowPath, 'tableRow');
              const cells: Descendant[] = [];
              for (
                let cellIndex = 0;
                cellIndex < rawRow.length;
                cellIndex += 1
              ) {
                const rawCell = rawRow[cellIndex];
                const cellPath = `${rowPath}[${cellIndex}]`;
                incrementNodeCount(state, cellPath, 'tableCell');
                if (typeof rawCell !== 'string') {
                  recordDiagnostic(
                    state,
                    'unsupported-node',
                    cellPath,
                    'table'
                  );
                }
                cells.push(
                  createImportedElement(
                    'tableCell',
                    cellPath,
                    sourceType,
                    withHeadings && rowIndex === 0
                      ? { header: true }
                      : undefined,
                    parseInlineHtml(
                      state,
                      typeof rawCell === 'string' ? rawCell : '',
                      cellPath,
                      'table'
                    )
                  )
                );
              }
              rows.push(
                createImportedElement(
                  'tableRow',
                  rowPath,
                  sourceType,
                  undefined,
                  cells
                )
              );
            }
            blocks.push(
              createImportedElement(
                'table',
                blockPath,
                sourceType,
                { id },
                rows
              )
            );
          } else if (
            sourceType === 'image' ||
            sourceType === 'simpleImage' ||
            sourceType === 'embed' ||
            sourceType === 'attaches'
          ) {
            if (sourceType === 'image' || sourceType === 'simpleImage') {
              for (const flagKey of [
                'stretched',
                'withBackground',
                'withBorder',
              ] as const) {
                if (data[flagKey] != null && data[flagKey] !== false) {
                  recordDiagnostic(
                    state,
                    'dropped-property',
                    `${blockPath}.data.${flagKey}`,
                    sourceType
                  );
                }
              }
            }
            const fileRecord = isRecord(data.file) ? data.file : undefined;
            if (data.file != null && !fileRecord) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${blockPath}.data.file`,
                sourceType
              );
            }
            if (fileRecord) {
              warnUnknownKeys(
                state,
                fileRecord,
                `${blockPath}.data.file`,
                sourceType,
                sourceType === 'attaches' ? 'name url' : 'url'
              );
            }
            let attachName: string | undefined;
            if (sourceType === 'attaches') {
              const titleStr = readOptionalStringField(
                state,
                data.title,
                `${blockPath}.data.title`,
                sourceType
              );
              const fileNameStr = readOptionalStringField(
                state,
                fileRecord?.name,
                `${blockPath}.data.file.name`,
                sourceType
              );
              if (titleStr && fileNameStr && titleStr !== fileNameStr) {
                recordDiagnostic(
                  state,
                  'dropped-property',
                  `${blockPath}.data.file.name`,
                  sourceType
                );
              }
              attachName = titleStr ?? fileNameStr;
            }
            const rawUrl =
              sourceType === 'embed'
                ? (data.embed ?? data.source)
                : fileRecord
                  ? fileRecord.url
                  : data.url;
            const urlKey =
              sourceType === 'embed'
                ? data.embed !== undefined
                  ? 'data.embed'
                  : 'data.source'
                : fileRecord
                  ? 'data.file.url'
                  : 'data.url';
            const caption = readStringField(
              state,
              data.caption,
              `${blockPath}.data.caption`,
              sourceType
            );
            blocks.push(
              createImportedElement(
                sourceType === 'embed'
                  ? 'mediaEmbed'
                  : sourceType === 'attaches'
                    ? 'file'
                    : 'image',
                blockPath,
                sourceType,
                {
                  id,
                  name: attachName,
                  provider:
                    sourceType === 'embed'
                      ? readOptionalStringField(
                          state,
                          data.service,
                          `${blockPath}.data.service`,
                          sourceType
                        )
                      : undefined,
                  url: rawUrl,
                  width:
                    sourceType === 'embed'
                      ? readPositiveWidth(
                          state,
                          data.width,
                          `${blockPath}.data.width`,
                          sourceType
                        )
                      : undefined,
                },
                caption
                  ? parseInlineHtml(
                      state,
                      caption,
                      `${blockPath}.data.caption`,
                      sourceType
                    )
                  : undefined,
                { url: urlKey }
              )
            );
          } else if (sourceType === 'warning') {
            const title = readStringField(
              state,
              data.title,
              `${blockPath}.data.title`,
              sourceType
            );
            const message = readStringField(
              state,
              data.message,
              `${blockPath}.data.message`,
              sourceType
            );
            const calloutChildren: Descendant[] = [];
            if (title.trim()) {
              calloutChildren.push(
                createImportedElement(
                  'paragraph',
                  blockPath,
                  sourceType,
                  undefined,
                  parseInlineHtml(
                    state,
                    title,
                    `${blockPath}.data.title`,
                    sourceType
                  )
                )
              );
            }
            if (message.trim() || calloutChildren.length === 0) {
              calloutChildren.push(
                createImportedElement(
                  'paragraph',
                  blockPath,
                  sourceType,
                  undefined,
                  parseInlineHtml(
                    state,
                    message,
                    `${blockPath}.data.message`,
                    sourceType
                  )
                )
              );
            }
            blocks.push(
              createImportedElement(
                'callout',
                blockPath,
                sourceType,
                { id, variant: 'warning' },
                calloutChildren
              )
            );
          } else {
            const rawText = typeof data.text === 'string' ? data.text : '';
            if (rawText.trim()) {
              blocks.push(
                ...createFallbackBlocks(
                  state,
                  sourceType,
                  blockPath,
                  parseInlineHtml(
                    state,
                    rawText,
                    `${blockPath}.data.text`,
                    sourceType
                  ),
                  id
                )
              );
            } else {
              recordDiagnostic(
                state,
                'unsupported-node',
                blockPath,
                sourceType
              );
            }
          }
        }

        return blocks;
      };

      return convertBlocks(
        (input as UnknownRecord).blocks as unknown[],
        '$.blocks'
      );
    }
  );
}
