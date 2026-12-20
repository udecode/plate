import { projectAuthoredDocument } from '../../../authored';
import {
  type AnyPlugin,
  type Descendant,
  ElementApi,
  type ElementNode as EditorElement,
  type Path,
  type Point,
  PointApi,
  type Range,
  type SchemaIdentity,
  TextApi,
} from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import { abortReason, throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
  DocxImportNodeKind,
  DocxMarkDecodeContext,
  DocxPropertyDecodeContext,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
  type BoundedDocxPackage,
} from '../../internal/docxPackage';
import {
  decideUrl,
  isCanonicalBlobUri,
  isScriptCapableUrl,
  coalesceAdjacentText,
} from '../../internal/listAndTableHelpers.internal';
import {
  readContentTypes,
  readRelationships,
} from '../../internal/packageParts';
import {
  buildPageSettingsFromWordSections,
  encodeDocumentPageSettingsRecord,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
  SHARED_STATE_RECORD_SET,
} from '../../internal/pageLayout';
import {
  dequal,
  SelectionApi,
  type Value,
  type CompiledEditorSchema,
  deriveDocumentValue,
  EditorSchemaValidationError,
  type InternalEditorSchemaApi,
  mapDetachedSelectionThroughChange,
  readAttachedDocumentRecords,
  getPlateNodeMappingContributions,
  getCompiledPlateModel,
  getPlateRuntime,
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  partitionErrorFirstDiagnostics,
  repairLocation,
  resolveLossPolicy,
  createPluginFormatOperationContext,
  withPlateFormatCompilation,
  type AuthoredMark,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import {
  createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import { retainDocxSource, type DocxSource } from '../../internal/source';
import {
  describeDocxSourceViolation,
  type DocxSourceViolation,
} from '../../internal/sourceEligibility';
import {
  buildDocxSourceEnvelope,
  type DocxSourceEnvelope,
} from '../../internal/sourceEnvelope';
import { fromDocxCellBorders } from '../../internal/tableBorders';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { xmlChildElements, xmlFindChild } from '../../internal/xmlTree';
import {
  readPartHyperlinks,
  readPartImages,
  resolveDocxPackageParts,
} from './opcRelationships';
import {
  createDocxImportImageBudget,
  readWordStory,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type WordBlockNode,
  type WordInlineNode,
} from './readWordDocument';
import {
  parseOptionalXml,
  readCommentRecords,
  readWordWatermark,
  replacePlaceholderImageUrls,
  reviewLoss,
  verifyReviewBindings,
  type DecodedStoryResult,
} from './reviewRestore';
import {
  mapBodySpansThroughDecoded,
  substituteReviewBindings,
} from './substituteReviewBindings';
import {
  verifyRestoredReviewDocument,
  type ElementDecoderEntry,
} from './verifyRestoredReview';
import {
  createWordStyleIndex,
  findXmlNoteElements,
  isEmptyXmlStory,
  isWordElement,
  wordAttr,
  xmlPartHoldsNotes,
} from './wordStyles';

const canonicalAuthoredMarkKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalAuthoredMarkKey(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;

    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalAuthoredMarkKey(record[key])}`
      )
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

const normalizeAuthoredMarks = (
  marks: readonly AuthoredMark[]
): readonly AuthoredMark[] => {
  const byKey = new Map<string, AuthoredMark>();

  for (const mark of marks) {
    const key = canonicalAuthoredMarkKey(mark);

    if (!byKey.has(key)) byKey.set(key, Object.freeze({ ...mark }));
  }

  return Object.freeze(
    [...byKey.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, mark]) => mark)
  );
};

export { DocxSource } from '../../internal/source';
export {
  type DocxCommentReaction,
  type DocxCommentUser,
  fromDocxComments,
  type ImportedDocxComments,
} from './docxComments';
export type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
  DocxWarningDiagnostic,
};

/** Structural content-addressed blob sink satisfied by `BlobStore` (`platejs/workspace`). */
export type DocxBlobSink = Readonly<{
  put: (
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Readonly<{ uri: string }>>;
}>;

/** Options controlling strict DOCX import, loss policy, limits, and source retention. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    /**
     * Byte threshold above which admitted raster images offload to `blobs` instead of inlining as `data:` URLs.
     * Defaults to `0` when `blobs` is provided so all admitted images stay off-doc (with a 1 MiB aggregate inline cap when > 0).
     */
    blobInlineThresholdBytes?: number;
    /** Optional content-addressed blob store sink offloading imported raster images to `blob:<sha256>` URIs. */
    blobs?: DocxBlobSink;
    /**
     * Resolve display name and optional initials for a Plate `userId` when
     * verifying tracked-change author bindings in `customXml/item1.xml` against
     * visible Word `w:author` names. Falls back to raw `userId` when omitted or
     * when the callback returns `null`, `undefined`, or a blank name.
     */
    getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins: readonly AnyPlugin[];
    schema?: EditorApplicationSchema;
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{
          /**
           * Retain the admitted package and import correspondence for later
           * export. `source` is null when a part falls outside the passive
           * vocabulary exact reuse admits; a `source-unavailable` warning
           * names it.
           */
          retainSource: true;
        }>
      : Readonly<{
          /**
           * Retain the admitted package and import correspondence for later
           * export. `source` is null when a part falls outside the passive
           * vocabulary exact reuse admits; a `source-unavailable` warning
           * names it.
           */
          retainSource?: TRetainSource;
        }>);

type DocxImportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

/** View-level page chrome read from Word section and header markup. */
export type DocxImportPageChrome = Readonly<{
  /** Section line numbering (`w:lnNumType`). */
  lineNumbers?: PageLineNumbersConfig;
  /** Word text watermark (`PowerPlusWaterMarkObject` header shape). */
  watermark?: PageWatermarkConfig;
}>;

type DocxImportSuccess<
  TRetainSource extends boolean,
  V extends Value,
> = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxWarningDiagnostic[];
  document: EditorDocumentValue<V>;
  ok: true;
  /** Present when page layout import found line numbering or a watermark. */
  pageChrome?: DocxImportPageChrome;
}> &
  (TRetainSource extends true ? Readonly<{ source: DocxSource | null }> : {});

type DocxImportOutcome<TRetainSource extends boolean, V extends Value> =
  | DocxImportFailure
  | DocxImportSuccess<TRetainSource, V>;

/** Discriminated result returned by `importDocx` with document, comments, and diagnostics. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  DocxImportOutcome<TRetainSource, Value>;

type DocxSchemaRepairDiagnostic = Extract<
  DocxDiagnostic,
  { code: 'schema-repair' }
>;

type MarkDecoderEntry = Readonly<{
  decode: (context: DocxMarkDecodeContext) => unknown;
  key: string;
  mark: keyof DocxRunMarks;
  owner: string;
}>;

type PropertyDecoderEntry = Readonly<{
  decode: (context: DocxPropertyDecodeContext) => unknown;
  key: string;
  owner: string;
}>;

type DocxImportTarget<V extends Value> = Readonly<{
  abortError: () => Error;
  assertDocument: (document: EditorDocumentValue) => void;
  decidesTo: (
    review: EditorDocumentValue,
    proposed: EditorDocumentValue
  ) => boolean;
  verifyRestoredReview: (
    review: EditorDocumentValue,
    proposed: EditorDocumentValue,
    nativeReview: EditorDocumentValue,
    nativeRawReview: EditorDocumentValue,
    wordRevisionAuthors: ReadonlySet<string>,
    hasUnbackedPendingMarks: boolean,
    hasReviewBindings: boolean,
    resolveAuthorName?: (userId: string) => string
  ) => boolean;
  decodeStory: (
    blocks: readonly WordBlockNode[],
    options: Readonly<{
      consumedInventoryStarts?: Set<number>;
      diagnostics: DocxDiagnostic[];
      droppedProperties: Map<string, { count: number; message: string }>;
      isCommentsStory?: boolean;
      mode: 'proposed' | 'review';
      part: string;
      revisions: readonly CollectedWordRevision[];
      selectedRevisionIds: ReadonlySet<string>;
    }>
  ) => DecodedStoryResult;
  decodeFootnoteDefinition: (
    ref: string,
    children: readonly Descendant[],
    diagnostics: DocxDiagnostic[],
    droppedProperties: Map<string, { count: number; message: string }>,
    part: string
  ) => readonly Descendant[];
  defaultBlockType: string;
  fitReportedDocument: (
    document: EditorDocumentValue,
    endpoints?: ReadonlyMap<string, Readonly<{ end?: Point; start?: Point }>>,
    forceMintIds?: boolean
  ) => Readonly<{
    commentRanges: ReadonlyMap<string, Range>;
    document: EditorDocumentValue<V>;
    repairs: readonly DocxSchemaRepairDiagnostic[];
  }>;
  hasAuthored: boolean;
  hasFootnotes: boolean;
  hasMention: boolean;
  hasPageLayout: boolean;
  hasTable: boolean;
  hasToc: boolean;
  hasWordField: boolean;
  repairDocument: <D extends EditorDocumentValue>(
    document: D,
    commentRanges?: ReadonlyMap<string, Range>
  ) => Readonly<{
    commentRanges: ReadonlyMap<string, Range>;
    document: D;
  }>;
  schemaIdentity: SchemaIdentity;
}>;

const createAbortError = (): Error => {
  const error = new Error('The operation was aborted.');

  error.name = 'AbortError';

  return error;
};

const generatedKeysOf = (compiled: CompiledEditorSchema) => {
  const keys = { element: new Set<string>(['id']), text: new Set<string>() };

  for (const {
    descriptor,
    key,
    placement,
  } of compiled.properties.byId.values()) {
    if (typeof descriptor.generate === 'function' && typeof key === 'string') {
      keys[placement].add(key);
    }
  }

  return Object.freeze(keys);
};

const textFormatOf = (node: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([key, value]) => key !== 'text' && value !== undefined
    )
  );

const coalesceAdjacentTextWithPoints = (
  nodes: readonly Descendant[],
  endpoints:
    | ReadonlyMap<string, Readonly<{ end?: Point; ref?: Point; start?: Point }>>
    | undefined
) => {
  if (!endpoints || endpoints.size === 0) {
    return {
      nodes: coalesceAdjacentText(nodes),
      ranges: [] as Array<readonly [string, Range]>,
    };
  }

  const byPath = new Map<
    string,
    Array<{ id: string; kind: 'end' | 'start'; offset: number }>
  >();

  for (const [id, endpoint] of endpoints) {
    const startPoint = endpoint.start ?? endpoint.ref;
    const endPoint = endpoint.end ?? endpoint.ref;

    if (!startPoint || !endPoint) continue;
    const startKey = JSON.stringify(startPoint.path);
    const endKey = JSON.stringify(endPoint.path);

    byPath.set(startKey, [
      ...(byPath.get(startKey) ?? []),
      { id, kind: 'start', offset: startPoint.offset },
    ]);
    byPath.set(endKey, [
      ...(byPath.get(endKey) ?? []),
      { id, kind: 'end', offset: endPoint.offset },
    ]);
  }

  const mapped = new Map<string, { end?: Point; start?: Point }>();
  const record = (
    path: Path,
    baseOffset: number,
    entries: ReadonlyArray<{
      id: string;
      kind: 'end' | 'start';
      offset: number;
    }>
  ) => {
    for (const entry of entries) {
      const current = mapped.get(entry.id) ?? {};

      current[entry.kind] = { offset: baseOffset + entry.offset, path };
      mapped.set(entry.id, current);
    }
  };

  const visit = (
    items: readonly Descendant[],
    parentPath: Path
  ): Descendant[] => {
    const out: Descendant[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const oldPath = [...parentPath, index];
      const oldKey = JSON.stringify(oldPath);

      if (TextApi.isText(item)) {
        const previous = out.at(-1);

        if (
          previous &&
          TextApi.isText(previous) &&
          dequal(textFormatOf(previous), textFormatOf(item))
        ) {
          const baseOffset = previous.text.length;

          out[out.length - 1] = {
            ...previous,
            text: previous.text + item.text,
          };
          const entries = byPath.get(oldKey);

          if (entries) {
            record([...parentPath, out.length - 1], baseOffset, entries);
          }
          continue;
        }
        const nextPath = [...parentPath, out.length];

        out.push(item);
        const entries = byPath.get(oldKey);

        if (entries) record(nextPath, 0, entries);
      } else {
        const nextPath = [...parentPath, out.length];

        out.push({
          ...item,
          children: visit(item.children, nextPath),
        });
      }
    }

    return out;
  };

  const coalesced = visit(nodes, []);
  const ranges: Array<readonly [string, Range]> = [];

  for (const [id, endpoint] of mapped) {
    if (endpoint.start && endpoint.end) {
      ranges.push([id, { anchor: endpoint.start, focus: endpoint.end }]);
    }
  }

  return { nodes: coalesced, ranges };
};

const withoutKeys = (
  nodes: readonly Descendant[],
  keys: ReturnType<typeof generatedKeysOf>
): Descendant[] =>
  nodes.map((node) => {
    const own = TextApi.isText(node) ? keys.text : keys.element;
    const kept = Object.fromEntries(
      Object.entries(node).filter(([key]) => !own.has(key))
    );

    return (
      ElementApi.isElement(node)
        ? { ...kept, children: withoutKeys(node.children, keys) }
        : kept
    ) as Descendant;
  });

const repairDiagnostic = (
  repair: ReturnType<
    InternalEditorSchemaApi['fitDocumentWithReport']
  >['repairs'][number]
): DocxSchemaRepairDiagnostic =>
  Object.freeze({
    code: 'schema-repair' as const,
    impact: repair.impact,
    inputs: Object.freeze(repair.inputs.map(repairLocation)),
    message: `DOCX schema fitting applied "${repair.code}".`,
    outputs: Object.freeze(repair.outputs.map(repairLocation)),
    owner: repair.owner,
    repair: repair.code,
    severity: 'warning' as const,
  });

const MARK_FEATURE_NAME = (
  mark: keyof DocxRunMarks,
  value: unknown
): string => {
  if (mark === 'color') return 'text-color';
  if (mark === 'backgroundColor') return 'background-color';
  if (mark === 'script') return value === 'sub' ? 'subscript' : 'superscript';

  return mark;
};

const compileDocxImportTarget = <V extends Value>(
  plugins: readonly AnyPlugin[],
  schema: EditorApplicationSchema | undefined
): DocxImportTarget<V> => {
  const capturedPlugins = Object.freeze([...plugins]);
  const abortError = createAbortError;

  return withPlateFormatCompilation(
    {
      plugins: capturedPlugins,
      ...(schema ? { schema } : {}),
    },
    ({ authored, editor, readState, schema: compiled }) =>
      readState((state) => {
        const editorSchema: EditorStateSchemaApi = state.schema;
        const { defaultPlan } = compiled.primaryRoot.content;
        const defaultBlockType =
          defaultPlan?.kind === 'element' ? defaultPlan.type : 'paragraph';
        const generated = generatedKeysOf(compiled);
        const comparable = (document: EditorDocumentValue) =>
          coalesceAdjacentText(withoutKeys(document.children, generated));

        const hasPageLayout =
          compiled.roots.has('header:*') && compiled.roots.has('footer:*');

        const runtime = getPlateRuntime(editor);
        const getOperationContext = createPluginFormatOperationContext(
          editor,
          getCompiledPlateModel(editor),
          runtime.pluginList
        );
        const operationKey = {};
        const formatContextCache = new Map<
          string,
          ReturnType<typeof getOperationContext>
        >();
        const readFormatContext = (ownerName: string) => {
          const cached = formatContextCache.get(ownerName);

          if (cached) return cached;
          const ownerPlugin = runtime.plugins[ownerName];

          if (!ownerPlugin) {
            throw new Error(
              `DOCX format owner "${ownerName}" is not installed.`
            );
          }
          const resolved = getOperationContext(
            ownerPlugin,
            state,
            operationKey
          );

          formatContextCache.set(ownerName, resolved);

          return resolved;
        };

        const elementDecoders = new Map<
          DocxImportNodeKind,
          ElementDecoderEntry[]
        >();
        const markDecoders = new Map<keyof DocxRunMarks, MarkDecoderEntry[]>();
        const propertyDecoders: PropertyDecoderEntry[] = [];
        const droppedDocxPropertyKeys = new Set<string>();

        for (const contribution of getPlateNodeMappingContributions(
          editor,
          'docx'
        )) {
          const {
            declaration,
            ownedPropertyKeys,
            owner,
            targetKey,
            targetType,
          } = contribution;

          if (typeof declaration.dropped === 'string') {
            const droppedKey =
              typeof declaration.property === 'string'
                ? declaration.property
                : targetKey;

            if (droppedKey) {
              droppedDocxPropertyKeys.add(droppedKey);
            } else {
              for (const key of ownedPropertyKeys) {
                droppedDocxPropertyKeys.add(key);
              }
            }
          }

          if (typeof declaration.decode !== 'function') continue;

          if (targetType !== null && typeof declaration.node === 'string') {
            const nodeKind = declaration.node as DocxImportNodeKind;
            const list = elementDecoders.get(nodeKind) ?? [];
            const existingIndex = list.findIndex(
              (entry) =>
                entry.owner === owner && entry.targetType === targetType
            );
            const nextEntry: ElementDecoderEntry = {
              decode: declaration.decode as ElementDecoderEntry['decode'],
              node: nodeKind,
              owner,
              targetType,
            };

            if (existingIndex !== -1) {
              list.splice(existingIndex, 1);
            }
            list.push(nextEntry);
            elementDecoders.set(nodeKind, list);
            continue;
          }

          if (typeof declaration.mark === 'string') {
            const markKey =
              typeof declaration.property === 'string'
                ? declaration.property
                : targetKey;

            if (markKey) {
              const mark = declaration.mark as keyof DocxRunMarks;
              const list = markDecoders.get(mark) ?? [];
              const existingIndex = list.findIndex(
                (entry) => entry.owner === owner && entry.key === markKey
              );
              const nextEntry: MarkDecoderEntry = {
                decode: declaration.decode as MarkDecoderEntry['decode'],
                key: markKey,
                mark,
                owner,
              };

              if (existingIndex === -1) {
                list.push(nextEntry);
              } else {
                list[existingIndex] = nextEntry;
              }
              markDecoders.set(mark, list);
              continue;
            }
          }

          const propertyKey =
            typeof declaration.property === 'string'
              ? declaration.property
              : targetKey;

          if (propertyKey && ownedPropertyKeys.includes(propertyKey)) {
            const existingIndex = propertyDecoders.findIndex(
              (entry) => entry.owner === owner && entry.key === propertyKey
            );
            const nextEntry: PropertyDecoderEntry = {
              decode: declaration.decode as PropertyDecoderEntry['decode'],
              key: propertyKey,
              owner,
            };

            if (existingIndex === -1) {
              propertyDecoders.push(nextEntry);
            } else {
              propertyDecoders[existingIndex] = nextEntry;
            }
          }
        }

        const createDocxFormatReporter = (
          diagnostics: DocxDiagnostic[],
          droppedProperties: Map<string, { count: number; message: string }>,
          part: string
        ) => {
          const recordDroppedProp = (feature: string, message?: string) => {
            const existing = droppedProperties.get(feature);

            droppedProperties.set(feature, {
              count: (existing?.count ?? 0) + 1,
              message:
                existing?.message ??
                message ??
                `DOCX ${feature} formatting was omitted.`,
            });
          };

          const makeReport =
            () =>
            (input: DocxFormatDiagnosticInput): void => {
              if (input.code === 'property-dropped') {
                const feature = input.feature ?? 'property';

                recordDroppedProp(feature, input.message);

                return;
              }
              if (input.code === 'unsupported-content') {
                diagnostics.push(
                  docxUnsupportedContent({
                    action: input.action ?? 'unwrapped',
                    ...(input.feature ? { feature: input.feature } : {}),
                    impact: input.impact ?? 'lossy',
                    message: input.message,
                    part,
                  })
                );

                return;
              }
              if (input.code === 'lossy-content') {
                diagnostics.push(
                  docxLossyContent({
                    ...(input.feature ? { feature: input.feature } : {}),
                    message: input.message,
                    part,
                  })
                );

                return;
              }
              diagnostics.push({
                code: 'resource-omitted',
                ...(input.feature ? { feature: input.feature } : {}),
                impact: input.impact ?? 'lossy',
                message: input.message,
                part,
                severity: 'warning',
              });
            };

          return { makeReport, recordDroppedProp };
        };

        const tryDecodeElement = (
          kind: DocxImportNodeKind,
          run: (
            decoder: ElementDecoderEntry
          ) => Descendant | readonly Descendant[] | null | undefined,
          predicate?: (decoder: ElementDecoderEntry) => boolean
        ):
          | Readonly<{
              decoded: Descendant | readonly Descendant[] | null;
              decoder: ElementDecoderEntry;
            }>
          | undefined => {
          const decoders = elementDecoders.get(kind);

          if (!decoders) return undefined;
          for (let i = decoders.length - 1; i >= 0; i -= 1) {
            const decoder = decoders[i];

            if (predicate && !predicate(decoder)) continue;
            const decoded = run(decoder);

            if (decoded !== undefined) {
              return { decoded, decoder };
            }
          }

          return undefined;
        };

        const decodeStory: DocxImportTarget<V>['decodeStory'] = (
          blocks,
          {
            consumedInventoryStarts,
            diagnostics,
            droppedProperties,
            isCommentsStory = false,
            mode,
            part,
            revisions,
            selectedRevisionIds,
          }
        ) => {
          const revisionsById = new Map(revisions.map((r) => [r.id, r]));
          const commentAnchorsByNode = new WeakMap<
            Descendant,
            Array<{ id: string; kind: 'end' | 'ref' | 'start'; offset: number }>
          >();
          const bindingIdsByBlock = new Map<Descendant, readonly string[]>();

          const { makeReport, recordDroppedProp } = createDocxFormatReporter(
            diagnostics,
            droppedProperties,
            part
          );

          const decodeNode = (
            node: DocxImportBlock | DocxImportInline,
            options?: Readonly<{
              decodeBlocks?: (
                items: readonly DocxImportBlock[]
              ) => Descendant[];
              decodeInlines?: (
                items: readonly DocxImportInline[]
              ) => Descendant[];
              predicate?: (decoder: ElementDecoderEntry) => boolean;
              report?: (input: DocxFormatDiagnosticInput) => void;
            }>
          ) =>
            tryDecodeElement(
              node.kind,
              (decoder) =>
                decoder.decode({
                  ...readFormatContext(decoder.owner),
                  decodeBlocks:
                    options?.decodeBlocks ?? ((items) => decodeIrBlocks(items)),
                  decodeInlines:
                    options?.decodeInlines ??
                    ((items) => decodeIrInlines(items)),
                  node,
                  report: options?.report ?? makeReport(),
                }),
              options?.predicate
            );

          const isVisible = (active: readonly ActiveWordRevision[]) =>
            mode === 'review' ||
            active.every(({ id, mode: revMode }) =>
              revMode === 'insert'
                ? selectedRevisionIds.has(id)
                : !selectedRevisionIds.has(id)
            );

          const pairedMoveNames = new Set<string>();
          const moveFromAuthorByName = new Map<string, string>();
          const moveToAuthorByName = new Map<string, string>();

          for (const rev of revisions) {
            if (!rev.moveName) continue;
            if (rev.kind === 'moveFrom') {
              moveFromAuthorByName.set(rev.moveName, rev.authorId);
            } else if (rev.kind === 'moveTo') {
              moveToAuthorByName.set(rev.moveName, rev.authorId);
            }
          }
          for (const [moveName, fromAuthor] of moveFromAuthorByName) {
            if (moveToAuthorByName.get(moveName) === fromAuthor) {
              pairedMoveNames.add(moveName);
            }
          }

          const changeIdFor = (rev: CollectedWordRevision) =>
            rev.moveName && pairedMoveNames.has(rev.moveName)
              ? `docx-move-${rev.moveName}`
              : `docx-${rev.id}`;

          type FormatMarkValue = NonNullable<
            Extract<AuthoredMark, { kind: 'format' }>['before']
          >;

          const toAuthoredMarks = (
            active: readonly ActiveWordRevision[]
          ): readonly AuthoredMark[] => {
            if (mode !== 'review' || active.length === 0) return [];
            const marks: AuthoredMark[] = [];

            for (const { id, mode: revMode } of active) {
              const rev = revisionsById.get(id);

              if (!rev) continue;
              const isPairedMove = Boolean(
                rev.moveName && pairedMoveNames.has(rev.moveName)
              );

              marks.push({
                at: rev.createdAt,
                author: rev.authorId,
                change: changeIdFor(rev),
                ...(isPairedMove && rev.moveName
                  ? { inc: `docx-move:${rev.moveName}`, move: rev.moveName }
                  : {}),
                kind: revMode,
              });
            }

            return marks.length > 0 ? normalizeAuthoredMarks(marks) : [];
          };

          const mergeAuthoredMarks = <T extends Descendant>(
            node: T,
            extra: readonly AuthoredMark[]
          ): T => {
            if (extra.length === 0) return node;
            const existing = Array.isArray(
              (node as Record<string, unknown>).authored
            )
              ? ((node as Record<string, unknown>).authored as AuthoredMark[])
              : [];

            return {
              ...node,
              authored: normalizeAuthoredMarks([...existing, ...extra]),
            };
          };

          const addAuthoredMarksDeep = <T extends Descendant>(
            node: T,
            extra: readonly AuthoredMark[]
          ): T => {
            if (extra.length === 0) return node;
            const marked = mergeAuthoredMarks(node, extra);

            if (!ElementApi.isElement(marked)) return marked;

            return {
              ...marked,
              children: marked.children.map((child) =>
                addAuthoredMarksDeep(child, extra)
              ),
            };
          };

          const buildFormatTags = (
            revId: string,
            oldProps: Readonly<Record<string, unknown>>,
            newProps: Readonly<Record<string, unknown>>,
            skipKeys?: ReadonlySet<string>
          ): readonly AuthoredMark[] => {
            const rev = revisionsById.get(revId);

            if (!rev) return [];
            const keys = new Set([
              ...Object.keys(oldProps),
              ...Object.keys(newProps),
            ]);
            const tags: AuthoredMark[] = [];
            const change = changeIdFor(rev);

            for (const key of keys) {
              if (skipKeys?.has(key)) continue;
              const oldVal = oldProps[key];
              const newVal = newProps[key];

              if (dequal(oldVal, newVal)) continue;
              tags.push({
                at: rev.createdAt,
                author: rev.authorId,
                ...(oldVal !== undefined ? { before: oldVal } : {}),
                change,
                id: `${change}:${key}`,
                key,
                kind: 'format',
                write:
                  newVal === undefined
                    ? { kind: 'remove' }
                    : { kind: 'set', value: newVal as FormatMarkValue },
              });
            }

            return tags;
          };

          const withAuthored = <T extends Descendant>(
            node: T,
            active: readonly ActiveWordRevision[]
          ): T => mergeAuthoredMarks(node, toAuthoredMarks(active));

          const VISIBLE_ON_WHITESPACE_MARKS = new Set<keyof DocxRunMarks>([
            'backgroundColor',
            'highlight',
            'strikethrough',
            'underline',
          ]);

          const decodeRunMarks = (
            marks: DocxRunMarks,
            whitespaceOnly = false,
            silent = false
          ) => {
            const textProps: Record<string, unknown> = {};
            const report = silent ? () => {} : makeReport();

            for (const [rawKey, val] of Object.entries(marks)) {
              if (val === undefined) continue;
              const markKey = rawKey as keyof DocxRunMarks;
              const decoders = markDecoders.get(markKey);
              let claimed = false;

              if (decoders) {
                for (const decoder of decoders) {
                  const ctx = readFormatContext(decoder.owner);
                  const decoded = decoder.decode({
                    ...ctx,
                    marks,
                    report,
                    value: val,
                  });

                  if (decoded !== undefined) {
                    textProps[decoder.key] = decoded;
                    claimed = true;
                  }
                }
              }
              if (
                !silent &&
                !claimed &&
                (!whitespaceOnly || VISIBLE_ON_WHITESPACE_MARKS.has(markKey))
              ) {
                recordDroppedProp(MARK_FEATURE_NAME(markKey, val));
              }
            }

            return textProps;
          };

          const applyBlockProps = (
            node: Descendant,
            props: DocxImportBlockProps | undefined
          ): Descendant => {
            if (!props || !ElementApi.isElement(node)) return node;
            const next: Record<string, unknown> = { ...node };
            const report = makeReport();
            let claimedAlign = false;
            let claimedIndent = false;
            let claimedIndentEnd = false;
            let claimedFirstLineIndent = false;
            let claimedLineHeight = false;
            let claimedSpaceBefore = false;
            let claimedSpaceAfter = false;
            let claimedTabStops = false;
            let claimedList = false;

            for (const decoder of propertyDecoders) {
              const ctx = readFormatContext(decoder.owner);
              const decoded = decoder.decode({
                ...ctx,
                key: decoder.key,
                props,
                report,
              });

              if (decoded === undefined) continue;
              const allowedProps = compiled.properties.elementAllowedByType.get(
                node.type
              );
              const propIds = compiled.properties.lookup.element.exact.get(
                decoder.key
              );

              if (
                allowedProps &&
                propIds &&
                propIds.some((id) => allowedProps.has(id))
              ) {
                next[decoder.key] = decoded;
                if (props.align !== undefined && decoded === props.align) {
                  claimedAlign = true;
                }
                if (
                  props.indentPx !== undefined &&
                  (decoder.key === 'indent' || decoder.key === 'indentStart')
                ) {
                  claimedIndent = true;
                }
                if (
                  props.indentEndPx !== undefined &&
                  decoder.key === 'indentEnd'
                ) {
                  claimedIndentEnd = true;
                }
                if (
                  props.firstLineIndentPx !== undefined &&
                  decoder.key === 'firstLineIndent'
                ) {
                  claimedFirstLineIndent = true;
                }
                if (
                  props.lineHeight !== undefined &&
                  decoder.key === 'lineHeight'
                ) {
                  claimedLineHeight = true;
                }
                if (
                  props.spaceBeforePx !== undefined &&
                  decoder.key === 'spaceBefore'
                ) {
                  claimedSpaceBefore = true;
                }
                if (
                  props.spaceAfterPx !== undefined &&
                  decoder.key === 'spaceAfter'
                ) {
                  claimedSpaceAfter = true;
                }
                if (
                  props.tabStops !== undefined &&
                  props.tabStops.length > 0 &&
                  decoder.key === 'tabStops'
                ) {
                  claimedTabStops = true;
                }
                if (
                  props.list !== undefined &&
                  (decoder.key === 'listType' ||
                    decoder.key === 'listStyle' ||
                    decoder.key === 'listId' ||
                    decoder.key === 'listRestart' ||
                    decoder.key === 'listLevels' ||
                    decoder.key === 'checked')
                ) {
                  claimedList = true;
                }
              }
            }

            if (props.align !== undefined && !claimedAlign) {
              recordDroppedProp('alignment');
            }
            if (
              (props.indentPx !== undefined && !claimedIndent) ||
              (props.indentEndPx !== undefined && !claimedIndentEnd) ||
              (props.firstLineIndentPx !== undefined && !claimedFirstLineIndent)
            ) {
              recordDroppedProp('indent');
            }
            if (props.lineHeight !== undefined && !claimedLineHeight) {
              recordDroppedProp('line-height');
            }
            if (
              (props.spaceBeforePx !== undefined && !claimedSpaceBefore) ||
              (props.spaceAfterPx !== undefined && !claimedSpaceAfter)
            ) {
              recordDroppedProp('paragraph-spacing');
            }
            if (
              props.tabStops !== undefined &&
              props.tabStops.length > 0 &&
              !claimedTabStops
            ) {
              recordDroppedProp('tab-stops');
            }
            if (props.list !== undefined && !claimedList) {
              recordDroppedProp('listType');
            }

            return next as Descendant;
          };

          const addAnchor = (
            leaf: Descendant,
            anchor: {
              id: string;
              kind: 'end' | 'ref' | 'start';
              offset: number;
            }
          ) => {
            const list = commentAnchorsByNode.get(leaf) ?? [];

            list.push(anchor);
            commentAnchorsByNode.set(leaf, list);
          };

          const pendingStarts: string[] = [];

          const findFirstTextLeaf = (
            node: Descendant
          ): Descendant | undefined => {
            if (TextApi.isText(node)) return node;
            for (const child of node.children) {
              const found = findFirstTextLeaf(child);

              if (found) return found;
            }

            return undefined;
          };

          const findLastTextLeaf = (
            node: Descendant
          ): Descendant | undefined => {
            if (TextApi.isText(node)) return node;
            for (let i = node.children.length - 1; i >= 0; i -= 1) {
              const found = findLastTextLeaf(node.children[i]);

              if (found) return found;
            }

            return undefined;
          };

          const flushPendingStartsOnto = (leaf: Descendant, offset = 0) => {
            while (pendingStarts.length > 0) {
              const id = pendingStarts.shift() as string;

              addAnchor(leaf, { id, kind: 'start', offset });
            }
          };

          const decodeWordInlines = (
            inlines: readonly WordInlineNode[]
          ): Descendant[] => {
            const out: Descendant[] = [];
            let lastTextLeaf: Descendant | undefined;

            const pushInlineVoid = (node: Descendant) => {
              if (out.length === 0 || !TextApi.isText(out.at(-1))) {
                const before: Descendant = { text: '' };

                if (pendingStarts.length > 0) {
                  flushPendingStartsOnto(before, 0);
                }
                out.push(before);
              } else if (
                pendingStarts.length > 0 &&
                lastTextLeaf &&
                TextApi.isText(lastTextLeaf)
              ) {
                flushPendingStartsOnto(lastTextLeaf, lastTextLeaf.text.length);
              }
              out.push(node);
              const after: Descendant = { text: '' };

              out.push(after);
              lastTextLeaf = after;
            };

            const trackDecodedInline = (node: Descendant) => {
              const firstLeaf = findFirstTextLeaf(node);

              if (firstLeaf) flushPendingStartsOnto(firstLeaf);
              const lastLeaf = findLastTextLeaf(node);

              if (lastLeaf) lastTextLeaf = lastLeaf;
            };

            for (const inline of inlines) {
              if (!isVisible(inline.revisions)) continue;

              if (inline.kind === 'commentStart') {
                pendingStarts.push(inline.id);
                continue;
              }
              if (
                inline.kind === 'commentEnd' ||
                inline.kind === 'commentRef'
              ) {
                const anchorKind = inline.kind === 'commentEnd' ? 'end' : 'ref';

                if (lastTextLeaf && TextApi.isText(lastTextLeaf)) {
                  addAnchor(lastTextLeaf, {
                    id: inline.id,
                    kind: anchorKind,
                    offset: lastTextLeaf.text.length,
                  });
                } else {
                  const emptyLeaf: Descendant = { text: '' };

                  flushPendingStartsOnto(emptyLeaf);
                  addAnchor(emptyLeaf, {
                    id: inline.id,
                    kind: anchorKind,
                    offset: 0,
                  });
                  out.push(emptyLeaf);
                  lastTextLeaf = emptyLeaf;
                }
                continue;
              }
              if (inline.kind === 'text') {
                const wsOnly = inline.text.trim().length === 0;
                const newProps = decodeRunMarks(inline.marks, wsOnly);
                let chosenProps = newProps;
                let formatTags: readonly AuthoredMark[] = [];

                if (inline.formatRevision) {
                  const oldProps = decodeRunMarks(
                    inline.formatRevision.previousMarks,
                    wsOnly,
                    true
                  );

                  if (mode === 'review') {
                    formatTags = buildFormatTags(
                      inline.formatRevision.id,
                      oldProps,
                      newProps
                    );
                  } else if (
                    !selectedRevisionIds.has(inline.formatRevision.id)
                  ) {
                    chosenProps = oldProps;
                  }
                }

                const leaf: Descendant = mergeAuthoredMarks(
                  withAuthored(
                    {
                      ...chosenProps,
                      text: inline.text,
                    },
                    inline.revisions
                  ),
                  formatTags
                );

                flushPendingStartsOnto(leaf);
                out.push(leaf);
                lastTextLeaf = leaf;
                continue;
              }
              if (inline.kind === 'inlineEquation') {
                const match = decodeNode({
                  kind: 'inlineEquation',
                  latex: inline.latex,
                });

                if (match) {
                  if (match.decoded) {
                    const items = Array.isArray(match.decoded)
                      ? match.decoded
                      : [match.decoded];

                    for (const item of items) {
                      const wrapped = withAuthored(item, inline.revisions);

                      pushInlineVoid(wrapped);
                    }
                  }
                  continue;
                }
                const leaf: Descendant = withAuthored(
                  { text: inline.latex },
                  inline.revisions
                );

                flushPendingStartsOnto(leaf);
                out.push(leaf);
                lastTextLeaf = leaf;
                continue;
              }
              if (inline.kind === 'footnoteReference') {
                const match = decodeNode({
                  kind: 'footnoteReference',
                  ref: inline.ref,
                });

                if (match?.decoded) {
                  const items = Array.isArray(match.decoded)
                    ? match.decoded
                    : [match.decoded];

                  for (const item of items) {
                    const wrapped = withAuthored(item, inline.revisions);

                    trackDecodedInline(wrapped);
                    out.push(wrapped);
                  }
                }
                continue;
              }
              if (inline.kind === 'checkbox') {
                const match = decodeNode({
                  checked: inline.checked,
                  kind: 'checkbox',
                });

                if (match) {
                  if (match.decoded) {
                    const items = Array.isArray(match.decoded)
                      ? match.decoded
                      : [match.decoded];

                    for (const item of items) {
                      const wrapped = withAuthored(item, inline.revisions);

                      pushInlineVoid(wrapped);
                    }
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'dropped',
                    feature: 'checkbox',
                    impact: 'lossy',
                    message:
                      'DOCX checkbox was dropped because no checkbox plugin is installed.',
                    part,
                  })
                );
                continue;
              }
              if (inline.kind === 'wordField') {
                const match = decodeNode({
                  instruction: inline.instruction,
                  kind: 'wordField',
                  text: inline.text,
                });

                if (match) {
                  if (consumedInventoryStarts && inline.inventoryStarts) {
                    for (const start of inline.inventoryStarts) {
                      consumedInventoryStarts.add(start);
                    }
                  }
                  if (match.decoded) {
                    const items = Array.isArray(match.decoded)
                      ? match.decoded
                      : [match.decoded];

                    for (const item of items) {
                      const wrapped = withAuthored(item, inline.revisions);

                      pushInlineVoid(wrapped);
                    }
                  }
                  continue;
                }
                if (consumedInventoryStarts && inline.inventoryStarts) {
                  for (const start of inline.inventoryStarts) {
                    consumedInventoryStarts.delete(start);
                  }
                }
                if (inline.text.length > 0) {
                  const leaf: Descendant = withAuthored(
                    { text: inline.text },
                    inline.revisions
                  );

                  trackDecodedInline(leaf);
                  out.push(leaf);
                  lastTextLeaf = leaf;
                }
                continue;
              }
              if (inline.kind === 'mention') {
                const match = decodeNode({
                  kind: 'mention',
                  ...(inline.label !== undefined
                    ? { label: inline.label }
                    : {}),
                  ref: inline.ref,
                });

                if (match) {
                  if (match.decoded) {
                    const items = Array.isArray(match.decoded)
                      ? match.decoded
                      : [match.decoded];

                    for (const item of items) {
                      const wrapped = withAuthored(item, inline.revisions);

                      pushInlineVoid(wrapped);
                    }
                  }
                  continue;
                }
                const fallbackText = `@${inline.label ?? inline.ref}`;
                const leaf: Descendant = withAuthored(
                  { text: fallbackText },
                  inline.revisions
                );

                trackDecodedInline(leaf);
                out.push(leaf);
                lastTextLeaf = leaf;
                continue;
              }
              if (inline.kind === 'link') {
                if (
                  isCommentsStory &&
                  inline.url.toLowerCase().startsWith('mailto:') &&
                  elementDecoders.has('mention')
                ) {
                  const linkText = inline.children
                    .map((child) => (child.kind === 'text' ? child.text : ''))
                    .join('')
                    .trim();
                  const rawMailtoRef = inline.url
                    .slice('mailto:'.length)
                    .trim();
                  let mailtoRef = rawMailtoRef;

                  try {
                    mailtoRef = decodeURIComponent(rawMailtoRef);
                  } catch {
                    // Keep raw value when percent-encoding is malformed.
                  }

                  if (linkText.startsWith('@') && mailtoRef.length > 0) {
                    const label = linkText.slice(1).trim();
                    const mentionMatch = decodeNode({
                      kind: 'mention',
                      ...(label.length > 0 && label !== mailtoRef
                        ? { label }
                        : {}),
                      ref: mailtoRef,
                    });

                    if (mentionMatch) {
                      if (mentionMatch.decoded) {
                        const items = Array.isArray(mentionMatch.decoded)
                          ? mentionMatch.decoded
                          : [mentionMatch.decoded];

                        for (const item of items) {
                          const wrapped = withAuthored(item, inline.revisions);

                          pushInlineVoid(wrapped);
                        }
                      }
                      continue;
                    }
                  }
                }
                const urlDecision = decideUrl('navigation', inline.url);

                if (!urlDecision.ok && urlDecision.reason !== 'empty') {
                  if (isScriptCapableUrl(inline.url)) {
                    diagnostics.push(
                      docxUnsupportedContent({
                        action: 'unwrapped',
                        feature: 'link',
                        impact: 'lossless',
                        message:
                          'DOCX removed an unsafe link destination and kept its text.',
                        part,
                      })
                    );
                  } else {
                    recordDroppedProp('href');
                  }
                  const unwrapped = decodeWordInlines(inline.children);

                  out.push(...unwrapped);
                  lastTextLeaf = unwrapped.findLast((n) => TextApi.isText(n));
                  continue;
                }
                let decodedLinkChildren: Descendant[] | undefined;
                const getLinkChildren = () => {
                  decodedLinkChildren ??= decodeWordInlines(inline.children);

                  return decodedLinkChildren;
                };
                const linkMatch = decodeNode(
                  {
                    children: [],
                    kind: 'link',
                    url: urlDecision.ok ? urlDecision.url : '',
                  },
                  { decodeInlines: () => getLinkChildren() }
                );

                if (linkMatch) {
                  if (linkMatch.decoded) {
                    const items = Array.isArray(linkMatch.decoded)
                      ? linkMatch.decoded
                      : [linkMatch.decoded];

                    for (const item of items) {
                      const wrapped = withAuthored(item, inline.revisions);

                      trackDecodedInline(wrapped);
                      out.push(wrapped);
                    }
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'unwrapped',
                    feature: 'link',
                    impact: 'lossy',
                    message:
                      'DOCX link was unwrapped because no link plugin is installed.',
                    part,
                  })
                );
                const unwrapped = getLinkChildren();

                out.push(...unwrapped);
                lastTextLeaf = unwrapped.findLast((n) => TextApi.isText(n));
              }
            }

            if (out.length === 0) {
              const emptyLeaf: Descendant = { text: '' };

              flushPendingStartsOnto(emptyLeaf);
              out.push(emptyLeaf);
            } else if (
              pendingStarts.length > 0 &&
              lastTextLeaf &&
              TextApi.isText(lastTextLeaf)
            ) {
              flushPendingStartsOnto(lastTextLeaf, lastTextLeaf.text.length);
            }

            return out;
          };

          const toImportInlines = (
            inlines: readonly WordInlineNode[]
          ): DocxImportInline[] => {
            const out: DocxImportInline[] = [];

            for (const inline of inlines) {
              if (
                inline.kind === 'commentStart' ||
                inline.kind === 'commentEnd' ||
                inline.kind === 'commentRef' ||
                inline.kind === 'inlineImageBlock'
              ) {
                continue;
              }
              if (!isVisible(inline.revisions)) continue;
              if (inline.kind === 'text') {
                out.push({
                  kind: 'text',
                  marks: inline.marks,
                  text: inline.text,
                });
              } else if (inline.kind === 'link') {
                out.push({
                  children: toImportInlines(inline.children),
                  kind: 'link',
                  url: inline.url,
                });
              } else if (inline.kind === 'inlineEquation') {
                out.push({
                  kind: 'inlineEquation',
                  latex: inline.latex,
                });
              } else if (inline.kind === 'footnoteReference') {
                out.push({
                  kind: 'footnoteReference',
                  ref: inline.ref,
                });
              } else if (inline.kind === 'checkbox') {
                out.push({
                  checked: inline.checked,
                  kind: 'checkbox',
                });
              } else if (inline.kind === 'wordField') {
                out.push({
                  instruction: inline.instruction,
                  kind: 'wordField',
                  text: inline.text,
                });
              } else if (inline.kind === 'mention') {
                out.push({
                  kind: 'mention',
                  ...(inline.label !== undefined
                    ? { label: inline.label }
                    : {}),
                  ref: inline.ref,
                });
              }
            }

            return out;
          };

          const decodeIrInlines = (
            inlines: readonly DocxImportInline[]
          ): Descendant[] =>
            decodeWordInlines(
              inlines.map((item): WordInlineNode => {
                if (item.kind === 'link') {
                  return {
                    children: item.children.map((c) => ({
                      ...c,
                      revisions: [],
                    })) as WordInlineNode[],
                    kind: 'link',
                    revisions: [],
                    url: item.url,
                  };
                }

                return { ...item, revisions: [] };
              })
            );

          const topLevelRanges: Array<{ end: number; start: number }> = [];

          const decodeWordBlocks = (
            wordBlocks: readonly WordBlockNode[],
            topLevel: boolean
          ): Descendant[] => {
            const out: Descendant[] = [];
            let mergedLastBlockIntoPrev = false;
            let pendingBreak:
              | Readonly<{
                  mode: 'delete' | 'insert';
                  revision: ActiveWordRevision;
                }>
              | undefined;

            const isInlineBearingBlock = (
              node: Descendant
            ): node is EditorElement =>
              ElementApi.isElement(node) &&
              !editorSchema.isVoid(node) &&
              !editorSchema.isObject(node) &&
              (node.children.length === 0 ||
                node.children.every(
                  (c) => TextApi.isText(c) || editorSchema.isInline(c)
                ));

            const attachAuthoredMark = (
              index: number,
              mark: AuthoredMark
            ): Descendant => {
              const current = out[index];
              const existing =
                'authored' in current && Array.isArray(current.authored)
                  ? current.authored
                  : [];
              const next = {
                ...current,
                authored: [...existing, mark],
              } as Descendant;
              const ids = bindingIdsByBlock.get(current);

              if (ids) bindingIdsByBlock.set(next, ids);
              out[index] = next;

              return next;
            };

            const pushDecoded = (
              decoded: Descendant | readonly Descendant[],
              block: WordBlockNode
            ): Descendant[] => {
              const list = Array.isArray(decoded) ? decoded : [decoded];
              const pushed: Descendant[] = [];

              for (const item of list) {
                const withProps =
                  block.kind === 'paragraph' ||
                  block.kind === 'heading' ||
                  block.kind === 'blockquote' ||
                  block.kind === 'blockEquation' ||
                  block.kind === 'blockImage' ||
                  block.kind === 'codeBlock'
                    ? applyBlockProps(item, block.props)
                    : item;
                const withRev = withAuthored(withProps, block.revisions);

                if (topLevel && block.bindingIds?.length) {
                  bindingIdsByBlock.set(withRev, block.bindingIds);
                }
                out.push(withRev);
                pushed.push(withRev);
              }

              if (
                pendingBreak &&
                pushed.length > 0 &&
                out.length > pushed.length
              ) {
                const prevIdx = out.length - pushed.length - 1;
                const prevNode = out[prevIdx];
                const currNode = pushed[0];

                if (
                  isInlineBearingBlock(prevNode) &&
                  isInlineBearingBlock(currNode)
                ) {
                  if (mode === 'proposed' && pendingBreak.mode === 'delete') {
                    const merged = {
                      ...prevNode,
                      children: [...prevNode.children, ...currNode.children],
                    } as Descendant;
                    const prevIds = bindingIdsByBlock.get(prevNode) ?? [];
                    const currIds = bindingIdsByBlock.get(currNode) ?? [];
                    const combinedIds = [...new Set([...prevIds, ...currIds])];

                    if (combinedIds.length > 0) {
                      bindingIdsByBlock.set(merged, combinedIds);
                    }
                    out[prevIdx] = merged;
                    out.splice(prevIdx + 1, 1);
                    pushed[0] = merged;
                    mergedLastBlockIntoPrev = true;
                  } else if (mode === 'review') {
                    const rev = revisionsById.get(pendingBreak.revision.id);

                    if (rev) {
                      const changeId = `docx-${rev.id}`;

                      if (pendingBreak.mode === 'delete') {
                        pushed[0] = attachAuthoredMark(prevIdx + 1, {
                          at: rev.createdAt,
                          author: rev.authorId,
                          change: changeId,
                          key: changeId,
                          kind: 'join',
                        });
                      } else {
                        attachAuthoredMark(prevIdx, {
                          at: rev.createdAt,
                          author: rev.authorId,
                          change: changeId,
                          key: changeId,
                          kind: 'end',
                        } as unknown as AuthoredMark);
                        pushed[0] = attachAuthoredMark(prevIdx + 1, {
                          at: rev.createdAt,
                          author: rev.authorId,
                          change: changeId,
                          gave: {},
                          key: changeId,
                          kind: 'split',
                        });
                      }
                    }
                  }
                } else {
                  diagnostics.push(
                    docxLossyContent({
                      feature: 'tracked-revision',
                      message:
                        'DOCX paragraph-break tracked revision adjacent to a non-paragraph block could not be preserved losslessly.',
                      part,
                    })
                  );
                }
              }
              pendingBreak =
                block.kind === 'paragraph' || block.kind === 'heading'
                  ? block.paragraphBreak
                  : undefined;

              return pushed;
            };

            const attachVoidBlockComments = (
              decoded: Descendant | readonly Descendant[],
              commentStarts?: readonly string[],
              commentEnds?: readonly string[]
            ) => {
              const nodes = Array.isArray(decoded) ? decoded : [decoded];
              const firstLeaf = nodes
                .map((node) => findFirstTextLeaf(node as Descendant))
                .find(Boolean);

              if (!firstLeaf) return;
              flushPendingStartsOnto(firstLeaf);
              for (const id of commentStarts ?? []) {
                addAnchor(firstLeaf, { id, kind: 'start', offset: 0 });
              }
              for (const id of commentEnds ?? []) {
                addAnchor(firstLeaf, { id, kind: 'end', offset: 0 });
              }
            };

            const BLOCK_FORMAT_SKIP_KEYS = new Set([
              'authored',
              'children',
              'id',
            ]);
            const applyBlockFormatRevision = (
              decoded: Descendant | readonly Descendant[],
              block: Extract<WordBlockNode, { kind: 'heading' | 'paragraph' }>
            ): Descendant | readonly Descendant[] => {
              const fmt = block.formatRevision;

              if (
                !fmt ||
                Array.isArray(decoded) ||
                !ElementApi.isElement(decoded)
              ) {
                return decoded;
              }
              const dummyChildren: Descendant[] = [{ text: '' }];
              let prevNode: Descendant | null = null;
              const prevMatch = decodeNode(
                fmt.previousKind === 'heading'
                  ? {
                      children: [],
                      kind: 'heading',
                      level: fmt.previousLevel ?? 1,
                      ...(fmt.previousProps
                        ? { props: fmt.previousProps }
                        : {}),
                    }
                  : {
                      children: [],
                      kind: 'paragraph',
                      ...(fmt.previousProps
                        ? { props: fmt.previousProps }
                        : {}),
                    },
                { decodeInlines: () => dummyChildren, report: () => {} }
              );

              if (
                prevMatch?.decoded &&
                (ElementApi.isElement(prevMatch.decoded) ||
                  TextApi.isText(prevMatch.decoded))
              ) {
                prevNode = prevMatch.decoded;
              }
              if (!prevNode) {
                prevNode = { children: dummyChildren, type: defaultBlockType };
              }
              if (fmt.previousProps) {
                prevNode = applyBlockProps(prevNode, fmt.previousProps);
              }
              const newWithProps = block.props
                ? applyBlockProps(decoded, block.props)
                : decoded;

              if (
                !ElementApi.isElement(prevNode) ||
                !ElementApi.isElement(newWithProps)
              ) {
                return decoded;
              }
              if (mode === 'review') {
                const tags = buildFormatTags(
                  fmt.id,
                  prevNode,
                  newWithProps,
                  BLOCK_FORMAT_SKIP_KEYS
                );

                return mergeAuthoredMarks(newWithProps, tags);
              }
              if (!selectedRevisionIds.has(fmt.id)) {
                const { children } = newWithProps;
                const { children: _oldChildren, ...oldRest } =
                  prevNode as Record<string, unknown>;

                return { ...oldRest, children } as Descendant;
              }

              return newWithProps;
            };

            let pendingBlockOutStart = -1;
            const flushTopLevelBlockRange = () => {
              if (!topLevel || pendingBlockOutStart < 0) return;
              if (mergedLastBlockIntoPrev && pendingBlockOutStart > 0) {
                topLevelRanges.push({
                  end: out.length,
                  start: pendingBlockOutStart - 1,
                });
              } else {
                topLevelRanges.push({
                  end: out.length,
                  start: pendingBlockOutStart,
                });
              }
              pendingBlockOutStart = -1;
              mergedLastBlockIntoPrev = false;
            };

            for (const block of wordBlocks) {
              flushTopLevelBlockRange();
              pendingBlockOutStart = out.length;
              mergedLastBlockIntoPrev = false;
              if (!isVisible(block.revisions)) continue;

              if (block.kind === 'paragraph' || block.kind === 'heading') {
                const isHeading = block.kind === 'heading';
                const irChildren = toImportInlines(block.children);
                let decodedChildren: Descendant[] | undefined;
                const getChildren = () => {
                  decodedChildren ??= decodeWordInlines(block.children);

                  return decodedChildren;
                };
                const match = decodeNode(
                  isHeading
                    ? {
                        children: irChildren,
                        kind: 'heading',
                        level: block.level,
                        ...(block.props ? { props: block.props } : {}),
                      }
                    : {
                        children: irChildren,
                        kind: 'paragraph',
                        ...(block.props ? { props: block.props } : {}),
                      },
                  {
                    decodeInlines: (items) =>
                      items === irChildren
                        ? getChildren()
                        : decodeIrInlines(items),
                  }
                );

                if (match) {
                  if (
                    consumedInventoryStarts &&
                    decodedChildren === undefined
                  ) {
                    const consumeFieldStarts = (
                      items: readonly WordInlineNode[]
                    ) => {
                      for (const item of items) {
                        if (item.kind === 'wordField' && item.inventoryStarts) {
                          for (const start of item.inventoryStarts) {
                            consumedInventoryStarts.add(start);
                          }
                        } else if (item.kind === 'link') {
                          consumeFieldStarts(item.children);
                        }
                      }
                    };

                    consumeFieldStarts(block.children);
                  }
                  if (match.decoded) {
                    if (block.formatRevision) {
                      pushDecoded(
                        applyBlockFormatRevision(match.decoded, block),
                        { ...block, props: undefined }
                      );
                    } else {
                      pushDecoded(match.decoded, block);
                    }
                  }
                  continue;
                }
                const children = getChildren();

                if (isHeading) {
                  diagnostics.push(
                    docxUnsupportedContent({
                      action: 'unwrapped',
                      feature: 'heading',
                      impact: 'lossy',
                      message:
                        'DOCX heading was unwrapped because no heading plugin is installed.',
                      part,
                    })
                  );
                }
                if (block.formatRevision) {
                  pushDecoded(
                    applyBlockFormatRevision(
                      { children, type: defaultBlockType },
                      block
                    ),
                    { ...block, props: undefined }
                  );
                } else {
                  pushDecoded({ children, type: defaultBlockType }, block);
                }
                continue;
              }

              if (block.kind === 'blockquote') {
                const childBlocks = decodeWordBlocks(block.children, false);
                const match = decodeNode(
                  {
                    children: [],
                    kind: 'blockquote',
                    ...(block.props ? { props: block.props } : {}),
                  },
                  { decodeBlocks: () => childBlocks }
                );

                if (match) {
                  if (match.decoded) {
                    pushDecoded(match.decoded, block);
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'unwrapped',
                    feature: 'quote',
                    impact: 'lossy',
                    message:
                      'DOCX blockquote was unwrapped because no blockquote plugin is installed.',
                    part,
                  })
                );
                pushDecoded(childBlocks, block);
                continue;
              }

              if (block.kind === 'horizontalRule') {
                const match = decodeNode({ kind: 'horizontalRule' });

                if (match) {
                  if (match.decoded) {
                    const pushed = pushDecoded(match.decoded, block);

                    attachVoidBlockComments(
                      pushed,
                      block.commentStarts,
                      block.commentEnds
                    );
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'dropped',
                    feature: 'horizontal-rule',
                    impact: 'lossy',
                    message:
                      'DOCX horizontal rule was dropped because no horizontal rule plugin is installed.',
                    part,
                  })
                );
                continue;
              }

              if (block.kind === 'blockEquation') {
                const blockEquationAllowsList = (
                  decoder: ElementDecoderEntry
                ) => {
                  if (block.props?.list === undefined) return true;
                  const allowedProps =
                    compiled.properties.elementAllowedByType.get(
                      decoder.targetType
                    );
                  const listTypePropIds =
                    compiled.properties.lookup.element.exact.get('listType');

                  return Boolean(
                    allowedProps &&
                    listTypePropIds &&
                    listTypePropIds.some((id) => allowedProps.has(id))
                  );
                };
                const blockMatch = decodeNode(
                  { kind: 'blockEquation', latex: block.latex },
                  { predicate: blockEquationAllowsList }
                );

                if (blockMatch) {
                  if (blockMatch.decoded) {
                    const pushed = pushDecoded(blockMatch.decoded, block);

                    attachVoidBlockComments(
                      pushed,
                      block.commentStarts,
                      block.commentEnds
                    );
                  }
                  continue;
                }
                const inlineMatch = decodeNode({
                  kind: 'inlineEquation',
                  latex: block.latex,
                });

                if (inlineMatch) {
                  if (inlineMatch.decoded) {
                    const items = Array.isArray(inlineMatch.decoded)
                      ? inlineMatch.decoded
                      : [inlineMatch.decoded];

                    pushDecoded(
                      { children: items, type: defaultBlockType },
                      block
                    );
                  }
                  continue;
                }
                pushDecoded(
                  {
                    children: [{ text: block.latex }],
                    type: defaultBlockType,
                  },
                  block
                );
                continue;
              }

              if (block.kind === 'table') {
                const hasTableDecoders = elementDecoders.has('table');
                const cachedCells = new Map<object, Descendant[]>();
                const getCellChildren = (cell: {
                  children: readonly WordBlockNode[];
                }) => {
                  let decodedCell = cachedCells.get(cell);

                  if (!decodedCell) {
                    decodedCell = decodeWordBlocks(cell.children, false);
                    cachedCells.set(cell, decodedCell);
                  }

                  return decodedCell;
                };

                const visibleRows = block.rows
                  .filter((row) => !row.revision || isVisible([row.revision]))
                  .map((row) => ({
                    ...row,
                    cells: row.cells.filter(
                      (cell) => !cell.revision || isVisible([cell.revision])
                    ),
                  }))
                  .filter((row) => row.cells.length > 0);

                if (visibleRows.length === 0) {
                  continue;
                }

                const visibleColumnWidthsPx =
                  block.columnWidthsPx && block.rows[0]
                    ? block.rows[0].cells.length === block.columnWidthsPx.length
                      ? block.columnWidthsPx.filter((_, colIdx) => {
                          const cell = block.rows[0]?.cells[colIdx];

                          return !cell?.revision || isVisible([cell.revision]);
                        })
                      : block.columnWidthsPx
                    : block.columnWidthsPx;

                const tablePropRev = block.propertyRevision;
                const usePrevTableProps =
                  mode !== 'review' &&
                  tablePropRev !== undefined &&
                  !selectedRevisionIds.has(tablePropRev.id);
                const effectiveColumnWidthsPx =
                  usePrevTableProps && tablePropRev.hasColumnWidthsChange
                    ? tablePropRev.previousColumnWidthsPx
                    : visibleColumnWidthsPx;
                const effectiveMarginLeftPx =
                  usePrevTableProps && tablePropRev.hasMarginLeftChange
                    ? tablePropRev.previousMarginLeftPx
                    : block.marginLeftPx;

                if (hasTableDecoders) {
                  const cellDecoded = new Map<
                    DocxImportBlock[],
                    Descendant[]
                  >();
                  const irRows = visibleRows.map((row) => {
                    const rowPropRev = row.propertyRevision;
                    const usePrevRowProps =
                      mode !== 'review' &&
                      rowPropRev !== undefined &&
                      !selectedRevisionIds.has(rowPropRev.id);
                    const rowMinHeightPx = usePrevRowProps
                      ? rowPropRev.previousMinHeightPx
                      : row.minHeightPx;

                    return {
                      cells: row.cells.map((cell) => {
                        const marker: DocxImportBlock[] = [];
                        const cellPropRev = cell.propertyRevision;
                        const usePrevCellProps =
                          mode !== 'review' &&
                          cellPropRev !== undefined &&
                          !selectedRevisionIds.has(cellPropRev.id);
                        const bgColor = usePrevCellProps
                          ? cellPropRev.previousBackgroundColor
                          : cell.backgroundColor;
                        const cellBorders = usePrevCellProps
                          ? cellPropRev.previousBorders
                          : cell.borders;
                        const cellVAlign = usePrevCellProps
                          ? cellPropRev.previousVerticalAlign
                          : cell.verticalAlign;

                        cellDecoded.set(marker, getCellChildren(cell));

                        return {
                          ...(bgColor === undefined
                            ? {}
                            : { backgroundColor: bgColor }),
                          ...(cellBorders === undefined
                            ? {}
                            : { borders: cellBorders }),
                          children: marker,
                          ...(cell.colSpan ? { colSpan: cell.colSpan } : {}),
                          ...(cell.header ? { header: cell.header } : {}),
                          ...(cell.rowSpan ? { rowSpan: cell.rowSpan } : {}),
                          ...(cellVAlign === undefined
                            ? {}
                            : { verticalAlign: cellVAlign }),
                        };
                      }),
                      ...(row.header ? { header: row.header } : {}),
                      ...(rowMinHeightPx === undefined
                        ? {}
                        : { minHeightPx: rowMinHeightPx }),
                    };
                  });
                  const tableMatch = tryDecodeElement('table', (decoder) =>
                    decoder.decode({
                      ...readFormatContext(decoder.owner),
                      decodeBlocks: (b) =>
                        cellDecoded.get(b as DocxImportBlock[]) ??
                        decodeIrBlocks(b),
                      decodeInlines: (i) => decodeIrInlines(i),
                      node: {
                        ...(effectiveColumnWidthsPx === undefined
                          ? {}
                          : { columnWidthsPx: effectiveColumnWidthsPx }),
                        kind: 'table',
                        ...(effectiveMarginLeftPx === undefined
                          ? {}
                          : { marginLeftPx: effectiveMarginLeftPx }),
                        rows: irRows,
                      },
                      report: makeReport(),
                    })
                  );
                  const decoded = tableMatch?.decoded;

                  if (decoded) {
                    let finalTable: Descendant | readonly Descendant[] =
                      decoded;

                    if (
                      mode === 'review' &&
                      !Array.isArray(decoded) &&
                      ElementApi.isElement(decoded) &&
                      decoded.children.length === visibleRows.length
                    ) {
                      const firstRowRev = visibleRows[0]?.revision;
                      const allRowsSameInsert =
                        firstRowRev?.mode === 'insert' &&
                        visibleRows.every(
                          (r) =>
                            r.revision?.mode === 'insert' &&
                            r.revision.id === firstRowRev.id
                        );
                      const toPlateVAlign = (
                        val: 'bottom' | 'center' | 'top' | undefined
                      ): 'bottom' | 'middle' | undefined =>
                        val === 'center'
                          ? 'middle'
                          : val === 'bottom'
                            ? 'bottom'
                            : undefined;
                      const firstRowCells = visibleRows[0]?.cells ?? [];
                      const colRevMap = new Map<string, ActiveWordRevision>();

                      for (const c of firstRowCells) {
                        if (c.revision) {
                          colRevMap.set(
                            `${c.revision.mode}:${c.revision.id}`,
                            c.revision
                          );
                        }
                      }
                      const hasConflictingColumnRevisions = colRevMap.size > 1;

                      if (hasConflictingColumnRevisions) {
                        diagnostics.push(
                          docxLossyContent({
                            feature: 'table-column-revision',
                            message:
                              'A Word table with multiple pending column revisions cannot be represented as one grid change and was flattened.',
                            part,
                          })
                        );
                      }
                      const markedChildren = decoded.children.map(
                        (rowChild, idx) => {
                          const visibleRow = visibleRows[idx];
                          let markedRow: Descendant = rowChild;

                          if (
                            visibleRow &&
                            ElementApi.isElement(markedRow) &&
                            markedRow.children.length ===
                              visibleRow.cells.length
                          ) {
                            const hasCellRevs = visibleRow.cells.some(
                              (c) =>
                                c.revision !== undefined ||
                                c.propertyRevision !== undefined
                            );

                            if (hasCellRevs) {
                              markedRow = {
                                ...markedRow,
                                children: markedRow.children.flatMap(
                                  (cellChild, cellIdx) => {
                                    const visibleCell =
                                      visibleRow.cells[cellIdx];

                                    if (
                                      hasConflictingColumnRevisions &&
                                      visibleCell?.revision?.mode === 'delete'
                                    ) {
                                      return [];
                                    }
                                    let markedCell: Descendant = cellChild;

                                    if (
                                      visibleCell?.propertyRevision &&
                                      ElementApi.isElement(markedCell)
                                    ) {
                                      const cellRec = markedCell as Record<
                                        string,
                                        unknown
                                      >;
                                      const prevProp =
                                        visibleCell.propertyRevision;
                                      const prevBg =
                                        prevProp.previousBackgroundColor?.trim() ||
                                        undefined;
                                      const prevBorders = fromDocxCellBorders(
                                        prevProp.previousBorders
                                      );
                                      const prevVAlign = toPlateVAlign(
                                        prevProp.previousVerticalAlign
                                      );
                                      const oldCellProps: Record<
                                        string,
                                        unknown
                                      > = {
                                        ...(prevBg
                                          ? { backgroundColor: prevBg }
                                          : {}),
                                        ...(prevBorders
                                          ? { borders: prevBorders }
                                          : {}),
                                        ...(prevVAlign
                                          ? { verticalAlign: prevVAlign }
                                          : {}),
                                      };
                                      const newCellProps: Record<
                                        string,
                                        unknown
                                      > = {
                                        ...(cellRec.backgroundColor !==
                                        undefined
                                          ? {
                                              backgroundColor:
                                                cellRec.backgroundColor,
                                            }
                                          : {}),
                                        ...(cellRec.borders !== undefined
                                          ? { borders: cellRec.borders }
                                          : {}),
                                        ...(cellRec.verticalAlign !== undefined
                                          ? {
                                              verticalAlign:
                                                cellRec.verticalAlign,
                                            }
                                          : {}),
                                      };
                                      const cellFmtTags = buildFormatTags(
                                        prevProp.id,
                                        oldCellProps,
                                        newCellProps
                                      );

                                      if (cellFmtTags.length > 0) {
                                        markedCell = mergeAuthoredMarks(
                                          markedCell,
                                          cellFmtTags
                                        );
                                      }
                                    }

                                    const cellRev =
                                      hasConflictingColumnRevisions
                                        ? undefined
                                        : visibleCell?.revision;

                                    return [
                                      cellRev
                                        ? addAuthoredMarksDeep(
                                            markedCell,
                                            toAuthoredMarks([cellRev])
                                          )
                                        : markedCell,
                                    ];
                                  }
                                ),
                              };
                            }
                          }
                          if (
                            visibleRow?.propertyRevision &&
                            ElementApi.isElement(markedRow)
                          ) {
                            const rowRec = markedRow as Record<string, unknown>;
                            const prevH =
                              visibleRow.propertyRevision.previousMinHeightPx;
                            const rowFmtTags = buildFormatTags(
                              visibleRow.propertyRevision.id,
                              prevH !== undefined && prevH > 0
                                ? { height: prevH }
                                : {},
                              rowRec.height !== undefined
                                ? { height: rowRec.height }
                                : {}
                            );

                            if (rowFmtTags.length > 0) {
                              markedRow = mergeAuthoredMarks(
                                markedRow,
                                rowFmtTags
                              );
                            }
                          }
                          const rowRev = visibleRow?.revision;

                          return rowRev
                            ? addAuthoredMarksDeep(
                                markedRow,
                                toAuthoredMarks([rowRev])
                              )
                            : markedRow;
                        }
                      );
                      let tableWithRows: Descendant = {
                        ...decoded,
                        ...(hasConflictingColumnRevisions &&
                        visibleColumnWidthsPx &&
                        visibleColumnWidthsPx.length === firstRowCells.length &&
                        'columnWidths' in decoded
                          ? {
                              columnWidths: visibleColumnWidthsPx.filter(
                                (_w, idx) =>
                                  firstRowCells[idx]?.revision?.mode !==
                                  'delete'
                              ),
                            }
                          : {}),
                        children: markedChildren,
                      };

                      // Align table.columnWidths with proposed widths and record accepted widths
                      // as a format mark when a single column insertion/deletion is present.
                      if (
                        colRevMap.size === 1 &&
                        visibleColumnWidthsPx &&
                        visibleColumnWidthsPx.length === firstRowCells.length &&
                        'columnWidths' in tableWithRows
                      ) {
                        const [onlyColRev] = colRevMap.values();
                        const proposedWidths = visibleColumnWidthsPx.filter(
                          (_w, idx) =>
                            firstRowCells[idx]?.revision?.mode !== 'delete'
                        );
                        const acceptedWidths = visibleColumnWidthsPx.filter(
                          (_w, idx) =>
                            firstRowCells[idx]?.revision?.mode !== 'insert'
                        );
                        const colMark = toAuthoredMarks([onlyColRev])[0];

                        if (
                          colMark &&
                          proposedWidths.length > 0 &&
                          acceptedWidths.length > 0 &&
                          JSON.stringify(proposedWidths) !==
                            JSON.stringify(acceptedWidths)
                        ) {
                          tableWithRows = mergeAuthoredMarks(
                            {
                              ...tableWithRows,
                              columnWidths: proposedWidths,
                            },
                            [
                              {
                                at: colMark.at,
                                author: colMark.author,
                                before: acceptedWidths,
                                change: colMark.change,
                                id: `${colMark.change}:columnWidths`,
                                key: 'columnWidths',
                                kind: 'format',
                                write: {
                                  kind: 'set',
                                  value: proposedWidths,
                                },
                              },
                            ]
                          );
                        }
                      }

                      if (tablePropRev && ElementApi.isElement(tableWithRows)) {
                        const tblRec = tableWithRows as Record<string, unknown>;
                        const oldTblProps: Record<string, unknown> = {};
                        const newTblProps: Record<string, unknown> = {};

                        if (tablePropRev.hasMarginLeftChange) {
                          if (
                            tablePropRev.previousMarginLeftPx !== undefined &&
                            tablePropRev.previousMarginLeftPx > 0
                          ) {
                            oldTblProps.marginLeft =
                              tablePropRev.previousMarginLeftPx;
                          }
                          if (tblRec.marginLeft !== undefined) {
                            newTblProps.marginLeft = tblRec.marginLeft;
                          }
                        }
                        if (
                          tablePropRev.hasColumnWidthsChange &&
                          colRevMap.size === 0
                        ) {
                          if (tablePropRev.previousColumnWidthsPx) {
                            oldTblProps.columnWidths = [
                              ...tablePropRev.previousColumnWidthsPx,
                            ];
                          }
                          if (tblRec.columnWidths !== undefined) {
                            newTblProps.columnWidths = tblRec.columnWidths;
                          }
                        }
                        const tblFmtTags = buildFormatTags(
                          tablePropRev.id,
                          oldTblProps,
                          newTblProps
                        );

                        if (tblFmtTags.length > 0) {
                          tableWithRows = mergeAuthoredMarks(
                            tableWithRows,
                            tblFmtTags
                          );
                        }
                      }

                      finalTable = allRowsSameInsert
                        ? mergeAuthoredMarks(
                            tableWithRows,
                            toAuthoredMarks([firstRowRev])
                          )
                        : tableWithRows;
                    }
                    pushDecoded(finalTable, block);
                    continue;
                  }
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'unwrapped',
                    feature: 'table',
                    impact: 'lossy',
                    message:
                      'DOCX table was unwrapped because no table plugin is installed.',
                    part,
                  })
                );
                const unwrapped = visibleRows.flatMap((row) =>
                  row.cells.flatMap((cell) => getCellChildren(cell))
                );

                pushDecoded(unwrapped, block);
                continue;
              }

              if (block.kind === 'blockImage') {
                const match = tryDecodeElement('blockImage', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) => decodeIrBlocks(b),
                    decodeInlines: (i) => decodeIrInlines(i),
                    node: {
                      ...(block.alt ? { alt: block.alt } : {}),
                      ...(block.heightPx === undefined
                        ? {}
                        : { heightPx: block.heightPx }),
                      kind: 'blockImage',
                      ...(block.props ? { props: block.props } : {}),
                      url: block.url,
                      ...(block.widthPx === undefined
                        ? {}
                        : { widthPx: block.widthPx }),
                    },
                    report: makeReport(),
                  })
                );

                if (match) {
                  if (match.decoded) {
                    const pushed = pushDecoded(match.decoded, block);

                    attachVoidBlockComments(
                      pushed,
                      block.commentStarts,
                      block.commentEnds
                    );
                  }
                  continue;
                }
                diagnostics.push(
                  docxResourceOmitted({
                    feature: 'image',
                    impact: 'lossy',
                    message:
                      'DOCX embedded image was omitted because no image plugin is installed.',
                    part,
                  })
                );
                continue;
              }

              if (block.kind === 'codeBlock') {
                const children = decodeWordInlines(block.children);
                const match = decodeNode(
                  {
                    children: [],
                    kind: 'codeBlock',
                    ...(block.props ? { props: block.props } : {}),
                  },
                  { decodeInlines: () => children }
                );

                if (match) {
                  if (match.decoded) {
                    pushDecoded(match.decoded, block);
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'unwrapped',
                    feature: 'code-block',
                    impact: 'lossy',
                    message:
                      'DOCX code block was unwrapped because no code block plugin is installed.',
                    part,
                  })
                );
                pushDecoded({ children, type: defaultBlockType }, block);
                continue;
              }

              if (block.kind === 'toc') {
                const marker: DocxImportBlock[] = [];
                let decodedChildren: Descendant[] | undefined;
                const getTocChildren = () => {
                  if (!decodedChildren) {
                    decodedChildren = decodeWordBlocks(block.children, false);
                  }

                  return decodedChildren;
                };
                const match = tryDecodeElement('toc', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) =>
                      b === marker ? getTocChildren() : decodeIrBlocks(b),
                    decodeInlines: (i) => decodeIrInlines(i),
                    node: {
                      ...(block.captionCategory !== undefined
                        ? { captionCategory: block.captionCategory }
                        : {}),
                      children: marker,
                      kind: 'toc',
                    },
                    report: makeReport(),
                  })
                );

                if (match) {
                  if (match.decoded) {
                    const pushed = pushDecoded(match.decoded, block);
                    const firstLeaf = pushed
                      .map((node) => findFirstTextLeaf(node))
                      .find(Boolean);

                    if (firstLeaf) {
                      flushPendingStartsOnto(firstLeaf);
                      const collectTocComments = (
                        items: readonly WordBlockNode[]
                      ) => {
                        for (const item of items) {
                          if (
                            item.kind === 'paragraph' ||
                            item.kind === 'heading' ||
                            item.kind === 'codeBlock'
                          ) {
                            const walkInlines = (
                              inlines: readonly WordInlineNode[]
                            ) => {
                              for (const inline of inlines) {
                                if (inline.kind === 'commentStart') {
                                  addAnchor(firstLeaf, {
                                    id: inline.id,
                                    kind: 'start',
                                    offset: 0,
                                  });
                                } else if (inline.kind === 'commentEnd') {
                                  addAnchor(firstLeaf, {
                                    id: inline.id,
                                    kind: 'end',
                                    offset: 0,
                                  });
                                } else if (inline.kind === 'link') {
                                  walkInlines(inline.children);
                                }
                              }
                            };

                            walkInlines(item.children);
                          } else if (
                            item.kind === 'blockquote' ||
                            item.kind === 'toc'
                          ) {
                            collectTocComments(item.children);
                          }
                        }
                      };

                      collectTocComments(block.children);
                    }
                  }
                  continue;
                }
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'unwrapped',
                    feature: block.captionCategory
                      ? 'field-instruction'
                      : 'toc',
                    impact: 'lossy',
                    message: block.captionCategory
                      ? `DOCX table of captions ("${block.captionCategory}") was unwrapped because no caption table plugin is installed.`
                      : 'DOCX table of contents was unwrapped because no TOC plugin is installed.',
                    part,
                  })
                );
                pushDecoded(decodeWordBlocks(block.children, false), block);
              }
            }
            flushTopLevelBlockRange();

            return out;
          };

          const decodeIrBlocks = (
            items: readonly DocxImportBlock[]
          ): Descendant[] => {
            const out: Descendant[] = [];

            for (const block of items) {
              const match = decodeNode(block);

              if (match) {
                if (match.decoded) {
                  const list = Array.isArray(match.decoded)
                    ? match.decoded
                    : [match.decoded];
                  const props = 'props' in block ? block.props : undefined;
                  const withProps = props
                    ? list.map((item) =>
                        ElementApi.isElement(item)
                          ? applyBlockProps(item, props)
                          : item
                      )
                    : list;

                  out.push(...withProps);
                }
                continue;
              }
              if (
                block.kind === 'paragraph' ||
                block.kind === 'heading' ||
                block.kind === 'codeBlock'
              ) {
                const children = decodeIrInlines(block.children);
                const fallback: Descendant = {
                  children: children.length > 0 ? children : [{ text: '' }],
                  type: defaultBlockType,
                };

                out.push(
                  block.props
                    ? applyBlockProps(fallback, block.props)
                    : fallback
                );
              } else if (
                block.kind === 'blockquote' ||
                block.kind === 'toc' ||
                block.kind === 'footnoteDefinition'
              ) {
                out.push(...decodeIrBlocks(block.children));
              }
            }

            return out;
          };

          const decodedNodes = decodeWordBlocks(blocks, true);
          const endpoints = new Map<
            string,
            { end?: Point; ref?: Point; start?: Point }
          >();

          const collectEndpoints = (
            items: readonly Descendant[],
            parentPath: Path
          ) => {
            items.forEach((node, index) => {
              const path = [...parentPath, index];
              const anchors = commentAnchorsByNode.get(node);

              if (anchors) {
                for (const anchor of anchors) {
                  const entry = endpoints.get(anchor.id) ?? {};

                  entry[anchor.kind] = { offset: anchor.offset, path };
                  endpoints.set(anchor.id, entry);
                }
              }
              if (ElementApi.isElement(node)) {
                collectEndpoints(node.children, path);
              }
            });
          };

          collectEndpoints(decodedNodes, []);

          return {
            bindingIdsByBlock,
            endpoints,
            nodeRangeByBlock: topLevelRanges,
            nodes: decodedNodes,
          };
        };

        return Object.freeze({
          abortError,
          assertDocument: (document) => editorSchema.assertDocument(document),
          decidesTo: (review, proposed) => {
            const projected = authored
              ? authored.projectDecided(review, 'proposed', compiled)
              : projectAuthoredDocument(review, { projection: 'proposed' });

            return (
              projected.ok &&
              dequal(
                comparable(editorSchema.fitDocument(projected.document)),
                comparable(proposed)
              )
            );
          },
          verifyRestoredReview: (
            review,
            proposed,
            nativeReview,
            nativeRawReview,
            wordRevisionAuthors,
            hasUnbackedPendingMarks,
            hasReviewBindings,
            resolveAuthorName
          ) =>
            verifyRestoredReviewDocument(
              {
                authored,
                compiled,
                defaultBlockType,
                droppedDocxPropertyKeys,
                editorSchema,
                elementDecoders,
                generated,
                readFormatContext,
              },
              review,
              proposed,
              nativeReview,
              nativeRawReview,
              wordRevisionAuthors,
              hasUnbackedPendingMarks,
              hasReviewBindings,
              resolveAuthorName
            ),
          decodeFootnoteDefinition: (
            ref,
            children,
            diagnostics,
            droppedProperties,
            part
          ) => {
            const decoders = elementDecoders.get('footnoteDefinition');
            const fallbackChildren = rootValue(children, defaultBlockType);

            if (!decoders || decoders.length === 0) {
              return [
                { children: fallbackChildren, ref, type: 'footnoteDefinition' },
              ];
            }
            const { makeReport } = createDocxFormatReporter(
              diagnostics,
              droppedProperties,
              part
            );
            const match = tryDecodeElement('footnoteDefinition', (decoder) =>
              decoder.decode({
                ...readFormatContext(decoder.owner),
                decodeBlocks: () => [...fallbackChildren],
                decodeInlines: () => [],
                node: { children: [], kind: 'footnoteDefinition', ref },
                report: makeReport(),
              })
            );

            if (!match?.decoded) return [];

            return Array.isArray(match.decoded)
              ? match.decoded
              : [match.decoded];
          },
          decodeStory,
          defaultBlockType,
          fitReportedDocument: (document, endpoints, forceMintIds) => {
            const coalesced = coalesceAdjacentTextWithPoints(
              document.children,
              endpoints
            );
            const internalSchema = editorSchema as InternalEditorSchemaApi;
            const inputDoc: EditorDocumentValue = deriveDocumentValue(
              document,
              {
                children: coalesced.nodes,
              }
            );
            const commentRanges = new Map<string, Range>();

            if (coalesced.ranges.length > 0) {
              const fitted = internalSchema.fitDocumentAndMapPositions(
                inputDoc,
                {
                  elementIds: 'mint',
                  forceMintIds,
                  ranges: coalesced.ranges.map(([, range]) => range),
                  report: true,
                }
              );

              coalesced.ranges.forEach(([id], index) => {
                const mapped = fitted.ranges[index];

                if (mapped) commentRanges.set(id, mapped);
              });

              return Object.freeze({
                commentRanges,
                document: fitted.document as EditorDocumentValue<V>,
                repairs: Object.freeze(
                  (fitted.repairs ?? []).map(repairDiagnostic)
                ),
              });
            }

            const report = internalSchema.fitDocumentWithReport(inputDoc, {
              elementIds: 'mint',
              forceMintIds,
            });

            return Object.freeze({
              commentRanges,
              document: report.document as EditorDocumentValue<V>,
              repairs: Object.freeze(report.repairs.map(repairDiagnostic)),
            });
          },
          hasAuthored: Boolean(authored),
          hasFootnotes:
            elementDecoders.has('footnoteReference') &&
            elementDecoders.has('footnoteDefinition'),
          hasMention: elementDecoders.has('mention'),
          hasPageLayout,
          hasTable: elementDecoders.has('table'),
          hasToc: elementDecoders.has('toc'),
          hasWordField: elementDecoders.has('wordField'),
          repairDocument: <D extends EditorDocumentValue>(
            document: D,
            commentRanges?: ReadonlyMap<string, Range>
          ) => {
            if (!authored) {
              return Object.freeze({
                commentRanges: commentRanges ?? new Map<string, Range>(),
                document,
              });
            }
            const repaired = authored.repairWithChange(document, compiled, {
              elementIds: 'mint',
            });
            const nextRanges = new Map<string, Range>();

            if (commentRanges && commentRanges.size > 0) {
              if (repaired.change.empty) {
                commentRanges.forEach((range, id) => nextRanges.set(id, range));
              } else {
                const internalSchema = editorSchema as InternalEditorSchemaApi;

                commentRanges.forEach((range, id) => {
                  const mapped = mapDetachedSelectionThroughChange(
                    internalSchema,
                    SelectionApi.text(range),
                    repaired.change,
                    document,
                    repaired.document,
                    SelectionApi.root(range) ?? 'main',
                    { association: 'backward', preferPositionMapping: true }
                  );

                  if (mapped && SelectionApi.isText(mapped)) {
                    nextRanges.set(id, {
                      anchor: mapped.anchor,
                      focus: mapped.focus,
                    });
                  }
                });
              }
            }

            return Object.freeze({
              commentRanges: nextRanges,
              document: repaired.document,
            });
          },
          schemaIdentity: editorSchema.identity(),
        });
      })
  );
};

const failed = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxImportFailure =>
  Object.freeze({
    diagnostics: assertErrorFirstDiagnostics('DOCX', [
      diagnostic,
      ...diagnostics,
    ]),
    ok: false,
  });

/**
 * Vision law (`docs/vision/plate.md`): dropped properties warn under every
 * policy; exclusive-mark schema fitting (`resolve-exclusive-property`) drops a
 * property, so it warns without failing strict import.
 */
const isVisibleLoss = (diagnostic: DocxDiagnostic) =>
  diagnostic.code === 'lossy-content' ||
  (diagnostic.code === 'schema-repair' &&
    diagnostic.impact === 'lossy' &&
    diagnostic.repair !== 'resolve-exclusive-property') ||
  (diagnostic.code === 'resource-omitted' && diagnostic.impact === 'lossy') ||
  (diagnostic.code === 'unsupported-content' && diagnostic.impact === 'lossy');

const applyLossPolicy = (
  diagnostics: readonly DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): readonly DocxDiagnostic[] =>
  Object.freeze(
    diagnostics.map((diagnostic) =>
      lossPolicy === 'reject' &&
      diagnostic.severity === 'warning' &&
      isVisibleLoss(diagnostic)
        ? (Object.freeze({
            ...diagnostic,
            severity: 'error' as const,
          }) as DocxDiagnostic)
        : diagnostic
    )
  );

const failureFromDiagnostics = (
  diagnostics: readonly DocxDiagnostic[]
): DocxImportFailure | null => {
  const partitioned = partitionErrorFirstDiagnostics(diagnostics);

  return partitioned
    ? Object.freeze({ diagnostics: partitioned, ok: false })
    : null;
};

const decodeFailure = (part: string, cause?: unknown): DocxErrorDiagnostic => {
  const detail =
    cause instanceof EditorSchemaValidationError
      ? (
          (
            cause as unknown as {
              diagnostics?: ReadonlyArray<{ message?: string }>;
            }
          ).diagnostics?.[0]?.message ?? cause.message
        ).trim()
      : '';

  return Object.freeze({
    code: 'decode-failed',
    message: detail
      ? `DOCX content could not be decoded by the installed editor schema: ${detail}`
      : 'DOCX content could not be decoded by the installed editor schema.',
    part,
    severity: 'error',
  });
};

const rootValue = (
  nodes: readonly Descendant[],
  defaultBlockType: string
): Value =>
  (nodes.length > 0
    ? nodes
    : [{ children: [{ text: '' }], type: defaultBlockType }]) as Value;

type BoundedDocxImportOutcome<V extends Value> =
  | DocxImportFailure
  | (DocxImportSuccess<false, V> & Readonly<{ envelope?: DocxSourceEnvelope }>);

const DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES = 1_048_576;

const importBoundedDocx = async <V extends Value>(
  target: DocxImportTarget<V>,
  pkg: BoundedDocxPackage,
  limits: DocxImportLimits,
  lossPolicy: 'allow' | 'reject',
  retainSource: boolean,
  resolveAuthorName: (userId: string) => string,
  blobs?: DocxBlobSink,
  blobInlineThresholdBytes?: number,
  signal?: AbortSignal
): Promise<BoundedDocxImportOutcome<V>> => {
  const parts = resolveDocxPackageParts(pkg.entries, pkg.mainDocumentPart);
  const { mainDocumentPart } = parts;

  if (!pkg.entries.has(mainDocumentPart)) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX is missing ${mainDocumentPart}.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }

  const mainDoc = parseOptionalXml(pkg.entries, mainDocumentPart);

  if (!mainDoc) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX contains malformed XML in ${mainDocumentPart}.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }
  const body = xmlFindChild(mainDoc.root, 'body');

  if (!body) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX ${mainDocumentPart} is missing a body element.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }

  const stylesDoc = parseOptionalXml(pkg.entries, parts.stylesPart);
  const numberingDoc = parseOptionalXml(pkg.entries, parts.numberingPart);
  const styleIndex = createWordStyleIndex(stylesDoc);
  const diagnostics: DocxDiagnostic[] = [];

  // OPC relationship-resolved header, footer, footnote, and endnote checks.
  const inspectStoryParts = (
    partNames: readonly string[],
    feature: 'footer' | 'header',
    decodedParts?: ReadonlySet<string>
  ) => {
    const nonEmpty = partNames.find((name) => {
      if (decodedParts?.has(name)) return false;
      if (!pkg.xmlRoots.has(name)) return true;
      const doc = parseOptionalXml(pkg.entries, name);

      if (!doc) return true;

      return !isEmptyXmlStory(doc.root, styleIndex.mayParagraphDraw);
    });

    if (!nonEmpty) return;
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature,
      impact: 'lossy',
      message: `DOCX ${feature} content is not mapped into the main document.`,
      part: nonEmpty,
      severity: 'warning',
      ...(pkg.xmlRoots.get(nonEmpty)
        ? { sourceLocation: pkg.xmlRoots.get(nonEmpty) }
        : {}),
    });
  };

  if (!target.hasPageLayout) {
    inspectStoryParts(parts.headerParts, 'header');
    inspectStoryParts(parts.footerParts, 'footer');
    let bodySectionCount = 0;

    for (const child of xmlChildElements(body)) {
      if (isWordElement(child, 'sectPr')) {
        bodySectionCount += 1;
      } else if (isWordElement(child, 'p')) {
        const pPr = xmlFindChild(child, 'pPr');

        if (pPr && xmlFindChild(pPr, 'sectPr')) bodySectionCount += 1;
      }
    }
    if (bodySectionCount > 1) {
      diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'section-layout',
          impact: 'lossy',
          message:
            'DOCX multi-section page layout requires BasePaginationPlugin or PaginationPlugin.',
          part: mainDocumentPart,
        })
      );
    }
  }

  const footnotesDoc = parseOptionalXml(pkg.entries, parts.footnotesPart);
  const footnoteNotes =
    footnotesDoc && target.hasFootnotes
      ? findXmlNoteElements(footnotesDoc, 'footnote')
      : [];
  const footnoteIdSet =
    footnoteNotes.length > 0
      ? new Set(footnoteNotes.map((n) => n.id))
      : undefined;

  const reportedMissingFootnotePart = Boolean(
    parts.footnotesPart &&
    !target.hasFootnotes &&
    (!footnotesDoc ||
      xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingFootnotePart && parts.footnotesPart) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'footnote',
      impact: 'lossy',
      message: 'DOCX footnote content is not mapped into the main document.',
      part: parts.footnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.footnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
        : {}),
    });
  }

  const endnotesDoc = parseOptionalXml(pkg.entries, parts.endnotesPart);
  const reportedMissingEndnotePart = Boolean(
    parts.endnotesPart &&
    (!endnotesDoc ||
      xmlPartHoldsNotes(endnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingEndnotePart && parts.endnotesPart) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'endnote',
      impact: 'lossy',
      message: 'DOCX endnote content is not mapped into the main document.',
      part: parts.endnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.endnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.endnotesPart) }
        : {}),
    });
  }

  throwIfDocxAborted(signal, target.abortError);

  const review = verifyReviewBindings(
    pkg.entries,
    mainDocumentPart,
    mainDoc,
    numberingDoc,
    stylesDoc,
    parts.customXmlParts,
    diagnostics
  );
  const comments = readCommentRecords(
    pkg.entries,
    parts.commentsPart,
    parts.commentsExtendedPart,
    parts.commentsIdsPart,
    parts.commentsExtensiblePart,
    parts.peoplePart,
    limits
  );

  const mainNumbering = readDocxNumbering(mainDoc, {
    numbering: numberingDoc,
    styles: stylesDoc,
  });
  const contentTypesRaw = pkg.entries.get('[Content_Types].xml');
  const contentTypes = contentTypesRaw
    ? (() => {
        try {
          return readContentTypes(contentTypesRaw);
        } catch {
          return undefined;
        }
      })()
    : undefined;
  const offloadNonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const imageBudget = createDocxImportImageBudget(
    blobs
      ? {
          inlineThresholdBytes: blobInlineThresholdBytes ?? 0,
          inlineTotalBytes: 0,
          maxInlineTotalBytes: DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES,
          nonce: offloadNonce,
          offloadedParts: new Map(),
        }
      : undefined
  );
  const revisionBudget = { count: 0, limitHit: false };
  const numberingResolver = createDocxNumberingResolver({
    numbering: numberingDoc,
    styles: stylesDoc,
  });
  const mainHyperlinks = readPartHyperlinks(pkg.entries, mainDocumentPart);
  const mainImages = readPartImages(pkg.entries, mainDocumentPart);
  const mainStory = readWordStory(body, {
    allowImages: true,
    ...(review ? { bindingBookmarks: review.bindingBookmarks } : {}),
    ...(contentTypes ? { contentTypes } : {}),
    entries: pkg.entries,
    ...(footnoteIdSet ? { footnoteIds: footnoteIdSet } : {}),
    hyperlinks: mainHyperlinks,
    imageBudget,
    images: mainImages,
    limits,
    numbering: mainNumbering,
    part: mainDocumentPart,
    preserveMentions: target.hasMention,
    preserveTableStyles: target.hasTable,
    preserveToc: target.hasToc,
    preserveWordFields: target.hasWordField,
    resolveListItem: numberingResolver.forProperties,
    revisionBudget,
    rootDocument: mainDoc.root,
    styles: styleIndex,
    suppressMissingEndnoteRefDiagnostic: reportedMissingEndnotePart,
    suppressMissingFootnoteRefDiagnostic: reportedMissingFootnotePart,
  });

  const consumedInventoryByPart = new Map<string, Set<number>>([
    [mainDocumentPart, new Set(mainStory.consumedInventoryStarts)],
  ]);

  diagnostics.push(...mainStory.diagnostics);

  const mainLimitError = mainStory.diagnostics.find(
    (diagnostic): diagnostic is DocxErrorDiagnostic =>
      diagnostic.severity === 'error'
  );

  if (mainLimitError) {
    return failed(
      mainLimitError,
      diagnostics.filter((diagnostic) => diagnostic !== mainLimitError)
    );
  }

  const droppedMain = new Map<string, { count: number; message: string }>();

  for (const [feature, count] of mainStory.droppedProperties) {
    droppedMain.set(feature, {
      count,
      message: `DOCX ${feature} formatting was omitted.`,
    });
  }

  const revisionIds = new Set(mainStory.revisions.map((r) => r.id));
  const decodedProposed = target.decodeStory(mainStory.blocks, {
    consumedInventoryStarts: consumedInventoryByPart.get(mainDocumentPart),
    diagnostics,
    droppedProperties: droppedMain,
    mode: 'proposed',
    part: mainDocumentPart,
    revisions: mainStory.revisions,
    selectedRevisionIds: revisionIds,
  });

  // Append decoded footnote definitions referenced by the main document when footnote plugins are installed.
  const footnoteDefNodes: Descendant[] = [];

  if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    mainStory.referencedFootnotes.size > 0
  ) {
    const footnoteHyperlinks = readPartHyperlinks(
      pkg.entries,
      parts.footnotesPart
    );
    const footnoteNumbering = readDocxNumbering(footnotesDoc, {
      numbering: numberingDoc,
      styles: stylesDoc,
    });

    for (const note of footnoteNotes) {
      if (!mainStory.referencedFootnotes.has(note.id)) continue;
      const noteStory = readWordStory(note.element, {
        hyperlinks: footnoteHyperlinks,
        limits,
        numbering: footnoteNumbering,
        part: parts.footnotesPart,
        preserveMentions: target.hasMention,
        preserveWordFields: target.hasWordField,
        resolveListItem: numberingResolver.forProperties,
        revisionBudget,
        styles: styleIndex,
      });

      if (noteStory.consumedInventoryStarts.size > 0) {
        let consumed = consumedInventoryByPart.get(parts.footnotesPart);

        if (!consumed) {
          consumed = new Set();
          consumedInventoryByPart.set(parts.footnotesPart, consumed);
        }
        for (const start of noteStory.consumedInventoryStarts) {
          consumed.add(start);
        }
      }

      const noteLimitError = noteStory.diagnostics.find(
        (diagnostic): diagnostic is DocxErrorDiagnostic =>
          diagnostic.severity === 'error'
      );

      if (noteLimitError) {
        return failed(
          noteLimitError,
          [...diagnostics, ...noteStory.diagnostics].filter(
            (diagnostic) => diagnostic !== noteLimitError
          )
        );
      }

      diagnostics.push(...noteStory.diagnostics);
      if (noteStory.revisions.length > 0) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'Tracked revisions inside DOCX footnotes were flattened into proposed text.',
            part: parts.footnotesPart,
          })
        );
      }
      const noteDropped = new Map<string, { count: number; message: string }>();

      for (const [feature, count] of noteStory.droppedProperties) {
        noteDropped.set(feature, {
          count,
          message: `DOCX ${feature} formatting was omitted.`,
        });
      }
      let noteConsumed = consumedInventoryByPart.get(parts.footnotesPart);

      if (!noteConsumed) {
        noteConsumed = new Set();
        consumedInventoryByPart.set(parts.footnotesPart, noteConsumed);
      }
      const noteDecoded = target.decodeStory(noteStory.blocks, {
        consumedInventoryStarts: noteConsumed,
        diagnostics,
        droppedProperties: noteDropped,
        mode: 'proposed',
        part: parts.footnotesPart,
        revisions: noteStory.revisions,
        selectedRevisionIds: new Set(noteStory.revisions.map((r) => r.id)),
      });

      footnoteDefNodes.push(
        ...target.decodeFootnoteDefinition(
          note.id,
          noteDecoded.nodes,
          diagnostics,
          noteDropped,
          parts.footnotesPart
        )
      );

      for (const [feature, { count, message }] of noteDropped) {
        diagnostics.push(
          docxPropertyDropped({
            count,
            feature,
            message,
            part: parts.footnotesPart,
          })
        );
      }
    }

    const unreferencedNotes = footnoteNotes.filter(
      (note) => !mainStory.referencedFootnotes.has(note.id)
    );

    if (
      unreferencedNotes.some(
        (note) => !isEmptyXmlStory(note.element, styleIndex.mayParagraphDraw)
      )
    ) {
      diagnostics.push({
        action: 'dropped',
        code: 'unsupported-content',
        feature: 'footnote',
        impact: 'lossy',
        message: 'DOCX footnote content is not mapped into the main document.',
        part: parts.footnotesPart,
        severity: 'warning',
        ...(pkg.xmlRoots.get(parts.footnotesPart)
          ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
          : {}),
      });
    }
  } else if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw)
  ) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'footnote',
      impact: 'lossy',
      message: 'DOCX footnote content is not mapped into the main document.',
      part: parts.footnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.footnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
        : {}),
    });
  }

  for (const [feature, { count, message }] of droppedMain) {
    diagnostics.push(
      docxPropertyDropped({
        count,
        feature,
        message,
        part: mainDocumentPart,
      })
    );
  }

  const proposedNodes: readonly Descendant[] = [
    ...decodedProposed.nodes,
    ...footnoteDefNodes,
  ];
  let proposed: EditorDocumentValue<V>;
  let repairs: readonly DocxSchemaRepairDiagnostic[];
  let resultCommentRanges: ReadonlyMap<string, Range>;

  try {
    const fittedProposed = target.fitReportedDocument(
      { children: rootValue(proposedNodes, target.defaultBlockType) },
      decodedProposed.endpoints,
      retainSource
    );

    ({
      commentRanges: resultCommentRanges,
      document: proposed,
      repairs,
    } = fittedProposed);
  } catch (error) {
    return failed(decodeFailure(mainDocumentPart, error), diagnostics);
  }

  let resultDocument = proposed;
  let reviewPartRestored = false;
  let activeBodySpans = mapBodySpansThroughDecoded(
    mainStory.bodySpans,
    decodedProposed.nodeRangeByBlock
  );
  let activeBodyNodeCount = decodedProposed.nodes.length;

  if (mainStory.revisions.length > 0 || review) {
    const reviewDropped = new Map<string, { count: number; message: string }>();
    const reviewDecodeDiagnostics: DocxDiagnostic[] = [];
    const decodedReview = target.decodeStory(mainStory.blocks, {
      diagnostics: reviewDecodeDiagnostics,
      droppedProperties: reviewDropped,
      mode: 'review',
      part: mainDocumentPart,
      revisions: mainStory.revisions,
      selectedRevisionIds: revisionIds,
    });
    for (const diag of reviewDecodeDiagnostics) {
      if (
        diag.code === 'lossy-content' &&
        diag.feature === 'table-column-revision'
      ) {
        diagnostics.push(diag);
      }
    }
    const reviewNodesAll: readonly Descendant[] = [
      ...decodedReview.nodes,
      ...footnoteDefNodes,
    ];
    const reviewBodySpans = mapBodySpansThroughDecoded(
      mainStory.bodySpans,
      decodedReview.nodeRangeByBlock
    );

    try {
      const native = target.fitReportedDocument(
        { children: rootValue(reviewNodesAll, target.defaultBlockType) },
        decodedReview.endpoints,
        retainSource
      );
      const nativeRepaired = target.repairDocument(
        native.document,
        native.commentRanges
      );

      if (!target.decidesTo(nativeRepaired.document, proposed)) {
        throw new Error('Tracked revisions do not decide to the document.');
      }
      resultDocument = nativeRepaired.document;
      resultCommentRanges = nativeRepaired.commentRanges;
      activeBodySpans = reviewBodySpans;
      activeBodyNodeCount = decodedReview.nodes.length;
      ({ repairs } = native);

      if (
        review &&
        (review.bindings.size > 0 || review.records !== undefined)
      ) {
        try {
          const substituted = substituteReviewBindings(
            decodedReview,
            review,
            mainDocumentPart,
            diagnostics,
            reviewBodySpans
          );
          const fitted = target.fitReportedDocument(
            {
              children: rootValue(
                [...substituted.nodes, ...footnoteDefNodes],
                target.defaultBlockType
              ),
              ...(review.records === undefined
                ? {}
                : { records: review.records }),
            },
            substituted.endpoints,
            retainSource
          );
          const restoredRepaired = target.repairDocument(
            fitted.document,
            fitted.commentRanges
          );

          if (
            !target.verifyRestoredReview(
              restoredRepaired.document,
              proposed,
              nativeRepaired.document,
              native.document,
              new Set(mainStory.revisions.map((rev) => rev.authorId)),
              substituted.hasUnbackedPendingMarks,
              review.bindings.size > 0,
              resolveAuthorName
            )
          ) {
            diagnostics.push(
              reviewLoss(
                'The DOCX review part did not match the visible Word document, so tracked revisions were read from Word markup instead.',
                mainDocumentPart
              )
            );
          } else {
            resultDocument = restoredRepaired.document;
            reviewPartRestored = true;
            resultCommentRanges = restoredRepaired.commentRanges;
            activeBodySpans = substituted.spans;
            activeBodyNodeCount = substituted.nodes.length;
            ({ repairs } = fitted);
          }
        } catch {
          diagnostics.push(
            reviewLoss(
              'The DOCX review part could not be restored, so tracked revisions were read from Word markup instead.',
              mainDocumentPart
            )
          );
        }
      }
    } catch {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'Tracked revisions were flattened into the proposed document.',
          part: mainDocumentPart,
        })
      );
    }
  }

  const reportedRepairs = new Set<string>();

  for (const repair of repairs) {
    const key = JSON.stringify([
      repair.repair,
      repair.owner,
      repair.inputs,
      repair.outputs,
    ]);

    if (reportedRepairs.has(key)) continue;
    reportedRepairs.add(key);
    diagnostics.push(repair);
  }

  // Decode multi-section page layout (`w:sectPr`) and editable header/footer stories
  // into `layout.page` + named `roots` when `BasePaginationPlugin` / `PaginationPlugin` is installed.
  const decodedHeaderFooterParts = new Set<string>();
  let importedPageChrome: DocxImportPageChrome | undefined;

  if (target.hasPageLayout) {
    const mainRelTargetById = new Map<string, string>();

    try {
      for (const rel of readRelationships(pkg.entries, mainDocumentPart)) {
        if (!rel.external && rel.targetPart) {
          mainRelTargetById.set(rel.id, rel.targetPart);
        }
      }
    } catch {
      // Ignore malformed rels; unresolved references stay empty.
    }

    const bodyChildren = xmlChildElements(body);
    const parsedSections: ParsedWordSection[] = [];
    const blockEndForXmlIndex = (xmlIdx: number): number => {
      let lastBlockEnd = -1;

      for (const span of activeBodySpans) {
        if (span.xmlStart <= xmlIdx && span.blockEnd > span.blockStart) {
          lastBlockEnd = Math.max(lastBlockEnd, span.blockEnd - 1);
        }
      }

      return lastBlockEnd;
    };

    for (let i = 0; i < bodyChildren.length; i += 1) {
      const child = bodyChildren[i];

      if (!child) continue;
      if (isWordElement(child, 'p')) {
        const pPr = xmlFindChild(child, 'pPr');
        const sectPr = pPr ? xmlFindChild(pPr, 'sectPr') : undefined;

        if (sectPr) {
          parsedSections.push(
            parseWordSectionProperties(
              sectPr,
              mainRelTargetById,
              blockEndForXmlIndex(i)
            )
          );
        }
      } else if (isWordElement(child, 'sectPr')) {
        parsedSections.push(
          parseWordSectionProperties(child, mainRelTargetById)
        );
      }
    }

    const importedLineNumbers = parsedSections.findLast(
      (section) => section.lineNumbers
    )?.lineNumbers;
    let importedWatermark: PageWatermarkConfig | undefined;

    for (const section of parsedSections) {
      for (const part of Object.values(section.headerParts)) {
        importedWatermark ??= readWordWatermark(
          parseOptionalXml(pkg.entries, part)
        );
      }
    }
    if (importedLineNumbers || importedWatermark) {
      importedPageChrome = Object.freeze({
        ...(importedLineNumbers ? { lineNumbers: importedLineNumbers } : {}),
        ...(importedWatermark ? { watermark: importedWatermark } : {}),
      });
    }

    const importedStoryRoots: Record<string, Value> = {};
    const rootByPart = new Map<string, string>();
    const storyCommentRanges = new Map<string, Range>();

    let anyStoryHadRevisions = false;
    const decodeHeaderFooterPart = (
      partName: string,
      kind: 'footer' | 'header',
      sectionIndex: number,
      slot: 'default' | 'even' | 'first'
    ) => {
      if (rootByPart.has(partName)) return;
      const storyDoc = parseOptionalXml(pkg.entries, partName);

      if (!storyDoc) return;
      if (isEmptyXmlStory(storyDoc.root, styleIndex.mayParagraphDraw)) {
        decodedHeaderFooterParts.add(partName);

        return;
      }
      const storyHyperlinks = readPartHyperlinks(pkg.entries, partName);
      const storyImages = readPartImages(pkg.entries, partName);
      const storyNumbering = readDocxNumbering(storyDoc, {
        numbering: numberingDoc,
        styles: stylesDoc,
      });
      const story = readWordStory(storyDoc.root, {
        allowImages: true,
        ...(contentTypes ? { contentTypes } : {}),
        entries: pkg.entries,
        hyperlinks: storyHyperlinks,
        imageBudget,
        images: storyImages,
        limits,
        numbering: storyNumbering,
        part: partName,
        preserveMentions: target.hasMention,
        preserveTableStyles: target.hasTable,
        preserveWordFields: target.hasWordField,
        resolveListItem: numberingResolver.forProperties,
        revisionBudget,
        styles: styleIndex,
      });

      if (story.consumedInventoryStarts.size > 0) {
        let consumed = consumedInventoryByPart.get(partName);

        if (!consumed) {
          consumed = new Set();
          consumedInventoryByPart.set(partName, consumed);
        }
        for (const start of story.consumedInventoryStarts) {
          consumed.add(start);
        }
      }
      diagnostics.push(...story.diagnostics);
      const droppedStory = new Map<
        string,
        { count: number; message: string }
      >();

      for (const [feature, count] of story.droppedProperties) {
        droppedStory.set(feature, {
          count,
          message: `DOCX ${feature} formatting was omitted.`,
        });
      }
      const useReviewMode = Boolean(
        story.revisions.length > 0 && target.hasAuthored
      );
      if (story.revisions.length > 0 && !target.hasAuthored) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'DOCX tracked revisions in headers or footers require AuthoredPlugin and were flattened.',
            part: partName,
          })
        );
      }
      if (useReviewMode) anyStoryHadRevisions = true;
      let storyConsumed = consumedInventoryByPart.get(partName);

      if (!storyConsumed) {
        storyConsumed = new Set();
        consumedInventoryByPart.set(partName, storyConsumed);
      }
      const decodedStory = target.decodeStory(story.blocks, {
        consumedInventoryStarts: storyConsumed,
        diagnostics,
        droppedProperties: droppedStory,
        mode: useReviewMode ? 'review' : 'proposed',
        part: partName,
        revisions: story.revisions,
        selectedRevisionIds: new Set(story.revisions.map((r) => r.id)),
      });

      for (const [feature, { count, message }] of droppedStory) {
        diagnostics.push(
          docxPropertyDropped({
            count,
            feature,
            message,
            part: partName,
          })
        );
      }

      const fittedStory = target.fitReportedDocument(
        {
          children: rootValue(decodedStory.nodes, target.defaultBlockType),
        },
        decodedStory.endpoints,
        retainSource
      );

      diagnostics.push(...fittedStory.repairs);
      const rootKey = `${kind}:s${sectionIndex}:${slot}`;

      importedStoryRoots[rootKey] = fittedStory.document.children;
      rootByPart.set(partName, rootKey);
      decodedHeaderFooterParts.add(partName);
      fittedStory.commentRanges.forEach((range, commentId) => {
        storyCommentRanges.set(commentId, {
          anchor: { ...range.anchor, root: rootKey },
          focus: { ...range.focus, root: rootKey },
        });
      });
    };

    parsedSections.forEach((section, sectionIndex) => {
      for (const slot of ['default', 'first', 'even'] as const) {
        const hPart = section.headerParts[slot];

        if (hPart) decodeHeaderFooterPart(hPart, 'header', sectionIndex, slot);
        const fPart = section.footerParts[slot];

        if (fPart) decodeHeaderFooterPart(fPart, 'footer', sectionIndex, slot);
      }
    });

    inspectStoryParts(parts.headerParts, 'header', decodedHeaderFooterParts);
    inspectStoryParts(parts.footerParts, 'footer', decodedHeaderFooterParts);

    for (const section of parsedSections) {
      for (const unsupported of section.unsupportedFeatures) {
        diagnostics.push(
          unsupported.lossy
            ? docxUnsupportedContent({
                action: 'dropped',
                feature: unsupported.feature,
                impact: 'lossy',
                message: unsupported.message,
                part: mainDocumentPart,
              })
            : docxPropertyDropped({
                count: 1,
                feature: unsupported.feature,
                message: unsupported.message,
                part: mainDocumentPart,
              })
        );
      }
    }

    let settingsPart: string | undefined;

    try {
      for (const rel of readRelationships(pkg.entries, mainDocumentPart)) {
        if (
          !rel.external &&
          rel.targetPart &&
          rel.type.toLowerCase().endsWith('/settings')
        ) {
          settingsPart = rel.targetPart;
          break;
        }
      }
    } catch {
      // Ignore malformed rels.
    }
    const settingsDoc = parseOptionalXml(
      pkg.entries,
      settingsPart ?? 'word/settings.xml'
    );
    const evenAndOddEl = settingsDoc
      ? xmlFindChild(settingsDoc.root, 'evenAndOddHeaders')
      : undefined;
    const evenAndOddVal = evenAndOddEl
      ? wordAttr(evenAndOddEl, 'val')?.toLowerCase()
      : undefined;
    const evenAndOddHeaders =
      evenAndOddEl !== undefined &&
      evenAndOddVal !== '0' &&
      evenAndOddVal !== 'false' &&
      evenAndOddVal !== 'off';

    const pageSettings = buildPageSettingsFromWordSections(
      parsedSections,
      rootByPart,
      evenAndOddHeaders
    );

    if (pageSettings || Object.keys(importedStoryRoots).length > 0) {
      const nextRoots =
        Object.keys(importedStoryRoots).length > 0
          ? {
              ...resultDocument.roots,
              ...importedStoryRoots,
            }
          : resultDocument.roots;
      const existingRecords = readAttachedDocumentRecords(resultDocument);
      const nextRecords = pageSettings
        ? {
            ...existingRecords,
            [SHARED_STATE_RECORD_SET]: {
              ...existingRecords?.[SHARED_STATE_RECORD_SET],
              [PAGE_SETTINGS_FIELD_KEY]:
                encodeDocumentPageSettingsRecord(pageSettings),
            },
          }
        : existingRecords;

      resultDocument = deriveDocumentValue(resultDocument, {
        ...(nextRecords ? { records: nextRecords } : {}),
        ...(nextRoots ? { roots: nextRoots } : {}),
      });

      if (storyCommentRanges.size > 0) {
        const mergedRanges = new Map(resultCommentRanges);

        storyCommentRanges.forEach((range, commentId) => {
          if (!mergedRanges.has(commentId)) {
            mergedRanges.set(commentId, range);
          }
        });
        resultCommentRanges = mergedRanges;
      }

      if (anyStoryHadRevisions) {
        const repairedWithStories = target.repairDocument(
          resultDocument,
          resultCommentRanges
        );

        resultDocument = repairedWithStories.document;
        resultCommentRanges = repairedWithStories.commentRanges;
      }
    }
  }

  // Decode comment bodies directly from word/comments.xml via the same story reader.
  const commentBodyById = new Map<string, Value>();

  if (parts.commentsPart && comments.elementsById.size > 0) {
    const commentsDoc = parseOptionalXml(pkg.entries, parts.commentsPart);
    const commentHyperlinks = readPartHyperlinks(
      pkg.entries,
      parts.commentsPart
    );
    const commentNumbering = commentsDoc
      ? readDocxNumbering(commentsDoc, {
          numbering: numberingDoc,
          styles: stylesDoc,
        })
      : new Map();
    const droppedComments = new Map<
      string,
      { count: number; message: string }
    >();

    for (const [id, commentEl] of comments.elementsById) {
      const commentStory = readWordStory(commentEl, {
        hyperlinks: commentHyperlinks,
        limits,
        numbering: commentNumbering,
        part: parts.commentsPart,
        preserveMentions: target.hasMention,
        preserveWordFields: target.hasWordField,
        resolveListItem: numberingResolver.forProperties,
        revisionBudget,
        styles: styleIndex,
      });

      if (commentStory.consumedInventoryStarts.size > 0) {
        let consumed = consumedInventoryByPart.get(parts.commentsPart);

        if (!consumed) {
          consumed = new Set();
          consumedInventoryByPart.set(parts.commentsPart, consumed);
        }
        for (const start of commentStory.consumedInventoryStarts) {
          consumed.add(start);
        }
      }

      diagnostics.push(...commentStory.diagnostics);
      if (commentStory.revisions.length > 0) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'Tracked revisions inside DOCX comments were flattened into proposed text.',
            part: parts.commentsPart,
          })
        );
      }
      const commentLimitError = commentStory.diagnostics.find(
        (diagnostic): diagnostic is DocxErrorDiagnostic =>
          diagnostic.severity === 'error'
      );

      if (commentLimitError) {
        return failed(
          commentLimitError,
          diagnostics.filter((diagnostic) => diagnostic !== commentLimitError)
        );
      }
      for (const [feature, count] of commentStory.droppedProperties) {
        const existing = droppedComments.get(feature);

        droppedComments.set(feature, {
          count: (existing?.count ?? 0) + count,
          message:
            existing?.message ?? `DOCX ${feature} formatting was omitted.`,
        });
      }
      let commentConsumed = consumedInventoryByPart.get(parts.commentsPart);

      if (!commentConsumed) {
        commentConsumed = new Set();
        consumedInventoryByPart.set(parts.commentsPart, commentConsumed);
      }
      const commentDecoded = target.decodeStory(commentStory.blocks, {
        consumedInventoryStarts: commentConsumed,
        diagnostics,
        droppedProperties: droppedComments,
        isCommentsStory: true,
        mode: 'proposed',
        part: parts.commentsPart,
        revisions: commentStory.revisions,
        selectedRevisionIds: new Set(commentStory.revisions.map((r) => r.id)),
      });
      try {
        const fittedComment = target.fitReportedDocument({
          children: rootValue(commentDecoded.nodes, target.defaultBlockType),
        });

        diagnostics.push(...fittedComment.repairs);
        commentBodyById.set(id, fittedComment.document.children);
      } catch (error) {
        return failed(decodeFailure(parts.commentsPart, error), diagnostics);
      }
    }

    for (const [feature, { count, message }] of droppedComments) {
      diagnostics.push(
        docxPropertyDropped({
          count,
          feature,
          message,
          part: parts.commentsPart,
        })
      );
    }
  }

  const expandCollapsedCommentPoint = (point: Point): Range | null => {
    const getNodeAt = (
      path: readonly number[],
      root?: string
    ): Descendant | undefined => {
      let current: readonly Descendant[] =
        root &&
        resultDocument.roots &&
        Object.hasOwn(resultDocument.roots, root)
          ? (resultDocument.roots[root] ?? [])
          : resultDocument.children;
      let node: Descendant | undefined;

      for (const index of path) {
        node = current[index];
        if (!node) return undefined;
        if (ElementApi.isElement(node)) {
          current = node.children;
        }
      }

      return node;
    };
    const snapTextLeaf = (
      path: Path,
      offset: number,
      root?: string
    ): Range | null => {
      const node = getNodeAt(path, root);

      if (!node || !TextApi.isText(node) || node.text.length === 0) {
        return null;
      }
      const { text } = node;
      const clamped = Math.max(0, Math.min(offset, text.length));
      const probe =
        clamped < text.length && /\S/.test(text[clamped])
          ? clamped
          : clamped > 0 && /\S/.test(text[clamped - 1])
            ? clamped - 1
            : -1;

      if (probe >= 0) {
        let start = probe;
        let end = probe + 1;

        while (start > 0 && /\S/.test(text[start - 1])) start -= 1;
        while (end < text.length && /\S/.test(text[end])) end += 1;

        return {
          anchor: { offset: start, path, ...(root ? { root } : {}) },
          focus: { offset: end, path, ...(root ? { root } : {}) },
        };
      }
      const start = clamped < text.length ? clamped : clamped - 1;

      return {
        anchor: { offset: start, path, ...(root ? { root } : {}) },
        focus: { offset: start + 1, path, ...(root ? { root } : {}) },
      };
    };

    const pointRoot = point.root;
    const direct = snapTextLeaf(point.path, point.offset, pointRoot);

    if (direct) return direct;
    if (point.path.length < 2) return null;
    const parentPath = point.path.slice(0, -1);
    const parent = getNodeAt(parentPath, pointRoot);

    if (!parent || !ElementApi.isElement(parent)) return null;
    const startIdx = point.path.at(-1) ?? 0;

    for (let dist = 1; dist < parent.children.length; dist += 1) {
      for (const idx of [startIdx - dist, startIdx + dist]) {
        if (idx < 0 || idx >= parent.children.length) continue;
        const child = parent.children[idx];

        if (TextApi.isText(child) && child.text.length > 0) {
          return snapTextLeaf(
            [...parentPath, idx],
            idx < startIdx ? child.text.length : 0,
            pointRoot
          );
        }
      }
    }

    return null;
  };

  let importedComments = [...comments.metadataById.values()].map((metadata) => {
    const rawRange = resultCommentRanges.get(metadata.id);
    const resolvedRange =
      rawRange && PointApi.compare(rawRange.anchor, rawRange.focus) < 0
        ? rawRange
        : rawRange && PointApi.compare(rawRange.anchor, rawRange.focus) === 0
          ? expandCollapsedCommentPoint(rawRange.anchor)
          : null;
    const commentTarget: Readonly<{ range: Range }> | null = resolvedRange
      ? { range: resolvedRange }
      : null;

    if (!commentTarget) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${metadata.id} has no complete imported range.`,
          part: mainDocumentPart,
          sourceId: metadata.id,
        })
      );
    }

    return Object.freeze({
      ...metadata,
      body:
        commentBodyById.get(metadata.id) ??
        ([
          { children: [{ text: '' }], type: target.defaultBlockType },
        ] as Value),
      target: commentTarget,
    });
  });

  // Reconcile XML inventory entries by exact startCodeUnit against markup consumed by story readers.
  for (const entry of pkg.xmlInventory) {
    if (
      entry.location.part !== mainDocumentPart &&
      !(target.hasFootnotes && entry.location.part === parts.footnotesPart) &&
      entry.location.part !== parts.commentsPart &&
      !decodedHeaderFooterParts.has(entry.location.part)
    ) {
      continue;
    }
    const consumedStarts = consumedInventoryByPart.get(entry.location.part);

    if (
      entry.location.startCodeUnit !== undefined &&
      consumedStarts?.has(entry.location.startCodeUnit)
    ) {
      continue;
    }
    diagnostics.push(
      Object.freeze({
        action: entry.action,
        code: 'unsupported-content' as const,
        feature: entry.feature,
        impact: entry.lossy ? ('lossy' as const) : ('lossless' as const),
        message: `DOCX ${entry.feature} content was ${entry.action}.`,
        part: entry.location.part,
        severity: 'warning' as const,
        sourceLocation: entry.location,
      })
    );
  }

  throwIfDocxAborted(signal, target.abortError);
  const preOffloadPolicyDiagnostics = applyLossPolicy(diagnostics, lossPolicy);
  const preOffloadPolicyFailure = failureFromDiagnostics(
    preOffloadPolicyDiagnostics
  );

  if (preOffloadPolicyFailure) return preOffloadPolicyFailure;

  if (
    blobs &&
    imageBudget.blobOffload &&
    imageBudget.blobOffload.offloadedParts.size > 0
  ) {
    const replacements = new Map<string, string>();

    for (const entry of imageBudget.blobOffload.offloadedParts.values()) {
      throwIfDocxAborted(signal, target.abortError);
      let stored: Readonly<{ uri: string }>;

      try {
        stored = await blobs.put(entry.bytes, { signal });
      } catch (error) {
        throwIfDocxAborted(signal, target.abortError);

        return failed(decodeFailure(mainDocumentPart, error), diagnostics);
      }
      throwIfDocxAborted(signal, target.abortError);
      const uri = typeof stored?.uri === 'string' ? stored.uri : '';

      if (!isCanonicalBlobUri(uri) || !decideUrl('image', uri).ok) {
        return failed(
          decodeFailure(
            mainDocumentPart,
            new Error(
              `DOCX blob sink must return a canonical blob:<sha256> URI; received ${JSON.stringify(uri)}.`
            )
          ),
          diagnostics
        );
      }
      replacements.set(entry.placeholder, uri);
    }

    resultDocument = replacePlaceholderImageUrls(resultDocument, replacements);
    importedComments = replacePlaceholderImageUrls(
      importedComments,
      replacements
    );
  }
  throwIfDocxAborted(signal, target.abortError);
  try {
    target.assertDocument(resultDocument);
  } catch (error) {
    return failed(decodeFailure(mainDocumentPart, error), diagnostics);
  }
  throwIfDocxAborted(signal, target.abortError);
  const policyDiagnostics = preOffloadPolicyDiagnostics;

  const envelope = retainSource
    ? buildDocxSourceEnvelope({
        bodyElement: body,
        documentRoot: mainDoc.root,
        expectedBodyNodeCount: activeBodyNodeCount,
        footnoteDefCount: footnoteDefNodes.length,
        pkg,
        ...(reviewPartRestored
          ? { resolveBaselineAuthorName: resolveAuthorName }
          : {}),
        resultDocument,
        spans: activeBodySpans,
      })
    : undefined;

  return Object.freeze({
    comments: Object.freeze(importedComments),
    diagnostics: policyDiagnostics as readonly DocxWarningDiagnostic[],
    document: resultDocument,
    envelope,
    ok: true,
    ...(importedPageChrome ? { pageChrome: importedPageChrome } : {}),
  });
};

