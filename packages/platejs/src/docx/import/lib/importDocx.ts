import { projectAuthoredDocument } from '../../../authored/projection-document';
import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  type Plugin,
  type Point,
  type Range,
} from '../../../core';
import { abortReason, throwIfDocxAborted } from '../../internal/abort';
import type {
  DocxImportNodeKind,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
} from '../../internal/docxPackage';
import { coalesceAdjacentText } from '../../internal/listAndTableHelpers.internal';
import {
  assertDetachedPlugins,
  type CompiledEditorSchema,
  createPluginFormatOperationContext,
  dequal,
  deriveDocumentValue,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  getCompiledPlateModel,
  getPlateNodeMappingContributions,
  getPlateRuntime,
  type InternalEditorSchemaApi,
  repairLocation,
  resolveLossPolicy,
  type Value,
  withPlateFormatCompilation,
} from '../../internal/plateAdapter.internal';
import { retainDocxSource } from '../../internal/source';
import {
  describeDocxSourceViolation,
  type DocxSourceViolation,
} from '../../internal/sourceEligibility';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
  DocxWarningDiagnostic,
} from '../../internal/types';
import {
  createAbortError,
  failed,
  importBoundedDocx,
} from './importDocxBounded.internal';
import {
  type DocxBlobSink,
  type DocxImportOutcome,
  type DocxImportPageChrome,
  type DocxImportTarget,
  type DocxSchemaRepairDiagnostic,
  type DocxStoryTargetContext,
  type FormatOperationContext,
  type MarkDecoderEntry,
  type PropertyDecoderEntry,
  rootValue,
  type TryDecodeElement,
} from './importDocxReview.internal';
import {
  createDocxFormatReporter,
  decodeDocxStory,
} from './importDocxStory.internal';
import {
  type ElementDecoderEntry,
  verifyRestoredReviewDocument,
} from './verifyRestoredReview';

export { DocxSource } from '../../internal/source';
export {
  type DocxCommentReaction,
  type DocxCommentUser,
  fromDocxComments,
  type ImportedDocxComments,
} from './docxComments';
export type {
  DocxBlobSink,
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxImportPageChrome,
  DocxSourceLocation,
  DocxWarningDiagnostic,
};

