import { dequal } from 'dequal';

import type { AuthoredProjectionDiagnostic } from '../../../authored';
import {
  BaseParagraphPlugin,
  type Descendant,
  DocumentChange,
  type Editor,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorSchemaIdentity,
  type EditorStateSchemaApi,
  type Element,
  ElementApi,
  type Path,
  type Range,
} from '../../../core';
import {
  type CompiledEditorSchema,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  type NativeAuthoredDocumentCapability,
  projectAuthoredRange,
  type RuntimePluginReference,
} from '../../../facade';
import { BaseBlockquotePlugin } from '../../../features/basic-nodes';
import { BaseTablePlugin } from '../../../features/table';
import type { TableWidthState } from '../../../features/table/lib/internal/widths';
import {
  getCompiledPlateModel,
  getPlateRuntime,
} from '../../../internal/plugin/compilePlateModel';
import {
  projectPlateFormatDocument,
  withPlateFormatCompilation,
} from '../../../lib/editor/withPlite';
import { throwIfDocxAborted } from '../../internal/abort';
import { isDocxExportContentLoss } from '../../internal/diagnostics';
import {
  acquireDocxSource,
  docxSourceSchemaMatches,
  type DocxSource,
  type DocxSourceLease,
} from '../../internal/source';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import {
  compileDocxAstSync,
  type PendingCompiledDocx,
  resolveCompiledDocxDocument,
} from './compileAst';
import {
  buildOoxmlDocx,
  toWordLevelRules,
  type Margins,
  type PageSize,
} from './ooxmlBuilder';
import { checkDocxOutput } from './outputSafety';
import { createReviewProjection } from './reviewProjection';
import { preserveDocxSource } from './sourcePreservation';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';

export type {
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

/** Options for converting one captured editor document to DOCX. */
export type DocxExportOptions = Readonly<{
  /** Fetch remote HTTP(S) images during export. @default false */
  allowRemoteImages?: boolean;
  /** Word comments whose ranges address the editor's stored document. */
  comments?: readonly DocxComment[];
  /**
   * Font family for the document body. Passing it rebuilds an unchanged
   * `source` instead of returning its original file. Overridden by
   * `styles.body.run.fontFamily` when both are provided.
   */
  fontFamily?: string;
  /**
   * `reject` fails the export when content would be dropped, such as an image
   * DOCX cannot embed, an unmapped element or mark, or a comment without a
   * representable range; `allow` returns the file with warnings. A removed link
   * destination keeps its text, and named roots, metadata and other properties
   * DOCX cannot represent are warnings under both policies.
   *
   * @default 'reject'
   */
  lossPolicy?: 'allow' | 'reject';
  /** Page margins in twentieths of a point. */
  margins?: Margins;
  /** Page orientation. @default 'portrait' */
  orientation?: 'landscape' | 'portrait';
  /**
   * Number the pages in a footer, left-aligned in the document font. Setting
   * it to `true` rebuilds an unchanged `source`. The page-number footer
   * replaces the source's default footer and fills its empty first-page and
   * even-page footers.
   *
   * @default false
   */
  pageNumber?: boolean;
  /** Page size in twentieths of a point. */
  pageSize?: PageSize;
  /** Visible document projection to export. */
  projection: 'accepted' | 'proposed' | 'review';
  /** Cooperative cancellation signal. */
  signal?: AbortSignal;
  /**
   * Retained import source used for exact or source-aware export. `null`, as
   * returned for a package exact reuse does not admit, generates the document
   * from editor content.
   */
  source?: DocxSource | null;
  /**
   * Optional typed visual style preset applied over neutral Word defaults.
   * Passing it rebuilds an unchanged `source` instead of returning its
   * original file.
   */
  styles?: DocxExportStyles;
  /** Document metadata title. */
  title?: string;
}>;

/** Options for detached `exportDocx(document, options)` without a live editor. */
export type DocxDocumentExportOptions = DocxExportOptions &
  Readonly<{
    /** Plugins whose schema and `formats.docx` mappings compile this export. */
    plugins: readonly RuntimePluginReference[];
    /** Optional application schema override matching the stored document. */
    schema?: EditorApplicationSchema;
  }>;

type CapturedOutputOptions = Readonly<{
  allowRemoteImages: boolean;
  fontFamily: string | undefined;
  lossPolicy: 'allow' | 'reject';
  margins: Margins | undefined;
  orientation: 'landscape' | 'portrait' | undefined;
  pageNumber: boolean;
  pageSize: PageSize | undefined;
  projection: DocxExportOptions['projection'];
  signal: AbortSignal | undefined;
  source: DocxSource | null | undefined;
  styles: DocxExportStyles | undefined;
  title: string | undefined;
}>;

const snapshotOutputOptions = (
  options: DocxExportOptions
): CapturedOutputOptions =>
  Object.freeze({
    allowRemoteImages: options.allowRemoteImages === true,
    fontFamily: options.fontFamily,
    lossPolicy: options.lossPolicy ?? 'reject',
    margins:
      options.margins === undefined
        ? undefined
        : Object.freeze({ ...options.margins }),
    orientation: options.orientation,
    pageNumber: options.pageNumber === true,
    pageSize:
      options.pageSize === undefined
        ? undefined
        : Object.freeze({ ...options.pageSize }),
    projection: options.projection,
    signal: options.signal,
    source: options.source,
    styles:
      options.styles === undefined
        ? undefined
        : structuredClone(options.styles),
    title: options.title,
  });

const getCompiledElementType = (
  editor: Editor,
  pluginName: string
): string | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins[pluginName];

  if (!plugin || plugin.enabled === false) return undefined;

  return (
    getCompiledPlateModel(editor).bindings.find(
      (binding) => binding.name === pluginName
    )?.elementType ?? undefined
  );
};

