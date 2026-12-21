import {
  applyStepsToValue,
  cloneValue,
  type Descendant,
  type CompiledSchema,
  type DocumentValue,
  type EditorLensPort,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { decisionRepairs } from '../../core/element-ids';
import { allowSuggestedInk, isInkWrite } from '../../core/ink-admission';
import { validateRecordSets } from '../../core/schema';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';
import {
  rebasePipelinedPlaintextSteps,
  type SymmetricCorrectionFn,
} from './rebase';
import type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncServerRoomOptions,
} from './types';

const DEFAULT_MAX_LOG_SIZE = 10_000;
const VALID_SYNC_ACCESS = new Set<SyncAccess>(['edit', 'read', 'suggest']);
const SUGGEST_ALLOWED_COLLECTIONS = new Set([
  'authored-changes',
  'comments',
  'suggestions',
]);
const serverDigitizations = new WeakMap<WireEnvelopeV4, Map<string, Step>>();

export function bindServerDigitizations(
  envelope: WireEnvelopeV4,
  proofs: Map<string, Step>
) {
  if (proofs.size) serverDigitizations.set(envelope, proofs);
}

const TRUSTED_ROOM_GRANTS = new WeakSet<SyncGrant>();

function deepFreezeGrant<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreezeGrant((value as Record<string, unknown>)[key]);
  }
  return value;
}

export function trustSyncRoomGrant<T extends SyncGrant>(grant: T): T {
  const frozen = deepFreezeGrant(cloneValue(grant));
  TRUSTED_ROOM_GRANTS.add(frozen);
  return frozen;
}

export function isTrustedSyncRoomGrant(grant: SyncGrant | undefined): boolean {
  return grant !== undefined && TRUSTED_ROOM_GRANTS.has(grant);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function getRootBlocks(
  doc: DocumentValue,
  rootOpt: string | undefined
): readonly Descendant[] {
  if (rootOpt === undefined) return doc.children;
  if (
    doc.roots &&
    isSafeObjectKey(rootOpt) &&
    Object.hasOwn(doc.roots, rootOpt)
  ) {
    return doc.roots[rootOpt];
  }
  return [];
}

function computeVisibleBlockIndices(
  rawBlocks: readonly Descendant[],
  projBlocks: readonly Descendant[]
): { readonly isFiltered: boolean; readonly visible: Set<number> } {
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawBlocks.length; i += 1) {
    const node = rawBlocks[i];
    if (node && typeof node === 'object') rawIndexByRef.set(node, i);
    if (
      isElementNode(node) &&
      typeof node.id === 'string' &&
      node.id.length > 0
    ) {
      rawIdCounts.set(node.id, (rawIdCounts.get(node.id) ?? 0) + 1);
    }
  }
  const visible = new Set<number>();
  for (const pNode of projBlocks) {
    let matched = -1;
    let cur: unknown = pNode;
    const seen = new WeakSet<object>();
    while (cur && typeof cur === 'object' && !seen.has(cur)) {
      seen.add(cur);
      const idx = rawIndexByRef.get(cur);
      if (idx !== undefined && !visible.has(idx)) {
        matched = idx;
        break;
      }
      const origin = getProjectedNodeOrigin(cur);
      if (!origin || origin === cur) break;
      cur = origin;
    }
    if (
      matched === -1 &&
      isElementNode(pNode) &&
      typeof pNode.id === 'string' &&
      pNode.id.length > 0 &&
      rawIdCounts.get(pNode.id) === 1
    ) {
      matched = rawBlocks.findIndex(
        (n, i) => !visible.has(i) && isElementNode(n) && n.id === pNode.id
      );
    }
    if (matched >= 0) visible.add(matched);
  }
  return {
    isFiltered: visible.size < rawBlocks.length,
    visible,
  };
}

function isInsertIndexVisible(visible: Set<number>, index: number): boolean {
  if (!Number.isSafeInteger(index) || index < 0) return false;
  if (visible.size === 0) return index === 0;
  return visible.has(index) || visible.has(index - 1);
}

function isStepBlockedByVisibleRange(
  lens: EditorLensPort,
  curDoc: DocumentValue,
  step: Step
): boolean {
  if (
    step.kind === 'setSelection' ||
    step.kind === 'setMeta' ||
    step.kind === 'recordOp' ||
    step.kind === 'rootOp'
  ) {
    return false;
  }
  const projected = lens.projectValue(curDoc);
  const getRootVisibility = (rootOpt: string | undefined) =>
    computeVisibleBlockIndices(
      getRootBlocks(curDoc, rootOpt),
      getRootBlocks(projected, rootOpt)
    );

  if (step.kind === 'moveNode') {
    const fromVis = getRootVisibility(step.fromRoot);
    if (
      fromVis.isFiltered &&
      (typeof step.from[0] !== 'number' || !fromVis.visible.has(step.from[0]))
    ) {
      return true;
    }
    const toVis = getRootVisibility(step.toRoot);
    if (toVis.isFiltered) {
      if (step.to.length > 1) {
        if (typeof step.to[0] !== 'number' || !toVis.visible.has(step.to[0])) {
          return true;
        }
      } else if (
        typeof step.to[0] !== 'number' ||
        !isInsertIndexVisible(toVis.visible, step.to[0])
      ) {
        return true;
      }
    }
    return false;
  }

  if (!('path' in step)) return false;

  const vis = getRootVisibility('root' in step ? step.root : undefined);
  if (!vis.isFiltered) return false;

  if (step.kind === 'spliceChildren' && step.path.length === 0) {
    if (step.removed.length > 0) {
      for (let k = 0; k < step.removed.length; k += 1) {
        if (!vis.visible.has(step.index + k)) return true;
      }
    }
    return !isInsertIndexVisible(vis.visible, step.index);
  }

  const blockIdx = step.path[0];
  if (typeof blockIdx !== 'number' || !vis.visible.has(blockIdx)) {
    return true;
  }
  if (
    step.kind === 'joinNodes' &&
    step.path.length === 1 &&
    !vis.visible.has(blockIdx - 1)
  ) {
    return true;
  }
  return false;
}

