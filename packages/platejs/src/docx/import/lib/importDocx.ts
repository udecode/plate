import { dequal } from 'dequal';

import { type AuthoredMark, projectAuthoredDocument } from '../../../authored';
import {
  ElementApi,
  PointApi,
  TextApi,
  type Descendant,
  type EditorApplicationSchema,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorSchemaIdentity,
  type EditorStateSchemaApi,
  type Element as EditorElement,
  type Path,
  type Point,
  type Range,
  SelectionApi,
  type Value,
} from '../../../core';
import {
  type CompiledEditorSchema,
  deriveDocumentValue,
  EditorSchemaValidationError,
  type InternalEditorSchemaApi,
  mapDetachedSelectionThroughChange,
  readAttachedDocumentRecords,
  type RuntimePluginReference,
} from '../../../facade';
import { getPlateNodeMappingContributions } from '../../../internal/plugin/collectPlateNodeMappings';
import {
  getCompiledPlateModel,
  getPlateRuntime,
} from '../../../internal/plugin/compilePlateModel';
import {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  partitionErrorFirstDiagnostics,
  repairLocation,
  resolveLossPolicy,
} from '../../../internal/plugin/conversionLaws';
import { createPluginFormatOperationContext } from '../../../internal/plugin/pluginFormatOperation';
import {
  decideUrl,
  isBlobUri,
  isScriptCapableUrl,
} from '../../../internal/utils/urlPolicy';
import { withPlateFormatCompilation } from '../../../lib/editor/withPlite';
import type {
  DocxDecodeContext,
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportBlockProps,
  DocxImportInline,
  DocxImportNodeKind,
  DocxMarkDecodeContext,
  DocxPropertyDecodeContext,
  DocxRunMarks,
} from '../../../lib/plugin';
import { coalesceAdjacentText } from '../../../lib/plugins/html/htmlWhitespace.internal';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import { abortReason, throwIfDocxAborted } from '../../internal/abort';
import { parseCssColorToHex } from '../../internal/colors';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
  type BoundedDocxPackage,
} from '../../internal/docxPackage';
import {
  decodeXml,
  readContentTypes,
  relationshipPartFor,
  readRelationships,
} from '../../internal/packageParts';
import {
  buildPageSettingsFromWordSections,
  encodeDocumentPageSettingsRecord,
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
  SHARED_STATE_RECORD_SET,
} from '../../internal/pageLayout';
import {
  createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import {
  isCustomXmlItem,
  parseReviewPart,
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
  type ReviewPartBinding,
} from '../../internal/reviewPart';
import { retainDocxSource, type DocxSource } from '../../internal/source';
import {
  describeDocxSourceViolation,
  type DocxSourceViolation,
} from '../../internal/sourceEligibility';
import {
  buildDocxSourceEnvelope,
  type DocxRawBodySpan,
  type DocxSourceEnvelope,
} from '../../internal/sourceEnvelope';
import { fromDocxCellBorders } from '../../internal/tableBorders';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxCommentReaction,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
  DocxWarningDiagnostic,
} from '../../internal/types';
import {
  parseXmlTree,
  XMLNS_NAMESPACE,
  xmlChildElements,
  xmlElements,
  xmlFindChild,
  xmlGetAttribute,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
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

/** Structural content-addressed blob sink satisfied by `BlobStore` (`platejs/workspace/blobs`). */
export type DocxBlobSink = Readonly<{
  put: (
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Readonly<{ uri: string }>>;
}>;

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
    plugins: readonly RuntimePluginReference[];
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

export type DocxImportResult<TRetainSource extends boolean = false> =
  DocxImportOutcome<TRetainSource, Value>;

type DocxSchemaRepairDiagnostic = Extract<
  DocxDiagnostic,
  { code: 'schema-repair' }
>;

type CommentMetadata = Omit<DocxComment, 'body' | 'target'>;

type ElementDecoderEntry = Readonly<{
  decode: (
    context: DocxDecodeContext
  ) => Descendant | readonly Descendant[] | null | undefined;
  node: DocxImportNodeKind;
  owner: string;
  targetType: string;
}>;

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

type DecodedStoryResult = Readonly<{
  bindingIdsByBlock: ReadonlyMap<Descendant, readonly string[]>;
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  nodes: readonly Descendant[];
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
    endpoints?: ReadonlyMap<string, Readonly<{ end?: Point; start?: Point }>>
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
  schemaIdentity: EditorSchemaIdentity;
}>;

const createAbortError = (): Error => {
  if (typeof globalThis.DOMException === 'function') {
    return new globalThis.DOMException(
      'The operation was aborted.',
      'AbortError'
    );
  }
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
  plugins: readonly RuntimePluginReference[],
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
                ...(oldVal !== undefined
                  ? { before: oldVal as FormatMarkValue }
                  : {}),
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
              if (inline.kind === 'commentEnd') {
                if (lastTextLeaf && TextApi.isText(lastTextLeaf)) {
                  addAnchor(lastTextLeaf, {
                    id: inline.id,
                    kind: 'end',
                    offset: lastTextLeaf.text.length,
                  });
                } else {
                  const emptyLeaf: Descendant = { text: '' };

                  flushPendingStartsOnto(emptyLeaf);
                  addAnchor(emptyLeaf, {
                    id: inline.id,
                    kind: 'end',
                    offset: 0,
                  });
                  out.push(emptyLeaf);
                  lastTextLeaf = emptyLeaf;
                }
                continue;
              }
              if (inline.kind === 'commentRef') {
                if (lastTextLeaf && TextApi.isText(lastTextLeaf)) {
                  addAnchor(lastTextLeaf, {
                    id: inline.id,
                    kind: 'ref',
                    offset: lastTextLeaf.text.length,
                  });
                } else {
                  const emptyLeaf: Descendant = { text: '' };

                  flushPendingStartsOnto(emptyLeaf);
                  addAnchor(emptyLeaf, {
                    id: inline.id,
                    kind: 'ref',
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
                const match = tryDecodeElement('inlineEquation', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: (items) => decodeIrInlines(items),
                    node: { kind: 'inlineEquation', latex: inline.latex },
                    report: makeReport(),
                  })
                );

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
                const match = tryDecodeElement('footnoteReference', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: (items) => decodeIrInlines(items),
                    node: { kind: 'footnoteReference', ref: inline.ref },
                    report: makeReport(),
                  })
                );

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
                const match = tryDecodeElement('checkbox', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: (items) => decodeIrInlines(items),
                    node: { checked: inline.checked, kind: 'checkbox' },
                    report: makeReport(),
                  })
                );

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
                const match = tryDecodeElement('wordField', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: (items) => decodeIrInlines(items),
                    node: {
                      instruction: inline.instruction,
                      kind: 'wordField',
                      text: inline.text,
                    },
                    report: makeReport(),
                  })
                );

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
                const match = tryDecodeElement('mention', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: (items) => decodeIrInlines(items),
                    node: {
                      kind: 'mention',
                      ...(inline.label !== undefined
                        ? { label: inline.label }
                        : {}),
                      ref: inline.ref,
                    },
                    report: makeReport(),
                  })
                );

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
                    const mentionMatch = tryDecodeElement(
                      'mention',
                      (decoder) =>
                        decoder.decode({
                          ...readFormatContext(decoder.owner),
                          decodeBlocks: (items) => decodeIrBlocks(items),
                          decodeInlines: (items) => decodeIrInlines(items),
                          node: {
                            kind: 'mention',
                            ...(label.length > 0 && label !== mailtoRef
                              ? { label }
                              : {}),
                            ref: mailtoRef,
                          },
                          report: makeReport(),
                        })
                    );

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
                const linkMatch = tryDecodeElement('link', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (items) => decodeIrBlocks(items),
                    decodeInlines: () => getLinkChildren(),
                    node: {
                      children: [],
                      kind: 'link',
                      url: urlDecision.ok ? urlDecision.url : '',
                    },
                    report: makeReport(),
                  })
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
              const prevMatch = tryDecodeElement(fmt.previousKind, (decoder) =>
                decoder.decode({
                  ...readFormatContext(decoder.owner),
                  decodeBlocks: (b) => decodeIrBlocks(b),
                  decodeInlines: () => dummyChildren,
                  node:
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
                  report: () => {},
                })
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

              if (block.kind === 'paragraph') {
                const irChildren = toImportInlines(block.children);
                let decodedParagraphChildren: Descendant[] | undefined;
                const getParagraphChildren = () => {
                  decodedParagraphChildren ??= decodeWordInlines(
                    block.children
                  );

                  return decodedParagraphChildren;
                };
                const match = tryDecodeElement('paragraph', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) => decodeIrBlocks(b),
                    decodeInlines: (items) =>
                      items === irChildren
                        ? getParagraphChildren()
                        : decodeIrInlines(items),
                    node: {
                      children: irChildren,
                      kind: 'paragraph',
                      ...(block.props ? { props: block.props } : {}),
                    },
                    report: makeReport(),
                  })
                );

                if (match) {
                  if (
                    consumedInventoryStarts &&
                    decodedParagraphChildren === undefined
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
                      const formatted = applyBlockFormatRevision(
                        match.decoded,
                        block
                      );

                      pushDecoded(formatted, { ...block, props: undefined });
                    } else {
                      pushDecoded(match.decoded, block);
                    }
                  }
                  continue;
                }
                const children = getParagraphChildren();

                if (block.formatRevision) {
                  const formatted = applyBlockFormatRevision(
                    { children, type: defaultBlockType },
                    block
                  );

                  pushDecoded(formatted, { ...block, props: undefined });
                } else {
                  pushDecoded({ children, type: defaultBlockType }, block);
                }
                continue;
              }

              if (block.kind === 'heading') {
                const irChildren = toImportInlines(block.children);
                let decodedHeadingChildren: Descendant[] | undefined;
                const getHeadingChildren = () => {
                  decodedHeadingChildren ??= decodeWordInlines(block.children);

                  return decodedHeadingChildren;
                };
                const match = tryDecodeElement('heading', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) => decodeIrBlocks(b),
                    decodeInlines: (items) =>
                      items === irChildren
                        ? getHeadingChildren()
                        : decodeIrInlines(items),
                    node: {
                      children: irChildren,
                      kind: 'heading',
                      level: block.level,
                      ...(block.props ? { props: block.props } : {}),
                    },
                    report: makeReport(),
                  })
                );

                if (match) {
                  if (
                    consumedInventoryStarts &&
                    decodedHeadingChildren === undefined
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
                      const formatted = applyBlockFormatRevision(
                        match.decoded,
                        block
                      );

                      pushDecoded(formatted, { ...block, props: undefined });
                    } else {
                      pushDecoded(match.decoded, block);
                    }
                  }
                  continue;
                }
                const children = getHeadingChildren();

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
                if (block.formatRevision) {
                  const formatted = applyBlockFormatRevision(
                    { children, type: defaultBlockType },
                    block
                  );

                  pushDecoded(formatted, { ...block, props: undefined });
                } else {
                  pushDecoded({ children, type: defaultBlockType }, block);
                }
                continue;
              }

              if (block.kind === 'blockquote') {
                const childBlocks = decodeWordBlocks(block.children, false);
                const match = tryDecodeElement('blockquote', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: () => childBlocks,
                    decodeInlines: (i) => decodeIrInlines(i),
                    node: {
                      children: [],
                      kind: 'blockquote',
                      ...(block.props ? { props: block.props } : {}),
                    },
                    report: makeReport(),
                  })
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
                const match = tryDecodeElement('horizontalRule', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) => decodeIrBlocks(b),
                    decodeInlines: (i) => decodeIrInlines(i),
                    node: { kind: 'horizontalRule' },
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
                const blockMatch = tryDecodeElement(
                  'blockEquation',
                  (decoder) =>
                    decoder.decode({
                      ...readFormatContext(decoder.owner),
                      decodeBlocks: (b) => decodeIrBlocks(b),
                      decodeInlines: (i) => decodeIrInlines(i),
                      node: { kind: 'blockEquation', latex: block.latex },
                      report: makeReport(),
                    }),
                  blockEquationAllowsList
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
                const inlineMatch = tryDecodeElement(
                  'inlineEquation',
                  (decoder) =>
                    decoder.decode({
                      ...readFormatContext(decoder.owner),
                      decodeBlocks: (b) => decodeIrBlocks(b),
                      decodeInlines: (i) => decodeIrInlines(i),
                      node: { kind: 'inlineEquation', latex: block.latex },
                      report: makeReport(),
                    })
                );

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
                                before: acceptedWidths as FormatMarkValue,
                                change: colMark.change,
                                id: `${colMark.change}:columnWidths`,
                                key: 'columnWidths',
                                kind: 'format',
                                write: {
                                  kind: 'set',
                                  value: proposedWidths as FormatMarkValue,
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
                const match = tryDecodeElement('codeBlock', (decoder) =>
                  decoder.decode({
                    ...readFormatContext(decoder.owner),
                    decodeBlocks: (b) => decodeIrBlocks(b),
                    decodeInlines: () => children,
                    node: {
                      children: [],
                      kind: 'codeBlock',
                      ...(block.props ? { props: block.props } : {}),
                    },
                    report: makeReport(),
                  })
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
              const match = tryDecodeElement(block.kind, (decoder) =>
                decoder.decode({
                  ...readFormatContext(decoder.owner),
                  decodeBlocks: (b) => decodeIrBlocks(b),
                  decodeInlines: (i) => decodeIrInlines(i),
                  node: block,
                  report: makeReport(),
                })
              );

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
            resolveAuthorName = (userId: string) => userId
          ) => {
            if (hasUnbackedPendingMarks) return false;
            const linkDecoders = elementDecoders.get('link') ?? [];
            const imageDecoders = elementDecoders.get('blockImage') ?? [];
            const urlProps = ['url', 'href', 'src'] as const;
            const collectNativeUrls = (
              nodes: readonly Descendant[],
              urls = new Set<string>()
            ): Set<string> => {
              for (const node of nodes) {
                if (!ElementApi.isElement(node)) continue;
                const record = node as Record<string, unknown>;

                for (const prop of urlProps) {
                  if (typeof record[prop] === 'string') {
                    urls.add(`${node.type}\0${prop}\0${record[prop]}`);
                  }
                }
                collectNativeUrls(node.children, urls);
              }

              return urls;
            };
            const collectTypes = (
              nodes: readonly Descendant[],
              types = new Set<string>()
            ): Set<string> => {
              for (const node of nodes) {
                if (!ElementApi.isElement(node)) continue;
                types.add(node.type);
                collectTypes(node.children, types);
              }

              return types;
            };
            const admittedElementTypes = collectTypes(nativeReview.children);

            admittedElementTypes.add(defaultBlockType);
            for (const entries of elementDecoders.values()) {
              for (const entry of entries) {
                admittedElementTypes.add(entry.targetType);
              }
            }
            const nativeUrls = collectNativeUrls(nativeReview.children);
            const isUrlProp = (key: string): boolean =>
              key === 'url' || key === 'href' || key === 'src';
            const admitsUrlValue = (
              nodeType: string,
              prop: string,
              value: string
            ): boolean => {
              if (!nativeUrls.has(`${nodeType}\0${prop}\0${value}`)) {
                return false;
              }
              const linkDecoder = linkDecoders.findLast(
                (entry) => entry.targetType === nodeType
              );

              if (linkDecoder && prop === 'url') {
                const decoded = linkDecoder.decode({
                  ...readFormatContext(linkDecoder.owner),
                  decodeBlocks: () => [],
                  decodeInlines: () => [{ text: '' }],
                  node: { children: [], kind: 'link', url: value },
                  report: () => {},
                });

                return Boolean(
                  decoded &&
                  !Array.isArray(decoded) &&
                  ElementApi.isElement(decoded) &&
                  decoded.type === linkDecoder.targetType &&
                  typeof decoded.url === 'string'
                );
              }
              if (
                imageDecoders.some((entry) => entry.targetType === nodeType) &&
                prop === 'url'
              ) {
                return decideUrl('image', value).ok;
              }

              return (
                decideUrl('navigation', value).ok ||
                decideUrl('image', value).ok
              );
            };
            const admitsPropertyValue = (
              nodeType: string,
              key: string,
              value: unknown
            ): boolean => {
              if (droppedDocxPropertyKeys.has(key)) return false;
              if (key === 'type') {
                return (
                  typeof value === 'string' && admittedElementTypes.has(value)
                );
              }
              if (isUrlProp(key) && typeof value === 'string') {
                return admitsUrlValue(nodeType, key, value);
              }

              return true;
            };
            const admitsWrite = (
              nodeType: string,
              key: string,
              write: unknown
            ): boolean => {
              if (!write || typeof write !== 'object' || Array.isArray(write)) {
                return true;
              }
              const rec = write as Record<string, unknown>;

              if (rec.kind === 'set') {
                return admitsPropertyValue(nodeType, key, rec.value);
              }

              return true;
            };
            const admitsOverWrites = (
              nodeType: string,
              key: string,
              over: unknown
            ): boolean => {
              if (!Array.isArray(over)) return true;

              for (const item of over) {
                if (Array.isArray(item)) {
                  if (!admitsOverWrites(nodeType, key, item)) return false;
                  continue;
                }
                if (item && typeof item === 'object') {
                  const rec = item as Record<string, unknown>;

                  if (!admitsWrite(nodeType, key, rec.write)) return false;
                }
              }

              return true;
            };
            const admitsAuthoredMembers = (
              nodeType: string,
              authoredMembers: unknown
            ): boolean => {
              if (!Array.isArray(authoredMembers)) return true;

              for (const member of authoredMembers) {
                if (
                  !member ||
                  typeof member !== 'object' ||
                  Array.isArray(member)
                ) {
                  continue;
                }
                const entry = member as Record<string, unknown>;

                if (entry.kind === 'format' && typeof entry.key === 'string') {
                  if (droppedDocxPropertyKeys.has(entry.key)) return false;
                  if (
                    entry.over === undefined &&
                    entry.write &&
                    typeof entry.write === 'object' &&
                    !Array.isArray(entry.write)
                  ) {
                    const writeRec = entry.write as Record<string, unknown>;

                    if (
                      (writeRec.kind === 'remove' &&
                        (entry.before === undefined ||
                          entry.before === false)) ||
                      (writeRec.kind === 'set' &&
                        'before' in entry &&
                        dequal(entry.before, writeRec.value))
                    ) {
                      return false;
                    }
                  }
                  if (
                    'before' in entry &&
                    entry.before !== undefined &&
                    !admitsPropertyValue(nodeType, entry.key, entry.before)
                  ) {
                    return false;
                  }
                  if (!admitsWrite(nodeType, entry.key, entry.write)) {
                    return false;
                  }
                  if (!admitsWrite(nodeType, entry.key, entry.base)) {
                    return false;
                  }
                  if (!admitsOverWrites(nodeType, entry.key, entry.over)) {
                    return false;
                  }
                }
                if (
                  entry.kind === 'as' &&
                  entry.values &&
                  typeof entry.values === 'object' &&
                  !Array.isArray(entry.values)
                ) {
                  for (const [key, value] of Object.entries(entry.values)) {
                    if (!admitsPropertyValue(nodeType, key, value)) {
                      return false;
                    }
                  }
                }
                if (entry.kind === 'split') {
                  if (
                    entry.kept &&
                    typeof entry.kept === 'object' &&
                    !Array.isArray(entry.kept)
                  ) {
                    for (const [key, value] of Object.entries(entry.kept)) {
                      if (!admitsPropertyValue(nodeType, key, value)) {
                        return false;
                      }
                    }
                  }
                  if (
                    entry.gave &&
                    typeof entry.gave === 'object' &&
                    !Array.isArray(entry.gave)
                  ) {
                    for (const [key, value] of Object.entries(entry.gave)) {
                      if (
                        droppedDocxPropertyKeys.has(key) ||
                        !admitsWrite(nodeType, key, value)
                      ) {
                        return false;
                      }
                    }
                  }
                }
                if (
                  entry.kind === 'reserve' &&
                  entry.node &&
                  typeof entry.node === 'object' &&
                  !Array.isArray(entry.node) &&
                  !admitsReviewNodes([entry.node as Descendant])
                ) {
                  return false;
                }
              }

              return true;
            };
            const admitsReviewNodes = (
              nodes: readonly Descendant[]
            ): boolean => {
              for (const node of nodes) {
                const record = node as Record<string, unknown>;
                const nodeType = ElementApi.isElement(node) ? node.type : '';

                for (const key of droppedDocxPropertyKeys) {
                  if (record[key] !== undefined) return false;
                }
                if (!admitsAuthoredMembers(nodeType, record.authored)) {
                  return false;
                }
                if (!ElementApi.isElement(node)) continue;
                if (!admittedElementTypes.has(node.type)) return false;
                for (const prop of urlProps) {
                  const value = record[prop];

                  if (typeof value !== 'string') continue;
                  if (!admitsUrlValue(node.type, prop, value)) {
                    return false;
                  }
                }
                if (!admitsReviewNodes(node.children)) return false;
              }

              return true;
            };

            const project = (
              doc: EditorDocumentValue,
              projection: 'accepted' | 'proposed'
            ) =>
              authored
                ? authored.projectDecided(doc, projection, compiled)
                : projectAuthoredDocument(doc, { projection });

            const projectedProposed = project(review, 'proposed');
            const projectedAccepted = project(review, 'accepted');
            const nativeAccepted = project(nativeReview, 'accepted');

            if (
              !projectedProposed.ok ||
              !projectedAccepted.ok ||
              !nativeAccepted.ok
            ) {
              return false;
            }
            const fittedProposedDoc = editorSchema.fitDocument(
              projectedProposed.document
            );
            const fittedAcceptedDoc = editorSchema.fitDocument(
              projectedAccepted.document
            );
            const fittedNativeAccepted = editorSchema.fitDocument(
              nativeAccepted.document
            ).children;

            if (
              !admitsReviewNodes(review.children) ||
              !admitsReviewNodes(fittedProposedDoc.children) ||
              !admitsReviewNodes(fittedAcceptedDoc.children)
            ) {
              return false;
            }
            const reserveRecords = review.records?.['authored-reserves'];

            if (reserveRecords && typeof reserveRecords === 'object') {
              for (const entry of Object.values(reserveRecords)) {
                if (
                  entry &&
                  typeof entry === 'object' &&
                  !Array.isArray(entry) &&
                  'node' in entry &&
                  entry.node &&
                  typeof entry.node === 'object' &&
                  !Array.isArray(entry.node) &&
                  !admitsReviewNodes([entry.node as Descendant])
                ) {
                  return false;
                }
              }
            }

            const canonicalizeValue = (value: unknown): unknown => {
              if (Array.isArray(value)) return value.map(canonicalizeValue);
              if (value && typeof value === 'object') {
                const sorted: Record<string, unknown> = {};

                for (const key of Object.keys(value).sort()) {
                  const entry = (value as Record<string, unknown>)[key];

                  if (entry !== undefined) {
                    sorted[key] = canonicalizeValue(entry);
                  }
                }

                return sorted;
              }

              return value;
            };
            const normalizeLatex = (value: string): string =>
              value
                .replaceAll(/\s+/g, '')
                .replaceAll(/\{([A-Za-z0-9])\}/g, '$1');
            const INLINE_IGNORED_KEYS = new Set([
              'authored',
              'children',
              'id',
              'type',
            ]);
            const inlinePropsOf = (record: Record<string, unknown>): string => {
              const payload: Record<string, unknown> = {};

              for (const key of Object.keys(record).sort()) {
                if (
                  INLINE_IGNORED_KEYS.has(key) ||
                  generated.element.has(key)
                ) {
                  continue;
                }
                const value = record[key];

                if (value !== undefined) {
                  payload[key] =
                    key === 'latex' && typeof value === 'string'
                      ? normalizeLatex(value)
                      : canonicalizeValue(value);
                }
              }

              return Object.keys(payload).length > 0
                ? JSON.stringify(payload)
                : '';
            };
            const canonicalColor = (value: unknown): string => {
              if (typeof value !== 'string') return '';
              const trimmed = value.trim();

              if (trimmed.length === 0) return '';

              return parseCssColorToHex(trimmed) ?? trimmed.toLowerCase();
            };

            type TextMarksSig = Readonly<{
              color: string;
              fill: string;
              highlight: boolean;
              other: string;
            }>;

            const textMarksOf = (
              record: Record<string, unknown>
            ): TextMarksSig => {
              const otherParts: string[] = [];

              for (const key of Object.keys(record).sort()) {
                if (
                  key === 'text' ||
                  key === 'authored' ||
                  key === 'color' ||
                  key === 'backgroundColor' ||
                  key === 'highlight'
                ) {
                  continue;
                }
                const value = record[key];

                if (value === undefined || value === false) continue;
                otherParts.push(
                  `${key}=${JSON.stringify(canonicalizeValue(value))}`
                );
              }

              return {
                color: canonicalColor(record.color),
                fill:
                  canonicalColor(record.backgroundColor) ||
                  (record.highlight === true
                    ? ''
                    : canonicalColor(record.highlight)),
                highlight: record.highlight === true,
                other: otherParts.join(';'),
              };
            };
            const isLightHighlightHex = (hex: string): boolean => {
              if (hex.length !== 6 || hex === 'FFFFFF') return false;
              const r = Number.parseInt(hex.slice(0, 2), 16);
              const g = Number.parseInt(hex.slice(2, 4), 16);
              const b = Number.parseInt(hex.slice(4, 6), 16);

              return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
            };
            const textMarksMatch = (
              reviewMarks: TextMarksSig,
              wordMarks: TextMarksSig
            ): boolean => {
              if (
                reviewMarks.other !== wordMarks.other ||
                reviewMarks.color !== wordMarks.color
              ) {
                return false;
              }
              if (reviewMarks.highlight && reviewMarks.fill === '') {
                return (
                  wordMarks.highlight || isLightHighlightHex(wordMarks.fill)
                );
              }

              return (
                reviewMarks.fill === wordMarks.fill &&
                reviewMarks.highlight === wordMarks.highlight
              );
            };

            type InlineToken =
              | Readonly<{
                  children: readonly InlineToken[];
                  detail: string;
                  kind: 'inline';
                  type: string;
                }>
              | Readonly<{
                  kind: 'text';
                  marks: TextMarksSig;
                  text: string;
                }>;

            const inlineTokensMatch = (
              reviewTokens: readonly InlineToken[],
              wordTokens: readonly InlineToken[]
            ): boolean => {
              if (reviewTokens.length !== wordTokens.length) return false;
              for (let i = 0; i < reviewTokens.length; i += 1) {
                const a = reviewTokens[i];
                const b = wordTokens[i];

                if (a.kind !== b.kind) {
                  return false;
                }
                if (a.kind === 'text' && b.kind === 'text') {
                  if (a.text !== b.text || !textMarksMatch(a.marks, b.marks)) {
                    return false;
                  }
                } else if (
                  a.kind === 'inline' &&
                  b.kind === 'inline' &&
                  (a.type !== b.type ||
                    a.detail !== b.detail ||
                    !inlineTokensMatch(a.children, b.children))
                ) {
                  return false;
                }
              }

              return true;
            };

            const collectInlines = (
              nodes: readonly Descendant[],
              out: InlineToken[] = []
            ): InlineToken[] => {
              for (const node of nodes) {
                if (TextApi.isText(node)) {
                  if (node.text.length === 0) continue;
                  const marks = textMarksOf(node);
                  const prev = out.at(-1);

                  if (prev?.kind === 'text' && dequal(prev.marks, marks)) {
                    out[out.length - 1] = {
                      kind: 'text',
                      marks,
                      text: prev.text + node.text,
                    };
                  } else {
                    out.push({
                      kind: 'text',
                      marks,
                      text: node.text,
                    });
                  }
                } else if (editorSchema.isInline(node)) {
                  out.push({
                    children: editorSchema.isVoid(node)
                      ? []
                      : collectInlines(node.children),
                    detail: inlinePropsOf(node),
                    kind: 'inline',
                    type: node.type,
                  });
                }
              }

              return out;
            };

            const BLOCK_CHECKED_OR_EPHEMERAL_KEYS = new Set([
              'align',
              'alt',
              'authored',
              'backgroundColor',
              'caption',
              'checked',
              'children',
              'colSizes',
              'colSpan',
              'columnWidths',
              'firstLineIndent',
              'height',
              'heightPx',
              'id',
              'indent',
              'indentEnd',
              'indentStart',
              'latex',
              'level',
              'lineHeight',
              'listId',
              'listLevels',
              'listRestart',
              'listStyle',
              'listType',
              'naturalHeight',
              'naturalWidth',
              'ref',
              'rowSpan',
              'size',
              'spaceAfter',
              'spaceBefore',
              'tabStops',
              'textAlign',
              'type',
              'url',
              'width',
              'widthPx',
            ]);
            const canonicalAlign = (value: unknown): string => {
              if (typeof value !== 'string') return '';
              if (value === 'end' || value === 'right') return 'right';
              if (value === 'center' || value === 'justify') return value;

              return '';
            };
            const defaultListStyleForType = (
              listType: string | undefined
            ): string | undefined => {
              if (listType === 'numbered') return 'decimal';
              if (listType === 'bulleted') return 'disc';

              return undefined;
            };
            const canonicalListStyle = (
              listType: string | undefined,
              listStyle: unknown,
              listLevels: unknown,
              indent: number
            ): string | undefined => {
              if (typeof listStyle === 'string' && listStyle.length > 0) {
                return listStyle;
              }
              if (
                listType &&
                listLevels &&
                typeof listLevels === 'object' &&
                !Array.isArray(listLevels)
              ) {
                const depthKey = String(Math.max(1, indent));
                const levelEntry = (listLevels as Record<string, unknown>)[
                  depthKey
                ];

                if (
                  levelEntry &&
                  typeof levelEntry === 'object' &&
                  !Array.isArray(levelEntry)
                ) {
                  const levelStyle = (levelEntry as Record<string, unknown>)
                    .style;

                  if (typeof levelStyle === 'string' && levelStyle.length > 0) {
                    return levelStyle;
                  }
                }
              }

              return defaultListStyleForType(listType);
            };
            type NormalizedListLevelEntry = Readonly<{
              extra: string | undefined;
              label: string | undefined;
              restartAfter: number | undefined;
              start: number | undefined;
              style: string | undefined;
            }>;
            const parseListLevels = (
              value: unknown
            ): Readonly<{
              levels:
                | Readonly<Record<string, NormalizedListLevelEntry>>
                | undefined;
              raw: string | undefined;
            }> => {
              if (value === undefined) {
                return { levels: undefined, raw: undefined };
              }
              if (!value || typeof value !== 'object' || Array.isArray(value)) {
                return {
                  levels: undefined,
                  raw: JSON.stringify(canonicalizeValue(value)),
                };
              }
              const levels: Record<string, NormalizedListLevelEntry> = {};

              for (const key of Object.keys(value).sort()) {
                const entry = (value as Record<string, unknown>)[key];

                if (
                  !entry ||
                  typeof entry !== 'object' ||
                  Array.isArray(entry)
                ) {
                  return {
                    levels: undefined,
                    raw: JSON.stringify(canonicalizeValue(value)),
                  };
                }
                const rec = entry as Record<string, unknown>;
                const extraRecord: Record<string, unknown> = {};
                let label: string | undefined;
                let restartAfter: number | undefined;
                let start: number | undefined;
                let style: string | undefined;

                for (const prop of Object.keys(rec).sort()) {
                  const val = rec[prop];

                  if (val === undefined) continue;
                  if (prop === 'label' && typeof val === 'string') {
                    if (val !== `%${key}.`) label = val;
                  } else if (
                    prop === 'start' &&
                    typeof val === 'number' &&
                    Number.isFinite(val)
                  ) {
                    if (val !== 1) start = val;
                  } else if (
                    prop === 'restartAfter' &&
                    typeof val === 'number' &&
                    Number.isFinite(val)
                  ) {
                    restartAfter = val;
                  } else if (
                    prop === 'style' &&
                    typeof val === 'string' &&
                    val.length > 0
                  ) {
                    style = val;
                  } else {
                    extraRecord[prop] = canonicalizeValue(val);
                  }
                }
                const extra =
                  Object.keys(extraRecord).length > 0
                    ? JSON.stringify(extraRecord)
                    : undefined;

                if (
                  label !== undefined ||
                  restartAfter !== undefined ||
                  start !== undefined ||
                  style !== undefined ||
                  extra !== undefined
                ) {
                  levels[key] = { extra, label, restartAfter, start, style };
                }
              }

              return {
                levels: Object.keys(levels).length > 0 ? levels : undefined,
                raw: undefined,
              };
            };
            const listLevelsMatch = (
              a: NormalizedBlock,
              b: NormalizedBlock
            ): boolean => {
              if (a.listLevelsRaw !== b.listLevelsRaw) return false;
              if (a.listLevels === undefined) return true;
              const defaultStyle = defaultListStyleForType(a.listType);
              const depthKey = String(Math.max(1, a.indent));
              const keys = new Set([
                ...Object.keys(a.listLevels),
                ...(b.listLevels ? Object.keys(b.listLevels) : []),
              ]);

              for (const key of keys) {
                const aEntry = a.listLevels[key];
                const bEntry = b.listLevels?.[key];

                if (!aEntry) {
                  if (!bEntry) continue;
                  // ooxmlBuilder pads omitted levels 1..9 with default format/label/start.
                  if (
                    bEntry.extra !== undefined ||
                    bEntry.label !== undefined ||
                    bEntry.start !== undefined ||
                    bEntry.restartAfter !== undefined ||
                    (bEntry.style !== undefined &&
                      bEntry.style !== defaultStyle)
                  ) {
                    return false;
                  }
                  continue;
                }
                if (
                  aEntry.extra !== bEntry?.extra ||
                  aEntry.label !== bEntry?.label ||
                  aEntry.start !== bEntry?.start ||
                  aEntry.restartAfter !== bEntry?.restartAfter
                ) {
                  return false;
                }
                const aStyle =
                  aEntry.style ??
                  (key === depthKey ? a.listStyle : undefined) ??
                  defaultStyle;
                const bStyle =
                  bEntry?.style ??
                  (key === depthKey ? b.listStyle : undefined) ??
                  defaultStyle;

                if (aStyle !== bStyle) return false;
              }

              return true;
            };
            type TwipScalar = Readonly<{
              num: number | undefined;
              raw: string | undefined;
            }>;
            const parseTwipScalar = (value: unknown): TwipScalar => {
              if (value === undefined) {
                return { num: undefined, raw: undefined };
              }
              if (typeof value === 'number' && Number.isFinite(value)) {
                return { num: value, raw: undefined };
              }

              return {
                num: undefined,
                raw: JSON.stringify(canonicalizeValue(value)),
              };
            };
            const twipScalarMatch = (a: TwipScalar, b: TwipScalar): boolean => {
              if (a.raw !== b.raw) return false;
              if (a.num === undefined && b.num === undefined) return true;
              if (a.num === undefined || b.num === undefined) return false;

              return Math.abs(a.num - b.num) <= 0.1;
            };
            type NormalizedTabStops = Readonly<{
              raw: string | undefined;
              stops:
                | ReadonlyArray<
                    Readonly<{ alignment: string; positionPx: number }>
                  >
                | undefined;
            }>;
            const parseNormalizedTabStops = (
              value: unknown
            ): NormalizedTabStops => {
              if (value === undefined) {
                return { raw: undefined, stops: undefined };
              }
              if (!Array.isArray(value)) {
                return {
                  raw: JSON.stringify(canonicalizeValue(value)),
                  stops: undefined,
                };
              }
              const stops: Array<
                Readonly<{ alignment: string; positionPx: number }>
              > = [];

              for (const item of value) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                  return {
                    raw: JSON.stringify(canonicalizeValue(value)),
                    stops: undefined,
                  };
                }
                const rec = item as Record<string, unknown>;
                const keys = Object.keys(rec).filter(
                  (k) => rec[k] !== undefined
                );

                if (
                  keys.length !== 2 ||
                  typeof rec.alignment !== 'string' ||
                  typeof rec.positionPx !== 'number' ||
                  !Number.isFinite(rec.positionPx)
                ) {
                  return {
                    raw: JSON.stringify(canonicalizeValue(value)),
                    stops: undefined,
                  };
                }
                stops.push({
                  alignment: rec.alignment,
                  positionPx: rec.positionPx,
                });
              }

              return {
                raw: undefined,
                stops: stops.length > 0 ? stops : undefined,
              };
            };
            const tabStopsMatch = (
              a: NormalizedTabStops,
              b: NormalizedTabStops
            ): boolean => {
              if (a.raw !== b.raw) return false;
              const aStops = a.stops;
              const bStops = b.stops;

              if (aStops === undefined && bStops === undefined) return true;
              if (!aStops || !bStops || aStops.length !== bStops.length) {
                return false;
              }

              return aStops.every((stop, idx) => {
                const other = bStops[idx];

                return (
                  other !== undefined &&
                  stop.alignment === other.alignment &&
                  Math.abs(stop.positionPx - other.positionPx) <= 0.1
                );
              });
            };
            const parseColumnWidths = (
              value: unknown
            ): Readonly<{
              nums: readonly number[] | undefined;
              raw: string | undefined;
            }> => {
              if (value === undefined) {
                return { nums: undefined, raw: undefined };
              }
              if (
                Array.isArray(value) &&
                value.every(
                  (entry) =>
                    typeof entry === 'number' &&
                    Number.isFinite(entry) &&
                    entry > 0
                )
              ) {
                return { nums: value as number[], raw: undefined };
              }

              return {
                nums: undefined,
                raw: JSON.stringify(canonicalizeValue(value)),
              };
            };
            const columnWidthsMatch = (
              reviewWidths: readonly number[] | undefined,
              wordWidths: readonly number[] | undefined
            ): boolean => {
              if (reviewWidths === undefined) return true;
              if (!wordWidths || reviewWidths.length !== wordWidths.length) {
                return false;
              }

              return reviewWidths.every(
                (w, idx) => Math.abs(w - wordWidths[idx]) <= 3
              );
            };
            const parsePxNumber = (value: unknown): number | undefined => {
              if (
                typeof value === 'number' &&
                Number.isFinite(value) &&
                value > 0
              ) {
                return value;
              }
              if (
                typeof value === 'string' &&
                /^\d+(?:\.\d+)?px$/i.test(value.trim())
              ) {
                const parsed = Number.parseFloat(value);

                return Number.isFinite(parsed) && parsed > 0
                  ? parsed
                  : undefined;
              }

              return undefined;
            };
            const nonPxDimension = (value: unknown): string | undefined => {
              if (value === undefined) return undefined;
              if (parsePxNumber(value) !== undefined) return undefined;

              return JSON.stringify(canonicalizeValue(value));
            };
            const effectiveImageDimensions = (
              record: Record<string, unknown>
            ): Readonly<{
              height: number | undefined;
              rawHeight: string | undefined;
              rawWidth: string | undefined;
              width: number | undefined;
            }> => {
              const rawWidth = nonPxDimension(record.width);
              const rawHeight = nonPxDimension(record.height);
              const naturalWidth = parsePxNumber(record.naturalWidth);
              const naturalHeight = parsePxNumber(record.naturalHeight);
              const width = parsePxNumber(record.width) ?? naturalWidth;
              const explicitHeight = parsePxNumber(record.height);
              const height =
                explicitHeight ??
                (width !== undefined &&
                naturalWidth !== undefined &&
                naturalHeight !== undefined
                  ? Math.round((width / naturalWidth) * naturalHeight)
                  : naturalHeight);

              return { height, rawHeight, rawWidth, width };
            };
            const imageDimensionsMatch = (
              reviewDim: number | undefined,
              wordDim: number | undefined
            ): boolean => {
              if (reviewDim === undefined) return true;
              if (wordDim === undefined) return false;

              return Math.abs(reviewDim - wordDim) <= 2;
            };

            type NormalizedBlock = Readonly<{
              alt: string | undefined;
              backgroundColor: string;
              checked: boolean | undefined;
              children: readonly NormalizedBlock[];
              colSpan: number;
              columnWidths: readonly number[] | undefined;
              columnWidthsRaw: string | undefined;
              firstLineIndent: TwipScalar;
              ignoreIndent: boolean;
              imageHeight: number | undefined;
              imageRawHeight: string | undefined;
              imageRawWidth: string | undefined;
              imageWidth: number | undefined;
              indent: number;
              indentEnd: TwipScalar;
              indentStart: TwipScalar;
              inlines: readonly InlineToken[];
              isLeaf: boolean;
              latex: string | undefined;
              level: number | undefined;
              lineHeight: number | undefined;
              listLevels:
                | Readonly<Record<string, NormalizedListLevelEntry>>
                | undefined;
              listLevelsRaw: string | undefined;
              listRestart: number | undefined;
              listStyle: string | undefined;
              listType: string | undefined;
              otherProps: string;
              ref: string | undefined;
              rowSpan: number;
              spaceAfter: TwipScalar;
              spaceBefore: TwipScalar;
              tabStops: NormalizedTabStops;
              textAlign: string;
              type: string;
              url: string | undefined;
            }>;

            const isNormalizedListedNonPlainQuote = (
              block: NormalizedBlock
            ): boolean => {
              if (block.type !== 'blockquote' || block.listType === undefined) {
                return false;
              }
              const first = block.children[0];

              if (!first) return false;

              return (
                first.type !== defaultBlockType || first.listType !== undefined
              );
            };
            const otherBlockPropsOf = (
              record: Record<string, unknown>
            ): string => {
              const payload: Record<string, unknown> = {};

              for (const key of Object.keys(record).sort()) {
                if (
                  BLOCK_CHECKED_OR_EPHEMERAL_KEYS.has(key) ||
                  generated.element.has(key)
                ) {
                  continue;
                }
                const value = record[key];

                if (value !== undefined) {
                  payload[key] = canonicalizeValue(value);
                }
              }

              return Object.keys(payload).length > 0
                ? JSON.stringify(payload)
                : '';
            };
            const normalizeTree = (
              nodes: readonly Descendant[],
              ignoreQuoteChildIndent = false
            ): NormalizedBlock[] => {
              const out: NormalizedBlock[] = [];

              for (const node of nodes) {
                if (
                  !ElementApi.isElement(node) ||
                  editorSchema.isInline(node)
                ) {
                  continue;
                }
                const record = node as Record<string, unknown>;
                const isVoid = editorSchema.isVoid(node);
                const isImageBlock = imageDecoders.some(
                  (entry) => entry.targetType === node.type
                );
                const listType =
                  typeof record.listType === 'string'
                    ? record.listType
                    : undefined;

                if (isImageBlock) {
                  const captionInlines = collectInlines(node.children);
                  const dims = effectiveImageDimensions(record);

                  const imgIndent =
                    typeof record.indent === 'number' && record.indent > 0
                      ? record.indent
                      : 0;
                  const imgListLevels = parseListLevels(record.listLevels);

                  out.push({
                    alt:
                      typeof record.alt === 'string' && record.alt.length > 0
                        ? record.alt
                        : undefined,
                    backgroundColor: '',
                    checked: undefined,
                    children: [],
                    colSpan: 1,
                    columnWidths: undefined,
                    columnWidthsRaw: undefined,
                    firstLineIndent: parseTwipScalar(record.firstLineIndent),
                    ignoreIndent: ignoreQuoteChildIndent,
                    imageHeight: dims.height,
                    imageRawHeight: dims.rawHeight,
                    imageRawWidth: dims.rawWidth,
                    imageWidth: dims.width,
                    indent: imgIndent,
                    indentEnd: parseTwipScalar(record.indentEnd),
                    indentStart: parseTwipScalar(record.indentStart),
                    inlines: [],
                    isLeaf: true,
                    latex: undefined,
                    level: undefined,
                    lineHeight: undefined,
                    listLevels: imgListLevels.levels,
                    listLevelsRaw: imgListLevels.raw,
                    listRestart:
                      typeof record.listRestart === 'number'
                        ? record.listRestart
                        : undefined,
                    listStyle: canonicalListStyle(
                      listType,
                      record.listStyle,
                      record.listLevels,
                      imgIndent
                    ),
                    listType,
                    otherProps: otherBlockPropsOf(record),
                    ref: undefined,
                    rowSpan: 1,
                    spaceAfter: parseTwipScalar(record.spaceAfter),
                    spaceBefore: parseTwipScalar(record.spaceBefore),
                    tabStops: parseNormalizedTabStops(record.tabStops),
                    textAlign: canonicalAlign(record.textAlign),
                    type: node.type,
                    url:
                      typeof record.url === 'string' ? record.url : undefined,
                  });
                  if (captionInlines.length > 0) {
                    const emptyTwip: TwipScalar = {
                      num: undefined,
                      raw: undefined,
                    };

                    out.push({
                      alt: undefined,
                      backgroundColor: '',
                      checked: undefined,
                      children: [],
                      colSpan: 1,
                      columnWidths: undefined,
                      columnWidthsRaw: undefined,
                      firstLineIndent: emptyTwip,
                      ignoreIndent: true,
                      imageHeight: undefined,
                      imageRawHeight: undefined,
                      imageRawWidth: undefined,
                      imageWidth: undefined,
                      indent: 0,
                      indentEnd: emptyTwip,
                      indentStart: emptyTwip,
                      inlines: captionInlines,
                      isLeaf: true,
                      latex: undefined,
                      level: undefined,
                      lineHeight: undefined,
                      listLevels: undefined,
                      listLevelsRaw: undefined,
                      listRestart: undefined,
                      listStyle: undefined,
                      listType: undefined,
                      otherProps: '',
                      ref: undefined,
                      rowSpan: 1,
                      spaceAfter: emptyTwip,
                      spaceBefore: emptyTwip,
                      tabStops: { raw: undefined, stops: undefined },
                      textAlign: '',
                      type: defaultBlockType,
                      url: undefined,
                    });
                  }
                  continue;
                }

                const hasElementChild =
                  !isVoid &&
                  node.children.some(
                    (c) => ElementApi.isElement(c) && !editorSchema.isInline(c)
                  );
                const isLeaf = isVoid || !hasElementChild;
                const inlines =
                  isLeaf && !isVoid ? collectInlines(node.children) : [];

                const childBlocks = isLeaf
                  ? []
                  : normalizeTree(
                      node.children,
                      ignoreQuoteChildIndent || node.type === 'blockquote'
                    );
                const colWidths = parseColumnWidths(record.columnWidths);
                const blockIndent =
                  typeof record.indent === 'number' && record.indent > 0
                    ? record.indent
                    : 0;
                const blockListLevels = parseListLevels(record.listLevels);

                out.push({
                  alt:
                    typeof record.alt === 'string' && record.alt.length > 0
                      ? record.alt
                      : undefined,
                  backgroundColor: canonicalColor(record.backgroundColor),
                  checked:
                    typeof record.checked === 'boolean'
                      ? record.checked
                      : undefined,
                  children: childBlocks,
                  colSpan:
                    typeof record.colSpan === 'number' && record.colSpan > 1
                      ? record.colSpan
                      : 1,
                  columnWidths: colWidths.nums,
                  columnWidthsRaw: colWidths.raw,
                  firstLineIndent: parseTwipScalar(record.firstLineIndent),
                  ignoreIndent: ignoreQuoteChildIndent,
                  imageHeight: undefined,
                  imageRawHeight: undefined,
                  imageRawWidth: undefined,
                  imageWidth: undefined,
                  indent: blockIndent,
                  indentEnd: parseTwipScalar(record.indentEnd),
                  indentStart: parseTwipScalar(record.indentStart),
                  inlines,
                  isLeaf,
                  latex:
                    typeof record.latex === 'string'
                      ? normalizeLatex(record.latex)
                      : undefined,
                  level:
                    typeof record.level === 'number' ? record.level : undefined,
                  lineHeight:
                    typeof record.lineHeight === 'number' &&
                    Number.isFinite(record.lineHeight)
                      ? Math.round(record.lineHeight * 100) / 100
                      : undefined,
                  listLevels: blockListLevels.levels,
                  listLevelsRaw: blockListLevels.raw,
                  listRestart:
                    typeof record.listRestart === 'number'
                      ? record.listRestart
                      : undefined,
                  listStyle: canonicalListStyle(
                    listType,
                    record.listStyle,
                    record.listLevels,
                    blockIndent
                  ),
                  listType,
                  otherProps: otherBlockPropsOf(record),
                  ref: typeof record.ref === 'string' ? record.ref : undefined,
                  rowSpan:
                    typeof record.rowSpan === 'number' && record.rowSpan > 1
                      ? record.rowSpan
                      : 1,
                  spaceAfter: parseTwipScalar(record.spaceAfter),
                  spaceBefore: parseTwipScalar(record.spaceBefore),
                  tabStops: parseNormalizedTabStops(record.tabStops),
                  textAlign: canonicalAlign(record.textAlign),
                  type: node.type,
                  url: typeof record.url === 'string' ? record.url : undefined,
                });
              }

              return out;
            };
            const isEmptyNormalizedBlock = (
              block: NormalizedBlock
            ): boolean => {
              if (block.type === defaultBlockType && block.isLeaf) {
                return block.inlines.length === 0 && block.otherProps === '';
              }
              if (block.type === 'blockquote' && !block.isLeaf) {
                return block.children.every(isEmptyNormalizedBlock);
              }

              return false;
            };
            const isEmptyNormalizedTableRow = (
              block: NormalizedBlock
            ): boolean =>
              block.type === 'tableRow' &&
              !block.isLeaf &&
              block.children.every(
                (cell) =>
                  cell.type === 'tableCell' &&
                  cell.backgroundColor === '' &&
                  cell.children.every(isEmptyNormalizedBlock)
              );
            const stripHiddenRevisionEmpties = (
              reviewBlocks: readonly NormalizedBlock[],
              wordBlocks: readonly NormalizedBlock[],
              stripEmptyParagraphs: boolean,
              stripEmptyTableRows: boolean
            ): readonly NormalizedBlock[] => {
              let next = wordBlocks;

              if (
                stripEmptyParagraphs &&
                next.length > reviewBlocks.length &&
                next.some(isEmptyNormalizedBlock)
              ) {
                const filtered = next.filter(
                  (block) => !isEmptyNormalizedBlock(block)
                );

                if (filtered.length === reviewBlocks.length) {
                  next = filtered;
                }
              }
              if (
                stripEmptyTableRows &&
                next.length > reviewBlocks.length &&
                next.some(isEmptyNormalizedTableRow)
              ) {
                const filtered = next.filter(
                  (block) => !isEmptyNormalizedTableRow(block)
                );

                if (filtered.length === reviewBlocks.length) {
                  next = filtered;
                }
              }

              return next;
            };
            const singleNormalizedBlockMatches = (
              a: NormalizedBlock,
              b: NormalizedBlock,
              stripEmptyParagraphs: boolean,
              stripEmptyTableRows: boolean
            ): boolean => {
              if (
                a.type !== b.type ||
                a.isLeaf !== b.isLeaf ||
                a.level !== b.level ||
                a.checked !== b.checked ||
                a.url !== b.url ||
                a.alt !== b.alt ||
                a.latex !== b.latex ||
                a.ref !== b.ref ||
                a.textAlign !== b.textAlign ||
                a.lineHeight !== b.lineHeight ||
                a.listType !== b.listType ||
                a.listStyle !== b.listStyle ||
                a.listRestart !== b.listRestart ||
                !listLevelsMatch(a, b) ||
                a.columnWidthsRaw !== b.columnWidthsRaw ||
                !columnWidthsMatch(a.columnWidths, b.columnWidths) ||
                !twipScalarMatch(a.indentStart, b.indentStart) ||
                !twipScalarMatch(a.indentEnd, b.indentEnd) ||
                !twipScalarMatch(a.firstLineIndent, b.firstLineIndent) ||
                !twipScalarMatch(a.spaceBefore, b.spaceBefore) ||
                !twipScalarMatch(a.spaceAfter, b.spaceAfter) ||
                !tabStopsMatch(a.tabStops, b.tabStops) ||
                a.imageRawWidth !== b.imageRawWidth ||
                a.imageRawHeight !== b.imageRawHeight ||
                !imageDimensionsMatch(a.imageWidth, b.imageWidth) ||
                !imageDimensionsMatch(a.imageHeight, b.imageHeight) ||
                a.colSpan !== b.colSpan ||
                a.rowSpan !== b.rowSpan ||
                a.backgroundColor !== b.backgroundColor ||
                a.otherProps !== b.otherProps
              ) {
                return false;
              }
              if (!a.ignoreIndent && !b.ignoreIndent && a.indent !== b.indent) {
                return false;
              }

              return (
                inlineTokensMatch(a.inlines, b.inlines) &&
                normalizedBlocksMatch(
                  a.children,
                  b.children,
                  stripEmptyParagraphs,
                  stripEmptyTableRows
                )
              );
            };
            const matchListedNonPlainQuoteLocally = (
              quote: NormalizedBlock,
              wordBlocks: readonly NormalizedBlock[],
              startIdx: number,
              stripEmptyParagraphs: boolean,
              stripEmptyTableRows: boolean
            ): number => {
              const marker = wordBlocks[startIdx];

              if (
                !marker ||
                !isEmptyNormalizedBlock(marker) ||
                marker.type !== defaultBlockType ||
                marker.listType !== quote.listType ||
                marker.listStyle !== quote.listStyle ||
                marker.listRestart !== quote.listRestart ||
                marker.indent !== quote.indent
              ) {
                return -1;
              }
              let cursor = startIdx + 1;

              for (const child of quote.children) {
                if (cursor >= wordBlocks.length) return -1;
                const wordBlock = wordBlocks[cursor];

                if (
                  child.type === defaultBlockType &&
                  wordBlock.type === 'blockquote' &&
                  wordBlock.children.length === 1 &&
                  singleNormalizedBlockMatches(
                    { ...child, ignoreIndent: true },
                    { ...wordBlock.children[0], ignoreIndent: true },
                    stripEmptyParagraphs,
                    stripEmptyTableRows
                  )
                ) {
                  cursor += 1;
                  continue;
                }
                if (
                  !singleNormalizedBlockMatches(
                    { ...child, ignoreIndent: true },
                    { ...wordBlock, ignoreIndent: true },
                    stripEmptyParagraphs,
                    stripEmptyTableRows
                  )
                ) {
                  return -1;
                }
                cursor += 1;
                if (
                  child.type === 'table' &&
                  cursor < wordBlocks.length &&
                  isEmptyNormalizedBlock(wordBlocks[cursor]) &&
                  wordBlocks[cursor].listType === undefined
                ) {
                  cursor += 1;
                }
              }

              return cursor;
            };
            const normalizedBlocksMatch = (
              reviewBlocks: readonly NormalizedBlock[],
              wordBlocks: readonly NormalizedBlock[],
              stripEmptyParagraphs: boolean,
              stripEmptyTableRows: boolean
            ): boolean => {
              const alignedWordBlocks = stripHiddenRevisionEmpties(
                reviewBlocks,
                wordBlocks,
                stripEmptyParagraphs,
                stripEmptyTableRows
              );
              let wordIdx = 0;

              for (const a of reviewBlocks) {
                if (isNormalizedListedNonPlainQuote(a)) {
                  const nextIdx = matchListedNonPlainQuoteLocally(
                    a,
                    alignedWordBlocks,
                    wordIdx,
                    stripEmptyParagraphs,
                    stripEmptyTableRows
                  );

                  if (nextIdx !== -1) {
                    wordIdx = nextIdx;
                    continue;
                  }
                }
                if (wordIdx >= alignedWordBlocks.length) return false;
                if (
                  !singleNormalizedBlockMatches(
                    a,
                    alignedWordBlocks[wordIdx],
                    stripEmptyParagraphs,
                    stripEmptyTableRows
                  )
                ) {
                  return false;
                }
                wordIdx += 1;
              }

              return wordIdx === alignedWordBlocks.length;
            };
            const treesMatch = (
              reviewNodes: readonly Descendant[],
              wordNodes: readonly Descendant[],
              stripEmptyParagraphs: boolean,
              stripEmptyTableRows: boolean
            ): boolean =>
              normalizedBlocksMatch(
                normalizeTree(reviewNodes),
                normalizeTree(wordNodes),
                stripEmptyParagraphs,
                stripEmptyTableRows
              );

            const hasPendingMarks = (nodes: readonly Descendant[]): boolean =>
              nodes.some(
                (n) =>
                  ('authored' in n && n.authored !== undefined) ||
                  (ElementApi.isElement(n) && hasPendingMarks(n.children))
              );
            const hasAnyReviewRecords = (
              records: EditorDocumentRecords | undefined
            ): boolean =>
              Boolean(
                records &&
                Object.values(records).some(
                  (set) =>
                    Boolean(set) &&
                    typeof set === 'object' &&
                    Object.keys(set).length > 0
                )
              );
            const admitsZeroRevisionRecords = (
              records: EditorDocumentRecords | undefined
            ): boolean => {
              if (!records) return true;
              const decidedChanges = new Set<string>();
              const verdicts = records['authored-verdicts'];

              if (verdicts && typeof verdicts === 'object') {
                for (const entry of Object.values(verdicts)) {
                  if (
                    entry &&
                    typeof entry === 'object' &&
                    typeof (entry as Record<string, unknown>).change ===
                      'string'
                  ) {
                    decidedChanges.add(
                      (entry as Record<string, unknown>).change as string
                    );
                  }
                }
              }
              for (const [bucketKey, bucket] of Object.entries(records)) {
                if (
                  !bucket ||
                  typeof bucket !== 'object' ||
                  Object.keys(bucket).length === 0
                ) {
                  continue;
                }
                if (bucketKey === 'authored-verdicts') continue;
                if (bucketKey !== 'authored-events') return false;
                for (const entry of Object.values(bucket)) {
                  if (
                    !entry ||
                    typeof entry !== 'object' ||
                    typeof (entry as Record<string, unknown>).change !==
                      'string' ||
                    !decidedChanges.has(
                      (entry as Record<string, unknown>).change as string
                    )
                  ) {
                    return false;
                  }
                }
              }

              return true;
            };

            const hasWordRevisions = hasPendingMarks(nativeReview.children);

            if (
              !hasWordRevisions &&
              (hasReviewBindings ||
                hasPendingMarks(review.children) ||
                !admitsZeroRevisionRecords(review.records))
            ) {
              return false;
            }
            if (hasAnyReviewRecords(review.records)) {
              const liveChanges = new Set<string>();
              const liveCtxIds = new Set<string>();
              const collectOverRefs = (over: unknown): void => {
                if (!Array.isArray(over)) return;
                for (const item of over) {
                  if (Array.isArray(item)) {
                    collectOverRefs(item);
                    continue;
                  }
                  if (!item || typeof item !== 'object') continue;
                  const rec = item as Record<string, unknown>;

                  if (typeof rec.change === 'string') {
                    liveChanges.add(rec.change);
                  }
                  if (typeof rec.ctx === 'string') {
                    liveCtxIds.add(rec.ctx);
                  }
                  if (rec.member && typeof rec.member === 'object') {
                    const member = rec.member as Record<string, unknown>;

                    if (typeof member.change === 'string') {
                      liveChanges.add(member.change);
                    }
                    if (typeof member.ctx === 'string') {
                      liveCtxIds.add(member.ctx);
                    }
                  }
                }
              };
              const collectLiveRefs = (nodes: readonly Descendant[]): void => {
                for (const node of nodes) {
                  const record = node as Record<string, unknown>;

                  if (Array.isArray(record.authored)) {
                    for (const member of record.authored) {
                      if (
                        !member ||
                        typeof member !== 'object' ||
                        Array.isArray(member)
                      ) {
                        continue;
                      }
                      const entry = member as Record<string, unknown>;

                      if (typeof entry.change === 'string') {
                        liveChanges.add(entry.change);
                      }
                      if (typeof entry.ctx === 'string') {
                        liveCtxIds.add(entry.ctx);
                      }
                      collectOverRefs(entry.over);
                      if (
                        entry.kind === 'reserve' &&
                        entry.node &&
                        typeof entry.node === 'object' &&
                        !Array.isArray(entry.node)
                      ) {
                        collectLiveRefs([entry.node as Descendant]);
                      }
                    }
                  }
                  if (ElementApi.isElement(node)) {
                    collectLiveRefs(node.children);
                  }
                }
              };

              collectLiveRefs(review.children);

              const contexts = review.records?.['authored-contexts'];

              if (contexts && typeof contexts === 'object') {
                const reachableCtxIds = new Set<string>();
                const queue = [...liveCtxIds];

                while (queue.length > 0) {
                  const ctxId = queue.pop();

                  if (!ctxId || reachableCtxIds.has(ctxId)) continue;
                  const entry = contexts[ctxId];

                  if (!entry || typeof entry !== 'object') continue;
                  reachableCtxIds.add(ctxId);
                  const rec = entry as Record<string, unknown>;

                  if (typeof rec.base === 'string') queue.push(rec.base);
                  if (
                    rec.member &&
                    typeof rec.member === 'object' &&
                    typeof (rec.member as Record<string, unknown>).change ===
                      'string'
                  ) {
                    liveChanges.add(
                      (rec.member as Record<string, unknown>).change as string
                    );
                  }
                }
                for (const key of Object.keys(contexts)) {
                  if (!reachableCtxIds.has(key)) return false;
                }
              }

              const hasChangeIn = (
                set: Record<string, Record<string, unknown>> | undefined,
                allowed: ReadonlySet<string>
              ): boolean => {
                if (!set || typeof set !== 'object') return true;
                for (const entry of Object.values(set)) {
                  if (
                    !entry ||
                    typeof entry !== 'object' ||
                    Array.isArray(entry)
                  ) {
                    return false;
                  }
                  if (
                    typeof entry.change !== 'string' ||
                    !allowed.has(entry.change)
                  ) {
                    return false;
                  }
                }

                return true;
              };

              if (
                !hasChangeIn(
                  review.records?.['authored-reserves'],
                  liveChanges
                ) ||
                !hasChangeIn(review.records?.['authored-landed'], liveChanges)
              ) {
                return false;
              }

              const meta = review.records?.['authored-meta'];

              if (meta && typeof meta === 'object') {
                for (const changeId of Object.keys(meta)) {
                  if (!liveChanges.has(changeId)) return false;
                }
              }

              const events = review.records?.['authored-events'];
              const eventEntries =
                events && typeof events === 'object'
                  ? Object.values(events)
                  : [];
              const verdicts = review.records?.['authored-verdicts'];
              const allowedEventChanges = new Set<string>(liveChanges);

              if (verdicts && typeof verdicts === 'object') {
                for (const entry of Object.values(verdicts)) {
                  if (
                    !entry ||
                    typeof entry !== 'object' ||
                    Array.isArray(entry) ||
                    typeof entry.change !== 'string' ||
                    (entry.order !== undefined &&
                      (typeof entry.order !== 'number' ||
                        !Number.isSafeInteger(entry.order) ||
                        entry.order < 1 ||
                        entry.order > eventEntries.length))
                  ) {
                    return false;
                  }
                  allowedEventChanges.add(entry.change);
                }
              }

              const nodeAuthorsByChange = new Map<string, Set<string>>();
              const collectChangeAuthors = (value: unknown): void => {
                if (Array.isArray(value)) {
                  for (const item of value) collectChangeAuthors(item);

                  return;
                }
                if (!value || typeof value !== 'object') return;
                const rec = value as Record<string, unknown>;

                if (
                  typeof rec.change === 'string' &&
                  typeof rec.author === 'string'
                ) {
                  let set = nodeAuthorsByChange.get(rec.change);

                  if (!set) {
                    set = new Set();
                    nodeAuthorsByChange.set(rec.change, set);
                  }
                  set.add(rec.author);
                }
                if (Array.isArray(rec.authored)) {
                  collectChangeAuthors(rec.authored);
                }
                if (Array.isArray(rec.over)) collectChangeAuthors(rec.over);
                if (rec.member) collectChangeAuthors(rec.member);
                if (Array.isArray(rec.children)) {
                  collectChangeAuthors(rec.children);
                }
              };

              collectChangeAuthors(review.children);
              if (contexts && typeof contexts === 'object') {
                collectChangeAuthors(Object.values(contexts));
              }

              if (eventEntries.length > 0) {
                const scopeClocks = new Map<string, Set<number>>();

                for (const entry of eventEntries) {
                  if (
                    !entry ||
                    typeof entry !== 'object' ||
                    Array.isArray(entry) ||
                    typeof entry.author !== 'string' ||
                    typeof entry.change !== 'string' ||
                    !allowedEventChanges.has(entry.change) ||
                    typeof entry.scope !== 'string' ||
                    typeof entry.clock !== 'number' ||
                    !Number.isSafeInteger(entry.clock) ||
                    entry.clock < 1 ||
                    typeof entry.lamport !== 'number' ||
                    !Number.isSafeInteger(entry.lamport) ||
                    entry.lamport < 1 ||
                    entry.lamport > eventEntries.length
                  ) {
                    return false;
                  }
                  const expectedAuthors = nodeAuthorsByChange.get(entry.change);

                  if (expectedAuthors && !expectedAuthors.has(entry.author)) {
                    return false;
                  }
                  let clocks = scopeClocks.get(entry.scope);

                  if (!clocks) {
                    clocks = new Set<number>();
                    scopeClocks.set(entry.scope, clocks);
                  }
                  if (clocks.has(entry.clock)) return false;
                  clocks.add(entry.clock);
                }
                for (const entry of eventEntries) {
                  const rec = entry as Record<string, unknown>;
                  const scope = rec.scope as string;
                  const clock = rec.clock as number;
                  const scopeMax = scopeClocks.get(scope)?.size ?? 0;

                  if (clock > scopeMax) return false;
                  if (rec.vv && typeof rec.vv === 'object') {
                    for (const [seenScope, seenClock] of Object.entries(
                      rec.vv as Record<string, unknown>
                    )) {
                      if (
                        typeof seenClock !== 'number' ||
                        !Number.isSafeInteger(seenClock) ||
                        seenClock < 1 ||
                        seenClock > (scopeClocks.get(seenScope)?.size ?? 0)
                      ) {
                        return false;
                      }
                    }
                  }
                }
              }
            }

            const collectAuthoredAuthors = (
              nodes: readonly Descendant[],
              excludeKinds: ReadonlySet<string>,
              out = new Set<string>()
            ): Set<string> => {
              const addFromOver = (over: unknown): void => {
                if (!Array.isArray(over)) return;
                for (const item of over) {
                  if (Array.isArray(item)) {
                    addFromOver(item);
                    continue;
                  }
                  if (!item || typeof item !== 'object') continue;
                  const rec = item as Record<string, unknown>;

                  if (typeof rec.author === 'string') out.add(rec.author);
                  if (rec.member && typeof rec.member === 'object') {
                    const member = rec.member as Record<string, unknown>;

                    if (
                      typeof member.author === 'string' &&
                      (typeof member.kind !== 'string' ||
                        !excludeKinds.has(member.kind))
                    ) {
                      out.add(member.author);
                    }
                  }
                }
              };

              for (const node of nodes) {
                const record = node as Record<string, unknown>;

                if (Array.isArray(record.authored)) {
                  const movedStandingOf = excludeKinds.has('moved')
                    ? movedStandingOfMarks(record.authored)
                    : null;

                  for (const member of record.authored) {
                    if (
                      !member ||
                      typeof member !== 'object' ||
                      Array.isArray(member)
                    ) {
                      continue;
                    }
                    const entry = member as Record<string, unknown>;

                    if (
                      typeof entry.kind === 'string' &&
                      excludeKinds.has(entry.kind)
                    ) {
                      continue;
                    }
                    if (
                      movedStandingOf &&
                      entry.kind === 'insert' &&
                      typeof entry.change === 'string' &&
                      typeof entry.at === 'number' &&
                      movedStandingOf.has(
                        JSON.stringify([entry.change, entry.at])
                      )
                    ) {
                      continue;
                    }
                    if (typeof entry.author === 'string') {
                      out.add(entry.author);
                    }
                    addFromOver(entry.over);
                  }
                }
                if (ElementApi.isElement(node)) {
                  collectAuthoredAuthors(node.children, excludeKinds, out);
                }
              }

              return out;
            };
            const collectAuthorEditSegments = (
              nodes: readonly Descendant[],
              ancestorInsAuthors: ReadonlySet<string> = new Set(),
              ancestorDelAuthors: ReadonlySet<string> = new Set(),
              ancestorFormatAuthors: ReadonlySet<string> = new Set(),
              out = {
                del: new Map<string, string[]>(),
                dual: new Map<string, string[]>(),
                formatText: new Map<string, string[]>(),
                ins: new Map<string, string[]>(),
                touchedText: new Map<string, string[]>(),
                voids: new Map<string, number>(),
              },
              mapAuthor: (userId: string) => string = (userId) => userId
            ): {
              del: Map<string, string[]>;
              dual: Map<string, string[]>;
              formatText: Map<string, string[]>;
              ins: Map<string, string[]>;
              touchedText: Map<string, string[]>;
              voids: Map<string, number>;
            } => {
              const pushText = (
                map: Map<string, string[]>,
                key: string,
                text: string
              ) => {
                let list = map.get(key);

                if (!list) {
                  list = [];
                  map.set(key, list);
                }
                list.push(text);
              };
              const bumpVoid = (key: string) => {
                out.voids.set(key, (out.voids.get(key) ?? 0) + 1);
              };

              for (const node of nodes) {
                const record = node as Record<string, unknown>;
                const ownIns = new Set<string>();
                const ownDel = new Set<string>();
                const ownFormat = new Set<string>();

                if (Array.isArray(record.authored)) {
                  const movedStandingOf = movedStandingOfMarks(record.authored);
                  for (const member of record.authored) {
                    if (!member || typeof member !== 'object') continue;
                    const { at, author, change, kind } = member as Record<
                      string,
                      unknown
                    >;

                    if (typeof author !== 'string') continue;
                    const resolved = mapAuthor(author);

                    if (kind === 'insert') {
                      if (
                        typeof change === 'string' &&
                        typeof at === 'number' &&
                        movedStandingOf.has(JSON.stringify([change, at]))
                      ) {
                        continue;
                      }
                      ownIns.add(resolved);
                    } else if (kind === 'delete') ownDel.add(resolved);
                    else if (
                      kind === 'format' ||
                      kind === 'wrap' ||
                      kind === 'unwrap' ||
                      kind === 'as'
                    ) {
                      ownFormat.add(resolved);
                    }
                  }
                }
                const insAuthors =
                  ownIns.size > 0 ? ownIns : ancestorInsAuthors;
                const delAuthors =
                  ownDel.size > 0 ? ownDel : ancestorDelAuthors;
                const formatAuthors =
                  ownFormat.size > 0
                    ? new Set([...ancestorFormatAuthors, ...ownFormat])
                    : ancestorFormatAuthors;

                if (TextApi.isText(node)) {
                  if (node.text.length > 0) {
                    for (const author of insAuthors) {
                      pushText(out.touchedText, author, node.text);
                    }
                    for (const author of delAuthors) {
                      pushText(out.touchedText, author, node.text);
                    }
                    for (const author of formatAuthors) {
                      pushText(out.formatText, author, node.text);
                      pushText(out.touchedText, author, node.text);
                    }
                    if (insAuthors.size > 0 && delAuthors.size === 0) {
                      for (const author of insAuthors) {
                        pushText(out.ins, author, node.text);
                      }
                    } else if (delAuthors.size > 0 && insAuthors.size === 0) {
                      for (const author of delAuthors) {
                        pushText(out.del, author, node.text);
                      }
                    } else if (insAuthors.size > 0 && delAuthors.size > 0) {
                      for (const insAuthor of insAuthors) {
                        for (const delAuthor of delAuthors) {
                          pushText(
                            out.dual,
                            `${insAuthor}\0${delAuthor}`,
                            node.text
                          );
                        }
                      }
                    }
                  }
                } else {
                  const isVoidOrObj =
                    editorSchema.isVoid(node) || editorSchema.isObject(node);

                  if (isVoidOrObj) {
                    for (const author of insAuthors) {
                      bumpVoid(`${author}\0insert\0${node.type}`);
                      if (delAuthors.has(author)) {
                        bumpVoid(`${author}\0format\0${node.type}`);
                      }
                    }
                    for (const author of delAuthors) {
                      bumpVoid(`${author}\0delete\0${node.type}`);
                    }
                    for (const author of ownFormat) {
                      bumpVoid(`${author}\0format\0${node.type}`);
                    }
                  }
                  if (!editorSchema.isVoid(node)) {
                    collectAuthorEditSegments(
                      node.children,
                      insAuthors,
                      delAuthors,
                      isVoidOrObj ? ancestorFormatAuthors : formatAuthors,
                      out,
                      mapAuthor
                    );
                  }
                }
              }

              return out;
            };
            const segmentsOrderedInText = (
              segments: readonly string[],
              haystack: string
            ): boolean => {
              let offset = 0;

              for (const segment of segments) {
                const found = haystack.indexOf(segment, offset);

                if (found === -1) return false;
                offset = found + segment.length;
              }

              return true;
            };
            if (hasWordRevisions) {
              const nativeAuthors = collectAuthoredAuthors(
                nativeRawReview.children,
                new Set()
              );

              for (const author of wordRevisionAuthors) {
                nativeAuthors.add(author);
              }
              const reviewAuthors = collectAuthoredAuthors(
                review.children,
                new Set(['joined', 'moved'])
              );

              for (const author of reviewAuthors) {
                if (!nativeAuthors.has(resolveAuthorName(author))) return false;
              }
              const reviewAuthorText = collectAuthorEditSegments(
                review.children,
                new Set(),
                new Set(),
                new Set(),
                undefined,
                resolveAuthorName
              );
              const nativeAuthorText = collectAuthorEditSegments(
                nativeRawReview.children
              );

              for (const [author, segments] of reviewAuthorText.ins) {
                const nativeJoined = (
                  nativeAuthorText.ins.get(author) ?? []
                ).join('');

                if (!segmentsOrderedInText(segments, nativeJoined)) {
                  return false;
                }
              }
              for (const [author, segments] of reviewAuthorText.del) {
                const nativeJoined = (
                  nativeAuthorText.del.get(author) ?? []
                ).join('');

                if (!segmentsOrderedInText(segments, nativeJoined)) {
                  return false;
                }
              }
              for (const [pairKey, segments] of reviewAuthorText.dual) {
                const nativeJoined = (
                  nativeAuthorText.dual.get(pairKey) ?? []
                ).join('');

                if (!segmentsOrderedInText(segments, nativeJoined)) {
                  return false;
                }
              }
              for (const [author, segments] of reviewAuthorText.formatText) {
                const nativeTouched = (
                  nativeAuthorText.touchedText.get(author) ?? []
                ).join('');

                if (!segmentsOrderedInText(segments, nativeTouched)) {
                  return false;
                }
              }
              for (const [voidKey, count] of reviewAuthorText.voids) {
                let nativeCount = nativeAuthorText.voids.get(voidKey) ?? 0;

                if (nativeCount < count) {
                  const [author, kind, nodeType] = voidKey.split('\0');

                  if (kind === 'format') {
                    nativeCount += Math.min(
                      nativeAuthorText.voids.get(
                        `${author}\0insert\0${nodeType}`
                      ) ?? 0,
                      nativeAuthorText.voids.get(
                        `${author}\0delete\0${nodeType}`
                      ) ?? 0
                    );
                  }
                }
                if (nativeCount < count) {
                  return false;
                }
              }
            }

            const collectDualMarkedContent = (
              nodes: readonly Descendant[],
              ancestorIns = false,
              ancestorDel = false,
              out = {
                blocks: 0,
                currentSegment: '',
                segments: [] as string[],
                text: '',
              }
            ): {
              blocks: number;
              currentSegment: string;
              segments: string[];
              text: string;
            } => {
              const flushSegment = () => {
                if (out.currentSegment.length > 0) {
                  out.segments.push(out.currentSegment);
                  out.currentSegment = '';
                }
              };

              for (const node of nodes) {
                const record = node as Record<string, unknown>;
                let hasIns = ancestorIns;
                let hasDel = ancestorDel;

                if (Array.isArray(record.authored)) {
                  const movedStandingOf = movedStandingOfMarks(record.authored);
                  for (const member of record.authored) {
                    if (!member || typeof member !== 'object') continue;
                    const { at, change, kind } = member as Record<
                      string,
                      unknown
                    >;

                    if (kind === 'insert') {
                      if (
                        typeof change === 'string' &&
                        typeof at === 'number' &&
                        movedStandingOf.has(JSON.stringify([change, at]))
                      ) {
                        continue;
                      }
                      hasIns = true;
                    } else if (kind === 'delete') hasDel = true;
                  }
                }
                if (TextApi.isText(node)) {
                  if (hasIns && hasDel) {
                    if (node.text.length > 0) {
                      out.text += node.text;
                      out.currentSegment += node.text;
                    }
                  } else if (node.text.length > 0) {
                    flushSegment();
                  }
                } else {
                  const isInline = editorSchema.isInline(node);

                  if (!isInline) flushSegment();
                  const isVoidOrObj =
                    editorSchema.isVoid(node) || editorSchema.isObject(node);
                  const isEmptyDualBlock =
                    !isVoidOrObj &&
                    hasIns &&
                    hasDel &&
                    node.children.every(
                      (c) => TextApi.isText(c) && c.text.length === 0
                    );

                  if ((isVoidOrObj && hasIns && hasDel) || isEmptyDualBlock) {
                    out.blocks += 1;
                  }
                  if (!editorSchema.isVoid(node)) {
                    collectDualMarkedContent(
                      node.children,
                      hasIns,
                      hasDel,
                      out
                    );
                  }
                  if (!isInline) flushSegment();
                }
              }
              flushSegment();

              return out;
            };
            const dualSegmentsBacked = (
              reviewSegments: readonly string[],
              nativeSegments: readonly string[]
            ): boolean => {
              let segIndex = 0;
              let charOffset = 0;

              for (const segment of reviewSegments) {
                let matched = false;

                while (segIndex < nativeSegments.length) {
                  const found = nativeSegments[segIndex].indexOf(
                    segment,
                    charOffset
                  );

                  if (found !== -1) {
                    charOffset = found + segment.length;
                    matched = true;
                    break;
                  }
                  segIndex += 1;
                  charOffset = 0;
                }
                if (!matched) return false;
              }

              return true;
            };
            const reserveNodeHasUnbackedContent = (
              node: Descendant
            ): boolean => {
              if (TextApi.isText(node)) {
                return node.text.length > 0;
              }
              if (editorSchema.isVoid(node) || editorSchema.isObject(node)) {
                return true;
              }

              return node.children.some((child) =>
                reserveNodeHasUnbackedContent(child)
              );
            };
            const collectReserveNodes = (
              nodes: readonly Descendant[],
              out: Descendant[] = []
            ): Descendant[] => {
              for (const node of nodes) {
                const record = node as Record<string, unknown>;

                if (Array.isArray(record.authored)) {
                  for (const member of record.authored) {
                    if (
                      member &&
                      typeof member === 'object' &&
                      (member as Record<string, unknown>).kind === 'reserve' &&
                      (member as Record<string, unknown>).node &&
                      typeof (member as Record<string, unknown>).node ===
                        'object'
                    ) {
                      out.push(
                        (member as Record<string, unknown>).node as Descendant
                      );
                    }
                  }
                }
                if (ElementApi.isElement(node)) {
                  collectReserveNodes(node.children, out);
                }
              }

              return out;
            };

            const reviewDual = collectDualMarkedContent(review.children);
            const nativeDual = collectDualMarkedContent(nativeReview.children);

            if (
              reviewDual.text.length > nativeDual.text.length ||
              !dualSegmentsBacked(reviewDual.segments, nativeDual.segments) ||
              reviewDual.blocks > nativeDual.blocks
            ) {
              return false;
            }
            const reserveNodes = collectReserveNodes(review.children);
            const reserveRecordMap = review.records?.['authored-reserves'];

            if (reserveRecordMap && typeof reserveRecordMap === 'object') {
              for (const entry of Object.values(reserveRecordMap)) {
                if (
                  entry &&
                  typeof entry === 'object' &&
                  'node' in entry &&
                  entry.node &&
                  typeof entry.node === 'object'
                ) {
                  reserveNodes.push(entry.node as Descendant);
                }
              }
            }
            if (
              reserveNodes.some((node) => reserveNodeHasUnbackedContent(node))
            ) {
              return false;
            }

            return (
              treesMatch(
                fittedProposedDoc.children,
                proposed.children,
                false,
                hasWordRevisions
              ) &&
              treesMatch(
                fittedAcceptedDoc.children,
                fittedNativeAccepted,
                hasWordRevisions,
                hasWordRevisions
              )
            );
          },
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
          fitReportedDocument: (document, endpoints) => {
            const coalesced = coalesceAdjacentTextWithPoints(
              document.children,
              endpoints
            );
            const internalSchema = editorSchema as InternalEditorSchemaApi;
            const inputDoc: EditorDocumentValue = deriveDocumentValue(
              document,
              {
                children: coalesced.nodes as Value,
              }
            );
            const commentRanges = new Map<string, Range>();

            if (coalesced.ranges.length > 0) {
              const fitted = internalSchema.fitDocumentAndMapPositions(
                inputDoc,
                {
                  elementIds: 'mint',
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
              document: repaired.document as D,
            });
          },
          schemaIdentity: editorSchema.identity(),
        });
      })
  );
};

