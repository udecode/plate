import {
  cloneDocument,
  cloneValue,
  pathEquals,
  sameValue,
} from '../../core/clone';
import type { Editor } from '../../core/editor-types';
import { transformStepLists } from '../../core/ot';
import { buildDocumentDiffSteps } from '../../core/ot/diff';
import { SyncApiPort } from '../../core/ports';
import { applyStep } from '../../core/steps';
import type { DocumentValue, Step } from '../../core/types';
import type { SyncControllerApi } from '../client-types';
import { encodeInjectiveFields } from '../e2ee/utf8';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from '../wire';

const applySeq = (
  doc: DocumentValue,
  steps: readonly Step[]
): DocumentValue => {
  let cur = doc;
  for (const s of steps) cur = applyStep(cur, s);
  return cur;
};

const extractDroppedText = (steps: readonly Step[]): string => {
  const parts: string[] = [];
  for (const s of steps) {
    if (s.kind === 'spliceText' && s.insert) parts.push(s.insert);
  }
  return parts.join('');
};

/** Globally unique causal event identifier pairing an actor ID with a monotonic sequence number. */
export interface BranchEventId {
  readonly actor: string;
  readonly seq: number;
}

/** Anchor linking an offline event DAG to an online server revision or E2EE key epoch. */
export interface BranchBaseAnchor {
  readonly docHash?: string;
  readonly epochId?: string;
  readonly revision: number;
}

/** Internal run-boundary metadata allowing lossless splitting of coalesced spans at interior seqs. */
export type BranchSpanOpMeta =
  | Readonly<{
      readonly charLengths: readonly number[];
      readonly kind: 'text-run';
    }>
  | Readonly<{
      readonly kind: 'step-runs';
      readonly stepCounts: readonly number[];
    }>;

/** Run-length coalesced causal event span in an offline branch event graph. */
export interface BranchEventSpan {
  readonly actor: string;
  readonly baseAnchor?: BranchBaseAnchor;
  readonly opMeta?: BranchSpanOpMeta;
  readonly parents: readonly BranchEventId[];
  readonly signature?: string;
  readonly signerPublicKey?: string;
  readonly spanLength: number;
  readonly startSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
}

/** Optional Ed25519 (or custom) signing hook attesting branch DAG event spans. */
export interface BranchSigner {
  readonly publicKey: string;
  readonly sign: (payload: Uint8Array<ArrayBuffer>) => Promise<string> | string;
}

/** Optional Ed25519 (or custom) verifier hook checking attested branch DAG spans. */
export interface BranchVerifier {
  readonly verify: (
    publicKey: string,
    signature: string,
    payload: Uint8Array<ArrayBuffer>
  ) => Promise<boolean> | boolean;
}

/** Tracked undo provenance remap entry eligible for early GC at critical versions. */
export interface BranchUndoProvenanceRemap {
  readonly createdAtFrontier: string;
  readonly id: string;
  readonly remappedSteps: readonly Step[];
}

/** Live steady-state memory statistics for an offline branch session. */
export interface BranchMemoryStats {
  readonly coalescedOps: number;
  readonly criticalVersionCount: number;
  readonly provenanceRemaps: number;
  readonly spanCount: number;
  readonly transientStateAllocated: boolean;
  readonly transientTombstones: number;
}

/** Serializable causal event DAG for offline persistence and peer exchange. */
export interface SerializedBranchDag {
  readonly baseAnchor: BranchBaseAnchor;
  readonly baseDocument: DocumentValue;
  readonly criticalFrontiers: readonly BranchEventId[];
  readonly frontiers: readonly BranchEventId[];
  readonly spans: readonly BranchEventSpan[];
  readonly version: 1;
}

/** Outcome returned after merging an offline or E2EE branch via OT DAG replay. */
export interface BranchMergeResult {
  readonly criticalVersionReached: boolean;
  readonly document: DocumentValue;
  readonly droppedLocalSteps?: readonly Step[];
  readonly frontiers: readonly BranchEventId[];
  readonly mergedSpanCount: number;
  readonly stats: BranchMemoryStats;
}