const getTableWidthState = (
  editor: Editor,
  detached: boolean
): TableWidthState | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins[BaseTablePlugin.name];

  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached) {
    const portal = editor.plugin(BaseTablePlugin);

    if (portal.installed) {
      const { defaultTableWidth, minColumnWidth } = portal.store.get();

      return { defaultTableWidth, minColumnWidth };
    }
  }
  const initial = plugin.initialState as Partial<TableWidthState> | undefined;

  return {
    defaultTableWidth:
      typeof initial?.defaultTableWidth === 'number' ||
      initial?.defaultTableWidth === null
        ? initial.defaultTableWidth
        : null,
    minColumnWidth:
      typeof initial?.minColumnWidth === 'number' ? initial.minColumnWidth : 48,
  };
};

/** Result returned by `exportDocx`. */
export type DocxExportResult =
  | Readonly<{
      blob: Blob;
      diagnostics: readonly DocxWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
      ok: false;
    }>;

type DocxExportFailure = Extract<DocxExportResult, { ok: false }>;

type CapturedExportSnapshot = Readonly<{
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  /** The document the export renders. */
  document: EditorDocumentValue;
  /** The editor's document, review marks included. */
  stored: EditorDocumentValue;
}>;

const captureExportSnapshot = (
  editor: Editor,
  projection: DocxExportOptions['projection']
): CapturedExportSnapshot => {
  const stored = editor.read.value();

  if (projection === 'review') {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      document: stored,
      stored,
    });
  }

  const projected = projectPlateFormatDocument(editor, stored, projection);

  return Object.freeze({
    diagnostics: projected.diagnostics,
    document: projected.document,
    stored,
  });
};

type ExportCapture = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxDiagnostic[];
  document: EditorDocumentValue;
  review: ReturnType<typeof createReviewProjection> | undefined;
  snapshot: CapturedExportSnapshot;
}>;

const mapCommentRanges = (
  comments: readonly DocxComment[],
  project: (range: Range) => Range | null
) =>
  Object.freeze(
    comments.map((comment) => {
      if (!comment.target) return comment;
      const range = project(comment.target.range);

      return Object.freeze({
        ...comment,
        target: range ? Object.freeze({ range }) : null,
      });
    })
  );

