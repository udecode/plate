import {
  applyStep,
  applyStepsToValue,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  getPlainText,
  getProjectedNodeOrigin,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
  type InternalSession,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  type Path,
  pathEquals,
  type ReadView,
  type Step,
  type Transaction,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  runReadProjectionCaps,
} from '../core/commit-pipeline';
import { normalizeRoot } from '../core/step-validate';
import { isTrustedRemoteActive } from '../core/trusted-remote';
import { SyncPlugin } from '../sync';
import {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  projectAuthoredDocument,
  projectAuthoredNodes,
  projectDocumentAuthored,
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  resolveInlineAuthoredNodes,
  type SuggestionRecord,
} from './projection';
import {
  buildRemapRecordSteps,
  planProposedDeleteOps,
  resolveProposedInsertTarget,
  seedNextSuggestionId,
  stepAffectsPositions,
} from './remap';
import type {
  AuthoredChange,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredDecision,
  AuthoredGroupDetails,
  AuthoredGroupQuery,
  AuthoredMark,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredQuery,
  AuthoredRefusal,
  AuthoredResult,
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';

export type {
  AuthoredDocumentProjection,
  AuthoredFormatProjection,
  AuthoredProjectionDiagnostic,
  SuggestionRecord,
};
export { projectAuthoredDocument, projectAuthoredNodes };
export * from './types';

export const AUTHORED_COLOR_COUNT = 7;

export function suggestionColorOf(
  authorId: string,
  options?: Readonly<{
    count?: number;
    userId?: string;
  }>
): number {
  const count = options?.count ?? AUTHORED_COLOR_COUNT;
  if (count <= 1) return 0;
  if (options?.userId !== undefined && authorId === options.userId) return 0;
  let value = 0x81_1c_9d_c5;
  for (let i = 0; i < authorId.length; i += 1) {
    value = Math.imul(value ^ authorId.charCodeAt(i), 0x01_00_01_93) >>> 0;
  }
  return options?.userId !== undefined
    ? 1 + (value % (count - 1))
    : value % count;
}

export class AuthoredPlaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthoredPlaceError';
  }
}

export function isAuthoredRefusal(
  value: unknown
): value is import('./types').AuthoredRefusal {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.code === 'generated-values' ||
      rec.code === 'unrepresentable' ||
      rec.code === 'veto') &&
    typeof rec.message === 'string' &&
    Array.isArray(rec.reasons)
  );
}

export interface AuthoredOptions {
  readonly mode?: 'editing' | 'suggesting';
  readonly viewMode?: 'accepted' | 'proposed' | 'raw';
}

export interface AuthoredState {
  mode: 'editing' | 'suggesting';
  nextSugId: number;
  viewMode: 'accepted' | 'proposed' | 'raw';
}

export interface AuthoredApi extends AuthoredPolicyPortApi {
  readonly acceptAll: () => void;
  readonly acceptSuggestion: (id: string) => boolean;
  readonly getSuggestions: () => readonly SuggestionRecord[];
  readonly getViewMode: () => 'accepted' | 'proposed' | 'raw';
  readonly rejectAll: () => void;
  readonly rejectSuggestion: (id: string) => boolean;
  readonly setMode: (mode: 'editing' | 'suggesting') => void;
  readonly setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') => void;
  readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
}

export const AUTHORED_CAPABILITY_ID = Symbol.for('platejs.vnext.authored');

function walkOriginChain<T>(
  node: unknown,
  visit: (cur: object) => T | undefined
): T | undefined {
  let cur: unknown = node;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const hit = visit(cur);
    if (hit !== undefined) return hit;
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return undefined;
}

function buildRawIndexTables(rawNodes: readonly Descendant[]) {
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const n = rawNodes[i];
    if (n && typeof n === 'object') rawIndexByRef.set(n, i);
    if (isElementNode(n) && typeof n.id === 'string' && n.id.length > 0) {
      rawIdCounts.set(n.id, (rawIdCounts.get(n.id) ?? 0) + 1);
    }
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
  const byRef = walkOriginChain(node, (cur) => {
    const idx = rawIndexByRef
      ? rawIndexByRef.get(cur)
      : rawNodes.indexOf(cur as Descendant);
    return idx !== undefined && idx >= 0 && !claimed?.has(idx)
      ? idx
      : undefined;
  });
  if (byRef !== undefined) return byRef;
  if (
    isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
  ) {
    const count = rawIdCounts
      ? (rawIdCounts.get(node.id) ?? 0)
      : rawNodes.filter((n) => isElementNode(n) && n.id === node.id).length;
    if (count === 1) {
      return rawNodes.findIndex(
        (n, i) => !claimed?.has(i) && isElementNode(n) && n.id === node.id
      );
    }
  }
  return -1;
}

function findProjectedForRawIndex(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  rawIdx: number
): Descendant | null {
  if (rawIdx < 0 || rawIdx >= rawList.length) return null;
  if (projList === rawList) return projList[rawIdx] ?? null;
  const rawNode = rawList[rawIdx];
  const rawId = isElementNode(rawNode) && rawNode.id ? rawNode.id : null;
  const rawIdUnique =
    rawId !== null &&
    rawList.filter((n) => isElementNode(n) && n.id === rawId).length === 1;
  for (const pNode of projList) {
    if (
      pNode === rawNode ||
      walkOriginChain(pNode, (cur) => (cur === rawNode ? true : undefined)) ===
        true ||
      (rawIdUnique && isElementNode(pNode) && pNode.id === rawId)
    ) {
      return pNode;
    }
  }
  if (projList.length === rawList.length) {
    const pos = projList[rawIdx];
    const posId = pos && isElementNode(pos) && pos.id ? pos.id : null;
    if (
      pos &&
      isElementNode(pos) === isElementNode(rawNode) &&
      (!isElementNode(pos) ||
        pos.type === (rawNode as { type: string }).type) &&
      (!rawId || !posId || rawId === posId)
    ) {
      return pos;
    }
  }
  return null;
}

function isRawPathVisibleUnmasked(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  path: readonly number[]
): boolean {
  if (path.length === 0) return false;
  let curRaw = rawList;
  let curProj = projList;
  let parentRaw: Descendant | null = null;
  let parentProj: Descendant | null = null;
  let matchedRaw: Descendant | null = null;
  let matchedProj: Descendant | null = null;
  for (let d = 0; d < path.length; d += 1) {
    const rawNode = curRaw[path[d]];
    const projNode = rawNode
      ? findProjectedForRawIndex(curRaw, curProj, path[d])
      : null;
    if (!rawNode || !projNode) return false;
    parentRaw = matchedRaw;
    parentProj = matchedProj;
    matchedRaw = rawNode;
    matchedProj = projNode;
    if (d + 1 < path.length) {
      if (!isElementNode(rawNode) || !isElementNode(projNode)) return false;
      curRaw = rawNode.children;
      curProj = projNode.children;
    }
  }
  if (!matchedRaw || !matchedProj) return false;
  if (isTextNode(matchedRaw)) {
    return (
      isTextNode(matchedProj) &&
      matchedProj.text === matchedRaw.text &&
      (!parentRaw ||
        !parentProj ||
        parentProj === parentRaw ||
        getPlainText([parentProj]) === getPlainText([parentRaw]))
    );
  }
  return (
    matchedProj === matchedRaw ||
    getPlainText([matchedProj]) === getPlainText([matchedRaw])
  );
}

function mapPermittedPreNodes(
  rawNodes: readonly Descendant[],
  preProjectedNodes: readonly Descendant[]
): {
  readonly maskedRawIndices: Set<number>;
  readonly permitted: Map<number, Descendant>;
} {
  const permitted = new Map<number, Descendant>();
  const maskedRawIndices = new Set<number>();
  if (preProjectedNodes === rawNodes) {
    for (let i = 0; i < rawNodes.length; i += 1) permitted.set(i, rawNodes[i]);
    return { maskedRawIndices, permitted };
  }
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawNodes);
  const claimed = new Set<number>();
  for (const pNode of preProjectedNodes) {
    const idx = resolveRawBlockIndex(
      pNode,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimed
    );
    if (idx >= 0) {
      claimed.add(idx);
      permitted.set(idx, pNode);
      if (
        pNode !== rawNodes[idx] &&
        getPlainText([pNode]) !== getPlainText([rawNodes[idx]])
      ) {
        maskedRawIndices.add(idx);
      }
    }
  }
  return { maskedRawIndices, permitted };
}

