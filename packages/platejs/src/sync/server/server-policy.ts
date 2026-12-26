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
import { buildDocumentDiffSteps } from '../ot-primitives';
import type { WireEnvelopeV4 } from '../wire';
import { redactWireEnvelope } from './room';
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
  const minLen = Math.min(cEnd - cStart, pEnd - pStart);
  let pref = 0;
  while (
    pref < minLen &&
    canonicalText.charCodeAt(cStart + pref) ===
      projectedText.charCodeAt(pStart + pref)
  ) {
    pref += 1;
  }
  let suff = 0;
  const maxSuff = minLen - pref;
  while (
    suff < maxSuff &&
    canonicalText.charCodeAt(cEnd - 1 - suff) ===
      projectedText.charCodeAt(pEnd - 1 - suff)
  ) {
    suff += 1;
  }
  const nextCStart = cStart + pref;
  const nextCEnd = cEnd - suff;
  const nextPStart = pStart + pref;
  const nextPEnd = pEnd - suff;
  if (nextCStart === nextCEnd && nextPStart === nextPEnd) return null;
  return {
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
  const minTok = Math.min(cTokens.length, pTokens.length);
  let prefTok = 0;
  while (prefTok < minTok && cTokens[prefTok].text === pTokens[prefTok].text) {
    prefTok += 1;
  }
  let suffTok = 0;
  const maxSuffTok = minTok - prefTok;
  while (
    suffTok < maxSuffTok &&
    cTokens[cTokens.length - 1 - suffTok].text ===
      pTokens[pTokens.length - 1 - suffTok].text
  ) {
    suffTok += 1;
  }

  const cMidStart = prefTok;
  const cMidEnd = cTokens.length - suffTok;
  const pMidStart = prefTok;
  const pMidEnd = pTokens.length - suffTok;
  const m = cMidEnd - cMidStart;
  const n = pMidEnd - pMidStart;
  const cBase =
    cMidStart < cTokens.length
      ? cTokens[cMidStart].start
      : canonicalText.length;
  const cLimit = cMidEnd === cMidStart ? cBase : cTokens[cMidEnd - 1].end;
  const pBase =
    pMidStart < pTokens.length
      ? pTokens[pMidStart].start
      : projectedText.length;
  const pLimit = pMidEnd === pMidStart ? pBase : pTokens[pMidEnd - 1].end;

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
    const cText = cTokens[cMidStart + i].text;
    const row = i * cols;
    const nextRow = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (cText === pTokens[pMidStart + j].text) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const spans: MaskedSpan[] = [];
  let i = 0;
  let j = 0;
  let curCStart = cBase;
  let curPStart = pBase;
  while (i < m && j < n) {
    if (cTokens[cMidStart + i].text === pTokens[pMidStart + j].text) {
      const cTok = cTokens[cMidStart + i];
      const pTok = pTokens[pMidStart + j];
      if (curCStart < cTok.start || curPStart < pTok.start) {
        const span = refineMaskedSpan(
          canonicalText,
          projectedText,
          curCStart,
          cTok.start,
          curPStart,
          pTok.start
        );
        if (span) spans.push(span);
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
    const span = refineMaskedSpan(
      canonicalText,
      projectedText,
      curCStart,
      cLimit,
      curPStart,
      pLimit
    );
    if (span) spans.push(span);
  }
  return spans;
}

function liftProjectedOffset(
  canonicalText: string,
  projectedText: string,
  offset: number,
  deleteLength = 0
): { readonly offset: number; readonly ok: true } | { readonly ok: false } {
  if (canonicalText === projectedText) {
    return { offset, ok: true };
  }
  const spans = computeMaskedSpans(canonicalText, projectedText);
  const delEnd = offset + deleteLength;
  let delta = 0;

  for (const span of spans) {
    if (deleteLength > 0) {
      if (offset < span.pEnd && delEnd > span.pStart) {
        return { ok: false };
      }
    } else if (offset > span.pStart && offset < span.pEnd) {
      return { ok: false };
    }

    if (offset < span.pStart) {
      break;
    }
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
  const rootMappers = new Map<
    string,
    {
      readonly cNodes: readonly Descendant[];
      readonly mapPath: (path: readonly number[]) => number[];
      readonly mapTopIndex: (pIdx: number) => number;
      readonly pNodes: readonly Descendant[];
    }
  >();

  const getRootMapper = (root?: string) => {
    const key = !root || root === 'main' ? 'main' : root;
    const cached = rootMappers.get(key);
    if (cached) return cached;
    const pNodes =
      key === 'main'
        ? projectedDoc.children
        : projectedDoc.roots && Object.hasOwn(projectedDoc.roots, key)
          ? projectedDoc.roots[key]
          : undefined;
    const cNodes =
      key === 'main'
        ? canonicalDoc.children
        : canonicalDoc.roots && Object.hasOwn(canonicalDoc.roots, key)
          ? canonicalDoc.roots[key]
          : undefined;
    if (!pNodes || !cNodes) return null;
    const canIndexById = new Map<string, number>();
    for (let i = 0; i < cNodes.length; i += 1) {
      const node = cNodes[i] as Record<string, unknown>;
      if (typeof node?.id === 'string' && node.id.length > 0) {
        canIndexById.set(node.id, i);
      }
    }
    const mapTopIndex = (pIdx: number): number => {
      const pNode = pNodes[pIdx] as Record<string, unknown> | undefined;
      const mappedIdx =
        typeof pNode?.id === 'string' ? canIndexById.get(pNode.id) : undefined;
      return mappedIdx !== undefined ? mappedIdx : pIdx;
    };
    const mapPath = (path: readonly number[]): number[] =>
      path.length === 0 ? [] : [mapTopIndex(path[0]), ...path.slice(1)];
    const mapper = { cNodes, mapPath, mapTopIndex, pNodes };
    rootMappers.set(key, mapper);
    return mapper;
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
      const pLeaf = getNodeAt(mapper.pNodes, step.path);
      const cLeaf = getNodeAt(mapper.cNodes, cPath);
      if (pLeaf && isTextNode(pLeaf) && cLeaf && isTextNode(cLeaf)) {
        const mapped = liftProjectedOffset(
          cLeaf.text,
          pLeaf.text,
          step.offset,
          step.removed.length
        );
        if (!mapped.ok) return { ok: false, reason: 'grant' };
        lifted.push({ ...step, offset: mapped.offset, path: cPath });
        continue;
      }
      lifted.push({ ...step, path: cPath });
      continue;
    }
    if (
      step.kind === 'recordOp' &&
      step.collection === 'suggestions' &&
      step.next &&
      typeof step.next === 'object' &&
      !Array.isArray(step.next)
    ) {
      const sug = step.next as Record<string, unknown>;
      if (Array.isArray(sug.path) && typeof sug.offset === 'number') {
        const sugRoot = typeof sug.root === 'string' ? sug.root : undefined;
        const mapper = getRootMapper(sugRoot);
        if (mapper) {
          const pPath = sug.path as number[];
          const cPath = mapper.mapPath(pPath);
          const pLeaf = getNodeAt(mapper.pNodes, pPath);
          const cLeaf = getNodeAt(mapper.cNodes, cPath);
          let nextOffset = sug.offset;
          if (pLeaf && isTextNode(pLeaf) && cLeaf && isTextNode(cLeaf)) {
            const delLen =
              sug.kind === 'delete' && typeof sug.text === 'string'
                ? sug.text.length
                : 0;
            const mapped = liftProjectedOffset(
              cLeaf.text,
              pLeaf.text,
              sug.offset,
              delLen
            );
            if (!mapped.ok) return { ok: false, reason: 'grant' };
            nextOffset = mapped.offset;
          }
          lifted.push({
            ...step,
            next: {
              ...sug,
              offset: nextOffset,
              path: cPath,
            },
          });
          continue;
        }
      }
    }
    if (
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes'
    ) {
      const mapper = getRootMapper(step.root);
      lifted.push(mapper ? { ...step, path: mapper.mapPath(step.path) } : step);
      continue;
    }
    if (step.kind === 'moveNode') {
      const fromMapper = getRootMapper(step.fromRoot);
      const toMapper = getRootMapper(step.toRoot);
      lifted.push({
        ...step,
        from: fromMapper ? fromMapper.mapPath(step.from) : step.from,
        to: toMapper ? toMapper.mapPath(step.to) : step.to,
      });
      continue;
    }
    if (step.kind === 'spliceChildren') {
      const mapper = getRootMapper(step.root);
      if (!mapper) {
        lifted.push(step);
        continue;
      }
      if (step.path.length === 0) {
        const cIdx =
          step.index < mapper.pNodes.length
            ? mapper.mapTopIndex(step.index)
            : mapper.cNodes.length;
        lifted.push({ ...step, index: cIdx });
      } else {
        lifted.push({ ...step, path: mapper.mapPath(step.path) });
      }
      continue;
    }
    lifted.push(step);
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
    if (!baseLens) {
      return {
        checkWrite: () => ({ allow: true }),
        name: 'project-read',
        projectValue: (val) => projectRead(val, grant),
        readOnly: false,
      };
    }
    return {
      ...baseLens,
      projectValue: (val) => projectRead(baseLens.projectValue(val), grant),
    };
  };
}

export function resolvePeerLens(
  effectiveLensResolver: SyncServerRoomOptions['lens'],
  peer: RegisteredPeer,
  roomName: string
): { readonly allowed: boolean; readonly lens: EditorLensPort | null } {
  if (effectiveLensResolver) {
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
  return { allowed: true, lens: peer.conn.lens ?? null };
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
  const peerLens = resolved.lens;
  if (!peerLens) return cloneValue(committed);
  if (!beforeDoc || !afterDoc) {
    return redactWireEnvelope(committed, 'foreign-redacted');
  }
  try {
    const projBefore = peerLens.projectValue(cloneDocument(beforeDoc));
    const projAfter = peerLens.projectValue(cloneDocument(afterDoc));
    const projectedSteps = buildDocumentDiffSteps(projBefore, projAfter);
    if (projectedSteps.length > 0) {
      return {
        ...redactWireEnvelope(committed, 'self-ack-stripped'),
        ...(committed.entryMeta
          ? { entryMeta: cloneValue(committed.entryMeta) }
          : {}),
        steps: projectedSteps,
      };
    }
    const isSelfPeer =
      originPeerId !== undefined && peer.conn.id === originPeerId;
    if (!isSelfPeer) return null;
    return redactWireEnvelope(committed, 'self-ack-stripped');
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
  return (value: DocumentValue, lens?: EditorLensPort | null) => {
    if (!lens) return value;
    let views = presenceViews.get(value);
    if (!views) {
      views = new WeakMap();
      presenceViews.set(value, views);
    }
    const cached = views.get(lens);
    if (cached) return cached;
    const projected = lens.projectValue(cloneDocument(value));
    views.set(lens, projected);
    return projected;
  };
}

const SERVER_LOCK_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);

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

function isServerNodeLocked(node: Descendant | null | undefined): boolean {
  return Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function serverTreeHasLocked(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isServerNodeLocked(node) || serverTreeHasLocked(node.children)) {
      return true;
    }
  }
  return false;
}

function isServerNamedRootLocked(
  doc: DocumentValue,
  rootName: string | undefined,
  visited = new Set<string>()
): boolean {
  if (!rootName || rootName === 'main') return false;
  if (visited.has(rootName)) return false;
  visited.add(rootName);

  const searchNodes = (
    nodes: readonly Descendant[],
    ancestorLocked: boolean,
    ownerRoot?: string
  ): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const lockedHere = ancestorLocked || isServerNodeLocked(node);
      const cr = (node as { readonly childRoots?: unknown }).childRoots;
      if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
        for (const refKey of Object.values(cr as Record<string, unknown>)) {
          if (refKey === rootName) {
            if (lockedHere) return true;
            if (ownerRoot && isServerNamedRootLocked(doc, ownerRoot, visited)) {
              return true;
            }
          }
        }
      }
      if (
        node.children.length > 0 &&
        searchNodes(node.children, lockedHere, ownerRoot)
      ) {
        return true;
      }
    }
    return false;
  };

  if (searchNodes(doc.children, false, undefined)) return true;
  if (doc.roots) {
    for (const [rKey, rNodes] of Object.entries(doc.roots)) {
      if (!Array.isArray(rNodes)) continue;
      if (searchNodes(rNodes, false, rKey)) return true;
    }
  }
  return false;
}