const captureExportFromSnapshot = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  projection: DocxExportOptions['projection'],
  comments: readonly DocxComment[],
  {
    authored,
    compiledSchema,
    detached,
    schema,
  }: Readonly<{
    authored: NativeAuthoredDocumentCapability | undefined;
    compiledSchema: CompiledEditorSchema;
    detached: boolean;
    schema: EditorStateSchemaApi;
  }>
): ExportCapture => {
  if (projection === 'review') {
    const liveTable = !detached ? editor.plugin(BaseTablePlugin) : undefined;
    const review = createReviewProjection(
      {
        ...(liveTable?.installed
          ? {
              readColumnWidths: (table) =>
                liveTable.api.columnWidths(
                  table as Parameters<typeof liveTable.api.columnWidths>[0]
                ),
            }
          : {}),
        ...(authored
          ? {
              reviewOf: (node: unknown) =>
                authored.reviewOf(snapshot.stored, node, compiledSchema),
            }
          : {}),
        schema,
        tableType: getCompiledElementType(editor, BaseTablePlugin.name),
        tableWidthState: getTableWidthState(editor, detached),
      },
      snapshot.stored
    );

    return Object.freeze({
      comments,
      diagnostics: Object.freeze([]),
      document: review.document,
      review,
      snapshot,
    });
  }
  const projected: DocxComment[] = [];
  const diagnostics: DocxDiagnostic[] = [];

  mapCommentRanges(comments, (range) =>
    projectAuthoredRange(snapshot.stored, snapshot.document, range)
  ).forEach((comment, index) => {
    // Like deciding a suggestion in Word, a projection drops a comment when
    // none of the content it annotates survives.
    if (comment.target === null && comments[index]?.target) {
      diagnostics.push({
        code: 'authored-lossy-projection',
        message: `The ${projection} projection omits comment ${comment.id} because it excludes all of the annotated content.`,
        severity: 'warning',
      });
    } else {
      projected.push(comment);
    }
  });

  return Object.freeze({
    comments: Object.freeze(projected),
    diagnostics: Object.freeze(diagnostics),
    document: snapshot.document,
    review: undefined,
    snapshot,
  });
};

const metadataDiagnostics = (
  document: EditorDocumentValue
): readonly DocxDiagnostic[] => {
  const nativeMeta = Object.keys(document.meta ?? {}).filter(
    (key) => key !== 'authored'
  );

  return nativeMeta.length > 0
    ? [
        {
          code: 'lossy-content',
          feature: 'document-metadata',
          impact: 'lossy',
          message: 'Plate document metadata is omitted from DOCX output.',
          severity: 'warning',
        },
      ]
    : [];
};

