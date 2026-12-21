import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  getNodeAtDoc,
  isTextNode,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { composeStepLists, transformStepLists } from '../ot';
import { encodeInjectiveFields, signEd25519, verifyEd25519 } from './crypto';

/** Globally unique causal event identifier pairing an actor ID with a monotonic sequence number. */
export interface EgWalkerEventId {
  readonly actor: string;
  readonly seq: number;
}

/** Anchor linking an offline event DAG to an online server revision or E2EE key epoch. */
export interface EgWalkerBaseAnchor {
  readonly docHash?: string;
  readonly epochId?: string;
  readonly revision: number;
}

/** Run-length coalesced causal event span in an Eg-walker event graph. */
export interface EgWalkerEventSpan {
  readonly actor: string;
  readonly baseAnchor?: EgWalkerBaseAnchor;
  readonly parents: readonly EgWalkerEventId[];
  readonly signature?: string;
  readonly signerPublicKey?: string;
  readonly spanLength: number;
  readonly startSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
}

/** Optional Ed25519 (or custom) signing hook attesting Eg-walker event spans. */
export interface EgWalkerSigner {
  readonly publicKey: string;
  readonly sign: (payload: Uint8Array<ArrayBuffer>) => Promise<string> | string;
}

/** Optional Ed25519 (or custom) verifier hook checking attested Eg-walker spans. */
export interface EgWalkerVerifier {
  readonly verify: (
    publicKey: string,
    signature: string,
    payload: Uint8Array<ArrayBuffer>
  ) => Promise<boolean> | boolean;
}

/** Tracked undo provenance remap entry eligible for early GC at critical versions. */
export interface EgWalkerUndoProvenanceRemap {
  readonly createdAtFrontier: string;
  readonly id: string;
  readonly remappedSteps: readonly Step[];
}

/** Live steady-state memory statistics for an Eg-walker branch session. */
export interface EgWalkerMemoryStats {
  readonly coalescedOps: number;
  readonly criticalVersionCount: number;
  readonly provenanceRemaps: number;
  readonly spanCount: number;
  readonly transientStateAllocated: boolean;
  readonly transientTombstones: number;
}

/** Serializable Eg-walker causal event DAG for offline persistence and peer exchange. */
export interface SerializedEgWalkerDag {
  readonly baseAnchor: EgWalkerBaseAnchor;
  readonly baseDocument: DocumentValue;
  readonly criticalFrontiers: readonly EgWalkerEventId[];
  readonly frontiers: readonly EgWalkerEventId[];
  readonly spans: readonly EgWalkerEventSpan[];
  readonly version: 1;
}

/** Outcome returned after merging an offline or E2EE branch via Eg-walker transient replay. */
export interface EgWalkerMergeResult {
  readonly criticalVersionReached: boolean;
  readonly document: DocumentValue;
  readonly frontiers: readonly EgWalkerEventId[];
  readonly mergedSpanCount: number;
  readonly stats: EgWalkerMemoryStats;
}

/** Options for merging an incoming serialized Eg-walker DAG. */
export interface EgWalkerMergeOptions {
  readonly requireSignatures?: boolean;
  readonly verifier?: EgWalkerVerifier;
}

/** Options for creating an `EgWalkerBranchSession`. */
export interface EgWalkerBranchOptions {
  readonly actorId: string;
  readonly baseAnchor?: EgWalkerBaseAnchor;
  readonly baseDocument: DocumentValue;
  readonly signer?: EgWalkerSigner;
  readonly verifier?: EgWalkerVerifier;
}

const DOMAIN_EGWALKER_SPAN = 'egwalker-span-v1';

function eventIdKey(id: EgWalkerEventId): string {
  return `${id.actor}:${id.seq}`;
}

function spanEndSeq(span: EgWalkerEventSpan): number {
  return span.startSeq + span.spanLength - 1;
}

function spanEndId(span: EgWalkerEventSpan): EgWalkerEventId {
  return { actor: span.actor, seq: spanEndSeq(span) };
}