/** Options for importing a DOCX binary into a Plate document. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    blobInlineThresholdBytes?: number;
    blobs?: DocxBlobSink;
    getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins: readonly Plugin[];
    schema?: EditorApplicationSchema;
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{ retainSource: true }>
      : Readonly<{ retainSource?: TRetainSource }>);

/** Result of importing a DOCX binary into a Plate document. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  DocxImportOutcome<TRetainSource, Value>;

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

const withoutKeys = (
  nodes: readonly Descendant[],
  keys: ReturnType<typeof generatedKeysOf>
): Descendant[] =>
  nodes.map((node) => {
    const own = isTextNode(node) ? keys.text : keys.element;
    const kept = Object.fromEntries(
      Object.entries(node).filter(([k]) => !own.has(k))
    );

    return (
      isElementNode(node)
        ? { ...kept, children: withoutKeys(node.children, keys) }
        : kept
    ) as Descendant;
  });

const textFormatOf = (node: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(node).filter(([k, v]) => k !== 'text' && v !== undefined)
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
  type PathEntry = { id: string; kind: 'end' | 'start'; offset: number };
  const byPath = new Map<string, PathEntry[]>();
  const addEntry = (pt: Point, id: string, kind: 'end' | 'start') => {
    const key = JSON.stringify(pt.path);
    const list = byPath.get(key);

    if (list) list.push({ id, kind, offset: pt.offset });
    else byPath.set(key, [{ id, kind, offset: pt.offset }]);
  };

  for (const [id, ep] of endpoints) {
    const start = ep.start ?? ep.ref;
    const end = ep.end ?? ep.ref;

    if (!start || !end) continue;
    addEntry(start, id, 'start');
    addEntry(end, id, 'end');
  }
  const mapped = new Map<string, { end?: Point; start?: Point }>();
  const record = (path: Path, baseOffset: number, key: string) => {
    for (const e of byPath.get(key) ?? []) {
      const cur = mapped.get(e.id) ?? {};

      cur[e.kind] = { offset: baseOffset + e.offset, path };
      mapped.set(e.id, cur);
    }
  };
  const visit = (
    items: readonly Descendant[],
    oldParent: Path,
    newParent: Path
  ): Descendant[] => {
    const out: Descendant[] = [];

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const oldPath = [...oldParent, i];
      const oldKey = JSON.stringify(oldPath);

      if (isTextNode(item)) {
        const prev = out.at(-1);

        if (
          prev &&
          isTextNode(prev) &&
          dequal(textFormatOf(prev), textFormatOf(item))
        ) {
          const baseOffset = prev.text.length;

          out[out.length - 1] = { ...prev, text: prev.text + item.text };
          record([...newParent, out.length - 1], baseOffset, oldKey);
          continue;
        }
        out.push(item);
        record([...newParent, out.length - 1], 0, oldKey);
      } else {
        out.push({
          ...item,
          children: visit(item.children, oldPath, [...newParent, out.length]),
        });
      }
    }

    return out;
  };
  const coalesced = visit(nodes, [], []);
  const ranges: Array<readonly [string, Range]> = [];

  for (const [id, ep] of mapped) {
    if (ep.start && ep.end) {
      ranges.push([id, { anchor: ep.start, focus: ep.end }]);
    }
  }

  return { nodes: coalesced, ranges };
};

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

const upsertBy = <T>(
  list: T[],
  entry: T,
  match: (item: T) => boolean,
  moveToEnd = false
) => {
  const idx = list.findIndex(match);

  if (idx === -1) list.push(entry);
  else if (moveToEnd) {
    list.splice(idx, 1);
    list.push(entry);
  } else {
    list[idx] = entry;
  }
};

const collectDocxDecoders = (editor: Editor) => {
  const elementDecoders = new Map<DocxImportNodeKind, ElementDecoderEntry[]>();
  const markDecoders = new Map<keyof DocxRunMarks, MarkDecoderEntry[]>();
  const propertyDecoders: PropertyDecoderEntry[] = [];
  const droppedDocxPropertyKeys = new Set<string>();

  for (const c of getPlateNodeMappingContributions(editor, 'docx')) {
    const { declaration, ownedPropertyKeys, owner, targetKey, targetType } = c;
    const propKey =
      typeof declaration.property === 'string'
        ? declaration.property
        : targetKey;

    if (typeof declaration.dropped === 'string') {
      if (propKey) droppedDocxPropertyKeys.add(propKey);
      else for (const k of ownedPropertyKeys) droppedDocxPropertyKeys.add(k);
    }
    if (typeof declaration.decode !== 'function') continue;

    if (targetType !== null && typeof declaration.node === 'string') {
      const kind = declaration.node as DocxImportNodeKind;
      const list = elementDecoders.get(kind) ?? [];

      upsertBy(
        list,
        {
          decode: declaration.decode as ElementDecoderEntry['decode'],
          node: kind,
          owner,
          targetType,
        },
        (e) => e.owner === owner && e.targetType === targetType,
        true
      );
      elementDecoders.set(kind, list);
    } else if (typeof declaration.mark === 'string' && propKey) {
      const mark = declaration.mark as keyof DocxRunMarks;
      const list = markDecoders.get(mark) ?? [];

      upsertBy(
        list,
        {
          decode: declaration.decode as MarkDecoderEntry['decode'],
          key: propKey,
          mark,
          owner,
        },
        (e) => e.owner === owner && e.key === propKey
      );
      markDecoders.set(mark, list);
    } else if (propKey && ownedPropertyKeys.includes(propKey)) {
      upsertBy(
        propertyDecoders,
        {
          decode: declaration.decode as PropertyDecoderEntry['decode'],
          key: propKey,
          owner,
        },
        (e) => e.owner === owner && e.key === propKey
      );
    }
  }

  const tryDecodeElement: TryDecodeElement = (kind, run, predicate) => {
    const decoders = elementDecoders.get(kind);

    if (!decoders) return undefined;
    for (let i = decoders.length - 1; i >= 0; i -= 1) {
      const decoder = decoders[i];

      if (predicate && !predicate(decoder)) continue;
      const decoded = run(decoder);

      if (decoded !== undefined) return { decoded, decoder };
    }

    return undefined;
  };

  return {
    droppedDocxPropertyKeys,
    elementDecoders,
    markDecoders,
    propertyDecoders,
    tryDecodeElement,
  };
};

const compileDocxImportTarget = <V extends Value>(
  plugins: readonly Plugin[],
  schema: EditorApplicationSchema | undefined
): DocxImportTarget<V> =>
  withPlateFormatCompilation(
    { plugins: Object.freeze([...plugins]), ...(schema ? { schema } : {}) },
    ({ authored, editor, readState, schema: compiled }) =>
      readState((state) => {
        const editorSchema: EditorStateSchemaApi = state.schema;
        const { defaultPlan } = compiled.primaryRoot.content;
        const defaultBlockType =
          defaultPlan?.kind === 'element' ? defaultPlan.type : 'paragraph';
        const generated = generatedKeysOf(compiled);
        const comparable = (document: EditorDocumentValue) =>
          coalesceAdjacentText(withoutKeys(document.children, generated));
        const runtime = getPlateRuntime(editor);
        const getOpCtx = createPluginFormatOperationContext(
          editor,
          getCompiledPlateModel(editor),
          runtime.pluginList
        );
        const opKey = {};
        const ctxCache = new Map<string, FormatOperationContext>();
        const readFormatContext = (ownerName: string) => {
          const cached = ctxCache.get(ownerName);

          if (cached) return cached;
          const ownerPlugin = runtime.plugins[ownerName];

          if (!ownerPlugin) {
            throw new Error(
              `DOCX format owner "${ownerName}" is not installed.`
            );
          }
          const resolved = getOpCtx(ownerPlugin, state, opKey);

          ctxCache.set(ownerName, resolved);

          return resolved;
        };
        const {
          droppedDocxPropertyKeys,
          elementDecoders,
          markDecoders,
          propertyDecoders,
          tryDecodeElement,
        } = collectDocxDecoders(editor);
        const storyTargetCtx: DocxStoryTargetContext = {
          compiled,
          defaultBlockType,
          editorSchema,
          elementDecoders,
          markDecoders,
          propertyDecoders,
          readFormatContext,
          tryDecodeElement,
        };

        return Object.freeze({
          abortError: createAbortError,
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
          decodeFootnoteDefinition: (
            ref,
            children,
            diagnostics,
            droppedProperties,
            part
          ) => {
            const decoders = elementDecoders.get('footnoteDefinition');
            const fallbackChildren = rootValue(children, defaultBlockType);

            if (!decoders?.length) {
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
          decodeStory: (blocks, options) =>
            decodeDocxStory(storyTargetCtx, blocks, options),
          defaultBlockType,
          fitReportedDocument: (document, endpoints, forceMintIds) => {
            const coalesced = coalesceAdjacentTextWithPoints(
              document.children,
              endpoints
            );
            const internalSchema = editorSchema as InternalEditorSchemaApi;
            const inputDoc = deriveDocumentValue(document, {
              children: coalesced.nodes,
            });
            const commentRanges = new Map<string, Range>();

            if (coalesced.ranges.length > 0) {
              const fitted = internalSchema.fitDocumentAndMapPositions(
                inputDoc,
                {
                  elementIds: 'mint',
                  forceMintIds,
                  ranges: coalesced.ranges.map(([, r]) => r),
                  report: true,
                }
              );

              coalesced.ranges.forEach(([id], idx) => {
                const mapped = fitted.ranges[idx];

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
          hasPageBreak: elementDecoders.has('pageBreak'),
          hasPageLayout:
            compiled.roots.has('header:*') && compiled.roots.has('footer:*'),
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

            return Object.freeze({
              commentRanges: commentRanges
                ? new Map(commentRanges)
                : new Map<string, Range>(),
              document: repaired.document,
            });
          },
          schemaIdentity: editorSchema.identity(),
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
        });
      })
  );

const sourceIneligibleDiagnostic = (
  violation: DocxSourceViolation
): DocxWarningDiagnostic =>
  Object.freeze({
    code: 'source-unavailable' as const,
    message: `The DOCX source cannot be retained because ${describeDocxSourceViolation(violation)}; export will generate the document from editor content.`,
    part: violation.part,
    reason: 'ineligible' as const,
    severity: 'warning' as const,
  });

const createImportAuthorResolver = (
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
): ((userId: string) => string) => {
  if (!getAuthor) return (userId) => userId;
  const cache = new Map<string, string>();

  return (userId) => {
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
    const result = await importBoundedDocx(
      target,
      pkg,
      options.limits,
      options.lossPolicy,
      options.retainSource,
      createImportAuthorResolver(options.getAuthor),
      options.blobs,
      options.blobInlineThresholdBytes,
      options.signal
    );

    throwIfDocxAborted(options.signal, target.abortError);
    if (!result.ok) return result;
    const { envelope, ...publicResult } = result;

    if (!options.retainSource) return Object.freeze(publicResult);
    const rejectedReviewPart = publicResult.diagnostics.some(
      (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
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
    if (error instanceof DocxPackageError) return failed(error.diagnostic);
    throw error;
  }
};

/** Imports a DOCX binary into a Plate document with diagnostics and comments. */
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
  const target = compileDocxImportTarget<Value>(
    options.plugins,
    options.schema
  );
  const sourceByteLength =
    source instanceof Blob ? source.size : source.byteLength;

  if (sourceByteLength > limits.maxInputBytes) {
    return Promise.resolve(
      failed(
        Object.freeze({
          actual: sourceByteLength,
          code: 'limit-exceeded',
          limit: 'maxInputBytes',
          maximum: limits.maxInputBytes,
          message: 'DOCX exceeds maxInputBytes.',
          severity: 'error',
        })
      )
    );
  }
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
