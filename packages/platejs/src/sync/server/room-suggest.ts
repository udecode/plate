import {
  applyStepsToValue,
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  sameValue,
  type Step,
} from '../../core';
import { allowSuggestedInk, isInkWrite } from '../../core/ink-admission';
import { isObj, isString, nonEmptyString } from '../../core/plugin-utils';
import { isNonNegativeSafeInt, isPlainRecord } from '../../core/step-validate';
import type { WireEnvelopeV4 } from '../wire';
import type { SyncGrant } from './types';

const SUGGEST_ALLOWED_COLLECTIONS = new Set([
  'authored-changes',
  'comments',
  'suggestions',
]);
const PROPOSE_INSERT_OR_DELETE_KINDS = new Set(['delete', 'insert']);
const PROPOSE_INSERT_ONLY_KINDS = new Set(['insert']);
const QUOTE_KEYS = new Set(['exact', 'prefix', 'suffix']);
const serverDigitizations = new WeakMap<WireEnvelopeV4, Map<string, Step>>();

export function bindServerDigitizations(
  envelope: WireEnvelopeV4,
  proofs: Map<string, Step>
) {
  if (proofs.size) serverDigitizations.set(envelope, proofs);
}

export function getServerDigitizations(
  envelope: WireEnvelopeV4
): Map<string, Step> | undefined {
  return serverDigitizations.get(envelope);
}

function getAuthoredArray(
  node: unknown
): ReadonlyArray<Readonly<Record<string, unknown>>> | null {
  if (!isPlainRecord(node)) return null;
  const raw = node.authored;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  return raw.every(
    (entry) => isPlainRecord(entry) && Boolean(nonEmptyString(entry.kind))
  )
    ? raw
    : null;
}

function isAuthoredEntryOwnedBy(
  entry: Readonly<Record<string, unknown>>,
  actor: string
): boolean {
  const hasAuthorId = isString(entry.authorId);
  const hasAuthor = isString(entry.author);
  return (
    (hasAuthorId || hasAuthor) &&
    (!hasAuthorId || entry.authorId === actor) &&
    (!hasAuthor || entry.author === actor)
  );
}

const isOwnedRecordIfPresent = (value: unknown, actor: string): boolean =>
  value === undefined ||
  (isPlainRecord(value) && isAuthoredEntryOwnedBy(value, actor));

function isNodeAuthoredProposalBy(
  node: Descendant,
  actor: string,
  allowedKinds: ReadonlySet<string>,
  requireMark = true
): boolean {
  const entries = getAuthoredArray(node);
  if (!entries || (requireMark && !entries.length)) return false;
  return (
    entries.every(
      (entry) =>
        isAuthoredEntryOwnedBy(entry, actor) &&
        isString(entry.kind) &&
        allowedKinds.has(entry.kind)
    ) &&
    (!isElementNode(node) ||
      node.children.every((child) =>
        isNodeAuthoredProposalBy(child, actor, allowedKinds, false)
      ))
  );
}

const nonTextDefinedProps = (
  obj: Readonly<Record<string, unknown>>
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(obj).filter(([k, v]) => k !== 'text' && v !== undefined)
  );

