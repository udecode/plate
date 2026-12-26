import type { Descendant } from '../core/types';
import {
  createImportedElement,
  incrementNodeCount,
  isBlockElement,
  isRecord,
  readOptionalStringField,
  readPositiveWidth,
  readStringField,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { applyCustomNodeMapper } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { runImportPipeline } from './import-pipeline.internal';
import {
  QUILL_LINE_ATTR_SET,
  applyAttrsToStandaloneBlock,
  flushQuillLine,
  groupQuillLines,
  type PendingLinePart,
  type QuillLine,
} from './import-quill-lines.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

const QUILL_CSS_MAP: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  color: 'color',
  font: 'fontFamily',
  size: 'fontSize',
};

const convertQuillEmbedOp = (
  state: ImportState,
  op: UnknownRecord,
  insertValue: UnknownRecord,
  attrs: UnknownRecord | undefined,
  opPath: string,
  inlineRun: Descendant[],
  lineParts: PendingLinePart[],
  lines: QuillLine[],
  convertNestedOps: (nodes: readonly unknown[], path: string) => Descendant[]
): number => {
  const embedType = Object.keys(insertValue)[0] ?? 'embed';
  const pushBlockPart = (block: Descendant, sourceType: string) => {
    if (inlineRun.length > 0) {
      lineParts.push({ kind: 'inline', nodes: inlineRun.splice(0) });
    }
    lineParts.push({ block, kind: 'block', path: opPath, sourceType });
  };

  const customNodes = applyCustomNodeMapper(
    state,
    embedType,
    op,
    opPath,
    (nodes) =>
      withDepth(state, opPath, embedType, () =>
        convertNestedOps(nodes, `${opPath}.ops`)
      ),
    true
  );
  if (customNodes) {
    for (const node of customNodes) {
      if (isBlockElement(node, state)) {
        pushBlockPart(node, embedType);
      } else {
        inlineRun.push(node);
      }
    }
    return -1;
  }

  warnUnknownKeys(state, insertValue, `${opPath}.insert`, embedType, embedType);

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
    return -1;
  }

  const isDivider = embedType === 'divider' || embedType === 'hr';
  if (isDivider || embedType === 'image' || embedType === 'video') {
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
    const embedBlock = isDivider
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

    if (isDivider && inlineRun.length === 0 && lineParts.length === 0) {
      lines.push({ block: embedBlock, kind: 'normal', path: opPath });
      return lines.length - 1;
    }
    pushBlockPart(embedBlock, embedType);
    return -1;
  }

  recordDiagnostic(state, 'unsupported-node', `${opPath}.insert`, embedType);
  return -1;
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

        const flush = (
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
          flushQuillLine(state, lines, parts, attrs, path, mixedInlineOp);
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
          if (op.attributes != null && !attrs) {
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
                  state,
                  lines,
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
                flush(attrs, opPath, Boolean(segment));
              }
            }
          } else if (isRecord(insertValue)) {
            pendingStandaloneLineIndex = convertQuillEmbedOp(
              state,
              op,
              insertValue,
              attrs,
              opPath,
              inlineRun,
              lineParts,
              lines,
              convertOps
            );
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
          flush(undefined, opsPath);
        }

        return groupQuillLines(state, lines);
      };

      return convertOps((input as UnknownRecord).ops as unknown[], '$.ops');
    }
  );
}
