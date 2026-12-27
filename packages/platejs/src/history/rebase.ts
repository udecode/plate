import { pathEquals, sameValue } from '../core/clone';
import { appendComposedSteps, transformStepLists } from '../core/ot';
import { asObject, nonEmptyString } from '../core/plugin-utils';
import { explicitRootOf, trySelectionRoot } from '../core/selection-root';
import { invertSteps } from '../core/step-invert';
import { mapSelection } from '../core/step-mapping';
import type { Selection, Step } from '../core/types';
import type { HistorySessionContext } from './session-ctx';
import { hasEntryContent, type HistoryEntry } from './types';

export const sameTarget = (
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
): boolean => a.root === b.root && pathEquals(a.path, b.path);

const stripNoOpMoves = (steps: readonly Step[]): Step[] =>
  steps.filter(
    (s) =>
      !(
        s.kind === 'moveNode' &&
        s.fromRoot === s.toRoot &&
        pathEquals(s.from, s.to)
      )
  );

export function extractAuthorFilter(
  options?: Readonly<Record<string, unknown>>
): ReadonlySet<string> | null {
  const authors = asObject(options?.filter)?.authors;
  if (!Array.isArray(authors) || !authors.length) return null;
  const set = new Set<string>(authors.filter(nonEmptyString));
  return set.size ? set : null;
}

export function findNextEntryIndex(
  stack: readonly HistoryEntry[],
  floor: number,
  authorFilter: ReadonlySet<string> | null
): number {
  if (floor <= 0) return -1;
  if (authorFilter === null) return floor - 1;
  for (let i = Math.min(floor, stack.length) - 1; i >= 0; i -= 1) {
    const uid = stack[i]?.userId;
    if (uid !== undefined && authorFilter.has(uid)) return i;
  }
  return -1;
}

function compactEmptyEntries(stack: HistoryEntry[]): boolean {
  let write = 0;
  for (const entry of stack) {
    if (hasEntryContent(entry)) {
      stack[write] = entry;
      write += 1;
    }
  }
  if (stack.length === write) return false;
  stack.length = write;
  return true;
}

function mapSelOverSteps(
  sel: Selection | null,
  steps: readonly Step[]
): Selection | null {
  let cur = sel;
  for (const s of steps) {
    if (!cur) return null;
    if (s.kind !== 'setSelection') cur = mapSelection(cur, s);
  }
  return cur;
}

/**
 * Rebases a history stack top-down over `remoteSteps`, threading `bPrime` across
 * each layer so every entry `E[i]` and its `selectionBefore`/`selectionAfter`
 * transform in their exact document domain (`D_{i+1}` vs `D_i`).
 */
export function rebaseStackTopDown(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[],
  isUndoStack: boolean,
  startIndex = stack.length - 1
): boolean {
  if (!remoteSteps.length || startIndex < 0) return false;
  let cur: readonly Step[] = remoteSteps;
  let changed = false;
  for (let i = startIndex; i >= 0 && cur.length > 0; i -= 1) {
    const entry = stack[i];
    const prevSteps = entry.steps;
    const { aPrime, bPrime } = transformStepLists(prevSteps, cur, false);
    const cleaned = stripNoOpMoves(aPrime);
    const adjusted = entry.replayGuard
      ? entry.replayGuard.rebase(cur, cleaned)
      : cleaned;
    if (adjusted && !sameValue(adjusted, prevSteps)) {
      entry.steps = adjusted;
      changed = true;
    }
    if (!entry.rebased) entry.rebased = true;
    const nextAfter = mapSelOverSteps(
      entry.selectionAfter,
      isUndoStack ? cur : bPrime
    );
    const nextBefore = mapSelOverSteps(
      entry.selectionBefore,
      isUndoStack ? bPrime : cur
    );
    if (nextAfter !== entry.selectionAfter) {
      entry.selectionAfter = nextAfter;
      changed = true;
    }
    if (nextBefore !== entry.selectionBefore) {
      entry.selectionBefore = nextBefore;
      changed = true;
    }
    cur = bPrime;
  }
  return compactEmptyEntries(stack) || changed;
}

