import type { Editor, SchemaIdentity } from '../../../core';
import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import { isDocxExportContentLoss } from '../../internal/diagnostics';
import {
  collectPageLayoutStoryRoots,
  hasTopLevelSectionBreakNodes,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import {
  type CompiledEditorSchema,
  type EditorDocumentValue,
  partitionErrorFirstDiagnostics,
} from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import { collectStoredAuthorIds } from '../../internal/sourceEnvelope';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { compileDocxAstSync, type PendingCompiledDocx } from './compileAst';
import {
  collectDocxInkPassages,
  type DocxInkPassage,
} from './docxInk.internal';
import {
  collectSectionBreakReviewState,
  createExportAuthorResolver,
  getListStyleScheme,
  listDiagnostics,
  metadataDiagnostics,
} from './exportDiagnostics';
import {
  captureExportFromSnapshot,
  remapPageSettingsForProjection,
} from './exportProjection';
import { resolveSourceExport } from './exportSourceResolution.internal';
import type {
  CapturedExportSnapshot,
  CapturedOutputOptions,
  DocxExportFailure,
  DocxExportResult,
  ExportCaptureContext,
} from './exportTypes';
import { findTableReviewDiagnostics } from './reviewProjection';

export const failedDocxExport = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxExportFailure =>
  Object.freeze({
    diagnostics:
      partitionErrorFirstDiagnostics([diagnostic, ...diagnostics]) ??
      Object.freeze([diagnostic]),
    ok: false,
  });

export const rejectedLoss = (
  diagnostics: readonly DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): DocxExportFailure | null => {
  const reject = lossPolicy === 'reject';
  const policyDiagnostics = diagnostics.map((diagnostic) =>
    reject &&
    diagnostic.severity === 'warning' &&
    isDocxExportContentLoss(diagnostic)
      ? (Object.freeze({
          ...diagnostic,
          severity: 'error' as const,
        }) as DocxDiagnostic)
      : diagnostic
  );
  const partitioned = partitionErrorFirstDiagnostics(policyDiagnostics);

  return partitioned
    ? Object.freeze({ diagnostics: partitioned, ok: false })
    : null;
};

export type SyncDocxCaptureResult =
  | Readonly<{
      kind: 'exact';
      result: DocxExportResult;
    }>
  | Readonly<{
      capturedComments: readonly DocxComment[];
      capturedDocument: EditorDocumentValue;
      diagnostics: DocxDiagnostic[];
      dirtyRevisionAuthors: boolean;
      inkPassages: readonly DocxInkPassage[];
      kind: 'render';
      lease?: DocxSourceLease;
      pageSettings: PageSettings | null;
      pending: PendingCompiledDocx;
      stored: EditorDocumentValue;
    }>;

export const prepareSyncDocxExport = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  captureContext: ExportCaptureContext,
  schemaIdentity: SchemaIdentity,
  captured: CapturedOutputOptions,
  hasCommentsOption: boolean,
  comments: readonly DocxComment[],
  detachedSchema?: CompiledEditorSchema
): SyncDocxCaptureResult => {
  const authorResolver = createExportAuthorResolver(captured.getAuthor);
  const resolvedRevisionAuthors = new Map<string, string>();

  if (captured.projection === 'review') {
    for (const authorId of collectStoredAuthorIds(snapshot.stored)) {
      resolvedRevisionAuthors.set(authorId, authorResolver.resolve(authorId));
    }
  }
  const sourceResolution = resolveSourceExport(
    schemaIdentity,
    snapshot.stored,
    captured,
    hasCommentsOption,
    comments,
    resolvedRevisionAuthors
  );
  const pageSettings = readDocumentPageSettings(snapshot.stored);
  const storedHasBreaks = hasTopLevelSectionBreakNodes(
    snapshot.stored.children
  );
  const metadata = metadataDiagnostics(
    snapshot.stored,
    pageSettings !== null || storedHasBreaks
  );

  if (sourceResolution.kind === 'exact') {
    throwIfDocxAborted(captured.signal);
    const { authored } = captureContext;
    const tableReviewDiagnostics = findTableReviewDiagnostics(
      {
        ...(authored
          ? {
              reviewOf: (node: unknown) =>
                authored.reviewOf(
                  snapshot.stored,
                  node,
                  captureContext.compiledSchema
                ),
            }
          : {}),
        schema: captureContext.schema,
      },
      snapshot.stored
    );
    const exactDiagnostics = [
      ...metadata,
      ...tableReviewDiagnostics,
      ...authorResolver.diagnostics(),
    ];
    const rejected = rejectedLoss(exactDiagnostics, captured.lossPolicy);

    return {
      kind: 'exact',
      result:
        rejected ??
        Object.freeze({
          blob: sourceResolution.lease.blob,
          diagnostics: Object.freeze(
            exactDiagnostics as readonly DocxWarningDiagnostic[]
          ),
          ok: true,
        }),
    };
  }

  const capture = captureExportFromSnapshot(
    editor,
    snapshot,
    captured.projection,
    comments,
    {
      ...captureContext,
      resolveAuthor: authorResolver.resolve,
    }
  );
  const sectionBreakReview =
    storedHasBreaks && captured.projection === 'review'
      ? collectSectionBreakReviewState(
          snapshot,
          capture.document.children,
          captureContext
        )
      : {
          diagnostics: [],
          effectiveBreakNodes: capture.document.children,
        };
  const effectivePageSettings = storedHasBreaks
    ? resolveDocxPageSettingsForNodes(
        sectionBreakReview.effectiveBreakNodes,
        pageSettings,
        { storedHasBreaks: true }
      )
    : captured.projection === 'review'
      ? pageSettings
      : remapPageSettingsForProjection(
          pageSettings,
          capture.locationMapForRoot ?? null,
          snapshot.stored.children.length,
          capture.document.children.length
        );
  const storyRoots = collectPageLayoutStoryRoots(effectivePageSettings);
  const pending = compileDocxAstSync(editor, {
    comments: capture.comments,
    detachedSchema,
    document: capture.document,
    review: capture.review,
    ...(storyRoots.size > 0 ? { storyRoots } : {}),
    styles: captured.styles,
  });
  const diagnostics: DocxDiagnostic[] = [
    ...sourceResolution.diagnostics,
    ...metadata,
    ...authorResolver.diagnostics(),
    ...sectionBreakReview.diagnostics,
    ...listDiagnostics(
      capture.document,
      pending.renderedRoots,
      getListStyleScheme(editor, captureContext.detached)
    ),
    ...pending.quoteDiagnostics,
    ...snapshot.diagnostics,
    ...capture.diagnostics,
  ];
  const inkPassages =
    captured.includeInk && !captureContext.detached
      ? collectDocxInkPassages(editor)
      : [];

  return {
    capturedComments: capture.comments,
    capturedDocument: capture.document,
    diagnostics,
    dirtyRevisionAuthors: sourceResolution.dirtyRevisionAuthors,
    inkPassages,
    kind: 'render',
    ...(sourceResolution.lease ? { lease: sourceResolution.lease } : {}),
    pageSettings: effectivePageSettings,
    pending,
    stored: snapshot.stored,
  };
};