/** Options for merging an incoming serialized branch DAG. */
export interface BranchMergeOptions {
  readonly requireSignatures?: boolean;
  readonly verifier?: BranchVerifier;
}

/** Options for creating an `OfflineBranchSession`. */
export interface BranchSessionOptions {
  readonly actorId: string;
  readonly baseAnchor?: BranchBaseAnchor;
  readonly baseDocument: DocumentValue;
  readonly signer?: BranchSigner;
  readonly verifier?: BranchVerifier;
}

const DOMAIN_BRANCH_SPAN = 'branch-dag-span-v1';

const eventIdKey = (id: BranchEventId): string => `${id.actor}:${id.seq}`;
const spanEndSeq = (s: BranchEventSpan): number =>
  s.startSeq + s.spanLength - 1;
const spanEndId = (s: BranchEventSpan): BranchEventId => ({
  actor: s.actor,
  seq: spanEndSeq(s),
});
const compareEventIds = (a: BranchEventId, b: BranchEventId): number =>
  a.actor !== b.actor ? (a.actor < b.actor ? -1 : 1) : a.seq - b.seq;
const canonicalFrontierKey = (frontiers: readonly BranchEventId[]): string =>
  [...frontiers].sort(compareEventIds).map(eventIdKey).join(',');

function buildBranchSpanPayload(
  span: Omit<BranchEventSpan, 'signature' | 'signerPublicKey'>
): Uint8Array<ArrayBuffer> {
  return encodeInjectiveFields([
    DOMAIN_BRANCH_SPAN,
    span.actor,
    String(span.startSeq),
    String(span.spanLength),
    canonicalFrontierKey(span.parents),
    span.baseAnchor ? JSON.stringify(span.baseAnchor) : '',
    JSON.stringify(span.steps),
    String(span.timestamp),
  ]);
}

async function signBranchSpan(
  span: BranchEventSpan,
  signer: BranchSigner
): Promise<BranchEventSpan> {
  return {
    ...span,
    signature: await signer.sign(buildBranchSpanPayload(span)),
    signerPublicKey: signer.publicKey,
  };
}

async function verifyBranchSpan(
  span: BranchEventSpan,
  verifier?: BranchVerifier
): Promise<boolean> {
  if (!span.signature || !span.signerPublicKey || !verifier) return false;
  return verifier.verify(
    span.signerPublicKey,
    span.signature,
    buildBranchSpanPayload(span)
  );
}

function splitSpanAtSeq(
  span: BranchEventSpan,
  splitSeq: number
): [BranchEventSpan, BranchEventSpan] {
  const leftLen = splitSeq - span.startSeq + 1;
  const rightLen = span.spanLength - leftLen;
  const base = {
    actor: span.actor,
    baseAnchor: span.baseAnchor,
    timestamp: span.timestamp,
  };
  const pair = (
    leftSteps: readonly Step[],
    rightSteps: readonly Step[],
    leftMeta?: BranchSpanOpMeta,
    rightMeta?: BranchSpanOpMeta
  ): [BranchEventSpan, BranchEventSpan] => [
    {
      ...base,
      ...(leftMeta ? { opMeta: leftMeta } : {}),
      parents: span.parents,
      spanLength: leftLen,
      startSeq: span.startSeq,
      steps: leftSteps,
    },
    {
      ...base,
      ...(rightMeta ? { opMeta: rightMeta } : {}),
      parents: [{ actor: span.actor, seq: splitSeq }],
      spanLength: rightLen,
      startSeq: splitSeq + 1,
      steps: rightSteps,
    },
  ];
  if (
    span.opMeta?.kind === 'text-run' &&
    span.steps.length === 1 &&
    span.steps[0].kind === 'spliceText'
  ) {
    const step = span.steps[0];
    let leftChars = 0;
    for (let i = 0; i < leftLen; i += 1) {
      leftChars += span.opMeta.charLengths[i];
    }
    return pair(
      [{ ...step, insert: step.insert.slice(0, leftChars) }],
      [
        {
          ...step,
          insert: step.insert.slice(leftChars),
          offset: step.offset + leftChars,
        },
      ],
      {
        charLengths: span.opMeta.charLengths.slice(0, leftLen),
        kind: 'text-run',
      },
      { charLengths: span.opMeta.charLengths.slice(leftLen), kind: 'text-run' }
    );
  }
  if (span.opMeta?.kind === 'step-runs') {
    let leftCount = 0;
    for (let i = 0; i < leftLen; i += 1) leftCount += span.opMeta.stepCounts[i];
    return pair(
      span.steps.slice(0, leftCount),
      span.steps.slice(leftCount),
      {
        kind: 'step-runs',
        stepCounts: span.opMeta.stepCounts.slice(0, leftLen),
      },
      { kind: 'step-runs', stepCounts: span.opMeta.stepCounts.slice(leftLen) }
    );
  }
  const idx =
    span.steps.length === span.spanLength ? leftLen : span.steps.length;
  return pair(span.steps.slice(0, idx), span.steps.slice(idx));
}