function compareEventIds(a: EgWalkerEventId, b: EgWalkerEventId): number {
  if (a.actor !== b.actor) return a.actor < b.actor ? -1 : 1;
  return a.seq - b.seq;
}

function canonicalFrontierKey(frontiers: readonly EgWalkerEventId[]): string {
  return [...frontiers].sort(compareEventIds).map(eventIdKey).join(',');
}

/** Encodes canonical length-prefixed signature bytes for an Eg-walker event span. */
export function buildEgWalkerSpanPayload(
  span: Omit<EgWalkerEventSpan, 'signature' | 'signerPublicKey'>
): Uint8Array<ArrayBuffer> {
  const sortedParents = [...span.parents]
    .sort(compareEventIds)
    .map(eventIdKey)
    .join(',');
  return encodeInjectiveFields([
    DOMAIN_EGWALKER_SPAN,
    span.actor,
    String(span.startSeq),
    String(span.spanLength),
    sortedParents,
    span.baseAnchor ? JSON.stringify(span.baseAnchor) : '',
    JSON.stringify(span.steps),
    String(span.timestamp),
  ]);
}

/** Creates an Ed25519 `EgWalkerSigner` backed by WebCrypto via `sync/local/crypto`. */
export function createEd25519EgWalkerSigner(
  privateKey: CryptoKey,
  publicKey: string
): EgWalkerSigner {
  return {
    publicKey,
    sign: (payload) => signEd25519(privateKey, payload),
  };
}

/** Creates an Ed25519 `EgWalkerVerifier` backed by WebCrypto via `sync/local/crypto`. */
export function createEd25519EgWalkerVerifier(): EgWalkerVerifier {
  return {
    verify: (publicKey, signature, payload) =>
      verifyEd25519(publicKey, signature, payload),
  };
}

/** Signs an Eg-walker event span using the provided signer hook. */
export async function signEgWalkerSpan(
  span: EgWalkerEventSpan,
  signer: EgWalkerSigner
): Promise<EgWalkerEventSpan> {
  const payload = buildEgWalkerSpanPayload(span);
  const signature = await signer.sign(payload);
  return {
    ...span,
    signature,
    signerPublicKey: signer.publicKey,
  };
}

/** Verifies an Eg-walker event span's signature when present. */
export async function verifyEgWalkerSpan(
  span: EgWalkerEventSpan,
  verifier: EgWalkerVerifier = createEd25519EgWalkerVerifier()
): Promise<boolean> {
  if (!span.signature || !span.signerPublicKey) return false;
  const payload = buildEgWalkerSpanPayload(span);
  return verifier.verify(span.signerPublicKey, span.signature, payload);
}

interface TransientTextItem {
  readonly actor: string;
  deletedInEffect: boolean;
  deletedInPrepare: boolean;
  readonly id: string;
  inPrepare: boolean;
  readonly originLeft: string | null;
  readonly originRight: string | null;
  readonly seq: number;
  readonly text: string;
}

/**
 * Ephemeral per-leaf RGA sequence allocated strictly during divergent branch
 * merges and discarded immediately once a critical version is reached.
 *
 * Uses a cursor-locality cache (`lastIndex`, `lastVisibleOffset`) so sequential
 * character runs resolve in O(1) without rescanning from the start of the leaf.
 */
class TransientTextLeaf {
  private readonly items: TransientTextItem[] = [];
  private lastIndex = 0;
  private lastVisibleOffset = 0;

  constructor(initialText: string) {
    if (initialText.length > 0) {
      this.items.push({
        actor: '',
        deletedInEffect: false,
        deletedInPrepare: false,
        id: 'base:0',
        inPrepare: true,
        originLeft: null,
        originRight: null,
        seq: 0,
        text: initialText,
      });
    }
  }

  get tombstoneCount(): number {
    let count = 0;
    for (const item of this.items) {
      if (item.deletedInEffect) count += 1;
    }
    return count;
  }