const namedRootDiagnostics = (
  document: EditorDocumentValue,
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

const isNumberedOrTask = (node: Element) =>
  node.listType === 'numbered' || node.listType === 'task';

const canShareListWithOtherKind = (node: Element) =>
  node.listType !== 'bulleted' || typeof node.listId === 'string';

const listDiagnostics = (
  document: EditorDocumentValue
): readonly DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const styles = new Map<string, unknown>();
  const kinds = new Map<string, string>();
  const rules = new Map<string, string>();
  const firstLevels = new Map<string, unknown>();
  const warn = (
    feature: 'list-marker' | 'list-start' | 'list-structure',
    path: Path,
    message: string
  ) => {
    diagnostics.push({
      code: 'lossy-content',
      feature,
      impact: 'lossy',
      message,
      path,
      severity: 'warning',
    });
  };
  const visit = (nodes: readonly Descendant[], parentPath: Path) => {
    nodes.forEach((node, index) => {
      if (!ElementApi.isElement(node)) return;

      const path = [...parentPath, index];

      if (
        node.listType === 'numbered' ||
        node.listType === 'bulleted' ||
        node.listType === 'task'
      ) {
        const listId = typeof node.listId === 'string' ? node.listId : '';
        const indent = typeof node.indent === 'number' ? node.indent : 1;
        const level = `${listId}:${indent}`;
        const numbered = node.listType === 'numbered';
        const levelRules = JSON.stringify(node.listLevels ?? null);

        if (canShareListWithOtherKind(node)) {
          const kind = numbered ? 'numbered' : 'unordered';
          const first = kinds.get(level);

          if (first === undefined) {
            kinds.set(level, kind);
          } else if (first !== kind) {
            warn(
              'list-structure',
              path,
              `The list item at ${path.join('.')} is not part of its list in Word, because the first item at its list level is ${first}.`
            );
          }
        }
        if (isNumberedOrTask(node)) {
          if (!firstLevels.has(listId)) {
            firstLevels.set(listId, node.listLevels);
          }
          if (!rules.has(listId)) {
            rules.set(listId, levelRules);
          } else if (rules.get(listId) !== levelRules) {
            warn(
              'list-structure',
              path,
              `The list item at ${path.join('.')} takes the level rules of its list's first item in Word.`
            );
          }
          if (
            typeof node.listStart === 'number' &&
            node.listStart !==
              (toWordLevelRules(firstLevels.get(listId)).get(indent - 1)
                ?.start ?? 1)
          ) {
            warn(
              'list-start',
              path,
              `Word keeps no start that applies only when an item opens its level, so the list item at ${path.join('.')} exports its shown number without its listStart.`
            );
          }
        }
        if (numbered) {
          const style = node.listStyle ?? 'decimal';

          if (!styles.has(level)) {
            styles.set(level, style);
          } else if (styles.get(level) !== style) {
            warn(
              'list-marker',
              path,
              `The list item at ${path.join('.')} shows the marker style of its list level's first item in Word.`
            );
          }
        }
      }
      visit(node.children, path);
    });
  };

  visit(document.children, []);

  return diagnostics;
};

const quoteDiagnostics = (
  editor: Editor,
  children: readonly Descendant[],
  commentId?: string
): readonly DocxDiagnostic[] => {
  const quoteType = getCompiledElementType(editor, BaseBlockquotePlugin.name);

  if (!quoteType) return [];

  const paragraphType = getCompiledElementType(
    editor,
    BaseParagraphPlugin.name
  );
  const diagnostics: DocxDiagnostic[] = [];
  const place = (path: Path) =>
    commentId === undefined
      ? path.join('.')
      : `${path.join('.')} in comment ${commentId}`;
  const warn = (path: Path, message: string) => {
    diagnostics.push({
      code: 'lossy-content',
      feature: 'quote-structure',
      impact: 'lossy',
      message,
      path,
      severity: 'warning',
      ...(commentId === undefined ? {} : { sourceId: commentId }),
    });
  };
  const mergesIntoQuote = (child: Descendant) =>
    ElementApi.isElement(child) && child.type === quoteType;
  const leavesQuote = (child: Descendant) =>
    ElementApi.isElement(child) &&
    !mergesIntoQuote(child) &&
    (child.type !== paragraphType || child.listType !== undefined);
  const writesQuoteParagraphAt = (node: Descendant, end: -1 | 0): boolean => {
    const child = ElementApi.isElement(node)
      ? node.children.at(end)
      : undefined;

    return (
      child !== undefined &&
      !leavesQuote(child) &&
      (!mergesIntoQuote(child) || writesQuoteParagraphAt(child, end))
    );
  };
  const visit = (nodes: readonly Descendant[], parentPath: Path) => {
    nodes.forEach((node, index) => {
      if (!ElementApi.isElement(node)) return;

      const path = [...parentPath, index];

      if (node.type === quoteType) {
        const previous = nodes[index - 1];

        if (
          ElementApi.isElement(previous) &&
          previous.type === quoteType &&
          writesQuoteParagraphAt(previous, -1) &&
          writesQuoteParagraphAt(node, 0)
        ) {
          warn(
            path,
            `The quote at ${place(path)} joins the quote before it in Word.`
          );
        }
        node.children.forEach((child, childIndex) => {
          const childPath = [...path, childIndex];

          if (mergesIntoQuote(child)) {
            warn(
              childPath,
              `The quote at ${place(childPath)} merges into the quote around it in Word.`
            );
          } else if (leavesQuote(child)) {
            warn(
              childPath,
              `The block at ${place(childPath)} exports outside its quote.`
            );
          }
        });
      }
      visit(node.children, path);
    });
  };

  visit(children, []);

  return diagnostics;
};

