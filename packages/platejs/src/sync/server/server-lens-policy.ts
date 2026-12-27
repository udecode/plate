import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  getNodeAt,
  isTextNode,
  type Path,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { buildDocumentDiffSteps } from '../../core/ot/diff';
import {
  getOrInit,
  isNumber,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { normalizeRoot } from '../../core/step-validate';
import type { WireEnvelopeV4 } from '../wire';
import { redactWireEnvelope } from './room-guards';
import {
  isActivePeer,
  type RegisteredPeer,
  type SyncServerOptions,
} from './server-types';
import type { SyncServerRoomOptions } from './types';

interface MaskedSpan {
  readonly cEnd: number;
  readonly cStart: number;
  readonly pEnd: number;
  readonly pStart: number;
}

interface MaskDiffToken {
  readonly end: number;
  readonly start: number;
  readonly text: string;
}

const MASK_TOKEN_RE = /\[[^\]\s]+\]|\s+|[\p{L}\p{N}_]+|([^\s\p{L}\p{N}_])\1*/gu;
const BRACKET_PLACEHOLDER_RE = /^\[[^\]\s]+\]$/;

function tokenizeForMaskDiff(text: string): MaskDiffToken[] {
  const tokens: MaskDiffToken[] = [];
  MASK_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MASK_TOKEN_RE.exec(text)) !== null) {
    tokens.push({
      end: match.index + match[0].length,
      start: match.index,
      text: match[0],
    });
  }
  return tokens;
}

function commonAffixLengths(
  aLen: number,
  bLen: number,
  eq: (aIdx: number, bIdx: number) => boolean
): readonly [number, number] {
  const minLen = Math.min(aLen, bLen);
  let pref = 0;
  while (pref < minLen && eq(pref, pref)) pref += 1;
  let suff = 0;
  const maxSuff = minLen - pref;
  while (suff < maxSuff && eq(aLen - 1 - suff, bLen - 1 - suff)) suff += 1;
  return [pref, suff];
}

function refineMaskedSpan(
  canonicalText: string,
  projectedText: string,
  cStart: number,
  cEnd: number,
  pStart: number,
  pEnd: number
): MaskedSpan | null {
  if (cStart === cEnd && pStart === pEnd) return null;
  if (BRACKET_PLACEHOLDER_RE.test(projectedText.slice(pStart, pEnd))) {
    return { cEnd, cStart, pEnd, pStart };
  }
  const [pref, suff] = commonAffixLengths(
    cEnd - cStart,
    pEnd - pStart,
    (ai, bi) =>
      canonicalText.charCodeAt(cStart + ai) ===
      projectedText.charCodeAt(pStart + bi)
  );
  const nextCStart = cStart + pref;
  const nextCEnd = cEnd - suff;
  const nextPStart = pStart + pref;
  const nextPEnd = pEnd - suff;
  return nextCStart === nextCEnd && nextPStart === nextPEnd
    ? null
    : {
        cEnd: nextCEnd,
        cStart: nextCStart,
        pEnd: nextPEnd,
        pStart: nextPStart,
      };
}