function isPreservedStructuralLensReason(reason: string): boolean {
  return (
    reason.startsWith('lens-record-') ||
    reason.startsWith('lens-root-') ||
    reason.startsWith('lens-read-only:')
  );
}

function isPlainObjectRecord(
  value: unknown
): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getAuthoredArray(
  node: unknown
): ReadonlyArray<Readonly<Record<string, unknown>>> | null {
  if (!isPlainObjectRecord(node)) return null;
  const raw = node.authored;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  for (const entry of raw) {
    if (
      !isPlainObjectRecord(entry) ||
      typeof entry.kind !== 'string' ||
      !entry.kind
    ) {
      return null;
    }
  }
  return raw;
}

function isAuthoredEntryOwnedBy(
  entry: Readonly<Record<string, unknown>>,
  actor: string
): boolean {
  const hasAuthorId = typeof entry.authorId === 'string';
  const hasAuthor = typeof entry.author === 'string';
  if (!hasAuthorId && !hasAuthor) return false;
  if (hasAuthorId && entry.authorId !== actor) return false;
  if (hasAuthor && entry.author !== actor) return false;
  return true;
}

function isNodeAuthoredProposalBy(
  node: Descendant,
  actor: string,
  allowedKinds: ReadonlySet<string>,
  requireMark = true
): boolean {
  const entries = getAuthoredArray(node);
  if (!entries || (requireMark && entries.length === 0)) return false;
  return (
    entries.every(
      (entry) =>
        isAuthoredEntryOwnedBy(entry, actor) &&
        typeof entry.kind === 'string' &&
        allowedKinds.has(entry.kind)
    ) &&
    (!isElementNode(node) ||
      node.children.every((child) =>
        isNodeAuthoredProposalBy(child, actor, allowedKinds, false)
      ))
  );
}

const PROPOSE_INSERT_OR_DELETE_KINDS = new Set(['delete', 'insert']);
const PROPOSE_INSERT_ONLY_KINDS = new Set(['insert']);

