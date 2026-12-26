import { type SchemaIdentity, selectionRoot } from '../../../core';
import type { PageSettings } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import { readBoundedDocxPackage } from '../../internal/docxPackage';
import {
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import {
  dequal,
  DocumentChange,
  type EditorDocumentValue,
} from '../../internal/plateAdapter.internal';
import {
  acquireDocxSource,
  docxSourceSchemaMatches,
  type DocxSourceLease,
} from '../../internal/source';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import type { CompiledDocxDocument } from './compileAst';
import type { DocxInkPassage } from './docxInk.internal';
import type { CapturedOutputOptions } from './exportTypes';
import { buildOoxmlEntries, buildOoxmlPackage } from './ooxmlBuilder';
import { computeDocxIdSeeds } from './sourceEnvelopePatcher';
import { preserveDocxSource } from './sourcePreservation';

export type SourceExportResolution =
  | Readonly<{ kind: 'exact'; lease: DocxSourceLease }>
  | Readonly<{
      diagnostics: readonly DocxDiagnostic[];
      dirtyRevisionAuthors: boolean;
      kind: 'render';
      lease?: DocxSourceLease;
    }>;

const renderWithoutSource = (
  diagnostics: readonly DocxDiagnostic[]
): SourceExportResolution =>
  Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    dirtyRevisionAuthors: false,
    kind: 'render',
  });

const omittedCommentsDiagnostic: DocxDiagnostic = Object.freeze({
  code: 'source-part-omitted',
  message:
    'Source comments were omitted because regenerated output requires the current comment set.',
  part: 'word/comments.xml',
  reason: 'invalidated',
  severity: 'warning',
});

const sourceUnavailableDiagnostic = (
  reason: 'disposed' | 'invalid' | 'schema-mismatch'
): DocxDiagnostic => ({
  code: 'source-unavailable',
  message: `The retained DOCX source is ${
    reason === 'schema-mismatch' ? 'bound to a different editor schema' : reason
  }; the document will be generated from editor content.`,
  reason,
  severity: 'warning',
});

export const resolveSourceExport = (
  schemaIdentity: SchemaIdentity,
  stored: EditorDocumentValue,
  options: CapturedOutputOptions,
  hasCommentsOption: boolean,
  comments: readonly DocxComment[],
  resolvedRevisionAuthors: ReadonlyMap<string, string>
): SourceExportResolution => {
  if (!options.source) return renderWithoutSource([]);
  const acquisition = acquireDocxSource(options.source);

  if (!acquisition.ok) {
    return renderWithoutSource([
      sourceUnavailableDiagnostic(acquisition.reason),
    ]);
  }
  const { lease } = acquisition;
  const omitted =
    !hasCommentsOption && lease.comments.length > 0
      ? [omittedCommentsDiagnostic]
      : [];

  if (!docxSourceSchemaMatches(lease.schema, schemaIdentity)) {
    return renderWithoutSource([
      sourceUnavailableDiagnostic('schema-mismatch'),
      ...omitted,
    ]);
  }
  const reasons: Array<
    Extract<DocxDiagnostic, { code: 'source-rewritten' }>['reason']
  > = [];

  if (options.projection !== 'review') reasons.push('projection-changed');
  if (!DocumentChange.between(lease.document, stored).empty) {
    reasons.push('document-changed');
  }
  if (hasCommentsOption && !dequal(comments, lease.comments)) {
    reasons.push('comments-changed');
  }
  let dirtyRevisionAuthors = false;

  if (options.getAuthor && resolvedRevisionAuthors.size > 0) {
    const baselineAuthorNames = lease.envelope?.revisionAuthorNames;

    if (!baselineAuthorNames) {
      dirtyRevisionAuthors = true;
    } else {
      for (const [authorId, resolvedName] of resolvedRevisionAuthors) {
        if (
          Object.hasOwn(baselineAuthorNames, authorId) &&
          baselineAuthorNames[authorId] !== resolvedName
        ) {
          dirtyRevisionAuthors = true;
          break;
        }
      }
    }
  }
  if (
    dirtyRevisionAuthors ||
    options.includeInk ||
    options.title !== undefined ||
    options.margins !== undefined ||
    options.orientation !== undefined ||
    options.pageNumber ||
    options.lineNumbers?.enabled ||
    (options.watermark?.enabled && options.watermark.text.trim()) ||
    options.pageSize !== undefined ||
    options.styles !== undefined ||
    options.fontFamily !== undefined
  ) {
    reasons.push('output-options-changed');
  }
  if (reasons.length === 0) return Object.freeze({ kind: 'exact', lease });

  return Object.freeze({
    diagnostics: Object.freeze([
      ...reasons.map((reason) => ({
        code: 'source-rewritten' as const,
        message: `The retained DOCX source cannot be returned unchanged because ${
          reason === 'document-changed'
            ? 'the editor document changed'
            : reason === 'comments-changed'
              ? 'the comment set changed'
              : reason === 'projection-changed'
                ? 'the export projection is not review'
                : 'package output options were supplied'
        }.`,
        reason,
        severity: 'warning' as const,
      })),
      ...omitted,
    ]),
    dirtyRevisionAuthors,
    kind: 'render',
    lease,
  });
};

