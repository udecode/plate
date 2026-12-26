import {
  blocksDuplicate,
  blocksInsert,
  blocksReset,
  blocksSet,
  breakExit,
  breakInsert,
  marksAdd,
  marksRemove,
  nodesInsert,
  nodesMerge,
  nodesMove,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesSplit,
  nodesUnwrap,
  nodesWrap,
  sliceDelete,
  sliceReplace,
  textDelete,
  textDeleteBackward,
  textDeleteForward,
  textInsert,
  toggleMark,
  type Transaction,
  valueReplace,
} from '../../core';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import { getTxDraft } from '../../core/tx-internal';
import { GRID_UNSUPPORTED_MESSAGE } from '../contracts';
import type { AuthoredProposeOptions } from '../contracts';
import { readSuggestionsFromValue } from '../projection';
import { buildRemapRecordSteps, stepAffectsPositions } from '../remap';
import {
  docHasAnyInlineAuthored,
  hasAnyRecordSuggestions,
  isPlainRecord,
} from '../verdict-helpers';
import { installEditingReviewInterception } from './intercept-editing';
import { installSuggestInterception } from './intercept-suggest';
import {
  type AuthoredSession,
  collectTouchedSuggestionIds,
  currentAuthorId,
  effectiveMode,
  emitGridRefusalOnSession,
  isPreviewViewActive,
} from './session';
import {
  type AuthoredTxContext,
  createTxContext,
  makeSugId,
  type MutableTx,
  overrideMethod,
  overrideVerb,
  restoreSavedEntries,
} from './tx-context';

const PREVIEW_DROP_VERBS = [
  textInsert,
  textDelete,
  textDeleteBackward,
  textDeleteForward,
  sliceDelete,
  sliceReplace,
  breakInsert,
  breakExit,
  marksAdd,
  marksRemove,
  toggleMark,
  nodesInsert,
  nodesMerge,
  nodesMove,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesSplit,
  nodesUnwrap,
  nodesWrap,
  blocksDuplicate,
  blocksInsert,
  blocksReset,
  blocksSet,
  valueReplace,
] as const;

const createRawTxRestorer = (ctx: AuthoredTxContext) => () => {
  const snapshot = new Map<keyof MutableTx, unknown>();
  for (const [key, orig] of ctx.savedEntries) {
    snapshot.set(key, ctx.tx[key]);
    (ctx.tx as unknown as Record<string, unknown>)[key] = orig;
  }
  const draft = getTxDraft(ctx.rawTx);
  const savedInterceptors = draft.verbInterceptors;
  const savedHasInterceptors = draft.hasInterceptors;
  draft.verbInterceptors = undefined;
  draft.hasInterceptors = false;
  return () => {
    for (const [key, fn] of snapshot) {
      (ctx.tx as unknown as Record<string, unknown>)[key] = fn;
    }
    draft.verbInterceptors = savedInterceptors;
    draft.hasInterceptors = savedHasInterceptors;
  };
};

const activateProposeOnCtx = (
  ctx: AuthoredTxContext,
  addTag: ((tag: string) => void) | undefined,
  opts?: AuthoredProposeOptions
): string => {
  const explicit =
    typeof opts?.changeId === 'string' && opts.changeId.length > 0
      ? opts.changeId
      : typeof opts?.id === 'string' && opts.id.length > 0
        ? opts.id
        : undefined;
  const rawOptsRec = opts as Readonly<Record<string, unknown>> | undefined;
  const authorId =
    typeof rawOptsRec?.authorId === 'string' && rawOptsRec.authorId.length > 0
      ? rawOptsRec.authorId
      : currentAuthorId(ctx.session);
  const resolvedId = explicit ?? makeSugId(ctx, authorId);
  addTag?.('authored:propose');
  ctx.txProposeActive = true;
  ctx.txProposeGroupId = resolvedId;
  ctx.txProposeData =
    opts?.data && isPlainRecord(opts.data) ? opts.data : undefined;
  if (ctx.interceptionMode !== 'full') {
    installSuggestInterception(ctx, true);
  }
  return resolvedId;
};