type SourceExportResolution =
  | Readonly<{ kind: 'exact'; lease: DocxSourceLease }>
  | Readonly<{
      diagnostics: readonly DocxDiagnostic[];
      kind: 'render';
      lease?: DocxSourceLease;
    }>;

const renderWithoutSource = (
  diagnostics: readonly DocxDiagnostic[]
): SourceExportResolution =>
  Object.freeze({ diagnostics: Object.freeze(diagnostics), kind: 'render' });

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

const resolveSourceExport = (
  schemaIdentity: EditorSchemaIdentity,
  capture: ExportCapture,
  options: CapturedOutputOptions,
  hasCommentsOption: boolean,
  comments: readonly DocxComment[]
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
  if (!DocumentChange.between(lease.document, capture.snapshot.stored).empty) {
    reasons.push('document-changed');
  }
  if (hasCommentsOption && !dequal(comments, lease.comments)) {
    reasons.push('comments-changed');
  }
  if (
    options.title !== undefined ||
    options.margins !== undefined ||
    options.orientation !== undefined ||
    options.pageNumber ||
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
    kind: 'render',
    lease,
  });
};

const failedDocxExport = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxExportFailure =>
  Object.freeze({
    diagnostics: Object.freeze<
      readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]]
    >([diagnostic, ...diagnostics]),
    ok: false,
  });

const rejectedLoss = (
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
  const index = policyDiagnostics.findIndex(
    ({ severity }) => severity === 'error'
  );

  if (index === -1) return null;

  return failedDocxExport(policyDiagnostics[index] as DocxErrorDiagnostic, [
    ...policyDiagnostics.slice(0, index),
    ...policyDiagnostics.slice(index + 1),
  ]);
};

class DocxGenerationError extends Error {
  constructor(cause: unknown) {
    super('DOCX output could not be generated.', { cause });
    this.name = 'DocxGenerationError';
  }
}

type SyncDocxCaptureResult =
  | Readonly<{
      kind: 'exact';
      result: DocxExportResult;
    }>
  | Readonly<{
      diagnostics: DocxDiagnostic[];
      kind: 'render';
      lease?: DocxSourceLease;
      pending: PendingCompiledDocx;
      stored: EditorDocumentValue;
    }>;