const VML_NAMESPACE = 'urn:schemas-microsoft-com:vml';
const WORD_WATERMARK_SHAPE_PREFIX = 'PowerPlusWaterMarkObject';

const readVmlOpacity = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  // VML fixed-point fractions end in `f` and scale by 65536.
  const value = trimmed.endsWith('f')
    ? Number.parseFloat(trimmed.slice(0, -1)) / 65_536
    : Number.parseFloat(trimmed);

  return Number.isFinite(value) ? value : undefined;
};

const readWordWatermark = (
  doc: XmlDocument | undefined
): PageWatermarkConfig | undefined => {
  if (!doc) return undefined;
  const shape = xmlElements(doc).find(
    (element) =>
      element.uri === VML_NAMESPACE &&
      element.local === 'shape' &&
      (xmlGetAttribute(element, 'id') ?? '').startsWith(
        WORD_WATERMARK_SHAPE_PREFIX
      )
  );

  if (!shape) return undefined;
  const children = xmlChildElements(shape);
  const textpath = children.find(
    (child) => child.uri === VML_NAMESPACE && child.local === 'textpath'
  );
  const text = xmlGetAttribute(textpath, 'string')?.trim();

  if (!text) return undefined;
  const fill = children.find(
    (child) => child.uri === VML_NAMESPACE && child.local === 'fill'
  );
  const fillColor = xmlGetAttribute(shape, 'fillcolor')?.trim();
  const rotationMatch = /(?:^|;)\s*rotation\s*:\s*(-?[\d.]+)/u.exec(
    xmlGetAttribute(shape, 'style') ?? ''
  );
  const rotation = rotationMatch?.[1] ? Number.parseFloat(rotationMatch[1]) : 0;
  const angleDeg = Number.isFinite(rotation)
    ? ((((rotation + 180) % 360) + 360) % 360) - 180
    : 0;
  const opacity = readVmlOpacity(xmlGetAttribute(fill, 'opacity'));

  return normalizeWatermarkConfig({
    angleDeg,
    ...(fillColor && /^#[\da-f]{6}$/iu.test(fillColor)
      ? { color: fillColor.toLowerCase() }
      : {}),
    enabled: true,
    layout: angleDeg === 0 ? 'banner' : 'diagonal',
    ...(opacity !== undefined ? { opacity } : {}),
    text,
  });
};