const runWithSessionTx = (
  session: AuthoredSession,
  rawTx: Transaction,
  origPushStep: Transaction['pushStep'],
  activator: (opts?: AuthoredProposeOptions) => string,
  restorer: (() => () => void) | null,
  getCtx: () => AuthoredTxContext | null,
  next: () => void,
  onCleanup?: () => void
): void => {
  const prevActiveTx = session.activeTx;
  const prevRawTxRestorer = session.activeRawTxRestorer;
  const prevActivator = session.activeTxProposeActivator;
  session.activeTx = { pushStep: origPushStep, tx: rawTx };
  session.activeRawTxRestorer = restorer;
  session.activeTxProposeActivator = activator;
  try {
    next();
    const ctx = getCtx();
    if (ctx && ctx.redirectedSelection !== null) {
      const nextSel = ctx.redirectedSelection;
      ctx.redirectedSelection = null;
      ctx.origSetSelection(nextSel);
    }
  } finally {
    onCleanup?.();
    session.txCollaborationBypass = false;
    session.activeTx = prevActiveTx;
    session.activeRawTxRestorer = prevRawTxRestorer;
    session.activeTxProposeActivator = prevActivator;
    const ctx = getCtx();
    if (ctx) restoreSavedEntries(ctx);
  }
};

const handleInterceptTagAdd = (
  session: AuthoredSession,
  tag: string,
  getCtx: () => AuthoredTxContext | null,
  activatePropose: () => string
): void => {
  if (tag === 'collaboration') {
    session.txCollaborationBypass = true;
    const ctx = getCtx();
    if (ctx) restoreSavedEntries(ctx);
  } else if (tag === 'authored:propose') {
    const ctx = getCtx();
    if (!ctx || (!ctx.txProposeActive && ctx.interceptionMode !== 'full')) {
      activatePropose();
    }
  }
};

const markDecideStepsRemapped = (
  session: AuthoredSession,
  rawTx: Transaction
): boolean => {
  if (!session.allowInternalDecide) return false;
  for (const step of rawTx.steps) session.remappedStepObjects.add(step);
  return true;
};