function isSuggestAllowedStep(
  step: Step,
  grant: SyncGrant,
  doc: DocumentValue,
  deletionBalance: Map<string, number>
): boolean {
  if (step.kind === 'setSelection') return true;
  if (step.kind === 'recordOp') {
    if (
      step.collection === 'authored-verdicts' ||
      step.collection === 'authored-landed'
    ) {
      return grant.decide === true;
    }
    if (!SUGGEST_ALLOWED_COLLECTIONS.has(step.collection)) {
      return false;
    }
    if (
      step.collection === 'comments' &&
      isPlainObjectRecord(step.next) &&
      'generation' in step.next &&
      step.next.generation !== doc.records?.comments?.[step.id]?.generation
    ) {
      return false;
    }
    if (grant.decide === true) return true;
    const existing = doc.records?.[step.collection]?.[step.id] as
      | { readonly author?: unknown; readonly authorId?: unknown }
      | undefined;
    if (
      existing !== undefined &&
      (typeof existing !== 'object' ||
        existing === null ||
        Array.isArray(existing) ||
        !isAuthoredEntryOwnedBy(existing, grant.actor))
    ) {
      return false;
    }
    if (
      step.next !== undefined &&
      (typeof step.next !== 'object' ||
        step.next === null ||
        Array.isArray(step.next) ||
        !isAuthoredEntryOwnedBy(
          step.next as Readonly<Record<string, unknown>>,
          grant.actor
        ))
    ) {
      return false;
    }
    return true;
  }

  // Inline AuthoredPlugin proposal steps (authored-marked inserts, deletes, format/prop marks).
  if (step.kind === 'spliceChildren') {
    const allInsertsAuthored = step.insert.every((node) =>
      isNodeAuthoredProposalBy(
        node,
        grant.actor,
        PROPOSE_INSERT_OR_DELETE_KINDS
      )
    );
    if (!allInsertsAuthored) return false;
    for (const node of step.insert) {
      if (
        isTextNode(node) &&
        getAuthoredArray(node)?.every((entry) => entry.kind === 'delete')
      ) {
        const key = JSON.stringify([step.root, step.path, node.text]);
        deletionBalance.set(key, (deletionBalance.get(key) ?? 0) + 1);
      }
    }
    if (step.removed.length === 0) return true;
    const allRemovedOwnInserts = step.removed.every((node) =>
      isNodeAuthoredProposalBy(node, grant.actor, PROPOSE_INSERT_ONLY_KINDS)
    );
    if (allRemovedOwnInserts) return true;
    if (grant.decide === true) {
      return step.removed.every((node) => getAuthoredArray(node)?.length);
    }
    return false;
  }

  if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
    const nextKeys = Object.keys(step.next);
    const prevKeys = Object.keys(step.prev);
    const hasAuthoredKey =
      nextKeys.includes('authored') || prevKeys.includes('authored');
    const targetNode = getNodeAtDoc(doc, step.path, step.root);
    if (!targetNode) return false;
    const prevEntries = getAuthoredArray(targetNode);
    if (!prevEntries) return false;
    if (!hasAuthoredKey) {
      // Allow setting props (e.g. NodeId normalization) on a node that is already
      // an insert-authored proposal owned exclusively by grant.actor.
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
    if (!added.every((entry) => isAuthoredEntryOwnedBy(entry, grant.actor))) {
      return false;
    }
    if (!added.length && nextEntries.length >= prevEntries.length) return false;
    const isEmptyTextTarget = isTextNode(targetNode) && targetNode.text === '';
    if (added.some((entry) => entry.kind === 'insert' && !isEmptyTextTarget)) {
      return false;
    }

    const props = new Set([...nextKeys, ...prevKeys]);
    props.delete('authored');
    const normalize = (value: unknown) =>
      isTextNode(targetNode) && value === false ? undefined : value;

    // Clearing an insertion or property mark keeps the proposed edit.
    for (const entry of prevEntries) {
      if (nextEntries.some((next) => sameValue(next, entry))) continue;
      if (!isAuthoredEntryOwnedBy(entry, grant.actor)) return false;
      if (entry.kind === 'delete') continue;
      if (
        (entry.kind === 'end' || entry.kind === 'split') &&
        props.size === 0
      ) {
        continue;
      }
      const { key } = entry;
      if (
        (entry.kind !== 'format' && entry.kind !== 'update') ||
        typeof key !== 'string' ||
        !props.has(key)
      ) {
        return false;
      }

      const value = normalize(step.next[key]);
      const rawBefore = Object.hasOwn(entry, 'before')
        ? entry.before
        : entry.prev &&
            typeof entry.prev === 'object' &&
            Object.hasOwn(entry.prev, key)
          ? (entry.prev as Record<string, unknown>)[key]
          : undefined;
      const entryBefore = normalize(rawBefore);
      const hasReplacementForKey = added.some(
        (next) =>
          (next.kind === 'format' || next.kind === 'update') && next.key === key
      );
      if (!hasReplacementForKey && sameValue(value, entryBefore)) {
        props.delete(key);
        continue;
      }

      // The editor revises the pending write (and may refresh change ID on table layout marks), keeping the original before value.
      const write =
        value === undefined ? { kind: 'unset' } : { kind: 'set', value };
      const matchesRevision = added.some(
        (next) =>
          sameValue(next, { ...entry, write }) ||
          (typeof next.change === 'string' &&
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
    for (const key of props) {
      const before = normalize(targetNode[key]);
      if (
        !added.some(
          (entry) =>
            (entry.kind === 'format' || entry.kind === 'update') &&
            entry.key === key &&
            sameValue(normalize(entry.before), before)
        )
      ) {
        return false;
      }
    }
    return true;
  }

  if (step.kind === 'splitNode') {
    const targetNode = getNodeAtDoc(doc, step.path, step.root);
    if (
      !targetNode ||
      !isTextNode(targetNode) ||
      !getAuthoredArray(targetNode)
    ) {
      return false;
    }
    const targetProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(targetNode)) {
      if (k !== 'text' && v !== undefined) targetProps[k] = v;
    }
    const splitProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step.props)) {
      if (k !== 'text' && v !== undefined) splitProps[k] = v;
    }
    return sameValue(targetProps, splitProps);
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
    const key = JSON.stringify([
      step.root,
      step.path.slice(0, -1),
      step.removed,
    ]);
    deletionBalance.set(key, (deletionBalance.get(key) ?? 0) - 1);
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
    !isPlainObjectRecord(thread.next) ||
    !isPlainObjectRecord(row.next)
  ) {
    return false;
  }
  const { generation, createdAt, anchor, excerpt } = thread.next;
  const { message } = row.next;
  if (
    typeof generation !== 'string' ||
    !generation ||
    typeof createdAt !== 'string' ||
    !Number.isFinite(Date.parse(createdAt)) ||
    !isPlainObjectRecord(message) ||
    message.id !== `${thread.id}-msg-0` ||
    row.id !== JSON.stringify([generation, message.id]) ||
    !sameValue(thread.next, {
      id: thread.id,
      generation,
      createdAt,
      anchor,
      excerpt,
      userId: actor,
      authorId: actor,
      resolved: false,
      target: { type: 'range' },
    }) ||
    !sameValue(row.next, {
      threadId: thread.id,
      generation,
      order: 0,
      message,
    }) ||
    !sameValue(message, {
      id: message.id,
      body: message.body,
      createdAt,
      userId: actor,
    }) ||
    !Array.isArray(message.body) ||
    !message.body.length ||
    !message.body.every(
      (block) =>
        isPlainObjectRecord(block) &&
        block.type === 'paragraph' &&
        Array.isArray(block.children) &&
        block.children.length &&
        block.children.every(
          (leaf: unknown) =>
            isPlainObjectRecord(leaf) &&
            typeof leaf.text === 'string' &&
            !('children' in leaf)
        )
    ) ||
    !message.body.some((block) =>
      block.children.some((leaf: { text: string }) => leaf.text.trim())
    ) ||
    !isPlainObjectRecord(anchor) ||
    !isPlainObjectRecord(anchor.start) ||
    !isPlainObjectRecord(anchor.end) ||
    !isPlainObjectRecord(anchor.quote) ||
    !sameValue(anchor, {
      start: anchor.start,
      end: anchor.end,
      quote: anchor.quote,
      revision: anchor.revision,
    }) ||
    typeof anchor.revision !== 'string' ||
    !anchor.revision ||
    Object.entries(anchor.quote).some(
      ([key, value]) =>
        !['exact', 'prefix', 'suffix'].includes(key) ||
        typeof value !== 'string'
    ) ||
    anchor.quote.exact !== excerpt ||
    typeof excerpt !== 'string' ||
    !excerpt
  ) {
    return false;
  }
  const { start, end } = anchor;
  if (
    !sameValue(start, { elementId: start.elementId, offset: start.offset }) ||
    !sameValue(end, { elementId: end.elementId, offset: end.offset }) ||
    typeof start.elementId !== 'string' ||
    !start.elementId ||
    start.elementId !== end.elementId ||
    typeof start.offset !== 'number' ||
    typeof end.offset !== 'number' ||
    !Number.isSafeInteger(start.offset) ||
    start.offset < 0 ||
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
  ].some(
    (entry) => isPlainObjectRecord(entry) && entry.generation === generation
  );
}

