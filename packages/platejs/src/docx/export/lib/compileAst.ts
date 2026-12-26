import type { Editor } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type CompiledEditorSchema,
  MAIN_ROOT_KEY,
  getPlateNodeMappingContributions,
  getCompiledPlateModel,
  getPlateRuntime,
  getEditorRuntimeOwner,
} from '../../internal/plateAdapter.internal';
import { filterAuthoredReviewRecords } from '../../internal/reviewPart';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { collectQuoteDiagnostics } from './compileAstResolve';
import {
  anchorCommentsOnAst,
  attachReviewBindings,
  stripDroppedReviewRecords,
} from './compileAstReview';
import type {
  CollectedDocxFormats,
  ElementEncoderEntry,
  ElementTextFormatEntry,
  MarkDroppedEntry,
  MarkEncoderEntry,
  PendingBlock,
  PendingCompiledDocx,
  PropertyDroppedEntry,
  PropertyEncoderEntry,
  StoryCompileResult,
  TextSpanRecord,
} from './compileAstTypes';
import { compileStorySync } from './compileStorySync';
import type {
  PreparedDocxReviewBinding,
  ReviewProjection,
} from './reviewProjection';
import type { DocxExportStyles } from './styles';

export {
  isQuoteParagraphBlock,
  type CompiledBlock,
  type CompiledComment,
  type CompiledDocxDocument,
  type CompiledFootnote,
  type CompiledInline,
  type CompiledParagraph,
  type CompiledTable,
  type CompiledTableRow,
  type DocxListItem,
  type PendingCompiledDocx,
} from './compileAstTypes';
export { resolveCompiledDocxDocument } from './compileAstResolve';

const ELEMENT_DROPPED_FIELDS = new Set(['dropped', 'text']);
const ELEMENT_ENCODE_FIELDS = new Set(['decode', 'encode', 'node']);
const MARK_DROPPED_FIELDS = new Set(['dropped']);
const MARK_ENCODE_FIELDS = new Set(['decode', 'encode', 'mark']);
const PROPERTY_DROPPED_FIELDS = new Set(['dropped', 'property']);
const PROPERTY_ENCODE_FIELDS = new Set(['decode', 'encode', 'property']);

const assertAllowedFields = (
  owner: string,
  kind: string,
  declaration: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>
) => {
  for (const field of Object.keys(declaration)) {
    if (!allowed.has(field)) {
      throw new Error(
        `DOCX node mapping "${owner}" has unknown ${kind} field "${field}".`
      );
    }
  }
};

const DOCX_FORMATS_CACHE = new WeakMap<object, CollectedDocxFormats>();

