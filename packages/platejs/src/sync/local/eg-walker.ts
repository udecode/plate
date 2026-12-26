import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  isElementNode,
  isTextNode,
  pathEquals,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import {
  applyOps,
  asNodeId,
  type Gap,
  type NodeId,
  type Op,
  type OpDoc,
  type OpEventId,
  type OpEventSpan,
  type OpNode,
  replayOpDag,
  resolveIdAtPath,
} from '../../core/op';
import {
  documentValueToOpDoc,
  opDocToDocumentValue,
  stepsToOps,
} from '../../core/op-adapter';
import {
  appendComposedSteps,
  buildDocumentDiffSteps,
  transformStepLists,
} from '../ot';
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
const SYNTH_PREFIX = '__eg:';
const IMPLICIT_PREFIX = 'r0:';

const eventIdKey = (id: EgWalkerEventId): string => `${id.actor}:${id.seq}`;
const spanEndSeq = (s: EgWalkerEventSpan): number =>
  s.startSeq + s.spanLength - 1;
const spanEndId = (s: EgWalkerEventSpan): EgWalkerEventId => ({
  actor: s.actor,
  seq: spanEndSeq(s),
});
const compareEventIds = (a: EgWalkerEventId, b: EgWalkerEventId): number =>
  a.actor !== b.actor ? (a.actor < b.actor ? -1 : 1) : a.seq - b.seq;
const canonicalFrontierKey = (frontiers: readonly EgWalkerEventId[]): string =>
  [...frontiers].sort(compareEventIds).map(eventIdKey).join(',');

/** Encodes canonical length-prefixed signature bytes for an Eg-walker event span. */
function buildEgWalkerSpanPayload(
  span: Omit<EgWalkerEventSpan, 'signature' | 'signerPublicKey'>
): Uint8Array<ArrayBuffer> {
  return encodeInjectiveFields([
    DOMAIN_EGWALKER_SPAN,
    span.actor,
    String(span.startSeq),
    String(span.spanLength),
    canonicalFrontierKey(span.parents),
    span.baseAnchor ? JSON.stringify(span.baseAnchor) : '',
    JSON.stringify(span.steps),
    String(span.timestamp),
  ]);
}

/** Creates an Ed25519 `EgWalkerSigner` backed by WebCrypto via `sync/local/crypto`. */
export const createEd25519EgWalkerSigner = (
  privateKey: CryptoKey,
  publicKey: string
): EgWalkerSigner => ({
  publicKey,
  sign: (payload) => signEd25519(privateKey, payload),
});

/** Creates an Ed25519 `EgWalkerVerifier` backed by WebCrypto via `sync/local/crypto`. */
export const createEd25519EgWalkerVerifier = (): EgWalkerVerifier => ({
  verify: (publicKey, signature, payload) =>
    verifyEd25519(publicKey, signature, payload),
});

/** Signs an Eg-walker event span using the provided signer hook. */
async function signEgWalkerSpan(
  span: EgWalkerEventSpan,
  signer: EgWalkerSigner
): Promise<EgWalkerEventSpan> {
  return {
    ...span,
    signature: await signer.sign(buildEgWalkerSpanPayload(span)),
    signerPublicKey: signer.publicKey,
  };
}

/** Verifies an Eg-walker event span's signature when present. */
async function verifyEgWalkerSpan(
  span: EgWalkerEventSpan,
  verifier: EgWalkerVerifier = createEd25519EgWalkerVerifier()
): Promise<boolean> {
  if (!span.signature || !span.signerPublicKey) return false;
  return verifier.verify(
    span.signerPublicKey,
    span.signature,
    buildEgWalkerSpanPayload(span)
  );
}

