import type { Descendant } from '../core/types';
import {
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  type ImportState,
  type UnknownRecord,
  acceptsIndent,
  applyCustomNodeMapper,
  applyListPropsToBlock,
  createImportedElement,
  extractPlainText,
  incrementNodeCount,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  readNonEmptyString,
  readOptionalStringField,
  readPositiveNumber,
  readPositiveWidth,
  readStringField,
  readTextMarks,
  recordDiagnostic,
  runImportPipeline,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';

const QUILL_CSS_MAP: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  color: 'color',
  font: 'fontFamily',
  size: 'fontSize',
};

const QUILL_LINE_ATTR_KEYS =
  'align blockquote code-block header indent list table';
const QUILL_LINE_ATTR_SET = new Set(QUILL_LINE_ATTR_KEYS.split(' '));
const QUILL_LIST_RE = /^(?:bullet|checked|ordered|unchecked)$/u;

type QuillLine = Readonly<{
  block: Descendant;
  codeLanguage?: string | null;
  kind: 'blockquote' | 'code' | 'normal' | 'table';
  path: string;
  rowId?: string;
}>;

type PendingLinePart =
  | Readonly<{ kind: 'inline'; nodes: Descendant[] }>
  | Readonly<{
      block: Descendant;
      kind: 'block';
      path: string;
      sourceType: string;
    }>;

const warnPresentLineAttrs = (
  state: ImportState,
  attrs: UnknownRecord,
  path: string,
  sourceType: string,
  disallowedKeys: readonly string[]
): void => {
  for (const key of disallowedKeys) {
    const val = attrs[key];
    if (val != null && val !== false && val !== 0 && val !== '') {
      recordDiagnostic(state, 'dropped-property', `${path}.${key}`, sourceType);
    }
  }
};