const parseOptionalXml = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string | undefined
): XmlDocument | undefined => {
  if (!part) return undefined;
  const bytes = entries.get(part);

  if (!bytes) return undefined;
  try {
    return parseXmlTree(decodeXml(bytes));
  } catch {
    return undefined;
  }
};

const reviewLoss = (message: string, part: string): DocxDiagnostic =>
  docxLossyContent({
    feature: 'authored-review',
    message,
    part,
  });

const readReviewPart = (
  entries: ReadonlyMap<string, Uint8Array>,
  customXmlParts: readonly string[]
): ReviewPart | null | undefined => {
  const candidates = new Set<string>(customXmlParts);

  for (const name of entries.keys()) {
    if (isCustomXmlItem(name)) candidates.add(name);
  }

  let matched: ReviewPart | null | undefined;
  let matchCount = 0;

  for (const part of candidates) {
    const bytes = entries.get(part);
    const doc = parseOptionalXml(entries, part);

    if (!doc || !bytes || doc.root.uri !== REVIEW_PART_NAMESPACE) continue;

    matchCount += 1;
    if (matchCount > 1) return null;
    const hasExtraRootAttr = doc.root.attributes.some(
      (attr) =>
        attr.uri !== XMLNS_NAMESPACE &&
        attr.name !== 'xmlns' &&
        attr.prefix !== 'xmlns'
    );

    if (
      doc.root.local !== 'review' ||
      hasExtraRootAttr ||
      xmlChildElements(doc.root).length > 0 ||
      decodeXml(bytes).includes('<!--')
    ) {
      return null;
    }
    matched = parseReviewPart(xmlTextContent(doc.root));
  }

  return matched;
};

