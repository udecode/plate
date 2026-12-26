import type { Descendant } from '../core/types';
import {
  createFallbackBlocks,
  createImportedElement,
  isRecord,
  mapIndexedNodes,
  readArrayField,
  readOptionalStringField,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import {
  EDITORJS_MEDIA_SPEC,
  buildHtmlParagraphs,
  convertEditorJsListItems,
  convertEditorJsMedia,
  convertEditorJsTable,
  scanEditorJsBlockTunes,
} from './import-editorjs-blocks.internal';
import { parseInlineHtml } from './import-editorjs-html.internal';
import { runImportPipeline } from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  UnknownRecord,
} from './import-types.internal';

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

      const convertBlocks = (
        rawBlocks: readonly unknown[],
        blocksPath: string
      ): Descendant[] =>
        mapIndexedNodes(rawBlocks, blocksPath, (rawBlockInput, blockPath) =>
          dispatchTypedNode(
            state,
            rawBlockInput,
            blockPath,
            (nodes, _rec, sourceType) =>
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
              }),
            (rawBlock, sourceType) => {
              warnUnknownKeys(
                state,
                rawBlock,
                blockPath,
                sourceType,
                'data id tunes type'
              );

              const { id } = rawBlock;
              const dataRecord = isRecord(rawBlock.data)
                ? rawBlock.data
                : undefined;
              const data = dataRecord ?? {};
              if (rawBlock.data != null && !dataRecord) {
                recordDiagnostic(
                  state,
                  'dropped-property',
                  `${blockPath}.data`,
                  sourceType
                );
              }

              const allowedDataKeys = Object.hasOwn(
                EDITORJS_DATA_KEYS,
                sourceType
              )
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
                  ? scanEditorJsBlockTunes(
                      state,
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

              const handleParagraphOrHeader = (): Descendant[] => {
                const isHeader = sourceType === 'header';
                const rawText = readStringField(
                  state,
                  data.text,
                  `${blockPath}.data.text`,
                  sourceType
                );
                return [
                  createImportedElement(
                    isHeader ? 'heading' : sourceType,
                    blockPath,
                    sourceType,
                    {
                      id,
                      level: isHeader ? (data.level ?? 2) : undefined,
                      textAlign,
                    },
                    parseInlineHtml(
                      state,
                      rawText,
                      `${blockPath}.data.text`,
                      sourceType
                    ),
                    isHeader
                      ? { level: 'data.level', textAlign: textAlignPath }
                      : { textAlign: textAlignPath }
                  ),
                ];
              };

              const handleList = (): Descendant[] => {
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
                return convertEditorJsListItems(
                  state,
                  listItems,
                  listType,
                  1,
                  `${blockPath}.data.items`,
                  initialStart
                );
              };

              const handlers: Readonly<Record<string, () => Descendant[]>> = {
                checklist: handleList,
                code: () => [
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
                  ),
                ],
                delimiter: () => [
                  createImportedElement(
                    'horizontalRule',
                    blockPath,
                    sourceType,
                    {
                      id,
                    }
                  ),
                ],
                header: handleParagraphOrHeader,
                list: handleList,
                paragraph: handleParagraphOrHeader,
                quote: () => [
                  createImportedElement(
                    'blockquote',
                    blockPath,
                    sourceType,
                    { id },
                    buildHtmlParagraphs(state, blockPath, sourceType, [
                      {
                        alwaysEmit: true,
                        key: 'text',
                        keyMap: { textAlign: textAlignPath },
                        props: { textAlign },
                        value: data.text,
                      },
                      { key: 'caption', value: data.caption },
                    ])
                  ),
                ],
                table: () => [
                  convertEditorJsTable(state, data, blockPath, sourceType, id),
                ],
                warning: () => [
                  createImportedElement(
                    'callout',
                    blockPath,
                    sourceType,
                    { id, variant: 'warning' },
                    buildHtmlParagraphs(state, blockPath, sourceType, [
                      { key: 'title', value: data.title },
                      {
                        emitWhenEmpty: true,
                        key: 'message',
                        value: data.message,
                      },
                    ])
                  ),
                ],
              };

              if (Object.hasOwn(handlers, sourceType)) {
                return handlers[sourceType]();
              }
              if (Object.hasOwn(EDITORJS_MEDIA_SPEC, sourceType)) {
                return [
                  convertEditorJsMedia(
                    state,
                    data,
                    blockPath,
                    sourceType,
                    id,
                    EDITORJS_MEDIA_SPEC[sourceType]
                  ),
                ];
              }
              const rawText = typeof data.text === 'string' ? data.text : '';
              if (rawText.trim()) {
                return createFallbackBlocks(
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
                );
              }
              recordDiagnostic(
                state,
                'unsupported-node',
                blockPath,
                sourceType
              );
              return [];
            }
          )
        );

      return convertBlocks(
        (input as UnknownRecord).blocks as unknown[],
        '$.blocks'
      );
    }
  );
}