const isHeaderOrFooterRoot = (key: string): boolean =>
  key.startsWith('header:') || key.startsWith('footer:');

const hasStoryRootChanges = (
  currentRoots: Readonly<Record<string, readonly unknown[]>> | undefined,
  baselineRoots: Readonly<Record<string, readonly unknown[]>> | undefined
): boolean => {
  const keys = new Set<string>();

  for (const key of Object.keys(currentRoots ?? {})) {
    if (isHeaderOrFooterRoot(key)) keys.add(key);
  }
  for (const key of Object.keys(baselineRoots ?? {})) {
    if (isHeaderOrFooterRoot(key)) keys.add(key);
  }
  for (const key of keys) {
    const curr =
      currentRoots && Object.hasOwn(currentRoots, key)
        ? currentRoots[key]
        : null;
    const base =
      baselineRoots && Object.hasOwn(baselineRoots, key)
        ? baselineRoots[key]
        : null;

    if (!dequal(curr, base)) {
      return true;
    }
  }

  return false;
};

export const buildRetainedSourceDocx = async (
  options: Readonly<{
    captured: CapturedOutputOptions;
    capturedComments: readonly DocxComment[];
    capturedDocument: EditorDocumentValue;
    comments: readonly DocxComment[];
    compiled: CompiledDocxDocument;
    dirtyRevisionAuthors: boolean;
    hasCommentsOption: boolean;
    inkPassages: readonly DocxInkPassage[];
    lease: DocxSourceLease;
    pageSettings: PageSettings | null;
    stored: EditorDocumentValue;
  }>
): Promise<
  Readonly<{ blob: Blob; diagnostics: readonly DocxDiagnostic[] }>
> => {
  const {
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
  } = options;
  const ooxmlOptions = {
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
  };
  const hasStyleOverride =
    captured.styles !== undefined || captured.fontFamily !== undefined;
  const storedPageSettings = resolveDocxPageSettingsForNodes(
    stored.children,
    readDocumentPageSettings(stored)
  );
  const baselinePageSettings = resolveDocxPageSettingsForNodes(
    lease.document.children,
    readDocumentPageSettings(lease.document)
  );
  const hasPageSettingsChange = !dequal(
    storedPageSettings ?? null,
    baselinePageSettings ?? null
  );
  const hasStoryEdit = hasStoryRootChanges(stored.roots, lease.document.roots);
  const hasStoryComment = comments.some((comment) => {
    if (!comment.target) return false;
    try {
      const root = selectionRoot(comment.target.range);

      return (
        typeof root === 'string' &&
        (root.startsWith('header:') || root.startsWith('footer:'))
      );
    } catch {
      return false;
    }
  });
  const hasLayoutOrStoryEdit =
    hasPageSettingsChange ||
    hasStoryEdit ||
    hasStoryComment ||
    inkPassages.length > 0 ||
    captured.lineNumbers !== undefined ||
    captured.watermark !== undefined;
  const canAttemptEnvelope = Boolean(
    lease.envelope &&
    !lease.envelope.isStrict &&
    lease.envelope.bodyUnits.length > 0 &&
    !hasStyleOverride &&
    !hasLayoutOrStoryEdit
  );

  if (canAttemptEnvelope && lease.envelope) {
    const sourcePackage = await readBoundedDocxPackage(
      lease.blob,
      lease.limits,
      captured.signal
    );

    throwIfDocxAborted(captured.signal);
    const idSeeds = computeDocxIdSeeds(sourcePackage, lease.envelope);
    const built = buildOoxmlPackage(compiled, {
      ...ooxmlOptions,
      idSeeds,
      skipReviewPart: true,
    });

    throwIfDocxAborted(captured.signal);

    return preserveDocxSource(built.entries, lease, captured.signal, {
      built,
      compiled,
      currentComments: capturedComments,
      currentDocument: capturedDocument,
      dirtyRevisionAuthors,
      hasCommentsOption,
      hasMarginsOption: captured.margins !== undefined,
      hasPageNumberOption: Boolean(captured.pageNumber),
      hasPageSizeOrOrientationOption:
        captured.pageSize !== undefined || captured.orientation !== undefined,
      hasStyleOverride,
      projection: captured.projection,
      sourcePackage,
    });
  }

  const entries = buildOoxmlEntries(compiled, ooxmlOptions);

  throwIfDocxAborted(captured.signal);

  return preserveDocxSource(entries, lease, captured.signal, {
    projection: captured.projection,
    skipHeaderFooterPreservation: hasLayoutOrStoryEdit,
  });
};
