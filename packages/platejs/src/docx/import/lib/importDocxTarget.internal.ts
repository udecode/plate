import { projectAuthoredDocument } from '../../../authored/projection-document';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Plugin,
  type Point,
  type Range,
} from '../../../core';
import type {
  DocxImportNodeKind,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { coalesceAdjacentText } from '../../internal/listAndTableHelpers.internal';
import {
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
  type Value,
  withPlateFormatCompilation,
} from '../../internal/plateAdapter.internal';
import {
  createAbortError,
  createDocxFormatReporter,
  rootValue,
} from './importDocxHelpers.internal';
import { decodeDocxStory } from './importDocxStoryDecode.internal';
import type {
  DocxImportTarget,
  DocxSchemaRepairDiagnostic,
  DocxStoryTargetContext,
  FormatOperationContext,
  MarkDecoderEntry,
  PropertyDecoderEntry,
  TryDecodeElement,
} from './importDocxTypes.internal';
import {
  type ElementDecoderEntry,
  verifyRestoredReviewDocument,
} from './verifyRestoredReview';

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

      if (isTextNode(item)) {
        const previous = out.at(-1);

        if (
          previous &&
          isTextNode(previous) &&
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
    const own = isTextNode(node) ? keys.text : keys.element;
    const kept = Object.fromEntries(
      Object.entries(node).filter(([key]) => !own.has(key))
    );

    return (
      isElementNode(node)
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

export const compileDocxImportTarget = <V extends Value>(
  plugins: readonly Plugin[],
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
        const formatContextCache = new Map<string, FormatOperationContext>();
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

        const tryDecodeElement: TryDecodeElement = (kind, run, predicate) => {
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
          decodeStory: (blocks, options) =>
            decodeDocxStory(storyTargetCtx, blocks, options),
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
              commentRanges.forEach((range, id) => nextRanges.set(id, range));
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