function normalizeDocRoot(root: string | undefined): string | undefined {
  return root === 'main' ? undefined : root;
}

function hasServerLockedAncestor(
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  strictlyAbove = false
): boolean {
  const docRoot = normalizeDocRoot(root);
  if (docRoot && isServerNamedRootLocked(doc, docRoot)) return true;
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    if (isServerNodeLocked(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

function isServerLockPropTouched(step: Step): boolean {
  return (
    step.kind === 'setProps' &&
    (Object.hasOwn(step.next, 'locked') ||
      Object.hasOwn(step.prev ?? {}, 'locked'))
  );
}

function isServerLockPropOnlyStep(
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> {
  if (step.kind !== 'setProps') return false;
  const allKeys = new Set<string>([
    ...Object.keys(step.next),
    ...Object.keys(step.prev ?? {}),
  ]);
  return allKeys.size === 1 && allKeys.has('locked');
}

function isServerSetPropsExempt(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly ServerLockExemptionSpec[]
): boolean {
  if (!targetNode || !isElementNode(targetNode) || exemptions.length === 0) {
    return false;
  }
  const touched = new Set<string>([
    ...Object.keys(step.next),
    ...Object.keys(step.prev ?? {}),
  ]);
  if (touched.size === 0 || touched.has('locked')) return false;
  for (const ex of exemptions) {
    if (typeof ex.allow === 'function') {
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
      let ok = true;
      for (const k of touched) {
        if (!allowed.has(k)) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

function isServerNodePendingAuthoredInsert(
  node: Descendant | null | undefined
): boolean {
  if (!node || !isElementNode(node)) return false;
  const hasInsertMark = (target: Descendant): boolean => {
    const rec = target as Readonly<Record<string, unknown>>;
    const { authored } = rec;
    if (
      Array.isArray(authored) &&
      authored.some(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          ((entry as { readonly kind?: unknown }).kind === 'insert' ||
            (entry as { readonly kind?: unknown }).kind === 'block-insert')
      )
    ) {
      return true;
    }
    for (const key of Object.keys(rec)) {
      if (!key.startsWith('suggestion_')) continue;
      const val = rec[key];
      if (
        val &&
        typeof val === 'object' &&
        (val as { readonly type?: unknown }).type === 'insert'
      ) {
        return true;
      }
    }
    return false;
  };
  if (hasInsertMark(node)) {
    return true;
  }
  let sawText = false;
  let allTextInserted = true;
  const walk = (children: readonly Descendant[]): void => {
    for (const child of children) {
      if (isTextNode(child)) {
        if (child.text.length === 0) continue;
        sawText = true;
        if (!hasInsertMark(child)) {
          allTextInserted = false;
        }
      } else if (isElementNode(child) && !hasInsertMark(child)) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return sawText && allTextInserted;
}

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
  const deny = () =>
    ({ allow: false, code: 'block-locked', reason: 'policy' }) as const;
  const { before, grant, steps } = ctx;
  const isSuggest = grant?.access === 'suggest';

  const nonSelectionSteps = steps.filter((s) => s.kind !== 'setSelection');
  if (nonSelectionSteps.length === 0) return null;

  // Suggest peers may never lock/unlock, insert locked nodes, or forge locked props.
  if (isSuggest) {
    for (const step of nonSelectionSteps) {
      if (isServerLockPropTouched(step)) {
        return deny();
      }
      if (step.kind === 'spliceChildren' && serverTreeHasLocked(step.insert)) {
        return deny();
      }
      if (step.kind === 'recordOp' && step.collection === 'suggestions') {
        const nextRec = step.next as Record<string, unknown> | undefined;
        if (nextRec) {
          const recPath = Array.isArray(nextRec.path)
            ? (nextRec.path as Path)
            : null;
          const recRoot =
            typeof nextRec.root === 'string' ? nextRec.root : undefined;
          if (recPath && hasServerLockedAncestor(before, recPath, recRoot)) {
            return deny();
          }
          const propsObj =
            nextRec.props ??
            nextRec.nextProps ??
            nextRec.format ??
            nextRec.after;
          if (
            propsObj &&
            typeof propsObj === 'object' &&
            Object.hasOwn(propsObj, 'locked')
          ) {
            return deny();
          }
        }
      }
    }
  }

  const isPureLockToggle =
    !isSuggest && nonSelectionSteps.every(isServerLockPropOnlyStep);

  if (isPureLockToggle) {
    let curDoc = before;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (!isServerLockPropOnlyStep(step)) continue;
      const docRoot = normalizeDocRoot(step.root);
      if (hasServerLockedAncestor(curDoc, step.path, docRoot, true)) {
        return deny();
      }
      if (step.next.locked === true) {
        const target = getNodeAtDoc(curDoc, step.path, docRoot);
        if (isServerNodePendingAuthoredInsert(target)) {
          return deny();
        }
      }
      if (i + 1 < steps.length) {
        curDoc = applyStep(curDoc, step);
      }
    }
    return null;
  }

  let curDoc = before;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.kind === 'setSelection') continue;

    if (isServerLockPropTouched(step)) {
      // Combined unlock/lock with other mutations in a peer submit is refused.
      return deny();
    }

    if (step.kind === 'moveNode') {
      const fromRoot = normalizeDocRoot(step.fromRoot);
      const toRoot = normalizeDocRoot(step.toRoot);
      const movedNode = getNodeAtDoc(curDoc, step.from, fromRoot);
      if (
        hasServerLockedAncestor(curDoc, step.from, fromRoot) ||
        hasServerLockedAncestor(before, step.from, fromRoot) ||
        (movedNode &&
          isElementNode(movedNode) &&
          serverTreeHasLocked(movedNode.children))
      ) {
        return deny();
      }
      const toParent = step.to.slice(0, -1);
      if (
        (toRoot && isServerNamedRootLocked(curDoc, toRoot)) ||
        (toParent.length > 0 &&
          hasServerLockedAncestor(curDoc, toParent, toRoot))
      ) {
        return deny();
      }
    } else if (step.kind === 'rootOp') {
      const docRoot = normalizeDocRoot(step.root);
      if (docRoot && isServerNamedRootLocked(curDoc, docRoot)) return deny();
      const existing =
        step.root === 'main'
          ? curDoc.children
          : curDoc.roots && Object.hasOwn(curDoc.roots, step.root)
            ? curDoc.roots[step.root]
            : undefined;
      if (existing && serverTreeHasLocked(existing)) return deny();
    } else if (step.kind === 'recordOp') {
      if (step.collection === 'suggestions') {
        for (const rec of [
          step.next,
          before.records?.suggestions?.[step.id],
          curDoc.records?.suggestions?.[step.id],
        ]) {
          if (
            rec &&
            typeof rec === 'object' &&
            !Array.isArray(rec) &&
            Array.isArray((rec as { readonly path?: unknown }).path)
          ) {
            const sugPath = (rec as { readonly path: Path }).path;
            const sugRoot =
              typeof (rec as { readonly root?: unknown }).root === 'string'
                ? (rec as { readonly root: string }).root
                : undefined;
            if (hasServerLockedAncestor(curDoc, sugPath, sugRoot)) {
              return deny();
            }
          }
        }
      }
    } else if (step.kind === 'setProps') {
      const docRoot = normalizeDocRoot(step.root);
      const targetNode = getNodeAtDoc(curDoc, step.path, docRoot);
      const isIdOnly =
        Object.keys(step.next).length === 1 &&
        Object.hasOwn(step.next, 'id') &&
        (!step.prev || Object.keys(step.prev).every((k) => k === 'id'));
      if (
        !isIdOnly &&
        !isServerSetPropsExempt(step, targetNode, exemptions) &&
        (hasServerLockedAncestor(curDoc, step.path, docRoot) ||
          (targetNode &&
            isElementNode(targetNode) &&
            serverTreeHasLocked(targetNode.children)))
      ) {
        return deny();
      }
    } else if (step.kind === 'spliceChildren') {
      const docRoot = normalizeDocRoot(step.root);
      if (docRoot && isServerNamedRootLocked(curDoc, docRoot)) return deny();
      if (
        step.path.length > 0 &&
        hasServerLockedAncestor(curDoc, step.path, docRoot)
      ) {
        return deny();
      }
      if (step.removed.length > 0 && serverTreeHasLocked(step.removed)) {
        return deny();
      }
      for (let r = 0; r < step.removed.length; r += 1) {
        const remPath = [...step.path, step.index + r];
        if (hasServerLockedAncestor(curDoc, remPath, docRoot)) {
          return deny();
        }
      }
    } else if (step.kind === 'joinNodes') {
      const docRoot = normalizeDocRoot(step.root);
      const prevIdx = (step.path.at(-1) ?? 0) - 1;
      const prevPath =
        prevIdx >= 0 ? [...step.path.slice(0, -1), prevIdx] : null;
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        (prevPath && hasServerLockedAncestor(curDoc, prevPath, docRoot))
      ) {
        return deny();
      }
      const target = getNodeAtDoc(curDoc, step.path, docRoot);
      if (
        target &&
        isElementNode(target) &&
        serverTreeHasLocked(target.children)
      ) {
        return deny();
      }
    } else if (step.kind === 'splitNode') {
      const docRoot = normalizeDocRoot(step.root);
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) return deny();
      const target = getNodeAtDoc(curDoc, step.path, docRoot);
      if (
        target &&
        isElementNode(target) &&
        serverTreeHasLocked(target.children.slice(step.position))
      ) {
        return deny();
      }
    } else if ('path' in step && Array.isArray(step.path)) {
      const docRoot =
        'root' in step && typeof step.root === 'string' && step.root !== 'main'
          ? step.root
          : undefined;
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) {
        return deny();
      }
    }

    if (i + 1 < steps.length) {
      curDoc = applyStep(curDoc, step);
    }
  }

  return null;
}

export function composeLockPolicyAdmitHook(
  editorFactory: SyncServerOptions['editor'],
  userAdmitHook: SyncServerRoomOptions['admit']
): SyncServerRoomOptions['admit'] {
  if (!editorFactory) return userAdmitHook;

  let lockPolicyInit = false;
  let lockPolicyConfig: {
    readonly enabled: boolean;
    readonly exemptions: readonly ServerLockExemptionSpec[];
  } = { enabled: false, exemptions: [] };

  const getLockPolicyConfig = () => {
    if (lockPolicyInit) return lockPolicyConfig;
    lockPolicyInit = true;
    try {
      const probe = editorFactory();
      const hasLock = hasPlugin(probe, 'lock');
      const exemptions: ServerLockExemptionSpec[] = [];
      if (hasLock) {
        for (const item of facet(probe, contributionFacet)) {
          const val = item.value;
          if (
            val &&
            typeof val === 'object' &&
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
            ...(ctx.grant ? { grant: ctx.grant } : {}),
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
