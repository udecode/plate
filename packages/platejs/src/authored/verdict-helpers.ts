import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  type Step,
} from '../core';
import type { SuggestionRecord } from './projection';

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isReviewMarkKey(key: string): boolean {
  return (
    key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_')
  );
}

function parseSingleVerdictOutcome(
  entry: unknown
): 'accepted' | 'contested' | 'rejected' | null {
  if (entry === 'accepted' || entry === 'accept') return 'accepted';
  if (entry === 'rejected' || entry === 'reject') return 'rejected';
  if (entry === 'contested') return 'contested';
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    const raw =
      rec.outcome ?? rec.verdict ?? rec.status ?? rec.action ?? rec.decision;
    if (raw === 'accepted' || raw === 'accept') return 'accepted';
    if (raw === 'rejected' || raw === 'reject') return 'rejected';
    if (raw === 'contested') return 'contested';
  }
  return null;
}

export function readVerdictOutcomeFromMap(
  verdicts: Readonly<Record<string, unknown>>,
  id: string
): 'accepted' | 'contested' | 'rejected' | null {
  let hasAccepted = false;
  let hasRejected = false;
  let hasContested = false;
  const record = (parsed: 'accepted' | 'contested' | 'rejected' | null) => {
    if (parsed === 'contested') hasContested = true;
    else if (parsed === 'accepted') hasAccepted = true;
    else if (parsed === 'rejected') hasRejected = true;
  };
  if (Object.hasOwn(verdicts, id)) {
    record(parseSingleVerdictOutcome(verdicts[id]));
  }
  for (const [k, val] of Object.entries(verdicts)) {
    if (
      k === `${id}:accepted` ||
      k === `${id}:rejected` ||
      k === `${id}:contested`
    ) {
      record(parseSingleVerdictOutcome(val));
      continue;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      if (rec.change === id || rec.changeId === id || rec.groupId === id) {
        record(parseSingleVerdictOutcome(rec));
      }
    }
  }
  if (hasContested || (hasAccepted && hasRejected)) return 'contested';
  if (hasAccepted) return 'accepted';
  if (hasRejected) return 'rejected';
  return null;
}

function nodesHaveAnyInlineAuthored(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (Object.hasOwn(node, 'authored') || Object.hasOwn(node, 'suggestion')) {
      return true;
    }
    for (const key of Object.keys(node)) {
      if (key.startsWith('suggestion_')) return true;
    }
    if (isElementNode(node) && nodesHaveAnyInlineAuthored(node.children)) {
      return true;
    }
  }
  return false;
}

export function docHasAnyInlineAuthored(doc: DocumentValue): boolean {
  if (nodesHaveAnyInlineAuthored(doc.children)) return true;
  if (doc.roots) {
    for (const rKey of Object.keys(doc.roots)) {
      if (
        isSafeObjectKey(rKey) &&
        Object.hasOwn(doc.roots, rKey) &&
        nodesHaveAnyInlineAuthored(doc.roots[rKey])
      ) {
        return true;
      }
    }
  }
  return false;
}

export function hasAnyRecordSuggestions(doc: DocumentValue): boolean {
  const sugs = doc.records?.suggestions;
  if (!sugs || typeof sugs !== 'object') return false;
  for (const k of Object.keys(sugs)) {
    if (isSafeObjectKey(k)) return true;
  }
  return false;
}

export function stepIntroducesInlineAuthored(step: Step): boolean {
  if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
    for (const k of Object.keys(step.next)) {
      if (isReviewMarkKey(k)) return true;
    }
    return false;
  }
  if (step.kind === 'spliceChildren') {
    return step.insert.length > 0 && nodesHaveAnyInlineAuthored(step.insert);
  }
  if (step.kind === 'rootOp') {
    return (
      step.op === 'create' &&
      step.next !== undefined &&
      nodesHaveAnyInlineAuthored(step.next)
    );
  }
  return false;
}

export function countDocElements(doc: DocumentValue): number {
  let count = 0;
  const walk = (nodes: readonly Descendant[]): void => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      count += 1;
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const rKey of Object.keys(doc.roots)) {
      if (isSafeObjectKey(rKey) && Object.hasOwn(doc.roots, rKey)) {
        walk(doc.roots[rKey]);
      }
    }
  }
  return count;
}

export function firstNonEmptyString(...vals: unknown[]): string | undefined {
  for (const v of vals) {
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

export function makeDeleteSuggestionStep(sug: SuggestionRecord): Step {
  return {
    collection: 'suggestions',
    id: sug.id,
    kind: 'recordOp',
    next: undefined,
    prev: cloneValue(sug),
  };
}

export function isLockPropOnlySetProps(step: Step): boolean {
  if (step.kind !== 'setProps') return false;
  const nextKeys = Object.keys(step.next);
  if (nextKeys.length === 0 || !nextKeys.every((k) => k === 'locked')) {
    return false;
  }
  return !step.prev || Object.keys(step.prev).every((k) => k === 'locked');
}