function isSuggestAllowedStep(
  step: Step,
  grant: SyncGrant,
  doc: DocumentValue,
  deletionBalance: Map<string, number>
): boolean {
  const addBalance = (key: string, delta: number) =>
    deletionBalance.set(key, (deletionBalance.get(key) ?? 0) + delta);

  if (step.kind === 'setSelection') return true;
  if (step.kind === 'recordOp') {
    if (
      step.collection === 'authored-verdicts' ||
      step.collection === 'authored-landed'
    ) {
      return grant.decide === true;
    }
    if (!SUGGEST_ALLOWED_COLLECTIONS.has(step.collection)) return false;
    if (
      step.collection === 'comments' &&
      isPlainRecord(step.next) &&
      'generation' in step.next &&
      step.next.generation !== doc.records?.comments?.[step.id]?.generation
    ) {
      return false;
    }
    if (grant.decide === true) return true;
    return (
      isOwnedRecordIfPresent(
        doc.records?.[step.collection]?.[step.id],
        grant.actor
      ) && isOwnedRecordIfPresent(step.next, grant.actor)
    );
  }

  if (step.kind === 'spliceChildren') {
    if (
      !step.insert.every((node) =>
        isNodeAuthoredProposalBy(
          node,
          grant.actor,
          PROPOSE_INSERT_OR_DELETE_KINDS
        )
      )
    ) {
      return false;
    }
    for (const node of step.insert) {
      if (
        isTextNode(node) &&
        getAuthoredArray(node)?.every((entry) => entry.kind === 'delete')
      ) {
        addBalance(JSON.stringify([step.root, step.path, node.text]), 1);
      }
    }
    if (!step.removed.length) return true;
    if (
      step.removed.every((node) =>
        isNodeAuthoredProposalBy(node, grant.actor, PROPOSE_INSERT_ONLY_KINDS)
      )
    ) {
      return true;
    }
    return (
      grant.decide === true &&
      step.removed.every((node) => Boolean(getAuthoredArray(node)?.length))
    );
  }

  if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
    const nextKeys = Object.keys(step.next);
    const prevKeys = Object.keys(step.prev);
    const targetNode = getNodeAtDoc(doc, step.path, step.root);
    const prevEntries = targetNode ? getAuthoredArray(targetNode) : null;
    if (!targetNode || !prevEntries) return false;
    if (!nextKeys.includes('authored') && !prevKeys.includes('authored')) {
      return (
        prevEntries.some((entry) => entry.kind === 'insert') &&
        prevEntries.every((entry) => isAuthoredEntryOwnedBy(entry, grant.actor))
      );
    }
    const nextEntries = getAuthoredArray(step.next);
    if (!nextEntries || !getAuthoredArray(step.prev)) return false;
    if (grant.decide === true) return true;

    const added = nextEntries.filter(
      (entry) => !prevEntries.some((prev) => sameValue(entry, prev))
    );
    if (
      !added.every((entry) => isAuthoredEntryOwnedBy(entry, grant.actor)) ||
      (!added.length && nextEntries.length >= prevEntries.length)
    ) {
      return false;
    }
    const isEmptyTextTarget = isTextNode(targetNode) && targetNode.text === '';
    if (added.some((entry) => entry.kind === 'insert' && !isEmptyTextTarget)) {
      return false;
    }

    const props = new Set([...nextKeys, ...prevKeys]);
    props.delete('authored');
    const normalize = (value: unknown) =>
      isTextNode(targetNode) && value === false ? undefined : value;

    for (const entry of prevEntries) {
      if (nextEntries.some((next) => sameValue(next, entry))) continue;
      if (!isAuthoredEntryOwnedBy(entry, grant.actor)) return false;
      if (
        entry.kind === 'delete' ||
        ((entry.kind === 'end' || entry.kind === 'split') && !props.size)
      ) {
        continue;
      }
      const { key } = entry;
      if (
        (entry.kind !== 'format' && entry.kind !== 'update') ||
        !isString(key) ||
        !props.has(key)
      ) {
        return false;
      }
      const value = normalize(step.next[key]);
      const rawBefore = Object.hasOwn(entry, 'before')
        ? entry.before
        : isObj(entry.prev) && Object.hasOwn(entry.prev, key)
          ? entry.prev[key]
          : undefined;
      const hasReplacement = added.some(
        (next) =>
          (next.kind === 'format' || next.kind === 'update') && next.key === key
      );
      if (!hasReplacement && sameValue(value, normalize(rawBefore))) {
        props.delete(key);
        continue;
      }
      const write =
        value === undefined ? { kind: 'unset' } : { kind: 'set', value };
      const matchesRevision = added.some(
        (next) =>
          sameValue(next, { ...entry, write }) ||
          (isString(next.change) &&
            sameValue(next, { ...entry, change: next.change, write }))
      );
      if (!matchesRevision) return false;
      props.delete(key);
    }

    if (
      isEmptyTextTarget &&
      nextEntries.some(
        (entry) =>
          entry.kind === 'insert' && isAuthoredEntryOwnedBy(entry, grant.actor)
      )
    ) {
      return true;
    }
    return [...props].every((key) => {
      const before = normalize(targetNode[key]);
      return added.some(
        (entry) =>
          (entry.kind === 'format' || entry.kind === 'update') &&
          entry.key === key &&
          sameValue(normalize(entry.before), before)
      );
    });
  }

  if (step.kind === 'splitNode') {
    const targetNode = getNodeAtDoc(doc, step.path, step.root);
    return Boolean(
      targetNode &&
      isTextNode(targetNode) &&
      getAuthoredArray(targetNode) &&
      sameValue(
        nonTextDefinedProps(targetNode),
        nonTextDefinedProps(step.props)
      )
    );
  }

  if (step.kind === 'spliceText') {
    const targetNode = getNodeAtDoc(doc, step.path, step.root);
    if (
      targetNode &&
      isTextNode(targetNode) &&
      isNodeAuthoredProposalBy(
        targetNode,
        grant.actor,
        PROPOSE_INSERT_ONLY_KINDS
      )
    ) {
      return true;
    }
    if (step.insert !== '' || !step.removed) return false;
    addBalance(
      JSON.stringify([step.root, step.path.slice(0, -1), step.removed]),
      -1
    );
    return true;
  }

  return false;
}

