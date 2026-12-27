import { pathEquals } from '../core/clone';
import { IGNORED_HISTORY_STEPS } from '../core/persistence';
import { isString } from '../core/plugin-utils';
import { AuthoredPolicyPort, LockPolicyPort } from '../core/ports';
import { invertSteps } from '../core/step-invert';
import { isTrustedRemoteActive } from '../core/trusted-remote';
import { type Commit, isTextNode, type Step } from '../core/types';
import {
  checkDeferredOnCommit,
  onDeferredReactive,
  takeDeferredReactiveDir,
} from './effects';
import { rebaseBothStacks, sameRootScope, sameTarget } from './rebase';
import {
  type HistorySessionContext,
  sessionClearHistory,
  sessionDiscardRedos,
  sessionInternals,
  sessionLiveConfig,
  sessionPushCapped,
} from './session-ctx';
import {
  allocEntryId,
  type HistoryEntry,
  isHistoryMetaSkipped,
  isPlainObj,
  propKeys,
} from './types';

function mergeUndoText(
  previous: Step,
  current: Extract<Step, { kind: 'spliceText' }>
): Step | null {
  const { insert, removed, offset } = current;
  if (previous.kind === 'spliceChildren') {
    const [leaf] = previous.removed;
    if (
      !insert ||
      removed ||
      previous.insert.length ||
      previous.removed.length !== 1 ||
      !isTextNode(leaf) ||
      previous.root !== current.root ||
      offset !== leaf.text.length ||
      !pathEquals([...previous.path, previous.index], current.path)
    ) {
      return null;
    }
    return { ...previous, removed: [{ ...leaf, text: leaf.text + insert }] };
  }
  if (previous.kind !== 'spliceText' || !sameTarget(previous, current)) {
    return null;
  }
  if (
    !previous.insert &&
    previous.removed &&
    insert &&
    !removed &&
    previous.offset + previous.removed.length === offset
  ) {
    return { ...previous, removed: previous.removed + insert };
  }
  if (previous.insert && !previous.removed && removed && !insert) {
    if (offset + removed.length === previous.offset) {
      return { ...previous, insert: removed + previous.insert, offset };
    }
    if (offset === previous.offset) {
      return { ...previous, insert: previous.insert + removed };
    }
  }
  return null;
}

const isStructStep = (s: Step): boolean =>
  s.kind !== 'spliceText' && s.kind !== 'setProps' && s.kind !== 'setLeafMarks';

function mergeEntrySteps(
  entry: HistoryEntry,
  steps: Step[],
  hasEffects: boolean,
  force: boolean,
  isNormalizeMerge = false
): boolean {
  const current = steps[0];
  if (steps.length === 1 && current.kind === 'spliceText') {
    const merged = mergeUndoText(entry.steps[0], current);
    if (merged) {
      entry.steps[0] = merged;
      return true;
    }
    if (!force || (!isNormalizeMerge && entry.steps.some(isStructStep))) {
      return false;
    }
  }
  if (
    !hasEffects &&
    !entry.effects.length &&
    steps.length === entry.steps.length &&
    steps.every((s) => s.kind === 'setProps') &&
    entry.steps.every((s) => s.kind === 'setProps')
  ) {
    const merged = entry.steps.map((prev, index) => {
      const cur = steps[steps.length - 1 - index];
      if (!sameTarget(prev, cur)) return null;
      const pk = propKeys(prev);
      const ck = propKeys(cur);
      if (!pk.size || pk.size !== ck.size) return null;
      for (const k of pk) if (!ck.has(k)) return null;
      return { ...prev, prev: { ...cur.next } };
    });
    if (merged.every((step) => step !== null)) {
      Object.assign(entry.steps, merged);
      return true;
    }
  }
  if (!force) return false;
  entry.steps = [...invertSteps(steps), ...entry.steps];
  return true;
}

