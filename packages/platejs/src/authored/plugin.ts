import {
  AuthoredPolicyPort,
  capabilityFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  hasPlugin,
  injectFacet,
  InsertData,
  lifecycleFacet,
  override,
  pluginOptions,
  propertySchema,
  provide,
  recordSetSchema,
  slotFacet,
  type TextNode,
  valueGet,
} from '../core';
import { getRawDocumentValue } from '../core/commit-pipeline';
import { inputStages } from '../core/input-stages';
import { defineBuiltinPlugin } from '../core/plugin';
import {
  getEditorViewAuthored,
  isEditorViewComposing,
  onEditorViewCompositionEnd,
} from '../core/scope';
import { applyAuthoredEdit, isSuggestingModeActive } from './authored-input';
import { createAuthoredCapability } from './capability/create-capability';
import {
  type AuthoredApi,
  type AuthoredOptions,
  DEFAULT_AUTHORED_OPTIONS,
  suggestionColorOf,
} from './contracts';
import { resolveAuthoredDecisions } from './decide/resolve';
import { proposeAuthoredComparison } from './diff-propose/propose-comparison';
import { inspectAuthoredParts } from './inspect/inspect-parts';
import { compositionPoint } from './node-helpers';
import { authoredInsertDataOverride } from './overrides/insert-data';
import {
  filterRecordsSuggestions,
  mapSafeRoots,
  prepareAuthoredProjection,
  readPreAuthoredView,
  readVisibleEditorSuggestions,
  restoreStubbedBlocks,
  runNonAuthoredCapsAndViewLenses,
  walkOriginChain,
} from './pre-view';
import { readSuggestionsFromValue } from './projection';
import { createAuthoredEditorCache } from './review/cache';
import { computeAuthoredReview } from './review/compute';
import { getOrBuildAuthoredDocIndex } from './review/doc-index';
import {
  queryAuthoredGroups,
  queryAuthoredViewBlocks,
} from './review/groups-query';
import { createReviewApi } from './review/review-api';
import { subscribeAuthoredChanges } from './review/subscribe';
import type {
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredChangesDelta,
  AuthoredComparisonImportResult,
  AuthoredGroupDetails,
  AuthoredGroupQuery,
  AuthoredMark,
  AuthoredOutcome,
  AuthoredRefusal,
  AuthoredReview,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';
import { readVerdictOutcomeFromMap } from './verdict-helpers';
import {
  authoredViewHandlersFacet,
  authoredViewHandlersFeature,
} from './view-handlers';
import {
  applyAuthoredViewImmediate,
  AUTHORED_OUTCOMES,
  PENDING_AUTHORED_VIEW,
  PENDING_COMP_UNSUB,
  recordAuthoredOutcome,
  resolveAuthoredOutcomeEditor,
} from './view-state';

const AUTHORED_RUNTIMES = new WeakMap<
  Editor,
  ReturnType<typeof createAuthoredEditorRuntime>
>();

const decideAllInlineChanges = (
  editor: Editor,
  listAllChanges: () => readonly AuthoredChange[],
  action: 'accept' | 'reject'
): void => {
  for (let pass = 0; pass < 8; pass += 1) {
    const pending = listAllChanges();
    if (pending.length === 0) break;
    resolveAuthoredDecisions(
      editor,
      AuthoredPlugin,
      { action, changes: pending },
      'decide'
    );
    if (listAllChanges().length >= pending.length) break;
  }
};

const createAuthoredEditorRuntime = (editor: Editor) => {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const cache = createAuthoredEditorCache(editor);
  const { getGroupsCache, listAllChanges } = cache;
  const review = createReviewApi(editor, cache);
  return {
    ...review,
    acceptAll: () => {
      review.acceptAll();
      decideAllInlineChanges(editor, listAllChanges, 'accept');
    },
    details: (id: string): AuthoredChangeDetails | null => {
      const change = review.change(id);
      return change
        ? { change, parts: inspectAuthoredParts(editor, 'change', [change]) }
        : null;
    },
    groupDetails: (
      groupId: string,
      options?: { readonly limit?: number }
    ): AuthoredGroupDetails | null => {
      const matches = listAllChanges().filter(
        (c) => c.id === groupId || c.groupId === groupId
      );
      if (matches.length === 0) return null;
      const changes =
        options?.limit !== undefined
          ? matches.slice(0, Math.max(0, options.limit))
          : matches;
      const parts = inspectAuthoredParts(editor, 'group', changes).map(
        (part) =>
          part.kind === 'properties'
            ? { after: part.after, before: part.before, kind: part.kind }
            : part
      );
      return { changes, parts };
    },
    groupMembers: (groupId: string): readonly AuthoredChangeMember[] | null => {
      const matches = listAllChanges().filter(
        (c) => c.id === groupId || c.groupId === groupId
      );
      return matches.length > 0
        ? matches.map((c) => ({ id: c.id, incarnations: c.incarnations }))
        : null;
    },
    groupOf: (changeId: string): AuthoredChangeGroup | null =>
      getGroupsCache().groupByChangeId.get(changeId) ?? null,
    groups: (query?: AuthoredGroupQuery): readonly AuthoredChangeGroup[] =>
      queryAuthoredGroups(editor, cache, query),
    outcome: (id: string, incarnation?: string): AuthoredOutcome | null => {
      const found = listAllChanges().some(
        (s) =>
          (s.id === id || s.groupId === id) &&
          (incarnation === undefined || s.incarnations.includes(incarnation))
      );
      if (found) return 'pending';
      const rootEditor = resolveAuthoredOutcomeEditor(editor);
      const inMemory = AUTHORED_OUTCOMES.get(rootEditor)?.get(id);
      if (inMemory) return inMemory;
      const rawVerdicts = getRawDocumentValue(rootEditor as Editor).records?.[
        'authored-verdicts'
      ];
      if (rawVerdicts && typeof rawVerdicts === 'object') {
        const persisted = readVerdictOutcomeFromMap(rawVerdicts, id);
        if (persisted) return persisted;
      }
      return null;
    },
    project: (mode: 'accepted' | 'proposed'): DocumentValue => {
      const { preView, rawDoc: raw, rawSession } = readPreAuthoredView(editor);
      const prep = prepareAuthoredProjection(raw.children, raw.roots, preView);
      const allowedRecords = filterRecordsSuggestions(
        preView.records,
        prep.suggestions
      );
      const port = getPort();
      const docWithAllowedRecords: DocumentValue = {
        children: prep.children,
        ...(raw.meta && Object.keys(raw.meta).length > 0
          ? { meta: raw.meta }
          : {}),
        ...(Object.keys(allowedRecords).length > 0
          ? { records: allowedRecords }
          : {}),
        ...(prep.roots && Object.keys(prep.roots).length > 0
          ? { roots: prep.roots }
          : {}),
      };
      const projected = port
        ? port.project(docWithAllowedRecords, mode)
        : docWithAllowedRecords;
      const postView = runNonAuthoredCapsAndViewLenses(editor, rawSession, {
        children: restoreStubbedBlocks(projected.children, prep.stubToRestore),
        meta: projected.meta ?? {},
        records: projected.records ?? {},
        roots: mapSafeRoots(projected.roots, (_k, nodes) =>
          restoreStubbedBlocks(nodes, prep.stubToRestore)
        ),
        selection: preView.selection,
        storedMarks: preView.storedMarks,
      });
      const isNotDenied = (n: Descendant) =>
        walkOriginChain(n, (cur) =>
          prep.deniedRawSet.has(cur) ? true : undefined
        ) !== true;
      const finalRoots = mapSafeRoots(postView.roots, (rKey, nodes) =>
        prep.permittedRoots.has(rKey) ? nodes.filter(isNotDenied) : undefined
      );
      return {
        children: postView.children.filter(isNotDenied),
        ...(Object.keys(postView.meta).length > 0
          ? { meta: postView.meta }
          : {}),
        ...(Object.keys(postView.records).length > 0
          ? { records: postView.records }
          : {}),
        ...(Object.keys(finalRoots).length > 0 ? { roots: finalRoots } : {}),
      };
    },
    rejectAll: () => {
      const port = getPort();
      const visible = port ? readVisibleEditorSuggestions(editor) : [];
      if (port && visible.length > 0) {
        const all =
          visible.length ===
          readSuggestionsFromValue(getRawDocumentValue(editor)).length;
        if (all) port.rejectAll();
        for (const s of visible) {
          if (all || port.rejectSuggestion(s.id)) {
            recordAuthoredOutcome(editor, s.id, 'rejected');
            recordAuthoredOutcome(editor, s.groupId, 'rejected');
          }
        }
      }
      decideAllInlineChanges(editor, listAllChanges, 'reject');
    },
    rejectSuggestion: (id: string) => {
      const visible = readVisibleEditorSuggestions(editor);
      const match = visible.find((s) => s.id === id);
      if (!match) return false;
      const ok = getPort()?.rejectSuggestion(id) ?? false;
      if (ok) {
        recordAuthoredOutcome(editor, id, 'rejected');
        recordAuthoredOutcome(editor, match.groupId, 'rejected');
      }
      return ok;
    },
    subscribeChanges: (
      listener: (delta: AuthoredChangesDelta) => void
    ): (() => void) => subscribeAuthoredChanges(editor, cache, listener),
    proposeComparison: (
      input: Readonly<{
        comparison?: unknown;
        data?: Readonly<Record<string, unknown>>;
        granularity?: 'block' | 'document';
        groupIds?: readonly string[];
      }>
    ): AuthoredComparisonImportResult =>
      proposeAuthoredComparison(editor, input),
    reviewOf: (node: unknown): AuthoredReview => {
      const readDoc = valueGet(editor);
      const { preView, rawDoc } = readPreAuthoredView(editor);
      const viewMode = getPort()?.getViewMode() ?? 'raw';
      const docIndex = getOrBuildAuthoredDocIndex(
        rawDoc,
        readDoc,
        preView,
        viewMode
      );
      return computeAuthoredReview(
        rawDoc,
        readDoc,
        docIndex.suggestions,
        viewMode,
        node,
        docIndex.maskedBlocks,
        docIndex
      );
    },
    setMode: (mode: 'editing' | 'suggesting') => getPort()?.setMode(mode),
    setView: (next: AuthoredView): void => {
      if (isEditorViewComposing(editor)) {
        PENDING_AUTHORED_VIEW.set(editor, next);
        if (!PENDING_COMP_UNSUB.has(editor)) {
          let fired = false;
          const unsub = onEditorViewCompositionEnd(editor, () => {
            fired = true;
            const activeUnsub = PENDING_COMP_UNSUB.get(editor);
            if (activeUnsub) {
              PENDING_COMP_UNSUB.delete(editor);
              activeUnsub();
            }
            const deferred = PENDING_AUTHORED_VIEW.get(editor);
            if (deferred === undefined) return;
            PENDING_AUTHORED_VIEW.delete(editor);
            queueMicrotask(() => {
              if (!isEditorViewComposing(editor)) {
                applyAuthoredViewImmediate(editor, deferred);
              }
            });
          });
          if (fired) {
            unsub();
          } else {
            PENDING_COMP_UNSUB.set(editor, unsub);
          }
        }
        return;
      }
      PENDING_AUTHORED_VIEW.delete(editor);
      const pendingUnsub = PENDING_COMP_UNSUB.get(editor);
      if (pendingUnsub) {
        PENDING_COMP_UNSUB.delete(editor);
        pendingUnsub();
      }
      applyAuthoredViewImmediate(editor, next);
    },
    setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') =>
      getPort()?.setViewMode(viewMode),
    subscribeRefusals: (
      listener: (refusal: AuthoredRefusal) => void
    ): (() => void) => getPort()?.subscribeRefusals?.(listener) ?? (() => {}),
    view: (): AuthoredView => {
      const viewAuthored = getEditorViewAuthored(editor);
      if (viewAuthored) return viewAuthored;
      const vm = getPort()?.getViewMode() ?? 'raw';
      if (vm === 'accepted' || vm === 'proposed') {
        return { preview: vm };
      }
      const mode = getPort()?.getMode() ?? 'editing';
      return mode === 'suggesting' ? { intent: 'propose' } : { intent: 'edit' };
    },
    viewBlocks: (
      target: AuthoredViewBlockTarget
    ): readonly AuthoredViewBlock[] =>
      queryAuthoredViewBlocks(editor, cache, target),
  };
};

export type AuthoredEditorRuntime = ReturnType<
  typeof createAuthoredEditorRuntime
>;

export const getAuthoredEditorRuntime = (
  editor: Editor
): AuthoredEditorRuntime => {
  let rt = AUTHORED_RUNTIMES.get(editor);
  if (!rt) {
    rt = createAuthoredEditorRuntime(editor);
    AUTHORED_RUNTIMES.set(editor, rt);
  }
  return rt;
};

const authoredInjectNodeProps = {
  nodeProps: {
    nodeKey: 'authored',
    textScope: 'nodeKey',
    transformProps: ({
      editor,
      element,
      nodeValue,
      text,
    }: {
      readonly editor?: Editor;
      readonly element?: ElementNode;
      readonly nodeValue?: unknown;
      readonly text?: TextNode;
    }) => {
      if (!nodeValue || !editor) return {};
      if (!hasPlugin(editor, AuthoredPlugin)) return {};
      const target = element ?? text;
      if (!target) return {};
      const runtime = getAuthoredEditorRuntime(editor);
      const review = runtime.reviewOf(target);
      const { marks } = review;
      if (marks.length === 0) return {};

      const markTime = (m: AuthoredMark): number =>
        typeof m.at === 'number'
          ? m.at
          : typeof m.createdAt === 'number'
            ? m.createdAt
            : 0;
      const markChange = (m: AuthoredMark): string => m.change ?? m.id ?? '';
      const joinUnique = (values: readonly string[]): string =>
        [...new Set(values.filter((v) => v.length > 0))].join(' ');

      const youngest = marks.reduce((left, right) => {
        const lt = markTime(left);
        const rt = markTime(right);
        return rt > lt || (rt === lt && markChange(right) > markChange(left))
          ? right
          : left;
      });

      const seenChangeIds = new Set<string>();
      const cards: string[] = [];
      for (const mark of [youngest, ...marks]) {
        const cid = markChange(mark);
        if (cid) {
          if (seenChangeIds.has(cid)) continue;
          seenChangeIds.add(cid);
          const groupId = runtime.groupOf(cid)?.id ?? mark.groupId ?? cid;
          if (groupId) cards.push(groupId);
        } else if (mark.groupId) {
          cards.push(mark.groupId);
        }
      }

      const elRec = element as Readonly<Record<string, unknown>> | undefined;
      const urlBefore =
        elRec &&
        marks.some(
          (mark) =>
            (mark.kind === 'format' || mark.kind === 'update') &&
            (mark.key === 'url' || typeof review.accepted.url === 'string')
        ) &&
        typeof review.accepted.url === 'string'
          ? review.accepted.url
          : undefined;
      const urlAfter =
        elRec && typeof elRec.url === 'string' ? elRec.url : undefined;
      const urlDiff =
        urlBefore !== undefined &&
        urlAfter !== undefined &&
        urlBefore !== urlAfter
          ? {
              'data-editor-authored-url-after': urlAfter,
              'data-editor-authored-url-before': urlBefore,
              title: `${urlBefore} → ${urlAfter}`,
            }
          : {};

      const opts = pluginOptions<AuthoredOptions>(editor, AuthoredPlugin);
      const rawAuthorOpt =
        typeof opts?.authorId === 'function' ? opts.authorId() : opts?.authorId;
      const userId =
        (typeof editor.userId === 'string' && editor.userId.length > 0
          ? editor.userId
          : undefined) ??
        (typeof rawAuthorOpt === 'string' && rawAuthorOpt.length > 0
          ? rawAuthorOpt
          : undefined);

      const groups = joinUnique(cards);
      const authors = joinUnique(marks.map((mark) => mark.author));
      const changes = joinUnique(marks.map((mark) => markChange(mark)));
      const kinds = joinUnique(
        marks.flatMap((mark) =>
          'move' in mark && mark.move !== undefined
            ? [mark.kind, mark.kind === 'delete' ? 'moveFrom' : 'moveTo']
            : [mark.kind]
        )
      );

      return {
        'data-editor-authored-color': String(
          suggestionColorOf(youngest.author, {
            ...(userId !== undefined ? { userId } : {}),
          })
        ),
        ...(groups ? { 'data-editor-authored-groups': groups } : {}),
        ...(authors ? { 'data-editor-authored-author': authors } : {}),
        ...(changes ? { 'data-editor-authored-change': changes } : {}),
        ...(kinds ? { 'data-editor-authored-kind': kinds } : {}),
        ...urlDiff,
      };
    },
  },
};

const authoredInputStages = inputStages(
  { feature: 'compositionPoint', intent: compositionPoint },
  { feature: 'requireModelInput', intent: isSuggestingModeActive },
  { feature: 'applyModelEdit', intent: applyAuthoredEdit }
).inputStages;

/** Editor plugin enabling tracked authored changes and inline suggestion review. */
export const AuthoredPlugin = defineBuiltinPlugin<AuthoredOptions>({
  build: ({ options }) => [
    provide(capabilityFacet, createAuthoredCapability(options)),
    provide(lifecycleFacet, {
      mount: ({ editor }) => {
        const port = editor.getPort(AuthoredPolicyPort) as
          | (AuthoredApi & {
              reviewBridge?: ReturnType<typeof createAuthoredEditorRuntime>;
            })
          | undefined;
        if (port) {
          Object.defineProperty(port, 'reviewBridge', {
            configurable: true,
            enumerable: true,
            get: () => getAuthoredEditorRuntime(editor),
          });
        }
        return () => {
          PENDING_AUTHORED_VIEW.delete(editor);
          const pendingUnsub = PENDING_COMP_UNSUB.get(editor);
          if (pendingUnsub) {
            PENDING_COMP_UNSUB.delete(editor);
            pendingUnsub();
          }
          if (resolveAuthoredOutcomeEditor(editor) === editor) {
            AUTHORED_OUTCOMES.delete(editor);
          }
        };
      },
    }),
    override(InsertData, authoredInsertDataOverride),
    provide(injectFacet, {
      inject: authoredInjectNodeProps,
      pluginKey: 'authored',
    }),
    provide(slotFacet, {
      component: authoredInputStages,
      name: 'inputStages',
      pluginKey: 'authored',
    }),
    provide(authoredViewHandlersFacet, authoredViewHandlersFeature()),
    propertySchema(
      'authored',
      { role: 'metadata', target: { kind: 'all' } },
      'element',
      'authored'
    ),
    propertySchema('authored', { role: 'metadata' }, 'text', 'authored'),
    recordSetSchema({
      names: ['suggestions'],
      pluginKey: 'authored',
      prefixes: ['authored-'],
    }),
  ],
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
});

/** Configures `AuthoredPlugin` with inline review enabled by default. */
export function authored(options?: AuthoredOptions) {
  return AuthoredPlugin.configure({ inlineReview: true, ...options });
}