const prepareSyncDocxExport = (
  editor: Editor,
  capture: ExportCapture,
  schemaIdentity: EditorSchemaIdentity,
  captured: CapturedOutputOptions,
  hasCommentsOption: boolean,
  comments: readonly DocxComment[],
  detachedSchema?: CompiledEditorSchema
): SyncDocxCaptureResult => {
  const sourceResolution = resolveSourceExport(
    schemaIdentity,
    capture,
    captured,
    hasCommentsOption,
    comments
  );
  const { snapshot } = capture;
  const metadata = metadataDiagnostics(snapshot.stored);

  if (sourceResolution.kind === 'exact') {
    throwIfDocxAborted(captured.signal);
    const exactDiagnostics = [
      ...namedRootDiagnostics(snapshot.stored, new Set()),
      ...metadata,
      ...(capture.review?.diagnostics ?? []),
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

  const diagnostics: DocxDiagnostic[] = [
    ...sourceResolution.diagnostics,
    ...metadata,
    ...listDiagnostics(capture.document),
    ...quoteDiagnostics(editor, capture.document.children),
    ...capture.comments.flatMap(({ body, id, target }) =>
      target ? quoteDiagnostics(editor, body, id) : []
    ),
    ...snapshot.diagnostics,
    ...capture.diagnostics,
  ];
  const pending = compileDocxAstSync(editor, {
    comments: capture.comments,
    detachedSchema,
    document: capture.document,
    review: capture.review,
    styles: captured.styles,
  });

  return {
    diagnostics,
    kind: 'render',
    ...(sourceResolution.lease ? { lease: sourceResolution.lease } : {}),
    pending,
    stored: snapshot.stored,
  };
};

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
  if (
    options.lossPolicy !== undefined &&
    options.lossPolicy !== 'allow' &&
    options.lossPolicy !== 'reject'
  ) {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }
  const isEditorSource =
    typeof source === 'object' && source !== null && 'read' in source;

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
    (options.comments ?? []).map((comment) => structuredClone(comment))
  );

  if (new Set(comments.map(({ id }) => id)).size !== comments.length) {
    throw new TypeError('DOCX comment identities must be unique.');
  }

  const prepared: SyncDocxCaptureResult = isEditorSource
    ? (() => {
        const snapshot = captureExportSnapshot(source, captured.projection);
        const capture = captureExportFromSnapshot(
          source,
          snapshot,
          captured.projection,
          comments,
          {
            authored: getEditorAuthoredDocumentCapability(source),
            compiledSchema: getCompiledEditorSchema(source),
            detached: false,
            schema: source.read.schema,
          }
        );

        return prepareSyncDocxExport(
          source,
          capture,
          source.read.schema.identity(),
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
              const capture = captureExportFromSnapshot(
                editor,
                snapshot,
                'review',
                comments,
                {
                  authored,
                  compiledSchema,
                  detached: true,
                  schema: validated.schema,
                }
              );

              return prepareSyncDocxExport(
                editor,
                capture,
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
                  ...(source.roots
                    ? {
                        roots: Object.freeze({ ...source.roots }),
                      }
                    : {}),
                });
                const snapshot: CapturedExportSnapshot = Object.freeze({
                  diagnostics: projectionDiagnostics,
                  document: projectedDocument,
                  stored: storedSnapshot,
                });
                const capture = captureExportFromSnapshot(
                  editor,
                  snapshot,
                  captured.projection,
                  comments,
                  {
                    authored,
                    compiledSchema,
                    detached: true,
                    schema: state.schema,
                  }
                );

                return prepareSyncDocxExport(
                  editor,
                  capture,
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

  const { diagnostics, lease, pending, stored } = prepared;

  try {
    const compiled = await resolveCompiledDocxDocument(pending, {
      allowRemoteImages: captured.allowRemoteImages,
      signal: captured.signal,
    });

    throwIfDocxAborted(captured.signal);
    diagnostics.push(
      ...namedRootDiagnostics(stored, compiled.renderedRoots),
      ...compiled.diagnostics
    );

    let blob: Blob;

    try {
      blob = await buildOoxmlDocx(compiled, {
        fontFamily: captured.fontFamily,
        margins: captured.margins,
        orientation: captured.orientation,
        pageNumber: captured.pageNumber,
        pageSize: captured.pageSize,
        signal: captured.signal,
        styles: captured.styles,
        title: captured.title,
      });
    } catch (error) {
      throwIfDocxAborted(captured.signal);
      throw new DocxGenerationError(error);
    }

    throwIfDocxAborted(captured.signal);
    if (lease) {
      const { blob: preservedBlob, diagnostics: preservationDiagnostics } =
        await preserveDocxSource(blob, lease, captured.signal);

      throwIfDocxAborted(captured.signal);
      blob = preservedBlob;
      diagnostics.push(...preservationDiagnostics);
    }
    const outputFailure = await checkDocxOutput(blob, captured.signal);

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
