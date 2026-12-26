import {
  applyStep,
  cloneValue,
  contributionFacet,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  type ElementNode,
  facet,
  getNodeAt,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  type Path,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { normalizeRoot } from '../../core/step-validate';
import { buildDocumentDiffSteps } from '../ot';
import type { WireEnvelopeV4 } from '../wire';
import { getRootBlocks, redactWireEnvelope } from './room';
import {
  isActivePeer,
  type RegisteredPeer,
  type SyncServerOptions,
} from './server-types';
import type { SyncGrant, SyncServerRoomOptions } from './types';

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
const SERVER_LOCK_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);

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

interface ServerLockExemptionSpec {
  readonly [SERVER_LOCK_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }) => boolean;
  readonly properties?: readonly string[];
}

const isServerNodeLocked = (node: Descendant | null | undefined): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );

const serverTreeHasLocked = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) &&
      (isServerNodeLocked(node) || serverTreeHasLocked(node.children))
  );

const hasLockedChildren = (
  node: Descendant | null | undefined,
  fromIndex = 0
): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    serverTreeHasLocked(
      fromIndex > 0 ? node.children.slice(fromIndex) : node.children
    )
  );

function isServerNamedRootLocked(
  doc: DocumentValue,
  rootName: string | undefined,
  visited = new Set<string>()
): boolean {
  if (!rootName || rootName === 'main' || visited.has(rootName)) return false;
  visited.add(rootName);

  const searchNodes = (
    nodes: readonly Descendant[],
    ancestorLocked: boolean,
    ownerRoot?: string
  ): boolean =>
    nodes.some((node) => {
      if (!isElementNode(node)) return false;
      const lockedHere = ancestorLocked || isServerNodeLocked(node);
      const cr = (node as { readonly childRoots?: unknown }).childRoots;
      if (
        isPlainObj(cr) &&
        Object.values(cr).some(
          (refKey) =>
            refKey === rootName &&
            (lockedHere ||
              Boolean(
                ownerRoot && isServerNamedRootLocked(doc, ownerRoot, visited)
              ))
        )
      ) {
        return true;
      }
      return (
        node.children.length > 0 &&
        searchNodes(node.children, lockedHere, ownerRoot)
      );
    });

  if (searchNodes(doc.children, false)) return true;
  return Boolean(
    doc.roots &&
    Object.entries(doc.roots).some(
      ([rKey, rNodes]) =>
        Array.isArray(rNodes) && searchNodes(rNodes, false, rKey)
    )
  );
}