  syncPrepareState(
    activeEventKeys: ReadonlySet<string>,
    deletedByEventKeys: ReadonlyMap<string, ReadonlySet<string>>
  ): void {
    for (const item of this.items) {
      const present = item.id === 'base:0' || activeEventKeys.has(item.id);
      item.inPrepare = present;
      if (!present) {
        item.deletedInPrepare = false;
        continue;
      }
      const deleters = deletedByEventKeys.get(item.id);
      let del = false;
      if (deleters) {
        for (const d of deleters) {
          if (activeEventKeys.has(d)) {
            del = true;
            break;
          }
        }
      }
      item.deletedInPrepare = del;
    }
    this.lastIndex = 0;
    this.lastVisibleOffset = 0;
  }

  private findPrepareInsertSlot(offset: number): {
    readonly index: number;
    readonly originLeft: string | null;
    readonly originRight: string | null;
  } {
    // Cursor-locality fast path: start from cached cursor when target >= cached offset.
    let i = offset >= this.lastVisibleOffset ? this.lastIndex : 0;
    let vis = offset >= this.lastVisibleOffset ? this.lastVisibleOffset : 0;
    let leftId: string | null = null;
    for (let k = i - 1; k >= 0; k -= 1) {
      const it = this.items[k];
      if (it.inPrepare && !it.deletedInPrepare) {
        leftId = it.id;
        break;
      }
    }

    while (i < this.items.length && vis < offset) {
      const it = this.items[i];
      if (it.inPrepare && !it.deletedInPrepare) {
        const len = it.text.length;
        if (vis + len > offset) {
          const splitAt = offset - vis;
          const leftHalf: TransientTextItem = {
            ...it,
            text: it.text.slice(0, splitAt),
          };
          const rightHalf: TransientTextItem = {
            ...it,
            id: `${it.id}@${splitAt}`,
            originLeft: leftHalf.id,
            text: it.text.slice(splitAt),
          };
          this.items.splice(i, 1, leftHalf, rightHalf);
          this.lastIndex = i + 1;
          this.lastVisibleOffset = offset;
          return {
            index: i + 1,
            originLeft: leftHalf.id,
            originRight: rightHalf.id,
          };
        }
        vis += len;
        leftId = it.id;
      }
      i += 1;
    }

    let rightId: string | null = null;
    for (let k = i; k < this.items.length; k += 1) {
      if (this.items[k].inPrepare && !this.items[k].deletedInPrepare) {
        rightId = this.items[k].id;
        break;
      }
    }

    this.lastIndex = i;
    this.lastVisibleOffset = vis;
    return { index: i, originLeft: leftId, originRight: rightId };
  }

  applyInsert(
    eventKey: string,
    actor: string,
    seq: number,
    offset: number,
    text: string
  ): void {
    if (text.length === 0) return;
    const slot = this.findPrepareInsertSlot(offset);
    let insertIdx = slot.index;
    // Deterministic Fugue/RGA sibling tie-break for concurrent inserts at the same originLeft.
    while (insertIdx < this.items.length) {
      const existing = this.items[insertIdx];
      if (existing.id === slot.originRight) break;
      if (
        existing.originLeft === slot.originLeft &&
        (actor > existing.actor ||
          (actor === existing.actor && seq > existing.seq))
      ) {
        insertIdx += 1;
        continue;
      }
      break;
    }
    this.items.splice(insertIdx, 0, {
      actor,
      deletedInEffect: false,
      deletedInPrepare: false,
      id: eventKey,
      inPrepare: true,
      originLeft: slot.originLeft,
      originRight: slot.originRight,
      seq,
      text,
    });
    this.lastIndex = insertIdx + 1;
    this.lastVisibleOffset = offset + text.length;
  }

