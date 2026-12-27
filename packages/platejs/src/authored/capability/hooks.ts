import type { CapabilitySlot, Descendant, ReadView } from '../../core';
import { invertSteps } from '../../core/steps';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import type { AuthoredApi, AuthoredState } from '../contracts';
import {
  filterRecordsSuggestions,
  mapSafeRoots,
  prepareAuthoredProjection,
  prepareViewBlocksForAuthored,
  remapSuggestionsToViewIndices,
  restoreStubbedBlocks,
  toReadView,
} from '../pre-view';
import {
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from '../projection';
import { resolveProjectedAuthoredList } from '../projection-document';
import { buildRemapRecordSteps, stepAffectsPositions } from '../remap';
import {
  getDocVerdicts,
  isPlainRecord,
  stepIntroducesInlineAuthored,
} from '../verdict-helpers';
import { AUTHORED_OUTCOMES, resolveAuthoredOutcomeEditor } from '../view-state';
import {
  type AuthoredSession,
  collectTouchedSuggestionIds,
  getHostEditor,
  pushDecisionRewindEntry,
  resetSessionTxFlags,
  runPreLens,
} from './session';

type AuthoredSessionHooks = ReturnType<
  CapabilitySlot<AuthoredState, AuthoredApi>['createSessionState']
>;

const SKIP_REMAP_ORIGINS = new Set<string | undefined>([
  'authored:accept',
  'authored:reject',
  'authored:remap',
  'authored:rewind',
  'history:redo',
  'history:undo',
  'read:invalidate',
]);

export function handleOnAbort(session: AuthoredSession): void {
  resetSessionTxFlags(session);
}

export function handleOnCommit(
  session: AuthoredSession,
  commit: Parameters<NonNullable<AuthoredSessionHooks['onCommit']>>[0]
): void {
  const wasCollaboration =
    session.txCollaborationBypass ||
    Boolean(commit.tags?.includes('collaboration'));
  resetSessionTxFlags(session);
  if (commit.sessionSwapped) {
    session.sessionHasInlineAuthored = null;
  } else if (session.sessionHasInlineAuthored === false) {
    if (commit.steps.some(stepIntroducesInlineAuthored)) {
      session.sessionHasInlineAuthored = true;
    }
  } else if (
    session.sessionHasInlineAuthored === true &&
    commit.steps.some(
      (s) =>
        s.kind === 'setProps' ||
        s.kind === 'setLeafMarks' ||
        s.kind === 'spliceChildren' ||
        s.kind === 'rootOp'
    )
  ) {
    session.sessionHasInlineAuthored = null;
  }
  const { origin } = commit.meta;
  if (isTrustedEditorInit(commit)) return;
  if (
    wasCollaboration ||
    origin === 'history:undo' ||
    origin === 'history:redo'
  ) {
    const ed = getHostEditor(session);
    if (ed) AUTHORED_OUTCOMES.delete(resolveAuthoredOutcomeEditor(ed));
  }
  if (
    !wasCollaboration &&
    origin !== 'authored:rewind' &&
    origin !== 'history:undo' &&
    origin !== 'history:redo'
  ) {
    const decidedIds = new Set<string>();
    for (const step of commit.steps) {
      if (
        step.kind === 'recordOp' &&
        step.collection === 'authored-verdicts' &&
        step.next !== undefined
      ) {
        decidedIds.add(step.id);
        if (isPlainRecord(step.next)) {
          if (typeof step.next.changeId === 'string') {
            decidedIds.add(step.next.changeId);
          }
          if (typeof step.next.change === 'string') {
            decidedIds.add(step.next.change);
          }
        }
      }
    }
    if (decidedIds.size > 0) {
      const inverseSteps = invertSteps(commit.steps).filter(
        (s) => s.kind !== 'setSelection'
      );
      if (inverseSteps.length > 0) {
        const rewindStepSeq = session.nextRewindStepSeq;
        session.nextRewindStepSeq += 1;
        pushDecisionRewindEntry(session, {
          changeIds: decidedIds,
          inverseSteps,
          rewound: false,
          stepId: `authored_decision_${rewindStepSeq}`,
        });
      }
    }
  }
  if (
    commit.steps.some((step) => session.remappedStepObjects.has(step)) ||
    SKIP_REMAP_ORIGINS.has(origin) ||
    Boolean(commit.tags?.includes('collaboration-snapshot')) ||
    !commit.steps.some(stepAffectsPositions)
  ) {
    return;
  }
  const liveSuggestions = readSuggestionsFromValue(commit.after);
  if (liveSuggestions.length === 0) return;

  const remapSteps = buildRemapRecordSteps(
    liveSuggestions,
    commit.steps,
    commit.after,
    collectTouchedSuggestionIds(commit.steps)
  );
  if (remapSteps.length > 0) {
    session.inInternalRemap = true;
    try {
      session.host.applySteps(remapSteps, {
        origin: 'authored:remap',
        save: false,
      });
    } finally {
      session.inInternalRemap = false;
    }
  }
}

export function handleProjectRead(
  session: AuthoredSession,
  view: ReadView
): ReadView {
  if (session.state.viewMode === 'raw') return view;
  const rawDoc = session.host.getValue();
  const rawView = toReadView(rawDoc, view.selection, view.storedMarks);
  const preView = runPreLens(session, rawView);
  const preChanged = preView !== null && preView !== rawView;
  const viewRootsEmpty = !view.roots || Object.keys(view.roots).length === 0;
  const rawRootsEmpty = !rawDoc.roots || Object.keys(rawDoc.roots).length === 0;
  const viewShiftedFromRaw =
    view.children !== rawDoc.children ||
    (!(viewRootsEmpty && rawRootsEmpty) && view.roots !== rawDoc.roots);

  const activeViewMode = session.state.viewMode;
  const verdicts = getDocVerdicts(view.records);
  const pendingIds = new Set<string>();
  const counter = { value: 1 };
  const projectList = (
    nodes: readonly Descendant[],
    sugs: readonly SuggestionRecord[],
    rootKey?: string
  ) =>
    resolveProjectedAuthoredList(
      nodes,
      sugs,
      activeViewMode,
      pendingIds,
      counter,
      verdicts,
      undefined,
      false,
      rootKey
    );

  if (!preChanged && !viewShiftedFromRaw) {
    const viewSugs = readSuggestionsFromRecords(view.records);
    return {
      ...view,
      children: projectList(view.children, viewSugs),
      roots: viewRootsEmpty
        ? view.roots
        : mapSafeRoots(view.roots, (rKey, nodes) =>
            projectList(nodes, viewSugs, rKey)
          ),
    };
  }

  const prepared = preChanged
    ? prepareAuthoredProjection(rawDoc.children, rawDoc.roots, preView)
    : null;
  const candidateSuggestions = prepared
    ? prepared.suggestions
    : readSuggestionsFromRecords(view.records);
  const stubToRestore = new WeakMap<object, Descendant>();
  const projectGuardedList = (
    viewNodes: readonly Descendant[],
    rawNodes: readonly Descendant[],
    perm: ReadonlyMap<number, Descendant> | null,
    masked: ReadonlySet<number> | null,
    rootKey?: string
  ) => {
    const prep = prepareViewBlocksForAuthored(
      viewNodes,
      rawNodes,
      perm,
      masked,
      stubToRestore
    );
    return restoreStubbedBlocks(
      projectList(
        prep.workingNodes,
        remapSuggestionsToViewIndices(
          candidateSuggestions,
          prep.rawToView,
          rootKey
        ),
        rootKey
      ),
      stubToRestore
    );
  };
  return {
    ...view,
    children: projectGuardedList(
      view.children,
      rawDoc.children,
      prepared?.permittedMain ?? null,
      prepared?.maskedMain ?? null
    ),
    records: prepared
      ? filterRecordsSuggestions(view.records, prepared.suggestions)
      : view.records,
    roots: viewRootsEmpty
      ? view.roots
      : mapSafeRoots(view.roots, (rKey, nodes) =>
          prepared && !prepared.permittedRoots.has(rKey)
            ? nodes
            : projectGuardedList(
                nodes,
                rawDoc.roots && Object.hasOwn(rawDoc.roots, rKey)
                  ? rawDoc.roots[rKey]
                  : [],
                prepared?.permittedRoots.get(rKey) ?? null,
                prepared?.maskedRoots.get(rKey) ?? null,
                rKey
              )
        ),
  };
}