// A suggester can create one range thread and its first message atomically.
// A message row alone has no author field and cannot establish ownership.
function isInitialComment(
  steps: readonly Step[],
  actor: string,
  doc: DocumentValue
): boolean {
  const [thread, row] = steps;
  if (
    steps.length !== 2 ||
    thread?.kind !== 'recordOp' ||
    row?.kind !== 'recordOp' ||
    thread.collection !== 'comments' ||
    row.collection !== 'commentMessages' ||
    thread.prev !== undefined ||
    row.prev !== undefined ||
    doc.records?.comments?.[thread.id] !== undefined ||
    doc.records?.commentMessages?.[row.id] !== undefined ||
    doc.records?.commentMessageData?.[row.id] !== undefined ||
    !isPlainRecord(thread.next) ||
    !isPlainRecord(row.next)
  ) {
    return false;
  }
  const { anchor, createdAt, excerpt, generation } = thread.next;
  const { message } = row.next;
  if (
    !nonEmptyString(generation) ||
    !isString(createdAt) ||
    !Number.isFinite(Date.parse(createdAt)) ||
    !isPlainRecord(message) ||
    message.id !== `${thread.id}-msg-0` ||
    row.id !== JSON.stringify([generation, message.id]) ||
    !sameValue(thread.next, {
      anchor,
      authorId: actor,
      createdAt,
      excerpt,
      generation,
      id: thread.id,
      resolved: false,
      target: { type: 'range' },
      userId: actor,
    }) ||
    !sameValue(row.next, {
      generation,
      message,
      order: 0,
      threadId: thread.id,
    }) ||
    !sameValue(message, {
      body: message.body,
      createdAt,
      id: message.id,
      userId: actor,
    }) ||
    !Array.isArray(message.body) ||
    !message.body.length ||
    !message.body.every(
      (block) =>
        isPlainRecord(block) &&
        block.type === 'paragraph' &&
        Array.isArray(block.children) &&
        block.children.length > 0 &&
        block.children.every(
          (leaf: unknown) =>
            isPlainRecord(leaf) && isString(leaf.text) && !('children' in leaf)
        )
    ) ||
    !message.body.some((block) =>
      block.children.some((leaf: { text: string }) => leaf.text.trim())
    ) ||
    !isPlainRecord(anchor) ||
    !isPlainRecord(anchor.start) ||
    !isPlainRecord(anchor.end) ||
    !isPlainRecord(anchor.quote) ||
    !sameValue(anchor, {
      end: anchor.end,
      quote: anchor.quote,
      revision: anchor.revision,
      start: anchor.start,
    }) ||
    !nonEmptyString(anchor.revision) ||
    Object.entries(anchor.quote).some(
      ([k, v]) => !QUOTE_KEYS.has(k) || !isString(v)
    ) ||
    !isString(excerpt) ||
    !excerpt ||
    anchor.quote.exact !== excerpt
  ) {
    return false;
  }
  const { end, start } = anchor;
  if (
    !sameValue(start, { elementId: start.elementId, offset: start.offset }) ||
    !sameValue(end, { elementId: end.elementId, offset: end.offset }) ||
    !nonEmptyString(start.elementId) ||
    start.elementId !== end.elementId ||
    !isNonNegativeSafeInt(start.offset) ||
    !isNonNegativeSafeInt(end.offset) ||
    end.offset !== start.offset + excerpt.length
  ) {
    return false;
  }
  const block = doc.children.find((node) => node.id === start.elementId);
  if (
    !block ||
    !isElementNode(block) ||
    !block.children.every(isTextNode) ||
    block.children
      .map((leaf) => leaf.text)
      .join('')
      .slice(start.offset, end.offset) !== excerpt
  ) {
    return false;
  }
  return ![
    ...Object.values(doc.records?.comments ?? {}),
    ...Object.values(doc.records?.commentMessages ?? {}),
  ].some((entry) => isPlainRecord(entry) && entry.generation === generation);
}

export function areSuggestStepsAllowed(
  steps: readonly Step[],
  grant: SyncGrant,
  initialDoc: DocumentValue,
  schema: CompiledSchema | undefined,
  proofs: Map<string, Step> | undefined,
  lens?: EditorLensPort | null
): boolean {
  if (
    steps.some(
      (step) =>
        step.kind === 'recordOp' && step.collection === 'commentMessages'
    )
  ) {
    return !lens && isInitialComment(steps, grant.actor, initialDoc);
  }
  if (
    !allowSuggestedInk(
      schema,
      initialDoc,
      steps,
      grant.actor,
      (step) =>
        step.kind === 'recordOp' && sameValue(proofs?.get(step.id), step)
    )
  ) {
    return false;
  }
  const deletionBalance = new Map<string, number>();
  let curDoc = initialDoc;
  for (const step of steps) {
    if (
      !isInkWrite(step) &&
      !isSuggestAllowedStep(step, grant, curDoc, deletionBalance)
    ) {
      return false;
    }
    if (step.kind !== 'setSelection') {
      try {
        curDoc = applyStepsToValue(curDoc, [step]);
      } catch {
        // Let the downstream apply check produce the canonical error.
      }
    }
  }
  return [...deletionBalance.values()].every((count) => count === 0);
}
