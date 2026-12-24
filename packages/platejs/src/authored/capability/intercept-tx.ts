import { applyStepsToValue, type Transaction } from '../../core';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import { GRID_UNSUPPORTED_MESSAGE } from '../contracts';
import type { AuthoredProposeOptions } from '../contracts';
import { readSuggestionsFromValue } from '../projection';
import { buildRemapRecordSteps, stepAffectsPositions } from '../remap';
import type {
  AuthoredChange,
  AuthoredDecision,
  AuthoredResult,
} from '../types';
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
  getHostEditor,
  isPreviewViewActive,
  currentAuthorId,
  emitRefusal,
} from './session';
import {
  createTxContext,
  overrideMethod,
  restoreSavedEntries,
  type MutableTx,
  makeSugId,
} from './tx-context';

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

  const ctx = createTxContext(session, rawTx);

  if (ctx.origTags && typeof ctx.origTags.add === 'function') {
    const origTagsAdd = ctx.origTags.add.bind(ctx.origTags);
    overrideMethod(ctx, 'tags', {
      ...ctx.origTags,
      add: (tag: string) => {
        origTagsAdd(tag);
        if (tag === 'collaboration') {
          ctx.session.txCollaborationBypass = true;
          restoreSavedEntries(ctx);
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
    if (ctx.origText && typeof ctx.origText === 'object') {
      overrideMethod(ctx, 'text', {
        ...ctx.origText,
        delete: dropMutation,
        deleteBackward: dropMutation,
        deleteForward: dropMutation,
        insert: dropMutation,
      });
    }
    if (ctx.origSlice && typeof ctx.origSlice === 'object') {
      overrideMethod(ctx, 'slice', {
        ...ctx.origSlice,
        delete: dropMutation,
        replace: dropMutation,
      });
    }
    if (ctx.origBreak && typeof ctx.origBreak === 'object') {
      overrideMethod(ctx, 'break', {
        ...ctx.origBreak,
        insert: dropMutation,
      });
    }
    if (ctx.origMarks && typeof ctx.origMarks === 'object') {
      overrideMethod(ctx, 'marks', {
        ...ctx.origMarks,
        add: dropMutation,
        remove: dropMutation,
        set: dropMutation,
        setStored: dropMutation,
      });
    }
    if (ctx.origNodes && typeof ctx.origNodes === 'object') {
      overrideMethod(ctx, 'nodes', {
        ...ctx.origNodes,
        insert: dropMutation,
        move: dropMutation,
        remove: dropMutation,
        replace: dropMutation,
        replaceChildren: dropMutation,
        set: dropMutation,
        split: dropMutation,
        unset: dropMutation,
        unwrap: dropMutation,
        wrap: dropMutation,
      });
    }
    try {
      next();
    } finally {
      for (const [key, orig] of ctx.savedEntries) {
        (ctx.tx as unknown as Record<string, unknown>)[key] = orig;
      }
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
    const proposeOpts = {
      ...rawOptsRec,
      authorId:
        typeof rawOptsRec?.authorId === 'string' &&
        rawOptsRec.authorId.length > 0
          ? rawOptsRec.authorId
          : currentAuthorId(ctx.session),
    };
    const resolvedId =
      explicit ??
      (ctx.origAuthoredPropose && !ctx.session.options.createChangeId
        ? String(ctx.origAuthoredPropose(proposeOpts))
        : makeSugId(ctx, proposeOpts.authorId));
    if (
      ctx.origAuthoredPropose &&
      (explicit || ctx.session.options.createChangeId)
    ) {
      ctx.origAuthoredPropose({
        ...proposeOpts,
        id: resolvedId,
      });
    }
    ctx.txProposeActive = true;
    ctx.txProposeGroupId = resolvedId;
    ctx.txProposeData =
      opts?.data && isPlainRecord(opts.data) ? opts.data : undefined;
    if (ctx.interceptionMode !== 'full') {
      installSuggestInterception(ctx, true);
    }
    return resolvedId;
  };

  const prevActiveTx = ctx.session.activeTx;
  ctx.session.activeTx = { pushStep: ctx.origPushStep, tx: ctx.rawTx };
  const prevRawTxRestorer = ctx.session.activeRawTxRestorer;
  ctx.session.activeRawTxRestorer = () => {
    const snapshot = new Map<keyof MutableTx, unknown>();
    for (const [key, orig] of ctx.savedEntries) {
      snapshot.set(key, ctx.tx[key]);
      (ctx.tx as unknown as Record<string, unknown>)[key] = orig;
    }
    return () => {
      for (const [key, fn] of snapshot) {
        (ctx.tx as unknown as Record<string, unknown>)[key] = fn;
      }
    };
  };
  const prevActivator = ctx.session.activeTxProposeActivator;
  ctx.session.activeTxProposeActivator = activatePropose;
  const prevAuthoredObj = ctx.tx.authored;
  if (ctx.tx.authored && typeof ctx.tx.authored === 'object') {
    ctx.tx.authored = {
      ...ctx.tx.authored,
      decide: (
        id: string | AuthoredDecision,
        action?: 'accept' | 'reject'
      ): AuthoredResult | undefined => {
        const editor = getHostEditor(ctx.session);
        if (!editor) return { ids: [], status: 'invalid' };
        const authoredEntry = editor.kit.pluginsByKey.get('authored');
        if (!authoredEntry) return { ids: [], status: 'invalid' };
        const plugin = editor.plugin(authoredEntry.handle) as unknown as {
          readonly commands: {
            readonly decide: (
              d: AuthoredDecision | readonly AuthoredDecision[]
            ) => AuthoredResult | undefined;
          };
        };
        if (typeof id === 'object') {
          return plugin.commands.decide(id);
        }
        if (action !== 'accept' && action !== 'reject') {
          return { ids: [], status: 'invalid' };
        }
        const change = (
          Reflect.get(plugin, 'api') as {
            readonly change: (cid: string) => AuthoredChange | null;
          }
        ).change(id);
        if (!change) return { ids: [], status: 'unchanged' };
        const result = plugin.commands.decide({
          action,
          changes: [change],
        });
        if (result?.status !== 'applied') return result;
        const key = JSON.stringify([id, change.createdAt]);
        const events = ctx.tx.getValue().records?.['authored-events'];
        if (events?.[key]) return result;
        let clock = 1;
        for (const event of Object.values(events ?? {})) {
          if (
            typeof event.lamport === 'number' &&
            Number.isSafeInteger(event.lamport)
          ) {
            clock = Math.max(clock, event.lamport + 1);
          }
        }
        ctx.origSetRecord('authored-events', key, {
          author: change.authorId,
          clock,
          id: key,
          lamport: clock,
          member: { at: change.createdAt, change: id },
          scope: 'doc',
          vv: { doc: clock },
        });
        return result;
      },
      propose: activatePropose,
    };
  }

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
      ctx.tx.authored = prevAuthoredObj;
      restoreSavedEntries(ctx);
    }
    return undefined;
  }

  const beforeValue = ctx.session.host.getValue();
  const hasBeforeSugs = hasAnyRecordSuggestions(beforeValue);
  if (ctx.session.sessionHasInlineAuthored === null) {
    ctx.session.sessionHasInlineAuthored = docHasAnyInlineAuthored(beforeValue);
  }
  if (ctx.session.sessionHasInlineAuthored || hasBeforeSugs) {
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
    ctx.tx.authored = prevAuthoredObj;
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
