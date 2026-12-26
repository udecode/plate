import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  type Path,
  type Step,
} from '../core';
import { isPlainObj as isPlainRecord } from '../core/plugin-utils';
import type { SuggestionRecord } from './projection';

export { isPlainRecord };

export function isReviewMarkKey(key: string): boolean {
  return (
    key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_')
  );
}

export function getDocRootNodes(
  doc: DocumentValue,
  root?: string
): readonly Descendant[] {
  return root && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : doc.children;
}

export function forEachDocRoot(
  doc: DocumentValue,
  visit: (nodes: readonly Descendant[], root: string | undefined) => void
): void {
  visit(doc.children, undefined);
  if (!doc.roots) return;
  for (const rKey of Object.keys(doc.roots)) {
    if (isSafeObjectKey(rKey) && Object.hasOwn(doc.roots, rKey)) {
      const nodes = doc.roots[rKey];
      if (Array.isArray(nodes)) visit(nodes, rKey);
    }
  }
}

export function walkDocPreOrder(
  doc: DocumentValue,
  visit: (
    node: Descendant,
    path: Path,
    root: string | undefined
  ) => boolean | void
): void {
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (visit(node, path, root) === true) continue;
      if (isElementNode(node)) walk(node.children, path, root);
    }
  };
  forEachDocRoot(doc, (nodes, root) => walk(nodes, [], root));
}

export function walkDocPostOrder(
  doc: DocumentValue,
  visit: (node: Descendant, path: Path, root: string | undefined) => void
): void {
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ) => {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isElementNode(node)) walk(node.children, path, root);
      visit(node, path, root);
    }
  };
  forEachDocRoot(doc, (nodes, root) => walk(nodes, [], root));
}

export function firstNonEmptyString(...vals: unknown[]): string | undefined {
  for (const v of vals) {
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

export function getDocVerdicts(
  records: DocumentValue['records'] | undefined
): Readonly<Record<string, unknown>> | undefined {
  const raw = records?.['authored-verdicts'];
  return isPlainRecord(raw) && Object.keys(raw).length > 0 ? raw : undefined;
}

function parseSingleVerdictOutcome(
  entry: unknown
): 'accepted' | 'contested' | 'rejected' | null {
  const raw = isPlainRecord(entry)
    ? (entry.outcome ??
      entry.verdict ??
      entry.status ??
      entry.action ??
      entry.decision)
    : entry;
  if (raw === 'accepted' || raw === 'accept') return 'accepted';
  if (raw === 'rejected' || raw === 'reject') return 'rejected';
  if (raw === 'contested') return 'contested';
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
    } else if (
      isPlainRecord(val) &&
      (val.change === id || val.changeId === id || val.groupId === id)
    ) {
      record(parseSingleVerdictOutcome(val));
    }
  }
  if (hasContested || (hasAccepted && hasRejected)) return 'contested';
  if (hasAccepted) return 'accepted';
  if (hasRejected) return 'rejected';
  return null;
}

function hasVerdictForId(
  verdicts: Readonly<Record<string, unknown>>,
  id: string
): boolean {
  if (
    Object.hasOwn(verdicts, id) ||
    Object.hasOwn(verdicts, `${id}:accepted`) ||
    Object.hasOwn(verdicts, `${id}:rejected`) ||
    Object.hasOwn(verdicts, `${id}:contested`)
  ) {
    return true;
  }
  return Object.values(verdicts).some(
    (val) =>
      isPlainRecord(val) &&
      (val.change === id || val.changeId === id || val.groupId === id)
  );
}

const getEntryVerdictIds = (entry: Readonly<Record<string, unknown>>) => ({
  changeId: firstNonEmptyString(entry.change, entry.id),
  groupId: firstNonEmptyString(entry.groupId),
});

export function getAuthoredMarkVerdictOutcome(
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): 'accepted' | 'contested' | 'rejected' | null {
  if (!verdicts) return null;
  const { changeId, groupId } = getEntryVerdictIds(entry);
  return (
    (changeId !== undefined
      ? readVerdictOutcomeFromMap(verdicts, changeId)
      : null) ??
    (groupId !== undefined
      ? readVerdictOutcomeFromMap(verdicts, groupId)
      : null)
  );
}

export function isAuthoredMarkVerdictSettled(
  entry: Readonly<Record<string, unknown>>,
  verdicts: Readonly<Record<string, unknown>> | undefined
): boolean {
  if (!verdicts) return false;
  const { changeId, groupId } = getEntryVerdictIds(entry);
  return (
    (changeId !== undefined && hasVerdictForId(verdicts, changeId)) ||
    (groupId !== undefined && hasVerdictForId(verdicts, groupId))
  );
}

export function hasOwnInlineAuthoredProps(
  node: Readonly<Record<string, unknown>>
): boolean {
  return (
    Object.hasOwn(node, 'authored') ||
    Object.hasOwn(node, 'suggestion') ||
    Object.keys(node).some((key) => key.startsWith('suggestion_'))
  );
}

function nodesHaveAnyInlineAuthored(nodes: readonly Descendant[]): boolean {
  return nodes.some(
    (node) =>
      hasOwnInlineAuthoredProps(node) ||
      (isElementNode(node) && nodesHaveAnyInlineAuthored(node.children))
  );
}

export function docHasAnyInlineAuthored(doc: DocumentValue): boolean {
  let found = false;
  forEachDocRoot(doc, (nodes) => {
    if (!found && nodesHaveAnyInlineAuthored(nodes)) found = true;
  });
  return found;
}

export function hasAnyRecordSuggestions(doc: DocumentValue): boolean {
  const sugs = doc.records?.suggestions;
  return Boolean(
    sugs && typeof sugs === 'object' && Object.keys(sugs).some(isSafeObjectKey)
  );
}

export function stepIntroducesInlineAuthored(step: Step): boolean {
  if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
    return Object.keys(step.next).some(isReviewMarkKey);
  }
  if (step.kind === 'spliceChildren') {
    return step.insert.length > 0 && nodesHaveAnyInlineAuthored(step.insert);
  }
  return (
    step.kind === 'rootOp' &&
    step.op === 'create' &&
    step.next !== undefined &&
    nodesHaveAnyInlineAuthored(step.next)
  );
}

export function countDocElements(doc: DocumentValue): number {
  let count = 0;
  walkDocPreOrder(doc, (node) => {
    if (isElementNode(node)) count += 1;
  });
  return count;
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
  return (
    nextKeys.length > 0 &&
    nextKeys.every((k) => k === 'locked') &&
    (!step.prev || Object.keys(step.prev).every((k) => k === 'locked'))
  );
}
