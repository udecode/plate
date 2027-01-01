import {
  type Block,
  type DocumentJSON,
  type Editor,
  type Plugin,
  setProps,
  span,
  visitBlocks,
} from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  isDocxExportContentLoss,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
} from '../../internal/diagnostics';
import {
  compileDocxTarget,
  fitDocxDocument,
  isLiveEditor,
} from '../../internal/docxCodec';
import {
  toDocxComments,
  type ExportedDocxComments,
  type ToDocxCommentsOptions,
} from '../../internal/docxComments';
import {
  collectPageLayoutStoryRoots,
  hasTopLevelSectionBreakNodes,
  normalizeWatermarkConfig,
  type Margins,
  type PageLineNumbersConfig,
  type PageSettings,
  type PageSize,
  type PageWatermarkConfig,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import type { DocxSource } from '../../internal/source';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { cloneJson } from '../../internal/units';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import type {
  DocxCalloutVariantStyle,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from '../../internal/wordStyles';
import { compileDocxDocument } from './compileDocx';
import {
  applyDocxInkPassages,
  collectDocxInkPassages,
} from './docxInk.internal';
import { buildOoxmlDocx } from './ooxmlBuilder';
import { checkDocxOutput } from './outputSafety';
import { buildExportReviewPlan, projectExportDocument } from './reviewExport';
import {
  buildRetainedSourceDocx,
  resolveSourceExport,
  type SourceExportOptionsSnapshot,
} from './sourcePreservation';

export {
  toDocxComments,
  type ExportedDocxComments,
  type ToDocxCommentsOptions,
};
export type {
  DocxCalloutVariantStyle,
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
  DocxWarningDiagnostic,
  Margins,
  PageSize,
};

/** Async blob loader used to fetch external or blob-store images during DOCX export. */
export type DocxBlobSource = Readonly<{
  read(
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<Uint8Array | null>;
}>;

/** Options for exporting a live editor or standalone DocumentJSON to a DOCX archive. */
export type DocxExportOptions = Readonly<{
  allowRemoteImages?: boolean;
  blobs?: DocxBlobSource;
  comments?: readonly DocxComment[];
  fallbackPage?: PageSettings;
  fontFamily?: string;
  getAuthor?: (
    userId: string
  ) => Readonly<{ initials?: string; name: string }> | null | undefined;
  /**
   * `true` puts ink in the file and throws without `InkExportPlugin` from
   * `platejs/ink/export`. `false` leaves it out. By default, a live editor with
   * that plugin exports its ink.
   */
  includeInk?: boolean;
  lineNumbers?: PageLineNumbersConfig;
  lossPolicy?: 'allow' | 'reject';
  margins?: Margins;
  orientation?: 'landscape' | 'portrait';
  pageNumber?: boolean;
  pageSize?: PageSize;
  paged?: boolean;
  plugins?: readonly Plugin[];
  projection: 'accepted' | 'proposed' | 'review';
  renderMathML?: (
    latex: string,
    options?: Readonly<{
      displayMode?: boolean;
      output?: 'mathml';
      strict?: boolean;
      throwOnError?: boolean;
    }>
  ) => Promise<string> | string;
  signal?: AbortSignal;
  source?: DocxSource | null;
  styles?: DocxExportStyles;
  title?: string;
  watermark?: PageWatermarkConfig;
}>;

/** Successful DOCX export outcome containing the generated archive blob and warnings. */
export type DocxExportSuccess = Readonly<{
  blob: Blob;
  diagnostics: readonly DocxWarningDiagnostic[];
  ok: true;
}>;

/** Failed DOCX export outcome containing fatal diagnostics. */
export type DocxExportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

/** Result of exporting a document to a DOCX archive. */
export type DocxExportResult = DocxExportFailure | DocxExportSuccess;

class DocxGenerationError extends Error {
  constructor(cause: unknown) {
    super('DOCX output could not be generated.', { cause });
    this.name = 'DocxGenerationError';
  }
}

const failedDocxExport = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxExportFailure =>
  Object.freeze({
    diagnostics:
      partitionErrorFirstDiagnostics([diagnostic, ...diagnostics]) ??
      Object.freeze([diagnostic]),
    ok: false,
  });

const rejectedLoss = (
  diagnostics: readonly DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): DocxExportFailure | null => {
  const reject = lossPolicy === 'reject';
  const mapped = diagnostics.map((d) =>
    reject && d.severity === 'warning' && isDocxExportContentLoss(d)
      ? (Object.freeze({ ...d, severity: 'error' as const }) as DocxDiagnostic)
      : d
  );
  const partitioned = partitionErrorFirstDiagnostics(mapped);
  return partitioned
    ? Object.freeze({ diagnostics: partitioned, ok: false })
    : null;
};

const namedRootDiagnostics = (
  document: DocumentJSON,
  renderedRoots: ReadonlySet<string>
): readonly DocxDiagnostic[] =>
  Object.keys(document.roots ?? {})
    .filter((root) => !renderedRoots.has(root))
    .map((root) => ({
      code: 'lossy-content' as const,
      feature: 'named-root' as const,
      impact: 'lossy' as const,
      message: `Named root ${root} is omitted from DOCX output.`,
      root,
      severity: 'warning' as const,
    }));

const refreshPagedBookmarks = (editor: Editor): void => {
  const captions: Block[] = [];
  const taken = new Set<string>();
  visitBlocks(editor, span(0, editor.doc.size()), (block) => {
    const { bookmark, type } = block.node;
    if (typeof bookmark === 'string' && isValidUserBookmarkSlug(bookmark)) {
      taken.add(bookmark);
    }
    if (type === 'inlineCaption') captions.push(block);
  });
  const counters: Record<string, number> = {};
  const updates: Array<Readonly<{ key: Block['key']; slug: string }>> = [];
  for (const b of captions) {
    const kind =
      typeof b.node.captionKind === 'string' ? b.node.captionKind : 'figure';
    counters[kind] = (counters[kind] ?? 0) + 1;
    if (
      !isValidUserBookmarkSlug(
        typeof b.node.bookmark === 'string' ? b.node.bookmark : undefined
      )
    ) {
      let slug = `${kind}_${counters[kind]}`;
      for (let n = 2; taken.has(slug) && n < 1000; n += 1) {
        slug = `${kind}_${counters[kind]}_${n}`;
      }
      taken.add(slug);
      updates.push({ key: b.key, slug });
    }
  }
  if (updates.length === 0) return;
  try {
    editor.update(
      (tx) => {
        for (const u of updates) setProps(tx, u.key, { bookmark: u.slug });
      },
      { save: false }
    );
  } catch {
    /* ignore read-only refresh failure */
  }
};

const createAuthorResolver = (getAuthor?: DocxExportOptions['getAuthor']) => {
  const cache = new Map<string, string>();
  const idsByName = new Map<string, Set<string>>();
  return {
    diagnostics: (): readonly DocxDiagnostic[] => {
      const out: DocxDiagnostic[] = [];
      for (const [name, ids] of idsByName) {
        if (ids.size > 1) {
          out.push(
            docxLossyContent({
              feature: 'revision-author',
              message: `Multiple tracked-change author IDs (${[...ids].join(', ')}) resolved to the same Word display name "${name}".`,
            })
          );
        }
      }
      return out;
    },
    resolve: (userId: string): string => {
      let resolved = cache.get(userId);
      if (resolved === undefined) {
        const raw = getAuthor?.(userId);
        resolved =
          typeof raw?.name === 'string' && raw.name.trim().length > 0
            ? raw.name.trim()
            : userId;
        cache.set(userId, resolved);
        const ids = idsByName.get(resolved) ?? new Set();
        ids.add(userId);
        idsByName.set(resolved, ids);
      }
      return resolved;
    },
  };
};

/** Exports a live Plate editor or standalone DocumentJSON to a DOCX archive. */
export async function exportDocx(
  source: Editor | DocumentJSON,
  options: DocxExportOptions
): Promise<DocxExportResult> {
  if (
    !options ||
    !['accepted', 'proposed', 'review'].includes(options.projection)
  ) {
    throw new TypeError('DOCX export requires an explicit projection.');
  }
  const lossPolicy = resolveLossPolicy(
    options.lossPolicy !== undefined
      ? options.lossPolicy
      : options.paged
        ? 'allow'
        : undefined
  );
  const isEditor = isLiveEditor(source);

  if (isEditor) {
    if (options.plugins !== undefined) {
      throw new TypeError(
        'DOCX export from a live editor does not accept plugins options.'
      );
    }
  } else {
    if (!Array.isArray(options.plugins)) {
      throw new TypeError(
        'Detached DOCX export requires plugins configuration.'
      );
    }
    if (!source || !Array.isArray(source.children)) {
      throw new TypeError(
        'Detached DOCX export requires a DocumentJSON value.'
      );
    }
  }

  throwIfDocxAborted(options.signal);

  const hasCommentsOption = options.comments !== undefined;
  const comments = Object.freeze((options.comments ?? []).map(cloneJson));
  if (new Set(comments.map(({ id }) => id)).size !== comments.length) {
    throw new TypeError('DOCX comment identities must be unique.');
  }

  if (isEditor && options.paged) {
    refreshPagedBookmarks(source);
  }

  const target = isEditor
    ? compileDocxTarget(source.plugins)
    : compileDocxTarget(options.plugins ?? []);

  const projected = projectExportDocument(
    source,
    target,
    options.projection,
    isEditor,
    comments
  );
  const fittedDocument = fitDocxDocument(projected.document, target);
  const storedDocument = projected.stored;

  const optsSnapshot: SourceExportOptionsSnapshot = {
    fontFamily: options.fontFamily,
    lineNumbers: options.lineNumbers,
    margins: options.margins,
    orientation: options.orientation,
    pageNumber: options.pageNumber,
    pageSize: options.pageSize,
    projection: options.projection,
    signal: options.signal,
    styles: options.styles,
    title: options.title,
    watermark: normalizeWatermarkConfig(options.watermark),
  };

  const basePageSettings =
    readDocumentPageSettings(storedDocument) ?? options.fallbackPage ?? null;
  const pageSettings = resolveDocxPageSettingsForNodes(
    fittedDocument.children,
    basePageSettings,
    { storedHasBreaks: hasTopLevelSectionBreakNodes(storedDocument.children) }
  );

  const inkPassages = collectDocxInkPassages(
    source,
    options,
    projected,
    new Set(['main', ...collectPageLayoutStoryRoots(pageSettings)])
  );
  const authorResolver = options.getAuthor
    ? createAuthorResolver(options.getAuthor)
    : null;
  const resolvedRevisionAuthors =
    authorResolver && projected.proposals.length > 0
      ? new Map(
          projected.proposals.map((p) => [
            p.author,
            authorResolver.resolve(p.author),
          ])
        )
      : undefined;

  const sourceRes = resolveSourceExport(
    options.source ?? undefined,
    target.fingerprint,
    storedDocument,
    fittedDocument,
    projected.hasLiveProposals,
    projected.comments,
    hasCommentsOption,
    optsSnapshot,
    inkPassages.length > 0,
    resolvedRevisionAuthors
  );

  if (sourceRes.kind === 'exact') {
    return Object.freeze({
      blob: sourceRes.blob,
      diagnostics: Object.freeze(
        sourceRes.diagnostics as readonly DocxWarningDiagnostic[]
      ),
      ok: true,
    });
  }

  const diagnostics: DocxDiagnostic[] = [
    ...projected.diagnostics,
    ...sourceRes.diagnostics,
  ];

  const reviewPlan = buildExportReviewPlan(
    fittedDocument,
    projected.proposals,
    authorResolver?.resolve
  );
  if (authorResolver) {
    diagnostics.push(...authorResolver.diagnostics());
  }

  try {
    const compiledRaw = await compileDocxDocument({
      allowRemoteImages: options.allowRemoteImages,
      blobs: options.blobs,
      comments: projected.comments,
      document: fittedDocument,
      ...(isEditor ? { editor: source } : {}),
      pageSettings,
      renderMathML: options.renderMathML,
      reviewPlan,
      signal: options.signal,
      styles: options.styles,
      target,
    });
    const compiled =
      inkPassages.length > 0
        ? applyDocxInkPassages(compiledRaw, fittedDocument, inkPassages)
        : compiledRaw;

    throwIfDocxAborted(options.signal);
    diagnostics.push(
      ...namedRootDiagnostics(storedDocument, compiled.renderedRoots),
      ...compiled.diagnostics
    );

    let blob: Blob;
    try {
      if (sourceRes.lease) {
        const preserved = await buildRetainedSourceDocx({
          comments: projected.comments,
          compiled,
          currentDocument: fittedDocument,
          dirtyRevisionAuthors: sourceRes.dirtyRevisionAuthors,
          hasCommentsOption,
          inkPassages,
          lease: sourceRes.lease,
          options: optsSnapshot,
          pageSettings,
          schema: target.schema,
          stored: storedDocument,
        });
        throwIfDocxAborted(options.signal);
        ({ blob } = preserved);
        diagnostics.push(...preserved.diagnostics);
      } else {
        blob = await buildOoxmlDocx(compiled, {
          fontFamily: optsSnapshot.fontFamily,
          lineNumbers: optsSnapshot.lineNumbers,
          margins: optsSnapshot.margins,
          orientation: optsSnapshot.orientation,
          pageNumber: optsSnapshot.pageNumber,
          ...(pageSettings ? { pageSettings } : {}),
          pageSize: optsSnapshot.pageSize,
          signal: optsSnapshot.signal,
          styles: optsSnapshot.styles,
          title: optsSnapshot.title,
          watermark: optsSnapshot.watermark,
        });
      }
    } catch (error) {
      throwIfDocxAborted(options.signal);
      throw new DocxGenerationError(error);
    }

    throwIfDocxAborted(options.signal);
    const outputFailure = await checkDocxOutput(blob, options.signal, {
      projection: options.projection,
    });
    throwIfDocxAborted(options.signal);
    if (outputFailure) return failedDocxExport(outputFailure, diagnostics);

    return (
      rejectedLoss(diagnostics, lossPolicy) ??
      Object.freeze({
        blob,
        diagnostics: Object.freeze(
          diagnostics as readonly DocxWarningDiagnostic[]
        ),
        ok: true,
      })
    );
  } catch (error) {
    if (options.signal?.aborted) throwIfDocxAborted(options.signal);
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
