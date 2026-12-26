import type { Editor } from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  cloneEditorJsonValue,
  createDetachedEditorSchema,
  type EditorDocumentValue,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  isLiveEditor,
  resolveLossPolicy,
  withPlateFormatCompilation,
} from '../../internal/plateAdapter.internal';
import type {
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { resolveCompiledDocxDocument } from './compileAst';
import { insertDocxInkBlocks } from './docxInk.internal';
import { namedRootDiagnostics } from './exportDiagnostics';
import {
  failedDocxExport,
  prepareSyncDocxExport,
  rejectedLoss,
  type SyncDocxCaptureResult,
} from './exportPrepare.internal';
import { captureExportSnapshot } from './exportProjection';
import { buildRetainedSourceDocx } from './exportSourceResolution.internal';
import {
  type CapturedExportSnapshot,
  type DocxDocumentExportOptions,
  type DocxExportOptions,
  type DocxExportResult,
  snapshotOutputOptions,
} from './exportTypes';
import { buildOoxmlDocx } from './ooxmlBuilder';
import { checkDocxOutput } from './outputSafety';

export {
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type ExportedDocxComments,
  toDocxComments,
  type ToDocxCommentsOptions,
} from './docxComments';
export type {
  DocxBlobSource,
  DocxCalloutVariantStyle,
  DocxComment,
  DocxDiagnostic,
  DocxDocumentExportOptions,
  DocxErrorDiagnostic,
  DocxExportOptions,
  DocxExportResult,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
  DocxWarningDiagnostic,
  Margins,
  PageSize,
} from './exportTypes';

class DocxGenerationError extends Error {
  constructor(cause: unknown) {
    super('DOCX output could not be generated.', { cause });
    this.name = 'DocxGenerationError';
  }
}

/**
 * Convert one detached document to a deliberate DOCX projection without
 * constructing or activating an editor runtime.
 */
export async function exportDocx(
  document: EditorDocumentValue,
  options: DocxDocumentExportOptions
): Promise<DocxExportResult>;
/** Convert one immutable editor snapshot to a deliberate DOCX projection. */
export async function exportDocx(
  editor: Editor,
  options: DocxExportOptions & Readonly<{ plugins?: never; schema?: never }>
): Promise<DocxExportResult>;
export async function exportDocx(
  source: Editor | EditorDocumentValue,
  options: DocxDocumentExportOptions | DocxExportOptions
): Promise<DocxExportResult> {
  if (
    !options ||
    !['accepted', 'proposed', 'review'].includes(options.projection)
  ) {
    throw new TypeError('DOCX export requires an explicit projection.');
  }
  resolveLossPolicy(options.lossPolicy);
  const isEditorSource = isLiveEditor(source);

  if (isEditorSource) {
    const extra = options as Partial<DocxDocumentExportOptions>;

    if (extra.plugins !== undefined || extra.schema !== undefined) {
      throw new TypeError(
        'DOCX export from a live editor does not accept plugins or schema options.'
      );
    }
  } else if (!('plugins' in options) || !Array.isArray(options.plugins)) {
    throw new TypeError('Detached DOCX export requires plugins configuration.');
  }
  const captured = snapshotOutputOptions(options);

  throwIfDocxAborted(captured.signal);
  const hasCommentsOption = options.comments !== undefined;
  const comments = Object.freeze(
    (options.comments ?? []).map((comment) => cloneEditorJsonValue(comment))
  );

  if (new Set(comments.map(({ id }) => id)).size !== comments.length) {
    throw new TypeError('DOCX comment identities must be unique.');
  }

  const prepared: SyncDocxCaptureResult = isEditorSource
    ? (() => {
        const snapshot = captureExportSnapshot(source, captured.projection);
        const compiledSchema = getCompiledEditorSchema(source);

        return prepareSyncDocxExport(
          source,
          snapshot,
          {
            authored: getEditorAuthoredDocumentCapability(source),
            compiledSchema,
            detached: false,
            schema: createDetachedEditorSchema(compiledSchema, snapshot.stored),
          },
          compiledSchema.identity(),
          captured,
          hasCommentsOption,
          comments
        );
      })()
    : (() => {
        const detachedOptions = options as DocxDocumentExportOptions;

        return withPlateFormatCompilation(
          {
            plugins: detachedOptions.plugins,
            ...(detachedOptions.schema
              ? { schema: detachedOptions.schema }
              : {}),
          },
          ({
            assertDocument,
            authored,
            editor,
            readDocument,
            schema: compiledSchema,
          }) => {
            if (captured.projection === 'review') {
              const validated = assertDocument(source);
              const snapshot: CapturedExportSnapshot = Object.freeze({
                diagnostics: Object.freeze([]),
                document: validated.document,
                stored: validated.document,
              });

              return prepareSyncDocxExport(
                editor,
                snapshot,
                {
                  authored,
                  compiledSchema,
                  detached: true,
                  schema: validated.schema,
                },
                validated.schema.identity(),
                captured,
                hasCommentsOption,
                comments,
                compiledSchema
              );
            }

            return readDocument(
              source,
              captured.projection,
              (state, projectedDocument, projectionDiagnostics) => {
                const storedSnapshot: EditorDocumentValue = Object.freeze({
                  children: source.children,
                  ...(source.meta ? { meta: source.meta } : {}),
                  ...(source.records ? { records: source.records } : {}),
                  ...(source.roots
                    ? { roots: Object.freeze({ ...source.roots }) }
                    : {}),
                });
                const snapshot: CapturedExportSnapshot = Object.freeze({
                  diagnostics: projectionDiagnostics,
                  document: projectedDocument,
                  stored: storedSnapshot,
                });

                return prepareSyncDocxExport(
                  editor,
                  snapshot,
                  {
                    authored,
                    compiledSchema,
                    detached: true,
                    schema: state.schema,
                  },
                  state.schema.identity(),
                  captured,
                  hasCommentsOption,
                  comments,
                  compiledSchema
                );
              }
            );
          }
        );
      })();

  if (prepared.kind === 'exact') {
    return prepared.result;
  }

  const {
    capturedComments,
    capturedDocument,
    diagnostics,
    dirtyRevisionAuthors,
    inkPassages,
    lease,
    pageSettings,
    pending,
    stored,
  } = prepared;

  try {
    const resolvedCompiled = await resolveCompiledDocxDocument(pending, {
      allowRemoteImages: captured.allowRemoteImages,
      blobs: captured.blobs,
      signal: captured.signal,
    });
    const compiled =
      inkPassages.length > 0
        ? {
            ...resolvedCompiled,
            blocks: insertDocxInkBlocks(
              resolvedCompiled.blocks,
              capturedDocument,
              inkPassages
            ),
          }
        : resolvedCompiled;

    throwIfDocxAborted(captured.signal);
    diagnostics.push(
      ...namedRootDiagnostics(stored, compiled.renderedRoots),
      ...compiled.diagnostics
    );

    let blob: Blob;

    try {
      if (lease) {
        const preserved = await buildRetainedSourceDocx({
          captured,
          capturedComments,
          capturedDocument,
          comments,
          compiled,
          dirtyRevisionAuthors,
          hasCommentsOption,
          inkPassages,
          lease,
          pageSettings,
          stored,
        });

        throwIfDocxAborted(captured.signal);
        ({ blob } = preserved);
        diagnostics.push(...preserved.diagnostics);
      } else {
        blob = await buildOoxmlDocx(compiled, {
          fontFamily: captured.fontFamily,
          lineNumbers: captured.lineNumbers,
          margins: captured.margins,
          orientation: captured.orientation,
          pageNumber: captured.pageNumber,
          ...(pageSettings ? { pageSettings } : {}),
          pageSize: captured.pageSize,
          signal: captured.signal,
          styles: captured.styles,
          title: captured.title,
          watermark: captured.watermark,
        });
      }
    } catch (error) {
      throwIfDocxAborted(captured.signal);
      throw new DocxGenerationError(error);
    }

    throwIfDocxAborted(captured.signal);
    const outputFailure = await checkDocxOutput(blob, captured.signal, {
      projection: captured.projection,
    });

    throwIfDocxAborted(captured.signal);
    if (outputFailure) {
      return failedDocxExport(outputFailure, diagnostics);
    }

    const rejected = rejectedLoss(diagnostics, captured.lossPolicy);

    if (rejected) return rejected;

    return Object.freeze({
      blob,
      diagnostics: Object.freeze(
        diagnostics as readonly DocxWarningDiagnostic[]
      ),
      ok: true,
    });
  } catch (error) {
    if (captured.signal?.aborted) throwIfDocxAborted(captured.signal);
    if (!(error instanceof DocxGenerationError)) throw error;
    const diagnostic: DocxErrorDiagnostic = {
      code: 'decode-failed',
      message: 'DOCX output could not be generated.',
      severity: 'error',
    };

    return failedDocxExport(diagnostic, diagnostics);
  }
}