function hasServerLockedAncestor(
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  strictlyAbove = false
): boolean {
  const docRoot = normalizeRoot(root);
  if (docRoot && isServerNamedRootLocked(doc, docRoot)) return true;
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    if (isServerNodeLocked(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

const touchedPropKeys = (step: Extract<Step, { readonly kind: 'setProps' }>) =>
  new Set([...Object.keys(step.next), ...Object.keys(step.prev ?? {})]);

const isServerLockPropTouched = (step: Step): boolean =>
  step.kind === 'setProps' &&
  (Object.hasOwn(step.next, 'locked') ||
    Object.hasOwn(step.prev ?? {}, 'locked'));

const isServerLockPropOnlyStep = (
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> => {
  if (step.kind !== 'setProps') return false;
  const keys = touchedPropKeys(step);
  return keys.size === 1 && keys.has('locked');
};

function isServerSetPropsExempt(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly ServerLockExemptionSpec[]
): boolean {
  if (!targetNode || !isElementNode(targetNode) || !exemptions.length) {
    return false;
  }
  const touched = touchedPropKeys(step);
  if (!touched.size || touched.has('locked')) return false;
  return exemptions.some((ex) => {
    if (isFunction(ex.allow)) {
      try {
        if (
          ex.allow({
            element: targetNode,
            modifications: step.next,
            path: step.path,
            root: step.root,
          })
        ) {
          return true;
        }
      } catch {
        // Ignore failing exemption predicates.
      }
    }
    if (Array.isArray(ex.properties) && ex.properties.length > 0) {
      const allowed = new Set(ex.properties);
      return [...touched].every((k) => allowed.has(k));
    }
    return false;
  });
}

function isServerNodePendingAuthoredInsert(
  node: Descendant | null | undefined
): boolean {
  if (!node || !isElementNode(node)) return false;
  const hasInsertMark = (target: Descendant): boolean => {
    const rec = target as Readonly<Record<string, unknown>>;
    if (
      Array.isArray(rec.authored) &&
      rec.authored.some(
        (entry) =>
          isObj(entry) &&
          (entry.kind === 'insert' || entry.kind === 'block-insert')
      )
    ) {
      return true;
    }
    return Object.entries(rec).some(
      ([key, val]) =>
        key.startsWith('suggestion_') && isObj(val) && val.type === 'insert'
    );
  };
  if (hasInsertMark(node)) return true;
  let sawText = false;
  let allTextInserted = true;
  const walk = (children: readonly Descendant[]): void => {
    for (const child of children) {
      if (isTextNode(child)) {
        if (!child.text.length) continue;
        sawText = true;
        if (!hasInsertMark(child)) allTextInserted = false;
      } else if (isElementNode(child) && !hasInsertMark(child)) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return sawText && allTextInserted;
}

const isSuggestionOnLocked = (doc: DocumentValue, rec: unknown): boolean =>
  isPlainObj(rec) &&
  Array.isArray(rec.path) &&
  hasServerLockedAncestor(
    doc,
    rec.path as Path,
    isString(rec.root) ? rec.root : undefined
  );

const LOCK_DENY = {
  allow: false,
  code: 'block-locked',
  reason: 'policy',
} as const;

function evaluateServerLockPeerAdmission(
  ctx: {
    readonly before: DocumentValue;
    readonly grant?: SyncGrant;
    readonly steps: readonly Step[];
  },
  exemptions: readonly ServerLockExemptionSpec[]
): {
  readonly allow: false;
  readonly code: string;
  readonly reason: string;
} | null {
  const { before, grant, steps } = ctx;
  const isSuggest = grant?.access === 'suggest';
  const nonSelectionSteps = steps.filter((s) => s.kind !== 'setSelection');
  if (!nonSelectionSteps.length) return null;

  // Suggest peers may never lock/unlock, insert locked nodes, or forge locked props.
  if (isSuggest) {
    for (const step of nonSelectionSteps) {
      if (
        isServerLockPropTouched(step) ||
        (step.kind === 'spliceChildren' && serverTreeHasLocked(step.insert))
      ) {
        return LOCK_DENY;
      }
      if (step.kind === 'recordOp' && step.collection === 'suggestions') {
        const nextRec = isObj(step.next) ? step.next : null;
        const propsObj =
          nextRec &&
          (nextRec.props ??
            nextRec.nextProps ??
            nextRec.format ??
            nextRec.after);
        if (
          isSuggestionOnLocked(before, nextRec) ||
          (isObj(propsObj) && Object.hasOwn(propsObj, 'locked'))
        ) {
          return LOCK_DENY;
        }
      }
    }
  }

  const isPureLockToggle =
    !isSuggest && nonSelectionSteps.every(isServerLockPropOnlyStep);

  let curDoc = before;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.kind === 'setSelection') continue;

    if (isPureLockToggle && isServerLockPropOnlyStep(step)) {
      const docRoot = normalizeRoot(step.root);
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot, true) ||
        (step.next.locked === true &&
          isServerNodePendingAuthoredInsert(
            getNodeAtDoc(curDoc, step.path, docRoot)
          ))
      ) {
        return LOCK_DENY;
      }
    } else if (isServerLockPropTouched(step)) {
      return LOCK_DENY;
    } else if (step.kind === 'moveNode') {
      const fromRoot = normalizeRoot(step.fromRoot);
      const toRoot = normalizeRoot(step.toRoot);
      const toParent = step.to.slice(0, -1);
      if (
        hasServerLockedAncestor(curDoc, step.from, fromRoot) ||
        hasServerLockedAncestor(before, step.from, fromRoot) ||
        hasLockedChildren(getNodeAtDoc(curDoc, step.from, fromRoot)) ||
        (toRoot && isServerNamedRootLocked(curDoc, toRoot)) ||
        (toParent.length > 0 &&
          hasServerLockedAncestor(curDoc, toParent, toRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'rootOp') {
      const docRoot = normalizeRoot(step.root);
      if (
        (docRoot && isServerNamedRootLocked(curDoc, docRoot)) ||
        serverTreeHasLocked(getRootBlocks(curDoc, docRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'recordOp') {
      if (
        step.collection === 'suggestions' &&
        [
          step.next,
          before.records?.suggestions?.[step.id],
          curDoc.records?.suggestions?.[step.id],
        ].some((rec) => isSuggestionOnLocked(curDoc, rec))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'setProps') {
      const docRoot = normalizeRoot(step.root);
      const targetNode = getNodeAtDoc(curDoc, step.path, docRoot);
      const isIdOnly =
        Object.keys(step.next).length === 1 &&
        Object.hasOwn(step.next, 'id') &&
        (!step.prev || Object.keys(step.prev).every((k) => k === 'id'));
      if (
        !isIdOnly &&
        !isServerSetPropsExempt(step, targetNode, exemptions) &&
        (hasServerLockedAncestor(curDoc, step.path, docRoot) ||
          hasLockedChildren(targetNode))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'spliceChildren') {
      const docRoot = normalizeRoot(step.root);
      if (
        (docRoot && isServerNamedRootLocked(curDoc, docRoot)) ||
        (step.path.length > 0 &&
          hasServerLockedAncestor(curDoc, step.path, docRoot)) ||
        serverTreeHasLocked(step.removed) ||
        step.removed.some((_, r) =>
          hasServerLockedAncestor(
            curDoc,
            [...step.path, step.index + r],
            docRoot
          )
        )
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'joinNodes') {
      const docRoot = normalizeRoot(step.root);
      const prevIdx = (step.path.at(-1) ?? 0) - 1;
      const prevPath =
        prevIdx >= 0 ? [...step.path.slice(0, -1), prevIdx] : null;
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        (prevPath && hasServerLockedAncestor(curDoc, prevPath, docRoot)) ||
        hasLockedChildren(getNodeAtDoc(curDoc, step.path, docRoot))
      ) {
        return LOCK_DENY;
      }
    } else if (step.kind === 'splitNode') {
      const docRoot = normalizeRoot(step.root);
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        hasLockedChildren(
          getNodeAtDoc(curDoc, step.path, docRoot),
          step.position
        )
      ) {
        return LOCK_DENY;
      }
    } else if ('path' in step && Array.isArray(step.path)) {
      const docRoot = normalizeRoot(
        'root' in step && isString(step.root) ? step.root : undefined
      );
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) return LOCK_DENY;
    }

    if (i + 1 < steps.length) curDoc = applyStep(curDoc, step);
  }

  return null;
}

export function composeLockPolicyAdmitHook(
  editorFactory: SyncServerOptions['editor'],
  userAdmitHook: SyncServerRoomOptions['admit']
): SyncServerRoomOptions['admit'] {
  if (!editorFactory) return userAdmitHook;

  let lockPolicyConfig: {
    readonly enabled: boolean;
    readonly exemptions: readonly ServerLockExemptionSpec[];
  } | null = null;

  const getLockPolicyConfig = () => {
    if (lockPolicyConfig) return lockPolicyConfig;
    try {
      const probe = editorFactory();
      const hasLock = hasPlugin(probe, 'lock');
      const exemptions: ServerLockExemptionSpec[] = [];
      if (hasLock) {
        for (const item of facet(probe, contributionFacet)) {
          const val = item.value;
          if (
            isObj(val) &&
            (item.id === 'lock.writeExemption' ||
              (val as ServerLockExemptionSpec)[SERVER_LOCK_EXEMPTION_TAG] ===
                true)
          ) {
            exemptions.push(val);
          }
        }
      }
      probe.destroy();
      lockPolicyConfig = { enabled: hasLock, exemptions };
    } catch {
      lockPolicyConfig = { enabled: false, exemptions: [] };
    }
    return lockPolicyConfig;
  };

  return (ctx) => {
    if (
      ctx.source !== 'server' &&
      !ctx.envelope?.encryptedPayload &&
      Array.isArray(ctx.steps) &&
      ctx.steps.length > 0
    ) {
      const cfg = getLockPolicyConfig();
      if (cfg.enabled) {
        const refused = evaluateServerLockPeerAdmission(
          {
            before: ctx.before,
            ...(ctx.grant && { grant: ctx.grant }),
            steps: ctx.steps,
          },
          cfg.exemptions
        );
        if (refused) return refused;
      }
    }
    return userAdmitHook ? userAdmitHook(ctx) : { allow: true as const };
  };
}