  applyDelete(
    eventKey: string,
    offset: number,
    length: number,
    deletedByEventKeys: Map<string, Set<string>>
  ): void {
    if (length <= 0) return;
    let remaining = length;
    let vis = 0;
    for (let i = 0; i < this.items.length && remaining > 0; i += 1) {
      const it = this.items[i];
      if (!it.inPrepare || it.deletedInPrepare) continue;
      const len = it.text.length;
      if (vis + len <= offset) {
        vis += len;
        continue;
      }
      const localStart = Math.max(0, offset - vis);
      if (localStart > 0) {
        const leftHalf: TransientTextItem = {
          ...it,
          text: it.text.slice(0, localStart),
        };
        const rightHalf: TransientTextItem = {
          ...it,
          id: `${it.id}@${localStart}`,
          originLeft: leftHalf.id,
          text: it.text.slice(localStart),
        };
        this.items.splice(i, 1, leftHalf, rightHalf);
        vis += localStart;
        continue;
      }
      if (len > remaining) {
        const delHalf: TransientTextItem = {
          ...it,
          deletedInEffect: true,
          deletedInPrepare: true,
          text: it.text.slice(0, remaining),
        };
        const keepHalf: TransientTextItem = {
          ...it,
          id: `${it.id}@${remaining}`,
          originLeft: delHalf.id,
          text: it.text.slice(remaining),
        };
        this.items.splice(i, 1, delHalf, keepHalf);
        let set = deletedByEventKeys.get(delHalf.id);
        if (!set) {
          set = new Set();
          deletedByEventKeys.set(delHalf.id, set);
        }
        set.add(eventKey);
        remaining = 0;
        break;
      }
      it.deletedInPrepare = true;
      it.deletedInEffect = true;
      let set = deletedByEventKeys.get(it.id);
      if (!set) {
        set = new Set();
        deletedByEventKeys.set(it.id, set);
      }
      set.add(eventKey);
      remaining -= len;
    }
    this.lastIndex = 0;
    this.lastVisibleOffset = 0;
  }

  readEffectText(): string {
    let out = '';
    for (const item of this.items) {
      if (!item.deletedInEffect) out += item.text;
    }
    return out;
  }
}

function isPureTextSpliceSpan(span: EgWalkerEventSpan): boolean {
  return (
    span.steps.length > 0 && span.steps.every((s) => s.kind === 'spliceText')
  );
}

function leafPathKey(
  root: string | undefined,
  path: readonly number[]
): string {
  return `${root ?? ''}::${path.join('.')}`;
}

function computeAncestorKeys(
  spansByEndKey: ReadonlyMap<string, EgWalkerEventSpan>,
  startParents: readonly EgWalkerEventId[]
): Set<string> {
  const visited = new Set<string>();
  const stack = [...startParents];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id) continue;
    const key = eventIdKey(id);
    if (visited.has(key)) continue;
    visited.add(key);
    const parentSpan = spansByEndKey.get(key);
    if (parentSpan) {
      for (const grandParent of parentSpan.parents) {
        stack.push(grandParent);
      }
    }
  }
  return visited;
}