/** Import a Quill Delta JSON document (`{ ops }`) into canonical Plate v54 format. */
export function importQuillDelta(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return runImportPipeline(
    'quill',
    input,
    options,
    isRecord(input) && Array.isArray(input.ops),
    (state) => {
      warnUnknownKeys(state, input as UnknownRecord, '$', 'quill', 'ops');

      const convertOps = (
        ops: readonly unknown[],
        opsPath: string
      ): Descendant[] => {
        const lines: QuillLine[] = [];
        let inlineRun: Descendant[] = [];
        let lineParts: PendingLinePart[] = [];
        let pendingStandaloneLineIndex = -1;

        const applyAttrsToStandaloneBlock = (
          lineIndex: number,
          attrs: UnknownRecord | undefined,
          opPath: string
        ) => {
          if (!attrs) return;
          const embedLine = lines[lineIndex];
          const embedBlock = embedLine?.block;
          const indent = readPositiveNumber(attrs.indent, true);
          if (
            indent !== undefined &&
            isElementNode(embedBlock) &&
            acceptsIndent(state, embedBlock.type)
          ) {
            lines[lineIndex] = {
              ...embedLine,
              block: { ...embedBlock, indent },
            };
            warnUnknownKeys(
              state,
              attrs,
              `${opPath}.attributes`,
              embedBlock.type,
              'indent'
            );
          } else {
            warnUnknownKeys(
              state,
              attrs,
              `${opPath}.attributes`,
              isElementNode(embedBlock) ? embedBlock.type : 'embed',
              ''
            );
          }
        };

        const emitInlineSegment = (
          currentInline: Descendant[],
          attrs: UnknownRecord | undefined,
          path: string,
          isContinuationListSegment: boolean
        ) => {
          const codeBlockAttr = attrs?.['code-block'];
          if (codeBlockAttr && codeBlockAttr !== false) {
            if (
              typeof codeBlockAttr !== 'boolean' &&
              typeof codeBlockAttr !== 'string'
            ) {
              recordDiagnostic(
                state,
                'dropped-property',
                `${path}.attributes.code-block`,
                'code-block'
              );
            }
            if (
              currentInline.some(
                (node) => isTextNode(node) && Object.keys(node).length > 1
              )
            ) {
              recordDiagnostic(state, 'dropped-mark', path, 'code-block');
            }
            const codeLanguage =
              typeof codeBlockAttr === 'string' && codeBlockAttr !== 'plain'
                ? (readNonEmptyString(codeBlockAttr) ?? null)
                : null;
            lines.push({
              block: createImportedElement(
                'codeBlock',
                path,
                'code-block',
                { language: codeLanguage ?? undefined },
                [{ text: extractPlainText(currentInline, state) }]
              ),
              codeLanguage,
              kind: 'code',
              path,
            });
            return;
          }

          const tableRowId = readNonEmptyString(attrs?.table);
          if (tableRowId) {
            lines.push({
              block: createImportedElement(
                'paragraph',
                `${path}.attributes`,
                'table',
                { textAlign: attrs?.align },
                currentInline,
                { textAlign: 'align' }
              ),
              kind: 'table',
              path,
              rowId: tableRowId,
            });
            return;
          }

          const textAlign = attrs?.align;
          if (attrs?.blockquote === true) {
            lines.push({
              block: createImportedElement(
                'paragraph',
                `${path}.attributes`,
                'blockquote',
                { textAlign },
                currentInline,
                { textAlign: 'align' }
              ),
              kind: 'blockquote',
              path,
            });
            return;
          }

          if (attrs?.header != null && attrs.header !== false) {
            lines.push({
              block: createImportedElement(
                'heading',
                `${path}.attributes`,
                'header',
                { level: attrs.header, textAlign },
                currentInline,
                { level: 'header', textAlign: 'align' }
              ),
              kind: 'normal',
              path,
            });
            return;
          }

          const paragraphProps: UnknownRecord = { textAlign };
          const rawIndent = attrs?.indent;
          const indent = readPositiveNumber(rawIndent, true) ?? 0;
          const listAttr = attrs?.list;
          if (typeof listAttr === 'string' && QUILL_LIST_RE.test(listAttr)) {
            paragraphProps.indent = indent + 1;
            if (!isContinuationListSegment) {
              paragraphProps.listType =
                listAttr === 'ordered'
                  ? 'numbered'
                  : listAttr === 'bullet'
                    ? 'bulleted'
                    : 'task';
              if (listAttr === 'checked' || listAttr === 'unchecked') {
                paragraphProps.checked = listAttr === 'checked';
              }
            }
          } else if (indent > 0) {
            paragraphProps.indent = indent;
          }

          lines.push({
            block: createImportedElement(
              'paragraph',
              `${path}.attributes`,
              'quill',
              paragraphProps,
              currentInline,
              { textAlign: 'align' }
            ),
            kind: 'normal',
            path,
          });
        };

        const validateLineAttrs = (
          attrs: UnknownRecord | undefined,
          path: string,
          mixedInlineOp?: boolean
        ) => {
          if (!attrs) return;
          if (!mixedInlineOp) {
            warnUnknownKeys(
              state,
              attrs,
              `${path}.attributes`,
              'quill',
              QUILL_LINE_ATTR_KEYS
            );
          }
          if (attrs['code-block'] && attrs['code-block'] !== false) {
            warnPresentLineAttrs(
              state,
              attrs,
              `${path}.attributes`,
              'code-block',
              ['align', 'blockquote', 'header', 'indent', 'list', 'table']
            );
            return;
          }
          if (
            attrs.table != null &&
            attrs.table !== false &&
            typeof attrs.table !== 'string'
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${path}.attributes.table`,
              'table'
            );
          }
          if (readNonEmptyString(attrs.table)) {
            warnPresentLineAttrs(state, attrs, `${path}.attributes`, 'table', [
              'blockquote',
              'header',
              'indent',
              'list',
            ]);
            return;
          }
          if (
            attrs.blockquote != null &&
            typeof attrs.blockquote !== 'boolean'
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${path}.attributes.blockquote`,
              'blockquote'
            );
          }
          if (attrs.blockquote === true) {
            warnPresentLineAttrs(
              state,
              attrs,
              `${path}.attributes`,
              'blockquote',
              ['header', 'indent', 'list']
            );
            return;
          }
          if (attrs.header != null && attrs.header !== false) {
            warnPresentLineAttrs(state, attrs, `${path}.attributes`, 'header', [
              'indent',
              'list',
            ]);
            return;
          }
          const rawIndent = attrs.indent;
          if (
            rawIndent != null &&
            rawIndent !== 0 &&
            readPositiveNumber(rawIndent, true) === undefined
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${path}.attributes.indent`,
              'quill'
            );
          }
          const listAttr = attrs.list;
          if (
            listAttr != null &&
            listAttr !== false &&
            !(typeof listAttr === 'string' && QUILL_LIST_RE.test(listAttr))
          ) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${path}.attributes.list`,
              'list'
            );
          }
        };

        const flushLine = (
          attrs: UnknownRecord | undefined,
          path: string,
          mixedInlineOp?: boolean
        ) => {
          const parts = lineParts;
          const tailInline = inlineRun;
          lineParts = [];
          inlineRun = [];

          if (tailInline.length > 0) {
            parts.push({ kind: 'inline', nodes: tailInline });
          }

          // Pure block-embed line (e.g. `{ insert: { image } }, { insert: '\n' }` or custom block + `\n`).
          if (
            parts.length > 0 &&
            parts.every((part) => part.kind === 'block')
          ) {
            for (let i = 0; i < parts.length; i += 1) {
              const part = parts[i];
              if (part.kind !== 'block') continue;
              lines.push({
                block: part.block,
                kind: 'normal',
                path: part.path,
              });
              if (i === parts.length - 1 && attrs && !mixedInlineOp) {
                applyAttrsToStandaloneBlock(lines.length - 1, attrs, path);
              }
            }
            return;
          }

          validateLineAttrs(attrs, path, mixedInlineOp);

          // Plain line with no embedded blocks.
          if (parts.length === 0) {
            emitInlineSegment([], attrs, path, false);
            return;
          }
          if (parts.length === 1 && parts[0].kind === 'inline') {
            emitInlineSegment(parts[0].nodes, attrs, path, false);
            return;
          }

          // Mixed line: inline text and block embed(s) share one Quill line.
          // Plate cannot place block embeds inline inside text, so split while
          // preserving the line's formatting on every text segment and reporting loss.
          const isListLine =
            typeof attrs?.list === 'string' && QUILL_LIST_RE.test(attrs.list);
          const rawIndent = readPositiveNumber(attrs?.indent, true) ?? 0;
          const continuationIndent = isListLine
            ? rawIndent + 1
            : rawIndent || undefined;
          let emittedInlineSegment = false;

          for (const part of parts) {
            if (part.kind === 'inline') {
              emitInlineSegment(
                part.nodes,
                attrs,
                path,
                isListLine && emittedInlineSegment
              );
              emittedInlineSegment = true;
            } else {
              recordDiagnostic(
                state,
                'fallback-block',
                part.path,
                part.sourceType,
                'lossy',
                'Split mid-line block embed'
              );
              let { block } = part;
              if (
                continuationIndent !== undefined &&
                isElementNode(block) &&
                acceptsIndent(state, block.type)
              ) {
                block = applyListPropsToBlock(
                  state,
                  block,
                  { indent: continuationIndent },
                  part.path,
                  part.sourceType
                );
              }
              lines.push({ block, kind: 'normal', path: part.path });
            }
          }
        };

        for (let opIndex = 0; opIndex < ops.length; opIndex += 1) {
          const op = ops[opIndex];
          const opPath = `${opsPath}[${opIndex}]`;
          if (!isRecord(op)) {
            recordDiagnostic(state, 'unsupported-node', opPath, 'op');
            pendingStandaloneLineIndex = -1;
            continue;
          }
          incrementNodeCount(state, opPath, 'op');
          warnUnknownKeys(
            state,
            op,
            opPath,
            'op',
            'attributes delete insert retain'
          );

          const attrs = isRecord(op.attributes) ? op.attributes : undefined;
          if (op.attributes != null && !isRecord(op.attributes)) {
            recordDiagnostic(
              state,
              'dropped-property',
              `${opPath}.attributes`,
              'op'
            );
          }
          const insertValue = op.insert;
          if (insertValue === undefined) {
            if (op.retain !== undefined || op.delete !== undefined) {
              recordDiagnostic(state, 'unsupported-node', opPath, 'op');
            }
            pendingStandaloneLineIndex = -1;
            continue;
          }

          if (typeof insertValue === 'string') {
            const hasNewline = insertValue.includes('\n');
            const segments = insertValue.split('\n');
            let startSeg = 0;

            if (
              pendingStandaloneLineIndex !== -1 &&
              segments.length > 1 &&
              segments[0] === ''
            ) {
              if (attrs && segments.length === 2 && segments[1] === '') {
                applyAttrsToStandaloneBlock(
                  pendingStandaloneLineIndex,
                  attrs,
                  opPath
                );
              }
              pendingStandaloneLineIndex = -1;
              startSeg = 1;
            } else {
              pendingStandaloneLineIndex = -1;
            }

            let cachedMarks:
              | { link?: unknown; marks: UnknownRecord }
              | undefined;
            for (
              let segIndex = startSeg;
              segIndex < segments.length;
              segIndex += 1
            ) {
              const segment = segments[segIndex];
              if (segment) {
                if (!cachedMarks) {
                  let linkUrl: unknown;
                  cachedMarks = {
                    marks: attrs
                      ? readTextMarks(
                          state,
                          attrs,
                          `${opPath}.attributes`,
                          QUILL_CSS_MAP,
                          false,
                          (url) => {
                            linkUrl = url;
                          },
                          hasNewline ? QUILL_LINE_ATTR_SET : undefined
                        )
                      : {},
                  };
                  cachedMarks.link = linkUrl;
                }
                const leaf = {
                  ...cachedMarks.marks,
                  text: segment,
                } as Descendant;
                inlineRun.push(
                  cachedMarks.link !== undefined
                    ? createImportedElement(
                        'link',
                        `${opPath}.attributes`,
                        'link',
                        { url: cachedMarks.link },
                        [leaf],
                        { url: 'link' }
                      )
                    : leaf
                );
              }
              if (segIndex < segments.length - 1) {
                incrementNodeCount(state, opPath, 'line');
                flushLine(attrs, opPath, Boolean(segment));
              }
            }
          } else if (isRecord(insertValue)) {
            pendingStandaloneLineIndex = -1;
            const embedKeys = Object.keys(insertValue);
            const embedType = embedKeys[0] ?? 'embed';
            const customNodes = applyCustomNodeMapper(
              state,
              embedType,
              op,
              opPath,
              false,
              (nodes) =>
                withDepth(state, opPath, embedType, () =>
                  convertOps(nodes, `${opPath}.ops`)
                ),
              true
            );
            if (customNodes) {
              for (const node of customNodes) {
                if (isBlockElement(node, state)) {
                  if (inlineRun.length > 0) {
                    lineParts.push({ kind: 'inline', nodes: inlineRun });
                    inlineRun = [];
                  }
                  lineParts.push({
                    block: node,
                    kind: 'block',
                    path: opPath,
                    sourceType: embedType,
                  });
                } else {
                  inlineRun.push(node);
                }
              }
              continue;
            }

            warnUnknownKeys(
              state,
              insertValue,
              `${opPath}.insert`,
              embedType,
              embedType
            );

            if (embedType === 'formula') {
              if (attrs) {
                for (const key in attrs) {
                  if (
                    Object.hasOwn(attrs, key) &&
                    attrs[key] != null &&
                    attrs[key] !== false
                  ) {
                    recordDiagnostic(
                      state,
                      'dropped-mark',
                      `${opPath}.attributes.${key}`,
                      key
                    );
                  }
                }
              }
              inlineRun.push(
                createImportedElement('inlineEquation', opPath, embedType, {
                  latex: readStringField(
                    state,
                    insertValue.formula,
                    `${opPath}.insert.formula`,
                    embedType
                  ),
                })
              );
            } else if (
              embedType === 'image' ||
              embedType === 'video' ||
              embedType === 'divider' ||
              embedType === 'hr'
            ) {
              if (attrs) {
                warnUnknownKeys(
                  state,
                  attrs,
                  `${opPath}.attributes`,
                  embedType,
                  embedType === 'image'
                    ? 'alt width'
                    : embedType === 'video'
                      ? 'width'
                      : ''
                );
              }
              const embedBlock =
                embedType === 'divider' || embedType === 'hr'
                  ? createImportedElement('horizontalRule', opPath, embedType)
                  : createImportedElement(
                      embedType === 'image' ? 'image' : 'mediaEmbed',
                      `${opPath}.insert`,
                      embedType,
                      {
                        alt:
                          embedType === 'image'
                            ? readOptionalStringField(
                                state,
                                attrs?.alt,
                                `${opPath}.attributes.alt`,
                                embedType
                              )
                            : undefined,
                        url: insertValue[embedType],
                        width: readPositiveWidth(
                          state,
                          attrs?.width,
                          `${opPath}.attributes.width`,
                          embedType,
                          true
                        ),
                      },
                      undefined,
                      { url: embedType }
                    );

              // Block divider at start of line emits immediately and consumes an optional trailing `\n`.
              if (
                (embedType === 'divider' || embedType === 'hr') &&
                inlineRun.length === 0 &&
                lineParts.length === 0
              ) {
                lines.push({ block: embedBlock, kind: 'normal', path: opPath });
                pendingStandaloneLineIndex = lines.length - 1;
              } else {
                if (inlineRun.length > 0) {
                  lineParts.push({ kind: 'inline', nodes: inlineRun });
                  inlineRun = [];
                }
                lineParts.push({
                  block: embedBlock,
                  kind: 'block',
                  path: opPath,
                  sourceType: embedType,
                });
              }
            } else {
              recordDiagnostic(
                state,
                'unsupported-node',
                `${opPath}.insert`,
                embedType
              );
            }
          } else {
            pendingStandaloneLineIndex = -1;
            recordDiagnostic(
              state,
              'unsupported-node',
              `${opPath}.insert`,
              typeof insertValue
            );
          }
        }

        if (inlineRun.length > 0 || lineParts.length > 0) {
          flushLine(undefined, opsPath);
        }

        const blocks: Descendant[] = [];
        for (let lineIndex = 0; lineIndex < lines.length;) {
          const line = lines[lineIndex];
          if (line.kind === 'code') {
            const codeLines = [extractPlainText([line.block], state)];
            let nextIndex = lineIndex + 1;
            while (
              nextIndex < lines.length &&
              lines[nextIndex].kind === 'code' &&
              (lines[nextIndex].codeLanguage ?? null) ===
                (line.codeLanguage ?? null)
            ) {
              codeLines.push(extractPlainText([lines[nextIndex].block], state));
              nextIndex += 1;
            }
            blocks.push(
              createImportedElement(
                'codeBlock',
                line.path,
                'code-block',
                { language: line.codeLanguage ?? undefined },
                [{ text: codeLines.join('\n') }]
              )
            );
            lineIndex = nextIndex;
          } else if (line.kind === 'blockquote') {
            const quoteBlocks: Descendant[] = [];
            while (
              lineIndex < lines.length &&
              lines[lineIndex].kind === 'blockquote'
            ) {
              quoteBlocks.push(lines[lineIndex].block);
              lineIndex += 1;
            }
            blocks.push(
              createImportedElement(
                'blockquote',
                line.path,
                'blockquote',
                undefined,
                quoteBlocks
              )
            );
          } else if (line.kind === 'table') {
            const rows: Descendant[] = [];
            while (
              lineIndex < lines.length &&
              lines[lineIndex].kind === 'table'
            ) {
              const { rowId } = lines[lineIndex];
              const cells: Descendant[] = [];
              while (
                lineIndex < lines.length &&
                lines[lineIndex].kind === 'table' &&
                lines[lineIndex].rowId === rowId
              ) {
                cells.push(
                  createImportedElement(
                    'tableCell',
                    line.path,
                    'table',
                    undefined,
                    [lines[lineIndex].block]
                  )
                );
                lineIndex += 1;
              }
              rows.push(
                createImportedElement(
                  'tableRow',
                  line.path,
                  'table',
                  undefined,
                  cells
                )
              );
            }
            blocks.push(
              createImportedElement(
                'table',
                line.path,
                'table',
                undefined,
                rows
              )
            );
          } else {
            blocks.push(line.block);
            lineIndex += 1;
          }
        }

        return blocks;
      };

      return convertOps((input as UnknownRecord).ops as unknown[], '$.ops');
    }
  );
}