const sourceIneligibleDiagnostic = (
  violation: DocxSourceViolation
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'source-unavailable' as const,
    message: `The DOCX source cannot be retained because ${describeDocxSourceViolation(
      violation
    )}; export will generate the document from editor content.`,
    part: violation.part,
    reason: 'ineligible' as const,
    severity: 'warning' as const,
  });

const createImportAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
): ((userId: string) => string) => {
  if (!getAuthor) return (userId) => userId;
  const cache = new Map<string, string>();

  return (userId: string) => {
    const cached = cache.get(userId);

    if (cached !== undefined) return cached;
    const raw = getAuthor(userId);
    const trimmed = typeof raw?.name === 'string' ? raw.name.trim() : '';
    const resolved = trimmed.length > 0 ? trimmed : userId;

    cache.set(userId, resolved);

    return resolved;
  };
};

const runDocxImport = async <V extends Value, TRetainSource extends boolean>(
  target: DocxImportTarget<V>,
  source: ArrayBuffer | Blob | Uint8Array,
  options: Readonly<{
    blobInlineThresholdBytes: number | undefined;
    blobs: DocxBlobSink | undefined;
    getAuthor:
      | ((userId: string) => DocxCommentAuthor | null | undefined)
      | undefined;
    limits: DocxImportLimits;
    lossPolicy: 'allow' | 'reject';
    retainSource: TRetainSource;
    signal: AbortSignal | undefined;
  }>
): Promise<DocxImportOutcome<TRetainSource, V>> => {
  try {
    const pkg = await readBoundedDocxPackage(
      source,
      options.limits,
      options.signal,
      target.abortError
    );

    throwIfDocxAborted(options.signal, target.abortError);
    const resolveAuthorName = createImportAuthorResolver(options.getAuthor);
    const result = await importBoundedDocx(
      target,
      pkg,
      options.limits,
      options.lossPolicy,
      options.retainSource,
      resolveAuthorName,
      options.blobs,
      options.blobInlineThresholdBytes,
      options.signal
    );

    throwIfDocxAborted(options.signal, target.abortError);
    if (!result.ok) {
      return result;
    }
    const { envelope, ...publicResult } = result;

    if (!options.retainSource) {
      return Object.freeze(publicResult);
    }
    const rejectedReviewPart = publicResult.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'lossy-content' &&
        diagnostic.feature === 'authored-review'
    );

    if (rejectedReviewPart) {
      return Object.freeze({
        ...publicResult,
        diagnostics: Object.freeze([
          ...publicResult.diagnostics,
          Object.freeze({
            code: 'source-unavailable' as const,
            message:
              'DOCX source cannot be reused because its review part failed verification; export will generate the document from editor content.',
            part: 'customXml',
            reason: 'ineligible' as const,
            severity: 'warning' as const,
          }),
        ]),
        source: null,
      });
    }
    const retained = retainDocxSource(pkg, {
      comments: publicResult.comments,
      document: publicResult.document,
      envelope,
      limits: options.limits,
      schema: target.schemaIdentity,
    });

    throwIfDocxAborted(options.signal, target.abortError);

    return Object.freeze({
      ...publicResult,
      diagnostics: retained.violation
        ? Object.freeze([
            ...publicResult.diagnostics,
            sourceIneligibleDiagnostic(retained.violation),
          ])
        : publicResult.diagnostics,
      source: retained.source,
    });
  } catch (error) {
    throwIfDocxAborted(options.signal, target.abortError);
    if (error instanceof DocxPackageError) {
      return failed(error.diagnostic);
    }

    throw error;
  }
};