type VerifiedReviewBindings = Readonly<{
  bindingBookmarks: ReadonlyMap<string, string>;
  bindings: ReadonlyMap<string, ReviewPartBinding>;
  records: EditorDocumentRecords | undefined;
}>;

const verifyReviewBindings = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  numberingDoc: XmlDocument | undefined,
  stylesDoc: XmlDocument | undefined,
  customXmlParts: readonly string[],
  diagnostics: DocxDiagnostic[]
): VerifiedReviewBindings | null => {
  const part = readReviewPart(entries, customXmlParts);

  if (part === undefined) return null;
  if (part === null) {
    diagnostics.push(
      reviewLoss(
        'The DOCX review part cannot be read, so its review facts are lost.',
        mainDocumentPart
      )
    );

    return null;
  }

  const names = new Set(part.bindings.map(({ name }) => name));
  const xmlBookmarks = reviewBindingBookmarks(mainDoc, names);
  const fingerprints = reviewBindingFingerprints(
    xmlBookmarks,
    reviewPackageKeys(
      mainDoc,
      {
        numbering: numberingDoc,
        relationships: parseOptionalXml(
          entries,
          relationshipPartFor(mainDocumentPart)
        ),
        styles: stylesDoc,
      },
      (path) => entries.get(path),
      mainDocumentPart
    )
  );
  const bindingBookmarks = new Map<string, string>();
  const bindings = new Map<string, ReviewPartBinding>();

  part.bindings.forEach((binding, index) => {
    const bookmark = xmlBookmarks.get(binding.name);

    if (
      bookmark?.start &&
      bookmark?.end &&
      fingerprints.get(binding.name) === binding.fingerprint
    ) {
      const id = String(index);

      bindingBookmarks.set(binding.name, id);
      bindings.set(id, binding);
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX changed the block that review binding ${binding.name} keeps, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  });

  return {
    bindingBookmarks,
    bindings,
    records: part.records,
  };
};

const readCommentRecords = (
  entries: ReadonlyMap<string, Uint8Array>,
  commentsPart: string | undefined,
  commentsExtendedPart: string | undefined,
  commentsIdsPart: string | undefined,
  commentsExtensiblePart: string | undefined,
  peoplePart: string | undefined,
  limits: DocxImportLimits
): Readonly<{
  elementsById: ReadonlyMap<string, XmlElement>;
  metadataById: ReadonlyMap<string, CommentMetadata>;
}> => {
  const metadataById = new Map<string, CommentMetadata>();
  const elementsById = new Map<string, XmlElement>();

  if (!commentsPart) return { elementsById, metadataById };
  const commentsDoc = parseOptionalXml(entries, commentsPart);

  if (!commentsDoc) return { elementsById, metadataById };
  const records = xmlElements(commentsDoc).filter((el) =>
    isWordElement(el, 'comment')
  );

  if (records.length > limits.maxComments) {
    throw new DocxPackageError({
      actual: records.length,
      code: 'limit-exceeded',
      limit: 'maxComments',
      maximum: limits.maxComments,
      message: 'DOCX exceeds maxComments.',
      severity: 'error',
    });
  }

  const idByParagraph = new Map<string, string>();
  const paraIdsByCommentId = new Map<string, readonly string[]>();

  for (const record of records) {
    const id = wordAttr(record, 'id');
    const paragraphs = xmlElements(record).filter((el) =>
      isWordElement(el, 'p')
    );
    const paraIds: string[] = [];

    for (const paragraph of paragraphs) {
      const paraId = xmlGetAttribute(paragraph, 'paraId');

      if (paraId) {
        paraIds.push(paraId);
        if (id) idByParagraph.set(paraId, id);
      }
    }

    if (id) {
      elementsById.set(id, record);
      paraIdsByCommentId.set(id, paraIds);
    }
  }

  const extendedByParagraph = new Map<
    string,
    Readonly<{ done: boolean | null; parent: string | null }>
  >();
  const extendedDoc = parseOptionalXml(entries, commentsExtendedPart);

  if (extendedDoc) {
    for (const item of xmlElements(extendedDoc)) {
      if (item.local !== 'commentEx') continue;
      const paraId = xmlGetAttribute(item, 'paraId');

      if (!paraId) continue;
      const done = xmlGetAttribute(item, 'done');

      extendedByParagraph.set(paraId, {
        done: done === undefined ? null : done === '1' || done === 'true',
        parent: xmlGetAttribute(item, 'paraIdParent') ?? null,
      });
    }
  }

  const durableByParagraph = new Map<string, string>();
  const idsDoc = parseOptionalXml(entries, commentsIdsPart);

  if (idsDoc) {
    for (const item of xmlElements(idsDoc)) {
      if (item.local !== 'commentId') continue;
      const paraId = xmlGetAttribute(item, 'paraId');
      const durableId = xmlGetAttribute(item, 'durableId');

      if (paraId && durableId) durableByParagraph.set(paraId, durableId);
    }
  }

  const dateUtcByDurableId = new Map<string, string>();
  const reactionsByDurableId = new Map<
    string,
    readonly DocxCommentReaction[]
  >();
  const extensibleDoc = parseOptionalXml(entries, commentsExtensiblePart);

  if (extensibleDoc) {
    for (const item of xmlElements(extensibleDoc)) {
      if (item.local !== 'commentExtensible') continue;
      const durableId = xmlGetAttribute(item, 'durableId');
      const dateUtc = xmlGetAttribute(item, 'dateUtc');

      if (!durableId) continue;
      const normalizedDurableId = durableId.toUpperCase();

      if (dateUtc) {
        dateUtcByDurableId.set(normalizedDurableId, dateUtc);
      }
      const parsedReactions: DocxCommentReaction[] = [];

      for (const descendant of xmlElements(item)) {
        if (descendant.local !== 'reaction') continue;
        const emoji = xmlGetAttribute(descendant, 'emoji')?.trim();

        if (!emoji) continue;
        const authorName = xmlGetAttribute(descendant, 'author')?.trim();
        const authorInitials = xmlGetAttribute(descendant, 'initials')?.trim();
        const reactionDateRaw = xmlGetAttribute(descendant, 'dateUtc')?.trim();
        const parsedReactionDate = reactionDateRaw
          ? Date.parse(reactionDateRaw)
          : Number.NaN;
        const reactionUserId = xmlGetAttribute(descendant, 'userId')?.trim();

        parsedReactions.push(
          Object.freeze({
            ...(authorName
              ? {
                  author: Object.freeze({
                    ...(authorInitials ? { initials: authorInitials } : {}),
                    name: authorName,
                  }),
                }
              : {}),
            ...(Number.isFinite(parsedReactionDate)
              ? { createdAt: new Date(parsedReactionDate).toISOString() }
              : {}),
            emoji,
            ...(reactionUserId ? { userId: reactionUserId } : {}),
          })
        );
      }
      if (parsedReactions.length > 0) {
        reactionsByDurableId.set(
          normalizedDurableId,
          Object.freeze(parsedReactions)
        );
      }
    }
  }

  const peopleByUserId = new Map<string, string>();
  const peopleDoc = parseOptionalXml(entries, peoplePart);

  if (peopleDoc) {
    for (const person of xmlElements(peopleDoc)) {
      if (person.local !== 'person') continue;
      const authorName = xmlGetAttribute(person, 'author');

      if (!authorName) continue;
      for (const child of xmlChildElements(person)) {
        if (child.local !== 'presenceInfo') continue;
        const userId = xmlGetAttribute(child, 'userId');

        if (userId) peopleByUserId.set(userId, authorName);
      }
    }
  }

  for (const record of records) {
    const id = wordAttr(record, 'id');

    if (!id) continue;
    const paraIds = paraIdsByCommentId.get(id) ?? [];
    const reversedParaIds = [...paraIds].reverse();
    const extension = reversedParaIds
      .map((pid) => extendedByParagraph.get(pid))
      .find((item) => item !== undefined);
    const durableId =
      reversedParaIds
        .map((pid) => durableByParagraph.get(pid))
        .find((item) => item !== undefined) ?? null;
    const rawAuthor = wordAttr(record, 'author');
    const author = rawAuthor
      ? (peopleByUserId.get(rawAuthor) ?? rawAuthor)
      : undefined;
    const initials = wordAttr(record, 'initials');
    const extensibleDateUtc = durableId
      ? dateUtcByDurableId.get(durableId.toUpperCase())
      : undefined;
    const parsedUtcDate = extensibleDateUtc
      ? Date.parse(extensibleDateUtc)
      : Number.NaN;
    const date = wordAttr(record, 'date');
    const parsedFallbackDate = date ? Date.parse(date) : Number.NaN;
    const createdAt = Number.isFinite(parsedUtcDate)
      ? new Date(parsedUtcDate).toISOString()
      : Number.isFinite(parsedFallbackDate)
        ? new Date(parsedFallbackDate).toISOString()
        : null;

    const extensibleReactions = durableId
      ? reactionsByDurableId.get(durableId.toUpperCase())
      : undefined;

    metadataById.set(id, {
      author: author
        ? { ...(initials ? { initials } : {}), name: author }
        : null,
      createdAt,
      durableId,
      id,
      parentId: extension?.parent
        ? (idByParagraph.get(extension.parent) ?? null)
        : null,
      ...(extensibleReactions ? { reactions: extensibleReactions } : {}),
      resolved: extension?.done ?? null,
    });
  }

  return { elementsById, metadataById };
};

const collectTextLeavesWithPaths = (
  nodes: readonly Descendant[],
  basePath: Path = []
): Array<{ path: Path; text: string }> => {
  const result: Array<{ path: Path; text: string }> = [];

  nodes.forEach((node, index) => {
    const path = [...basePath, index];

    if (TextApi.isText(node)) {
      result.push({ path, text: node.text });
    } else {
      result.push(...collectTextLeavesWithPaths(node.children, path));
    }
  });

  return result;
};

const startsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset >= from && offset < from + length : offset === from;

const endsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset > from && offset <= from + length : offset === from;

const movedStandingOfMarks = (
  authored: readonly unknown[]
): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const member of authored) {
    if (
      member &&
      typeof member === 'object' &&
      (member as Record<string, unknown>).kind === 'moved' &&
      typeof (member as Record<string, unknown>).of === 'string'
    ) {
      out.add((member as Record<string, unknown>).of as string);
    }
  }

  return out;
};

