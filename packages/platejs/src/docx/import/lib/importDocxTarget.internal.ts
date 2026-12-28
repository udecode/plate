import { projectAuthoredDocument } from '../../../authored/projection-document';
import type { Plugin, Range } from '../../../core';
import { coalesceAdjacentText } from '../../internal/listAndTableHelpers.internal';
import {
  createPluginFormatOperationContext,
  dequal,
  deriveDocumentValue,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  getCompiledPlateModel,
  getPlateRuntime,
  type InternalEditorSchemaApi,
  type Value,
  withPlateFormatCompilation,
} from '../../internal/plateAdapter.internal';
import {
  createAbortError,
  createDocxFormatReporter,
  rootValue,
} from './importDocxHelpers.internal';
import {
  coalesceAdjacentTextWithPoints,
  collectDocxDecoders,
  generatedKeysOf,
  repairDiagnostic,
  withoutKeys,
} from './importDocxSchemaMap.internal';
import { decodeDocxStory } from './importDocxStoryDecode.internal';
import type {
  DocxImportTarget,
  DocxStoryTargetContext,
  FormatOperationContext,
} from './importDocxTypes.internal';
import { verifyRestoredReviewDocument } from './verifyRestoredReview';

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
          hasPageBreak: elementDecoders.has('pageBreak'),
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