export function handleInterceptTx(
  session: AuthoredSession,
  rawTx: Transaction,
  next: () => void
): any {
  if (
    session.decidingDepth > 0 ||
    rawTx.tags?.has?.('collaboration') === true ||
    isTrustedEditorInit(session.host)
  ) {
    const wasCollab = rawTx.tags?.has?.('collaboration') === true;
    if (wasCollab) session.txCollaborationBypass = true;
    try {
      next();
    } finally {
      if (wasCollab) session.txCollaborationBypass = false;
    }
    return undefined;
  }

  if (
    effectiveMode(session) !== 'suggesting' &&
    !isPreviewViewActive(session) &&
    !session.txRefusedAbort &&
    !(session.txCellSpanExpanded && !session.txGridInsertedInTx) &&
    rawTx.tags?.has?.('authored:propose') !== true
  ) {
    const beforeValue = session.host.getValue();
    const hasBeforeSugs = hasAnyRecordSuggestions(beforeValue);
    if (session.sessionHasInlineAuthored === null) {
      session.sessionHasInlineAuthored = docHasAnyInlineAuthored(beforeValue);
    }
    if (!hasBeforeSugs && !session.sessionHasInlineAuthored) {
      const tx = rawTx as MutableTx;
      const mutableTags = tx.tags as
        | { add?: (tag: string) => void; has?: (tag: string) => boolean }
        | undefined;
      const origTagsAdd =
        typeof mutableTags?.add === 'function' ? mutableTags.add : null;
      const lazy: { ctx: AuthoredTxContext | null } = { ctx: null };
      const ensureCtx = () => {
        if (!lazy.ctx) {
          if (mutableTags && origTagsAdd) mutableTags.add = origTagsAdd;
          lazy.ctx = createTxContext(session, rawTx);
          session.activeRawTxRestorer = createRawTxRestorer(lazy.ctx);
        }
        return lazy.ctx;
      };
      const activatePropose = (opts?: AuthoredProposeOptions): string =>
        activateProposeOnCtx(ensureCtx(), origTagsAdd ?? undefined, opts);
      if (mutableTags && origTagsAdd) {
        mutableTags.add = (tag: string) => {
          origTagsAdd(tag);
          handleInterceptTagAdd(session, tag, () => lazy.ctx, activatePropose);
        };
      }
      runWithSessionTx(
        session,
        rawTx,
        tx.pushStep,
        activatePropose,
        null,
        () => lazy.ctx,
        next,
        () => {
          if (mutableTags && origTagsAdd) mutableTags.add = origTagsAdd;
        }
      );
      markDecideStepsRemapped(session, rawTx);
      return undefined;
    }
  }

  const ctx = createTxContext(session, rawTx);
  const activatePropose = (opts?: AuthoredProposeOptions): string =>
    activateProposeOnCtx(ctx, ctx.origTags?.add?.bind(ctx.origTags), opts);

  if (ctx.origTags && typeof ctx.origTags.add === 'function') {
    const origTagsAdd = ctx.origTags.add.bind(ctx.origTags);
    overrideMethod(ctx, 'tags', {
      ...ctx.origTags,
      add: (tag: string) => {
        origTagsAdd(tag);
        handleInterceptTagAdd(ctx.session, tag, () => ctx, activatePropose);
      },
      has: (tag: string) => ctx.origTags.has?.(tag) ?? false,
    });
  }

  if (ctx.session.txRefusedAbort) {
    return { allow: false, reason: 'authored-refusal' };
  }
  if (ctx.session.txCellSpanExpanded && !ctx.session.txGridInsertedInTx) {
    return emitGridRefusalOnSession(ctx.session, GRID_UNSUPPORTED_MESSAGE);
  }
  if (isPreviewViewActive(ctx.session)) {
    let attemptedMutation = false;
    const dropMutation = () => {
      attemptedMutation = true;
    };
    overrideMethod(ctx, 'setSelection', (sel) => {
      if (!attemptedMutation) ctx.origSetSelection(sel);
    });
    overrideMethod(ctx, 'pushStep', (step) => {
      if (step.kind === 'setSelection') {
        if (!attemptedMutation) ctx.origPushStep(step);
        return;
      }
      attemptedMutation = true;
    });
    for (const k of [
      'insertText',
      'deleteText',
      'insertNodes',
      'removeNodes',
      'splitNode',
      'splitLeaf',
      'joinNodes',
      'moveNode',
      'setNodeProps',
      'setLeafMarks',
      'createRoot',
      'deleteRoot',
      'setMeta',
      'setStoredMarks',
    ] as const) {
      overrideMethod(ctx, k, dropMutation as MutableTx[typeof k]);
    }
    for (const verb of PREVIEW_DROP_VERBS) {
      overrideVerb(ctx, verb as (...args: any[]) => any, () => {
        attemptedMutation = true;
        return false;
      });
    }
    try {
      next();
    } finally {
      restoreSavedEntries(ctx);
    }
    return undefined;
  }

  const restorer = createRawTxRestorer(ctx);

  if (effectiveMode(ctx.session) === 'suggesting') {
    installSuggestInterception(ctx, false);
    runWithSessionTx(
      session,
      rawTx,
      ctx.origPushStep,
      activatePropose,
      restorer,
      () => ctx,
      next
    );
    return undefined;
  }

  const beforeValue = ctx.session.host.getValue();
  const hasBeforeSugs = hasAnyRecordSuggestions(beforeValue);
  if (ctx.session.sessionHasInlineAuthored === null) {
    ctx.session.sessionHasInlineAuthored = docHasAnyInlineAuthored(beforeValue);
  }
  if (ctx.origTags?.has?.('authored:propose') === true) {
    activatePropose();
  } else if (ctx.session.sessionHasInlineAuthored || hasBeforeSugs) {
    installEditingReviewInterception(ctx);
  }
  const beforeSuggestions = hasBeforeSugs
    ? readSuggestionsFromValue(beforeValue)
    : [];
  runWithSessionTx(
    session,
    rawTx,
    ctx.origPushStep,
    activatePropose,
    restorer,
    () => ctx,
    next
  );
  if (
    markDecideStepsRemapped(ctx.session, ctx.rawTx) ||
    ctx.txProposeActive ||
    beforeSuggestions.length === 0
  ) {
    return undefined;
  }
  const recordedSteps = ctx.rawTx.steps;
  if (!recordedSteps.some(stepAffectsPositions)) return undefined;

  const remapSteps = buildRemapRecordSteps(
    beforeSuggestions,
    recordedSteps,
    ctx.rawTx.getValue(),
    collectTouchedSuggestionIds(recordedSteps)
  );
  const beforeRemapLen = ctx.rawTx.steps.length;
  for (const rs of remapSteps) {
    if (rs.kind !== 'recordOp') continue;
    if (rs.next === undefined) {
      ctx.rawTx.deleteRecord('suggestions', rs.id);
    } else {
      ctx.rawTx.setRecord('suggestions', rs.id, rs.next);
    }
  }
  for (let i = beforeRemapLen; i < ctx.rawTx.steps.length; i += 1) {
    ctx.session.trustedRemapSteps.add(ctx.rawTx.steps[i]);
  }
  for (const step of ctx.rawTx.steps) {
    ctx.session.remappedStepObjects.add(step);
  }
  return undefined;
}