const nodesHoldPendingAuthoredMarks = (
  nodes: readonly Descendant[],
  ignoreJoinedOnly = false
): boolean =>
  nodes.some((node) => {
    if ('authored' in node && node.authored !== undefined) {
      if (!ignoreJoinedOnly) return true;
      if (Array.isArray(node.authored)) {
        const movedStandingOf = movedStandingOfMarks(node.authored);
        const hasRealMark = node.authored.some((entry) => {
          if (!entry || typeof entry !== 'object') return true;
          const { at, change, kind } = entry as Record<string, unknown>;

          if (kind === 'joined' || kind === 'end' || kind === 'moved') {
            return false;
          }
          if (
            kind === 'insert' &&
            typeof change === 'string' &&
            typeof at === 'number' &&
            movedStandingOf.has(JSON.stringify([change, at]))
          ) {
            return false;
          }

          return true;
        });

        if (hasRealMark) return true;
      } else {
        return true;
      }
    }

    return (
      ElementApi.isElement(node) &&
      nodesHoldPendingAuthoredMarks(node.children, ignoreJoinedOnly)
    );
  });

const mapBodySpansThroughDecoded = (
  bodySpans: readonly DocxRawBodySpan[],
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>
): readonly DocxRawBodySpan[] => {
  const mapped: DocxRawBodySpan[] = [];
  let cursor = 0;

  for (const span of bodySpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
        const range = nodeRangeByBlock[idx];

        if (!range) continue;
        if (range.start < minStart) minStart = range.start;
        if (range.end > maxEnd) maxEnd = range.end;
      }
      if (maxEnd < 0) {
        blockStart = cursor;
        blockEnd = cursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        cursor = maxEnd;
      }
    } else {
      blockStart = cursor;
      blockEnd = cursor;
    }

    const prev = mapped.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mapped[mapped.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mapped.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return Object.freeze(mapped);
};