const collectDocxFormats = (editor: Editor): CollectedDocxFormats => {
  const runtimeOwner = getEditorRuntimeOwner(editor);
  const model = getCompiledPlateModel(runtimeOwner);
  const cached = DOCX_FORMATS_CACHE.get(model.revision);

  if (cached) return cached;

  const elementEncoders = new Map<string, ElementEncoderEntry>();
  const elementTextFormats = new Map<string, ElementTextFormatEntry>();
  const markEncoders = new Map<string, MarkEncoderEntry>();
  const markDropped = new Map<string, MarkDroppedEntry>();
  const propertyEncoders = new Map<string, PropertyEncoderEntry[]>();
  const propertyDropped: PropertyDroppedEntry[] = [];
  const seenElementTargets = new Map<string, string>();
  const seenMarkTargets = new Map<string, string>();
  const seenPropertyTargets = new Map<string, string>();

  for (const {
    declaration,
    ownedPropertyKeys,
    owner,
    schema,
    targetKey,
    targetKind,
    targetPlugin,
    targetType,
  } of getPlateNodeMappingContributions(runtimeOwner, 'docx')) {
    const hasEncode = declaration.encode !== undefined;
    const hasDecode = declaration.decode !== undefined;
    const hasDropped = declaration.dropped !== undefined;

    if (hasEncode && hasDropped) {
      throw new Error(
        `DOCX node mapping "${owner}" cannot define both encode and dropped.`
      );
    }
    if (!hasEncode && !hasDropped && !hasDecode) {
      throw new Error(
        `DOCX node mapping "${owner}" must define encode, decode, or dropped.`
      );
    }
    if (hasEncode && typeof declaration.encode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" encode must be a function.`
      );
    }
    if (hasDecode && typeof declaration.decode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" decode must be a function.`
      );
    }
    if (hasDropped && typeof declaration.dropped !== 'string') {
      throw new Error(
        `DOCX node mapping "${owner}" must define a dropped warning message.`
      );
    }
    if (!hasEncode && !hasDropped) {
      continue;
    }

    if (targetType !== null) {
      const prior = seenElementTargets.get(targetType);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target element "${targetPlugin}".`
        );
      }
      seenElementTargets.set(targetType, owner);
      elementEncoders.delete(targetType);
      elementTextFormats.delete(targetType);

      if (hasEncode) {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_ENCODE_FIELDS
        );
        elementTextFormats.delete(targetType);
        elementEncoders.set(targetType, {
          encode: declaration.encode as ElementEncoderEntry['encode'],
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_DROPPED_FIELDS
        );
        if (typeof declaration.text !== 'function') {
          throw new Error(
            `DOCX node mapping "${owner}" must define dropped and text for an element.`
          );
        }
        elementEncoders.delete(targetType);
        elementTextFormats.set(targetType, {
          dropped: declaration.dropped as string,
          plugin: targetPlugin,
          text: declaration.text as ElementTextFormatEntry['text'],
          type: targetType,
        });
      }
      continue;
    }

    const hasTextProperty =
      targetKind === 'mark' ||
      Object.values(
        (schema as { properties?: Record<string, { placement?: string }> })
          .properties ?? {}
      ).some((handle) => handle?.placement === 'text');
    const isElementPropertyMapping =
      ownedPropertyKeys.length > 0 &&
      (!hasTextProperty || declaration.property !== undefined);

    if (!isElementPropertyMapping && hasTextProperty && targetKey) {
      const prior = seenMarkTargets.get(targetPlugin);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target mark "${targetPlugin}".`
        );
      }
      seenMarkTargets.set(targetPlugin, owner);
      markEncoders.delete(targetKey);
      markDropped.delete(targetKey);

      if (hasEncode) {
        assertAllowedFields(owner, 'mark', declaration, MARK_ENCODE_FIELDS);
        markDropped.delete(targetKey);
        markEncoders.set(targetKey, {
          encode: declaration.encode as MarkEncoderEntry['encode'],
          key: targetKey,
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(owner, 'mark', declaration, MARK_DROPPED_FIELDS);
        markEncoders.delete(targetKey);
        markDropped.set(targetKey, {
          dropped: declaration.dropped as string,
          key: targetKey,
          plugin: targetPlugin,
        });
      }
      continue;
    }

    if (!isElementPropertyMapping) {
      throw new Error(
        `DOCX node mapping "${owner}" must target an element type, text mark, or element property.`
      );
    }
    if (
      declaration.property !== undefined &&
      typeof declaration.property !== 'string'
    ) {
      throw new Error(
        `DOCX node mapping "${owner}" property must be a string.`
      );
    }

    const property =
      typeof declaration.property === 'string'
        ? declaration.property
        : targetKey;

    if (!property || !ownedPropertyKeys.includes(property)) {
      throw new Error(
        `DOCX node mapping "${owner}" must name an element property owned by "${targetPlugin}".`
      );
    }

    const propertyKey = `${targetPlugin}:${property}`;
    const prior = seenPropertyTargets.get(propertyKey);

    if (prior && prior !== owner) {
      throw new Error(
        `DOCX node mappings "${prior}" and "${owner}" both target property "${property}" of "${targetPlugin}".`
      );
    }
    seenPropertyTargets.set(propertyKey, owner);

    if (hasEncode) {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_ENCODE_FIELDS
      );
      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );

      if (droppedIndex !== -1) propertyDropped.splice(droppedIndex, 1);

      const list = propertyEncoders.get(property) ?? [];
      const existingIndex = list.findIndex(
        (entry) => entry.plugin === targetPlugin
      );
      const nextEntry = {
        encode: declaration.encode as PropertyEncoderEntry['encode'],
        owner,
        plugin: targetPlugin,
        property,
        schema,
      };

      if (existingIndex === -1) {
        list.push(nextEntry);
      } else {
        list[existingIndex] = nextEntry;
      }
      propertyEncoders.set(property, list);
    } else {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_DROPPED_FIELDS
      );
      const list = propertyEncoders.get(property);

      if (list) {
        const existingIndex = list.findIndex(
          (entry) => entry.plugin === targetPlugin
        );

        if (existingIndex !== -1) {
          list.splice(existingIndex, 1);
          if (list.length === 0) propertyEncoders.delete(property);
        }
      }

      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );
      const nextDropped = {
        dropped: declaration.dropped as string,
        plugin: targetPlugin,
        property,
      };

      if (droppedIndex === -1) {
        propertyDropped.push(nextDropped);
      } else {
        propertyDropped[droppedIndex] = nextDropped;
      }
    }
  }

  const schemaMarks = new Map<string, string>();
  const runtime = getPlateRuntime(runtimeOwner);

  for (const binding of model.bindings) {
    if (binding.kind !== 'mark' || !binding.propertyKey) continue;
    if (runtime.plugins[binding.name]?.enabled === false) continue;
    schemaMarks.set(binding.propertyKey, binding.name);
  }

  const compiled = Object.freeze({
    elementEncoders,
    elementTextFormats,
    markDropped,
    markEncoders,
    propertyDropped,
    propertyEncoders,
    schemaMarks,
  });

  DOCX_FORMATS_CACHE.set(model.revision, compiled);

  return compiled;
};