function normalizeSpansForReplay(
  spans: readonly BranchEventSpan[]
): BranchEventSpan[] {
  const byStart = new Map<string, BranchEventSpan>();
  for (const s of spans) {
    const key = `${s.actor}:${s.startSeq}`;
    const prev = byStart.get(key);
    if (!prev || s.spanLength > prev.spanLength) byStart.set(key, s);
  }
  const unique = [...byStart.values()];
  const deduped = unique.filter(
    (s) =>
      !unique.some(
        (o) =>
          o !== s &&
          o.actor === s.actor &&
          o.startSeq <= s.startSeq &&
          spanEndSeq(o) >= spanEndSeq(s)
      )
  );
  const splits = new Map<string, Set<number>>();
  for (const s of deduped) {
    for (const p of s.parents) {
      let set = splits.get(p.actor);
      if (!set) splits.set(p.actor, (set = new Set()));
      set.add(p.seq);
    }
  }
  const out: BranchEventSpan[] = [];
  for (const s of deduped) {
    const pts = splits.get(s.actor);
    if (!pts || s.spanLength <= 1) {
      out.push(s);
      continue;
    }
    const end = spanEndSeq(s);
    const cuts = [...pts]
      .filter((seq) => seq >= s.startSeq && seq < end)
      .sort((a, b) => a - b);
    let cur = s;
    for (const cut of cuts) {
      const [l, r] = splitSpanAtSeq(cur, cut);
      out.push(l);
      cur = r;
    }
    out.push(cur);
  }
  return out;
}

function topologicalOrderSpans(
  spans: readonly BranchEventSpan[]
): BranchEventSpan[] {
  const bySeq = new Map<string, BranchEventSpan>();
  for (const s of spans) {
    for (let seq = s.startSeq; seq <= spanEndSeq(s); seq += 1) {
      bySeq.set(`${s.actor}:${seq}`, s);
    }
  }
  const depth = new Map<BranchEventSpan, number>();
  const vis = new Set<BranchEventSpan>();
  const getDepth = (s: BranchEventSpan): number => {
    const hit = depth.get(s);
    if (hit !== undefined) return hit;
    if (vis.has(s)) return 0;
    vis.add(s);
    let maxP = -1;
    for (const p of s.parents) {
      const ps = bySeq.get(eventIdKey(p));
      if (ps && ps !== s) maxP = Math.max(maxP, getDepth(ps));
    }
    vis.delete(s);
    depth.set(s, maxP + 1);
    return maxP + 1;
  };
  return [...spans].sort(
    (a, b) =>
      getDepth(a) - getDepth(b) ||
      (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : a.startSeq - b.startSeq)
  );
}

function computeFrontiers(spans: readonly BranchEventSpan[]): BranchEventId[] {
  const referenced = new Set<string>();
  for (const s of spans) {
    for (const p of s.parents) referenced.add(eventIdKey(p));
  }
  return spans
    .map(spanEndId)
    .filter((tip) => !referenced.has(eventIdKey(tip)))
    .sort(compareEventIds);
}