function splitSpanAtSeq(
  span: EgWalkerEventSpan,
  splitSeq: number
): [EgWalkerEventSpan, EgWalkerEventSpan] {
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
    leftMeta?: EgWalkerSpanOpMeta,
    rightMeta?: EgWalkerSpanOpMeta
  ): [EgWalkerEventSpan, EgWalkerEventSpan] => [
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
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventSpan[] {
  const byStart = new Map<string, EgWalkerEventSpan>();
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
  const out: EgWalkerEventSpan[] = [];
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
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventSpan[] {
  const bySeq = new Map<string, EgWalkerEventSpan>();
  for (const s of spans) {
    for (let seq = s.startSeq; seq <= spanEndSeq(s); seq += 1) {
      bySeq.set(`${s.actor}:${seq}`, s);
    }
  }
  const depth = new Map<EgWalkerEventSpan, number>();
  const vis = new Set<EgWalkerEventSpan>();
  const getDepth = (s: EgWalkerEventSpan): number => {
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

function computeFrontiers(
  spans: readonly EgWalkerEventSpan[]
): EgWalkerEventId[] {
  const referenced = new Set<string>();
  for (const s of spans) {
    for (const p of s.parents) referenced.add(eventIdKey(p));
  }
  return spans
    .map(spanEndId)
    .filter((tip) => !referenced.has(eventIdKey(tip)))
    .sort(compareEventIds);
}

function hasReservedIdsOrEmptyMarks(nodes: readonly unknown[]): boolean {
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    if (isElementNode(n)) {
      const el = n as {
        readonly children: readonly unknown[];
        readonly id?: string;
      };
      if (
        typeof el.id === 'string' &&
        (el.id.startsWith(SYNTH_PREFIX) || el.id.startsWith(IMPLICIT_PREFIX))
      ) {
        return true;
      }
      if (hasReservedIdsOrEmptyMarks(el.children)) return true;
    } else if (isTextNode(n)) {
      const rec = n as Readonly<Record<string, unknown>>;
      if (rec.text === '' && Object.keys(rec).length > 1) return true;
    }
  }
  return false;
}

function canReplayViaOpKernel(
  baseDoc: DocumentValue,
  spans: readonly EgWalkerEventSpan[]
): boolean {
  if (
    (baseDoc.roots && Object.keys(baseDoc.roots).length > 0) ||
    (baseDoc.records && Object.keys(baseDoc.records).length > 0) ||
    (baseDoc.meta && Object.keys(baseDoc.meta).length > 0) ||
    hasReservedIdsOrEmptyMarks(baseDoc.children)
  ) {
    return false;
  }
  for (const span of spans) {
    for (const s of span.steps) {
      if (s.kind === 'setSelection') continue;
      if (
        s.kind === 'recordOp' ||
        s.kind === 'rootOp' ||
        s.kind === 'setMeta' ||
        s.kind === 'splitNode' ||
        s.kind === 'joinNodes' ||
        ('root' in s && s.root !== undefined) ||
        (s.kind === 'moveNode' &&
          (s.fromRoot !== undefined || s.toRoot !== undefined)) ||
        ((s.kind === 'setLeafMarks' || s.kind === 'setProps') &&
          (Object.hasOwn(s.prev, 'authored') ||
            Object.hasOwn(s.next, 'authored'))) ||
        (s.kind === 'spliceChildren' && hasReservedIdsOrEmptyMarks(s.insert))
      ) {
        return false;
      }
    }
  }
  return true;
}

/** Remaps `stepsToOps` implicit `r0:...` / transient `ins_*` IDs onto `parentOpDoc`'s real IDs. */
function remapSpanOps(
  ops: readonly Op[],
  parentOpDoc: OpDoc,
  actor: string,
  startSeq: number
): Op[] {
  const localIds = new Map<NodeId, NodeId>();
  let seq = 0;
  const mapId = (id: NodeId): NodeId => {
    if (id.startsWith(IMPLICIT_PREFIX)) {
      const path = id.slice(IMPLICIT_PREFIX.length).split('.').map(Number);
      return resolveIdAtPath(parentOpDoc, path) ?? id;
    }
    if (id.startsWith('ins_') || id.startsWith('split_')) {
      let mapped = localIds.get(id);
      if (!mapped) {
        seq += 1;
        mapped = asNodeId(`${SYNTH_PREFIX}${actor}:${startSeq}:${seq}`);
        localIds.set(id, mapped);
      }
      return mapped;
    }
    return id;
  };
  const mapGap = (g: Gap): Gap => ({
    after: g.after === null ? null : mapId(g.after),
    parent: mapId(g.parent),
  });
  const mapNode = (n: OpNode): OpNode => {
    const id = n.id !== undefined ? mapId(n.id) : undefined;
    return n.kind === 'text'
      ? { ...n, ...(id !== undefined ? { id } : {}) }
      : {
          ...n,
          children: n.children.map(mapNode),
          ...(id !== undefined ? { id } : {}),
        };
  };
  return ops.map((op): Op => {
    switch (op.type) {
      case 'text':
      case 'attrs': {
        return { ...op, id: mapId(op.id) };
      }
      case 'insert': {
        return { ...op, nodes: op.nodes.map(mapNode), to: mapGap(op.to) };
      }
      case 'remove': {
        return {
          ...op,
          id: mapId(op.id),
          was: { gap: mapGap(op.was.gap), node: mapNode(op.was.node) },
        };
      }
      case 'move': {
        return {
          ...op,
          from: mapGap(op.from),
          id: mapId(op.id),
          to: mapGap(op.to),
        };
      }
      case 'split': {
        return { ...op, id: mapId(op.id), newId: mapId(op.newId) };
      }
      case 'join': {
        return { ...op, id: mapId(op.id), source: mapId(op.source) };
      }
      default: {
        return op;
      }
    }
  });
}

function stripSyntheticIds(doc: DocumentValue): DocumentValue {
  const clean = (n: unknown): unknown => {
    if (!n || typeof n !== 'object' || !isElementNode(n)) return n;
    const el = n as Record<string, unknown>;
    const drop =
      typeof el.id === 'string' &&
      (el.id.startsWith(SYNTH_PREFIX) || el.id.startsWith(IMPLICIT_PREFIX));
    const children = Array.isArray(el.children)
      ? el.children.map(clean)
      : el.children;
    if (!drop) return { ...el, children };
    const { id: _drop, ...rest } = el;
    return { ...rest, children };
  };
  return { children: doc.children.map(clean) as DocumentValue['children'] };
}

/** Collapses maximal unbranched single-actor chains before `stepsToOps` conversion. */
function collapseLinearChains(
  ordered: readonly EgWalkerEventSpan[]
): ReadonlyArray<{
  readonly actor: string;
  readonly endId: EgWalkerEventId;
  readonly parents: readonly EgWalkerEventId[];
  readonly startSeq: number;
  readonly steps: Step[];
}> {
  const byEndKey = new Map<string, EgWalkerEventSpan>();
  const childCount = new Map<string, number>();
  for (const s of ordered) {
    byEndKey.set(eventIdKey(spanEndId(s)), s);
    for (const p of s.parents) {
      const pk = eventIdKey(p);
      childCount.set(pk, (childCount.get(pk) ?? 0) + 1);
    }
  }
  const actorTipCount = new Map<string, number>();
  for (const s of ordered) {
    if (!childCount.has(eventIdKey(spanEndId(s)))) {
      actorTipCount.set(s.actor, (actorTipCount.get(s.actor) ?? 0) + 1);
    }
  }

  type Chain = {
    actor: string;
    endId: EgWalkerEventId;
    parents: readonly EgWalkerEventId[];
    startSeq: number;
    steps: Step[];
  };
  const chains: Chain[] = [];
  const chainByTip = new Map<string, Chain>();
  for (const s of ordered) {
    const end = spanEndId(s);
    const key = eventIdKey(end);
    const validParents = s.parents.filter((p) => byEndKey.has(eventIdKey(p)));
    const p0 = validParents.length === 1 ? validParents[0] : undefined;
    const pKey = p0 ? eventIdKey(p0) : '';
    const prev =
      p0 &&
      p0.actor === s.actor &&
      (actorTipCount.get(s.actor) ?? 0) <= 1 &&
      (childCount.get(pKey) ?? 0) === 1
        ? chainByTip.get(pKey)
        : undefined;
    const nonSelSteps = s.steps.filter((st) => st.kind !== 'setSelection');
    if (prev) {
      appendComposedSteps(prev.steps, nonSelSteps, false);
      prev.endId = end;
      chainByTip.delete(pKey);
      chainByTip.set(key, prev);
    } else {
      const chain: Chain = {
        actor: s.actor,
        endId: end,
        parents: validParents,
        startSeq: s.startSeq,
        steps: appendComposedSteps([], nonSelSteps, false),
      };
      chains.push(chain);
      chainByTip.set(key, chain);
    }
  }
  return chains;
}

function isStrictlyLinear(ordered: readonly EgWalkerEventSpan[]): boolean {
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

function replayViaOpKernel(
  baseDocument: DocumentValue,
  ordered: readonly EgWalkerEventSpan[]
): {
  readonly document: DocumentValue;
  readonly frontiers: readonly EgWalkerEventId[];
} {
  if (isStrictlyLinear(ordered)) {
    const allSteps: Step[] = [];
    for (const s of ordered) {
      for (const st of s.steps) {
        if (st.kind !== 'setSelection') allSteps.push(st);
      }
    }
    const last = ordered.at(-1);
    return {
      document: allSteps.length
        ? applyStepsToValue(baseDocument, allSteps)
        : cloneDocument(baseDocument),
      frontiers: last ? [spanEndId(last)] : [],
    };
  }

  const chains = collapseLinearChains(ordered);
  const baseOpDoc = documentValueToOpDoc(baseDocument, 0);
  const chainByEndKey = new Map<string, (typeof chains)[number]>();
  const childCount = new Map<string, number>();
  for (const c of chains) {
    chainByEndKey.set(eventIdKey(c.endId), c);
    for (const p of c.parents) {
      const pk = eventIdKey(p);
      childCount.set(pk, (childCount.get(pk) ?? 0) + 1);
    }
  }

  const opSpansByEndKey = new Map<string, OpEventSpan>();
  const stateAfterKey = new Map<
    string,
    { readonly doc: DocumentValue; readonly opDoc: OpDoc }
  >();
  const allOpSpans: OpEventSpan[] = [];

  const getParentState = (parents: readonly EgWalkerEventId[]) => {
    const valid = parents.filter((p) => chainByEndKey.has(eventIdKey(p)));
    if (!valid.length) return { doc: baseDocument, opDoc: baseOpDoc };
    if (valid.length === 1) {
      const cached = stateAfterKey.get(eventIdKey(valid[0]));
      if (cached) return cached;
    }
    const needed = new Set<string>();
    const stack = valid.map(eventIdKey);
    while (stack.length) {
      const cur = stack.pop();
      if (cur === undefined || needed.has(cur)) continue;
      needed.add(cur);
      for (const p of chainByEndKey.get(cur)?.parents ?? []) {
        const pk = eventIdKey(p);
        if (chainByEndKey.has(pk) && !needed.has(pk)) stack.push(pk);
      }
    }
    const docOp = replayOpDag(
      baseOpDoc,
      allOpSpans.filter((s) => needed.has(`${s.actor}:${s.seq}`))
    ).doc;
    return {
      doc: stripSyntheticIds(opDocToDocumentValue(docOp)),
      opDoc: docOp,
    };
  };

  for (const chain of chains) {
    const key = eventIdKey(chain.endId);
    const { doc: pDoc, opDoc: pOpDoc } = getParentState(chain.parents);
    const ops = chain.steps.length
      ? remapSpanOps(
          stepsToOps(pDoc, chain.steps, 0).ops,
          pOpDoc,
          chain.actor,
          chain.startSeq
        )
      : [];
    if (childCount.has(key)) {
      stateAfterKey.set(key, {
        doc: chain.steps.length ? applyStepsToValue(pDoc, chain.steps) : pDoc,
        opDoc: ops.length ? applyOps(pOpDoc, ops) : pOpDoc,
      });
    }
    const opSpan: OpEventSpan = {
      actor: chain.actor,
      ops,
      parents: chain.parents
        .filter((p) => opSpansByEndKey.has(eventIdKey(p)))
        .map((p): OpEventId => ({ actor: p.actor, seq: p.seq })),
      seq: chain.endId.seq,
    };
    opSpansByEndKey.set(key, opSpan);
    allOpSpans.push(opSpan);
  }

  const replayed = replayOpDag(baseOpDoc, allOpSpans);
  return {
    document: stripSyntheticIds(opDocToDocumentValue(replayed.doc)),
    frontiers: replayed.frontiers,
  };
}

function replayViaStepOt(
  baseDoc: DocumentValue,
  ordered: readonly EgWalkerEventSpan[]
): DocumentValue {
  if (isStrictlyLinear(ordered)) {
    const allSteps: Step[] = [];
    for (const s of ordered) allSteps.push(...s.steps);
    return allSteps.length
      ? applyStepsToValue(baseDoc, allSteps)
      : cloneDocument(baseDoc);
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
  for (let i = 0; i < ordered.length; i += 1) {
    const steps = rebase(i, applied);
    if (steps.length > 0) doc = applyStepsToValue(doc, steps);
    applied.push(i);
  }
  return doc;
}

/** Computes minimal fine-grained steps transforming `fromDoc` into `toDoc`. */
export const diffDocumentsToSteps = (
  fromDoc: DocumentValue,
  toDoc: DocumentValue
): Step[] => buildDocumentDiffSteps(fromDoc, toDoc, { fineGrained: true });

/** Replays a causal event DAG from `baseDocument` through `core/op.ts` `replayOpDag`. */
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
  const ordered = topologicalOrderSpans(normalizeSpansForReplay(spans));
  if (canReplayViaOpKernel(baseDocument, ordered)) {
    return {
      ...replayViaOpKernel(baseDocument, ordered),
      peakTransientTombstones: 0,
    };
  }
  return {
    document: replayViaStepOt(baseDocument, ordered),
    frontiers: computeFrontiers(ordered),
    peakTransientTombstones: 0,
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

  private advanceAfterSpan(
    span: EgWalkerEventSpan,
    bumpCritical: boolean
  ): void {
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
    const replayed = replayEgWalkerDag(
      canUseCriticalSuffix ? this.criticalDocument : this.baseDocument,
      canUseCriticalSuffix
        ? this.spans.slice(this.criticalSpanIndex)
        : this.spans
    );
    this.currentDocument = replayed.document;
    this.frontiers = canUseCriticalSuffix
      ? [...computeFrontiers(normalizeSpansForReplay(this.spans))]
      : [...replayed.frontiers];
  }

  getDocument = (): DocumentValue => cloneDocument(this.currentDocument);
  getFrontiers = (): readonly EgWalkerEventId[] => cloneValue(this.frontiers);
  getBaseAnchor = (): EgWalkerBaseAnchor => cloneValue(this.baseAnchor);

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

  private createRawSpan(
    steps: readonly Step[],
    timestamp: number
  ): EgWalkerEventSpan {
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

  appendLocal(
    steps: readonly Step[],
    timestamp = Date.now()
  ): EgWalkerEventSpan {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applyStepsToValue(this.currentDocument, filtered);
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
        const updated: EgWalkerEventSpan = {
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
        const updated: EgWalkerEventSpan = {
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
    signer: EgWalkerSigner | undefined = this.signer,
    timestamp = Date.now()
  ): Promise<EgWalkerEventSpan> {
    const filtered = steps.filter((s) => s.kind !== 'setSelection');
    if (filtered.length > 0) {
      this.currentDocument = applyStepsToValue(this.currentDocument, filtered);
    }
    const raw = this.createRawSpan(filtered, timestamp);
    const signed = signer ? await signEgWalkerSpan(raw, signer) : raw;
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

  async mergeBranch(
    remote: SerializedEgWalkerDag,
    options?: EgWalkerMergeOptions
  ): Promise<EgWalkerMergeResult> {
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
        !(await verifyEgWalkerSpan(inc, verifier))
      ) {
        throw new Error(
          `Eg-walker span signature verification failed for ${inc.actor}:${inc.startSeq}`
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
      frontiers: cloneValue(this.frontiers),
      mergedSpanCount,
      stats: this.getMemoryStats(),
    };
  }
}