const substituteReviewBindings = (
  decoded: DecodedStoryResult,
  review: VerifiedReviewBindings,
  mainDocumentPart: string,
  diagnostics: DocxDiagnostic[],
  inputSpans: readonly DocxRawBodySpan[]
): Readonly<{
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  hasUnbackedPendingMarks: boolean;
  nodes: readonly Descendant[];
  spans: readonly DocxRawBodySpan[];
}> => {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();

  decoded.nodes.forEach((node, index) => {
    const ids = decoded.bindingIdsByBlock.get(node);

    if (!ids) return;
    for (const id of ids) {
      if (!starts.has(id)) starts.set(id, index);
      ends.set(id, index);
    }
  });

  const ranges: Array<{ from: number; nodes: Value; to: number }> = [];

  for (const [id, binding] of review.bindings) {
    const from = starts.get(id);
    const to = ends.get(id);

    if (from !== undefined && to !== undefined && from <= to) {
      ranges.push({ from, nodes: binding.nodes, to });
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX conversion lost the place of review binding ${binding.name}, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  }

  const groups: Array<{ from: number; nodes: Descendant[]; to: number }> = [];

  for (const range of ranges.toSorted((a, b) => a.from - b.from)) {
    const last = groups.at(-1);

    if (last && range.from <= last.to) {
      last.nodes.push(...range.nodes);
      last.to = Math.max(last.to, range.to);
    } else {
      groups.push({ ...range, nodes: [...range.nodes] });
    }
  }

  // `''` encodes an id-less stored list (unset `listId` on unreplaced siblings).
  const decodedToStoredListId = new Map<string, string | null>();
  const decodedToStoredListLevels = new Map<
    string,
    Readonly<Record<string, unknown>> | null
  >();
  const recordListIdPair = (
    storedNode: Readonly<Record<string, unknown>>,
    decodedNode: Readonly<Record<string, unknown>>
  ) => {
    const decodedId = decodedNode.listId;

    if (typeof decodedId !== 'string' || decodedId.length === 0) return;
    const rawStoredId = storedNode.listId;
    const storedId =
      typeof rawStoredId === 'string' && rawStoredId.length > 0
        ? rawStoredId
        : '';

    if (storedId !== decodedId) {
      const existing = decodedToStoredListId.get(decodedId);

      if (existing === undefined) {
        decodedToStoredListId.set(decodedId, storedId);
      } else if (existing !== storedId) {
        decodedToStoredListId.set(decodedId, null);
      }
    }

    const storedLevels = storedNode.listLevels;

    if (
      storedLevels &&
      typeof storedLevels === 'object' &&
      !Array.isArray(storedLevels)
    ) {
      const levelsKey = `${decodedId}\0${String(storedNode.listType)}`;
      const existingLevels = decodedToStoredListLevels.get(levelsKey);

      if (existingLevels === undefined) {
        decodedToStoredListLevels.set(
          levelsKey,
          storedLevels as Readonly<Record<string, unknown>>
        );
      } else if (
        existingLevels !== null &&
        JSON.stringify(existingLevels) !== JSON.stringify(storedLevels)
      ) {
        decodedToStoredListLevels.set(levelsKey, null);
      }
    }
  };
  const pairNodeTrees = (
    storedNodes: readonly Descendant[],
    decodedNodes: readonly Descendant[]
  ): void => {
    if (storedNodes.length === decodedNodes.length) {
      for (let i = 0; i < storedNodes.length; i += 1) {
        const storedRaw = storedNodes[i];
        const decodedRaw = decodedNodes[i];

        if (
          !ElementApi.isElement(storedRaw) ||
          !ElementApi.isElement(decodedRaw)
        ) {
          continue;
        }
        const storedNode = storedRaw as Readonly<Record<string, unknown>>;
        const decodedNode = decodedRaw as Readonly<Record<string, unknown>>;

        if (
          typeof storedNode.listType === 'string' &&
          storedNode.listType === decodedNode.listType
        ) {
          recordListIdPair(storedNode, decodedNode);
        }
        if (storedRaw.children.length > 0 && decodedRaw.children.length > 0) {
          pairNodeTrees(storedRaw.children, decodedRaw.children);
        }
      }

      return;
    }

    for (const storedRaw of storedNodes) {
      if (!ElementApi.isElement(storedRaw)) continue;
      const storedNode = storedRaw as Readonly<Record<string, unknown>>;

      if (typeof storedNode.listType !== 'string') continue;
      const matchingDecoded = decodedNodes.filter((candidateRaw) => {
        if (!ElementApi.isElement(candidateRaw)) return false;
        const candidate = candidateRaw as Readonly<Record<string, unknown>>;

        return (
          candidate.listType === storedNode.listType &&
          typeof candidate.listId === 'string' &&
          candidate.listId.length > 0
        );
      });
      const uniqueDecodedIds = new Set(
        matchingDecoded.map(
          (candidate) =>
            (candidate as Readonly<Record<string, unknown>>).listId as string
        )
      );

      if (uniqueDecodedIds.size === 1) {
        recordListIdPair(storedNode, matchingDecoded[0]);
      }
    }
  };

  for (const group of groups) {
    pairNodeTrees(group.nodes, decoded.nodes.slice(group.from, group.to + 1));
  }

  const unreplacedDecodedListIds = new Set<string>();
  let hasUnreplacedIdlessList = false;
  const collectDecodedListIds = (node: Descendant): void => {
    if (!ElementApi.isElement(node)) return;
    const record = node as Readonly<Record<string, unknown>>;

    if (typeof record.listId === 'string' && record.listId.length > 0) {
      unreplacedDecodedListIds.add(record.listId);
    } else if (typeof record.listType === 'string') {
      hasUnreplacedIdlessList = true;
    }
    for (const child of node.children) {
      collectDecodedListIds(child);
    }
  };

  {
    let scanCursor = 0;

    for (const group of groups) {
      for (let i = scanCursor; i < group.from; i += 1) {
        collectDecodedListIds(decoded.nodes[i]);
      }
      scanCursor = group.to + 1;
    }
    for (let i = scanCursor; i < decoded.nodes.length; i += 1) {
      collectDecodedListIds(decoded.nodes[i]);
    }
  }

  const targetStoredCounts = new Map<string, number>();

  for (const storedId of decodedToStoredListId.values()) {
    if (storedId !== null) {
      targetStoredCounts.set(
        storedId,
        (targetStoredCounts.get(storedId) ?? 0) + 1
      );
    }
  }

  const listIdRemap = new Map<string, string>();

  for (const [decodedId, storedId] of decodedToStoredListId) {
    if (storedId === null) continue;
    if (storedId === '') {
      if (!hasUnreplacedIdlessList && targetStoredCounts.get('') === 1) {
        listIdRemap.set(decodedId, '');
      }
    } else if (!unreplacedDecodedListIds.has(storedId)) {
      listIdRemap.set(decodedId, storedId);
    }
  }

  const remapUnreplacedNodeListId = (node: Descendant): Descendant => {
    if (
      (listIdRemap.size === 0 && decodedToStoredListLevels.size === 0) ||
      !ElementApi.isElement(node)
    ) {
      return node;
    }
    const record = node as Readonly<Record<string, unknown>>;
    const decodedListId =
      typeof record.listId === 'string' && record.listId.length > 0
        ? record.listId
        : undefined;
    const mappedListId =
      decodedListId !== undefined ? listIdRemap.get(decodedListId) : undefined;
    const restoredLevels =
      decodedListId !== undefined && typeof record.listType === 'string'
        ? decodedToStoredListLevels.get(`${decodedListId}\0${record.listType}`)
        : undefined;
    let childrenChanged = false;
    const nextChildren = node.children.map((child) => {
      const mappedChild = remapUnreplacedNodeListId(child);

      if (mappedChild !== child) childrenChanged = true;

      return mappedChild;
    });

    if (mappedListId === undefined && !restoredLevels && !childrenChanged) {
      return node;
    }

    const nextNode: Record<string, unknown> = {
      ...node,
      children: nextChildren,
    };

    if (mappedListId === '') {
      delete nextNode.listId;
    } else if (mappedListId !== undefined) {
      nextNode.listId = mappedListId;
    }

    if (restoredLevels) {
      nextNode.listLevels = restoredLevels;
      const depthKey = String(
        typeof record.indent === 'number' && record.indent > 0
          ? record.indent
          : 1
      );
      const levelEntry = restoredLevels[depthKey];
      const levelStyle =
        levelEntry &&
        typeof levelEntry === 'object' &&
        !Array.isArray(levelEntry)
          ? (levelEntry as Record<string, unknown>).style
          : undefined;

      if (typeof levelStyle === 'string' && record.listStyle === levelStyle) {
        delete nextNode.listStyle;
      }
    }

    return nextNode as Descendant;
  };

  const resultNodes: Descendant[] = [];
  const blockIndexMap = new Map<number, number>();
  const groupRecords: Array<{
    from: number;
    resultStart: number;
    sourceLeaves: Array<{ path: Path; start: number; text: string }>;
    sourceText: string;
    targetLeaves: Array<{ path: Path; start: number; text: string }>;
    targetText: string;
    to: number;
  }> = [];
  let cursor = 0;
  let hasUnbackedPendingMarks = false;

  for (const group of groups) {
    for (let i = cursor; i < group.from; i += 1) {
      blockIndexMap.set(i, resultNodes.length);
      resultNodes.push(remapUnreplacedNodeListId(decoded.nodes[i]));
    }
    const resultStart = resultNodes.length;
    const replacedNodes = decoded.nodes.slice(group.from, group.to + 1);
    const restoredNodes = group.nodes;

    if (
      nodesHoldPendingAuthoredMarks(restoredNodes, true) &&
      !nodesHoldPendingAuthoredMarks(replacedNodes)
    ) {
      hasUnbackedPendingMarks = true;
    }
    const rawSourceLeaves = collectTextLeavesWithPaths(replacedNodes).map(
      (entry) => ({
        ...entry,
        path: [entry.path[0] + group.from, ...entry.path.slice(1)],
      })
    );
    let sourceOffset = 0;
    const sourceLeaves = rawSourceLeaves.map((entry) => {
      const start = sourceOffset;

      sourceOffset += entry.text.length;

      return { ...entry, start };
    });
    const rawTargetLeaves = collectTextLeavesWithPaths(restoredNodes).map(
      (entry) => ({
        ...entry,
        path: [entry.path[0] + resultStart, ...entry.path.slice(1)],
      })
    );
    let targetOffset = 0;
    const targetLeaves = rawTargetLeaves.map((entry) => {
      const start = targetOffset;

      targetOffset += entry.text.length;

      return { ...entry, start };
    });

    groupRecords.push({
      from: group.from,
      resultStart,
      sourceLeaves,
      sourceText: sourceLeaves.map((l) => l.text).join(''),
      targetLeaves,
      targetText: targetLeaves.map((l) => l.text).join(''),
      to: group.to,
    });
    resultNodes.push(...restoredNodes);
    cursor = group.to + 1;
  }
  for (let i = cursor; i < decoded.nodes.length; i += 1) {
    blockIndexMap.set(i, resultNodes.length);
    resultNodes.push(remapUnreplacedNodeListId(decoded.nodes[i]));
  }

  const pathEquals = (left: Path, right: Path) =>
    left.length === right.length &&
    left.every((value, index) => value === right[index]);

  const remappedEndpoints = new Map<
    string,
    Readonly<{ end?: Point; start?: Point }>
  >();

  for (const [id, endpoint] of decoded.endpoints) {
    let startTargetLeafIndex: number | undefined;
    let startAbsoluteOffset: number | undefined;

    const remapPoint = (
      pt: Point | undefined,
      isEnd: boolean
    ): Point | undefined => {
      if (!pt || pt.path.length === 0) return pt;
      const oldTop = pt.path[0];
      const nextTop = blockIndexMap.get(oldTop);

      if (nextTop !== undefined) {
        return { offset: pt.offset, path: [nextTop, ...pt.path.slice(1)] };
      }

      const group = groupRecords.find(
        (candidate) => oldTop >= candidate.from && oldTop <= candidate.to
      );

      if (!group || group.sourceText !== group.targetText) return undefined;
      const sourceLeaf = group.sourceLeaves.find((leaf) =>
        pathEquals(leaf.path, pt.path)
      );

      if (!sourceLeaf || group.targetLeaves.length === 0) return undefined;
      const absoluteOffset = sourceLeaf.start + pt.offset;
      const found =
        isEnd &&
        startTargetLeafIndex !== undefined &&
        startAbsoluteOffset === absoluteOffset
          ? startTargetLeafIndex
          : group.targetLeaves.findIndex((leaf) =>
              (isEnd ? endsInSpan : startsInSpan)(
                leaf.start,
                leaf.text.length,
                absoluteOffset
              )
            );
      const targetIndex =
        found === -1 ? (isEnd ? 0 : group.targetLeaves.length - 1) : found;
      const targetLeaf = group.targetLeaves[targetIndex];

      if (!isEnd) {
        startTargetLeafIndex = targetIndex;
        startAbsoluteOffset = absoluteOffset;
      }

      return {
        offset: Math.max(
          0,
          Math.min(targetLeaf.text.length, absoluteOffset - targetLeaf.start)
        ),
        path: targetLeaf.path,
      };
    };

    const nextStart = remapPoint(endpoint.start, false);
    const nextEnd = remapPoint(endpoint.end, true);
    const nextRef = remapPoint(endpoint.ref, false);

    remappedEndpoints.set(id, {
      ...(nextEnd ? { end: nextEnd } : {}),
      ...(nextRef ? { ref: nextRef } : {}),
      ...(nextStart ? { start: nextStart } : {}),
    });
  }

  const mappedSpans: DocxRawBodySpan[] = [];
  let spanCursor = 0;

  for (const span of inputSpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let i = span.blockStart; i < span.blockEnd; i += 1) {
        const direct = blockIndexMap.get(i);

        if (direct !== undefined) {
          if (direct < minStart) minStart = direct;
          if (direct + 1 > maxEnd) maxEnd = direct + 1;
          continue;
        }
        const groupRecord = groupRecords.find(
          (record) => i >= record.from && i <= record.to
        );

        if (groupRecord) {
          const groupIdx = groupRecords.indexOf(groupRecord);
          const groupNodeCount = groups[groupIdx]?.nodes.length ?? 0;

          if (groupRecord.resultStart < minStart) {
            minStart = groupRecord.resultStart;
          }
          if (groupRecord.resultStart + groupNodeCount > maxEnd) {
            maxEnd = groupRecord.resultStart + groupNodeCount;
          }
        }
      }
      if (maxEnd < 0) {
        blockStart = spanCursor;
        blockEnd = spanCursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        spanCursor = maxEnd;
      }
    } else {
      blockStart = spanCursor;
      blockEnd = spanCursor;
    }

    const prev = mappedSpans.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mappedSpans[mappedSpans.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mappedSpans.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return {
    endpoints: remappedEndpoints,
    hasUnbackedPendingMarks,
    nodes: resultNodes,
    spans: Object.freeze(mappedSpans),
  };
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
      ? (cause.diagnostics[0]?.message ?? cause.message).trim()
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

const replacePlaceholderImageUrls = <T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
  seen = new Map<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const existing = seen.get(value);

  if (existing !== undefined) {
    return existing as T;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array<unknown>(value.length);

    seen.set(value, mapped);
    for (let i = 0; i < value.length; i += 1) {
      const nextItem = replacePlaceholderImageUrls(
        value[i],
        replacements,
        seen
      );

      mapped[i] = nextItem;
      if (nextItem !== value[i]) changed = true;
    }

    return (changed ? Object.freeze(mapped) : value) as T;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  const clone: Record<string, unknown> = {};

  seen.set(value, clone);
  for (const key of Object.keys(record)) {
    const prop = record[key];

    if (key === 'url' && typeof prop === 'string') {
      const nextUrl = replacements.get(prop);

      if (nextUrl !== undefined) {
        clone[key] = nextUrl;
        changed = true;
        continue;
      }
    }
    const nextProp = replacePlaceholderImageUrls(prop, replacements, seen);

    clone[key] = nextProp;
    if (nextProp !== prop) changed = true;
  }

  return (changed ? Object.freeze(clone) : value) as T;
};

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
      decodedProposed.endpoints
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
        decodedReview.endpoints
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
            substituted.endpoints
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
        decodedStory.endpoints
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
        ...(nextRoots
          ? { roots: nextRoots as EditorDocumentValue<V>['roots'] }
          : {}),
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

      if (!isBlobUri(uri) || !decideUrl('image', uri).ok) {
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
        resultChildren: resultDocument.children,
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
  source: ArrayBuffer | Blob,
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
  source: ArrayBuffer | Blob,
  options: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (!(source instanceof ArrayBuffer) && !(source instanceof Blob)) {
    throw new TypeError('DOCX import requires an ArrayBuffer or Blob source.');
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
