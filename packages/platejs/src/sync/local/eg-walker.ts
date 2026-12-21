import {
  applyStepsToValue,
  cloneValue,
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  sameValue,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { transformStepLists } from '../ot';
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

/** Internal run-boundary metadata allowing lossless splitting of coalesced spans at interior seqs. */
export type EgWalkerSpanOpMeta =
  | Readonly<{
      readonly charLengths: readonly number[];
      readonly kind: 'text-run';
    }>
  | Readonly<{
      readonly kind: 'step-runs';
      readonly stepCounts: readonly number[];
    }>;

/** Run-length coalesced causal event span in an Eg-walker event graph. */
export interface EgWalkerEventSpan {
  readonly actor: string;
  readonly baseAnchor?: EgWalkerBaseAnchor;
  readonly opMeta?: EgWalkerSpanOpMeta;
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
  readonly chunkOffset: number;
  readonly deletedBy: Set<string>;
  deletedInEffect: boolean;
  deletedInPrepare: boolean;
  readonly id: string;
  inPrepare: boolean;
  originLeft: string | null;
  readonly originOpKey: string;
  originRight: string | null;
  readonly seq: number;
  readonly stepIndex: number;
  readonly text: string;
}

function compareInsertPriority(
  aActor: string,
  aSeq: number,
  aStep: number,
  bActor: string,
  bSeq: number,
  bStep: number
): number {
  if (aActor !== bActor) return aActor < bActor ? -1 : 1;
  if (aSeq !== bSeq) return aSeq - bSeq;
  return aStep - bStep;
}

/**
 * Ephemeral per-leaf YATA/Fugue sequence allocated strictly during divergent
 * branch merges and discarded immediately once a critical version is reached.
 *
 * Tracks immutable `originOpKey` and per-chunk `deletedBy` sets across splits
 * so prepare-state projection never loses split chunks or multi-step spans, and
 * uses a cursor-locality cache for O(1) sequential runs.
 */
class TransientTextLeaf {
  private readonly items: TransientTextItem[] = [];
  private lastIndex = 0;
  private lastVisibleOffset = 0;

  constructor(initialText: string) {
    if (initialText.length > 0) {
      this.items.push({
        actor: '',
        chunkOffset: 0,
        deletedBy: new Set(),
        deletedInEffect: false,
        deletedInPrepare: false,
        id: 'base#0',
        inPrepare: true,
        originLeft: null,
        originOpKey: 'base',
        originRight: null,
        seq: 0,
        stepIndex: 0,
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

  syncPrepareState(activeOpKeys: ReadonlySet<string>): void {
    for (const item of this.items) {
      const present =
        item.originOpKey === 'base' || activeOpKeys.has(item.originOpKey);
      item.inPrepare = present;
      if (!present) {
        item.deletedInPrepare = false;
        continue;
      }
      let del = false;
      for (const d of item.deletedBy) {
        if (activeOpKeys.has(d)) {
          del = true;
          break;
        }
      }
      item.deletedInPrepare = del;
    }
    this.lastIndex = 0;
    this.lastVisibleOffset = 0;
  }

  private splitChunkAt(
    index: number,
    splitAt: number
  ): {
    readonly leftHalf: TransientTextItem;
    readonly rightHalf: TransientTextItem;
  } {
    const it = this.items[index];
    const rightChunkOffset = it.chunkOffset + splitAt;
    const rightId = `${it.originOpKey}#${rightChunkOffset}`;
    const leftHalf: TransientTextItem = {
      ...it,
      deletedBy: new Set(it.deletedBy),
      originRight: rightId,
      text: it.text.slice(0, splitAt),
    };
    const rightHalf: TransientTextItem = {
      ...it,
      chunkOffset: rightChunkOffset,
      deletedBy: new Set(it.deletedBy),
      id: rightId,
      originLeft: leftHalf.id,
      originRight: it.originRight,
      text: it.text.slice(splitAt),
    };
    for (const other of this.items) {
      if (other !== it && other.originLeft === it.id) {
        other.originLeft = rightHalf.id;
      }
    }
    this.items.splice(index, 1, leftHalf, rightHalf);
    return { leftHalf, rightHalf };
  }

  private findPrepareInsertSlot(offset: number): {
    readonly leftIndex: number;
    readonly originLeft: string | null;
    readonly originRight: string | null;
    readonly rightIndex: number;
  } {
    let i = offset >= this.lastVisibleOffset ? this.lastIndex : 0;
    let vis = offset >= this.lastVisibleOffset ? this.lastVisibleOffset : 0;
    let leftIndex = -1;
    let leftId: string | null = null;
    for (let k = i - 1; k >= 0; k -= 1) {
      const it = this.items[k];
      if (it.inPrepare && !it.deletedInPrepare) {
        leftIndex = k;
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
          const { leftHalf, rightHalf } = this.splitChunkAt(i, splitAt);
          this.lastIndex = i + 1;
          this.lastVisibleOffset = offset;
          return {
            leftIndex: i,
            originLeft: leftHalf.id,
            originRight: rightHalf.id,
            rightIndex: i + 1,
          };
        }
        vis += len;
        leftIndex = i;
        leftId = it.id;
      }
      i += 1;
    }

    let rightIndex = this.items.length;
    let rightId: string | null = null;
    for (let k = i; k < this.items.length; k += 1) {
      if (this.items[k].inPrepare && !this.items[k].deletedInPrepare) {
        rightIndex = k;
        rightId = this.items[k].id;
        break;
      }
    }

    this.lastIndex = i;
    this.lastVisibleOffset = vis;
    return {
      leftIndex,
      originLeft: leftId,
      originRight: rightId,
      rightIndex,
    };
  }

  applyInsert(
    opKey: string,
    actor: string,
    seq: number,
    stepIndex: number,
    offset: number,
    text: string
  ): void {
    if (text.length === 0) return;
    const slot = this.findPrepareInsertSlot(offset);

    // Textbook YATA/Fugue integration between `originLeft` and `originRight`:
    // skips full right-descendant subtrees of higher-priority siblings to preserve
    // strong convergence and non-interleaving across arbitrary replay orders.
    let dest = slot.leftIndex + 1;
    let scanning = false;
    const itemsBeforeOrigin = new Set<string>();
    const conflictingItems = new Set<string>();

    for (let scan = slot.leftIndex + 1; scan < slot.rightIndex; scan += 1) {
      const existing = this.items[scan];
      itemsBeforeOrigin.add(existing.id);
      conflictingItems.add(existing.id);

      if (existing.originLeft === slot.originLeft) {
        const cmp = compareInsertPriority(
          actor,
          seq,
          stepIndex,
          existing.actor,
          existing.seq,
          existing.stepIndex
        );
        if (cmp < 0) {
          if (existing.originRight === slot.originRight) {
            break;
          }
          scanning = true;
        } else {
          scanning = false;
        }
      } else if (
        existing.originLeft !== null &&
        itemsBeforeOrigin.has(existing.originLeft)
      ) {
        if (!conflictingItems.has(existing.originLeft)) {
          scanning = false;
        }
      } else {
        break;
      }

      if (!scanning) {
        dest = scan + 1;
        conflictingItems.clear();
      }
    }

    this.items.splice(dest, 0, {
      actor,
      chunkOffset: 0,
      deletedBy: new Set(),
      deletedInEffect: false,
      deletedInPrepare: false,
      id: `${opKey}#0`,
      inPrepare: true,
      originLeft: slot.originLeft,
      originOpKey: opKey,
      originRight: slot.originRight,
      seq,
      stepIndex,
      text,
    });
    this.lastIndex = dest + 1;
    this.lastVisibleOffset = offset + text.length;
  }

  applyDelete(opKey: string, offset: number, length: number): void {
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
        this.splitChunkAt(i, localStart);
        vis += localStart;
        continue;
      }
      if (len > remaining) {
        const { leftHalf } = this.splitChunkAt(i, remaining);
        leftHalf.deletedInEffect = true;
        leftHalf.deletedInPrepare = true;
        leftHalf.deletedBy.add(opKey);
        remaining = 0;
        break;
      }
      it.deletedInPrepare = true;
      it.deletedInEffect = true;
      it.deletedBy.add(opKey);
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

/** Splits a coalesced span losslessly at an interior sequence number `splitSeq`. */
function splitSpanAtSeq(
  span: EgWalkerEventSpan,
  splitSeq: number
): [EgWalkerEventSpan, EgWalkerEventSpan] {
  const leftLen = splitSeq - span.startSeq + 1;
  const rightLen = span.spanLength - leftLen;
  const rightStart = splitSeq + 1;
  const rightParents: readonly EgWalkerEventId[] = [
    { actor: span.actor, seq: splitSeq },
  ];

  if (
    span.opMeta?.kind === 'text-run' &&
    span.steps.length === 1 &&
    span.steps[0].kind === 'spliceText'
  ) {
    const step = span.steps[0];
    const leftChars = span.opMeta.charLengths
      .slice(0, leftLen)
      .reduce((acc, n) => acc + n, 0);
    const leftStep: Step = {
      ...step,
      insert: step.insert.slice(0, leftChars),
    };
    const rightStep: Step = {
      ...step,
      insert: step.insert.slice(leftChars),
      offset: step.offset + leftChars,
    };
    return [
      {
        actor: span.actor,
        baseAnchor: span.baseAnchor,
        opMeta: {
          charLengths: span.opMeta.charLengths.slice(0, leftLen),
          kind: 'text-run',
        },
        parents: span.parents,
        spanLength: leftLen,
        startSeq: span.startSeq,
        steps: [leftStep],
        timestamp: span.timestamp,
      },
      {
        actor: span.actor,
        baseAnchor: span.baseAnchor,
        opMeta: {
          charLengths: span.opMeta.charLengths.slice(leftLen),
          kind: 'text-run',
        },
        parents: rightParents,
        spanLength: rightLen,
        startSeq: rightStart,
        steps: [rightStep],
        timestamp: span.timestamp,
      },
    ];
  }

  if (span.opMeta?.kind === 'step-runs') {
    const leftStepCount = span.opMeta.stepCounts
      .slice(0, leftLen)
      .reduce((acc, n) => acc + n, 0);
    return [
      {
        actor: span.actor,
        baseAnchor: span.baseAnchor,
        opMeta: {
          kind: 'step-runs',
          stepCounts: span.opMeta.stepCounts.slice(0, leftLen),
        },
        parents: span.parents,
        spanLength: leftLen,
        startSeq: span.startSeq,
        steps: span.steps.slice(0, leftStepCount),
        timestamp: span.timestamp,
      },
      {
        actor: span.actor,
        baseAnchor: span.baseAnchor,
        opMeta: {
          kind: 'step-runs',
          stepCounts: span.opMeta.stepCounts.slice(leftLen),
        },
        parents: rightParents,
        spanLength: rightLen,
        startSeq: rightStart,
        steps: span.steps.slice(leftStepCount),
        timestamp: span.timestamp,
      },
    ];
  }

  const splitStepIdx =
    span.steps.length === span.spanLength ? leftLen : span.steps.length;
  return [
    {
      actor: span.actor,
      baseAnchor: span.baseAnchor,
      parents: span.parents,
      spanLength: leftLen,
      startSeq: span.startSeq,
      steps: span.steps.slice(0, splitStepIdx),
      timestamp: span.timestamp,
    },
    {
      actor: span.actor,
      baseAnchor: span.baseAnchor,
      parents: rightParents,
      spanLength: rightLen,
      startSeq: rightStart,
      steps: span.steps.slice(splitStepIdx),
      timestamp: span.timestamp,
    },
  ];
}

/**
 * Deduplicates overlapping runs and splits coalesced spans at any interior
 * sequence number referenced by another span's `parents`, preserving exact
 * causal parent resolution across concurrent run-length coalescing.
 */
function normalizeSpansForReplay(
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventSpan[] {
  // Keep the longest span when two spans from the same actor share a startSeq.
  const byStart = new Map<string, EgWalkerEventSpan>();
  for (const span of spans) {
    const key = `${span.actor}:${span.startSeq}`;
    const existing = byStart.get(key);
    if (!existing || span.spanLength > existing.spanLength) {
      byStart.set(key, span);
    }
  }

  // Drop spans strictly subsumed by a wider span from the same actor.
  const deduped: EgWalkerEventSpan[] = [];
  const allUnique = [...byStart.values()];
  for (const span of allUnique) {
    const end = spanEndSeq(span);
    const subsumed = allUnique.some(
      (other) =>
        other !== span &&
        other.actor === span.actor &&
        other.startSeq <= span.startSeq &&
        spanEndSeq(other) >= end
    );
    if (!subsumed) deduped.push(span);
  }

  // Collect all parent seq references per actor that fall inside a coalesced span.
  const splitPointsByActor = new Map<string, Set<number>>();
  for (const span of deduped) {
    for (const parent of span.parents) {
      let set = splitPointsByActor.get(parent.actor);
      if (!set) {
        set = new Set();
        splitPointsByActor.set(parent.actor, set);
      }
      set.add(parent.seq);
    }
  }

  const out: EgWalkerEventSpan[] = [];
  for (const span of deduped) {
    const pts = splitPointsByActor.get(span.actor);
    if (!pts || span.spanLength <= 1) {
      out.push(span);
      continue;
    }
    const end = spanEndSeq(span);
    const cuts = [...pts]
      .filter((seq) => seq >= span.startSeq && seq < end)
      .sort((a, b) => a - b);
    if (cuts.length === 0) {
      out.push(span);
      continue;
    }
    let current = span;
    for (const cut of cuts) {
      const [left, right] = splitSpanAtSeq(current, cut);
      out.push(left);
      current = right;
    }
    out.push(current);
  }
  return out;
}

function buildSpanLookup(
  spans: readonly EgWalkerEventSpan[]
): Map<string, EgWalkerEventSpan> {
  const bySeqKey = new Map<string, EgWalkerEventSpan>();
  for (const span of spans) {
    const end = spanEndSeq(span);
    for (let seq = span.startSeq; seq <= end; seq += 1) {
      bySeqKey.set(`${span.actor}:${seq}`, span);
    }
  }
  return bySeqKey;
}

function spanOpKey(span: EgWalkerEventSpan, stepIdx: number): string {
  return `${span.actor}:${spanEndSeq(span)}#${stepIdx}`;
}

function topologicalOrderSpans(
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventSpan[] {
  const bySeqKey = buildSpanLookup(spans);
  const depthMemo = new Map<string, number>();
  const getDepth = (span: EgWalkerEventSpan, visiting: Set<string>): number => {
    const key = eventIdKey(spanEndId(span));
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let maxParent = -1;
    for (const p of span.parents) {
      const parentSpan = bySeqKey.get(eventIdKey(p));
      if (parentSpan && parentSpan !== span) {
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
 * Splits a topologically ordered span list into maximal critical-version
 * windows. Between critical versions, every span before the boundary is a
 * causal ancestor of every span after it, so all transient CRDT/OT state is
 * safely discarded at each boundary.
 */
function partitionCriticalWindows(
  ordered: readonly EgWalkerEventSpan[]
): Array<readonly EgWalkerEventSpan[]> {
  if (ordered.length === 0) return [];
  const indexByEndKey = new Map<string, number>();
  for (let i = 0; i < ordered.length; i += 1) {
    indexByEndKey.set(eventIdKey(spanEndId(ordered[i])), i);
  }

  // Track which earlier spans are still referenced as direct parents by spans >= i.
  const minParentIndexFromSuffix = new Array<number>(ordered.length);
  let suffixMin = ordered.length;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    minParentIndexFromSuffix[i] = suffixMin;
    const span = ordered[i];
    if (span.parents.length === 0) {
      suffixMin = -1;
    } else {
      for (const p of span.parents) {
        const idx = indexByEndKey.get(eventIdKey(p));
        if (idx === undefined) {
          suffixMin = -1;
        } else if (idx < suffixMin) {
          suffixMin = idx;
        }
      }
    }
  }

  const windows: Array<readonly EgWalkerEventSpan[]> = [];
  const activeTips = new Set<number>();
  let windowStart = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const span = ordered[i];
    for (const p of span.parents) {
      const idx = indexByEndKey.get(eventIdKey(p));
      if (idx !== undefined) activeTips.delete(idx);
    }
    activeTips.add(i);

    const isCritical =
      activeTips.size === 1 &&
      activeTips.has(i) &&
      (i === ordered.length - 1 || minParentIndexFromSuffix[i] >= i);
    if (isCritical) {
      windows.push(ordered.slice(windowStart, i + 1));
      windowStart = i + 1;
    }
  }
  if (windowStart < ordered.length) {
    windows.push(ordered.slice(windowStart));
  }
  return windows;
}

function replayPureTextWindow(
  baseDoc: DocumentValue,
  windowSpans: readonly EgWalkerEventSpan[]
): { readonly document: DocumentValue; readonly peakTombstones: number } {
  // Single-span non-divergent fast path: zero transient CRDT allocation.
  if (windowSpans.length === 1) {
    const { steps } = windowSpans[0];
    return {
      document:
        steps.length > 0
          ? applyStepsToValue(baseDoc, steps)
          : cloneDocument(baseDoc),
      peakTombstones: 0,
    };
  }

  const indexByEndKey = new Map<string, number>();
  for (let i = 0; i < windowSpans.length; i += 1) {
    indexByEndKey.set(eventIdKey(spanEndId(windowSpans[i])), i);
  }

  // Precompute causal ancestor sets inside this window in O(W^2) once per window.
  const ancestorOpKeysByIndex: Array<Set<string>> = [];
  for (const span of windowSpans) {
    const opKeys = new Set<string>();
    for (const p of span.parents) {
      const pIdx = indexByEndKey.get(eventIdKey(p));
      if (pIdx === undefined) continue;
      for (const k of ancestorOpKeysByIndex[pIdx]) opKeys.add(k);
      const pSpan = windowSpans[pIdx];
      for (let s = 0; s < pSpan.steps.length; s += 1) {
        opKeys.add(spanOpKey(pSpan, s));
      }
    }
    ancestorOpKeysByIndex.push(opKeys);
  }

  const leaves = new Map<
    string,
    {
      readonly leaf: TransientTextLeaf;
      readonly path: readonly number[];
      readonly root?: string;
    }
  >();
  let doc = cloneDocument(baseDoc);

  for (let idx = 0; idx < windowSpans.length; idx += 1) {
    const span = windowSpans[idx];
    const activeOps = new Set<string>(ancestorOpKeysByIndex[idx]);
    for (let s = 0; s < span.steps.length; s += 1) {
      const step = span.steps[s];
      if (step.kind !== 'spliceText') continue;
      const lKey = leafPathKey(step.root, step.path);
      let entry = leaves.get(lKey);
      if (!entry) {
        const node = getNodeAtDoc(doc, step.path, step.root);
        const initialText = node && isTextNode(node) ? node.text : '';
        entry = {
          leaf: new TransientTextLeaf(initialText),
          path: step.path,
          root: step.root,
        };
        leaves.set(lKey, entry);
      }
      entry.leaf.syncPrepareState(activeOps);
      const opKey = spanOpKey(span, s);
      if (step.removed.length > 0) {
        entry.leaf.applyDelete(opKey, step.offset, step.removed.length);
      }
      if (step.insert.length > 0) {
        entry.leaf.applyInsert(
          opKey,
          span.actor,
          span.startSeq,
          s,
          step.offset,
          step.insert
        );
      }
      activeOps.add(opKey);
    }
  }

  let peakTombstones = 0;
  for (const entry of leaves.values()) {
    peakTombstones += entry.leaf.tombstoneCount;
    const finalText = entry.leaf.readEffectText();
    const existing = getNodeAtDoc(doc, entry.path, entry.root);
    const existingText = existing && isTextNode(existing) ? existing.text : '';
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
  leaves.clear();
  return { document: doc, peakTombstones };
}

function replayMixedOtWindow(
  baseDoc: DocumentValue,
  windowSpans: readonly EgWalkerEventSpan[]
): DocumentValue {
  if (windowSpans.length === 0) return cloneDocument(baseDoc);
  if (windowSpans.length === 1) {
    const { steps } = windowSpans[0];
    return steps.length > 0
      ? applyStepsToValue(baseDoc, steps)
      : cloneDocument(baseDoc);
  }

  const indexByEndKey = new Map<string, number>();
  for (let i = 0; i < windowSpans.length; i += 1) {
    indexByEndKey.set(eventIdKey(spanEndId(windowSpans[i])), i);
  }

  // Compute exact causal ancestor index sets within this window.
  const ancestorsByIdx: Array<Set<number>> = [];
  for (const span of windowSpans) {
    const anc = new Set<number>();
    for (const p of span.parents) {
      const pIdx = indexByEndKey.get(eventIdKey(p));
      if (pIdx === undefined) continue;
      anc.add(pIdx);
      for (const grand of ancestorsByIdx[pIdx]) anc.add(grand);
    }
    ancestorsByIdx.push(anc);
  }

  const spanWinsTie = (aIdx: number, bIdx: number): boolean => {
    const a = windowSpans[aIdx];
    const b = windowSpans[bIdx];
    if (a.actor !== b.actor) return a.actor < b.actor;
    return a.startSeq < b.startSeq;
  };

  // Exact causal-DAG OT rebase by structural induction on downward-closed
  // state sets: every transformStepLists(X, Y) call compares two step lists
  // authored on the exact same intermediate document `doc(prevSet)`.
  const memo = new Map<string, readonly Step[]>();
  const rebaseToSet = (
    spanIdx: number,
    targetIndices: readonly number[]
  ): readonly Step[] => {
    const anc = ancestorsByIdx[spanIdx];
    // Pick the last span in targetIndices that is not an ancestor of spanIdx.
    // Because targetIndices is in topological order, removing the last element
    // preserves downward-closure for both spanIdx and that element.
    let lastConcurrentPos = -1;
    for (let k = targetIndices.length - 1; k >= 0; k -= 1) {
      if (!anc.has(targetIndices[k])) {
        lastConcurrentPos = k;
        break;
      }
    }
    if (lastConcurrentPos === -1) {
      return windowSpans[spanIdx].steps;
    }

    const cacheKey = `${spanIdx}|${targetIndices.join(',')}`;
    const cached = memo.get(cacheKey);
    if (cached !== undefined) return cached;

    const uIdx = targetIndices[lastConcurrentPos];
    const prevSet = targetIndices.filter((_, pos) => pos !== lastConcurrentPos);
    const spanOnPrev = rebaseToSet(spanIdx, prevSet);
    if (spanOnPrev.length === 0) {
      memo.set(cacheKey, []);
      return [];
    }
    const uOnPrev = rebaseToSet(uIdx, prevSet);
    if (uOnPrev.length === 0) {
      memo.set(cacheKey, spanOnPrev);
      return spanOnPrev;
    }

    const transformed = transformStepLists(
      spanOnPrev,
      uOnPrev,
      spanWinsTie(spanIdx, uIdx)
    ).aPrime;
    memo.set(cacheKey, transformed);
    return transformed;
  };

  let doc = cloneDocument(baseDoc);
  const appliedPrefix: number[] = [];
  for (let idx = 0; idx < windowSpans.length; idx += 1) {
    const curSteps = rebaseToSet(idx, appliedPrefix);
    if (curSteps.length > 0) {
      doc = applyStepsToValue(doc, curSteps);
    }
    appliedPrefix.push(idx);
  }
  memo.clear();
  return doc;
}

function diffChildLists(
  fromChildren: readonly Descendant[],
  toChildren: readonly Descendant[],
  parentPath: readonly number[],
  root: string | undefined,
  out: Step[]
): void {
  if (sameValue(fromChildren, toChildren)) return;
  if (fromChildren.length !== toChildren.length) {
    out.push({
      index: 0,
      insert: cloneValue([...toChildren]),
      kind: 'spliceChildren',
      path: [...parentPath],
      removed: cloneValue([...fromChildren]),
      ...(root !== undefined ? { root } : {}),
    });
    return;
  }

  for (let i = 0; i < fromChildren.length; i += 1) {
    const a = fromChildren[i];
    const b = toChildren[i];
    if (sameValue(a, b)) continue;
    const childPath = [...parentPath, i];

    if (isTextNode(a) && isTextNode(b)) {
      if (a.text !== b.text) {
        let prefix = 0;
        const maxPrefix = Math.min(a.text.length, b.text.length);
        while (prefix < maxPrefix && a.text[prefix] === b.text[prefix]) {
          prefix += 1;
        }
        let suffix = 0;
        const maxSuffix = Math.min(
          a.text.length - prefix,
          b.text.length - prefix
        );
        while (
          suffix < maxSuffix &&
          a.text[a.text.length - 1 - suffix] ===
            b.text[b.text.length - 1 - suffix]
        ) {
          suffix += 1;
        }
        out.push({
          insert: b.text.slice(prefix, b.text.length - suffix),
          kind: 'spliceText',
          offset: prefix,
          path: childPath,
          removed: a.text.slice(prefix, a.text.length - suffix),
          ...(root !== undefined ? { root } : {}),
        });
      }
      const aRec = a as Readonly<Record<string, unknown>>;
      const bRec = b as Readonly<Record<string, unknown>>;
      const markKeys = new Set([...Object.keys(aRec), ...Object.keys(bRec)]);
      markKeys.delete('text');
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      let hasMarkDiff = false;
      for (const k of markKeys) {
        if (!sameValue(aRec[k], bRec[k])) {
          prev[k] = Object.hasOwn(aRec, k) ? cloneValue(aRec[k]) : undefined;
          next[k] = Object.hasOwn(bRec, k) ? cloneValue(bRec[k]) : undefined;
          hasMarkDiff = true;
        }
      }
      if (hasMarkDiff) {
        out.push({
          kind: 'setLeafMarks',
          next,
          path: childPath,
          prev,
          ...(root !== undefined ? { root } : {}),
        });
      }
      continue;
    }

    if (isElementNode(a) && isElementNode(b) && a.type === b.type) {
      const aRec = a as Readonly<Record<string, unknown>>;
      const bRec = b as Readonly<Record<string, unknown>>;
      const propKeys = new Set([...Object.keys(aRec), ...Object.keys(bRec)]);
      propKeys.delete('children');
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      let hasPropDiff = false;
      for (const k of propKeys) {
        if (!sameValue(aRec[k], bRec[k])) {
          prev[k] = Object.hasOwn(aRec, k) ? cloneValue(aRec[k]) : undefined;
          next[k] = Object.hasOwn(bRec, k) ? cloneValue(bRec[k]) : undefined;
          hasPropDiff = true;
        }
      }
      if (hasPropDiff) {
        out.push({
          kind: 'setProps',
          next,
          path: childPath,
          prev,
          ...(root !== undefined ? { root } : {}),
        });
      }
      diffChildLists(a.children, b.children, childPath, root, out);
      continue;
    }

    out.push({
      index: i,
      insert: [cloneValue(b)],
      kind: 'spliceChildren',
      path: [...parentPath],
      removed: [cloneValue(a)],
      ...(root !== undefined ? { root } : {}),
    });
  }
}

/**
 * Computes minimal steps transforming `fromDoc` into `toDoc`, preserving
 * fine-grained `spliceText` leaf diffs for concurrent Eg-walker branch merges.
 */
export function diffDocumentsToSteps(
  fromDoc: DocumentValue,
  toDoc: DocumentValue
): Step[] {
  const out: Step[] = [];
  diffChildLists(fromDoc.children, toDoc.children, [], undefined, out);

  const fromRoots = fromDoc.roots ?? {};
  const toRoots = toDoc.roots ?? {};
  const rootNames = new Set([
    ...Object.keys(fromRoots),
    ...Object.keys(toRoots),
  ]);
  for (const rootName of rootNames) {
    const a = Object.hasOwn(fromRoots, rootName)
      ? fromRoots[rootName]
      : undefined;
    const b = Object.hasOwn(toRoots, rootName) ? toRoots[rootName] : undefined;
    if (a === undefined && b !== undefined) {
      out.push({
        kind: 'rootOp',
        next: cloneValue([...b]),
        op: 'create',
        root: rootName,
      });
    } else if (a !== undefined && b === undefined) {
      out.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue([...a]),
        root: rootName,
      });
    } else if (a !== undefined && b !== undefined) {
      diffChildLists(a, b, [], rootName, out);
    }
  }

  const fromRecords = fromDoc.records ?? {};
  const toRecords = toDoc.records ?? {};
  const collections = new Set([
    ...Object.keys(fromRecords),
    ...Object.keys(toRecords),
  ]);
  for (const collection of collections) {
    const aCol = fromRecords[collection] ?? {};
    const bCol = toRecords[collection] ?? {};
    const ids = new Set([...Object.keys(aCol), ...Object.keys(bCol)]);
    for (const id of ids) {
      const prevVal = Object.hasOwn(aCol, id) ? aCol[id] : undefined;
      const nextVal = Object.hasOwn(bCol, id) ? bCol[id] : undefined;
      if (!sameValue(prevVal, nextVal)) {
        out.push({
          collection,
          id,
          kind: 'recordOp',
          next: nextVal !== undefined ? cloneValue(nextVal) : undefined,
          prev: prevVal !== undefined ? cloneValue(prevVal) : undefined,
        });
      }
    }
  }

  const fromMeta = fromDoc.meta ?? {};
  const toMeta = toDoc.meta ?? {};
  const metaKeys = new Set([...Object.keys(fromMeta), ...Object.keys(toMeta)]);
  const metaPrev: Record<string, unknown> = {};
  const metaNext: Record<string, unknown> = {};
  let hasMetaDiff = false;
  for (const k of metaKeys) {
    const pv = Object.hasOwn(fromMeta, k) ? fromMeta[k] : undefined;
    const nv = Object.hasOwn(toMeta, k) ? toMeta[k] : undefined;
    if (!sameValue(pv, nv)) {
      metaPrev[k] = pv !== undefined ? cloneValue(pv) : undefined;
      metaNext[k] = nv !== undefined ? cloneValue(nv) : undefined;
      hasMetaDiff = true;
    }
  }
  if (hasMetaDiff) {
    out.push({ kind: 'setMeta', next: metaNext, prev: metaPrev });
  }

  return out;
}

/**
 * Replays a causal event DAG from `baseDocument` using Eg-walker's transient
 * CRDT/OT workspace partitioned at critical versions, returning the converged
 * `DocumentValue` and discarding all temporary state before returning.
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

  const normalized = normalizeSpansForReplay(spans);
  const ordered = topologicalOrderSpans(normalized);
  const windows = partitionCriticalWindows(ordered);

  let doc = cloneDocument(baseDocument);
  let peakTransientTombstones = 0;

  for (const windowSpans of windows) {
    if (windowSpans.every(isPureTextSpliceSpan)) {
      const res = replayPureTextWindow(doc, windowSpans);
      doc = res.document;
      if (res.peakTombstones > peakTransientTombstones) {
        peakTransientTombstones = res.peakTombstones;
      }
    } else {
      doc = replayMixedOtWindow(doc, windowSpans);
    }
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
  private criticalDocument: DocumentValue;
  private criticalFrontiers: EgWalkerEventId[] = [];
  private criticalSpanIndex = 0;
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
  private transientStateAllocated = false;
  private transientTombstones = 0;
  private readonly verifier?: EgWalkerVerifier;

  constructor(options: EgWalkerBranchOptions) {
    this.actorId = options.actorId;
    this.baseAnchor = options.baseAnchor ?? { revision: 0 };
    this.baseDocument = cloneDocument(options.baseDocument);
    this.criticalDocument = cloneDocument(options.baseDocument);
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
    session.replayCurrentSpans();
    session.criticalFrontiers = cloneValue([...serialized.criticalFrontiers]);
    if (session.frontiers.length <= 1) {
      session.criticalDocument = cloneDocument(session.currentDocument);
      session.criticalSpanIndex = session.spans.length;
    }
    return session;
  }

  private evictStaleProvenanceRemaps(): number {
    const activeKey = canonicalFrontierKey(this.frontiers);
    let evicted = 0;
    for (const [id, entry] of [...this.provenanceRemaps.entries()]) {
      if (entry.createdAtFrontier !== activeKey) {
        this.provenanceRemaps.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  private replayCurrentSpans(canUseCriticalSuffix = false): void {
    this.transientStateAllocated = true;
    try {
      const startDoc = canUseCriticalSuffix
        ? this.criticalDocument
        : this.baseDocument;
      const replaySpans = canUseCriticalSuffix
        ? this.spans.slice(this.criticalSpanIndex)
        : this.spans;
      const replayed = replayEgWalkerDag(startDoc, replaySpans);
      this.currentDocument = replayed.document;
      this.frontiers = canUseCriticalSuffix
        ? [...computeFrontiers(normalizeSpansForReplay(this.spans))]
        : [...replayed.frontiers];
      this.transientTombstones = 0;
    } finally {
      this.transientStateAllocated = false;
      this.transientTombstones = 0;
    }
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

  /** Returns live steady-state memory stats (0 steady-state tombstones outside replay). */
  getMemoryStats(): EgWalkerMemoryStats {
    return {
      coalescedOps: this.totalCoalescedOps,
      criticalVersionCount: this.criticalVersionCount,
      provenanceRemaps: this.provenanceRemaps.size,
      spanCount: this.spans.length,
      transientStateAllocated: this.transientStateAllocated,
      transientTombstones: this.transientTombstones,
    };
  }

  /** Appends local steps with lossless run-length span coalescing and zero CRDT tombstones. */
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
      const prevStep =
        lastSpan.steps.length === 1 ? lastSpan.steps[0] : undefined;
      const nextStep = filtered.length === 1 ? filtered[0] : undefined;
      const isContiguousTextInsert =
        prevStep?.kind === 'spliceText' &&
        nextStep?.kind === 'spliceText' &&
        prevStep.removed.length === 0 &&
        nextStep.removed.length === 0 &&
        prevStep.root === nextStep.root &&
        prevStep.path.length === nextStep.path.length &&
        prevStep.path.every((v, idx) => v === nextStep.path[idx]) &&
        nextStep.offset === prevStep.offset + prevStep.insert.length &&
        (lastSpan.opMeta === undefined || lastSpan.opMeta.kind === 'text-run');

      if (isContiguousTextInsert && prevStep && nextStep) {
        const prevLengths =
          lastSpan.opMeta?.kind === 'text-run'
            ? lastSpan.opMeta.charLengths
            : [prevStep.insert.length];
        const updated: EgWalkerEventSpan = {
          ...lastSpan,
          opMeta: {
            charLengths: [...prevLengths, nextStep.insert.length],
            kind: 'text-run',
          },
          spanLength: lastSpan.spanLength + 1,
          steps: [
            {
              ...prevStep,
              insert: prevStep.insert + nextStep.insert,
            },
          ],
          timestamp,
        };
        this.spans[this.spans.length - 1] = updated;
        this.nextSeq += 1;
        this.totalCoalescedOps += 1;
        this.frontiers = [spanEndId(updated)];
        this.criticalFrontiers = [...this.frontiers];
        this.criticalDocument = cloneDocument(this.currentDocument);
        this.criticalSpanIndex = this.spans.length;
        return cloneValue(updated);
      }

      if (lastSpan.opMeta?.kind !== 'text-run') {
        const prevCounts =
          lastSpan.opMeta?.kind === 'step-runs'
            ? lastSpan.opMeta.stepCounts
            : [lastSpan.steps.length];
        const updated: EgWalkerEventSpan = {
          ...lastSpan,
          opMeta: {
            kind: 'step-runs',
            stepCounts: [...prevCounts, filtered.length],
          },
          spanLength: lastSpan.spanLength + 1,
          steps: [...lastSpan.steps, ...cloneValue([...filtered])],
          timestamp,
        };
        this.spans[this.spans.length - 1] = updated;
        this.nextSeq += 1;
        this.totalCoalescedOps += 1;
        this.frontiers = [spanEndId(updated)];
        this.criticalFrontiers = [...this.frontiers];
        this.criticalDocument = cloneDocument(this.currentDocument);
        this.criticalSpanIndex = this.spans.length;
        return cloneValue(updated);
      }
    }

    const wasDivergent = this.frontiers.length > 1;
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
    this.criticalFrontiers = [...this.frontiers];
    this.criticalDocument = cloneDocument(this.currentDocument);
    this.criticalSpanIndex = this.spans.length;
    this.criticalVersionCount += 1;
    if (wasDivergent) {
      this.evictStaleProvenanceRemaps();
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
    const wasDivergent = this.frontiers.length > 1;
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
    this.criticalDocument = cloneDocument(this.currentDocument);
    this.criticalSpanIndex = this.spans.length;
    this.criticalVersionCount += 1;
    if (wasDivergent) {
      this.evictStaleProvenanceRemaps();
    }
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
   * transient CRDT/OT replay, discarding temporary merge state once merged and
   * advancing critical checkpoints when the DAG unifies to a single frontier.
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

    const criticalTipKeys = new Set(this.criticalFrontiers.map(eventIdKey));
    const incomingSeqKeys = new Set<string>();
    for (const incoming of remote.spans) {
      const end = spanEndSeq(incoming);
      for (let seq = incoming.startSeq; seq <= end; seq += 1) {
        incomingSeqKeys.add(`${incoming.actor}:${seq}`);
      }
    }
    let canUseCriticalSuffix =
      this.criticalSpanIndex > 0 && this.criticalFrontiers.length === 1;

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
        if (incoming.spanLength > this.spans[existingIdx].spanLength) {
          this.totalCoalescedOps +=
            incoming.spanLength - this.spans[existingIdx].spanLength;
          this.spans[existingIdx] = cloneValue(incoming);
          mergedSpanCount += 1;
          if (existingIdx < this.criticalSpanIndex) {
            canUseCriticalSuffix = false;
          }
        }
        continue;
      }
      if (canUseCriticalSuffix) {
        if (incoming.parents.length === 0) {
          canUseCriticalSuffix = false;
        } else {
          for (const p of incoming.parents) {
            const pKey = eventIdKey(p);
            if (!criticalTipKeys.has(pKey) && !incomingSeqKeys.has(pKey)) {
              canUseCriticalSuffix = false;
              break;
            }
          }
        }
      }
      const cloned = cloneValue(incoming);
      existingByStart.set(key, this.spans.length);
      this.spans.push(cloned);
      this.totalCoalescedOps += cloned.spanLength;
      mergedSpanCount += 1;
    }

    if (mergedSpanCount > 0) {
      this.replayCurrentSpans(canUseCriticalSuffix);
    }

    const criticalVersionReached = this.frontiers.length <= 1;
    if (criticalVersionReached && mergedSpanCount > 0) {
      this.criticalFrontiers = [...this.frontiers];
      this.criticalDocument = cloneDocument(this.currentDocument);
      this.criticalSpanIndex = this.spans.length;
      this.criticalVersionCount += 1;
      this.evictStaleProvenanceRemaps();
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