/** Import a bounded DOCX package against one synchronously captured target. */
export function importDocx<const TRetainSource extends boolean = false>(
  source: ArrayBuffer | Blob | Uint8Array,
  options: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (
    !(source instanceof ArrayBuffer) &&
    !(source instanceof Blob) &&
    !(source instanceof Uint8Array)
  ) {
    throw new TypeError(
      'DOCX import requires an ArrayBuffer, Uint8Array, or Blob source.'
    );
  }
  assertDetachedPlugins('DOCX import', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  if (
    options.retainSource !== undefined &&
    typeof options.retainSource !== 'boolean'
  ) {
    throw new TypeError('retainSource must be a boolean.');
  }
  if (
    options.blobInlineThresholdBytes !== undefined &&
    (!Number.isSafeInteger(options.blobInlineThresholdBytes) ||
      options.blobInlineThresholdBytes < 0)
  ) {
    throw new TypeError(
      'blobInlineThresholdBytes must be a non-negative safe integer.'
    );
  }
  const limits = resolveDocxImportLimits(options.limits);
  const { signal } = options;

  if (signal?.aborted) {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Reject with the caller's AbortSignal.reason, as fetch does.
    return Promise.reject(abortReason(signal));
  }
  const retainSource = (options.retainSource ?? false) as TRetainSource;
  const plugins = Object.freeze([...options.plugins]);
  const target = compileDocxImportTarget<Value>(plugins, options.schema);
  const capturedSource =
    source instanceof ArrayBuffer
      ? source.slice(0)
      : source instanceof Uint8Array
        ? new Uint8Array(source)
        : source.slice(0, source.size);

  return runDocxImport(target, capturedSource, {
    blobInlineThresholdBytes: options.blobInlineThresholdBytes,
    blobs: options.blobs,
    getAuthor: options.getAuthor,
    limits,
    lossPolicy,
    retainSource,
    signal,
  });
}

/** Imports Word HTML clipboard markup into Plate descendant nodes. */
export { importDocxHtml } from '../../html/importDocxHtml';
