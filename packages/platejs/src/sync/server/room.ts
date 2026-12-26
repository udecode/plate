import {
  applyStepsToValue,
  cloneValue,
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
  type Step,
} from '../../core';
import { cloneDocument, walkProjectedOriginChain } from '../../core/clone';
import { decisionRepairs } from '../../core/element-ids';
import { allowSuggestedInk, isInkWrite } from '../../core/ink-admission';
import {
  getOrInit,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { validateRecordSets } from '../../core/schema';
import { isNonNegativeSafeInt, isPlainRecord } from '../../core/step-validate';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';
import {
  rebasePipelinedPlaintextSteps,
  type SymmetricCorrectionFn,
} from './rebase';
import {
  createSerialQueue,
  isPosInt,
  isThenable,
  isValidAccess,
} from './server-types';
import type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAdmitCallOptions,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncServerRoomOptions,
} from './types';

const DEFAULT_MAX_LOG_SIZE = 10_000;
const SUGGEST_ALLOWED_COLLECTIONS = new Set([
  'authored-changes',
  'comments',
  'suggestions',
]);
const PROPOSE_INSERT_OR_DELETE_KINDS = new Set(['delete', 'insert']);
const PROPOSE_INSERT_ONLY_KINDS = new Set(['insert']);
const QUOTE_KEYS = new Set(['exact', 'prefix', 'suffix']);
const serverDigitizations = new WeakMap<WireEnvelopeV4, Map<string, Step>>();
const TRUSTED_ROOM_GRANTS = new WeakSet<SyncGrant>();

function buildRawIndexTables(rawNodes: readonly Descendant[]) {
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const raw = rawNodes[i];
    rawIndexByRef.set(raw, i);
    const rawId = isElementNode(raw) ? nonEmptyString(raw.id) : undefined;
    if (rawId) rawIdCounts.set(rawId, (rawIdCounts.get(rawId) ?? 0) + 1);
  }
  return { rawIdCounts, rawIndexByRef };
}

function resolveRawBlockIndex(
  node: Descendant,
  rawNodes: readonly Descendant[],
  rawIndexByRef?: ReadonlyMap<object, number>,
  rawIdCounts?: ReadonlyMap<string, number>,
  claimed?: ReadonlySet<number>
): number {
  const byRef = walkProjectedOriginChain(node, (cur) => {
    const idx = rawIndexByRef
      ? rawIndexByRef.get(cur)
      : rawNodes.indexOf(cur as Descendant);
    return idx !== undefined && idx >= 0 && !claimed?.has(idx)
      ? idx
      : undefined;
  });
  if (byRef !== undefined) return byRef;
  const nodeId = isElementNode(node) ? nonEmptyString(node.id) : undefined;
  if (nodeId) {
    const count = rawIdCounts
      ? (rawIdCounts.get(nodeId) ?? 0)
      : rawNodes.filter((n) => isElementNode(n) && n.id === nodeId).length;
    if (count === 1) {
      return rawNodes.findIndex(
        (n, i) => !claimed?.has(i) && isElementNode(n) && n.id === nodeId
      );
    }
  }
  return -1;
}

export function bindServerDigitizations(
  envelope: WireEnvelopeV4,
  proofs: Map<string, Step>
) {
  if (proofs.size) serverDigitizations.set(envelope, proofs);
}

function deepFreezeGrant<T>(value: T): T {
  if (!isObj(value) || Object.isFrozen(value)) return value;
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

export function getRootBlocks(
  doc: DocumentValue,
  rootOpt: string | undefined
): readonly Descendant[] {
  if (rootOpt === undefined) return doc.children;
  return doc.roots &&
    isSafeObjectKey(rootOpt) &&
    Object.hasOwn(doc.roots, rootOpt)
    ? doc.roots[rootOpt]
    : [];
}

function computeVisibleBlockIndices(
  rawBlocks: readonly Descendant[],
  projBlocks: readonly Descendant[]
): { readonly isFiltered: boolean; readonly visible: Set<number> } {
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawBlocks);
  const visible = new Set<number>();
  for (const pNode of projBlocks) {
    const matched = resolveRawBlockIndex(
      pNode,
      rawBlocks,
      rawIndexByRef,
      rawIdCounts,
      visible
    );
    if (matched >= 0) visible.add(matched);
  }
  return { isFiltered: visible.size < rawBlocks.length, visible };
}

