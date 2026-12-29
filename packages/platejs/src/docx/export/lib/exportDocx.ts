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
import type { DocxWarningDiagnostic } from '../../internal/types';
import { resolveCompiledDocxDocument } from './compileAst';
import { insertDocxInkBlocks } from './docxInk.internal';
import {
  captureExportSnapshot,
  failedDocxExport,
  namedRootDiagnostics,
  prepareSyncDocxExport,
  rejectedLoss,
  type SyncDocxCaptureResult,
} from './exportPrepare.internal';
import {
  type CapturedExportSnapshot,
  type DocxDocumentExportOptions,
  type DocxExportOptions,
  type DocxExportResult,
  snapshotOutputOptions,
} from './exportTypes';
import { buildOoxmlDocx } from './ooxmlBuilder';
import { checkDocxOutput } from './outputSafety';
import { buildRetainedSourceDocx } from './sourcePreservation';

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

/** Exports a Plate editor or standalone document value to a DOCX archive. */
export async function exportDocx(
  document: EditorDocumentValue,
  options: DocxDocumentExportOptions
): Promise<DocxExportResult>;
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
  const isEditor = isLiveEditor(source);

  if (isEditor) {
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
    (options.comments ?? []).map((c) => cloneEditorJsonValue(c))
  );
  if (new Set(comments.map(({ id }) => id)).size !== comments.length) {
    throw new TypeError('DOCX comment identities must be unique.');
  }

  const prepared: SyncDocxCaptureResult = isEditor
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
        const detached = options as DocxDocumentExportOptions;
        return withPlateFormatCompilation(
          {
            plugins: detached.plugins,
            ...(detached.schema ? { schema: detached.schema } : {}),
          },
          ({
            assertDocument,
            authored,
            editor,
            readDocument,
            schema: compiledSchema,
          }) => {
            if (captured.projection === 'review') {
              const v = assertDocument(source);
              const snap: CapturedExportSnapshot = Object.freeze({
                diagnostics: Object.freeze([]),
                document: v.document,
                stored: v.document,
              });
              return prepareSyncDocxExport(
                editor,
                snap,
                { authored, compiledSchema, detached: true, schema: v.schema },
                v.schema.identity(),
                captured,
                hasCommentsOption,
                comments,
                compiledSchema
              );
            }
            return readDocument(
              source,
              captured.projection,
              (state, projectedDocument, projectionDiags) => {
                const stored: EditorDocumentValue = Object.freeze({
                  children: source.children,
                  ...(source.meta ? { meta: source.meta } : {}),
                  ...(source.records ? { records: source.records } : {}),
                  ...(source.roots
                    ? { roots: Object.freeze({ ...source.roots }) }
                    : {}),
                });
                return prepareSyncDocxExport(
                  editor,
                  Object.freeze({
                    diagnostics: projectionDiags,
                    document: projectedDocument,
                    stored,
                  }),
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

  if (prepared.kind === 'exact') return prepared.result;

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
    const resolvedCompiled = await resolveCompiledDocxDocument(
      pending,
      captured
    );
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
    if (outputFailure) return failedDocxExport(outputFailure, diagnostics);

    return (
      rejectedLoss(diagnostics, captured.lossPolicy) ??
      Object.freeze({
        blob,
        diagnostics: Object.freeze(
          diagnostics as readonly DocxWarningDiagnostic[]
        ),
        ok: true,
      })
    );
  } catch (error) {
    if (captured.signal?.aborted) throwIfDocxAborted(captured.signal);
    if (!(error instanceof DocxGenerationError)) throw error;
    return failedDocxExport(
      {
        code: 'decode-failed',
        message: 'DOCX output could not be generated.',
        severity: 'error',
      },
      diagnostics
    );
  }
}