function makeStub(
  restoreNode: Descendant,
  stubToRestore: WeakMap<object, Descendant>
): Descendant {
  const stub: Descendant = {
    children: [{ text: '' }],
    type: '__authored_denied__',
  };
  stubToRestore.set(stub, restoreNode);
  return stub;
}

function stubDeniedOrMaskedBlocks(
  rawNodes: readonly Descendant[],
  permitted: ReadonlyMap<number, Descendant>,
  maskedRawIndices: ReadonlySet<number>,
  stubToRestore: WeakMap<object, Descendant>,
  deniedRawSet?: WeakSet<object>
): readonly Descendant[] {
  if (permitted.size === rawNodes.length && maskedRawIndices.size === 0) {
    return rawNodes;
  }
  return rawNodes.map((node, i) => {
    const preNode = permitted.get(i);
    if (preNode !== undefined && !maskedRawIndices.has(i)) return node;
    if (preNode === undefined) deniedRawSet?.add(node);
    // Restore the unprojected raw node so downstream lenses transform it once (never double-applied).
    return makeStub(node, stubToRestore);
  });
}

function restoreStubbedBlocks(
  nodes: readonly Descendant[],
  stubToRestore: WeakMap<object, Descendant>
): readonly Descendant[] {
  let changed = false;
  const out = nodes.map((node) => {
    const orig = walkOriginChain(node, (cur) => stubToRestore.get(cur));
    if (orig !== undefined) {
      changed = true;
      return orig;
    }
    return node;
  });
  return changed ? out : nodes;
}

function filterSuggestionsByPreView(
  rawChildren: readonly Descendant[],
  rawRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  preView: ReadView
): SuggestionRecord[] {
  return readSuggestionsFromRecords(preView.records).filter((s) => {
    const docRoot = normalizeRoot(s.root);
    if (docRoot === undefined) {
      return isRawPathVisibleUnmasked(rawChildren, preView.children, s.path);
    }
    if (
      !rawRoots ||
      !Object.hasOwn(rawRoots, docRoot) ||
      !preView.roots ||
      !Object.hasOwn(preView.roots, docRoot)
    ) {
      return false;
    }
    return isRawPathVisibleUnmasked(
      rawRoots[docRoot],
      preView.roots[docRoot],
      s.path
    );
  });
}

function prepareAuthoredProjection(
  rawChildren: readonly Descendant[],
  rawRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  preView: ReadView
) {
  const stubToRestore = new WeakMap<object, Descendant>();
  const deniedRawSet = new WeakSet<object>();
  const mainInfo = mapPermittedPreNodes(rawChildren, preView.children);
  const children = stubDeniedOrMaskedBlocks(
    rawChildren,
    mainInfo.permitted,
    mainInfo.maskedRawIndices,
    stubToRestore,
    deniedRawSet
  );
  const permittedRoots = new Map<string, ReadonlyMap<number, Descendant>>();
  const maskedRoots = new Map<string, ReadonlySet<number>>();
  const roots =
    rawRoots && Object.keys(rawRoots).length > 0
      ? mapSafeRoots(rawRoots, (rKey, nodes) => {
          if (!preView.roots || !Object.hasOwn(preView.roots, rKey)) {
            return undefined;
          }
          const rootInfo = mapPermittedPreNodes(nodes, preView.roots[rKey]);
          permittedRoots.set(rKey, rootInfo.permitted);
          maskedRoots.set(rKey, rootInfo.maskedRawIndices);
          return stubDeniedOrMaskedBlocks(
            nodes,
            rootInfo.permitted,
            rootInfo.maskedRawIndices,
            stubToRestore,
            deniedRawSet
          );
        })
      : undefined;
  const suggestions = filterSuggestionsByPreView(
    rawChildren,
    rawRoots,
    preView
  );
  return {
    children,
    deniedRawSet,
    maskedMain: mainInfo.maskedRawIndices,
    maskedRoots,
    permittedMain: mainInfo.permitted,
    permittedRoots,
    roots,
    stubToRestore,
    suggestions,
  };
}

function prepareViewBlocksForAuthored(
  viewNodes: readonly Descendant[],
  rawNodes: readonly Descendant[],
  permitted: ReadonlyMap<number, Descendant> | null,
  maskedRawIndices: ReadonlySet<number> | null,
  stubToRestore: WeakMap<object, Descendant>
): {
  readonly rawToView: ReadonlyMap<number, number>;
  readonly workingNodes: readonly Descendant[];
} {
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawNodes);
  const claimed = new Set<number>();
  const rawToView = new Map<number, number>();
  let needsClone = false;
  const working: Descendant[] = new Array(viewNodes.length);

  for (let vIdx = 0; vIdx < viewNodes.length; vIdx += 1) {
    const vNode = viewNodes[vIdx];
    const rawIdx = resolveRawBlockIndex(
      vNode,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimed
    );
    if (rawIdx < 0) {
      needsClone = true;
      working[vIdx] = makeStub(vNode, stubToRestore);
      continue;
    }
    claimed.add(rawIdx);
    const rawNode = rawNodes[rawIdx];
    const isPermitted = permitted === null || permitted.has(rawIdx);
    const isMaskedByPre = maskedRawIndices?.has(rawIdx) ?? false;
    const isMaskedInView =
      vNode !== rawNode && getPlainText([vNode]) !== getPlainText([rawNode]);
    if (!isPermitted || isMaskedByPre || isMaskedInView) {
      needsClone = true;
      working[vIdx] = makeStub(vNode, stubToRestore);
      continue;
    }
    rawToView.set(rawIdx, vIdx);
    working[vIdx] = vNode;
  }

  return {
    rawToView,
    workingNodes: needsClone ? working : viewNodes,
  };
}

function remapSuggestionsToViewIndices(
  suggestions: readonly SuggestionRecord[],
  rawToView: ReadonlyMap<number, number>,
  targetRoot?: string
): SuggestionRecord[] {
  const normTarget = normalizeRoot(targetRoot);
  const out: SuggestionRecord[] = [];
  for (const s of suggestions) {
    if (normalizeRoot(s.root) !== normTarget) continue;
    const rawIdx = s.path[0];
    if (rawIdx === undefined) continue;
    const viewIdx = rawToView.get(rawIdx);
    if (viewIdx === undefined) continue;
    out.push(
      viewIdx === rawIdx ? s : { ...s, path: [viewIdx, ...s.path.slice(1)] }
    );
  }
  return out;
}

function filterRecordsSuggestions(
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  allowedSuggestions: readonly SuggestionRecord[]
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  if (!Object.hasOwn(records, 'suggestions')) return records;
  const kept: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const s of allowedSuggestions) kept[s.id] = s;
  const next: Record<string, Readonly<Record<string, unknown>>> = Object.create(
    null
  ) as Record<string, Readonly<Record<string, unknown>>>;
  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions') {
      if (allowedSuggestions.length > 0) next[col] = kept;
    } else {
      next[col] = records[col];
    }
  }
  return next;
}

function mapSafeRoots(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  fn: (
    key: string,
    nodes: readonly Descendant[]
  ) => readonly Descendant[] | undefined
): Record<string, readonly Descendant[]> {
  const out = Object.create(null) as Record<string, readonly Descendant[]>;
  if (!roots) return out;
  for (const rKey of Object.keys(roots)) {
    if (!isSafeObjectKey(rKey) || !Object.hasOwn(roots, rKey)) continue;
    const next = fn(rKey, roots[rKey]);
    if (next !== undefined) out[rKey] = next;
  }
  return out;
}

