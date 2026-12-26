import {
  applyStepsToValue,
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
  effectiveMode,
  isPreviewViewActive,
  currentAuthorId,
  emitRefusal,
} from './session';
import {
  createTxContext,
  overrideMethod,
  overrideVerb,
  restoreSavedEntries,
  type MutableTx,
  makeSugId,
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
    if (wasCollab) {
      session.txCollaborationBypass = true;
    }
    try {
      next();
    } finally {
      if (wasCollab) {
        session.txCollaborationBypass = false;
      }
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
      const origTags = tx.tags;
      const origPushStep = tx.pushStep;
      const prevActiveTx = session.activeTx;
      const prevRawTxRestorer = session.activeRawTxRestorer;
      const prevActivator = session.activeTxProposeActivator;
      const mutableTags = origTags as
        | { add?: (tag: string) => void; has?: (tag: string) => boolean }
        | undefined;
      const origTagsAdd =
        typeof mutableTags?.add === 'function' ? mutableTags.add : null;
      const lazy: { ctx: ReturnType<typeof createTxContext> | null } = {
        ctx: null,
      };
      const ensureCtx = () => {
        if (!lazy.ctx) {
          if (mutableTags && origTagsAdd) mutableTags.add = origTagsAdd;
          const created = createTxContext(session, rawTx);
          lazy.ctx = created;
          session.activeRawTxRestorer = () => {
            const snapshot = new Map<keyof MutableTx, unknown>();
            for (const [key, orig] of created.savedEntries) {
              snapshot.set(key, created.tx[key]);
              (created.tx as unknown as Record<string, unknown>)[key] = orig;
            }
            const draft = getTxDraft(created.rawTx);
            const savedInterceptors = draft.verbInterceptors;
            const savedHasInterceptors = draft.hasInterceptors;
            draft.verbInterceptors = undefined;
            draft.hasInterceptors = false;
            return () => {
              for (const [key, fn] of snapshot) {
                (created.tx as unknown as Record<string, unknown>)[key] = fn;
              }
              draft.verbInterceptors = savedInterceptors;
              draft.hasInterceptors = savedHasInterceptors;
            };
          };
        }
        return lazy.ctx;
      };
      const activatePropose = (opts?: AuthoredProposeOptions): string => {
        const activeCtx = ensureCtx();
        const explicit =
          typeof opts?.changeId === 'string' && opts.changeId.length > 0
            ? opts.changeId
            : typeof opts?.id === 'string' && opts.id.length > 0
              ? opts.id
              : undefined;
        const rawOptsRec = opts as
          | Readonly<Record<string, unknown>>
          | undefined;
        const authorId =
          typeof rawOptsRec?.authorId === 'string' &&
          rawOptsRec.authorId.length > 0
            ? rawOptsRec.authorId
            : currentAuthorId(session);
        const resolvedId = explicit ?? makeSugId(activeCtx, authorId);
        origTagsAdd?.('authored:propose');
        activeCtx.txProposeActive = true;
        activeCtx.txProposeGroupId = resolvedId;
        activeCtx.txProposeData =
          opts?.data && isPlainRecord(opts.data) ? opts.data : undefined;
        if (activeCtx.interceptionMode !== 'full') {
          installSuggestInterception(activeCtx, true);
        }
        return resolvedId;
      };
      if (mutableTags && origTagsAdd) {
        mutableTags.add = (tag: string) => {
          origTagsAdd(tag);
          if (tag === 'collaboration') {
            session.txCollaborationBypass = true;
            if (lazy.ctx) restoreSavedEntries(lazy.ctx);
          } else if (
            tag === 'authored:propose' &&
            (!lazy.ctx ||
              (!lazy.ctx.txProposeActive &&
                lazy.ctx.interceptionMode !== 'full'))
          ) {
            activatePropose();
          }
        };
      }
      session.activeTx = { pushStep: origPushStep, tx: rawTx };
      session.activeRawTxRestorer = null;
      session.activeTxProposeActivator = activatePropose;
      try {
        next();
        if (lazy.ctx && lazy.ctx.redirectedSelection !== null) {
          const nextSel = lazy.ctx.redirectedSelection;
          lazy.ctx.redirectedSelection = null;
          lazy.ctx.origSetSelection(nextSel);
        }
      } finally {
        if (mutableTags && origTagsAdd) mutableTags.add = origTagsAdd;
        session.txCollaborationBypass = false;
        session.activeTx = prevActiveTx;
        session.activeRawTxRestorer = prevRawTxRestorer;
        session.activeTxProposeActivator = prevActivator;
        if (lazy.ctx) restoreSavedEntries(lazy.ctx);
      }
      if (session.allowInternalDecide) {
        for (const step of rawTx.steps) {
          session.remappedStepObjects.add(step);
        }
      }
      return undefined;
    }
  }

  const ctx = createTxContext(session, rawTx);

  let activateProposeRef: ((opts?: AuthoredProposeOptions) => string) | null =
    null;

  if (ctx.origTags && typeof ctx.origTags.add === 'function') {
    const origTagsAdd = ctx.origTags.add.bind(ctx.origTags);
    overrideMethod(ctx, 'tags', {
      ...ctx.origTags,
      add: (tag: string) => {
        origTagsAdd(tag);
        if (tag === 'collaboration') {
          ctx.session.txCollaborationBypass = true;
          restoreSavedEntries(ctx);
        } else if (
          tag === 'authored:propose' &&
          !ctx.txProposeActive &&
          ctx.interceptionMode !== 'full'
        ) {
          activateProposeRef?.();
        }
      },
      has: (tag: string) => ctx.origTags.has?.(tag) ?? false,
    });
  }

  if (ctx.session.txRefusedAbort) {
    return { allow: false, reason: 'authored-refusal' };
  }
  if (ctx.session.txCellSpanExpanded && !ctx.session.txGridInsertedInTx) {
    emitRefusal(ctx.session, {
      code: 'unrepresentable',
      message: GRID_UNSUPPORTED_MESSAGE,
      reasons: ['grid'],
    });
    return { allow: false, reason: 'authored-refusal' };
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

  const activatePropose = (opts?: AuthoredProposeOptions): string => {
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
    ctx.origTags?.add?.('authored:propose');
    ctx.txProposeActive = true;
    ctx.txProposeGroupId = resolvedId;
    ctx.txProposeData =
      opts?.data && isPlainRecord(opts.data) ? opts.data : undefined;
    if (ctx.interceptionMode !== 'full') {
      installSuggestInterception(ctx, true);
    }
    return resolvedId;
  };
  activateProposeRef = activatePropose;

  const prevActiveTx = ctx.session.activeTx;
  ctx.session.activeTx = { pushStep: ctx.origPushStep, tx: ctx.rawTx };
  const prevRawTxRestorer = ctx.session.activeRawTxRestorer;
  ctx.session.activeRawTxRestorer = () => {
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
  const prevActivator = ctx.session.activeTxProposeActivator;
  ctx.session.activeTxProposeActivator = activatePropose;

  if (effectiveMode(ctx.session) === 'suggesting') {
    installSuggestInterception(ctx, false);
    try {
      next();
      if (ctx.redirectedSelection !== null) {
        const nextSel = ctx.redirectedSelection;
        ctx.redirectedSelection = null;
        ctx.origSetSelection(nextSel);
      }
    } finally {
      ctx.session.txCollaborationBypass = false;
      ctx.session.activeTx = prevActiveTx;
      ctx.session.activeRawTxRestorer = prevRawTxRestorer;
      ctx.session.activeTxProposeActivator = prevActivator;
      restoreSavedEntries(ctx);
    }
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
  try {
    next();
    if (ctx.redirectedSelection !== null) {
      const nextSel = ctx.redirectedSelection;
      ctx.redirectedSelection = null;
      ctx.origSetSelection(nextSel);
    }
  } finally {
    ctx.session.txCollaborationBypass = false;
    ctx.session.activeTx = prevActiveTx;
    ctx.session.activeRawTxRestorer = prevRawTxRestorer;
    ctx.session.activeTxProposeActivator = prevActivator;
    restoreSavedEntries(ctx);
  }
  if (ctx.session.allowInternalDecide) {
    for (const step of ctx.rawTx.steps) {
      ctx.session.remappedStepObjects.add(step);
    }
    return undefined;
  }
  if (ctx.txProposeActive || beforeSuggestions.length === 0) {
    return undefined;
  }
  const recordedSteps = ctx.rawTx.steps;
  if (!recordedSteps.some(stepAffectsPositions)) return undefined;

  const explicitlyTouched = new Set<string>();
  for (const step of recordedSteps) {
    if (step.kind === 'recordOp' && step.collection === 'suggestions') {
      explicitlyTouched.add(step.id);
    }
  }
  const afterRaw = applyStepsToValue(beforeValue, recordedSteps);
  const remapSteps = buildRemapRecordSteps(
    beforeSuggestions,
    recordedSteps,
    afterRaw,
    explicitlyTouched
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