function areSuggestStepsAllowed(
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

function decisionRejection(
  decision: Extract<SyncAdmitDecision, { readonly allow: false }>,
  revision: number
): ServerAdmissionResult {
  return {
    accepted: false,
    ...(decision.code ? { code: decision.code } : {}),
    reason: decision.reason || 'admit-denied',
    ...(decision.retryAfterMs !== undefined
      ? { retryAfterMs: decision.retryAfterMs }
      : {}),
    revision,
  };
}

function validateAdmitDecisionShape(
  raw: unknown,
  revision: number
):
  | {
      readonly allow: true;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
    }
  | { readonly allow: false; readonly result: ServerAdmissionResult } {
  if (
    !raw ||
    typeof raw !== 'object' ||
    typeof (raw as { allow?: unknown }).allow !== 'boolean'
  ) {
    return {
      allow: false,
      result: {
        accepted: false,
        reason: 'invalid-admit-decision',
        revision,
      },
    };
  }
  const decision = raw as SyncAdmitDecision;
  if (!decision.allow) {
    return { allow: false, result: decisionRejection(decision, revision) };
  }
  return { allow: true, entryMeta: decision.entryMeta };
}

export function redactWireEnvelope(
  committed: WireEnvelopeV4,
  mode: 'foreign-redacted' | 'self-ack-stripped'
): WireEnvelopeV4 {
  const scrubIdentity = mode === 'foreign-redacted';
  return {
    actorId: scrubIdentity ? 'redacted' : committed.actorId,
    baseRevision: committed.baseRevision,
    clientSeq: scrubIdentity ? 0 : committed.clientSeq,
    ...(committed.revision !== undefined
      ? { revision: committed.revision }
      : {}),
    steps: [],
    timestamp: scrubIdentity ? 0 : committed.timestamp,
    version: 4,
  };
}

/** Room admission result extended with whether the envelope was deduplicated. */
export type SyncAdmitResult = ServerAdmissionResult & {
  readonly deduplicated?: boolean;
};

interface PreparedAdmitPlan {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly commit: (
    entryMeta?: Readonly<Record<string, unknown>>
  ) => SyncAdmitResult;
  readonly epoch: string;
  readonly grant: SyncGrant;
  readonly lens: EditorLensPort | null;
  readonly principal: string;
  readonly resolvedRoom: string;
  readonly source: 'peer' | 'server';
  readonly steps: readonly Step[];
}

/**
 * Authoritative room state machine enforcing monotonic revisions, bounded
 * actor/clientSeq deduplication, compacted-log floor, grant/room/lens
 * confinement, serialized async admission, explicit plaintext vs E2EE mode,
 * and pipelined OT rebase.
 */
export class SyncServerRoom {
  private readonly admitHook?: SyncAdmitHook;
  private admitQueue: Promise<unknown> = Promise.resolve();
  private readonly correctFn?: SymmetricCorrectionFn;
  private readonly defaultEpoch: string;
  private encryptedMode: boolean | null;
  private readonly lensResolver?: (
    grant: SyncGrant,
    ctx: SyncLensContext
  ) => EditorLensPort | null;
  private log: Array<WireEnvelopeV4 | undefined> = [];
  private logHead = 0;
  private readonly maxLogSize: number;
  private minLogRevision: number;
  private revision: number;
  private readonly roomName?: string;
  private readonly seenByActor = new Map<string, Map<number, WireEnvelopeV4>>();
  private value: DocumentValue;

  private readonly schema?: CompiledSchema;
  constructor(
    initialValue: DocumentValue,
    options?: SyncServerRoomOptions,
    schema?: CompiledSchema
  ) {
    validateRecordSets(initialValue.records, schema?.validateRecord);
    this.schema = schema;
    this.value = cloneDocument(initialValue);
    this.admitHook = options?.admit;
    this.correctFn = options?.correct;
    this.defaultEpoch = options?.epoch ?? 'epoch-1';
    this.lensResolver = options?.lens;
    this.roomName = options?.room;
    const initRev = options?.initialRevision ?? 0;
    if (
      typeof initRev !== 'number' ||
      !Number.isSafeInteger(initRev) ||
      initRev < 0
    ) {
      throw new RangeError(`Invalid initialRevision "${String(initRev)}"`);
    }
    this.revision = initRev;
    const requestedMax = options?.maxLogSize ?? DEFAULT_MAX_LOG_SIZE;
    if (!Number.isFinite(requestedMax) || requestedMax < 1) {
      throw new RangeError(
        `Invalid maxLogSize "${String(requestedMax)}": expected positive finite number`
      );
    }
    this.maxLogSize = Math.floor(requestedMax);
    this.minLogRevision = this.revision + 1;
    this.encryptedMode =
      options?.mode === 'e2ee'
        ? true
        : options?.mode === 'plaintext'
          ? false
          : null;

    if (options?.initialLog) {
      let lastRev = 0;
      const seenInit = new Set<string>();
      for (const env of options.initialLog) {
        this.validateInitialLogEntry(env, lastRev, seenInit);
        const cloned = cloneValue(env);
        const envRev = cloned.revision ?? 0;
        if (envRev > 0) lastRev = envRev;
        const encrypted = isEncryptedEnvelope(cloned);
        if (this.encryptedMode === null) this.encryptedMode = encrypted;
        else if (this.encryptedMode !== encrypted) {
          throw new TypeError(
            'initialLog cannot mix plaintext and encrypted envelopes'
          );
        }
        if (envRev > this.revision) {
          if (envRev !== this.revision + 1) {
            throw new TypeError(
              `Non-contiguous initialLog revision ${envRev}: expected ${this.revision + 1}`
            );
          }
          if (!encrypted && cloned.steps.length > 0) {
            this.value = applyStepsToValue(this.value, cloned.steps);
          }
          this.revision = envRev;
        }
        this.recordCommitted(cloned);
      }

      // Compute minLogRevision strictly from the contiguous suffix reaching this.revision
      // so gaps in initialLog never allow silent rebasing across missing revisions.
      const active = this.activeLogSlice();
      let expectedRev = this.revision;
      for (let i = active.length - 1; i >= 0; i -= 1) {
        if (active[i].revision === expectedRev && expectedRev > 0) {
          expectedRev -= 1;
        } else {
          break;
        }
      }
      this.minLogRevision = expectedRev + 1;
    }
  }

  private validateInitialLogEntry(
    env: WireEnvelopeV4,
    lastRev: number,
    seenInit: Set<string>
  ): void {
    const headerErr = this.validateEnvelopeHeader(env, false);
    if (headerErr) {
      throw new TypeError(`Invalid initialLog entry: ${headerErr}`);
    }
    const key = `${env.actorId}:${env.clientSeq}`;
    if (seenInit.has(key)) {
      throw new TypeError(`Duplicate initialLog entry for ${key}`);
    }
    seenInit.add(key);
    if (
      env.revision !== undefined &&
      (!Number.isSafeInteger(env.revision) ||
        env.revision <= 0 ||
        env.revision <= lastRev)
    ) {
      throw new TypeError('Invalid initialLog entry: non-monotonic revision');
    }
    if (
      env.clientBaseRevision !== undefined &&
      (!Number.isSafeInteger(env.clientBaseRevision) ||
        env.clientBaseRevision < 0)
    ) {
      throw new TypeError(
        'Invalid initialLog entry: invalid clientBaseRevision'
      );
    }
    if (!isEncryptedEnvelope(env)) {
      validateWireSteps(env.steps);
      if (env.originalSteps !== undefined) {
        validateWireSteps(env.originalSteps);
      }
    }
  }

  private validateEnvelopeHeader(
    envelope: WireEnvelopeV4,
    enforceUpperBase: boolean
  ): string | null {
    if (!envelope || typeof envelope !== 'object') return 'invalid-envelope';
    if (envelope.version !== 4) return 'unsupported-wire-version';
    if (typeof envelope.actorId !== 'string' || envelope.actorId.length === 0) {
      return 'invalid-actor-id';
    }
    if (
      typeof envelope.clientSeq !== 'number' ||
      !Number.isSafeInteger(envelope.clientSeq) ||
      envelope.clientSeq <= 0
    ) {
      return 'invalid-client-seq';
    }
    if (
      typeof envelope.timestamp !== 'number' ||
      !Number.isFinite(envelope.timestamp) ||
      envelope.timestamp < 0
    ) {
      return 'invalid-timestamp';
    }
    if (
      typeof envelope.baseRevision !== 'number' ||
      !Number.isSafeInteger(envelope.baseRevision) ||
      envelope.baseRevision < 0 ||
      (enforceUpperBase && envelope.baseRevision > this.revision)
    ) {
      return 'invalid-base-revision';
    }
    if (
      Object.hasOwn(envelope, 'encryptedPayload') &&
      envelope.encryptedPayload !== undefined &&
      (typeof envelope.encryptedPayload !== 'string' ||
        envelope.encryptedPayload.length === 0)
    ) {
      return 'invalid-encrypted-payload';
    }
    return null;
  }

  private activeLogLength(): number {
    return this.log.length - this.logHead;
  }

  private activeLogSlice(): WireEnvelopeV4[] {
    const out: WireEnvelopeV4[] = [];
    for (let i = this.logHead; i < this.log.length; i += 1) {
      const entry = this.log[i];
      if (entry) out.push(entry);
    }
    return out;
  }

  private recordCommitted(committed: WireEnvelopeV4): void {
    this.log.push(committed);
    let actorMap = this.seenByActor.get(committed.actorId);
    if (!actorMap) {
      actorMap = new Map<number, WireEnvelopeV4>();
      this.seenByActor.set(committed.actorId, actorMap);
    }
    actorMap.set(committed.clientSeq, committed);

    while (this.activeLogLength() > this.maxLogSize) {
      const evicted = this.log[this.logHead];
      this.log[this.logHead] = undefined;
      this.logHead += 1;
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map) {
          map.delete(evicted.clientSeq);
          if (map.size === 0) this.seenByActor.delete(evicted.actorId);
        }
      }
    }
    if (this.logHead > 256 && this.logHead * 2 >= this.log.length) {
      this.log = this.log.slice(this.logHead);
      this.logHead = 0;
    }
    if (this.activeLogLength() > 0) {
      const firstRev = this.log[this.logHead]?.revision ?? 1;
      if (firstRev > this.minLogRevision) this.minLogRevision = firstRev;
    }
  }

  getNextClientSeqForActor(actorId: string): number {
    const actorMap = this.seenByActor.get(actorId);
    if (!actorMap || actorMap.size === 0) return 1;
    let maxSeq = 0;
    for (const seq of actorMap.keys()) {
      if (seq > maxSeq) maxSeq = seq;
    }
    return maxSeq + 1;
  }

  getPersistedState(): PersistedSyncRoomState {
    return {
      log: cloneValue(this.activeLogSlice()),
      revision: this.revision,
      value: cloneDocument(this.value),
    };
  }

  getRevision(): number {
    return this.revision;
  }

  private validateGrantScope(options?: SyncAdmitCallOptions): string | null {
    if (options?.now !== undefined && !Number.isFinite(options.now)) {
      return 'invalid-clock';
    }
    if (
      this.roomName &&
      options?.room !== undefined &&
      options.room !== this.roomName
    ) {
      return 'room-mismatch';
    }
    const grant = options?.grant;
    if (!grant) return null;
    if (!VALID_SYNC_ACCESS.has(grant.access)) {
      return 'invalid-grant-access';
    }
    if (grant.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return 'grant-expired';
      }
    }
    const expectedRoom = this.roomName ?? options?.room;
    if (
      grant.room !== undefined &&
      expectedRoom !== undefined &&
      expectedRoom.length > 0 &&
      grant.room !== expectedRoom
    ) {
      return 'room-mismatch';
    }
    return null;
  }

  private resolveLens(
    options?: SyncAdmitCallOptions
  ):
    | { readonly lens: EditorLensPort | null; readonly ok: true }
    | { readonly ok: false; readonly reason: string } {
    if (this.lensResolver) {
      if (!options?.grant) {
        return { ok: false, reason: 'grant-required' };
      }
      try {
        return {
          lens: this.lensResolver(options.grant, {
            room: this.roomName ?? options.room,
          }),
          ok: true,
        };
      } catch {
        return { ok: false, reason: 'lens-resolution-failed' };
      }
    }
    return { lens: options?.lens ?? null, ok: true };
  }

  getRawSnapshot(): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    return {
      revision: this.revision,
      value: cloneDocument(this.value),
    };
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    if (this.validateGrantScope(options) !== null) {
      return { revision: this.revision, value: { children: [] } };
    }
    const resolved = this.resolveLens(options);
    if (!resolved.ok) {
      return { revision: this.revision, value: { children: [] } };
    }
    const cloned = cloneDocument(this.value);
    if (!resolved.lens) {
      return { revision: this.revision, value: cloned };
    }
    try {
      return {
        revision: this.revision,
        value: resolved.lens.projectValue(cloned),
      };
    } catch {
      return { revision: this.revision, value: { children: [] } };
    }
  }

  getEnvelopesSince(
    sinceRevision: number,
    options?: SyncAdmitCallOptions
  ): readonly WireEnvelopeV4[] {
    if (!Number.isSafeInteger(sinceRevision)) return [];
    if (this.validateGrantScope(options) !== null) return [];
    const resolved = this.resolveLens(options);
    if (!resolved.ok || resolved.lens !== null) return [];
    return cloneValue(
      this.activeLogSlice().filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  private buildAdmitPlan(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ):
    | { readonly kind: 'done'; readonly result: SyncAdmitResult }
    | { readonly kind: 'plan'; readonly plan: PreparedAdmitPlan } {
    const reject = (reason: string) => ({
      kind: 'done' as const,
      result: { accepted: false, reason, revision: this.revision },
    });

    const headerErr = this.validateEnvelopeHeader(envelope, true);
    if (headerErr) return reject(headerErr);

    const grantScopeErr = this.validateGrantScope(options);
    if (grantScopeErr) return reject(grantScopeErr);

    const lensResolved = this.resolveLens(options);
    if (!lensResolved.ok) return reject(lensResolved.reason);
    const { lens } = lensResolved;

    const grant = options?.grant;
    const resolvedRoom = this.roomName ?? options?.room ?? grant?.room ?? '';
    const principal = options?.principal ?? grant?.actor ?? envelope.actorId;
    const effectiveEpoch = options?.epoch ?? this.defaultEpoch;
    const effectiveSource = options?.source ?? 'peer';
    const effectiveGrant: SyncGrant = grant ?? {
      access: 'edit',
      actor: principal,
    };

    if (
      (options?.actorId !== undefined &&
        options.actorId !== envelope.actorId) ||
      (grant && grant.actor !== envelope.actorId)
    ) {
      return reject('actor-mismatch');
    }

    if (grant?.access === 'read') {
      const snap = cloneDocument(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: () => ({
            accepted: false,
            reason: 'read-only-grant',
            revision: this.revision,
          }),
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: [],
        },
      };
    }

    if (lens?.readOnly) {
      return reject(`lens-read-only:${lens.name}`);
    }

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);
    if (existing) {
      const existingEncrypted = isEncryptedEnvelope(existing);
      const incomingEncrypted = isEncryptedEnvelope(envelope);
      if (existingEncrypted !== incomingEncrypted) {
        return reject('client-seq-conflict');
      }
      if (existingEncrypted) {
        if (existing.encryptedPayload !== envelope.encryptedPayload) {
          return reject('client-seq-conflict');
        }
      } else {
        let incomingSteps: readonly Step[];
        try {
          incomingSteps = validateWireSteps(envelope.steps);
        } catch (error) {
          return reject(
            error instanceof Error ? error.message : 'invalid-wire-steps'
          );
        }
        const baselineSteps = existing.originalSteps ?? existing.steps;
        if (
          !sameValue(baselineSteps, incomingSteps) &&
          !sameValue(existing.steps, incomingSteps)
        ) {
          return reject('client-seq-conflict');
        }
      }
      const restricted = lens !== null || grant?.access === 'suggest';
      const snap = cloneDocument(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: () => ({
            accepted: true,
            committed: restricted
              ? redactWireEnvelope(existing, 'self-ack-stripped')
              : cloneValue(existing),
            deduplicated: true,
            revision: existing.revision ?? this.revision,
          }),
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: restricted ? [] : existing.steps,
        },
      };
    }

    const encrypted = isEncryptedEnvelope(envelope);
    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return reject(
        this.encryptedMode
          ? 'plaintext-rejected-in-e2ee-room'
          : 'e2ee-rejected-in-plaintext-room'
      );
    }

    if (encrypted) {
      if (grant?.access === 'suggest') {
        return reject('suggest-grant-e2ee-denied');
      }
      if (lens !== null) return reject('e2ee-denied-under-lens');
      if (envelope.baseRevision !== this.revision) {
        return reject('e2ee-cas-conflict');
      }
      const snap = cloneDocument(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: (entryMeta) => {
            if (this.encryptedMode === null) this.encryptedMode = true;
            const nextRev = this.revision + 1;
            const committed: WireEnvelopeV4 = {
              actorId: envelope.actorId,
              baseRevision: envelope.baseRevision,
              clientSeq: envelope.clientSeq,
              encryptedPayload: envelope.encryptedPayload,
              ...(entryMeta ? { entryMeta: cloneValue(entryMeta) } : {}),
              revision: nextRev,
              steps: [],
              timestamp: envelope.timestamp,
              version: 4,
            };
            this.revision = nextRev;
            this.recordCommitted(committed);
            return {
              accepted: true,
              committed: cloneValue(committed),
              revision: nextRev,
            };
          },
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: [],
        },
      };
    }

    const logFloor =
      this.activeLogLength() > 0 ? this.minLogRevision - 1 : this.revision;
    if (envelope.baseRevision < logFloor) {
      return reject('base-revision-compacted');
    }

    let validatedSteps: readonly Step[];
    try {
      validatedSteps = cloneValue(validateWireSteps(envelope.steps));
    } catch (error) {
      return reject(
        error instanceof Error ? error.message : 'invalid-wire-steps'
      );
    }

    const rebased = rebasePipelinedPlaintextSteps(
      this.activeLogSlice(),
      envelope,
      validatedSteps,
      this.revision,
      logFloor,
      this.correctFn ? { correct: this.correctFn } : undefined
    );
    if (!rebased.ok) return reject(rebased.reason);
    let rebasedSteps = rebased.steps;

    if (this.schema?.validateRecord) {
      try {
        for (const step of rebasedSteps) {
          if (step.kind === 'recordOp') {
            this.schema.validateRecord(step.collection, step.next);
          }
        }
      } catch {
        return reject(lens ? 'lens-write-denied' : 'invalid-record');
      }
    }
    const beforeClone = cloneDocument(this.value);

    const buildPlaintextCommitPlan = (nextValue: DocumentValue) => ({
      kind: 'plan' as const,
      plan: {
        after: cloneDocument(nextValue),
        before: beforeClone,
        commit: (entryMeta?: Readonly<Record<string, unknown>>) => {
          if (this.encryptedMode === null) this.encryptedMode = false;
          const nextRev = this.revision + 1;
          const committed: WireEnvelopeV4 = {
            actorId: envelope.actorId,
            baseRevision: this.revision,
            clientBaseRevision: envelope.baseRevision,
            clientSeq: envelope.clientSeq,
            ...(entryMeta ? { entryMeta: cloneValue(entryMeta) } : {}),
            originalSteps: validatedSteps,
            revision: nextRev,
            steps: cloneValue(rebasedSteps),
            timestamp: envelope.timestamp,
            version: 4,
          };
          this.value = nextValue;
          this.revision = nextRev;
          this.recordCommitted(committed);
          return {
            accepted: true,
            committed: cloneValue(committed),
            revision: nextRev,
          };
        },
        epoch: effectiveEpoch,
        grant: effectiveGrant,
        lens,
        principal,
        resolvedRoom,
        source: effectiveSource,
        steps: rebasedSteps,
      },
    });

    const isSuggestDenied = (): boolean => {
      if (grant?.access !== 'suggest') return false;
      const proofs =
        effectiveSource === 'server'
          ? serverDigitizations.get(envelope)
          : undefined;
      return (
        !areSuggestStepsAllowed(
          validatedSteps,
          grant,
          this.value,
          this.schema,
          proofs,
          lens
        ) ||
        !areSuggestStepsAllowed(
          rebasedSteps,
          grant,
          this.value,
          this.schema,
          proofs,
          lens
        )
      );
    };

    // Under a lens, enforce visible-block confinement BEFORE applying steps, never call
    // lens.checkWrite with after=beforeClone on apply failure, and run lens record checks
    // before suggest-grant authorship lookups to close plaintext and existence oracles.
    if (lens) {
      let nextValue: DocumentValue = beforeClone;
      try {
        for (const step of rebasedSteps) {
          if (isStepBlockedByVisibleRange(lens, nextValue, step)) {
            return reject('lens-write-denied');
          }
          nextValue = applyStepsToValue(nextValue, [step]);
        }
      } catch {
        return reject('lens-write-denied');
      }

      const afterClone = cloneDocument(nextValue);
      let writeCheck: { readonly allow: boolean; readonly reason?: string };
      try {
        writeCheck = lens.checkWrite({
          after: afterClone,
          before: beforeClone,
          meta: { origin: 'sync:server', userId: principal },
          selectionAfter: null,
          selectionBefore: null,
          steps: rebasedSteps,
        });
      } catch {
        return reject('lens-check-failed');
      }
      if (!writeCheck || typeof writeCheck.allow !== 'boolean') {
        return reject('lens-check-failed');
      }
      if (!writeCheck.allow) {
        const reason = writeCheck.reason ?? 'lens-write-denied';
        if (
          reason.startsWith('lens-step-apply-failed') ||
          (lens.definition?.allowWrite !== undefined &&
            !isPreservedStructuralLensReason(reason))
        ) {
          return reject('lens-write-denied');
        }
        return reject(reason);
      }

      if (isSuggestDenied()) {
        return reject('suggest-grant-direct-edit-denied');
      }

      return buildPlaintextCommitPlan(nextValue);
    }

    if (isSuggestDenied()) {
      return reject('suggest-grant-direct-edit-denied');
    }

    let nextValue: DocumentValue;
    try {
      nextValue = applyStepsToValue(this.value, rebasedSteps);
      if (this.schema) {
        const repairs = decisionRepairs(nextValue, rebasedSteps, this.schema);
        if (repairs.length) {
          nextValue = applyStepsToValue(nextValue, repairs);
          rebasedSteps = [...rebasedSteps, ...repairs];
        }
      }
    } catch (error) {
      return reject(error instanceof Error ? error.message : 'apply-failed');
    }

    return buildPlaintextCommitPlan(nextValue);
  }

  private buildAdmitHookContext(
    envelope: WireEnvelopeV4,
    plan: PreparedAdmitPlan,
    rev: number
  ) {
    const canonicalChange: WireEnvelopeV4 = {
      actorId: envelope.actorId,
      baseRevision: rev,
      clientSeq: envelope.clientSeq,
      ...(envelope.encryptedPayload !== undefined
        ? { encryptedPayload: envelope.encryptedPayload }
        : {}),
      steps: plan.steps,
      timestamp: envelope.timestamp,
      version: 4,
    };
    return {
      after: plan.after,
      before: plan.before,
      change: canonicalChange,
      envelope,
      epoch: plan.epoch,
      grant: plan.grant,
      lens: plan.lens,
      principal: plan.principal,
      revision: rev,
      room: plan.resolvedRoom,
      source: plan.source,
      steps: plan.steps,
      version: rev + 1,
      writer: envelope.actorId,
    };
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): SyncAdmitResult {
    const startRev = this.revision;
    const prep = this.buildAdmitPlan(envelope, options);
    if (prep.kind === 'done') return prep.result;
    const { plan } = prep;
    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    if (this.admitHook) {
      const raw = this.admitHook(
        this.buildAdmitHookContext(envelope, plan, this.revision)
      );
      if (isThenable(raw)) {
        return {
          accepted: false,
          reason: 'async-admit-requires-admitAsync',
          revision: this.revision,
        };
      }
      const checked = validateAdmitDecisionShape(raw, this.revision);
      if (!checked.allow) return checked.result;
      ({ entryMeta } = checked);
    }
    if (this.revision !== startRev) {
      return {
        accepted: false,
        reason: 'admit-contention',
        revision: this.revision,
      };
    }
    return plan.commit(entryMeta);
  }

  /** Serialized async admission supporting Promise-returning admit hooks without race conditions. */
  admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions,
    validateBeforeCommit?: () => string | null
  ): Promise<SyncAdmitResult> {
    const run = async (): Promise<SyncAdmitResult> => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const startRev = this.revision;
        const prep = this.buildAdmitPlan(envelope, options);
        if (prep.kind === 'done') return prep.result;
        const { plan } = prep;
        let entryMeta: Readonly<Record<string, unknown>> | undefined;
        if (this.admitHook) {
          const raw = await this.admitHook(
            this.buildAdmitHookContext(envelope, plan, startRev)
          );
          const checked = validateAdmitDecisionShape(raw, this.revision);
          if (!checked.allow) return checked.result;
          ({ entryMeta } = checked);
        }
        if (this.revision !== startRev) continue;
        const postScopeErr = this.validateGrantScope(options);
        if (postScopeErr) {
          return {
            accepted: false,
            reason: postScopeErr,
            revision: this.revision,
          };
        }
        if (validateBeforeCommit) {
          const invalidReason = validateBeforeCommit();
          if (invalidReason !== null) {
            return {
              accepted: false,
              reason: invalidReason,
              revision: this.revision,
            };
          }
        }
        return plan.commit(entryMeta);
      }
      return {
        accepted: false,
        reason: 'admit-contention-retry-exhausted',
        revision: this.revision,
      };
    };

    const task = this.admitQueue.then(run);
    this.admitQueue = task.then(
      () => {},
      () => {}
    );
    return task;
  }
}
