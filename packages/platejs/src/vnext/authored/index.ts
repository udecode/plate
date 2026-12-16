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
  getRawDocumentValue,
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
  runReadProjectionCaps,
} from '../core/commit-pipeline';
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

const NON_AUTHORED_SKIP = new Set<symbol>([AUTHORED_CAPABILITY_ID]);

function normalizeDocRoot(root?: string): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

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
    const stub: Descendant = {
      children: [{ text: '' }],
      type: '__authored_denied__',
    };
    if (preNode !== undefined) {
      // Masked visible block: keep the already-masked preNode so suggestions cannot break masking regexes.
      stubToRestore.set(stub, preNode);
    } else {
      stubToRestore.set(stub, node);
      deniedRawSet?.add(node);
    }
    return stub;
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
  let roots: Record<string, readonly Descendant[]> | undefined;
  if (rawRoots && Object.keys(rawRoots).length > 0) {
    roots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(rawRoots)) {
      if (
        !isSafeObjectKey(rKey) ||
        !Object.hasOwn(rawRoots, rKey) ||
        !preView.roots ||
        !Object.hasOwn(preView.roots, rKey)
      ) {
        continue;
      }
      const rootInfo = mapPermittedPreNodes(
        rawRoots[rKey],
        preView.roots[rKey]
      );
      permittedRoots.set(rKey, rootInfo.permitted);
      maskedRoots.set(rKey, rootInfo.maskedRawIndices);
      roots[rKey] = stubDeniedOrMaskedBlocks(
        rawRoots[rKey],
        rootInfo.permitted,
        rootInfo.maskedRawIndices,
        stubToRestore,
        deniedRawSet
      );
    }
  }
  const suggestions = readSuggestionsFromRecords(preView.records).filter(
    (s) => {
      const idx = s.path[0];
      if (idx === undefined) return false;
      const docRoot = normalizeDocRoot(s.root);
      if (docRoot === undefined) {
        return (
          mainInfo.permitted.has(idx) && !mainInfo.maskedRawIndices.has(idx)
        );
      }
      return (
        (permittedRoots.get(docRoot)?.has(idx) ?? false) &&
        !(maskedRoots.get(docRoot)?.has(idx) ?? false)
      );
    }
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
      const stub: Descendant = {
        children: [{ text: '' }],
        type: '__authored_denied__',
      };
      stubToRestore.set(stub, vNode);
      working[vIdx] = stub;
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
      const stub: Descendant = {
        children: [{ text: '' }],
        type: '__authored_denied__',
      };
      const restoreNode = isPermitted
        ? isMaskedByPre
          ? (permitted?.get(rawIdx) ?? vNode)
          : vNode
        : vNode;
      stubToRestore.set(stub, restoreNode);
      working[vIdx] = stub;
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
  const normTarget = normalizeDocRoot(targetRoot);
  const out: SuggestionRecord[] = [];
  for (const s of suggestions) {
    if (normalizeDocRoot(s.root) !== normTarget) continue;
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
    next[col] = col === 'suggestions' ? kept : records[col];
  }
  return next;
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
      let activeAuthorOverride: string | undefined;
      const remappedStepObjects = new WeakSet<Step>();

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
        const docRoot = normalizeDocRoot(root);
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
        const sugDocRoot = normalizeDocRoot(sug.root);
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
              normalizeDocRoot(other.root) === sugDocRoot &&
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
          {
            collection: 'suggestions',
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          },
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
          const steps: Step[] = current.map((sug) => ({
            collection: 'suggestions',
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          }));
          host.applySteps(steps, { origin: 'authored:reject', save: true });
        },
        rejectSuggestion: (id) => {
          if (!getVisibleLiveSuggestions().some((s) => s.id === id)) {
            return false;
          }
          const current = getLiveSuggestions();
          const sug = current.find((s) => s.id === id);
          if (!sug || isTargetLocked(sug.path, sug.root)) return false;
          const committed = host.applySteps(
            [
              {
                collection: 'suggestions',
                id: sug.id,
                kind: 'recordOp',
                next: undefined,
                prev: cloneValue(sug),
              },
            ],
            { origin: 'authored:reject', save: true }
          );
          return committed !== null;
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
          if (
            origin !== 'sync:remote' &&
            origin !== 'authored:remap' &&
            origin !== 'history:undo' &&
            origin !== 'history:redo' &&
            origin !== 'read:invalidate'
          ) {
            for (const step of draft.steps) {
              if (
                step.kind !== 'recordOp' ||
                step.collection !== 'suggestions'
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
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'authored:remap' ||
            origin === 'sync:remote' ||
            origin === 'history:undo' ||
            origin === 'history:redo' ||
            origin === 'read:invalidate'
          ) {
            return { allow: true };
          }
          if (draft.steps.every((s) => s.kind === 'setSelection')) {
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
            for (const rs of remapSteps) {
              if (rs.kind !== 'recordOp') continue;
              if (rs.next === undefined) {
                rawTx.deleteRecord('suggestions', rs.id);
              } else {
                rawTx.setRecord('suggestions', rs.id, rs.next);
              }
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
            const docRoot = normalizeDocRoot(root);
            const curRaw = applyStepsToValue(host.getValue(), tx.steps);
            return readSuggestionsFromValue(curRaw).filter(
              (s) =>
                normalizeDocRoot(s.root) === docRoot && pathEquals(s.path, path)
            );
          };

          const recordTextInsert = (
            path: Path,
            offset: number,
            text: string,
            root?: string
          ) => {
            if (text.length === 0) return;
            const docRoot = normalizeDocRoot(root);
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
                const updated: SuggestionRecord = {
                  ...resolved.target,
                  text:
                    resolved.target.text.slice(0, resolved.innerOffset) +
                    text +
                    resolved.target.text.slice(resolved.innerOffset),
                };
                allowInternalSuggestRecord = true;
                origSetRecord('suggestions', updated.id, updated);
                return;
              }
              if (resolved.kind === 'split-insert') {
                const leftText = resolved.target.text.slice(
                  0,
                  resolved.innerOffset
                );
                const rightText = resolved.target.text.slice(
                  resolved.innerOffset
                );
                allowInternalSuggestRecord = true;
                origSetRecord('suggestions', resolved.target.id, {
                  ...resolved.target,
                  text: leftText,
                });
                const midId = makeSugId(actor);
                origSetRecord('suggestions', midId, {
                  authorId: actor,
                  createdAt: nextMonotonicCreatedAt(),
                  id: midId,
                  kind: 'insert',
                  offset: resolved.target.offset,
                  path: path.slice(),
                  ...(docRoot !== undefined ? { root: docRoot } : {}),
                  text,
                });
                const rightId = makeSugId(resolved.target.authorId);
                origSetRecord('suggestions', rightId, {
                  authorId: resolved.target.authorId,
                  createdAt: nextMonotonicCreatedAt(),
                  id: rightId,
                  kind: 'insert',
                  offset: resolved.target.offset,
                  path: path.slice(),
                  ...(docRoot !== undefined ? { root: docRoot } : {}),
                  text: rightText,
                });
                return;
              }
              if (resolved.kind === 'before-insert') {
                forcedCreatedAt = resolved.target.createdAt - 1;
              }
              ({ baseOffset } = resolved);
            }
            const id = makeSugId(actor);
            const rec: SuggestionRecord = {
              authorId: actor,
              createdAt: forcedCreatedAt ?? nextMonotonicCreatedAt(),
              id,
              kind: 'insert',
              offset: baseOffset,
              path: path.slice(),
              ...(docRoot !== undefined ? { root: docRoot } : {}),
              text,
            };
            allowInternalSuggestRecord = true;
            origSetRecord('suggestions', id, rec);
          };

          const recordTextDelete = (
            path: Path,
            offset: number,
            length: number,
            root?: string
          ) => {
            if (length <= 0) return;
            const docRoot = normalizeDocRoot(root);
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
                allowInternalSuggestRecord = true;
                if (op.kind === 'shrink-insert') {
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
                  if (removed.length === 0) continue;
                  const id = makeSugId(actor);
                  origSetRecord('suggestions', id, {
                    authorId: actor,
                    createdAt: nextMonotonicCreatedAt(),
                    id,
                    kind: 'delete',
                    offset: op.baseStart,
                    path: path.slice(),
                    ...(docRoot !== undefined ? { root: docRoot } : {}),
                    text: removed,
                  });
                }
              }
              return;
            }

            const removed = leaf.text.slice(offset, offset + length);
            if (removed.length === 0) return;
            const id = makeSugId(actor);
            allowInternalSuggestRecord = true;
            origSetRecord('suggestions', id, {
              authorId: actor,
              createdAt: nextMonotonicCreatedAt(),
              id,
              kind: 'delete',
              offset,
              path: path.slice(),
              ...(docRoot !== undefined ? { root: docRoot } : {}),
              text: removed,
            });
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
            if (step.kind === 'setSelection') {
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
            host.applySteps(remapSteps, {
              origin: 'authored:remap',
              save: false,
            });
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
          const viewShiftedFromRaw =
            view.children !== rawDoc.children ||
            view.roots !== (rawDoc.roots ?? {});

          const pendingIds = new Set<string>();
          const counter = { value: 1 };

          if (!preChanged && !viewShiftedFromRaw) {
            const viewSuggestions = readSuggestionsFromRecords(view.records);
            const nextChildren = resolveInlineAuthoredNodes(
              projectAuthoredNodes(
                view.children,
                viewSuggestions,
                state.viewMode
              ),
              state.viewMode,
              pendingIds,
              counter
            );
            let nextRoots = view.roots;
            if (view.roots && Object.keys(view.roots).length > 0) {
              const projectedRoots: Record<string, readonly Descendant[]> =
                Object.create(null) as Record<string, readonly Descendant[]>;
              for (const rKey of Object.keys(view.roots)) {
                if (
                  !isSafeObjectKey(rKey) ||
                  !Object.hasOwn(view.roots, rKey)
                ) {
                  continue;
                }
                projectedRoots[rKey] = resolveInlineAuthoredNodes(
                  projectAuthoredNodes(
                    view.roots[rKey],
                    viewSuggestions,
                    state.viewMode,
                    rKey
                  ),
                  state.viewMode,
                  pendingIds,
                  counter
                );
              }
              nextRoots = projectedRoots;
            }
            return {
              ...view,
              children: nextChildren,
              roots: nextRoots,
            };
          }

          const prepared = preChanged
            ? prepareAuthoredProjection(rawDoc.children, rawDoc.roots, preView)
            : null;
          const candidateSuggestions = prepared
            ? prepared.suggestions
            : readSuggestionsFromRecords(view.records);

          const stubToRestore = new WeakMap<object, Descendant>();
          const mainPrep = prepareViewBlocksForAuthored(
            view.children,
            rawDoc.children,
            prepared ? prepared.permittedMain : null,
            prepared ? prepared.maskedMain : null,
            stubToRestore
          );
          const mainRemappedSugs = remapSuggestionsToViewIndices(
            candidateSuggestions,
            mainPrep.rawToView
          );
          const projectedMain = resolveInlineAuthoredNodes(
            projectAuthoredNodes(
              mainPrep.workingNodes,
              mainRemappedSugs,
              state.viewMode
            ),
            state.viewMode,
            pendingIds,
            counter
          );
          const nextChildren = restoreStubbedBlocks(
            projectedMain,
            stubToRestore
          );

          let nextRoots = view.roots;
          if (view.roots && Object.keys(view.roots).length > 0) {
            const projectedRoots: Record<string, readonly Descendant[]> =
              Object.create(null) as Record<string, readonly Descendant[]>;
            for (const rKey of Object.keys(view.roots)) {
              if (!isSafeObjectKey(rKey) || !Object.hasOwn(view.roots, rKey)) {
                continue;
              }
              if (prepared && !prepared.permittedRoots.has(rKey)) {
                projectedRoots[rKey] = view.roots[rKey];
                continue;
              }
              const rawRootNodes =
                rawDoc.roots && Object.hasOwn(rawDoc.roots, rKey)
                  ? rawDoc.roots[rKey]
                  : [];
              const rootPrep = prepareViewBlocksForAuthored(
                view.roots[rKey],
                rawRootNodes,
                prepared ? (prepared.permittedRoots.get(rKey) ?? null) : null,
                prepared ? (prepared.maskedRoots.get(rKey) ?? null) : null,
                stubToRestore
              );
              const rootRemappedSugs = remapSuggestionsToViewIndices(
                candidateSuggestions,
                rootPrep.rawToView,
                rKey
              );
              const resolvedRoot = resolveInlineAuthoredNodes(
                projectAuthoredNodes(
                  rootPrep.workingNodes,
                  rootRemappedSugs,
                  state.viewMode,
                  rKey
                ),
                state.viewMode,
                pendingIds,
                counter
              );
              projectedRoots[rKey] = restoreStubbedBlocks(
                resolvedRoot,
                stubToRestore
              );
            }
            nextRoots = projectedRoots;
          }
          return {
            ...view,
            children: nextChildren,
            roots: nextRoots,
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
  const seenOrigins = new WeakSet<object>();
  while (origin && typeof origin === 'object' && !seenOrigins.has(origin)) {
    seenOrigins.add(origin);
    const nextOrigin = getProjectedNodeOrigin(origin);
    if (!nextOrigin || nextOrigin === origin) break;
    origin = nextOrigin;
  }
  const originNode = isPlainRecord(origin) ? origin : rawNode;
  const inspected = rawNode;

  const marks: AuthoredMark[] = [];
  const accepted: Record<string, unknown> = {};
  let hasInlineInsert = false;
  let hasInlineDelete = false;
  let hasSettledDelete = false;

  const inlineAuthored = inspected.authored;
  if (Array.isArray(inlineAuthored)) {
    for (const entry of inlineAuthored) {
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
            !isSafeObjectKey(k) ||
            k === 'children' ||
            k === 'text' ||
            Object.hasOwn(accepted, k)
          ) {
            continue;
          }
          accepted[k] = cloneValue(entry.prev[k]);
        }
      }
      const author =
        typeof entry.author === 'string' && entry.author.length > 0
          ? entry.author
          : typeof entry.authorId === 'string' && entry.authorId.length > 0
            ? entry.authorId
            : 'anon';
      const id =
        typeof entry.id === 'string' && entry.id.length > 0
          ? entry.id
          : typeof entry.change === 'string' && entry.change.length > 0
            ? entry.change
            : undefined;
      marks.push(
        Object.freeze({
          ...(typeof entry.at === 'number' ? { at: entry.at } : {}),
          author,
          ...(typeof entry.authorId === 'string'
            ? { authorId: entry.authorId }
            : { authorId: author }),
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
        })
      );
    }
  }

  let hasBareSuggestion = inspected.suggestion === true;
  for (const key of Object.keys(inspected)) {
    if (!key.startsWith('suggestion_')) continue;
    const val = inspected[key];
    const sugId = key.slice('suggestion_'.length);
    if (val === true) {
      hasBareSuggestion = true;
      marks.push(
        Object.freeze({
          author: 'anon',
          authorId: 'anon',
          change: sugId,
          groupId: sugId,
          id: sugId,
          key,
          kind: 'insert' as const,
        })
      );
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
      typeof val.userId === 'string' && val.userId.length > 0
        ? val.userId
        : typeof val.authorId === 'string' && val.authorId.length > 0
          ? val.authorId
          : typeof val.author === 'string' && val.author.length > 0
            ? val.author
            : 'anon';
    const id = typeof val.id === 'string' && val.id.length > 0 ? val.id : sugId;
    marks.push(
      Object.freeze({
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
      })
    );
  }
  if (hasBareSuggestion && !hasInlineDelete) {
    hasInlineInsert = true;
    if (inspected.suggestion === true && marks.length === 0) {
      marks.push(
        Object.freeze({
          author: 'anon',
          authorId: 'anon',
          kind: 'insert' as const,
        })
      );
    }
  }
  if (isElementNode(inspected) && inspected.type === 'suggestion') {
    hasInlineInsert = true;
    if (marks.length === 0) {
      marks.push(
        Object.freeze({
          author: 'anon',
          authorId: 'anon',
          kind: 'insert' as const,
        })
      );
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
      const normLocRoot = normalizeDocRoot(loc.root);
      const matching = suggestions.filter(
        (s) =>
          normalizeDocRoot(s.root) === normLocRoot &&
          pathEquals(s.path, loc.path)
      );
      if (matching.length > 0) {
        let hasRecordInsert = false;
        for (const s of matching) {
          if (s.kind === 'insert' && s.text.length > 0) {
            hasRecordInsert = true;
          }
          const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
          marks.push(
            Object.freeze({
              at: s.createdAt,
              author: s.authorId,
              authorId: s.authorId,
              change: s.id,
              createdAt: s.createdAt,
              groupId,
              id: s.id,
              kind: s.kind,
            })
          );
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

function readVisibleEditorSuggestions(editor: Editor): SuggestionRecord[] {
  const readDoc = editor.read.value();
  const sugs = readSuggestionsFromRecords(readDoc.records);
  if (sugs.length === 0) return sugs;
  const rawDoc = getRawDocumentValue(editor);
  if (readDoc.children === rawDoc.children && readDoc.roots === rawDoc.roots) {
    return sugs;
  }
  const mainPerm = mapPermittedPreNodes(
    rawDoc.children,
    readDoc.children
  ).permitted;
  const rootPerms = new Map<string, ReadonlyMap<number, Descendant>>();
  if (rawDoc.roots && readDoc.roots) {
    for (const rKey of Object.keys(readDoc.roots)) {
      if (
        isSafeObjectKey(rKey) &&
        Object.hasOwn(readDoc.roots, rKey) &&
        Object.hasOwn(rawDoc.roots, rKey)
      ) {
        rootPerms.set(
          rKey,
          mapPermittedPreNodes(rawDoc.roots[rKey], readDoc.roots[rKey])
            .permitted
        );
      }
    }
  }
  return sugs.filter((s) => {
    const idx = s.path[0];
    if (idx === undefined) return false;
    const docRoot = normalizeDocRoot(s.root);
    return docRoot === undefined
      ? mainPerm.has(idx)
      : (rootPerms.get(docRoot)?.has(idx) ?? false);
  });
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
    return {
      acceptAll: () => getPort()?.acceptAll(),
      acceptSuggestion: (id: string) =>
        getPort()?.acceptSuggestion(id) ?? false,
      canRewind: (_target: AuthoredRewindTarget): boolean => false,
      change: (id: string): AuthoredChange | null => {
        const found = readVisibleEditorSuggestions(editor).find(
          (s) => s.id === id
        );
        return found ? toAuthoredChange(found) : null;
      },
      changes: (query?: AuthoredQuery): AuthoredPage => {
        let items = readVisibleEditorSuggestions(editor).map(toAuthoredChange);
        if (query?.authorId) {
          items = items.filter((c) => c.authorId === query.authorId);
        }
        if (query?.group) {
          items = items.filter(
            (c) => c.groupId === query.group || c.id === query.group
          );
        }
        if (query?.kind) {
          items = items.filter((c) => c.kind === query.kind);
        }
        if (query?.limit !== undefined) {
          items = items.slice(0, Math.max(0, query.limit));
        }
        return { cursor: null, items };
      },
      getMode: () => getPort()?.getMode() ?? 'editing',
      // Read lensed records so LensPlugin denials/redactions are never bypassed.
      getSuggestions: () => readVisibleEditorSuggestions(editor),
      getViewMode: () => getPort()?.getViewMode() ?? 'raw',
      groupDetails: (
        groupId: string,
        _options?: Readonly<{ limit?: number }>
      ): AuthoredGroupDetails | null => {
        const matches = readVisibleEditorSuggestions(editor).filter(
          (s) => s.id === groupId || s.groupId === groupId
        );
        return matches.length > 0
          ? { changes: matches.map(toAuthoredChange), parts: [] }
          : null;
      },
      groupMembers: (
        groupId: string
      ): readonly AuthoredChangeMember[] | null => {
        const matches = readVisibleEditorSuggestions(editor).filter(
          (s) => s.id === groupId || s.groupId === groupId
        );
        return matches.length > 0
          ? matches.map((s) => ({ id: s.id, incarnations: [s.id] }))
          : null;
      },
      groupOf: (changeId: string): AuthoredChangeGroup | null => {
        const all = readVisibleEditorSuggestions(editor);
        const found = all.find((s) => s.id === changeId);
        if (!found) return null;
        const targetGroupId =
          found.groupId && found.groupId.length > 0 ? found.groupId : found.id;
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
          if (Array.isArray(at)) {
            const prefix = at as readonly number[];
            let effectivePrefix: readonly number[] | null = prefix;
            if (prefix.length > 0) {
              const projBlock = children[prefix[0]];
              if (!projBlock) {
                effectivePrefix = null;
              } else {
                const rawIdx = resolveRawBlockIndex(projBlock, rawChildren);
                effectivePrefix =
                  rawIdx >= 0 ? [rawIdx, ...prefix.slice(1)] : null;
              }
            }
            list = effectivePrefix
              ? list.filter(
                  (s) =>
                    (s.root ?? 'main') === 'main' &&
                    s.path.length >= effectivePrefix.length &&
                    effectivePrefix.every((n, i) => s.path[i] === n)
                )
              : [];
          } else if (typeof at === 'string') {
            const blockIdx = children.findIndex((c, idx) => {
              if (!isElementNode(c)) return false;
              return (
                c.id === at ||
                String(editor.key(c)) === at ||
                `block-${idx}` === at
              );
            });
            const rawIdx =
              blockIdx !== -1
                ? resolveRawBlockIndex(children[blockIdx], rawChildren)
                : -1;
            if (rawIdx !== -1) {
              list = list.filter(
                (s) => (s.root ?? 'main') === 'main' && s.path[0] === rawIdx
              );
            } else {
              list = [];
            }
          }
        }
        let grouped = groupSuggestions(list, getSessionVersion());
        if (query?.groupId) {
          grouped = grouped.filter((g) => g.id === query.groupId);
        }
        return grouped;
      },
      outcome: (id: string, _incarnation?: string): AuthoredOutcome | null => {
        const found = readVisibleEditorSuggestions(editor).some(
          (s) => s.id === id
        );
        return found ? 'pending' : null;
      },
      project: (mode: 'accepted' | 'proposed'): DocumentValue => {
        const controls = EDITOR_INTERNALS.get(editor);
        const rawSession =
          controls?.getRawSession() ?? (editor.getSession() as InternalSession);
        const raw = getRawDocumentValue(editor);
        const preView = runNonAuthoredCapsAndViewLenses(editor, rawSession, {
          children: raw.children,
          meta: raw.meta ?? {},
          records: raw.records ?? {},
          roots: raw.roots ?? {},
          selection: rawSession.selection ?? null,
          storedMarks: rawSession.storedMarks ?? null,
        });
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
        const postRootsInput: Record<string, readonly Descendant[]> =
          Object.create(null) as Record<string, readonly Descendant[]>;
        if (projected.roots) {
          for (const rKey of Object.keys(projected.roots)) {
            if (isSafeObjectKey(rKey) && Object.hasOwn(projected.roots, rKey)) {
              postRootsInput[rKey] = restoreStubbedBlocks(
                projected.roots[rKey],
                prep.stubToRestore
              );
            }
          }
        }
        const postView = runNonAuthoredCapsAndViewLenses(editor, rawSession, {
          children: restoreStubbedBlocks(
            projected.children,
            prep.stubToRestore
          ),
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: postRootsInput,
          selection: preView.selection,
          storedMarks: preView.storedMarks,
        });
        const isNotDenied = (n: Descendant) =>
          walkOriginChain(n, (cur) =>
            prep.deniedRawSet.has(cur) ? true : undefined
          ) !== true;
        const finalRoots: Record<string, readonly Descendant[]> = Object.create(
          null
        ) as Record<string, readonly Descendant[]>;
        for (const rKey of Object.keys(postView.roots)) {
          if (
            isSafeObjectKey(rKey) &&
            Object.hasOwn(postView.roots, rKey) &&
            prep.permittedRoots.has(rKey)
          ) {
            finalRoots[rKey] = postView.roots[rKey].filter(isNotDenied);
          }
        }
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
      rejectAll: () => getPort()?.rejectAll(),
      rejectSuggestion: (id: string) =>
        getPort()?.rejectSuggestion(id) ?? false,
      reviewOf: (node: unknown): AuthoredReview => {
        const readDoc = editor.read.value();
        const rawDoc = getRawDocumentValue(editor);
        const controls = EDITOR_INTERNALS.get(editor);
        let maskedBlocks:
          | {
              readonly main: ReadonlySet<number>;
              readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
            }
          | undefined;
        if (controls) {
          const preView = controls.projectRawReadView(NON_AUTHORED_SKIP);
          const prep = prepareAuthoredProjection(
            rawDoc.children,
            rawDoc.roots,
            preView
          );
          if (prep.maskedMain.size > 0 || prep.maskedRoots.size > 0) {
            maskedBlocks = {
              main: prep.maskedMain,
              roots: prep.maskedRoots,
            };
          }
        }
        return computeAuthoredReview(
          rawDoc,
          readDoc,
          readVisibleEditorSuggestions(editor),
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
    return {
      decide: (
        input: AuthoredDecision | readonly AuthoredDecision[]
      ): AuthoredResult => {
        const decisions = Array.isArray(input) ? input : [input];
        const port = getPort();
        if (!port) return { ids: [], status: 'unchanged' };
        const applied: string[] = [];
        for (const decision of decisions) {
          if (decision.all) {
            const suggestions = readVisibleEditorSuggestions(editor).filter(
              (s) => !decision.authorId || s.authorId === decision.authorId
            );
            for (const s of suggestions) {
              const ok =
                decision.action === 'accept'
                  ? port.acceptSuggestion(s.id)
                  : port.rejectSuggestion(s.id);
              if (ok) applied.push(s.id);
            }
          } else if (decision.changes) {
            const visibleIds = new Set(
              readVisibleEditorSuggestions(editor).map((s) => s.id)
            );
            for (const c of decision.changes) {
              if (!visibleIds.has(c.id)) continue;
              const ok =
                decision.action === 'accept'
                  ? port.acceptSuggestion(c.id)
                  : port.rejectSuggestion(c.id);
              if (ok) applied.push(c.id);
            }
          } else if (decision.groups) {
            const visibleSuggestions = readVisibleEditorSuggestions(editor);
            const seenIds = new Set<string>();
            for (const g of decision.groups) {
              const members = visibleSuggestions.filter(
                (s) => s.id === g.id || s.groupId === g.id
              );
              for (const member of members) {
                if (seenIds.has(member.id)) continue;
                seenIds.add(member.id);
                const ok =
                  decision.action === 'accept'
                    ? port.acceptSuggestion(member.id)
                    : port.rejectSuggestion(member.id);
                if (ok) applied.push(member.id);
              }
            }
          }
        }
        return applied.length > 0
          ? { ids: applied, status: 'applied' }
          : { ids: [], status: 'unchanged' };
      },
      withdraw: (changes: readonly AuthoredChange[]): AuthoredResult => {
        const port = getPort();
        if (!port) return { ids: [], status: 'unchanged' };
        const visibleIds = new Set(
          readVisibleEditorSuggestions(editor).map((s) => s.id)
        );
        const applied: string[] = [];
        for (const c of changes) {
          if (!visibleIds.has(c.id)) continue;
          if (port.rejectSuggestion(c.id)) applied.push(c.id);
        }
        return applied.length > 0
          ? { ids: applied, status: 'applied' }
          : { ids: [], status: 'unchanged' };
      },
    };
  },
  dependencies: [SyncPlugin],
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
});

export function authored(options?: AuthoredOptions) {
  return options ? AuthoredPlugin.configure(options) : AuthoredPlugin;
}