function isStrictlyLinear(ordered: readonly BranchEventSpan[]): boolean {
  if (ordered.length === 0) return true;
  if (ordered[0].parents.length > 0) return false;
  for (let i = 1; i < ordered.length; i += 1) {
    const p = ordered[i].parents;
    if (p.length !== 1) return false;
    const prevEnd = spanEndId(ordered[i - 1]);
    if (p[0].actor !== prevEnd.actor || p[0].seq !== prevEnd.seq) return false;
  }
  return true;
}

function replayViaStepOt(
  baseDoc: DocumentValue,
  ordered: readonly BranchEventSpan[],
  trackDroppedForActor?: string
): { readonly document: DocumentValue; readonly droppedLocalSteps: Step[] } {
  if (isStrictlyLinear(ordered)) {
    const allSteps: Step[] = [];
    for (const s of ordered) allSteps.push(...s.steps);
    return {
      document: allSteps.length
        ? applySeq(baseDoc, allSteps)
        : cloneDocument(baseDoc),
      droppedLocalSteps: [],
    };
  }
  const idxByKey = new Map(
    ordered.map((s, i) => [eventIdKey(spanEndId(s)), i])
  );
  const ancByIdx: Array<Set<number>> = [];
  for (const s of ordered) {
    const anc = new Set<number>();
    for (const p of s.parents) {
      const pi = idxByKey.get(eventIdKey(p));
      if (pi === undefined) continue;
      anc.add(pi);
      for (const g of ancByIdx[pi]) anc.add(g);
    }
    ancByIdx.push(anc);
  }
  const memo = new Map<string, readonly Step[]>();
  const rebase = (i: number, target: readonly number[]): readonly Step[] => {
    const anc = ancByIdx[i];
    let pos = -1;
    for (let k = target.length - 1; k >= 0; k -= 1) {
      if (!anc.has(target[k])) {
        pos = k;
        break;
      }
    }
    if (pos === -1) return ordered[i].steps;
    const key = `${i}|${target.join(',')}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const u = target[pos];
    const prev = target.filter((_, idx) => idx !== pos);
    const sPrev = rebase(i, prev);
    const uPrev = sPrev.length ? rebase(u, prev) : [];
    const a = ordered[i];
    const b = ordered[u];
    const out = !sPrev.length
      ? []
      : !uPrev.length
        ? sPrev
        : transformStepLists(
            sPrev,
            uPrev,
            a.actor !== b.actor ? a.actor < b.actor : a.startSeq < b.startSeq
          ).aPrime;
    memo.set(key, out);
    return out;
  };
  let doc = cloneDocument(baseDoc);
  const applied: number[] = [];
  const appliedStepsByIdx: Array<readonly Step[]> = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const steps = rebase(i, applied);
    appliedStepsByIdx.push(steps);
    if (steps.length > 0) doc = applySeq(doc, steps);
    applied.push(i);
  }
  const droppedLocalSteps: Step[] = [];
  if (trackDroppedForActor !== undefined) {
    for (let i = 0; i < ordered.length; i += 1) {
      const span = ordered[i];
      if (span.actor !== trackDroppedForActor || span.steps.length === 0) {
        continue;
      }
      // Check against all concurrent remote spans regardless of tie-break order.
      const concurrentRemote: number[] = [];
      for (let k = 0; k < ordered.length; k += 1) {
        if (
          k !== i &&
          ordered[k].actor !== trackDroppedForActor &&
          !ancByIdx[i].has(k) &&
          !ancByIdx[k].has(i)
        ) {
          concurrentRemote.push(k);
        }
      }
      if (concurrentRemote.length === 0) continue;
      if (appliedStepsByIdx[i].length === 0) {
        droppedLocalSteps.push(...cloneValue([...span.steps]));
        continue;
      }
      const remoteSteps: Step[] = [];
      for (const k of concurrentRemote) {
        remoteSteps.push(
          ...rebase(
            k,
            applied.filter((idx) => idx < k && idx !== i)
          )
        );
      }
      let remDelta: readonly Step[] = remoteSteps;
      for (const s of span.steps) {
        const { aPrime, bPrime } = transformStepLists([s], remDelta, false);
        remDelta = bPrime;
        if (aPrime.length === 0) droppedLocalSteps.push(cloneValue(s));
      }
    }
  }
  return { document: doc, droppedLocalSteps };
}

/** Replays a causal event DAG from `baseDocument` using downward-closed OT induction. */
export function replayBranchDag(
  baseDocument: DocumentValue,
  spans: readonly BranchEventSpan[],
  trackDroppedForActor?: string
): {
  readonly document: DocumentValue;
  readonly droppedLocalSteps: readonly Step[];
  readonly frontiers: readonly BranchEventId[];
  readonly peakTransientTombstones: number;
} {
  if (spans.length === 0) {
    return {
      document: cloneDocument(baseDocument),
      droppedLocalSteps: [],
      frontiers: [],
      peakTransientTombstones: 0,
    };
  }
  const ordered = topologicalOrderSpans(normalizeSpansForReplay(spans));
  const replayed = replayViaStepOt(baseDocument, ordered, trackDroppedForActor);
  return {
    document: replayed.document,
    droppedLocalSteps: replayed.droppedLocalSteps,
    frontiers: computeFrontiers(ordered),
    peakTransientTombstones: 0,
  };
}

/**
 * Offline/E2EE branch session maintaining zero tombstones in steady state,
 * run-length coalesced event spans, critical-version checkpoints, early GC of
 * unused undo provenance remaps, and optional Ed25519 attestation.
 */
export class OfflineBranchSession {
  private readonly actorId: string;
  private readonly baseAnchor: BranchBaseAnchor;
  private readonly baseDocument: DocumentValue;
  private criticalDocument: DocumentValue;
  private criticalFrontiers: BranchEventId[] = [];
  private criticalSpanIndex = 0;
  private criticalVersionCount = 1;
  private currentDocument: DocumentValue;
  private frontiers: BranchEventId[] = [];
  private lastDroppedLocalSteps: readonly Step[] = [];
  private nextSeq = 1;
  private readonly provenanceRemaps = new Map<
    string,
    BranchUndoProvenanceRemap
  >();
  private readonly signer?: BranchSigner;
  private readonly spans: BranchEventSpan[] = [];
  private totalCoalescedOps = 0;
  private readonly verifier?: BranchVerifier;

  constructor(options: BranchSessionOptions) {
    this.actorId = options.actorId;
    this.baseAnchor = options.baseAnchor ?? { revision: 0 };
    this.baseDocument = cloneDocument(options.baseDocument);
    this.criticalDocument = cloneDocument(options.baseDocument);
    this.currentDocument = cloneDocument(options.baseDocument);
    this.signer = options.signer;
    this.verifier = options.verifier;
  }

  static fromSerialized(
    serialized: SerializedBranchDag,
    options: Readonly<{
      readonly actorId: string;
      readonly signer?: BranchSigner;
      readonly verifier?: BranchVerifier;
    }>
  ): OfflineBranchSession {
    const session = new OfflineBranchSession({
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
        session.nextSeq = Math.max(session.nextSeq, spanEndSeq(cloned) + 1);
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

  private evictStaleProvenanceRemaps(): void {
    const activeKey = canonicalFrontierKey(this.frontiers);
    for (const [id, entry] of [...this.provenanceRemaps.entries()]) {
      if (entry.createdAtFrontier !== activeKey) {
        this.provenanceRemaps.delete(id);
      }
    }
  }

  private advanceAfterSpan(span: BranchEventSpan, bumpCritical: boolean): void {
    const wasDivergent = this.frontiers.length > 1;
    this.nextSeq += 1;
    this.totalCoalescedOps += 1;
    this.frontiers = [spanEndId(span)];
    this.criticalFrontiers = [...this.frontiers];
    this.criticalDocument = cloneDocument(this.currentDocument);
    this.criticalSpanIndex = this.spans.length;
    if (bumpCritical) {
      this.criticalVersionCount += 1;
      if (wasDivergent) this.evictStaleProvenanceRemaps();
    }
  }

  private replayCurrentSpans(canUseCriticalSuffix = false): void {
    const replayed = replayBranchDag(
      canUseCriticalSuffix ? this.criticalDocument : this.baseDocument,
      canUseCriticalSuffix
        ? this.spans.slice(this.criticalSpanIndex)
        : this.spans,
      this.actorId
    );
    this.currentDocument = replayed.document;
    this.lastDroppedLocalSteps = replayed.droppedLocalSteps;
    this.frontiers = canUseCriticalSuffix
      ? [...computeFrontiers(normalizeSpansForReplay(this.spans))]
      : [...replayed.frontiers];
  }

  getDocument = (): DocumentValue => cloneDocument(this.currentDocument);
  getFrontiers = (): readonly BranchEventId[] => cloneValue(this.frontiers);
  getBaseAnchor = (): BranchBaseAnchor => cloneValue(this.baseAnchor);

  getMemoryStats(): BranchMemoryStats {
    return {
      coalescedOps: this.totalCoalescedOps,
      criticalVersionCount: this.criticalVersionCount,
      provenanceRemaps: this.provenanceRemaps.size,
      spanCount: this.spans.length,
      transientStateAllocated: false,
      transientTombstones: 0,
    };
  }

  private createRawSpan(
    steps: readonly Step[],
    timestamp: number
  ): BranchEventSpan {
    return {
      actor: this.actorId,
      baseAnchor: this.baseAnchor,
      parents: cloneValue(this.frontiers),
      spanLength: 1,
      startSeq: this.nextSeq,
      steps: cloneValue([...steps]),
      timestamp,
    };
  }

  appendLocal(steps: readonly Step[], timestamp = Date.now()): BranchEventSpan {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applySeq(this.currentDocument, filtered);
    }
    const last = this.spans.at(-1);
    if (
      !this.signer &&
      last &&
      last.actor === this.actorId &&
      this.frontiers.length === 1 &&
      eventIdKey(this.frontiers[0]) === eventIdKey(spanEndId(last)) &&
      spanEndSeq(last) + 1 === this.nextSeq
    ) {
      const prevStep = last.steps.length === 1 ? last.steps[0] : undefined;
      const nextStep = filtered.length === 1 ? filtered[0] : undefined;
      if (
        prevStep?.kind === 'spliceText' &&
        nextStep?.kind === 'spliceText' &&
        !prevStep.removed.length &&
        !nextStep.removed.length &&
        prevStep.root === nextStep.root &&
        pathEquals(prevStep.path, nextStep.path) &&
        nextStep.offset === prevStep.offset + prevStep.insert.length &&
        (!last.opMeta || last.opMeta.kind === 'text-run')
      ) {
        const updated: BranchEventSpan = {
          ...last,
          opMeta: {
            charLengths: [
              ...(last.opMeta?.kind === 'text-run'
                ? last.opMeta.charLengths
                : [prevStep.insert.length]),
              nextStep.insert.length,
            ],
            kind: 'text-run',
          },
          spanLength: last.spanLength + 1,
          steps: [{ ...prevStep, insert: prevStep.insert + nextStep.insert }],
          timestamp,
        };
        this.spans[this.spans.length - 1] = updated;
        this.advanceAfterSpan(updated, false);
        return cloneValue(updated);
      }
      if (last.opMeta?.kind !== 'text-run') {
        const updated: BranchEventSpan = {
          ...last,
          opMeta: {
            kind: 'step-runs',
            stepCounts: [
              ...(last.opMeta?.kind === 'step-runs'
                ? last.opMeta.stepCounts
                : [last.steps.length]),
              filtered.length,
            ],
          },
          spanLength: last.spanLength + 1,
          steps: [...last.steps, ...cloneValue([...filtered])],
          timestamp,
        };
        this.spans[this.spans.length - 1] = updated;
        this.advanceAfterSpan(updated, false);
        return cloneValue(updated);
      }
    }
    const span = this.createRawSpan(filtered, timestamp);
    this.spans.push(span);
    this.advanceAfterSpan(span, true);
    return cloneValue(span);
  }

  async appendLocalSigned(
    steps: readonly Step[],
    signer: BranchSigner | undefined = this.signer,
    timestamp = Date.now()
  ): Promise<BranchEventSpan> {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applySeq(this.currentDocument, filtered);
    }
    const raw = this.createRawSpan(filtered, timestamp);
    const signed = signer ? await signBranchSpan(raw, signer) : raw;
    this.spans.push(signed);
    this.advanceAfterSpan(signed, true);
    return cloneValue(signed);
  }

  recordUndoProvenanceRemap(id: string, remappedSteps: readonly Step[]): void {
    this.provenanceRemaps.set(id, {
      createdAtFrontier: canonicalFrontierKey(this.frontiers),
      id,
      remappedSteps: cloneValue([...remappedSteps]),
    });
  }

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

  serialize(): SerializedBranchDag {
    return {
      baseAnchor: cloneValue(this.baseAnchor),
      baseDocument: cloneDocument(this.baseDocument),
      criticalFrontiers: cloneValue(this.criticalFrontiers),
      frontiers: cloneValue(this.frontiers),
      spans: cloneValue(this.spans),
      version: 1,
    };
  }

  async mergeBranch(
    remote: SerializedBranchDag,
    options?: BranchMergeOptions
  ): Promise<BranchMergeResult> {
    const verifier = options?.verifier ?? this.verifier;
    const requireSignatures = options?.requireSignatures ?? false;
    const existingByStart = new Map(
      this.spans.map((s, i) => [`${s.actor}:${s.startSeq}`, i])
    );
    const criticalTipKeys = new Set(this.criticalFrontiers.map(eventIdKey));
    const incomingSeqKeys = new Set<string>();
    for (const inc of remote.spans) {
      for (let seq = inc.startSeq; seq <= spanEndSeq(inc); seq += 1) {
        incomingSeqKeys.add(`${inc.actor}:${seq}`);
      }
    }
    let canUseCriticalSuffix =
      this.criticalSpanIndex > 0 && this.criticalFrontiers.length === 1;
    let mergedSpanCount = 0;

    for (const inc of remote.spans) {
      if (
        (requireSignatures || (verifier && inc.signature)) &&
        !(await verifyBranchSpan(inc, verifier))
      ) {
        throw new Error(
          `Branch DAG span signature verification failed for ${inc.actor}:${inc.startSeq}`
        );
      }
      const key = `${inc.actor}:${inc.startSeq}`;
      const existingIdx = existingByStart.get(key);
      if (existingIdx !== undefined) {
        if (inc.spanLength > this.spans[existingIdx].spanLength) {
          this.totalCoalescedOps +=
            inc.spanLength - this.spans[existingIdx].spanLength;
          this.spans[existingIdx] = cloneValue(inc);
          mergedSpanCount += 1;
          if (existingIdx < this.criticalSpanIndex) {
            canUseCriticalSuffix = false;
          }
        }
        continue;
      }
      if (
        canUseCriticalSuffix &&
        (inc.parents.length === 0 ||
          inc.parents.some((p) => {
            const pk = eventIdKey(p);
            return !criticalTipKeys.has(pk) && !incomingSeqKeys.has(pk);
          }))
      ) {
        canUseCriticalSuffix = false;
      }
      const cloned = cloneValue(inc);
      existingByStart.set(key, this.spans.length);
      this.spans.push(cloned);
      this.totalCoalescedOps += cloned.spanLength;
      mergedSpanCount += 1;
    }

    if (mergedSpanCount > 0) this.replayCurrentSpans(canUseCriticalSuffix);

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
      ...(this.lastDroppedLocalSteps.length > 0
        ? { droppedLocalSteps: cloneValue([...this.lastDroppedLocalSteps]) }
        : {}),
      frontiers: cloneValue(this.frontiers),
      mergedSpanCount,
      stats: this.getMemoryStats(),
    };
  }
}

export function replayLocalSyncIntoBranch(
  session: OfflineBranchSession,
  committedLog: readonly WireEnvelopeV4[],
  pendingOutbound: readonly WireEnvelopeV4[],
  baseRevision: number,
  targetDoc: DocumentValue
): void {
  const pendingKeys = new Set(
    pendingOutbound.map((e) => `${e.actorId}:${e.clientSeq}`)
  );
  const committedAfterAnchor = committedLog
    .filter(
      (env) =>
        (env.revision ?? 0) > baseRevision &&
        !pendingKeys.has(`${env.actorId}:${env.clientSeq}`)
    )
    .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
  for (const env of [...committedAfterAnchor, ...pendingOutbound]) {
    if (!isEncryptedEnvelope(env) && env.steps && env.steps.length > 0) {
      session.appendLocal(env.steps, env.timestamp);
    }
  }
  const replayedLocal = session.getDocument();
  if (!sameValue(replayedLocal, targetDoc)) {
    const localDiff = buildDocumentDiffSteps(replayedLocal, targetDoc, {
      fineGrained: true,
    });
    if (localDiff.length > 0) session.appendLocal(localDiff);
  }
}

/**
 * Merges a serialized offline branch DAG into a synced editor using ID+content
 * LIS diffing and OT replay, preserving any dropped local edits in `sync.kept()`.
 */
export async function mergeOfflineBranch(
  editor: Editor,
  remoteDag: SerializedBranchDag,
  mergeOptions?: BranchMergeOptions
): Promise<BranchMergeResult> {
  const sync = editor.getPort(SyncApiPort) as SyncControllerApi | undefined;
  if (!sync) {
    throw new Error(
      'SyncPlugin is not installed on this editor. Add SyncPlugin before calling mergeOfflineBranch.'
    );
  }
  const startVersion = editor.state.version;
  const currentDoc = editor.state.doc;
  const actorId = sync.getActorId();
  const pendingOutbound = sync.getPendingOutbound();
  const committedLog = sync.getCommittedLog();
  const session = new OfflineBranchSession({
    actorId,
    baseAnchor: remoteDag.baseAnchor,
    baseDocument: remoteDag.baseDocument,
    verifier: mergeOptions?.verifier,
  });
  replayLocalSyncIntoBranch(
    session,
    committedLog,
    pendingOutbound,
    remoteDag.baseAnchor.revision,
    currentDoc
  );
  const result = await session.mergeBranch(remoteDag, mergeOptions);
  let deltaSteps: readonly Step[] = buildDocumentDiffSteps(
    currentDoc,
    result.document,
    {
      fineGrained: true,
    }
  );
  const hadIntervening =
    editor.state.version !== startVersion ||
    !sameValue(editor.state.doc, currentDoc);
  if (deltaSteps.length > 0 && hadIntervening) {
    const interveningSteps = buildDocumentDiffSteps(
      currentDoc,
      editor.state.doc,
      {
        fineGrained: true,
      }
    );
    if (interveningSteps.length > 0) {
      deltaSteps = transformStepLists(
        deltaSteps,
        interveningSteps,
        'pending'
      ).aPrime;
    }
  }
  if (deltaSteps.length > 0) {
    editor.tx(
      (tx) => {
        for (const step of deltaSteps) tx.pushStep(step);
      },
      { origin: 'sync:offline-merge' }
    );
  }
  if (result.droppedLocalSteps && result.droppedLocalSteps.length > 0) {
    const stepsCopy = cloneValue([...result.droppedLocalSteps]);
    const text = extractDroppedText(stepsCopy);
    sync.pushKept(
      {
        createdAt: Date.now(),
        exportChange: () => ({
          baseRevision: remoteDag.baseAnchor.revision,
          steps: cloneValue(stepsCopy),
        }),
        id: `kept:offline-merge:${remoteDag.baseAnchor.revision}:${Date.now()}`,
        preview:
          text.length > 80
            ? `${text.slice(0, 79)}…`
            : text || 'offline-merge-conflict',
        reason: { kind: 'conflict' },
        text,
      },
      stepsCopy
    );
  }
  return result;
}