export function rebasePendingRemoteStacks(
  undoStack: HistoryEntry[],
  redoStack: HistoryEntry[],
  rawRemoteSteps: readonly Step[],
  effectiveRemoteSteps: readonly Step[],
  rebasedPending: ReadonlyArray<
    Readonly<{ readonly prevSteps: readonly Step[] }>
  >
): boolean {
  let uChanged = false;
  const allPrevSteps: Step[] = [];
  for (const p of rebasedPending) allPrevSteps.push(...p.prevSteps);
  const composedPrevSteps =
    allPrevSteps.length > 0
      ? appendComposedSteps([], allPrevSteps, false)
      : allPrevSteps;
  let matchedCount = 0;
  if (allPrevSteps.length > 0 && undoStack.length > 0) {
    const revFwd: Step[][] = [];
    for (let i = undoStack.length - 1; i >= 0; i -= 1) {
      const entry = undoStack[i];
      if (!entry.steps.length) break;
      revFwd.push(invertSteps(entry.steps));
      const fwdConcat: Step[] = [];
      for (let j = revFwd.length - 1; j >= 0; j -= 1) {
        fwdConcat.push(...revFwd[j]);
      }
      const composedFwd = appendComposedSteps([], fwdConcat, false);
      if (
        sameValue(fwdConcat, allPrevSteps) ||
        sameValue(composedFwd, allPrevSteps) ||
        sameValue(composedFwd, composedPrevSteps)
      ) {
        matchedCount = revFwd.length;
        break;
      }
      if (fwdConcat.length > allPrevSteps.length + 16) break;
    }
  }
  if (matchedCount > 0) {
    const startIdx = undoStack.length - matchedCount;
    let curRemote: readonly Step[] = rawRemoteSteps;
    for (let i = startIdx; i < undoStack.length; i += 1) {
      const entry = undoStack[i];
      const { aPrime, bPrime } = transformStepLists(
        invertSteps(entry.steps),
        curRemote,
        'pending'
      );
      const nextInv = stripNoOpMoves(invertSteps(aPrime));
      entry.steps = entry.replayGuard
        ? (entry.replayGuard.rebase(curRemote, nextInv) ?? nextInv)
        : nextInv;
      entry.rebased = true;
      entry.selectionBefore = mapSelOverSteps(entry.selectionBefore, curRemote);
      entry.selectionAfter = mapSelOverSteps(entry.selectionAfter, bPrime);
      curRemote = bPrime;
      uChanged = true;
    }
    if (rebaseStackTopDown(undoStack, rawRemoteSteps, true, startIdx - 1)) {
      uChanged = true;
    }
    if (compactEmptyEntries(undoStack)) uChanged = true;
  } else {
    uChanged = rebaseStackTopDown(undoStack, effectiveRemoteSteps, true);
  }
  const rChanged = rebaseStackTopDown(redoStack, effectiveRemoteSteps, false);
  return uChanged || rChanged;
}

export const getSelectionRoot = (sel: Selection | null | undefined) =>
  explicitRootOf(sel) || trySelectionRoot(sel) || 'main';

export function collectStepRoots(steps: readonly Step[]): Set<string> {
  const roots = new Set<string>();
  for (const s of steps) {
    if (s.kind === 'moveNode') {
      roots.add(s.fromRoot ?? 'main');
      roots.add(s.toRoot ?? 'main');
    } else {
      const r = explicitRootOf(s);
      if (r) roots.add(r);
      else if (
        s.kind !== 'setSelection' &&
        s.kind !== 'recordOp' &&
        s.kind !== 'setMeta'
      ) {
        roots.add('main');
      }
    }
  }
  return roots;
}

export function rebaseBothStacks(
  ctx: HistorySessionContext,
  steps: readonly Step[]
): void {
  const { undoStack, redoStack } = ctx.state;
  if (!steps.length || (!undoStack.length && !redoStack.length)) return;
  ctx.mergeBreak = true;
  const uChanged = rebaseStackTopDown(undoStack, steps, true);
  const rChanged = rebaseStackTopDown(redoStack, steps, false);
  if (uChanged || rChanged) ctx.historyBus.notify();
}

export function sameRootScope(
  prev: readonly Step[],
  steps: readonly Step[]
): boolean {
  const roots = collectStepRoots(prev);
  if (!roots.size) return true;
  for (const r of collectStepRoots(steps)) {
    if (!roots.has(r)) return false;
  }
  return true;
}