const isInsertIndexVisible = (visible: Set<number>, index: number): boolean =>
  isNonNegativeSafeInt(index) &&
  (visible.size === 0
    ? index === 0
    : visible.has(index) || visible.has(index - 1));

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
  const getRootVis = (rootOpt: string | undefined) =>
    computeVisibleBlockIndices(
      getRootBlocks(curDoc, rootOpt),
      getRootBlocks(projected, rootOpt)
    );
  const blockHidden = (visible: Set<number>, idx: unknown) =>
    !isNumber(idx) || !visible.has(idx);

  if (step.kind === 'moveNode') {
    const fromVis = getRootVis(step.fromRoot);
    if (fromVis.isFiltered && blockHidden(fromVis.visible, step.from[0])) {
      return true;
    }
    const toVis = getRootVis(step.toRoot);
    if (!toVis.isFiltered) return false;
    return step.to.length > 1
      ? blockHidden(toVis.visible, step.to[0])
      : !isNumber(step.to[0]) ||
          !isInsertIndexVisible(toVis.visible, step.to[0]);
  }

  if (!('path' in step)) return false;
  const vis = getRootVis('root' in step ? step.root : undefined);
  if (!vis.isFiltered) return false;

  if (step.kind === 'spliceChildren' && step.path.length === 0) {
    for (let k = 0; k < step.removed.length; k += 1) {
      if (!vis.visible.has(step.index + k)) return true;
    }
    return !isInsertIndexVisible(vis.visible, step.index);
  }

  const blockIdx = step.path[0];
  return (
    blockHidden(vis.visible, blockIdx) ||
    (step.kind === 'joinNodes' &&
      step.path.length === 1 &&
      !vis.visible.has(blockIdx - 1))
  );
}

const isPreservedStructuralLensReason = (reason: string): boolean =>
  reason.startsWith('lens-record-') ||
  reason.startsWith('lens-root-') ||
  reason.startsWith('lens-read-only:');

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