export function handleHistoryCommit(
  ctx: HistorySessionContext,
  commit: Commit
): void {
  const { host, state } = ctx;
  const { pendingEffects, undoStack } = state;
  if (commit.sessionSwapped === true) {
    pendingEffects.length = 0;
    return;
  }
  if (ctx.replayCommitInFlight) {
    ctx.replayCommitInFlight = false;
    ctx.replayCommitted = true;
    pendingEffects.length = 0;
    return;
  }
  if (checkDeferredOnCommit(ctx, commit)) {
    pendingEffects.length = 0;
    return;
  }
  if ('replaced' in commit && commit.replaced === true) {
    sessionClearHistory(ctx);
    return;
  }
  const { meta, steps, tags, selectionAfter } = commit;
  const { origin, merge } = meta;
  let schemaRecords: Record<string, unknown> | null | undefined;
  const docSteps = steps.filter((step) => {
    if (
      step.kind === 'setSelection' ||
      (meta.save !== true && IGNORED_HISTORY_STEPS.has(step))
    ) {
      return false;
    }
    if (step.kind !== 'recordOp') return true;
    if (
      step.collection === 'ink-rounds' ||
      (step.collection === 'ink-copies' && step.prev === undefined)
    ) {
      return false;
    }
    if (schemaRecords === undefined) {
      const recs = sessionInternals(ctx)?.getSchemaConfig?.()?.records;
      schemaRecords = isPlainObj(recs) ? recs : null;
    }
    if (!schemaRecords) return true;
    const col = schemaRecords[step.collection];
    return !isPlainObj(col) || col.history !== 'retain';
  });
  const deferredDir = takeDeferredReactiveDir(ctx, steps);
  if (deferredDir !== undefined || ctx.inReplay) {
    pendingEffects.length = 0;
    rebaseBothStacks(ctx, docSteps);
    if (deferredDir !== undefined) {
      onDeferredReactive(ctx, deferredDir);
    } else if (docSteps.length) ctx.pendingReactiveSteps?.push(...docSteps);
    return;
  }
  const rawMeta = meta as Record<string, unknown>;
  const lockOnly =
    !pendingEffects.length &&
    docSteps.length > 0 &&
    docSteps.every(
      (s) =>
        s.kind === 'setProps' &&
        Object.hasOwn(s.next, 'locked') &&
        Object.keys(s.next).length === 1 &&
        Object.keys(s.prev).every((k) => k === 'locked')
    ) &&
    host.getPort(LockPolicyPort) !== undefined;
  const skipHistory =
    lockOnly ||
    isHistoryMetaSkipped(rawMeta) ||
    tags.includes('history-skip') ||
    (origin === 'sync:remote' && isTrustedRemoteActive(host));
  if (skipHistory || !docSteps.length) {
    pendingEffects.length = 0;
    if (skipHistory && !tags.includes('history:rebased')) {
      rebaseBothStacks(ctx, docSteps);
    }
    return;
  }
  const cfg = sessionLiveConfig(ctx);
  if (
    (origin !== undefined && cfg?.ignoredOrigins?.includes(origin)) ||
    (cfg?.trackedOrigins &&
      (origin === undefined || !cfg.trackedOrigins.includes(origin)))
  ) {
    pendingEffects.length = 0;
    rebaseBothStacks(ctx, docSteps);
    return;
  }
  if (state.maxDepth === 0) {
    undoStack.length = 0;
    pendingEffects.length = 0;
    sessionDiscardRedos(ctx);
    ctx.historyBus.notify();
    return;
  }
  const userId = meta.userId ?? host.userId;
  const now = Date.now();
  const effects = pendingEffects.splice(0);
  const prev = undoStack.at(-1);
  const isNormalizeMerge =
    merge === true && isString(origin) && origin.startsWith('normalize:');
  const isolate = tags.includes('history-isolate');
  const effMerge = merge ?? (tags.includes('history-merge') ? true : undefined);
  const canMergeMeta =
    !ctx.mergeBreak &&
    !isolate &&
    !tags.includes('history-push') &&
    state.pendingDirection === null &&
    rawMeta.history !== 'new-batch' &&
    effMerge !== false &&
    prev !== undefined &&
    !prev.rebased &&
    (effMerge === true ||
      (state.mergeWindowMs > 0 &&
        now - prev.timestamp <= state.mergeWindowMs)) &&
    (isNormalizeMerge || (prev.userId === userId && prev.origin === origin)) &&
    prev.steps.length > 0 &&
    sameRootScope(prev.steps, docSteps);
  if (
    canMergeMeta &&
    mergeEntrySteps(
      prev,
      docSteps,
      effects.length > 0,
      effMerge === true,
      isNormalizeMerge
    )
  ) {
    prev.effects.push(...effects);
    prev.selectionAfter = selectionAfter;
    prev.timestamp = now;
  } else {
    sessionPushCapped(ctx, undoStack, {
      effects,
      id: allocEntryId(),
      origin,
      replayGuard: host
        .getPort(AuthoredPolicyPort)
        ?.captureReplayGuard?.(commit),
      selectionAfter,
      selectionBefore: commit.selectionBefore,
      steps: invertSteps(docSteps),
      timestamp: now,
      userId,
    });
    if (state.pendingDirection === null) ctx.mergeBreak = isolate;
  }
  sessionDiscardRedos(ctx);
  ctx.historyBus.notify();
}