function firstNonEmptyString(...vals: unknown[]): string | undefined {
  for (const v of vals) {
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

function makeDeleteSuggestionStep(sug: SuggestionRecord): Step {
  return {
    collection: 'suggestions',
    id: sug.id,
    kind: 'recordOp',
    next: undefined,
    prev: cloneValue(sug),
  };
}

function isLockPropOnlySetProps(step: Step): boolean {
  if (step.kind !== 'setProps') return false;
  const nextKeys = Object.keys(step.next);
  if (nextKeys.length === 0 || !nextKeys.every((k) => k === 'locked')) {
    return false;
  }
  return !step.prev || Object.keys(step.prev).every((k) => k === 'locked');
}

export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    createSessionState: (host) => {
      const state: AuthoredState = {
        mode: options.mode ?? 'editing',
        nextSugId: seedNextSuggestionId(host.getValue()),
        viewMode: options.viewMode ?? 'raw',
      };
      let lastTimestamp = 0;
      let allowInternalSuggestRecord = false;
      let inInternalRemap = false;
      let activeAuthorOverride: string | undefined;
      const remappedStepObjects = new WeakSet<Step>();
      const trustedRemapSteps = new WeakSet<Step>();

      const currentAuthorId = (): string =>
        activeAuthorOverride ?? host.userId ?? 'anon';

      const nextMonotonicCreatedAt = (): number => {
        const now = Date.now();
        lastTimestamp = Math.max(now, lastTimestamp + 1);
        return lastTimestamp;
      };

      const isTargetLocked = (path: Path, root?: string): boolean => {
        const lockPort = host.getPort(LockPolicyPort);
        if (!lockPort) return false;
        const docRoot = normalizeRoot(root);
        return (
          lockPort.isRootLocked(docRoot) ||
          (docRoot !== undefined && lockPort.isRootLocked('main')) ||
          lockPort.isPathLocked(path, docRoot)
        );
      };

      const runPreLens = (view: ReadView): ReadView | null =>
        host.projectOtherReadCaps
          ? host.projectOtherReadCaps(view, AUTHORED_CAPABILITY_ID)
          : null;

      const getLiveSuggestions = (): SuggestionRecord[] =>
        readSuggestionsFromValue(host.getValue());

      const getVisibleLiveSuggestions = (): SuggestionRecord[] => {
        const raw = host.getValue();
        const rawView: ReadView = {
          children: raw.children,
          meta: raw.meta ?? {},
          records: raw.records ?? {},
          roots: raw.roots ?? {},
          selection: null,
          storedMarks: null,
        };
        const preView = runPreLens(rawView);
        if (!preView || preView === rawView) return getLiveSuggestions();
        return prepareAuthoredProjection(raw.children, raw.roots, preView)
          .suggestions;
      };

      const buildAcceptSteps = (
        sug: SuggestionRecord,
        allSuggestions: readonly SuggestionRecord[]
      ): Step[] => {
        const sugDocRoot = normalizeRoot(sug.root);
        const spliceStep: Step =
          sug.kind === 'insert'
            ? {
                insert: sug.text,
                kind: 'spliceText',
                offset: sug.offset,
                path: sug.path,
                removed: '',
                ...(sugDocRoot !== undefined ? { root: sugDocRoot } : {}),
              }
            : {
                insert: '',
                kind: 'spliceText',
                offset: sug.offset,
                path: sug.path,
                removed: sug.text,
                ...(sugDocRoot !== undefined ? { root: sugDocRoot } : {}),
              };
        const afterSplice = applyStep(host.getValue(), spliceStep);
        const skipIds = new Set<string>([sug.id]);
        // Preserve deterministic projection order when accepting same-offset inserts out of order:
        // earlier inserts at the exact same offset remain BEFORE the newly accepted text (left-sticky).
        if (sug.kind === 'insert') {
          for (const other of allSuggestions) {
            if (
              other.id !== sug.id &&
              other.kind === 'insert' &&
              normalizeRoot(other.root) === sugDocRoot &&
              other.offset === sug.offset &&
              pathEquals(other.path, sug.path) &&
              (other.createdAt < sug.createdAt ||
                (other.createdAt === sug.createdAt && other.id < sug.id))
            ) {
              skipIds.add(other.id);
            }
          }
        }
        return [
          spliceStep,
          makeDeleteSuggestionStep(sug),
          ...buildRemapRecordSteps(
            allSuggestions,
            [spliceStep],
            afterSplice,
            skipIds
          ),
        ];
      };

      const api: AuthoredApi = {
        acceptAll: () => {
          const initial = getVisibleLiveSuggestions();
          for (const item of initial) {
            const visible = getVisibleLiveSuggestions();
            if (!visible.some((s) => s.id === item.id)) continue;
            const current = getLiveSuggestions();
            const live = current.find((s) => s.id === item.id);
            if (!live || isTargetLocked(live.path, live.root)) continue;
            try {
              const steps = buildAcceptSteps(live, current);
              host.applySteps(steps, { origin: 'authored:accept', save: true });
            } catch {
              // Skip stale suggestion without dropping the remaining ones
            }
          }
        },
        acceptSuggestion: (id) => {
          if (!getVisibleLiveSuggestions().some((s) => s.id === id)) {
            return false;
          }
          const current = getLiveSuggestions();
          const sug = current.find((s) => s.id === id);
          if (!sug || isTargetLocked(sug.path, sug.root)) return false;
          const steps = buildAcceptSteps(sug, current);
          const committed = host.applySteps(steps, {
            origin: 'authored:accept',
            save: true,
          });
          return committed !== null;
        },
        getMode: () => state.mode,
        getSuggestions: () => getVisibleLiveSuggestions(),
        getViewMode: () => state.viewMode,
        project: (value: DocumentValue, mode: 'accepted' | 'proposed') =>
          projectDocumentAuthored(
            value,
            readSuggestionsFromValue(value),
            mode,
            true
          ).document,
        rejectAll: () => {
          const current = getVisibleLiveSuggestions().filter(
            (sug) => !isTargetLocked(sug.path, sug.root)
          );
          if (current.length === 0) return;
          host.applySteps(current.map(makeDeleteSuggestionStep), {
            origin: 'authored:reject',
            save: true,
          });
        },
        rejectSuggestion: (id) => {
          if (!getVisibleLiveSuggestions().some((s) => s.id === id)) {
            return false;
          }
          const sug = getLiveSuggestions().find((s) => s.id === id);
          if (!sug || isTargetLocked(sug.path, sug.root)) return false;
          return (
            host.applySteps([makeDeleteSuggestionStep(sug)], {
              origin: 'authored:reject',
              save: true,
            }) !== null
          );
        },
        setMode: (mode) => {
          if (state.mode === mode) return;
          state.mode = mode;
          host.invalidateRead?.();
        },
        setViewMode: (viewMode) => {
          if (state.viewMode === viewMode) return;
          state.viewMode = viewMode;
          host.invalidateRead?.();
        },
        withAuthor: <T>(authorId: string, fn: () => T): T => {
          const prev = activeAuthorOverride;
          activeAuthorOverride = authorId;
          try {
            return fn();
          } finally {
            activeAuthorOverride = prev;
          }
        },
      };

      host.registerPort(AuthoredPolicyPort, api);

      return {
        api,
        beforeCommit: (draft) => {
          const { origin } = draft.meta;
          const isTrustedRemote =
            origin === 'sync:remote' && isTrustedRemoteActive(host);
          const isTrustedRemap = inInternalRemap && origin === 'authored:remap';
          if (
            !isTrustedRemote &&
            !isTrustedRemap &&
            origin !== 'read:invalidate'
          ) {
            for (const step of draft.steps) {
              if (
                step.kind !== 'recordOp' ||
                step.collection !== 'suggestions' ||
                trustedRemapSteps.has(step)
              ) {
                continue;
              }
              const targets = [
                step.next,
                draft.before.records?.suggestions?.[step.id],
              ];
              for (const rec of targets) {
                if (
                  rec &&
                  typeof rec === 'object' &&
                  !Array.isArray(rec) &&
                  Array.isArray((rec as { readonly path?: unknown }).path)
                ) {
                  const sugPath = (rec as { readonly path: Path }).path;
                  const sugRoot =
                    typeof (rec as { readonly root?: unknown }).root ===
                    'string'
                      ? (rec as { readonly root: string }).root
                      : undefined;
                  if (isTargetLocked(sugPath, sugRoot)) {
                    return { allow: false, reason: 'block-locked' };
                  }
                }
              }
            }
          }
          if (state.mode !== 'suggesting') return { allow: true };
          if (
            isTrustedRemote ||
            isTrustedRemap ||
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'history:undo' ||
            origin === 'history:redo' ||
            origin === 'read:invalidate'
          ) {
            return { allow: true };
          }
          if (
            draft.steps.every(
              (s) => s.kind === 'setSelection' || isLockPropOnlySetProps(s)
            )
          ) {
            return { allow: true };
          }
          if (
            allowInternalSuggestRecord &&
            draft.steps.every(
              (s) =>
                s.kind === 'setSelection' ||
                (s.kind === 'recordOp' && s.collection === 'suggestions')
            )
          ) {
            return { allow: true };
          }
          return {
            allow: false,
            reason: 'authored-suggesting-direct-write-denied',
          };
        },
        interceptTx: (rawTx, next) => {
          if (state.mode !== 'suggesting') {
            const beforeValue = host.getValue();
            const beforeSuggestions = readSuggestionsFromValue(beforeValue);
            next();
            if (beforeSuggestions.length === 0) return;
            const recordedSteps = rawTx.steps;
            if (!recordedSteps.some(stepAffectsPositions)) return;

            const explicitlyTouched = new Set<string>();
            for (const step of recordedSteps) {
              if (
                step.kind === 'recordOp' &&
                step.collection === 'suggestions'
              ) {
                explicitlyTouched.add(step.id);
              }
            }
            const afterRaw = applyStepsToValue(beforeValue, recordedSteps);
            const remapSteps = buildRemapRecordSteps(
              beforeSuggestions,
              recordedSteps,
              afterRaw,
              explicitlyTouched
            );
            const beforeRemapLen = rawTx.steps.length;
            for (const rs of remapSteps) {
              if (rs.kind !== 'recordOp') continue;
              if (rs.next === undefined) {
                rawTx.deleteRecord('suggestions', rs.id);
              } else {
                rawTx.setRecord('suggestions', rs.id, rs.next);
              }
            }
            for (let i = beforeRemapLen; i < rawTx.steps.length; i += 1) {
              trustedRemapSteps.add(rawTx.steps[i]);
            }
            for (const step of rawTx.steps) {
              remappedStepObjects.add(step);
            }
            return;
          }

          type MutableTx = {
            -readonly [K in keyof Transaction]: Transaction[K];
          };
          const tx = rawTx as MutableTx;
          const origSetRecord = tx.setRecord;
          const origDeleteRecord = tx.deleteRecord;
          const origPushStep = tx.pushStep;

          const makeSugId = (actorOverride?: string): string => {
            const actor = actorOverride ?? currentAuthorId();
            const live = applyStepsToValue(host.getValue(), tx.steps);
            const existing = live.records?.suggestions;
            const seeded = seedNextSuggestionId(live);
            if (seeded > state.nextSugId) state.nextSugId = seeded;
            for (let attempt = 0; attempt < 16; attempt += 1) {
              const candidate = `sug_${actor}_${state.nextSugId}`;
              state.nextSugId += 1;
              if (!existing || !Object.hasOwn(existing, candidate)) {
                return candidate;
              }
            }
            return `sug_${actor}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          };

          const getTxSuggestions = (
            path: Path,
            root?: string
          ): SuggestionRecord[] => {
            const docRoot = normalizeRoot(root);
            const curRaw = applyStepsToValue(host.getValue(), tx.steps);
            return readSuggestionsFromValue(curRaw).filter(
              (s) =>
                normalizeRoot(s.root) === docRoot && pathEquals(s.path, path)
            );
          };

          const makeSugRecord = (
            actor: string,
            kind: 'delete' | 'insert',
            offset: number,
            path: Path,
            text: string,
            docRoot?: string,
            createdAt = nextMonotonicCreatedAt()
          ): SuggestionRecord => ({
            authorId: actor,
            createdAt,
            id: makeSugId(actor),
            kind,
            offset,
            path: path.slice(),
            ...(docRoot !== undefined ? { root: docRoot } : {}),
            text,
          });
          const writeNewSug = (
            actor: string,
            kind: 'delete' | 'insert',
            offset: number,
            path: Path,
            text: string,
            docRoot?: string,
            createdAt?: number
          ) => {
            const rec = makeSugRecord(
              actor,
              kind,
              offset,
              path,
              text,
              docRoot,
              createdAt
            );
            allowInternalSuggestRecord = true;
            origSetRecord('suggestions', rec.id, rec);
          };

          const recordTextInsert = (
            path: Path,
            offset: number,
            text: string,
            root?: string
          ) => {
            if (text.length === 0) return;
            const docRoot = normalizeRoot(root);
            const baseLeaf = getNodeAtDoc(host.getValue(), path, docRoot);
            if (!baseLeaf || !isTextNode(baseLeaf)) return;
            const baseText = baseLeaf.text;
            const actor = currentAuthorId();
            let baseOffset = Math.max(0, Math.min(offset, baseText.length));
            let forcedCreatedAt: number | undefined;
            if (state.viewMode === 'proposed') {
              const resolved = resolveProposedInsertTarget(
                baseText,
                offset,
                getTxSuggestions(path, docRoot),
                actor
              );
              if (resolved.kind === 'inside-insert') {
                allowInternalSuggestRecord = true;
                origSetRecord('suggestions', resolved.target.id, {
                  ...resolved.target,
                  text:
                    resolved.target.text.slice(0, resolved.innerOffset) +
                    text +
                    resolved.target.text.slice(resolved.innerOffset),
                });
                return;
              }
              if (resolved.kind === 'split-insert') {
                allowInternalSuggestRecord = true;
                origSetRecord('suggestions', resolved.target.id, {
                  ...resolved.target,
                  text: resolved.target.text.slice(0, resolved.innerOffset),
                });
                writeNewSug(
                  actor,
                  'insert',
                  resolved.target.offset,
                  path,
                  text,
                  docRoot
                );
                writeNewSug(
                  resolved.target.authorId,
                  'insert',
                  resolved.target.offset,
                  path,
                  resolved.target.text.slice(resolved.innerOffset),
                  docRoot
                );
                return;
              }
              if (resolved.kind === 'before-insert') {
                forcedCreatedAt = resolved.target.createdAt - 1;
              }
              ({ baseOffset } = resolved);
            }
            writeNewSug(
              actor,
              'insert',
              baseOffset,
              path,
              text,
              docRoot,
              forcedCreatedAt
            );
          };

          const recordTextDelete = (
            path: Path,
            offset: number,
            length: number,
            root?: string
          ) => {
            if (length <= 0) return;
            const docRoot = normalizeRoot(root);
            const leaf = getNodeAtDoc(host.getValue(), path, docRoot);
            if (!leaf || !isTextNode(leaf)) return;
            const actor = currentAuthorId();

            if (state.viewMode === 'proposed') {
              const plan = planProposedDeleteOps(
                leaf.text,
                offset,
                length,
                getTxSuggestions(path, docRoot)
              );
              for (const op of plan) {
                if (op.kind === 'shrink-insert') {
                  allowInternalSuggestRecord = true;
                  if (op.nextText.length === 0) {
                    origDeleteRecord('suggestions', op.target.id);
                  } else {
                    origSetRecord('suggestions', op.target.id, {
                      ...op.target,
                      text: op.nextText,
                    });
                  }
                } else {
                  const removed = leaf.text.slice(op.baseStart, op.baseEnd);
                  if (removed.length > 0) {
                    writeNewSug(
                      actor,
                      'delete',
                      op.baseStart,
                      path,
                      removed,
                      docRoot
                    );
                  }
                }
              }
              return;
            }

            const removed = leaf.text.slice(offset, offset + length);
            if (removed.length > 0) {
              writeNewSug(actor, 'delete', offset, path, removed, docRoot);
            }
          };

          const savedEntries: Array<[keyof MutableTx, unknown]> = [];
          const overrideMethod = <K extends keyof MutableTx>(
            key: K,
            fn: MutableTx[K]
          ) => {
            savedEntries.push([key, tx[key]]);
            tx[key] = fn;
          };

          const noop = () => {};
          overrideMethod('insertText', recordTextInsert);
          overrideMethod('deleteText', recordTextDelete);
          for (const k of [
            'insertNodes',
            'removeNodes',
            'setLeafMarks',
            'setNodeProps',
            'splitNode',
            'splitLeaf',
            'joinNodes',
            'moveNode',
            'createRoot',
            'deleteRoot',
            'setMeta',
            'setRecord',
            'deleteRecord',
            'setStoredMarks',
          ] as const) {
            overrideMethod(k, noop as MutableTx[typeof k]);
          }
          overrideMethod('pushStep', (step) => {
            if (step.kind === 'setSelection' || isLockPropOnlySetProps(step)) {
              origPushStep(step);
              return;
            }
            if (step.kind === 'spliceText') {
              if (step.removed.length > 0) {
                recordTextDelete(
                  step.path,
                  step.offset,
                  step.removed.length,
                  step.root
                );
              }
              if (step.insert.length > 0) {
                recordTextInsert(
                  step.path,
                  step.offset,
                  step.insert,
                  step.root
                );
              }
            }
          });

          try {
            next();
          } finally {
            for (const [key, orig] of savedEntries) {
              (tx as unknown as Record<string, unknown>)[key] = orig;
            }
          }
        },
        onAbort: () => {
          allowInternalSuggestRecord = false;
        },
        onCommit: (commit) => {
          allowInternalSuggestRecord = false;
          if (commit.steps.some((step) => remappedStepObjects.has(step))) {
            return;
          }
          const { origin } = commit.meta;
          if (
            origin === 'authored:remap' ||
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'read:invalidate' ||
            origin === 'history:undo' ||
            origin === 'history:redo'
          ) {
            return;
          }
          if (!commit.steps.some(stepAffectsPositions)) return;
          const liveSuggestions = readSuggestionsFromValue(commit.after);
          if (liveSuggestions.length === 0) return;

          const explicitlyTouched = new Set<string>();
          for (const step of commit.steps) {
            if (step.kind === 'recordOp' && step.collection === 'suggestions') {
              explicitlyTouched.add(step.id);
            }
          }
          const remapSteps = buildRemapRecordSteps(
            liveSuggestions,
            commit.steps,
            commit.after,
            explicitlyTouched
          );
          if (remapSteps.length > 0) {
            inInternalRemap = true;
            try {
              host.applySteps(remapSteps, {
                origin: 'authored:remap',
                save: false,
              });
            } finally {
              inInternalRemap = false;
            }
          }
        },
        projectRead: (view) => {
          if (state.viewMode === 'raw') return view;
          const rawDoc = host.getValue();
          const rawView: ReadView = {
            children: rawDoc.children,
            meta: rawDoc.meta ?? {},
            records: rawDoc.records ?? {},
            roots: rawDoc.roots ?? {},
            selection: view.selection,
            storedMarks: view.storedMarks,
          };
          const preView = runPreLens(rawView);
          const preChanged = preView !== null && preView !== rawView;
          const viewRootsEmpty =
            !view.roots || Object.keys(view.roots).length === 0;
          const rawRootsEmpty =
            !rawDoc.roots || Object.keys(rawDoc.roots).length === 0;
          const viewShiftedFromRaw =
            view.children !== rawDoc.children ||
            (!(viewRootsEmpty && rawRootsEmpty) && view.roots !== rawDoc.roots);

          const activeViewMode = state.viewMode;
          const pendingIds = new Set<string>();
          const counter = { value: 1 };
          const projectList = (
            nodes: readonly Descendant[],
            sugs: readonly SuggestionRecord[],
            rootKey?: string
          ) =>
            resolveInlineAuthoredNodes(
              projectAuthoredNodes(nodes, sugs, activeViewMode, rootKey),
              activeViewMode,
              pendingIds,
              counter
            );

          if (!preChanged && !viewShiftedFromRaw) {
            const viewSugs = readSuggestionsFromRecords(view.records);
            return {
              ...view,
              children: projectList(view.children, viewSugs),
              roots: viewRootsEmpty
                ? view.roots
                : mapSafeRoots(view.roots, (rKey, nodes) =>
                    projectList(nodes, viewSugs, rKey)
                  ),
            };
          }

          const prepared = preChanged
            ? prepareAuthoredProjection(rawDoc.children, rawDoc.roots, preView)
            : null;
          const candidateSuggestions = prepared
            ? prepared.suggestions
            : readSuggestionsFromRecords(view.records);
          const stubToRestore = new WeakMap<object, Descendant>();
          const projectGuardedList = (
            viewNodes: readonly Descendant[],
            rawNodes: readonly Descendant[],
            perm: ReadonlyMap<number, Descendant> | null,
            masked: ReadonlySet<number> | null,
            rootKey?: string
          ) => {
            const prep = prepareViewBlocksForAuthored(
              viewNodes,
              rawNodes,
              perm,
              masked,
              stubToRestore
            );
            return restoreStubbedBlocks(
              projectList(
                prep.workingNodes,
                remapSuggestionsToViewIndices(
                  candidateSuggestions,
                  prep.rawToView,
                  rootKey
                ),
                rootKey
              ),
              stubToRestore
            );
          };
          return {
            ...view,
            children: projectGuardedList(
              view.children,
              rawDoc.children,
              prepared?.permittedMain ?? null,
              prepared?.maskedMain ?? null
            ),
            records: prepared
              ? filterRecordsSuggestions(view.records, prepared.suggestions)
              : view.records,
            roots: viewRootsEmpty
              ? view.roots
              : mapSafeRoots(view.roots, (rKey, nodes) =>
                  prepared && !prepared.permittedRoots.has(rKey)
                    ? nodes
                    : projectGuardedList(
                        nodes,
                        rawDoc.roots && Object.hasOwn(rawDoc.roots, rKey)
                          ? rawDoc.roots[rKey]
                          : [],
                        prepared?.permittedRoots.get(rKey) ?? null,
                        prepared?.maskedRoots.get(rKey) ?? null,
                        rKey
                      )
                ),
          };
        },
        state,
      };
    },
    hookMask:
      HOOK_BEFORE_COMMIT |
      HOOK_INTERCEPT_TX |
      HOOK_ON_COMMIT |
      HOOK_PROJECT_READ,
    id: AUTHORED_CAPABILITY_ID,
    priority: 20,
  };
}

const DEFAULT_AUTHORED_OPTIONS: AuthoredOptions = {
  mode: 'editing',
  viewMode: 'raw',
};

function findNodePathInTree(
  nodes: readonly Descendant[],
  target: object,
  prefix: readonly number[] = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    const path = [...prefix, i];
    if (cur === target) return path;
    if (isElementNode(cur)) {
      const hit = findNodePathInTree(cur.children, target, path);
      if (hit) return hit;
    }
  }
  return null;
}

function findNodeLocationInDoc(
  doc: DocumentValue,
  node: object
): { readonly path: Path; readonly root?: string } | null {
  const mainHit = findNodePathInTree(doc.children, node);
  if (mainHit) return { path: mainHit };
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      const hit = findNodePathInTree(doc.roots[rootKey], node);
      if (hit) return { path: hit, root: rootKey };
    }
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function computeAuthoredReview(
  rawDoc: DocumentValue,
  readDoc: DocumentValue,
  suggestions: readonly SuggestionRecord[],
  viewMode: 'accepted' | 'proposed' | 'raw',
  rawNode: unknown,
  maskedBlocks?: {
    readonly main: ReadonlySet<number>;
    readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
  }
): AuthoredReview {
  if (!isPlainRecord(rawNode)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      hidden: false,
      marks: Object.freeze([]),
    });
  }
  // Follow projection origin chains ONLY to locate records.suggestions in rawDoc;
  // read inline authored / suggestion_* marks and `prev` strictly from `rawNode`
  // so sensitivity-lens redactions are never unwrapped.
  let origin: unknown = rawNode;
  walkOriginChain(rawNode, (cur) => {
    origin = cur;
    return undefined;
  });
  const originNode = isPlainRecord(origin) ? origin : rawNode;
  const inspected = rawNode;

  const marks: AuthoredMark[] = [];
  const pushMark = (mark: AuthoredMark) => {
    marks.push(Object.freeze(mark));
  };
  const accepted: Record<string, unknown> = {};
  let hasInlineInsert = false;
  let hasInlineDelete = false;
  let hasSettledDelete = false;

  if (Array.isArray(inspected.authored)) {
    for (const entry of inspected.authored) {
      if (!isPlainRecord(entry)) continue;
      const { kind } = entry;
      if (
        kind !== 'insert' &&
        kind !== 'delete' &&
        kind !== 'format' &&
        kind !== 'update' &&
        kind !== 'unwrap'
      ) {
        continue;
      }
      if (kind === 'insert') hasInlineInsert = true;
      if (kind === 'delete') {
        hasInlineDelete = true;
        if (entry.settled === true || entry.hidden === true) {
          hasSettledDelete = true;
        }
      }
      if (
        (kind === 'update' || kind === 'format') &&
        isPlainRecord(entry.prev)
      ) {
        for (const k of Object.keys(entry.prev)) {
          if (
            isSafeObjectKey(k) &&
            k !== 'children' &&
            k !== 'text' &&
            !Object.hasOwn(accepted, k)
          ) {
            accepted[k] = cloneValue(entry.prev[k]);
          }
        }
      }
      const author =
        firstNonEmptyString(entry.author, entry.authorId) ?? 'anon';
      const id = firstNonEmptyString(entry.id, entry.change);
      pushMark({
        ...(typeof entry.at === 'number' ? { at: entry.at } : {}),
        author,
        authorId: typeof entry.authorId === 'string' ? entry.authorId : author,
        ...(id ? { change: id, id } : {}),
        ...(typeof entry.createdAt === 'number'
          ? { createdAt: entry.createdAt }
          : {}),
        ...(typeof entry.groupId === 'string'
          ? { groupId: entry.groupId }
          : id
            ? { groupId: id }
            : {}),
        ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
        kind,
        ...(typeof entry.move === 'string' ? { move: entry.move } : {}),
      });
    }
  }

  let hasBareSuggestion = inspected.suggestion === true;
  for (const key of Object.keys(inspected)) {
    if (!key.startsWith('suggestion_')) continue;
    const val = inspected[key];
    const sugId = key.slice('suggestion_'.length);
    if (val === true) {
      hasBareSuggestion = true;
      pushMark({
        author: 'anon',
        authorId: 'anon',
        change: sugId,
        groupId: sugId,
        id: sugId,
        key,
        kind: 'insert',
      });
      continue;
    }
    if (!isPlainRecord(val)) continue;
    const rawType = val.type;
    if (rawType !== 'insert' && rawType !== 'delete' && rawType !== 'update') {
      continue;
    }
    if (rawType === 'insert') hasInlineInsert = true;
    if (rawType === 'delete') hasInlineDelete = true;
    const author =
      firstNonEmptyString(val.userId, val.authorId, val.author) ?? 'anon';
    const id = firstNonEmptyString(val.id) ?? sugId;
    pushMark({
      author,
      authorId: author,
      change: id,
      ...(typeof val.createdAt === 'number'
        ? { createdAt: val.createdAt }
        : {}),
      groupId: id,
      id,
      key,
      kind: rawType,
    });
  }
  const isBareEl = isElementNode(inspected) && inspected.type === 'suggestion';
  if ((hasBareSuggestion && !hasInlineDelete) || isBareEl) {
    hasInlineInsert = true;
    if (marks.length === 0 && (isBareEl || inspected.suggestion === true)) {
      pushMark({ author: 'anon', authorId: 'anon', kind: 'insert' });
    }
  }

  let coversFullLeafDelete = false;
  if (suggestions.length > 0) {
    const loc =
      (originNode !== rawNode
        ? findNodeLocationInDoc(rawDoc, originNode)
        : null) ??
      findNodeLocationInDoc(rawDoc, rawNode) ??
      findNodeLocationInDoc(readDoc, rawNode) ??
      (originNode !== rawNode
        ? findNodeLocationInDoc(readDoc, originNode)
        : null);
    if (loc) {
      const normLocRoot = normalizeRoot(loc.root);
      const matching = suggestions.filter(
        (s) =>
          normalizeRoot(s.root) === normLocRoot && pathEquals(s.path, loc.path)
      );
      if (matching.length > 0) {
        let hasRecordInsert = false;
        for (const s of matching) {
          if (s.kind === 'insert' && s.text.length > 0) hasRecordInsert = true;
          pushMark({
            at: s.createdAt,
            author: s.authorId,
            authorId: s.authorId,
            change: s.id,
            createdAt: s.createdAt,
            groupId: s.groupId || s.id,
            id: s.id,
            kind: s.kind,
          });
        }
        const blockIdx = loc.path[0];
        const isBlockMasked =
          blockIdx !== undefined &&
          (normLocRoot === undefined
            ? (maskedBlocks?.main.has(blockIdx) ?? false)
            : (maskedBlocks?.roots.get(normLocRoot)?.has(blockIdx) ?? false));
        const isLeafRedacted =
          isBlockMasked ||
          (originNode !== rawNode &&
            isTextNode(originNode) &&
            isTextNode(rawNode) &&
            rawNode.text.length > 0 &&
            originNode.text !== rawNode.text &&
            viewMode === 'raw');
        const lengthLeaf = isTextNode(originNode) ? originNode : rawNode;
        if (!isLeafRedacted && isTextNode(lengthLeaf) && !hasRecordInsert) {
          const textLen = lengthLeaf.text.length;
          if (textLen > 0) {
            const delIntervals = matching
              .filter((s) => s.kind === 'delete')
              .map((s) => ({
                end: Math.min(textLen, Math.max(0, s.offset) + s.text.length),
                start: Math.max(0, Math.min(textLen, s.offset)),
              }))
              .filter((iv) => iv.end > iv.start)
              .sort((a, b) => a.start - b.start || a.end - b.end);
            let covered = 0;
            for (const iv of delIntervals) {
              if (iv.start <= covered && iv.end > covered) {
                covered = iv.end;
              }
            }
            if (covered >= textLen) coversFullLeafDelete = true;
          }
        }
      }
    }
  }

  const hidden =
    hasSettledDelete ||
    (viewMode === 'proposed' && (hasInlineDelete || coversFullLeafDelete)) ||
    (viewMode === 'accepted' && hasInlineInsert);

  return Object.freeze({
    accepted: Object.freeze(accepted),
    hidden,
    marks: Object.freeze(marks),
  });
}

function groupSuggestions(
  suggestions: readonly SuggestionRecord[],
  sessionVersion: number
): AuthoredChangeGroup[] {
  const buckets = new Map<
    string,
    {
      authorId: string;
      changeCount: number;
      createdAt: number;
      id: string;
    }
  >();
  for (const s of suggestions) {
    const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
    const existing = buckets.get(groupId);
    if (existing) {
      existing.changeCount += 1;
      if (s.createdAt < existing.createdAt) existing.createdAt = s.createdAt;
    } else {
      buckets.set(groupId, {
        authorId: s.authorId,
        changeCount: 1,
        createdAt: s.createdAt,
        id: groupId,
      });
    }
  }
  const rev = Math.max(1, sessionVersion);
  return [...buckets.values()].map((b) =>
    Object.freeze({
      authorId: b.authorId,
      changeCount: b.changeCount,
      createdAt: b.createdAt,
      id: b.id,
      revision: rev,
    })
  );
}

function collectViewLensesAndSkipIds(editor: Editor) {
  const controls = EDITOR_INTERNALS.get(editor);
  const scopeChain = controls?.getViewScopeChain?.() ?? [];
  const viewLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<(typeof scopeChain)[number]['lens']> =>
      Boolean(l)
    );
  const skipCapIds = new Set<symbol>([AUTHORED_CAPABILITY_ID]);
  for (const lens of viewLenses) {
    if (lens.capabilityId) skipCapIds.add(lens.capabilityId);
    const caps = lens.plugin?.spec?.capabilities;
    if (Array.isArray(caps)) {
      for (const c of caps) skipCapIds.add(c.id);
    } else if (typeof caps === 'function') {
      for (const c of caps(lens.plugin?.defaultOptions ?? {})) {
        skipCapIds.add(c.id);
      }
    }
  }
  return { controls, skipCapIds, viewLenses };
}

function runNonAuthoredCapsAndViewLenses(
  editor: Editor,
  rawSession: InternalSession,
  inputView: ReadView
): ReadView {
  const { skipCapIds, viewLenses } = collectViewLensesAndSkipIds(editor);
  let out = runReadProjectionCaps(
    rawSession,
    inputView,
    editor.kit.capabilities,
    skipCapIds
  );
  for (const lens of viewLenses) {
    const lensDoc = lens.projectValue({
      children: out.children,
      ...(Object.keys(out.meta).length > 0 ? { meta: out.meta } : {}),
      ...(Object.keys(out.records).length > 0 ? { records: out.records } : {}),
      ...(Object.keys(out.roots).length > 0 ? { roots: out.roots } : {}),
    });
    out = {
      children: lensDoc.children,
      meta: lensDoc.meta ?? {},
      records: lensDoc.records ?? {},
      roots: lensDoc.roots ?? {},
      selection: out.selection,
      storedMarks: out.storedMarks,
    };
  }
  return out;
}

function readPreAuthoredView(editor: Editor): {
  readonly preView: ReadView;
  readonly rawDoc: DocumentValue;
  readonly rawSession: InternalSession;
} {
  const controls = EDITOR_INTERNALS.get(editor);
  const rawSession =
    controls?.getRawSession() ?? (editor.getSession() as InternalSession);
  const rawDoc = getRawDocumentValue(editor);
  const rawView: ReadView = {
    children: rawDoc.children,
    meta: rawDoc.meta ?? {},
    records: rawDoc.records ?? {},
    roots: rawDoc.roots ?? {},
    selection: rawSession.selection ?? null,
    storedMarks: rawSession.storedMarks ?? null,
  };
  return {
    preView: runNonAuthoredCapsAndViewLenses(editor, rawSession, rawView),
    rawDoc,
    rawSession,
  };
}

function readVisibleEditorSuggestions(editor: Editor): SuggestionRecord[] {
  const { preView, rawDoc } = readPreAuthoredView(editor);
  const sugs = readSuggestionsFromRecords(preView.records);
  if (sugs.length === 0) return sugs;
  if (preView.children === rawDoc.children && preView.roots === rawDoc.roots) {
    return sugs;
  }
  return filterSuggestionsByPreView(rawDoc.children, rawDoc.roots, preView);
}

export const AuthoredPlugin = definePlugin({
  api: ({ editor }) => {
    const getPort = () =>
      editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
    const getSessionVersion = (): number => {
      const session =
        EDITOR_INTERNALS.get(editor)?.getRawSession() ??
        (editor.getSession() as
          | { docVersion?: number; version?: number }
          | undefined);
      if (typeof session?.docVersion === 'number') {
        return Math.max(1, session.docVersion);
      }
      return typeof session?.version === 'number' && session.version > 0
        ? session.version
        : 1;
    };
    const toAuthoredChange = (s: SuggestionRecord): AuthoredChange => {
      const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
      return {
        authorId: s.authorId,
        createdAt: s.createdAt,
        groupId,
        id: s.id,
        incarnations: [s.id],
        kind: s.kind,
        path: s.path,
        ranges: [
          {
            anchor: {
              offset: s.offset,
              path: s.path,
              ...(s.root !== undefined ? { root: s.root } : {}),
            },
            focus: {
              offset: s.offset + s.text.length,
              path: s.path,
              ...(s.root !== undefined ? { root: s.root } : {}),
            },
          },
        ],
        revision: getSessionVersion(),
        text: s.text,
      };
    };
    const matchGroup = (groupId: string) =>
      readVisibleEditorSuggestions(editor).filter(
        (s) => s.id === groupId || s.groupId === groupId
      );
    return {
      acceptAll: () => {
        const port = getPort();
        if (!port) return;
        for (const item of readVisibleEditorSuggestions(editor)) {
          if (
            readVisibleEditorSuggestions(editor).some((s) => s.id === item.id)
          ) {
            port.acceptSuggestion(item.id);
          }
        }
      },
      acceptSuggestion: (id: string) =>
        readVisibleEditorSuggestions(editor).some((s) => s.id === id)
          ? (getPort()?.acceptSuggestion(id) ?? false)
          : false,
      canRewind: (_target: AuthoredRewindTarget): boolean => false,
      change: (id: string): AuthoredChange | null => {
        const found = readVisibleEditorSuggestions(editor).find(
          (s) => s.id === id
        );
        return found ? toAuthoredChange(found) : null;
      },
      changes: (query?: AuthoredQuery): AuthoredPage => {
        let items = readVisibleEditorSuggestions(editor)
          .filter(
            (s) =>
              (!query?.authorId || s.authorId === query.authorId) &&
              (!query?.group ||
                (s.groupId || s.id) === query.group ||
                s.id === query.group) &&
              (!query?.kind || s.kind === query.kind)
          )
          .map(toAuthoredChange);
        if (query?.limit !== undefined) {
          items = items.slice(0, Math.max(0, query.limit));
        }
        return { cursor: null, items };
      },
      getMode: () => getPort()?.getMode() ?? 'editing',
      getSuggestions: () => readVisibleEditorSuggestions(editor),
      getViewMode: () => getPort()?.getViewMode() ?? 'raw',
      groupDetails: (
        groupId: string,
        options?: { readonly limit?: number }
      ): AuthoredGroupDetails | null => {
        const matches = matchGroup(groupId);
        if (matches.length === 0) return null;
        const limited =
          options?.limit !== undefined
            ? matches.slice(0, Math.max(0, options.limit))
            : matches;
        return { changes: limited.map(toAuthoredChange), parts: [] };
      },
      groupMembers: (
        groupId: string
      ): readonly AuthoredChangeMember[] | null => {
        const matches = matchGroup(groupId);
        return matches.length > 0
          ? matches.map((s) => ({ id: s.id, incarnations: [s.id] }))
          : null;
      },
      groupOf: (changeId: string): AuthoredChangeGroup | null => {
        const all = readVisibleEditorSuggestions(editor);
        const found = all.find((s) => s.id === changeId);
        if (!found) return null;
        const targetGroupId = found.groupId || found.id;
        return (
          groupSuggestions(all, getSessionVersion()).find(
            (g) => g.id === targetGroupId
          ) ?? null
        );
      },
      groups: (query?: AuthoredGroupQuery): readonly AuthoredChangeGroup[] => {
        let list = readVisibleEditorSuggestions(editor);
        if (query?.authorId) {
          list = list.filter((s) => s.authorId === query.authorId);
        }
        if (query?.at !== undefined) {
          const { at } = query;
          const children = editor.read.children();
          const rawChildren = getRawDocumentValue(editor).children;
          let effectivePrefix: readonly number[] | null = null;
          if (Array.isArray(at)) {
            const prefix = at as readonly number[];
            if (prefix.length === 0) {
              effectivePrefix = [];
            } else {
              const projBlock = children[prefix[0]];
              const rawIdx = projBlock
                ? resolveRawBlockIndex(projBlock, rawChildren)
                : -1;
              if (rawIdx >= 0) effectivePrefix = [rawIdx, ...prefix.slice(1)];
            }
          } else if (typeof at === 'string') {
            const blockIdx = children.findIndex(
              (c, idx) =>
                isElementNode(c) &&
                (c.id === at ||
                  String(editor.key(c)) === at ||
                  `block-${idx}` === at)
            );
            const rawIdx =
              blockIdx !== -1
                ? resolveRawBlockIndex(children[blockIdx], rawChildren)
                : -1;
            if (rawIdx !== -1) effectivePrefix = [rawIdx];
          }
          list = effectivePrefix
            ? list.filter(
                (s) =>
                  (s.root ?? 'main') === 'main' &&
                  s.path.length >= effectivePrefix.length &&
                  effectivePrefix.every((n, i) => s.path[i] === n)
              )
            : [];
        }
        const grouped = groupSuggestions(list, getSessionVersion());
        return query?.groupId
          ? grouped.filter((g) => g.id === query.groupId)
          : grouped;
      },
      outcome: (id: string): AuthoredOutcome | null =>
        readVisibleEditorSuggestions(editor).some((s) => s.id === id)
          ? 'pending'
          : null,
      project: (mode: 'accepted' | 'proposed'): DocumentValue => {
        const {
          preView,
          rawDoc: raw,
          rawSession,
        } = readPreAuthoredView(editor);
        const prep = prepareAuthoredProjection(
          raw.children,
          raw.roots,
          preView
        );
        const allowedRecords = filterRecordsSuggestions(
          preView.records,
          prep.suggestions
        );
        const port = getPort();
        const docWithAllowedRecords: DocumentValue = {
          children: prep.children,
          ...(raw.meta && Object.keys(raw.meta).length > 0
            ? { meta: raw.meta }
            : {}),
          ...(Object.keys(allowedRecords).length > 0
            ? { records: allowedRecords }
            : {}),
          ...(prep.roots && Object.keys(prep.roots).length > 0
            ? { roots: prep.roots }
            : {}),
        };
        const projected = port
          ? port.project(docWithAllowedRecords, mode)
          : docWithAllowedRecords;
        const postView = runNonAuthoredCapsAndViewLenses(editor, rawSession, {
          children: restoreStubbedBlocks(
            projected.children,
            prep.stubToRestore
          ),
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: mapSafeRoots(projected.roots, (_k, nodes) =>
            restoreStubbedBlocks(nodes, prep.stubToRestore)
          ),
          selection: preView.selection,
          storedMarks: preView.storedMarks,
        });
        const isNotDenied = (n: Descendant) =>
          walkOriginChain(n, (cur) =>
            prep.deniedRawSet.has(cur) ? true : undefined
          ) !== true;
        const finalRoots = mapSafeRoots(postView.roots, (rKey, nodes) =>
          prep.permittedRoots.has(rKey) ? nodes.filter(isNotDenied) : undefined
        );
        return {
          children: postView.children.filter(isNotDenied),
          ...(Object.keys(postView.meta).length > 0
            ? { meta: postView.meta }
            : {}),
          ...(Object.keys(postView.records).length > 0
            ? { records: postView.records }
            : {}),
          ...(Object.keys(finalRoots).length > 0 ? { roots: finalRoots } : {}),
        };
      },
      rejectAll: () => {
        const port = getPort();
        if (!port) return;
        const visible = readVisibleEditorSuggestions(editor);
        if (visible.length === 0) return;
        if (
          visible.length ===
          readSuggestionsFromValue(getRawDocumentValue(editor)).length
        ) {
          port.rejectAll();
          return;
        }
        for (const item of visible) {
          port.rejectSuggestion(item.id);
        }
      },
      rejectSuggestion: (id: string) =>
        readVisibleEditorSuggestions(editor).some((s) => s.id === id)
          ? (getPort()?.rejectSuggestion(id) ?? false)
          : false,
      reviewOf: (node: unknown): AuthoredReview => {
        const readDoc = editor.read.value();
        const { preView, rawDoc } = readPreAuthoredView(editor);
        const prep = prepareAuthoredProjection(
          rawDoc.children,
          rawDoc.roots,
          preView
        );
        const maskedBlocks =
          prep.maskedMain.size > 0 || prep.maskedRoots.size > 0
            ? { main: prep.maskedMain, roots: prep.maskedRoots }
            : undefined;
        return computeAuthoredReview(
          rawDoc,
          readDoc,
          filterSuggestionsByPreView(rawDoc.children, rawDoc.roots, preView),
          getPort()?.getViewMode() ?? 'raw',
          node,
          maskedBlocks
        );
      },
      setMode: (mode: 'editing' | 'suggesting') => getPort()?.setMode(mode),
      setView: (next: AuthoredView): void => {
        if ('preview' in next && next.preview !== undefined) {
          getPort()?.setViewMode(next.preview);
        } else if ('intent' in next && next.intent !== undefined) {
          getPort()?.setViewMode('raw');
          getPort()?.setMode(
            next.intent === 'propose' ? 'suggesting' : 'editing'
          );
        }
      },
      setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') =>
        getPort()?.setViewMode(viewMode),
      subscribeRefusals:
        (_listener: (refusal: AuthoredRefusal) => void): (() => void) =>
        () => {},
      view: (): AuthoredView => {
        const vm = getPort()?.getViewMode() ?? 'raw';
        if (vm === 'accepted' || vm === 'proposed') {
          return { preview: vm };
        }
        const mode = getPort()?.getMode() ?? 'editing';
        return mode === 'suggesting'
          ? { intent: 'propose' }
          : { intent: 'edit' };
      },
      viewBlocks: (
        _target: AuthoredViewBlockTarget
      ): readonly AuthoredViewBlock[] => [],
    };
  },
  capabilities: (options) => [createAuthoredCapability(options)],
  commands: ({ editor }) => {
    const getPort = () =>
      editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
    const applyDecisionId = (
      port: AuthoredApi,
      action: 'accept' | 'reject',
      id: string,
      applied: string[]
    ) => {
      if (
        action === 'accept'
          ? port.acceptSuggestion(id)
          : port.rejectSuggestion(id)
      ) {
        applied.push(id);
      }
    };
    const decide = (
      input: AuthoredDecision | readonly AuthoredDecision[]
    ): AuthoredResult => {
      const decisions = Array.isArray(input) ? input : [input];
      const port = getPort();
      if (!port) return { ids: [], status: 'unchanged' };
      const applied: string[] = [];
      for (const decision of decisions) {
        const visible = readVisibleEditorSuggestions(editor);
        if (decision.all) {
          for (const s of visible) {
            if (!decision.authorId || s.authorId === decision.authorId) {
              applyDecisionId(port, decision.action, s.id, applied);
            }
          }
        } else if (decision.changes) {
          const visibleIds = new Set(visible.map((s) => s.id));
          for (const c of decision.changes) {
            if (visibleIds.has(c.id)) {
              applyDecisionId(port, decision.action, c.id, applied);
            }
          }
        } else if (decision.groups) {
          const seenIds = new Set<string>();
          for (const g of decision.groups) {
            for (const m of visible) {
              if ((m.id === g.id || m.groupId === g.id) && !seenIds.has(m.id)) {
                seenIds.add(m.id);
                applyDecisionId(port, decision.action, m.id, applied);
              }
            }
          }
        }
      }
      return applied.length > 0
        ? { ids: applied, status: 'applied' }
        : { ids: [], status: 'unchanged' };
    };
    return {
      decide,
      withdraw: (changes: readonly AuthoredChange[]): AuthoredResult =>
        decide({ action: 'reject', changes }),
    };
  },
  dependencies: [SyncPlugin],
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
});

export function authored(options?: AuthoredOptions) {
  return options ? AuthoredPlugin.configure(options) : AuthoredPlugin;
}
