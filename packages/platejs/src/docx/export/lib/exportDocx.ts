import {
  type Descendant,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type Path,
  type Plugin,
  type Point,
  type Range,
  rangeEdges,
  rangeIsBackward,
  type SchemaIdentity,
  selectionRoot,
  valueGet,
} from '../../../core';
import {
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
} from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  isDocxExportContentLoss,
} from '../../internal/diagnostics';
import { readBoundedDocxPackage } from '../../internal/docxPackage';
import {
  type ListStyleScheme,
  type TableWidthState,
  isCompatibleLevelLabel,
  isListLevels,
  resolveElementListStyle,
} from '../../internal/listAndTableHelpers.internal';
import {
  collectPageLayoutStoryRoots,
  hasTopLevelSectionBreakNodes,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import {
  dequal,
  DocumentChange,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  cloneEditorJsonValue,
  type CompiledEditorSchema,
  createDetachedEditorSchema,
  createDocxView,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  isDocumentView,
  type NativeAuthoredDocumentCapability,
  readAuthoredView,
  getCompiledPlateModel,
  getPlateRuntime,
  isLiveEditor,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  projectPlateFormatDocument,
  withPlateFormatCompilation,
  type DocxAuthoredProjectionDiagnostic as AuthoredProjectionDiagnostic,
} from '../../internal/plateAdapter.internal';
import {
  acquireDocxSource,
  docxSourceSchemaMatches,
  type DocxSource,
  type DocxSourceLease,
} from '../../internal/source';
import { collectStoredAuthorIds } from '../../internal/sourceEnvelope';
import type {
  DocxComment,
  DocxCommentAuthor,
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
  collectDocxInkPassages,
  type DocxInkPassage,
  insertDocxInkBlocks,
} from './docxInk.internal';
import {
  buildOoxmlDocx,
  buildOoxmlEntries,
  buildOoxmlPackage,
  toWordLevelRules,
  toWordLvlText,
  type Margins,
  type PageSize,
} from './ooxmlBuilder';
import { checkDocxOutput, type DocxBlobSource } from './outputSafety';
import {
  createReviewProjection,
  findTableReviewDiagnostics,
} from './reviewProjection';
import { computeDocxIdSeeds } from './sourceEnvelopePatcher';
import { preserveDocxSource } from './sourcePreservation';
import type {
  DocxCalloutVariantStyle,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';

export type { DocxBlobSource };
export {
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type ExportedDocxComments,
  toDocxComments,
  type ToDocxCommentsOptions,
} from './docxComments';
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

/** Options for converting one captured editor document to DOCX. */
export type DocxExportOptions = Readonly<{
  /**
   * Fetch public HTTP(S) images on standard ports (80/443) during export,
   * rejecting private, loopback, link-local, or invalid redirect destinations
   * and capping each image at 5 MiB. Node runtimes resolve DNS and pin
   * connections to validated public IPs; browser exports omit redirecting
   * image URLs because `redirect: 'manual'` hides cross-origin redirect
   * targets, and non-Node server runtimes cannot perform in-process DNS
   * pinning.
   *
   * @default false
   */
  allowRemoteImages?: boolean;
  /** Optional content-addressed blob store reader resolving `blob:<sha256>` images during export. */
  blobs?: DocxBlobSource;
  /** Word comments whose ranges address the editor's stored document. */
  comments?: readonly DocxComment[];
  /**
   * Font family for the document body. Passing it rebuilds an unchanged
   * `source` instead of returning its original file. Overridden by
   * `styles.body.run.fontFamily` when both are provided.
   */
  fontFamily?: string;
  /**
   * Resolve display name and optional initials for a tracked-change author
   * `userId`. Used for `w:author` attributes and `word/people.xml`. Falls back
   * to raw `userId` when omitted or when the callback returns `null`,
   * `undefined`, or a blank name.
   */
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  /**
   * Embed live ink annotations as passive PNG drawings after their anchored
   * paragraphs when `BaseInkPlugin` is installed. Setting it to `true`
   * rebuilds an unchanged `source`.
   *
   * @default false
   */
  includeInk?: boolean;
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
  /**
   * Legal line numbering written as `w:lnNumType` on every section when
   * `enabled`. Setting it rebuilds an unchanged `source`.
   */
  lineNumbers?: PageLineNumbersConfig;
  /** Page margins in twips (twentieths of a point) or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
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
  /** Page dimensions in twips (twentieths of a point) or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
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
  /**
   * Text watermark written as Word's VML watermark shape into every header
   * part when `enabled` with non-blank `text`, adding a default header where
   * a section has none. Setting it rebuilds an unchanged `source`.
   */
  watermark?: PageWatermarkConfig;
}>;

/** Options for detached `exportDocx(document, options)` without a live editor. */
export type DocxDocumentExportOptions = DocxExportOptions &
  Readonly<{
    /** Plugins whose schema and `formats.docx` mappings compile this export. */
    plugins: readonly Plugin[];
    /** Optional application schema override matching the stored document. */
    schema?: EditorApplicationSchema;
  }>;

type CapturedOutputOptions = Readonly<{
  allowRemoteImages: boolean;
  blobs: DocxBlobSource | undefined;
  fontFamily: string | undefined;
  getAuthor:
    | ((userId: string) => DocxCommentAuthor | null | undefined)
    | undefined;
  includeInk: boolean;
  lineNumbers: PageLineNumbersConfig | undefined;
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
  watermark: PageWatermarkConfig | undefined;
}>;

const snapshotOutputOptions = (
  options: DocxExportOptions
): CapturedOutputOptions =>
  Object.freeze({
    allowRemoteImages: options.allowRemoteImages === true,
    blobs: options.blobs,
    fontFamily: options.fontFamily,
    getAuthor: options.getAuthor,
    includeInk: options.includeInk === true,
    lineNumbers: options.lineNumbers?.enabled
      ? Object.freeze({ ...options.lineNumbers })
      : undefined,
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
        : cloneEditorJsonValue(options.styles),
    title: options.title,
    watermark:
      options.watermark?.enabled && options.watermark.text.trim()
        ? Object.freeze({ ...options.watermark })
        : undefined,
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

const getListStyleScheme = (
  editor: Editor,
  detached: boolean
): ListStyleScheme | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins.list;

  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached && hasPlugin(editor, 'list')) {
    const storeState = getPluginStore<{ defaultLevelStyles?: ListStyleScheme }>(
      editor,
      'list'
    ).get();
    if (storeState?.defaultLevelStyles !== undefined) {
      return storeState.defaultLevelStyles;
    }
  }

  return (
    plugin.initialState as { defaultLevelStyles?: ListStyleScheme } | undefined
  )?.defaultLevelStyles;
};

const getTableWidthState = (
  editor: Editor,
  detached: boolean
): TableWidthState | undefined => {
  const runtime = getPlateRuntime(editor);
  const plugin = runtime.plugins.table;

  if (!plugin || plugin.enabled === false) return undefined;
  if (!detached && hasPlugin(editor, 'table')) {
    const state = getPluginStore<{
      defaultTableWidth?: number | null;
      minColumnWidth?: number;
    }>(editor, 'table').get();
    if (state) {
      return {
        defaultTableWidth:
          typeof state.defaultTableWidth === 'number' ||
          state.defaultTableWidth === null
            ? state.defaultTableWidth
            : null,
        minColumnWidth:
          typeof state.minColumnWidth === 'number' && state.minColumnWidth > 0
            ? state.minColumnWidth
            : 48,
      };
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
  const storedEditor =
    !isDocumentView(editor) && readAuthoredView(editor)?.preview !== undefined
      ? createDocxView(editor, {
          authored: { intent: 'edit' },
          readOnly: true,
        })
      : editor;
  const stored = valueGet(storedEditor);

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
  locationMapForRoot?: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  > | null;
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

const createExportAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
) => {
  const cache = new Map<string, string>();
  const userIdsByName = new Map<string, Set<string>>();

  const resolve = (userId: string): string => {
    const cached = cache.get(userId);

    if (cached !== undefined) return cached;
    const raw = getAuthor?.(userId);
    const trimmed = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const resolved = trimmed.length > 0 ? trimmed : userId;

    cache.set(userId, resolved);
    let ids = userIdsByName.get(resolved);

    if (!ids) {
      ids = new Set();
      userIdsByName.set(resolved, ids);
    }
    ids.add(userId);

    return resolved;
  };

  const diagnostics = (): readonly DocxDiagnostic[] => {
    const out: DocxDiagnostic[] = [];

    for (const [displayName, ids] of userIdsByName) {
      if (ids.size > 1) {
        out.push(
          docxLossyContent({
            feature: 'revision-author',
            message: `Multiple tracked-change author IDs (${[...ids].join(', ')}) resolved to the same Word display name "${displayName}".`,
          })
        );
      }
    }

    return out;
  };

  return { diagnostics, resolve };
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

const readAuthoredNodeMarks = (
  node: unknown
): ReadonlyArray<Readonly<{ change?: string; kind?: string }>> => {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  const raw = (node as Record<string, unknown>).authored;

  return Array.isArray(raw)
    ? (raw as ReadonlyArray<Readonly<{ change?: string; kind?: string }>>)
    : [];
};

const collectLeafSpansInBlock = (
  node: unknown,
  path: readonly number[],
  out: Array<Readonly<{ path: readonly number[]; text: string }>>
): void => {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;

  if (typeof rec.text === 'string') {
    out.push({ path, text: rec.text });

    return;
  }
  if (Array.isArray(rec.children)) {
    rec.children.forEach((child, idx) => {
      collectLeafSpansInBlock(child, [...path, idx], out);
    });
  }
};

const flatOffsetInBlock = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  relPath: readonly number[],
  offset: number
): number | null => {
  const key = relPath.join(',');
  let acc = 0;

  for (const leaf of leaves) {
    if (leaf.path.join(',') === key) {
      return acc + Math.max(0, Math.min(offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }

  return null;
};

const pointAtFlatOffsetInBlock = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  blockIdx: number,
  flatOffset: number,
  root: string
): Point | null => {
  let acc = 0;

  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];

    if (!leaf) continue;
    const end = acc + leaf.text.length;

    if (flatOffset <= end || i === leaves.length - 1) {
      return {
        offset: Math.max(0, Math.min(flatOffset - acc, leaf.text.length)),
        path: [blockIdx, ...leaf.path],
        ...(root === 'main' ? {} : { root }),
      };
    }
    acc = end;
  }

  return null;
};

const remapMovedCommentRange = (
  stored: EditorDocumentValue,
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';
  const rootChildren =
    root === 'main'
      ? stored.children
      : stored.roots && Object.hasOwn(stored.roots, root)
        ? (stored.roots[root] ?? [])
        : [];
  const startBlockIdx = range.anchor.path[0];
  const endBlockIdx = range.focus.path[0];

  if (
    startBlockIdx === undefined ||
    endBlockIdx === undefined ||
    startBlockIdx !== endBlockIdx
  ) {
    return null;
  }
  const sourceBlock = rootChildren[startBlockIdx];

  if (!sourceBlock) return null;

  const deleteChangeIds = new Set<string>();
  const collectDeleteChanges = (node: unknown): void => {
    for (const mark of readAuthoredNodeMarks(node)) {
      if (mark.kind === 'delete' && typeof mark.change === 'string') {
        deleteChangeIds.add(mark.change);
      }
    }
    if (
      node &&
      typeof node === 'object' &&
      Array.isArray((node as Record<string, unknown>).children)
    ) {
      for (const child of (node as Record<string, unknown>)
        .children as unknown[]) {
        collectDeleteChanges(child);
      }
    }
  };

  collectDeleteChanges(sourceBlock);
  if (deleteChangeIds.size === 0) return null;

  const sourceLeaves: Array<
    Readonly<{ path: readonly number[]; text: string }>
  > = [];

  collectLeafSpansInBlock(sourceBlock, [], sourceLeaves);
  const sourceText = sourceLeaves.map((l) => l.text).join('');
  const [startEdge, endEdge] = rangeEdges(range);
  const startFlat = flatOffsetInBlock(
    sourceLeaves,
    startEdge.path.slice(1),
    startEdge.offset
  );
  const endFlat = flatOffsetInBlock(
    sourceLeaves,
    endEdge.path.slice(1),
    endEdge.offset
  );

  if (startFlat === null || endFlat === null) return null;
  const selectedText = sourceText.slice(startFlat, endFlat);

  for (let idx = 0; idx < rootChildren.length; idx += 1) {
    if (idx === startBlockIdx) continue;
    const candidate = rootChildren[idx];
    let hasPairedInsert = false;
    const checkInsert = (node: unknown): void => {
      for (const mark of readAuthoredNodeMarks(node)) {
        if (
          mark.kind === 'insert' &&
          typeof mark.change === 'string' &&
          deleteChangeIds.has(mark.change)
        ) {
          hasPairedInsert = true;
        }
      }
      if (
        !hasPairedInsert &&
        node &&
        typeof node === 'object' &&
        Array.isArray((node as Record<string, unknown>).children)
      ) {
        for (const child of (node as Record<string, unknown>)
          .children as unknown[]) {
          checkInsert(child);
        }
      }
    };

    checkInsert(candidate);
    if (!hasPairedInsert) continue;

    const candLeaves: Array<
      Readonly<{ path: readonly number[]; text: string }>
    > = [];

    collectLeafSpansInBlock(candidate, [], candLeaves);
    const candText = candLeaves.map((l) => l.text).join('');

    let targetStart: number;
    let targetEnd: number;

    if (candText === sourceText) {
      targetStart = startFlat;
      targetEnd = endFlat;
    } else if (
      selectedText.length > 0 &&
      candText.slice(startFlat, endFlat) === selectedText
    ) {
      targetStart = startFlat;
      targetEnd = endFlat;
    } else if (selectedText.length > 0) {
      const found = candText.indexOf(selectedText);

      if (found === -1) continue;
      targetStart = found;
      targetEnd = found + selectedText.length;
    } else {
      continue;
    }

    const mappedStart = pointAtFlatOffsetInBlock(
      candLeaves,
      idx,
      targetStart,
      root
    );
    const mappedEnd = pointAtFlatOffsetInBlock(
      candLeaves,
      idx,
      targetEnd,
      root
    );

    if (!mappedStart || !mappedEnd) continue;

    return rangeIsBackward(range)
      ? { anchor: mappedEnd, focus: mappedStart }
      : { anchor: mappedStart, focus: mappedEnd };
  }

  return null;
};

const safeProjectRange = (
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  >,
  stored: EditorDocumentValue,
  projection: 'accepted' | 'proposed',
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';

  try {
    const mapped = locationMap(root).range(range);

    if (mapped) return mapped;
    if (projection === 'proposed') {
      const moved = remapMovedCommentRange(stored, range);

      if (moved) {
        return locationMap(root).range(moved);
      }
    }

    return null;
  } catch {
    return null;
  }
};

const remapPageSettingsForProjection = (
  pageSettings: ReturnType<typeof readDocumentPageSettings>,
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  > | null,
  storedMainCount: number,
  projectedMainCount: number
): ReturnType<typeof readDocumentPageSettings> => {
  if (
    !pageSettings?.sections ||
    pageSettings.sections.length < 2 ||
    !locationMap
  ) {
    return pageSettings;
  }

  const mainMap = locationMap('main');
  const remappedSections = pageSettings.sections.map((section, idx) => {
    const isLast = idx === (pageSettings.sections?.length ?? 0) - 1;

    if (isLast || section.afterBlockIndex === undefined) return section;
    const bounded = Math.min(
      Math.max(0, section.afterBlockIndex),
      Math.max(0, storedMainCount - 1)
    );
    let mappedBlockIdx = -1;

    for (let i = bounded; i >= 0; i -= 1) {
      try {
        const mappedPath = mainMap.path([i]);

        if (mappedPath && mappedPath[0] !== undefined) {
          mappedBlockIdx = mappedPath[0];
          break;
        }
      } catch {
        // Out of bounds block index; scan earlier blocks.
      }
    }

    if (mappedBlockIdx < 0) {
      return {
        ...section,
        afterBlockIndex: -1,
      };
    }

    return {
      ...section,
      afterBlockIndex: Math.min(
        mappedBlockIdx,
        Math.max(0, projectedMainCount - 1)
      ),
    };
  });

  return {
    ...pageSettings,
    sections: remappedSections,
  };
};

const captureExportFromSnapshot = (
  editor: Editor,
  snapshot: CapturedExportSnapshot,
  projection: DocxExportOptions['projection'],
  comments: readonly DocxComment[],
  {
    authored,
    compiledSchema,
    detached,
    resolveAuthor,
    schema,
  }: Readonly<{
    authored: NativeAuthoredDocumentCapability | undefined;
    compiledSchema: CompiledEditorSchema;
    detached: boolean;
    resolveAuthor: (userId: string) => string;
    schema: EditorStateSchemaApi;
  }>
): ExportCapture => {
  if (projection === 'review') {
    const review = createReviewProjection(
      {
        resolveAuthor,
        ...(authored
          ? {
              reviewOf: (node: unknown) =>
                authored.reviewOf(snapshot.stored, node, compiledSchema),
            }
          : {}),
        schema,
        tableType: getCompiledElementType(editor, 'table'),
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
  const locationMapForRoot =
    snapshot.stored !== snapshot.document && authored
      ? authored.projectLocationMap(
          snapshot.stored,
          snapshot.document,
          projection,
          compiledSchema
        )
      : null;

  mapCommentRanges(comments, (range) =>
    locationMapForRoot
      ? safeProjectRange(locationMapForRoot, snapshot.stored, projection, range)
      : range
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
    locationMapForRoot,
    review: undefined,
    snapshot,
  });
};

const metadataDiagnostics = (
  document: EditorDocumentValue,
  handledPageLayout: boolean
): readonly DocxDiagnostic[] => {
  const nativeMeta = Object.keys(document.meta ?? {}).filter(
    (key) =>
      key !== 'authored' &&
      !(handledPageLayout && key === PAGE_SETTINGS_FIELD_KEY)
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

const isNumberedOrTask = (node: ElementNode) =>
  node.listType === 'numbered' || node.listType === 'task';

const canShareListWithOtherKind = (node: ElementNode) =>
  node.listType !== 'bulleted' || typeof node.listId === 'string';

const listDiagnostics = (
  document: EditorDocumentValue,
  renderedRoots?: ReadonlySet<string>,
  defaultLevelStyles?: ListStyleScheme
): readonly DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const collectRoot = (nodes: readonly Descendant[], root?: string) => {
    const styles = new Map<string, string>();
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
        ...(root === undefined ? {} : { root }),
        severity: 'warning',
      });
    };
    const visit = (items: readonly Descendant[], parentPath: Path) => {
      items.forEach((node, index) => {
        if (!isElementNode(node)) return;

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
          if (isNumberedOrTask(node) || listId.length > 0) {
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
              isNumberedOrTask(node) &&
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
          if (numbered || node.listType === 'bulleted') {
            const resolvedStyle =
              resolveElementListStyle(node, defaultLevelStyles) ??
              (numbered ? 'decimal' : 'disc');
            const levelRule = isListLevels(node.listLevels)
              ? node.listLevels[String(Math.max(1, indent))]
              : undefined;
            const explicitStyle =
              typeof node.listStyle === 'string' && node.listStyle.length > 0
                ? node.listStyle
                : undefined;
            const effectiveLabel =
              node.listType === 'bulleted' &&
              explicitStyle === undefined &&
              isCompatibleLevelLabel('bulleted', levelRule?.label)
                ? levelRule.label
                : numbered
                  ? isCompatibleLevelLabel('numbered', levelRule?.label)
                    ? levelRule.label
                    : toWordLvlText(resolvedStyle, Math.max(1, indent) - 1)
                  : '';
            const markerLevel = `${listId}:${node.listType}:${indent}`;
            const markerSignature = `${node.listType}:${resolvedStyle}:${effectiveLabel}`;

            if (!styles.has(markerLevel)) {
              styles.set(markerLevel, markerSignature);
            } else if (styles.get(markerLevel) !== markerSignature) {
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

    visit(nodes, []);
  };

  collectRoot(document.children);
  if (document.roots && renderedRoots) {
    for (const [root, children] of Object.entries(document.roots)) {
      if (renderedRoots.has(root)) {
        collectRoot(children, root);
      }
    }
  }

  return diagnostics;
};

type SourceExportResolution =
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

const resolveSourceExport = (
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

type ExportCaptureContext = Readonly<{
  authored: NativeAuthoredDocumentCapability | undefined;
  compiledSchema: CompiledEditorSchema;
  detached: boolean;
  schema: EditorStateSchemaApi;
}>;

const prepareSyncDocxExport = (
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
  const sectionBreakReviewDiagnostics: DocxDiagnostic[] = [];
  let effectiveBreakNodes: readonly unknown[] = capture.document.children;

  if (storedHasBreaks && captured.projection === 'review') {
    const { authored, compiledSchema } = captureContext;

    if (authored) {
      const deletedBreakIndices = new Set<number>();

      snapshot.stored.children.forEach((node, index) => {
        if (
          typeof node === 'object' &&
          node !== null &&
          'type' in node &&
          node.type === 'sectionBreak' &&
          'authored' in node &&
          node.authored
        ) {
          const { marks } = authored.reviewOf(
            snapshot.stored,
            node,
            compiledSchema
          );
          const hasInsertOrDelete = marks.some(
            (entry) => entry.kind === 'insert' || entry.kind === 'delete'
          );

          if (hasInsertOrDelete) {
            sectionBreakReviewDiagnostics.push({
              code: 'lossy-content',
              feature: 'section-properties-change',
              impact: 'lossy',
              message:
                'Tracked section break changes cannot be represented as revision marks in DOCX export.',
              path: [index],
              root: 'main',
              severity: 'warning',
            });
          }
          if (marks.some((entry) => entry.kind === 'delete')) {
            deletedBreakIndices.add(index);
          }
        }
      });

      if (deletedBreakIndices.size > 0) {
        effectiveBreakNodes = capture.document.children.map((node, index) =>
          deletedBreakIndices.has(index)
            ? { children: [{ text: '' }], type: 'paragraph' }
            : node
        );
      }
    }
  }

  const effectivePageSettings = storedHasBreaks
    ? resolveDocxPageSettingsForNodes(effectiveBreakNodes, pageSettings, {
        storedHasBreaks: true,
      })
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
    ...sectionBreakReviewDiagnostics,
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

      if (lease) {
        const hasStyleOverride =
          captured.styles !== undefined || captured.fontFamily !== undefined;
        const storedPageSettings = resolveDocxPageSettingsForNodes(
          prepared.stored.children,
          readDocumentPageSettings(prepared.stored)
        );
        const baselinePageSettings = resolveDocxPageSettingsForNodes(
          lease.document.children,
          readDocumentPageSettings(lease.document)
        );
        const hasPageSettingsChange = !dequal(
          storedPageSettings ?? null,
          baselinePageSettings ?? null
        );
        const hasStoryEdit = hasStoryRootChanges(
          prepared.stored.roots,
          lease.document.roots
        );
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

        let preserved: Readonly<{
          blob: Blob;
          diagnostics: readonly DocxDiagnostic[];
        }>;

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
          preserved = await preserveDocxSource(
            built.entries,
            lease,
            captured.signal,
            {
              built,
              compiled,
              currentComments: capturedComments,
              currentDocument: capturedDocument,
              dirtyRevisionAuthors,
              hasCommentsOption,
              hasMarginsOption: captured.margins !== undefined,
              hasPageNumberOption: Boolean(captured.pageNumber),
              hasPageSizeOrOrientationOption:
                captured.pageSize !== undefined ||
                captured.orientation !== undefined,
              hasStyleOverride,
              projection: captured.projection,
              sourcePackage,
            }
          );
        } else {
          const entries = buildOoxmlEntries(compiled, ooxmlOptions);

          throwIfDocxAborted(captured.signal);
          preserved = await preserveDocxSource(
            entries,
            lease,
            captured.signal,
            {
              projection: captured.projection,
              skipHeaderFooterPreservation: hasLayoutOrStoryEdit,
            }
          );
        }

        throwIfDocxAborted(captured.signal);
        const { blob: preservedBlob, diagnostics: preservationDiagnostics } =
          preserved;

        blob = preservedBlob;
        diagnostics.push(...preservationDiagnostics);
      } else {
        blob = await buildOoxmlDocx(compiled, ooxmlOptions);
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

/** Serializes a Plate document or node array into minimal WordprocessingML XML. */
export { exportDocxXml } from '../../xml';