function computeMaskedSpans(
  canonicalText: string,
  projectedText: string
): MaskedSpan[] {
  const cTokens = tokenizeForMaskDiff(canonicalText);
  const pTokens = tokenizeForMaskDiff(projectedText);
  const [prefTok, suffTok] = commonAffixLengths(
    cTokens.length,
    pTokens.length,
    (ai, bi) => cTokens[ai].text === pTokens[bi].text
  );
  const cMidEnd = cTokens.length - suffTok;
  const pMidEnd = pTokens.length - suffTok;
  const m = cMidEnd - prefTok;
  const n = pMidEnd - prefTok;
  const cBase =
    prefTok < cTokens.length ? cTokens[prefTok].start : canonicalText.length;
  const cLimit = m === 0 ? cBase : cTokens[cMidEnd - 1].end;
  const pBase =
    prefTok < pTokens.length ? pTokens[prefTok].start : projectedText.length;
  const pLimit = n === 0 ? pBase : pTokens[pMidEnd - 1].end;

  if (m === 0 || n === 0 || m * n > 250_000) {
    const single = refineMaskedSpan(
      canonicalText,
      projectedText,
      cBase,
      cLimit,
      pBase,
      pLimit
    );
    return single ? [single] : [];
  }

  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    const cText = cTokens[prefTok + i].text;
    const row = i * cols;
    const nextRow = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[row + j] =
        cText === pTokens[prefTok + j].text
          ? dp[nextRow + j + 1] + 1
          : Math.max(dp[nextRow + j], dp[row + j + 1]);
    }
  }

  const spans: MaskedSpan[] = [];
  const pushSpan = (cs: number, ce: number, ps: number, pe: number) => {
    const span = refineMaskedSpan(canonicalText, projectedText, cs, ce, ps, pe);
    if (span) spans.push(span);
  };
  let i = 0;
  let j = 0;
  let curCStart = cBase;
  let curPStart = pBase;
  while (i < m && j < n) {
    if (cTokens[prefTok + i].text === pTokens[prefTok + j].text) {
      const cTok = cTokens[prefTok + i];
      const pTok = pTokens[prefTok + j];
      if (curCStart < cTok.start || curPStart < pTok.start) {
        pushSpan(curCStart, cTok.start, curPStart, pTok.start);
      }
      curCStart = cTok.end;
      curPStart = pTok.end;
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  if (curCStart < cLimit || curPStart < pLimit) {
    pushSpan(curCStart, cLimit, curPStart, pLimit);
  }
  return spans;
}

function liftProjectedOffset(
  canonicalText: string,
  projectedText: string,
  offset: number,
  deleteLength = 0
): { readonly offset: number; readonly ok: true } | { readonly ok: false } {
  if (canonicalText === projectedText) return { offset, ok: true };
  const delEnd = offset + deleteLength;
  let delta = 0;
  for (const span of computeMaskedSpans(canonicalText, projectedText)) {
    if (
      deleteLength > 0
        ? offset < span.pEnd && delEnd > span.pStart
        : offset > span.pStart && offset < span.pEnd
    ) {
      return { ok: false };
    }
    if (offset < span.pStart) break;
    if (offset === span.pStart) {
      if (span.pStart === span.pEnd && deleteLength > 0) {
        delta += span.cEnd - span.cStart;
        continue;
      }
      break;
    }
    delta += span.cEnd - span.cStart - (span.pEnd - span.pStart);
  }
  return { offset: Math.max(0, offset + delta), ok: true };
}

export function liftProjectedStepsToCanonical(
  projectedDoc: DocumentValue,
  canonicalDoc: DocumentValue,
  rawSteps: readonly Step[]
):
  | { readonly ok: true; readonly steps: readonly Step[] }
  | { readonly ok: false; readonly reason: string } {
  interface RootMapper {
    readonly cNodes: readonly Descendant[];
    readonly mapPath: (path: readonly number[]) => number[];
    readonly mapTopIndex: (pIdx: number) => number;
    readonly pNodes: readonly Descendant[];
  }
  const rootMappers = new Map<string, RootMapper | null>();

  const getRootMapper = (root?: string): RootMapper | null => {
    const normRoot = normalizeRoot(root);
    const key = normRoot ?? 'main';
    if (rootMappers.has(key)) return rootMappers.get(key) ?? null;
    const pNodes =
      normRoot === undefined
        ? projectedDoc.children
        : projectedDoc.roots && Object.hasOwn(projectedDoc.roots, normRoot)
          ? projectedDoc.roots[normRoot]
          : undefined;
    const cNodes =
      normRoot === undefined
        ? canonicalDoc.children
        : canonicalDoc.roots && Object.hasOwn(canonicalDoc.roots, normRoot)
          ? canonicalDoc.roots[normRoot]
          : undefined;
    if (!pNodes || !cNodes) {
      rootMappers.set(key, null);
      return null;
    }
    const canIndexById = new Map<string, number>();
    for (let i = 0; i < cNodes.length; i += 1) {
      const id = nonEmptyString((cNodes[i] as Record<string, unknown>)?.id);
      if (id) canIndexById.set(id, i);
    }
    const mapTopIndex = (pIdx: number): number => {
      const id = (pNodes[pIdx] as Record<string, unknown> | undefined)?.id;
      return isString(id) ? (canIndexById.get(id) ?? pIdx) : pIdx;
    };
    const mapper: RootMapper = {
      cNodes,
      mapPath: (path) =>
        path.length ? [mapTopIndex(path[0]), ...path.slice(1)] : [],
      mapTopIndex,
      pNodes,
    };
    rootMappers.set(key, mapper);
    return mapper;
  };

  const liftLeafOffset = (
    mapper: RootMapper,
    pPath: Path,
    cPath: Path,
    offset: number,
    deleteLen: number
  ) => {
    const pLeaf = getNodeAt(mapper.pNodes, pPath);
    const cLeaf = getNodeAt(mapper.cNodes, cPath);
    return pLeaf && isTextNode(pLeaf) && cLeaf && isTextNode(cLeaf)
      ? liftProjectedOffset(cLeaf.text, pLeaf.text, offset, deleteLen)
      : { offset, ok: true as const };
  };

  const lifted: Step[] = [];
  for (const step of rawSteps) {
    if (step.kind === 'spliceText') {
      const mapper = getRootMapper(step.root);
      if (!mapper) {
        lifted.push(step);
        continue;
      }
      const cPath = mapper.mapPath(step.path);
      const mapped = liftLeafOffset(
        mapper,
        step.path,
        cPath,
        step.offset,
        step.removed.length
      );
      if (!mapped.ok) return { ok: false, reason: 'grant' };
      lifted.push({ ...step, offset: mapped.offset, path: cPath });
    } else if (
      step.kind === 'recordOp' &&
      step.collection === 'suggestions' &&
      isPlainObj(step.next) &&
      Array.isArray(step.next.path) &&
      isNumber(step.next.offset)
    ) {
      const sug = step.next;
      const mapper = getRootMapper(isString(sug.root) ? sug.root : undefined);
      if (!mapper) {
        lifted.push(step);
        continue;
      }
      const pPath = sug.path as number[];
      const cPath = mapper.mapPath(pPath);
      const delLen =
        sug.kind === 'delete' && isString(sug.text) ? sug.text.length : 0;
      const mapped = liftLeafOffset(
        mapper,
        pPath,
        cPath,
        sug.offset as number,
        delLen
      );
      if (!mapped.ok) return { ok: false, reason: 'grant' };
      lifted.push({
        ...step,
        next: { ...sug, offset: mapped.offset, path: cPath },
      });
    } else if (
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes'
    ) {
      const mapper = getRootMapper(step.root);
      lifted.push(mapper ? { ...step, path: mapper.mapPath(step.path) } : step);
    } else if (step.kind === 'moveNode') {
      const fromMapper = getRootMapper(step.fromRoot);
      const toMapper = getRootMapper(step.toRoot);
      lifted.push({
        ...step,
        from: fromMapper ? fromMapper.mapPath(step.from) : step.from,
        to: toMapper ? toMapper.mapPath(step.to) : step.to,
      });
    } else if (step.kind === 'spliceChildren') {
      const mapper = getRootMapper(step.root);
      if (!mapper) lifted.push(step);
      else if (!step.path.length) {
        lifted.push({
          ...step,
          index:
            step.index < mapper.pNodes.length
              ? mapper.mapTopIndex(step.index)
              : mapper.cNodes.length,
        });
      } else {
        lifted.push({ ...step, path: mapper.mapPath(step.path) });
      }
    } else {
      lifted.push(step);
    }
  }
  return { ok: true, steps: lifted };
}

export function unifyLensResolver(
  lens: SyncServerOptions['lens'],
  projectRead: SyncServerOptions['projectRead']
): SyncServerRoomOptions['lens'] {
  if (!lens && !projectRead) return undefined;
  return (grant, ctx) => {
    const baseLens = lens?.(grant, ctx) ?? null;
    if (!projectRead || grant.access !== 'read') return baseLens;
    return baseLens
      ? {
          ...baseLens,
          projectValue: (val) => projectRead(baseLens.projectValue(val), grant),
        }
      : {
          checkWrite: () => ({ allow: true }),
          name: 'project-read',
          projectValue: (val) => projectRead(val, grant),
          readOnly: false,
        };
  };
}

export function resolvePeerLens(
  effectiveLensResolver: SyncServerRoomOptions['lens'],
  peer: RegisteredPeer,
  roomName: string
): { readonly allowed: boolean; readonly lens: EditorLensPort | null } {
  if (!effectiveLensResolver) {
    return { allowed: true, lens: peer.conn.lens ?? null };
  }
  if (!peer.grant) return { allowed: false, lens: null };
  try {
    return {
      allowed: true,
      lens: effectiveLensResolver(peer.grant, { room: roomName }),
    };
  } catch {
    return { allowed: false, lens: null };
  }
}

export function projectEnvelopeForPeer(
  effectiveLensResolver: SyncServerRoomOptions['lens'],
  peer: RegisteredPeer,
  roomName: string,
  committed: WireEnvelopeV4,
  beforeDoc: DocumentValue | null,
  afterDoc: DocumentValue | null,
  originPeerId?: string
): WireEnvelopeV4 | null {
  if (!isActivePeer(peer, roomName)) return null;
  const resolved = resolvePeerLens(effectiveLensResolver, peer, roomName);
  if (!resolved.allowed) return null;
  if (!resolved.lens) return cloneValue(committed);
  if (!beforeDoc || !afterDoc) {
    return redactWireEnvelope(committed, 'foreign-redacted');
  }
  try {
    const projectedSteps = buildDocumentDiffSteps(
      resolved.lens.projectValue(cloneDocument(beforeDoc)),
      resolved.lens.projectValue(cloneDocument(afterDoc))
    );
    if (projectedSteps.length > 0) {
      return {
        ...redactWireEnvelope(committed, 'self-ack-stripped'),
        ...(committed.entryMeta && {
          entryMeta: cloneValue(committed.entryMeta),
        }),
        steps: projectedSteps,
      };
    }
    return originPeerId !== undefined && peer.conn.id === originPeerId
      ? redactWireEnvelope(committed, 'self-ack-stripped')
      : null;
  } catch {
    return null;
  }
}

export function createPresenceViewProjector() {
  // The snapshot is shared only within one broadcast. Recheck each grant and
  // resolve its lens again on the next frame, even when the revision is unchanged.
  const presenceViews = new WeakMap<
    DocumentValue,
    WeakMap<EditorLensPort, DocumentValue>
  >();
  return (value: DocumentValue, lens?: EditorLensPort | null) =>
    lens
      ? getOrInit(
          getOrInit(presenceViews, value, () => new WeakMap()),
          lens,
          () => lens.projectValue(cloneDocument(value))
        )
      : value;
}