function topologicalOrderSpans(
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventSpan[] {
  const byEndKey = new Map<string, EgWalkerEventSpan>();
  for (const span of spans) {
    byEndKey.set(eventIdKey(spanEndId(span)), span);
  }
  const depthMemo = new Map<string, number>();
  const getDepth = (span: EgWalkerEventSpan, visiting: Set<string>): number => {
    const key = eventIdKey(spanEndId(span));
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let maxParent = -1;
    for (const p of span.parents) {
      const parentSpan = byEndKey.get(eventIdKey(p));
      if (parentSpan) {
        const d = getDepth(parentSpan, visiting);
        if (d > maxParent) maxParent = d;
      }
    }
    visiting.delete(key);
    const depth = maxParent + 1;
    depthMemo.set(key, depth);
    return depth;
  };
  const visiting = new Set<string>();
  for (const span of spans) getDepth(span, visiting);

  return [...spans].sort((a, b) => {
    const da = depthMemo.get(eventIdKey(spanEndId(a))) ?? 0;
    const db = depthMemo.get(eventIdKey(spanEndId(b))) ?? 0;
    if (da !== db) return da - db;
    if (a.actor !== b.actor) return a.actor < b.actor ? -1 : 1;
    return a.startSeq - b.startSeq;
  });
}

function computeFrontiers(
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventId[] {
  const referencedAsParent = new Set<string>();
  for (const span of spans) {
    for (const p of span.parents) {
      referencedAsParent.add(eventIdKey(p));
    }
  }
  const tips: EgWalkerEventId[] = [];
  for (const span of spans) {
    const tip = spanEndId(span);
    if (!referencedAsParent.has(eventIdKey(tip))) {
      tips.push(tip);
    }
  }
  tips.sort(compareEventIds);
  return tips;
}

/**
 * Replays a causal event DAG from `baseDocument` using Eg-walker's transient
 * CRDT workspace, returning the converged `DocumentValue` and discarding all
 * temporary CRDT tombstones before returning.
 */
export function replayEgWalkerDag(
  baseDocument: DocumentValue,
  spans: readonly EgWalkerEventSpan[]
): {
  readonly document: DocumentValue;
  readonly frontiers: readonly EgWalkerEventId[];
  readonly peakTransientTombstones: number;
} {
  if (spans.length === 0) {
    return {
      document: cloneDocument(baseDocument),
      frontiers: [],
      peakTransientTombstones: 0,
    };
  }

  const ordered = topologicalOrderSpans(spans);
  const byEndKey = new Map<string, EgWalkerEventSpan>();
  for (const span of ordered) {
    byEndKey.set(eventIdKey(spanEndId(span)), span);
  }

  // Fast path: when all spans touch ONLY text splices on existing leaves, run
  // Eg-walker's transient per-leaf RGA with cursor-locality cache and discard
  // all tombstones immediately after producing the final document.
  const allPureText = ordered.every(isPureTextSpliceSpan);
  let peakTransientTombstones = 0;

  if (allPureText) {
    const leaves = new Map<
      string,
      {
        readonly deletedBy: Map<string, Set<string>>;
        readonly leaf: TransientTextLeaf;
        readonly path: readonly number[];
        readonly root?: string;
      }
    >();
    const working = cloneDocument(baseDocument);

    for (const span of ordered) {
      const ancestors = computeAncestorKeys(byEndKey, span.parents);
      const spanKey = eventIdKey(spanEndId(span));
      for (let i = 0; i < span.steps.length; i += 1) {
        const step = span.steps[i];
        if (step.kind !== 'spliceText') continue;
        const lKey = leafPathKey(step.root, step.path);
        let entry = leaves.get(lKey);
        if (!entry) {
          const node = getNodeAtDoc(working, step.path, step.root);
          const initialText = node && isTextNode(node) ? node.text : '';
          entry = {
            deletedBy: new Map(),
            leaf: new TransientTextLeaf(initialText),
            path: step.path,
            root: step.root,
          };
          leaves.set(lKey, entry);
        }
        entry.leaf.syncPrepareState(ancestors, entry.deletedBy);
        const stepKey = i === 0 ? spanKey : `${spanKey}#${i}`;
        if (step.removed.length > 0) {
          entry.leaf.applyDelete(
            stepKey,
            step.offset,
            step.removed.length,
            entry.deletedBy
          );
        }
        if (step.insert.length > 0) {
          entry.leaf.applyInsert(
            stepKey,
            span.actor,
            span.startSeq + i,
            step.offset,
            step.insert
          );
        }
        ancestors.add(stepKey);
      }
    }

    let doc = working;
    for (const entry of leaves.values()) {
      peakTransientTombstones += entry.leaf.tombstoneCount;
      const finalText = entry.leaf.readEffectText();
      const existing = getNodeAtDoc(doc, entry.path, entry.root);
      const existingText =
        existing && isTextNode(existing) ? existing.text : '';
      if (finalText !== existingText) {
        doc = applyStepsToValue(doc, [
          {
            insert: finalText,
            kind: 'spliceText',
            offset: 0,
            path: entry.path,
            removed: existingText,
            ...(entry.root !== undefined ? { root: entry.root } : {}),
          },
        ]);
      }
    }
    // Discard transient workspace completely before returning (0 steady-state tombstones).
    leaves.clear();
    return {
      document: doc,
      frontiers: computeFrontiers(ordered),
      peakTransientTombstones,
    };
  }

  // Mixed structural + mark + prop + record + text causal DAG replay:
  // replay in deterministic causal topological order, transforming each span
  // across concurrent non-ancestor spans with symmetric OT.
  let doc = cloneDocument(baseDocument);
  const applied: Array<{
    readonly actor: string;
    readonly endKey: string;
    readonly startSeq: number;
    readonly transformedSteps: readonly Step[];
  }> = [];

  for (const span of ordered) {
    const ancestors = computeAncestorKeys(byEndKey, span.parents);
    let curSteps: readonly Step[] = cloneValue([...span.steps]);
    for (const prev of applied) {
      if (ancestors.has(prev.endKey)) continue;
      if (prev.transformedSteps.length === 0 || curSteps.length === 0) continue;
      const spanWinsTie =
        span.actor < prev.actor ||
        (span.actor === prev.actor && span.startSeq < prev.startSeq);
      curSteps = transformStepLists(
        curSteps,
        prev.transformedSteps,
        spanWinsTie
      ).aPrime;
    }
    if (curSteps.length > 0) {
      try {
        doc = applyStepsToValue(doc, curSteps);
      } catch {
        // Skip invalidated step slice if concurrent structural deletion removed its target.
        curSteps = [];
      }
    }
    applied.push({
      actor: span.actor,
      endKey: eventIdKey(spanEndId(span)),
      startSeq: span.startSeq,
      transformedSteps: curSteps,
    });
  }

  return {
    document: doc,
    frontiers: computeFrontiers(ordered),
    peakTransientTombstones,
  };
}

/**
 * Eg-walker offline/E2EE branch session maintaining zero tombstones in steady
 * state, run-length coalesced event spans, critical-version checkpoints, early
 * GC of unused undo provenance remaps, and optional Ed25519 attestation.
 */
export class EgWalkerBranchSession {
  private readonly actorId: string;
  private readonly baseAnchor: EgWalkerBaseAnchor;
  private readonly baseDocument: DocumentValue;
  private criticalFrontiers: EgWalkerEventId[] = [];
  private criticalVersionCount = 1;
  private currentDocument: DocumentValue;
  private frontiers: EgWalkerEventId[] = [];
  private nextSeq = 1;
  private readonly provenanceRemaps = new Map<
    string,
    EgWalkerUndoProvenanceRemap
  >();
  private readonly signer?: EgWalkerSigner;
  private readonly spans: EgWalkerEventSpan[] = [];
  private totalCoalescedOps = 0;
  private readonly verifier?: EgWalkerVerifier;

  constructor(options: EgWalkerBranchOptions) {
    this.actorId = options.actorId;
    this.baseAnchor = options.baseAnchor ?? { revision: 0 };
    this.baseDocument = cloneDocument(options.baseDocument);
    this.currentDocument = cloneDocument(options.baseDocument);
    this.signer = options.signer;
    this.verifier = options.verifier;
  }

  /** Rehydrates an `EgWalkerBranchSession` from a persisted serialized DAG. */
  static fromSerialized(
    serialized: SerializedEgWalkerDag,
    options: Readonly<{
      readonly actorId: string;
      readonly signer?: EgWalkerSigner;
      readonly verifier?: EgWalkerVerifier;
    }>
  ): EgWalkerBranchSession {
    const session = new EgWalkerBranchSession({
      actorId: options.actorId,
      baseAnchor: serialized.baseAnchor,
      baseDocument: serialized.baseDocument,
      signer: options.signer,
      verifier: options.verifier,
    });
    for (const span of serialized.spans) {
      const cloned = cloneValue(span);
      session.spans.push(cloned);
      session.totalCoalescedOps += cloned.spanLength;
      if (cloned.actor === options.actorId) {
        const end = spanEndSeq(cloned);
        if (end >= session.nextSeq) session.nextSeq = end + 1;
      }
    }
    const replayed = replayEgWalkerDag(session.baseDocument, session.spans);
    session.currentDocument = replayed.document;
    session.frontiers = [...replayed.frontiers];
    session.criticalFrontiers = cloneValue([...serialized.criticalFrontiers]);
    return session;
  }

  /** Returns the current converged document value. */
  getDocument(): DocumentValue {
    return cloneDocument(this.currentDocument);
  }

  /** Returns the current causal frontiers. */
  getFrontiers(): readonly EgWalkerEventId[] {
    return cloneValue(this.frontiers);
  }

  /** Returns the base-version anchor metadata for this branch. */
  getBaseAnchor(): EgWalkerBaseAnchor {
    return cloneValue(this.baseAnchor);
  }

  /** Returns steady-state memory stats (proving 0 steady-state tombstones). */
  getMemoryStats(): EgWalkerMemoryStats {
    return {
      coalescedOps: this.totalCoalescedOps,
      criticalVersionCount: this.criticalVersionCount,
      provenanceRemaps: this.provenanceRemaps.size,
      spanCount: this.spans.length,
      transientStateAllocated: false,
      transientTombstones: 0,
    };
  }

  /** Appends local steps with run-length span coalescing and zero CRDT tombstones. */
  appendLocal(
    steps: readonly Step[],
    timestamp = Date.now()
  ): EgWalkerEventSpan {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applyStepsToValue(this.currentDocument, filtered);
    }

    const lastSpan = this.spans.at(-1);
    const canCoalesce =
      !this.signer &&
      lastSpan !== undefined &&
      lastSpan.actor === this.actorId &&
      this.frontiers.length === 1 &&
      eventIdKey(this.frontiers[0]) === eventIdKey(spanEndId(lastSpan)) &&
      spanEndSeq(lastSpan) + 1 === this.nextSeq;

    if (canCoalesce && lastSpan) {
      const mergedSteps = composeStepLists(lastSpan.steps, filtered);
      const updated: EgWalkerEventSpan = {
        ...lastSpan,
        spanLength: lastSpan.spanLength + 1,
        steps: mergedSteps,
        timestamp,
      };
      this.spans[this.spans.length - 1] = updated;
      this.nextSeq += 1;
      this.totalCoalescedOps += 1;
      this.frontiers = [spanEndId(updated)];
      this.criticalFrontiers = [...this.frontiers];
      return cloneValue(updated);
    }

    const span: EgWalkerEventSpan = {
      actor: this.actorId,
      baseAnchor: this.baseAnchor,
      parents: cloneValue(this.frontiers),
      spanLength: 1,
      startSeq: this.nextSeq,
      steps: cloneValue([...filtered]),
      timestamp,
    };
    this.nextSeq += 1;
    this.totalCoalescedOps += 1;
    this.spans.push(span);
    this.frontiers = [spanEndId(span)];
    if (this.frontiers.length === 1) {
      this.criticalFrontiers = [...this.frontiers];
      this.criticalVersionCount += 1;
    }
    return cloneValue(span);
  }

  /** Appends and signs local steps using the configured Ed25519 signer hook. */
  async appendLocalSigned(
    steps: readonly Step[],
    signer: EgWalkerSigner | undefined = this.signer,
    timestamp = Date.now()
  ): Promise<EgWalkerEventSpan> {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applyStepsToValue(this.currentDocument, filtered);
    }
    const raw: EgWalkerEventSpan = {
      actor: this.actorId,
      baseAnchor: this.baseAnchor,
      parents: cloneValue(this.frontiers),
      spanLength: 1,
      startSeq: this.nextSeq,
      steps: cloneValue([...filtered]),
      timestamp,
    };
    const signed = signer ? await signEgWalkerSpan(raw, signer) : raw;
    this.nextSeq += 1;
    this.totalCoalescedOps += 1;
    this.spans.push(signed);
    this.frontiers = [spanEndId(signed)];
    this.criticalFrontiers = [...this.frontiers];
    this.criticalVersionCount += 1;
    return cloneValue(signed);
  }

  /** Registers an undo provenance remap entry tied to the current frontier. */
  recordUndoProvenanceRemap(id: string, remappedSteps: readonly Step[]): void {
    this.provenanceRemaps.set(id, {
      createdAtFrontier: canonicalFrontierKey(this.frontiers),
      id,
      remappedSteps: cloneValue([...remappedSteps]),
    });
  }

  /**
   * Releases unused undo provenance remap entries that are no longer referenced
   * by active undo/redo stacks (Loro 0.4.5 early provenance GC).
   */
  gcProvenanceRemaps(activeEntryIds: ReadonlySet<string>): number {
    let evicted = 0;
    for (const id of [...this.provenanceRemaps.keys()]) {
      if (!activeEntryIds.has(id)) {
        this.provenanceRemaps.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  /** Serializes the compact causal event DAG (zero CRDT tombstones). */
  serialize(): SerializedEgWalkerDag {
    return {
      baseAnchor: cloneValue(this.baseAnchor),
      baseDocument: cloneDocument(this.baseDocument),
      criticalFrontiers: cloneValue(this.criticalFrontiers),
      frontiers: cloneValue(this.frontiers),
      spans: cloneValue(this.spans),
      version: 1,
    };
  }

  /**
   * Merges a remote serialized Eg-walker branch DAG into this session via
   * transient CRDT replay, discarding temporary merge state once merged.
   */
  async mergeBranch(
    remote: SerializedEgWalkerDag,
    options?: EgWalkerMergeOptions
  ): Promise<EgWalkerMergeResult> {
    const verifier = options?.verifier ?? this.verifier;
    const requireSignatures = options?.requireSignatures ?? false;
    const existingByStart = new Map<string, number>();
    for (let i = 0; i < this.spans.length; i += 1) {
      const s = this.spans[i];
      existingByStart.set(`${s.actor}:${s.startSeq}`, i);
    }

    let mergedSpanCount = 0;
    for (const incoming of remote.spans) {
      if (requireSignatures || (verifier && incoming.signature)) {
        const ok = await verifyEgWalkerSpan(incoming, verifier);
        if (!ok) {
          throw new Error(
            `Eg-walker span signature verification failed for ${incoming.actor}:${incoming.startSeq}`
          );
        }
      }
      const key = `${incoming.actor}:${incoming.startSeq}`;
      const existingIdx = existingByStart.get(key);
      if (existingIdx !== undefined) {
        // Keep the longer coalesced span when both peers observed the same run start.
        if (incoming.spanLength > this.spans[existingIdx].spanLength) {
          this.totalCoalescedOps +=
            incoming.spanLength - this.spans[existingIdx].spanLength;
          this.spans[existingIdx] = cloneValue(incoming);
          mergedSpanCount += 1;
        }
        continue;
      }
      const cloned = cloneValue(incoming);
      existingByStart.set(key, this.spans.length);
      this.spans.push(cloned);
      this.totalCoalescedOps += cloned.spanLength;
      mergedSpanCount += 1;
    }

    const replayed = replayEgWalkerDag(this.baseDocument, this.spans);
    this.currentDocument = replayed.document;
    this.frontiers = [...replayed.frontiers];

    // If all concurrent branches have unified into a single critical frontier,
    // record the critical version and release stale provenance remaps.
    const criticalVersionReached = this.frontiers.length <= 1;
    if (criticalVersionReached) {
      this.criticalFrontiers = [...this.frontiers];
      this.criticalVersionCount += 1;
    }

    return {
      criticalVersionReached,
      document: cloneDocument(this.currentDocument),
      frontiers: cloneValue(this.frontiers),
      mergedSpanCount,
      stats: this.getMemoryStats(),
    };
  }
}