function validateAdmitDecisionShape(
  raw: unknown,
  revision: number
):
  | {
      readonly allow: true;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
    }
  | { readonly allow: false; readonly result: ServerAdmissionResult } {
  if (!isObj(raw) || typeof raw.allow !== 'boolean') {
    return {
      allow: false,
      result: { accepted: false, reason: 'invalid-admit-decision', revision },
    };
  }
  const decision = raw as unknown as SyncAdmitDecision;
  if (!decision.allow) {
    return {
      allow: false,
      result: {
        accepted: false,
        ...(decision.code && { code: decision.code }),
        reason: decision.reason || 'admit-denied',
        ...(decision.retryAfterMs !== undefined && {
          retryAfterMs: decision.retryAfterMs,
        }),
        revision,
      },
    };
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
    ...(committed.revision !== undefined && { revision: committed.revision }),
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
  private readonly correctFn?: SymmetricCorrectionFn;
  private readonly defaultEpoch: string;
  private encryptedMode: boolean | null;
  private readonly enqueueAdmit = createSerialQueue();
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
  private readonly schema?: CompiledSchema;
  private readonly seenByActor = new Map<string, Map<number, WireEnvelopeV4>>();
  private value: DocumentValue;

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
    if (!isNonNegativeSafeInt(initRev)) {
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
      (!isPosInt(env.revision) || env.revision <= lastRev)
    ) {
      throw new TypeError('Invalid initialLog entry: non-monotonic revision');
    }
    if (
      env.clientBaseRevision !== undefined &&
      !isNonNegativeSafeInt(env.clientBaseRevision)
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
    if (!isObj(envelope)) return 'invalid-envelope';
    if (envelope.version !== 4) return 'unsupported-wire-version';
    if (!nonEmptyString(envelope.actorId)) return 'invalid-actor-id';
    if (!isPosInt(envelope.clientSeq)) return 'invalid-client-seq';
    if (
      !isNumber(envelope.timestamp) ||
      !Number.isFinite(envelope.timestamp) ||
      envelope.timestamp < 0
    ) {
      return 'invalid-timestamp';
    }
    if (
      !isNonNegativeSafeInt(envelope.baseRevision) ||
      (enforceUpperBase && envelope.baseRevision > this.revision)
    ) {
      return 'invalid-base-revision';
    }
    if (
      Object.hasOwn(envelope, 'encryptedPayload') &&
      envelope.encryptedPayload !== undefined &&
      !nonEmptyString(envelope.encryptedPayload)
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
    getOrInit(this.seenByActor, committed.actorId, () => new Map()).set(
      committed.clientSeq,
      committed
    );

    while (this.activeLogLength() > this.maxLogSize) {
      const evicted = this.log[this.logHead];
      this.log[this.logHead] = undefined;
      this.logHead += 1;
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map) {
          map.delete(evicted.clientSeq);
          if (!map.size) this.seenByActor.delete(evicted.actorId);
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
    if (!actorMap?.size) return 1;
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
    if (!isValidAccess(grant.access)) return 'invalid-grant-access';
    if (grant.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return 'grant-expired';
      }
    }
    const expectedRoom = this.roomName ?? options?.room;
    if (
      grant.room !== undefined &&
      expectedRoom &&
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
    if (!this.lensResolver) return { lens: options?.lens ?? null, ok: true };
    if (!options?.grant) return { ok: false, reason: 'grant-required' };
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

  getRawSnapshot(): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    return { revision: this.revision, value: cloneDocument(this.value) };
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    const empty = () => ({ revision: this.revision, value: { children: [] } });
    if (this.validateGrantScope(options) !== null) return empty();
    const resolved = this.resolveLens(options);
    if (!resolved.ok) return empty();
    const cloned = cloneDocument(this.value);
    if (!resolved.lens) return { revision: this.revision, value: cloned };
    try {
      return {
        revision: this.revision,
        value: resolved.lens.projectValue(cloned),
      };
    } catch {
      return empty();
    }
  }

  getEnvelopesSince(
    sinceRevision: number,
    options?: SyncAdmitCallOptions
  ): readonly WireEnvelopeV4[] {
    if (
      !Number.isSafeInteger(sinceRevision) ||
      this.validateGrantScope(options) !== null
    ) {
      return [];
    }
    const resolved = this.resolveLens(options);
    if (!resolved.ok || resolved.lens !== null) return [];
    return cloneValue(
      this.activeLogSlice().filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  private commitEnvelope(
    encrypted: boolean,
    nextValue: DocumentValue | null,
    committed: WireEnvelopeV4
  ): SyncAdmitResult {
    if (this.encryptedMode === null) this.encryptedMode = encrypted;
    if (nextValue) this.value = nextValue;
    this.revision = committed.revision as number;
    this.recordCommitted(committed);
    return {
      accepted: true,
      committed: cloneValue(committed),
      revision: this.revision,
    };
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

    const makePlan = (
      after: DocumentValue,
      before: DocumentValue,
      steps: readonly Step[],
      commit: PreparedAdmitPlan['commit']
    ) => ({
      kind: 'plan' as const,
      plan: {
        after,
        before,
        commit,
        epoch: effectiveEpoch,
        grant: effectiveGrant,
        lens,
        principal,
        resolvedRoom,
        source: effectiveSource,
        steps,
      },
    });

    if (grant?.access === 'read') {
      const snap = cloneDocument(this.value);
      return makePlan(snap, snap, [], () => ({
        accepted: false,
        reason: 'read-only-grant',
        revision: this.revision,
      }));
    }
    if (lens?.readOnly) return reject(`lens-read-only:${lens.name}`);

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);
    if (existing) {
      const existingEncrypted = isEncryptedEnvelope(existing);
      if (existingEncrypted !== isEncryptedEnvelope(envelope)) {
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
      return makePlan(snap, snap, restricted ? [] : existing.steps, () => ({
        accepted: true,
        committed: restricted
          ? redactWireEnvelope(existing, 'self-ack-stripped')
          : cloneValue(existing),
        deduplicated: true,
        revision: existing.revision ?? this.revision,
      }));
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
      return makePlan(snap, snap, [], (entryMeta) =>
        this.commitEnvelope(true, null, {
          actorId: envelope.actorId,
          baseRevision: envelope.baseRevision,
          clientSeq: envelope.clientSeq,
          encryptedPayload: envelope.encryptedPayload,
          ...(entryMeta && { entryMeta: cloneValue(entryMeta) }),
          revision: this.revision + 1,
          steps: [],
          timestamp: envelope.timestamp,
          version: 4,
        })
      );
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

    const buildPlaintextCommitPlan = (nextValue: DocumentValue) =>
      makePlan(
        cloneDocument(nextValue),
        beforeClone,
        rebasedSteps,
        (entryMeta) =>
          this.commitEnvelope(false, nextValue, {
            actorId: envelope.actorId,
            baseRevision: this.revision,
            clientBaseRevision: envelope.baseRevision,
            clientSeq: envelope.clientSeq,
            ...(entryMeta && { entryMeta: cloneValue(entryMeta) }),
            originalSteps: validatedSteps,
            revision: this.revision + 1,
            steps: cloneValue(rebasedSteps),
            timestamp: envelope.timestamp,
            version: 4,
          })
      );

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

      let writeCheck: { readonly allow: boolean; readonly reason?: string };
      try {
        writeCheck = lens.checkWrite({
          after: cloneDocument(nextValue),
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
        return reject(
          reason.startsWith('lens-step-apply-failed') ||
            (lens.definition?.allowWrite !== undefined &&
              !isPreservedStructuralLensReason(reason))
            ? 'lens-write-denied'
            : reason
        );
      }
      if (isSuggestDenied()) return reject('suggest-grant-direct-edit-denied');
      return buildPlaintextCommitPlan(nextValue);
    }

    if (isSuggestDenied()) return reject('suggest-grant-direct-edit-denied');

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
    return {
      after: plan.after,
      before: plan.before,
      change: {
        actorId: envelope.actorId,
        baseRevision: rev,
        clientSeq: envelope.clientSeq,
        ...(envelope.encryptedPayload !== undefined && {
          encryptedPayload: envelope.encryptedPayload,
        }),
        steps: plan.steps,
        timestamp: envelope.timestamp,
        version: 4 as const,
      },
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
    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    if (this.admitHook) {
      const raw = this.admitHook(
        this.buildAdmitHookContext(envelope, prep.plan, this.revision)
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
    return this.revision !== startRev
      ? { accepted: false, reason: 'admit-contention', revision: this.revision }
      : prep.plan.commit(entryMeta);
  }

  /** Serialized async admission supporting Promise-returning admit hooks without race conditions. */
  admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions,
    validateBeforeCommit?: () => string | null
  ): Promise<SyncAdmitResult> {
    return this.enqueueAdmit(async (): Promise<SyncAdmitResult> => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const startRev = this.revision;
        const prep = this.buildAdmitPlan(envelope, options);
        if (prep.kind === 'done') return prep.result;
        let entryMeta: Readonly<Record<string, unknown>> | undefined;
        if (this.admitHook) {
          const raw = await this.admitHook(
            this.buildAdmitHookContext(envelope, prep.plan, startRev)
          );
          const checked = validateAdmitDecisionShape(raw, this.revision);
          if (!checked.allow) return checked.result;
          ({ entryMeta } = checked);
        }
        if (this.revision !== startRev) continue;
        const invalidReason =
          this.validateGrantScope(options) ?? validateBeforeCommit?.() ?? null;
        if (invalidReason !== null) {
          return {
            accepted: false,
            reason: invalidReason,
            revision: this.revision,
          };
        }
        return prep.plan.commit(entryMeta);
      }
      return {
        accepted: false,
        reason: 'admit-contention-retry-exhausted',
        revision: this.revision,
      };
    });
  }
}