/**
 * Compile one captured document and its comment bodies synchronously through
 * plugin `formats.docx` encoders, returning an immutable pending IR holding no
 * editor reference.
 */
export const compileDocxAstSync = (
  editor: Editor,
  {
    comments,
    detachedSchema,
    document,
    review,
    storyRoots,
    styles,
  }: Readonly<{
    comments: readonly DocxComment[];
    detachedSchema?: CompiledEditorSchema;
    document: EditorDocumentValue;
    review: ReviewProjection | undefined;
    storyRoots?: ReadonlySet<string>;
    styles?: DocxExportStyles;
  }>
): PendingCompiledDocx => {
  const formats = collectDocxFormats(editor);
  const diagnostics: DocxDiagnostic[] = [...(review?.diagnostics ?? [])];
  const sharedOrderCounter = { value: 0 };
  const mainStory = compileStorySync(
    editor,
    document,
    'body',
    formats,
    styles,
    review,
    diagnostics,
    detachedSchema,
    MAIN_ROOT_KEY,
    sharedOrderCounter
  );
  const pendingStoryRoots = new Map<string, StoryCompileResult>();
  const renderedRoots = new Set<string>(mainStory.renderedRoots);
  const allCommentBlocks: PendingBlock[] = [...mainStory.blocks];
  const allTextSpans: TextSpanRecord[] = [...mainStory.textSpans];

  if (storyRoots && storyRoots.size > 0 && document.roots) {
    for (const rootKey of storyRoots) {
      if (!Object.hasOwn(document.roots, rootKey)) continue;
      const rootNodes = document.roots[rootKey];

      if (!rootNodes) continue;
      const story = compileStorySync(
        editor,
        { children: rootNodes },
        `story:${rootKey}`,
        formats,
        styles,
        review,
        diagnostics,
        detachedSchema,
        rootKey,
        sharedOrderCounter
      );

      pendingStoryRoots.set(rootKey, story);
      renderedRoots.add(rootKey);
      for (const nestedRoot of story.renderedRoots) {
        renderedRoots.add(nestedRoot);
      }
      allCommentBlocks.push(...story.blocks);
      allTextSpans.push(...story.textSpans);
    }
  }
  const quoteDiagnostics: DocxDiagnostic[] = [
    ...collectQuoteDiagnostics(mainStory.blocks),
    ...[
      ...new Set(mainStory.footnotes.map((footnote) => footnote.blocks)),
    ].flatMap((blocks) => collectQuoteDiagnostics(blocks)),
  ];
  const anchoredComments = anchorCommentsOnAst(
    allCommentBlocks,
    allTextSpans,
    comments,
    diagnostics
  );
  const droppedReviewPropertyKeys = new Set<string>([
    ...formats.markDropped.keys(),
    ...formats.propertyDropped.map((entry) => entry.property),
  ]);
  const reviewBindings = attachReviewBindings(
    review,
    mainStory.mainBlockRecords,
    diagnostics,
    droppedReviewPropertyKeys
  );
  const anchoredIds = new Set(
    anchoredComments.map((entry) => entry.comment.id)
  );
  const pendingCommentStories = anchoredComments.map((entry) => {
    const story = compileStorySync(
      editor,
      { children: entry.comment.body },
      `comment:${entry.comment.id}`,
      formats,
      styles,
      undefined,
      diagnostics,
      detachedSchema
    );

    quoteDiagnostics.push(
      ...collectQuoteDiagnostics(story.blocks, entry.comment.id)
    );

    return {
      ...entry,
      story,
    };
  });

  // Comments with a target that failed anchoring still report quote-structure
  // losses on their bodies when their body compiles; a throwing encoder on a
  // discarded comment never aborts the export.
  for (const comment of comments) {
    if (!comment.target || anchoredIds.has(comment.id)) continue;
    try {
      const unanchoredStory = compileStorySync(
        editor,
        { children: comment.body },
        `comment:${comment.id}`,
        formats,
        styles,
        undefined,
        [],
        detachedSchema
      );

      quoteDiagnostics.push(
        ...collectQuoteDiagnostics(unanchoredStory.blocks, comment.id)
      );
    } catch {
      // Discarded comments already carry a comment-range warning.
    }
  }

  const collectChangeIdsDeep = (value: unknown, out: Set<string>): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectChangeIdsDeep(item, out);

      return;
    }
    if (!value || typeof value !== 'object') return;
    const rec = value as Record<string, unknown>;

    if (typeof rec.change === 'string') out.add(rec.change);
    if (Array.isArray(rec.authored)) collectChangeIdsDeep(rec.authored, out);
    if (Array.isArray(rec.over)) collectChangeIdsDeep(rec.over, out);
    if (rec.member) collectChangeIdsDeep(rec.member, out);
    if (Array.isArray(rec.children)) collectChangeIdsDeep(rec.children, out);
  };

  if (review && pendingStoryRoots.size > 0 && review.stored.roots) {
    const mainChanges = new Set<string>();
    const storyChanges = new Set<string>();

    collectChangeIdsDeep(review.stored.children, mainChanges);
    for (const rootKey of pendingStoryRoots.keys()) {
      const rootNodes = Object.hasOwn(review.stored.roots, rootKey)
        ? review.stored.roots[rootKey]
        : undefined;

      if (rootNodes) collectChangeIdsDeep(rootNodes, storyChanges);
    }
    for (const changeId of storyChanges) {
      if (mainChanges.has(changeId)) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'A tracked change spanning both the main document body and a header or footer exports as separate Word revisions.',
          })
        );
        break;
      }
    }
  }

  const rawReviewRecords = stripDroppedReviewRecords(
    filterAuthoredReviewRecords(review?.stored.records),
    droppedReviewPropertyKeys
  );
  const scopeReviewRecordsToBindings = (
    records: EditorDocumentRecords,
    bindings: readonly PreparedDocxReviewBinding[]
  ): EditorDocumentRecords => {
    const liveChanges = new Set<string>();
    const contextQueue: string[] = [];
    const enqueueContext = (id: string) => {
      contextQueue.push(id);
    };
    const collectRefs = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) collectRefs(item);

        return;
      }
      if (!value || typeof value !== 'object') return;
      const rec = value as Record<string, unknown>;

      if (typeof rec.change === 'string') liveChanges.add(rec.change);
      if (typeof rec.ctx === 'string') enqueueContext(rec.ctx);
      if (typeof rec.context === 'string') enqueueContext(rec.context);
      if (Array.isArray(rec.authored)) collectRefs(rec.authored);
      if (Array.isArray(rec.over)) collectRefs(rec.over);
      if (rec.member) collectRefs(rec.member);
      if (Array.isArray(rec.children)) collectRefs(rec.children);
    };

    for (const binding of bindings) {
      collectRefs(binding.nodes);
    }

    const contexts = records['authored-contexts'];
    const reachableContexts = new Set<string>();

    if (contexts && typeof contexts === 'object') {
      while (contextQueue.length > 0) {
        const ctxId = contextQueue.pop();

        if (!ctxId || reachableContexts.has(ctxId)) continue;
        const entry = (contexts as Record<string, unknown>)[ctxId];

        if (!entry || typeof entry !== 'object') continue;
        reachableContexts.add(ctxId);
        const rec = entry as Record<string, unknown>;

        if (typeof rec.base === 'string') enqueueContext(rec.base);
        if (rec.member) collectRefs(rec.member);
      }
    }

    const verdicts = records['authored-verdicts'];

    if (verdicts && typeof verdicts === 'object') {
      for (const [verdictKey, entry] of Object.entries(verdicts)) {
        const rawEntry: unknown = entry;
        if (rawEntry === 'accepted' || rawEntry === 'rejected') {
          liveChanges.add(verdictKey);
        } else if (
          entry &&
          typeof entry === 'object' &&
          typeof (entry as Record<string, unknown>).change === 'string'
        ) {
          liveChanges.add((entry as Record<string, unknown>).change as string);
        }
      }
    }

    const events = records['authored-events'];
    const eventEntries =
      events && typeof events === 'object' ? Object.entries(events) : [];
    const keptEntries = eventEntries.filter(([, entry]) => {
      if (!entry || typeof entry !== 'object') return false;
      const { change } = entry as Record<string, unknown>;

      return typeof change === 'string' && liveChanges.has(change);
    });

    const sortedKept = [...keptEntries].sort(([, a], [, b]) => {
      const la =
        typeof (a as Record<string, unknown>).lamport === 'number'
          ? ((a as Record<string, unknown>).lamport as number)
          : 0;
      const lb =
        typeof (b as Record<string, unknown>).lamport === 'number'
          ? ((b as Record<string, unknown>).lamport as number)
          : 0;

      return la - lb;
    });
    const lamportMap = new Map<number, number>();
    const scopeClockList = new Map<string, number[]>();

    for (const [, entry] of sortedKept) {
      const rec = entry as Record<string, unknown>;

      if (typeof rec.scope === 'string' && typeof rec.clock === 'number') {
        let list = scopeClockList.get(rec.scope);

        if (!list) {
          list = [];
          scopeClockList.set(rec.scope, list);
        }
        list.push(rec.clock);
      }
    }
    const scopeClockMap = new Map<string, Map<number, number>>();

    for (const [scope, clocks] of scopeClockList) {
      const sortedClocks = [...new Set(clocks)].sort((a, b) => a - b);
      const map = new Map<number, number>();

      sortedClocks.forEach((orig, idx) => map.set(orig, idx + 1));
      scopeClockMap.set(scope, map);
    }

    const compactedEvents: Record<string, Record<string, unknown>> = {};

    sortedKept.forEach(([key, entry], idx) => {
      const rec = entry as Record<string, unknown>;
      const newLamport = idx + 1;

      if (typeof rec.lamport === 'number') {
        lamportMap.set(rec.lamport, newLamport);
      }
      const scope = typeof rec.scope === 'string' ? rec.scope : undefined;
      const origClock = typeof rec.clock === 'number' ? rec.clock : undefined;
      const newClock =
        scope && origClock !== undefined
          ? (scopeClockMap.get(scope)?.get(origClock) ?? 1)
          : origClock;
      let compactedVv: Record<string, number> | undefined;

      if (rec.vv && typeof rec.vv === 'object') {
        const nextVv: Record<string, number> = {};

        for (const [s, c] of Object.entries(
          rec.vv as Record<string, unknown>
        )) {
          if (typeof c !== 'number') continue;
          const map = scopeClockMap.get(s);

          if (!map) continue;
          let maxMapped = 0;

          for (const [origC, mappedC] of map) {
            if (origC <= c && mappedC > maxMapped) maxMapped = mappedC;
          }
          if (maxMapped > 0) nextVv[s] = maxMapped;
        }
        if (Object.keys(nextVv).length > 0) compactedVv = nextVv;
      }

      const nextRec: Record<string, unknown> = {
        ...rec,
        ...(newClock !== undefined ? { clock: newClock } : {}),
        lamport: newLamport,
      };

      if (compactedVv) nextRec.vv = compactedVv;
      else delete nextRec.vv;
      compactedEvents[key] = nextRec;
    });

    const filterByChange = (
      bucket: Record<string, Record<string, unknown>> | undefined
    ): Record<string, Record<string, unknown>> | undefined => {
      if (!bucket || typeof bucket !== 'object') return undefined;
      const filtered = Object.fromEntries(
        Object.entries(bucket).filter(([, entry]) => {
          if (!entry || typeof entry !== 'object') return false;
          const { change } = entry;

          return typeof change === 'string' && liveChanges.has(change);
        })
      );

      return Object.keys(filtered).length > 0 ? filtered : undefined;
    };

    const filteredContexts =
      contexts && typeof contexts === 'object'
        ? Object.fromEntries(
            Object.entries(contexts).filter(([id]) => reachableContexts.has(id))
          )
        : undefined;
    const filteredReserves = filterByChange(records['authored-reserves']);
    const filteredLanded = filterByChange(records['authored-landed']);
    const meta = records['authored-meta'];
    const filteredMeta =
      meta && typeof meta === 'object'
        ? Object.fromEntries(
            Object.entries(meta).filter(([changeId]) =>
              liveChanges.has(changeId)
            )
          )
        : undefined;
    const compactedVerdicts =
      verdicts && typeof verdicts === 'object'
        ? Object.fromEntries(
            Object.entries(verdicts).flatMap<readonly [string, unknown]>(
              ([k, entry]) => {
                const rawEntry: unknown = entry;
                if (rawEntry === 'accepted' || rawEntry === 'rejected') {
                  return [[k, rawEntry]];
                }
                if (!entry || typeof entry !== 'object') return [];
                const rec = entry as Record<string, unknown>;

                if (typeof rec.order !== 'number') return [[k, entry]];
                let mappedOrder = lamportMap.get(rec.order);

                if (mappedOrder === undefined) {
                  mappedOrder = 0;
                  for (const [origL, nextL] of lamportMap) {
                    if (origL <= rec.order && nextL > mappedOrder) {
                      mappedOrder = nextL;
                    }
                  }
                }

                return mappedOrder > 0
                  ? [[k, { ...rec, order: mappedOrder }]]
                  : [];
              }
            )
          )
        : undefined;

    const scoped: Record<string, Record<string, unknown>> = {};

    if (Object.keys(compactedEvents).length > 0) {
      scoped['authored-events'] = compactedEvents;
    }
    if (filteredContexts && Object.keys(filteredContexts).length > 0) {
      scoped['authored-contexts'] = filteredContexts;
    }
    if (filteredReserves) {
      scoped['authored-reserves'] = filteredReserves;
    }
    if (filteredLanded) {
      scoped['authored-landed'] = filteredLanded;
    }
    if (filteredMeta && Object.keys(filteredMeta).length > 0) {
      scoped['authored-meta'] = filteredMeta;
    }
    if (compactedVerdicts && Object.keys(compactedVerdicts).length > 0) {
      scoped['authored-verdicts'] = compactedVerdicts;
    }

    return scoped as EditorDocumentRecords;
  };
  const reviewRecords = (() => {
    if (!rawReviewRecords) return undefined;
    if (reviewBindings.length > 0) {
      return scopeReviewRecordsToBindings(rawReviewRecords, reviewBindings);
    }
    const verdicts = rawReviewRecords['authored-verdicts'];

    if (
      !verdicts ||
      typeof verdicts !== 'object' ||
      Object.keys(verdicts).length === 0
    ) {
      return undefined;
    }
    const decidedChanges = new Set<string>();

    for (const [verdictKey, entry] of Object.entries(verdicts)) {
      const rawEntry: unknown = entry;
      if (rawEntry === 'accepted' || rawEntry === 'rejected') {
        decidedChanges.add(verdictKey);
      } else if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).change === 'string'
      ) {
        decidedChanges.add((entry as Record<string, unknown>).change as string);
      }
    }
    const events = rawReviewRecords['authored-events'];
    const filteredEvents =
      events && typeof events === 'object'
        ? Object.fromEntries(
            Object.entries(events).filter(([, entry]) => {
              if (!entry || typeof entry !== 'object') return false;
              const { change } = entry as Record<string, unknown>;

              return typeof change === 'string' && decidedChanges.has(change);
            })
          )
        : undefined;

    return {
      ...(filteredEvents && Object.keys(filteredEvents).length > 0
        ? { 'authored-events': filteredEvents }
        : {}),
      'authored-verdicts': verdicts,
    };
  })();

  return Object.freeze({
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    quoteDiagnostics,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  });
};
