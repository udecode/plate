import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';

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
  type ElementNode,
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
  type NodeKey,
  type Path,
  PathApi,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  type ReadView,
  sameValue,
  type Selection,
  SelectionApi,
  type Step,
  type TextNode,
  type Transaction,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  runReadProjectionCaps,
} from '../core/commit-pipeline';
import { inputStages } from '../core/input-stages';
import { countWork } from '../core/ports';
import { StandardSurfacesPlugin } from '../core/standard-surfaces';
import { normalizeRoot } from '../core/step-validate';
import { invertSteps } from '../core/steps';
import { isTrustedRemoteActive } from '../core/trusted-remote';
import { SyncPlugin } from '../sync';
import {
  wrapProjectedTransaction,
  getEditorViewAuthored,
  isEditorViewComposing,
  onEditorViewCompositionEnd,
  setEditorViewAuthored,
  type ViewAuthoredState,
} from '../view/editor-view';
import { applyAuthoredEdit, isSuggestingModeActive } from './authored-input';
import {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  movedElementIds,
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
import { AuthoredTx } from './tx';
import type {
  AuthoredBlockResolutionOption,
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredChangePart,
  AuthoredChangesDelta,
  AuthoredComparisonImportResult,
  AuthoredConflict,
  AuthoredDecision,
  AuthoredGroupDetails,
  AuthoredGroupPart,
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
export { projectAuthoredNodes };
export * from './types';

const GRID_DELETED_MESSAGE =
  'This edit is inside or across a table, row or column whose deletion is pending; decide that table, row or column first.';
const GRID_PENDING_MESSAGE =
  'Review cannot hold this table change because it conflicts with a pending row, column, or column-width suggestion on the same target. Decide its pending change first.';
const GRID_UNSUPPORTED_MESSAGE =
  'Review cannot hold this table change: Suggesting cannot move a row, add or remove a single cell, merge or split cells, or edit a table with merged cells yet. Switch to Editing to make it.';
const GRID_CONTAINER_MESSAGE =
  'Review cannot hold adding, deleting, wrapping or unwrapping a block that holds a table. Switch to Editing to change it.';
const GRID_REPLAY_MESSAGE =
  'Review cannot hold this table undo or redo because another edit or decision changed the table since that step.';

export { projectAuthoredDocument };

const DECIDE_NON_PROGRESS_ABORT = new Error('authored.decideNonProgressAbort');

function parseSingleVerdictOutcome(
  entry: unknown
): 'accepted' | 'contested' | 'rejected' | null {
  if (entry === 'accepted' || entry === 'accept') return 'accepted';
  if (entry === 'rejected' || entry === 'reject') return 'rejected';
  if (entry === 'contested') return 'contested';
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    const raw =
      rec.outcome ?? rec.verdict ?? rec.status ?? rec.action ?? rec.decision;
    if (raw === 'accepted' || raw === 'accept') return 'accepted';
    if (raw === 'rejected' || raw === 'reject') return 'rejected';
    if (raw === 'contested') return 'contested';
  }
  return null;
}

function readVerdictOutcomeFromMap(
  verdicts: Readonly<Record<string, unknown>>,
  id: string
): 'accepted' | 'contested' | 'rejected' | null {
  let hasAccepted = false;
  let hasRejected = false;
  let hasContested = false;
  const record = (parsed: 'accepted' | 'contested' | 'rejected' | null) => {
    if (parsed === 'contested') hasContested = true;
    else if (parsed === 'accepted') hasAccepted = true;
    else if (parsed === 'rejected') hasRejected = true;
  };
  if (Object.hasOwn(verdicts, id)) {
    record(parseSingleVerdictOutcome(verdicts[id]));
  }
  for (const [k, val] of Object.entries(verdicts)) {
    if (
      k === `${id}:accepted` ||
      k === `${id}:rejected` ||
      k === `${id}:contested`
    ) {
      record(parseSingleVerdictOutcome(val));
      continue;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      if (rec.change === id || rec.changeId === id || rec.groupId === id) {
        record(parseSingleVerdictOutcome(rec));
      }
    }
  }
  if (hasContested || (hasAccepted && hasRejected)) return 'contested';
  if (hasAccepted) return 'accepted';
  if (hasRejected) return 'rejected';
  return null;
}

function nodesHaveAnyInlineAuthored(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (Object.hasOwn(node, 'authored') || Object.hasOwn(node, 'suggestion')) {
      return true;
    }
    for (const key of Object.keys(node)) {
      if (key.startsWith('suggestion_')) return true;
    }
    if (isElementNode(node) && nodesHaveAnyInlineAuthored(node.children)) {
      return true;
    }
  }
  return false;
}

function docHasAnyInlineAuthored(doc: DocumentValue): boolean {
  if (nodesHaveAnyInlineAuthored(doc.children)) return true;
  if (doc.roots) {
    for (const rKey of Object.keys(doc.roots)) {
      if (
        isSafeObjectKey(rKey) &&
        Object.hasOwn(doc.roots, rKey) &&
        nodesHaveAnyInlineAuthored(doc.roots[rKey])
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasAnyRecordSuggestions(doc: DocumentValue): boolean {
  const sugs = doc.records?.suggestions;
  if (!sugs || typeof sugs !== 'object') return false;
  for (const k of Object.keys(sugs)) {
    if (isSafeObjectKey(k)) return true;
  }
  return false;
}

function stepIntroducesInlineAuthored(step: Step): boolean {
  if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
    for (const k of Object.keys(step.next)) {
      if (isReviewMarkKey(k)) return true;
    }
    return false;
  }
  if (step.kind === 'spliceChildren') {
    return step.insert.length > 0 && nodesHaveAnyInlineAuthored(step.insert);
  }
  if (step.kind === 'rootOp') {
    return (
      step.op === 'create' &&
      step.next !== undefined &&
      nodesHaveAnyInlineAuthored(step.next)
    );
  }
  return false;
}

function countDocElements(doc: DocumentValue): number {
  let count = 0;
  const walk = (nodes: readonly Descendant[]): void => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      count += 1;
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const rKey of Object.keys(doc.roots)) {
      if (isSafeObjectKey(rKey) && Object.hasOwn(doc.roots, rKey)) {
        walk(doc.roots[rKey]);
      }
    }
  }
  return count;
}

/** Default number of palette slots for authored suggestion colors. */
export const AUTHORED_COLOR_COUNT = 7;

/** Maps an author identifier to a deterministic suggestion color index. */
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

/** Error thrown when an authored change references an invalid document place. */
export class AuthoredPlaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthoredPlaceError';
  }
}

/** Checks whether a value is a structured authored refusal payload. */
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

/** Configuration options for the authored suggestions capability and plugin. */
export interface AuthoredOptions {
  readonly authorId?: string | (() => string | undefined);
  readonly createChangeId?: () => string;
  readonly inlineReview?: boolean;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: 'editing' | 'suggesting';
  readonly now?: () => number;
  readonly vetoes?: boolean;
  readonly viewMode?: 'accepted' | 'proposed' | 'raw';
}

/** Mutable session state tracking authored mode, view mode, and suggestion IDs. */
export interface AuthoredState {
  mode: 'editing' | 'suggesting';
  nextSugId: number;
  viewMode: 'accepted' | 'proposed' | 'raw';
}

/** Options passed when activating a transaction-scoped authored proposal. */
export interface AuthoredProposeOptions {
  readonly changeId?: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly id?: string;
}

/** Outcome returned when rewinding authored changes to a target. */
export type AuthoredRewindResult = Readonly<{
  reason?: string;
  status: 'applied' | 'blocked' | 'busy' | 'empty';
}>;

/** Public API surface for managing authored suggestions and review modes. */
export interface AuthoredApi extends AuthoredPolicyPortApi {
  readonly acceptAll: () => void;
  readonly acceptSuggestion: (id: string) => boolean;
  readonly activateTxPropose?: (opts?: AuthoredProposeOptions) => string;
  readonly canRewind?: (target?: AuthoredRewindTarget) => boolean;
  readonly getSuggestions: () => readonly SuggestionRecord[];
  readonly getViewMode: () => 'accepted' | 'proposed' | 'raw';
  readonly refreshRead?: () => void;
  readonly rejectAll: () => void;
  readonly rejectSuggestion: (id: string) => boolean;
  readonly reviewOf?: (node: unknown) => AuthoredReview;
  readonly rewind?: (target?: AuthoredRewindTarget) => AuthoredRewindResult;
  readonly setAuthor?: (authorId?: string) => void;
  readonly setMode: (mode: 'editing' | 'suggesting') => void;
  readonly setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') => void;
  readonly subscribeRefusals?: (
    listener: (refusal: AuthoredRefusal) => void
  ) => () => void;
  readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
  readonly withDecidingBypass?: <T>(fn: () => T) => T;
  readonly withViewAuthored?: <T>(view: ViewAuthoredState, fn: () => T) => T;
}

/** Unique symbol identifying the authored suggestions capability slot. */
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
  records: ReadView['records'],
  allowedSuggestions: readonly SuggestionRecord[]
): ReadView['records'] {
  if (!Object.hasOwn(records, 'suggestions')) return records;
  const kept: Record<string, Readonly<Record<string, unknown>>> = Object.create(
    null
  ) as Record<string, Readonly<Record<string, unknown>>>;
  for (const s of allowedSuggestions) kept[s.id] = s;
  const next: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  > = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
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

interface PasteTracker {
  active: number;
  pendingHtml: number;
}

const PORT_PASTE_STATE = new WeakMap<AuthoredApi, PasteTracker>();

function isReviewMarkKey(key: string): boolean {
  return (
    key === 'authored' || key === 'suggestion' || key.startsWith('suggestion_')
  );
}

function getAuthoredEntries(
  node: unknown
): ReadonlyArray<Record<string, unknown>> {
  if (!node || typeof node !== 'object') return [];
  const raw = (node as Record<string, unknown>).authored;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> =>
    isPlainRecord(item)
  );
}

function hasAuthoredKind(node: unknown, kind: string): boolean {
  return getAuthoredEntries(node).some((entry) => entry.kind === kind);
}

function isStruckNode(node: unknown): boolean {
  return hasAuthoredKind(node, 'delete');
}

function compositionPoint(
  editor: Editor,
  point: Point,
  text: string,
  root?: string
) {
  if (
    !PathApi.hasPrevious(point.path) ||
    !isStruckNode(editor.read.node(point.path, root))
  ) {
    return point;
  }
  const path = PathApi.previous(point.path);
  const before = editor.read.node(path, root);
  if (!isTextNode(before) || isStruckNode(before)) return point;
  const source = before.text + text;
  return editor.kit.inputRules.some(
    ({ on, match }) =>
      (on ?? 'insert') === 'insert' && match && source.match(match)
  )
    ? { path, offset: before.text.length }
    : point;
}

function isSingleTextElement(
  editor: Editor | undefined,
  type: string
): boolean {
  if (!editor) return false;
  for (const entry of editor.kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            {
              readonly content?: {
                readonly allowed?: { readonly kind?: string };
                readonly max?: number;
              };
            }
          >;
        }
      | undefined;
    const elSpec =
      rawSchema?.elements && Object.hasOwn(rawSchema.elements, type)
        ? rawSchema.elements[type]
        : undefined;
    if (
      elSpec?.content &&
      typeof elSpec.content === 'object' &&
      elSpec.content.allowed?.kind === 'text' &&
      elSpec.content.max === 1
    ) {
      return true;
    }
  }
  return false;
}

function isVoidElementLike(
  editor: Editor | undefined,
  node: Descendant
): boolean {
  if (!isElementNode(node)) return false;
  if (editor?.kit.schema.isVoid(node.type)) return true;
  if (editor) {
    for (const entry of editor.kit.pluginsOrdered) {
      const rawSchema = entry.handle.spec.schema as
        | { readonly elements?: Record<string, { readonly void?: unknown }> }
        | undefined;
      const elSpec =
        rawSchema?.elements && Object.hasOwn(rawSchema.elements, node.type)
          ? rawSchema.elements[node.type]
          : undefined;
      if (elSpec && Boolean(elSpec.void)) return true;
    }
  }
  return (
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    node.children[0].text === '' &&
    node.type !== 'paragraph' &&
    node.type !== 'p' &&
    node.type !== 'code'
  );
}

function isTableElement(
  node: unknown
): node is ElementNode & { readonly type: 'table' } {
  return isElementNode(node) && node.type === 'table';
}

function isTableRowElement(
  node: unknown
): node is ElementNode & { readonly type: 'table-row' | 'tableRow' | 'tr' } {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return t === 'tableRow' || t === 'tr' || t === 'table-row';
}

function isTableCellElement(node: unknown): node is ElementNode & {
  readonly type: 'tableCell' | 'tableHeaderCell' | 'td' | 'th';
} {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return (
    t === 'tableCell' || t === 'tableHeaderCell' || t === 'td' || t === 'th'
  );
}

function containsTableElement(node: unknown): boolean {
  if (!isElementNode(node)) return false;
  if (isTableElement(node)) return true;
  return node.children.some((ch) => containsTableElement(ch));
}

function getMarkAuthor(
  entry: Readonly<Record<string, unknown>>
): string | null {
  if (typeof entry.author === 'string' && entry.author.length > 0) {
    return entry.author;
  }
  if (typeof entry.authorId === 'string' && entry.authorId.length > 0) {
    return entry.authorId;
  }
  return null;
}

function getMarkChangeId(
  entry: Readonly<Record<string, unknown>>
): string | null {
  if (typeof entry.change === 'string' && entry.change.length > 0) {
    return entry.change;
  }
  if (typeof entry.id === 'string' && entry.id.length > 0) {
    return entry.id;
  }
  if (typeof entry.groupId === 'string' && entry.groupId.length > 0) {
    return entry.groupId;
  }
  return null;
}

function sanitizeStoredMarks(
  marks: Readonly<Record<string, unknown>> | null | undefined
): Record<string, unknown> | null {
  if (!marks) return null;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(marks)) {
    if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
      continue;
    }
    const val = marks[key];
    if (val !== undefined && val !== false) {
      out[key] = cloneValue(val);
    }
  }
  return out;
}

function hasOtherAuthorMarksInSubtree(
  node: Descendant,
  actor: string,
  ignoreChangeIds?: ReadonlySet<string>
): boolean {
  for (const entry of getAuthoredEntries(node)) {
    const cid = getMarkChangeId(entry);
    if (cid && ignoreChangeIds?.has(cid)) continue;
    const author = getMarkAuthor(entry);
    if (author && author !== actor) return true;
  }
  if (isElementNode(node)) {
    return node.children.some((ch) =>
      hasOtherAuthorMarksInSubtree(ch, actor, ignoreChangeIds)
    );
  }
  return false;
}

function getTableGridPending(
  table: ElementNode,
  ignoreChangeIds?: ReadonlySet<string>
): {
  readonly hasInsertedRow: boolean;
  readonly hasInsertedTable: boolean;
  readonly hasPendingColumn: boolean;
  readonly hasPendingColumnWidths: boolean;
  readonly hasPendingRow: boolean;
  readonly hasPendingSpan: boolean;
  readonly hasStruckCell: boolean;
  readonly hasStruckRow: boolean;
  readonly hasStruckTable: boolean;
} {
  const isActiveMark = (entry: Readonly<Record<string, unknown>>): boolean => {
    const cid = getMarkChangeId(entry);
    return !(cid && ignoreChangeIds?.has(cid));
  };
  const activeEntries = (node: unknown) =>
    getAuthoredEntries(node).filter(isActiveMark);
  const hasKind = (node: unknown, kind: string) =>
    activeEntries(node).some((m) => m.kind === kind);

  const hasStruckTable = hasKind(table, 'delete');
  const hasInsertedTable = hasKind(table, 'insert');
  const tableInsertions = new Set(
    activeEntries(table)
      .filter((m) => m.kind === 'insert')
      .map(getMarkChangeId)
  );
  const hasPendingColumnWidths = activeEntries(table).some(
    (m) =>
      (m.kind === 'format' || m.kind === 'update') &&
      (m.key === 'columnWidths' || m.key === 'colSizes')
  );

  let hasStruckRow = false;
  let hasInsertedRow = false;
  let hasStruckCell = false;
  let hasInsertedCell = false;
  let hasPendingSpan = false;

  for (const row of table.children) {
    if (!isTableRowElement(row)) continue;
    const rowStruck = hasKind(row, 'delete');
    const rowInserted = activeEntries(row).some(
      (m) => m.kind === 'insert' && !tableInsertions.has(getMarkChangeId(m))
    );
    if (rowStruck) hasStruckRow = true;
    if (rowInserted) hasInsertedRow = true;
    const rowChangeIds = new Set(
      activeEntries(row)
        .filter((m) => m.kind === 'delete' || m.kind === 'insert')
        .map((m) => getMarkChangeId(m))
        .filter((id): id is string => id !== null)
    );
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      for (const m of activeEntries(cell)) {
        if (
          (m.kind === 'format' || m.kind === 'update') &&
          (m.key === 'colSpan' || m.key === 'rowSpan')
        ) {
          hasPendingSpan = true;
        }
        const cid = getMarkChangeId(m);
        if (cid && rowChangeIds.has(cid)) continue;
        if (m.kind === 'delete') hasStruckCell = true;
        if (m.kind === 'insert') hasInsertedCell = true;
      }
    }
  }

  return {
    hasInsertedRow,
    hasInsertedTable,
    hasPendingColumn: hasStruckCell || hasInsertedCell,
    hasPendingColumnWidths,
    hasPendingRow: hasStruckRow || hasInsertedRow,
    hasPendingSpan,
    hasStruckCell,
    hasStruckRow,
    hasStruckTable,
  };
}

function collectTableGridMarkIds(table: ElementNode): Set<string> {
  const ids = new Set<string>();
  const addId = (entry: Readonly<Record<string, unknown>>) => {
    ids.add(getMarkChangeId(entry) ?? '__anon__');
  };
  for (const m of getAuthoredEntries(table)) {
    if (
      m.kind === 'delete' ||
      m.kind === 'insert' ||
      ((m.kind === 'format' || m.kind === 'update') &&
        (m.key === 'columnWidths' || m.key === 'colSizes'))
    ) {
      addId(m);
    }
  }
  for (const row of table.children) {
    if (!isTableRowElement(row)) continue;
    for (const m of getAuthoredEntries(row)) {
      if (
        m.kind === 'delete' ||
        m.kind === 'insert' ||
        ((m.kind === 'format' || m.kind === 'update') &&
          (m.key === 'height' || m.key === 'size'))
      ) {
        addId(m);
      }
    }
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      for (const m of getAuthoredEntries(cell)) {
        if (
          m.kind === 'delete' ||
          m.kind === 'insert' ||
          ((m.kind === 'format' || m.kind === 'update') &&
            (m.key === 'colSpan' || m.key === 'rowSpan'))
        ) {
          addId(m);
        }
      }
    }
  }
  return ids;
}

function conflictsWithGridEdit(
  doc: DocumentValue,
  steps: readonly Step[]
): boolean {
  const conflicts = (
    path: Path,
    root: string | undefined,
    removingRows = false
  ) => {
    for (let depth = 0; depth <= 2 && depth < path.length; depth++) {
      const table = getNodeAtDoc(doc, path.slice(0, path.length - depth), root);
      if (!isTableElement(table)) continue;
      if (removingRows && depth === 0) return false;
      const pending = getTableGridPending(table);
      return (
        pending.hasPendingColumn ||
        pending.hasPendingRow ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan ||
        pending.hasStruckTable
      );
    }
    return false;
  };
  const containsDeletion = (node: Descendant): boolean =>
    isStruckNode(node) ||
    (isElementNode(node) && node.children.some(containsDeletion));
  return steps.some((step) => {
    switch (step.kind) {
      case 'moveNode': {
        if (isTableElement(getNodeAtDoc(doc, step.from, step.fromRoot))) {
          return false;
        }
        return (
          conflicts(step.from, step.fromRoot) || conflicts(step.to, step.toRoot)
        );
      }
      case 'setProps': {
        return conflicts(step.path, step.root);
      }
      case 'spliceChildren': {
        const parent = getNodeAtDoc(doc, step.path, step.root);
        if (isTableRowElement(parent)) {
          if (step.removed.some(containsDeletion)) return true;
          if (step.index === parent.children.length && !step.removed.length) {
            const table = getNodeAtDoc(doc, step.path.slice(0, -1), step.root);
            if (
              isTableElement(table) &&
              table.children.some(
                (row) =>
                  isTableRowElement(row) &&
                  row.children.length >= step.index + step.insert.length
              )
            ) {
              return false;
            }
          }
        } else if (!isTableElement(parent)) return false;
        return conflicts(step.path, step.root, step.insert.length === 0);
      }
      default: {
        return false;
      }
    }
  });
}

function gridTargets(
  before: DocumentValue,
  after: DocumentValue,
  steps: readonly Step[]
) {
  const targets = new Map<string, { path: Path; root?: string }>();
  const add = (path: Path, root?: string) => {
    targets.set(JSON.stringify([root, path]), { path, root });
  };
  const addAncestor = (path: Path, root: string | undefined, depth: number) => {
    for (let i = 0; i <= depth && i < path.length; i++) {
      const prefix = path.slice(0, path.length - i);
      if (
        isTableElement(getNodeAtDoc(before, prefix, root)) ||
        isTableElement(getNodeAtDoc(after, prefix, root))
      ) {
        add(prefix, root);
        break;
      }
    }
  };
  for (const step of steps) {
    if (step.kind === 'moveNode') {
      addAncestor(step.from, step.fromRoot, 2);
      addAncestor(step.to, step.toRoot, 2);
    } else if (step.kind === 'spliceChildren') {
      addAncestor(step.path, step.root, 1);
      for (const children of [step.removed, step.insert]) {
        children.forEach((node, i) => {
          if (isTableElement(node)) {
            add([...step.path, step.index + i], step.root);
          }
        });
      }
    } else if (step.kind === 'setProps') {
      addAncestor(step.path, step.root, 2);
    }
  }
  return [...targets.values()];
}

function hasPendingMarks(node: Descendant): boolean {
  return (
    getAuthoredEntries(node).length > 0 ||
    (isElementNode(node) && node.children.some(hasPendingMarks))
  );
}

function editsStruckGrid(doc: DocumentValue, steps: readonly Step[]): boolean {
  return steps.some((step) => {
    if (!('path' in step)) return false;
    for (let depth = 1; depth <= step.path.length; depth++) {
      const part = getNodeAtDoc(doc, step.path.slice(0, depth), step.root);
      if (
        (isTableElement(part) ||
          isTableRowElement(part) ||
          isTableCellElement(part)) &&
        isStruckNode(part)
      ) {
        return true;
      }
    }
    return false;
  });
}

function captureGridReplay(
  commit: import('../core').Commit | undefined,
  refuse: () => void
): ReturnType<NonNullable<AuthoredPolicyPortApi['captureReplayGuard']>> {
  const origins = commit
    ? gridTargets(commit.before, commit.after, commit.steps).map(
        ({ path, root }) => {
          const before = getNodeAtDoc(commit.before, path, root);
          const after = getNodeAtDoc(commit.after, path, root);
          return {
            path,
            root,
            before: isTableElement(before) ? before : null,
            after: isTableElement(after) ? after : null,
          };
        }
      )
    : [];
  const decision =
    commit?.meta.origin === 'authored:accept' ||
    commit?.meta.origin === 'authored:reject' ||
    commit?.meta.origin === 'authored:decide';
  if (commit && !decision && origins.length === 0) return undefined;
  const restored = !commit;
  const span = commit?.steps.flatMap((s) =>
    'path' in s ? [s.path[0] ?? ('index' in s ? s.index : 0)] : []
  );
  const first =
    span?.reduce((min, index) => Math.min(min, index), Infinity) ?? 0;
  const last = span?.reduce((max, index) => Math.max(max, index), 0) ?? 0;
  let changed = false;
  let displaced = false;
  const conflict = (
    doc: DocumentValue,
    steps: readonly Step[],
    undo: boolean
  ): boolean => {
    if (displaced) return true;
    if (!origins.length) {
      if (!decision && editsStruckGrid(doc, steps)) return true;
      if (!restored) return false;
      return gridTargets(doc, doc, steps).some(({ path, root }) => {
        const current = getNodeAtDoc(doc, path, root);
        return (
          (current && hasPendingMarks(current)) ||
          steps.some(stepIntroducesInlineAuthored)
        );
      });
    }
    for (const { path, root, before, after } of origins) {
      const expected = undo ? after : before;
      const target = undo ? before : after;
      const expectedIds = expected && collectTableGridMarkIds(expected);
      const targetIds = target && collectTableGridMarkIds(target);
      if (
        target &&
        targetIds &&
        targetIds.size > 1 &&
        (!expected ||
          isStruckNode(target) ||
          (getTableGridPending(target).hasPendingRow &&
            getTableGridPending(target).hasPendingColumn))
      ) {
        return true;
      }
      const current = getNodeAtDoc(doc, path, root);
      const moved =
        path.length === 1 && expected?.id && expected.id !== current?.id
          ? (root && doc.roots && Object.hasOwn(doc.roots, root)
              ? doc.roots[root]
              : doc.children
            )?.find((n) => isTableElement(n) && n.id === expected.id)
          : null;
      const live = isTableElement(moved)
        ? moved
        : isTableElement(current)
          ? current
          : null;
      if (!changed && sameValue(live, expected)) continue;
      if (!expected && !live && path.length === 1) continue;
      const originalHeld =
        (before && hasPendingMarks(before)) ||
        (after && hasPendingMarks(after));
      if (!originalHeld && (!live || !hasPendingMarks(live))) continue;
      const own =
        !decision &&
        before &&
        after &&
        collectTableGridMarkIds(after).size >
          collectTableGridMarkIds(before).size;
      if ((decision || own) && expected && sameValue(live, expected)) continue;
      if (
        own &&
        undo &&
        live &&
        expected &&
        expectedIds &&
        sameValue([...collectTableGridMarkIds(live)], [...expectedIds]) &&
        live.children.length === expected.children.length &&
        live.children.every((row, i) => {
          const prev = expected.children[i];
          return (
            isTableRowElement(row) &&
            isTableRowElement(prev) &&
            row.children.length === prev.children.length
          );
        })
      ) {
        const ids = new Set(
          collectAllInlineAuthored({ children: [expected] }).map(
            (item) => item.id
          )
        );
        if (
          steps.every(
            (step) =>
              step.kind !== 'spliceChildren' ||
              step.removed.every((node) =>
                collectAllInlineAuthored({ children: [node] }).every((item) =>
                  ids.has(item.id)
                )
              )
          )
        ) {
          continue;
        }
      }
      return true;
    }
    return false;
  };
  return {
    allow(doc, steps, undo) {
      if (!conflict(doc, steps, undo)) return true;
      refuse();
      return false;
    },
    rebase(steps, rebased) {
      if (origins.length === 0) return rebased;
      displaced ||= rebased.length === 0;
      changed ||= steps.some((s) => {
        if (s.kind === 'moveNode') return true;
        if (!('path' in s)) return false;
        if (s.path.length) return s.path[0] >= first && s.path[0] <= last;
        return (
          s.kind === 'spliceChildren' &&
          s.index <= last + 1 &&
          s.index + s.removed.length >= first
        );
      });
      if (displaced) return null;
      if (!changed) return rebased;
      // An absent row cannot receive peer column inserts. Restore its
      // empty cells at the same column positions as the surviving rows.
      return rebased.map((step) => {
        if (
          step.kind !== 'spliceChildren' ||
          !step.insert.length ||
          !step.insert.every(isTableRowElement)
        ) {
          return step;
        }
        const table = origins.find(
          (o) => o.root === step.root && pathEquals(o.path, step.path)
        )?.after;
        if (!table || hasPendingMarks(table)) return step;
        const cells = steps.filter(
          (s): s is Extract<Step, { kind: 'spliceChildren' }> =>
            s.kind === 'spliceChildren' &&
            s.root === step.root &&
            s.path.length === step.path.length + 1 &&
            pathIsAncestor(step.path, s.path) &&
            !s.removed.length &&
            s.insert.length > 0 &&
            s.insert.every(isTableCellElement)
        );
        const column = cells[0];
        if (
          !column ||
          cells.length !== table.children.length ||
          !cells.every(
            (s) =>
              s.index === column.index &&
              s.insert.length === column.insert.length
          ) ||
          new Set(cells.map((s) => s.path.at(-1))).size !==
            table.children.length
        ) {
          return step;
        }
        return {
          ...step,
          insert: step.insert.map((row) => {
            const children = [...row.children];
            children.splice(
              column.index,
              0,
              ...column.insert.map((cell) => ({
                type: isTableCellElement(cell) ? cell.type : 'tableCell',
                children: [{ type: 'paragraph', children: [{ text: '' }] }],
              }))
            );
            return { ...row, children };
          }),
        };
      });
    },
  };
}

function getSingleInlineAuthor(
  node: unknown,
  kind:
    | 'delete'
    | 'end'
    | 'format'
    | 'insert'
    | 'join'
    | 'reserve'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap'
): string | null {
  const entries = getAuthoredEntries(node);
  if (entries.length === 0) return null;
  let author: string | null = null;
  for (const entry of entries) {
    if (entry.kind !== kind) return null;
    const cur = getMarkAuthor(entry);
    if (!cur) return null;
    if (author !== null && author !== cur) return null;
    author = cur;
  }
  return author;
}

function nonReviewLeafProps(leaf: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(leaf)) {
    if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
      continue;
    }
    const val = leaf[key];
    if (val !== undefined && val !== false) {
      out[key] = cloneValue(val);
    }
  }
  return out;
}

function sameNonReviewMarks(a: TextNode, b: TextNode): boolean {
  const pa = nonReviewLeafProps(a);
  const pb = nonReviewLeafProps(b);
  const aKeys = Object.keys(pa);
  const bKeys = Object.keys(pb);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(pb, k) || !sameValue(pa[k], pb[k])) return false;
  }
  return true;
}

function sameAllLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  return true;
}

function stripReviewMarksFromNode<T extends Descendant>(node: T): T {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (isReviewMarkKey(key) || !isSafeObjectKey(key)) continue;
    const val = (node as Record<string, unknown>)[key];
    if (key === 'children' && Array.isArray(val)) {
      out.children = (val as readonly Descendant[]).map((child) =>
        stripReviewMarksFromNode(child)
      );
    } else if (val !== undefined) {
      out[key] = cloneValue(val);
    }
  }
  return out as unknown as T;
}

function markPastedNodesInserted(
  nodes: readonly Descendant[],
  makeMark: () => Record<string, unknown>,
  markElements = false
): Descendant[] {
  return nodes.map((node) => {
    const clean = stripReviewMarksFromNode(node);
    if (isTextNode(clean)) {
      return {
        ...clean,
        authored: [makeMark()],
      };
    }
    if (isElementNode(clean)) {
      const isVoidLike =
        clean.children.length === 1 &&
        isTextNode(clean.children[0]) &&
        clean.children[0].text === '' &&
        clean.type !== 'paragraph' &&
        clean.type !== 'p';
      if (isVoidLike) {
        return {
          ...clean,
          authored: [makeMark()],
        };
      }
      const isGridPart =
        isTableElement(clean) ||
        isTableRowElement(clean) ||
        isTableCellElement(clean);
      const shouldTagEl = markElements || isGridPart;
      return {
        ...clean,
        ...(shouldTagEl ? { authored: [makeMark()] } : {}),
        children: markPastedNodesInserted(
          clean.children,
          makeMark,
          shouldTagEl
        ),
      };
    }
    return clean;
  });
}

function sanitizeDecodedNode(raw: unknown): Descendant | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.text === 'string') {
    const leaf: Record<string, unknown> = { text: raw.text };
    for (const key of Object.keys(raw)) {
      if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
        continue;
      }
      const val = raw[key];
      if (val !== undefined && typeof val !== 'function') {
        leaf[key] = cloneValue(val);
      }
    }
    return leaf as unknown as TextNode;
  }
  if (typeof raw.type === 'string' && Array.isArray(raw.children)) {
    const children: Descendant[] = [];
    for (const child of raw.children) {
      const parsed = sanitizeDecodedNode(child);
      if (parsed) children.push(parsed);
    }
    if (children.length === 0) children.push({ text: '' });
    const el: Record<string, unknown> = { children, type: raw.type };
    for (const key of Object.keys(raw)) {
      if (
        key === 'type' ||
        key === 'children' ||
        isReviewMarkKey(key) ||
        !isSafeObjectKey(key)
      ) {
        continue;
      }
      const val = raw[key];
      if (val !== undefined && typeof val !== 'function') {
        el[key] = cloneValue(val);
      }
    }
    return el as unknown as ElementNode;
  }
  return null;
}

interface DecodedEditorFragmentSlice {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

function decodeEditorFragmentHtml(
  html: string
): DecodedEditorFragmentSlice | null {
  const match = /data-editor-fragment=(?:"([^"]+)"|'([^']+)')/i.exec(html);
  const rawEncoded = match?.[1] ?? match?.[2];
  if (!rawEncoded) return null;
  try {
    if (typeof globalThis.atob !== 'function') return null;
    const decodedStr = globalThis.atob(rawEncoded);
    const json = decodeURIComponent(decodedStr);
    const parsed = JSON.parse(json) as {
      readonly slice?: {
        readonly content?: readonly unknown[];
        readonly openEnd?: unknown;
        readonly openStart?: unknown;
        readonly records?: unknown;
        readonly roots?: unknown;
      };
    };
    const rawSlice = parsed?.slice;
    const content = rawSlice?.content;
    if (!Array.isArray(content) || content.length === 0) return null;
    const nodes: Descendant[] = [];
    for (const item of content) {
      const clean = sanitizeDecodedNode(item);
      if (clean) nodes.push(clean);
    }
    if (nodes.length === 0) return null;
    let sanitizedRoots: Record<string, readonly Descendant[]> | undefined;
    if (isPlainRecord(rawSlice?.roots)) {
      const rootsOut: Record<string, readonly Descendant[]> = {};
      for (const [rootKey, rawRootNodes] of Object.entries(rawSlice.roots)) {
        if (!isSafeObjectKey(rootKey) || !Array.isArray(rawRootNodes)) continue;
        const cleanRootNodes: Descendant[] = [];
        for (const item of rawRootNodes) {
          const clean = sanitizeDecodedNode(item);
          if (clean) cleanRootNodes.push(clean);
        }
        rootsOut[rootKey] = cleanRootNodes;
      }
      if (Object.keys(rootsOut).length > 0) {
        sanitizedRoots = rootsOut;
      }
    }
    const openStart =
      typeof rawSlice?.openStart === 'number' &&
      Number.isFinite(rawSlice.openStart)
        ? rawSlice.openStart
        : 0;
    const openEnd =
      typeof rawSlice?.openEnd === 'number' && Number.isFinite(rawSlice.openEnd)
        ? rawSlice.openEnd
        : 0;
    return {
      content: nodes,
      openEnd,
      openStart,
      ...(isPlainRecord(rawSlice?.records)
        ? { records: cloneValue(rawSlice.records) }
        : {}),
      ...(sanitizedRoots ? { roots: sanitizedRoots } : {}),
    };
  } catch {
    return null;
  }
}

function makeCollapsedTextSel(point: Point, root?: string): Selection {
  return {
    anchor: point,
    focus: point,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  };
}

function collectLeafPathsBetween(
  doc: DocumentValue,
  startPath: Path,
  endPath: Path,
  compare: (a: Path, b: Path) => number,
  root?: string
): Array<{ readonly isElement: boolean; readonly path: Path }> {
  const rootNodes =
    root && doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : doc.children;
  const out: Array<{ readonly isElement: boolean; readonly path: Path }> = [];
  const walk = (nodes: readonly Descendant[], prefix: readonly number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        if (compare(path, startPath) >= 0 && compare(path, endPath) <= 0) {
          out.push({ isElement: false, path });
        }
      } else if (isElementNode(node)) {
        const isVoidLike =
          node.children.length === 1 &&
          isTextNode(node.children[0]) &&
          node.children[0].text === '' &&
          node.type !== 'paragraph' &&
          node.type !== 'p';
        if (
          isVoidLike &&
          compare(path, startPath) > 0 &&
          compare(path, endPath) < 0
        ) {
          out.push({ isElement: true, path });
        } else {
          walk(node.children, path);
        }
      }
    }
  };
  walk(rootNodes, []);
  return out;
}

/** Creates the authored suggestions capability slot for an editor session. */
export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    projectTransaction: wrapProjectedTransaction,
    surfaces: [...(StandardSurfacesPlugin.spec.surfaces ?? []), AuthoredTx],
    createSessionState: (host) => {
      const state: AuthoredState = {
        mode: options.intent
          ? options.intent === 'propose'
            ? 'suggesting'
            : 'editing'
          : (options.mode ?? 'editing'),
        nextSugId: seedNextSuggestionId(host.getValue()),
        viewMode: options.viewMode ?? 'raw',
      };
      const getHostEditor = (): Editor | undefined =>
        host.getEditor?.() as Editor | undefined;
      const viewAuthoredStack: ViewAuthoredState[] = [];
      const refusalListeners = new Set<(refusal: AuthoredRefusal) => void>();
      const emitRefusal = (refusal: AuthoredRefusal): void => {
        for (const listener of [...refusalListeners]) {
          try {
            listener(refusal);
          } catch {
            // isolate refusal listener errors
          }
        }
      };
      const activeViewAuthored = (): ViewAuthoredState | undefined =>
        viewAuthoredStack.at(-1);
      const effectiveMode = (): 'editing' | 'suggesting' => {
        const av = activeViewAuthored();
        if (av && 'intent' in av && av.intent !== undefined) {
          return av.intent === 'propose' ? 'suggesting' : 'editing';
        }
        return state.mode;
      };
      const isPreviewViewActive = (): boolean => {
        const av = activeViewAuthored();
        return Boolean(av && 'preview' in av && av.preview !== undefined);
      };
      const pasteState: PasteTracker = { active: 0, pendingHtml: 0 };
      let authorOverride: string | undefined;
      let activeAuthorOverride: string | undefined;
      const resolveConfiguredAuthorId = (): string | undefined => {
        const raw =
          typeof options.authorId === 'function'
            ? options.authorId()
            : options.authorId;
        return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
      };
      const currentAuthorId = (): string =>
        activeAuthorOverride ??
        authorOverride ??
        resolveConfiguredAuthorId() ??
        host.userId ??
        'local';
      const resolveAuthorId = currentAuthorId;
      let lastTimestamp = 0;
      let __allowInternalSuggestRecord = false;
      let inInternalRemap = false;
      let allowInternalInlineAuthored = false;
      let allowInternalDecide = false;
      let decidingDepth = 0;
      let txCollaborationBypass = false;
      let txRefusedAbort = false;
      let txCellSpanExpanded = false;
      let txGridInsertedInTx = false;
      let sessionHasInlineAuthored: boolean | null = null;
      let activeRawTxRestorer: (() => () => void) | null = null;
      let activeTx: {
        readonly pushStep: Transaction['pushStep'];
        readonly tx: Transaction;
      } | null = null;
      type DecisionRewindEntry = {
        readonly changeIds: ReadonlySet<string>;
        readonly inverseSteps: readonly Step[];
        rewound: boolean;
        readonly stepId: string;
      };
      const decisionRewindStack: DecisionRewindEntry[] = [];
      let nextRewindStepSeq = 1;
      let activeTxProposeActivator:
        | ((opts?: AuthoredProposeOptions) => string)
        | null = null;
      const remappedStepObjects = new WeakSet<Step>();
      const trustedRemapSteps = new WeakSet<Step>();

      const nextMonotonicCreatedAt = (): number => {
        const now = options.now?.() ?? Date.now();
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

      const getCurrentDoc = (): DocumentValue =>
        activeTx ? activeTx.tx.getValue() : host.getValue();

      const getLiveSuggestions = (): SuggestionRecord[] =>
        readSuggestionsFromValue(getCurrentDoc());

      const buildDeleteAuthoredChangeStep = (id: string): Step[] => {
        const existing = getCurrentDoc().records?.['authored-changes']?.[id];
        if (existing === undefined) return [];
        return [
          {
            collection: 'authored-changes',
            id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(existing),
          },
        ];
      };

      const buildSetAuthoredVerdictSteps = (
        ids: ReadonlyArray<string | undefined>,
        outcome: AuthoredOutcome
      ): Step[] => {
        const steps: Step[] = [];
        const seen = new Set<string>();
        const existingMap = getCurrentDoc().records?.['authored-verdicts'];
        for (const id of ids) {
          if (!id || !isSafeObjectKey(id) || seen.has(id)) continue;
          seen.add(id);
          const recordKey = `${id}:${outcome}`;
          const prev =
            existingMap && Object.hasOwn(existingMap, recordKey)
              ? cloneValue(existingMap[recordKey])
              : undefined;
          steps.push({
            collection: 'authored-verdicts',
            id: recordKey,
            kind: 'recordOp',
            next: { change: id, changeId: id, outcome },
            prev,
          });
        }
        return steps;
      };

      const commitAuthoredSteps = (
        steps: readonly Step[],
        origin: 'authored:accept' | 'authored:reject'
      ): boolean => {
        if (steps.length === 0) return false;
        if (activeTx !== null) {
          allowInternalDecide = true;
          for (const step of steps) {
            activeTx.pushStep(step);
          }
          return true;
        }
        const committed = host.applySteps(steps, { origin, save: true });
        return committed !== null;
      };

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
        const afterSplice = applyStep(getCurrentDoc(), spliceStep);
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
          ...buildDeleteAuthoredChangeStep(sug.id),
          ...buildSetAuthoredVerdictSteps([sug.id, sug.groupId], 'accepted'),
          ...buildRemapRecordSteps(
            allSuggestions,
            [spliceStep],
            afterSplice,
            skipIds
          ),
        ];
      };

      const findDecisionRewindEntry = (
        target?: AuthoredRewindTarget
      ): DecisionRewindEntry | null => {
        for (let i = decisionRewindStack.length - 1; i >= 0; i -= 1) {
          const entry = decisionRewindStack[i];
          if (!entry || entry.rewound) continue;
          if (!target) return entry;
          if ('stepId' in target) {
            if (entry.stepId === target.stepId) return entry;
            continue;
          }
          if ('changeId' in target && entry.changeIds.has(target.changeId)) {
            return entry;
          }
        }
        return null;
      };

      const canApplyDecisionRewind = (entry: DecisionRewindEntry): boolean => {
        if (entry.inverseSteps.length === 0) return false;
        const currentDoc = host.getValue();
        const verdicts = currentDoc.records?.['authored-verdicts'];
        const stillDecided =
          verdicts && typeof verdicts === 'object'
            ? [...entry.changeIds].some(
                (id) =>
                  Object.hasOwn(verdicts, id) ||
                  readVerdictOutcomeFromMap(verdicts, id) !== null
              )
            : false;
        if (!stillDecided) return false;
        for (const step of entry.inverseSteps) {
          const stepRoot =
            'root' in step && typeof step.root === 'string'
              ? step.root
              : undefined;
          if (
            'path' in step &&
            Array.isArray(step.path) &&
            isTargetLocked(step.path, stepRoot)
          ) {
            return false;
          }
          if (
            'parentPath' in step &&
            Array.isArray(step.parentPath) &&
            isTargetLocked(step.parentPath, stepRoot)
          ) {
            return false;
          }
          if (
            'from' in step &&
            Array.isArray(step.from) &&
            isTargetLocked(step.from, stepRoot)
          ) {
            return false;
          }
          if (
            'to' in step &&
            Array.isArray(step.to) &&
            isTargetLocked(step.to, stepRoot)
          ) {
            return false;
          }
        }
        try {
          applyStepsToValue(currentDoc, entry.inverseSteps);
          return true;
        } catch {
          return false;
        }
      };

      const runWithDecidingBypass = <T>(fn: () => T): T => {
        decidingDepth += 1;
        allowInternalDecide = true;
        const reapply = activeRawTxRestorer?.();
        try {
          return fn();
        } finally {
          reapply?.();
          decidingDepth = Math.max(0, decidingDepth - 1);
        }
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
              commitAuthoredSteps(steps, 'authored:accept');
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
          if (!sug) return false;
          const steps = buildAcceptSteps(sug, current);
          return commitAuthoredSteps(steps, 'authored:accept');
        },
        activateTxPropose: (opts?: AuthoredProposeOptions) => {
          if (activeTxProposeActivator) {
            return activeTxProposeActivator(opts);
          }
          const explicit =
            typeof opts?.changeId === 'string' && opts.changeId.length > 0
              ? opts.changeId
              : typeof opts?.id === 'string' && opts.id.length > 0
                ? opts.id
                : null;
          if (explicit) return explicit;
          const actor = resolveAuthorId();
          const id = `chg_${actor}_${state.nextSugId}`;
          state.nextSugId += 1;
          return id;
        },
        canRewind: (target?: AuthoredRewindTarget): boolean => {
          const entry = findDecisionRewindEntry(target);
          return entry !== null && canApplyDecisionRewind(entry);
        },
        captureReplayGuard: (commit) =>
          captureGridReplay(commit, () => {
            emitRefusal({
              code: 'unrepresentable',
              message: GRID_REPLAY_MESSAGE,
              reasons: ['grid'],
            });
          }),
        getMode: () => effectiveMode(),
        getSuggestions: () => getVisibleLiveSuggestions(),
        getViewMode: () => {
          const active = activeViewAuthored();
          return active ? (active.preview ?? 'raw') : state.viewMode;
        },
        project: (value: DocumentValue, mode: 'accepted' | 'proposed') =>
          projectDocumentAuthored(
            value,
            readSuggestionsFromValue(value),
            mode,
            true
          ).document,
        refreshRead: () => {
          host.invalidateRead?.();
        },
        rejectAll: () => {
          const current = getVisibleLiveSuggestions().filter(
            (sug) => !isTargetLocked(sug.path, sug.root)
          );
          if (current.length === 0) return;
          const steps: Step[] = [
            ...current.flatMap((sug) => [
              makeDeleteSuggestionStep(sug),
              ...buildDeleteAuthoredChangeStep(sug.id),
            ]),
            ...buildSetAuthoredVerdictSteps(
              current.flatMap((sug) => [sug.id, sug.groupId]),
              'rejected'
            ),
          ];
          commitAuthoredSteps(steps, 'authored:reject');
        },
        rejectSuggestion: (id) => {
          if (!getVisibleLiveSuggestions().some((s) => s.id === id)) {
            return false;
          }
          const sug = getLiveSuggestions().find((s) => s.id === id);
          if (!sug) return false;
          return commitAuthoredSteps(
            [
              makeDeleteSuggestionStep(sug),
              ...buildDeleteAuthoredChangeStep(sug.id),
              ...buildSetAuthoredVerdictSteps(
                [sug.id, sug.groupId],
                'rejected'
              ),
            ],
            'authored:reject'
          );
        },
        reviewOf: (node: unknown): AuthoredReview => {
          const rawDoc = host.getValue();
          return computeAuthoredReview(
            rawDoc,
            rawDoc,
            getLiveSuggestions(),
            state.viewMode,
            node
          );
        },
        rewind: (target?: AuthoredRewindTarget): AuthoredRewindResult => {
          const entry = findDecisionRewindEntry(target);
          if (!entry) return Object.freeze({ status: 'empty' as const });
          if (!canApplyDecisionRewind(entry)) {
            return Object.freeze({
              reason: 'conflict',
              status: 'blocked' as const,
            });
          }
          const committed = runWithDecidingBypass(() => {
            allowInternalInlineAuthored = true;
            __allowInternalSuggestRecord = true;
            return host.applySteps(entry.inverseSteps, {
              origin: 'authored:rewind',
              save: true,
            });
          });
          if (!committed) {
            return Object.freeze({
              reason: 'locked',
              status: 'blocked' as const,
            });
          }
          entry.rewound = true;
          const ed = getHostEditor();
          if (ed) {
            const outcomeMap = AUTHORED_OUTCOMES.get(
              resolveAuthoredOutcomeEditor(ed)
            );
            if (outcomeMap) {
              for (const cid of entry.changeIds) {
                outcomeMap.delete(cid);
              }
            }
          }
          host.invalidateRead?.();
          return Object.freeze({ status: 'applied' as const });
        },
        setAuthor: (nextAuthor?: string) => {
          authorOverride = nextAuthor;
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
        subscribeRefusals: (listener) => {
          refusalListeners.add(listener);
          return () => {
            refusalListeners.delete(listener);
          };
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
        withDecidingBypass: runWithDecidingBypass,
        withViewAuthored: <T>(viewState: ViewAuthoredState, fn: () => T): T => {
          viewAuthoredStack.push(viewState);
          try {
            return fn();
          } finally {
            viewAuthoredStack.pop();
          }
        },
      };

      PORT_PASTE_STATE.set(api, pasteState);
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
          if (txRefusedAbort) {
            return { allow: false, reason: 'authored-refusal' };
          }
          if (txCellSpanExpanded && !txGridInsertedInTx) {
            emitRefusal({
              code: 'unrepresentable',
              message: GRID_UNSUPPORTED_MESSAGE,
              reasons: ['grid'],
            });
            return { allow: false, reason: 'authored-refusal' };
          }
          const isCollaborationTag =
            txCollaborationBypass ||
            Boolean(
              (
                draft.meta as { readonly tags?: readonly string[] } | undefined
              )?.tags?.includes('collaboration')
            );
          if (
            !isTrustedRemote &&
            !isTrustedRemap &&
            !isCollaborationTag &&
            decidingDepth === 0 &&
            (origin === 'input:deleteBackward' ||
              origin === 'input:deleteForward') &&
            draft.steps.length > 0 &&
            draft.steps.every((s) => s.kind === 'setSelection')
          ) {
            const lastStep = draft.steps.at(-1) as {
              readonly next?: Selection | null;
              readonly prev?: Selection | null;
            };
            const nextSel = lastStep?.next;
            const prevSel = lastStep?.prev;
            if (nextSel?.kind === 'text') {
              const nextRoot = normalizeRoot(nextSel.root);
              let struckTablePath: Path | null = null;
              for (let len = 1; len <= nextSel.anchor.path.length; len += 1) {
                const p = nextSel.anchor.path.slice(0, len);
                const n = getNodeAtDoc(draft.before, p, nextRoot);
                if (
                  n &&
                  isElementNode(n) &&
                  isTableElement(n) &&
                  isStruckNode(n)
                ) {
                  struckTablePath = p;
                  break;
                }
              }
              if (struckTablePath) {
                const prevInSameTable =
                  prevSel?.kind === 'text' &&
                  normalizeRoot(prevSel.root) === nextRoot &&
                  (pathEquals(struckTablePath, prevSel.anchor.path) ||
                    pathIsAncestor(struckTablePath, prevSel.anchor.path));
                if (!prevInSameTable) {
                  emitRefusal({
                    code: 'unrepresentable',
                    message: GRID_DELETED_MESSAGE,
                    reasons: ['grid'],
                  });
                  return { allow: false, reason: 'authored-refusal' };
                }
              }
            }
          }
          if (origin === 'normalize:trailingBlock') {
            const lastBefore = draft.before.children.at(-1);
            if (
              lastBefore &&
              getAuthoredEntries(lastBefore).some((m) => m.kind === 'insert') &&
              draft.steps.length > 0 &&
              draft.steps.every(
                (s) =>
                  s.kind === 'spliceChildren' &&
                  s.path.length === 0 &&
                  s.removed.length === 0 &&
                  s.index === draft.before.children.length
              )
            ) {
              return { allow: false, reason: 'authored-trailing-block' };
            }
          }
          if (isPreviewViewActive()) {
            if (
              isTrustedRemote ||
              isTrustedRemap ||
              isCollaborationTag ||
              decidingDepth > 0 ||
              origin === 'authored:accept' ||
              origin === 'authored:reject' ||
              origin === 'authored:rewind' ||
              origin === 'history:undo' ||
              origin === 'history:redo' ||
              origin === 'read:invalidate' ||
              draft.steps.every((s) => s.kind === 'setSelection')
            ) {
              return { allow: true };
            }
            return { allow: false, reason: 'authored-preview-read-only' };
          }
          if (
            isTrustedRemote ||
            isTrustedRemap ||
            isCollaborationTag ||
            decidingDepth > 0 ||
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'authored:rewind' ||
            origin === 'history:undo' ||
            origin === 'history:redo' ||
            origin === 'read:invalidate'
          ) {
            return { allow: true };
          }
          if (effectiveMode() !== 'suggesting') {
            if (
              !allowInternalDecide &&
              !allowInternalInlineAuthored &&
              conflictsWithGridEdit(draft.before, draft.steps)
            ) {
              emitRefusal({
                code: 'unrepresentable',
                message: GRID_PENDING_MESSAGE,
                reasons: ['grid'],
              });
              return { allow: false, reason: 'authored-refusal' };
            }
            return { allow: true };
          }
          if (
            draft.steps.every(
              (s) => s.kind === 'setSelection' || isLockPropOnlySetProps(s)
            )
          ) {
            return { allow: true };
          }
          if (options.vetoes !== false && !allowInternalDecide) {
            const hostEditor = getHostEditor();
            const vetoes: Array<
              (
                element: Readonly<Record<string, unknown>>,
                touch:
                  | 'boundary'
                  | 'content'
                  | 'inside'
                  | 'properties'
                  | 'whole'
              ) => string | null
            > = [];
            if (hostEditor?.kit?.pluginsOrdered) {
              for (const entry of hostEditor.kit.pluginsOrdered) {
                const contribs = entry.handle.spec.contributions;
                if (!Array.isArray(contribs)) continue;
                for (const item of contribs) {
                  if (!item || typeof item !== 'object') continue;
                  const rec = item as {
                    readonly point?: { readonly id?: unknown };
                    readonly value?: unknown;
                  };
                  if (
                    rec.point?.id === 'authored.veto' &&
                    typeof rec.value === 'function'
                  ) {
                    vetoes.push(
                      rec.value as (
                        element: Readonly<Record<string, unknown>>,
                        touch:
                          | 'boundary'
                          | 'content'
                          | 'inside'
                          | 'properties'
                          | 'whole'
                      ) => string | null
                    );
                  }
                }
              }
            }
            if (vetoes.length > 0) {
              const vetoReasons = new Set<string>();
              const checkEl = (
                el: Descendant | null | undefined,
                touch:
                  | 'boundary'
                  | 'content'
                  | 'inside'
                  | 'properties'
                  | 'whole'
              ): void => {
                if (!el || !isElementNode(el)) return;
                for (const vetoFn of vetoes) {
                  const res = vetoFn(el, touch);
                  if (typeof res === 'string' && res.length > 0) {
                    vetoReasons.add(res);
                  }
                }
              };
              const checkSubtree = (
                list: readonly Descendant[],
                touch: 'inside' | 'whole'
              ): void => {
                for (const item of list) {
                  if (!isElementNode(item)) continue;
                  checkEl(item, touch);
                  if (item.children.length > 0) {
                    checkSubtree(item.children, 'inside');
                  }
                }
              };
              const checkAncestors = (
                doc: DocumentValue,
                path: Path,
                root: string | undefined
              ): void => {
                for (let len = 1; len < path.length; len += 1) {
                  checkEl(
                    getNodeAtDoc(doc, path.slice(0, len), root),
                    'content'
                  );
                }
              };
              for (const step of draft.steps) {
                if (step.kind === 'setSelection' || step.kind === 'recordOp') {
                  continue;
                }
                if (step.kind === 'setProps') {
                  checkEl(
                    getNodeAtDoc(draft.before, step.path, step.root),
                    'properties'
                  );
                  checkEl(
                    getNodeAtDoc(draft.after, step.path, step.root),
                    'properties'
                  );
                  checkAncestors(draft.before, step.path, step.root);
                } else if (
                  step.kind === 'spliceText' ||
                  step.kind === 'setLeafMarks'
                ) {
                  checkAncestors(draft.before, step.path, step.root);
                } else if (step.kind === 'spliceChildren') {
                  checkEl(
                    getNodeAtDoc(draft.before, step.path, step.root),
                    'content'
                  );
                  checkAncestors(draft.before, step.path, step.root);
                  if (step.insert.length > 0) {
                    checkSubtree(step.insert, 'whole');
                  }
                  if (step.removed.length > 0) {
                    checkSubtree(step.removed, 'whole');
                  }
                } else if (
                  step.kind === 'splitNode' ||
                  step.kind === 'joinNodes'
                ) {
                  checkEl(
                    getNodeAtDoc(draft.before, step.path, step.root),
                    'boundary'
                  );
                  checkAncestors(draft.before, step.path, step.root);
                } else if (step.kind === 'moveNode') {
                  checkEl(
                    getNodeAtDoc(draft.before, step.from, step.fromRoot),
                    'boundary'
                  );
                  checkAncestors(draft.before, step.from, step.fromRoot);
                  checkAncestors(draft.after, step.to, step.toRoot);
                }
              }
              if (vetoReasons.size > 0) {
                const reasons = [...vetoReasons];
                emitRefusal({
                  code: 'veto',
                  message: `Authored change refused by veto: ${reasons.join(', ')}.`,
                  reasons,
                });
                return { allow: false, reason: 'authored-veto' };
              }
            }
          }
          if (allowInternalInlineAuthored || allowInternalDecide) {
            return { allow: true };
          }
          if (
            draft.steps.every(
              (s) => s.kind === 'setSelection' || s.kind === 'recordOp'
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
          if (
            decidingDepth > 0 ||
            rawTx.tags?.has?.('collaboration') === true
          ) {
            const wasCollab = rawTx.tags?.has?.('collaboration') === true;
            if (wasCollab) {
              txCollaborationBypass = true;
            }
            try {
              next();
            } finally {
              if (wasCollab) {
                txCollaborationBypass = false;
              }
            }
            return undefined;
          }
          type MutableTx = {
            -readonly [K in keyof Transaction]: Transaction[K];
          };
          const tx = rawTx as MutableTx;
          const origSetRecord = tx.setRecord;
          const origDeleteRecord = tx.deleteRecord;
          const origPushStep = tx.pushStep;
          const origInsertText = tx.insertText;
          const origDeleteText = tx.deleteText;
          const origSplitLeaf = tx.splitLeaf;
          const origSplitNode = tx.splitNode;
          const origJoinNodes = tx.joinNodes;
          const origSetSelection = tx.setSelection;
          const origInsertNodes = tx.insertNodes;
          const origRemoveNodes = tx.removeNodes;
          const origSetNodeProps = tx.setNodeProps;
          const origSetLeafMarks = tx.setLeafMarks;
          const origSetStoredMarks = tx.setStoredMarks;
          const origText = tx.text;
          const origSlice = tx.slice;
          const origBreak = tx.break;
          const origMarks = tx.marks;
          const origNodes = tx.nodes;
          const origAuthoredPropose =
            tx.authored && typeof tx.authored.propose === 'function'
              ? tx.authored.propose.bind(tx.authored)
              : undefined;

          const isPaste = pasteState.active > 0 || pasteState.pendingHtml > 0;
          if (pasteState.pendingHtml > 0 && pasteState.active === 0) {
            pasteState.pendingHtml = Math.max(0, pasteState.pendingHtml - 1);
          }

          const txInitialSel = tx.selection();
          let redirectedSelection: Selection | null = null;
          let txSelectAllConsumed = false;
          let txSelectAllInsertPt: Point | null = null;
          let txCrossContainerJoinPath: Path | null = null;
          let suppressedSplitForPaste: {
            readonly leafIdx: number;
            readonly parentPath: Path;
          } | null = null;
          let txProposeActive = false;
          let txProposeGroupId: string | undefined;
          let txProposeData: Readonly<Record<string, unknown>> | undefined;
          const txEagerSplitParents = new Set<string>();
          txCellSpanExpanded = false;
          txGridInsertedInTx = false;
          let txRefused = false;
          let txStoredMarks: Record<string, unknown> | null | undefined;
          let txTableWidthUpdated = false;
          let withdrawingColumn: string | null = null;
          let interceptionMode: 'full' | 'none' | 'text-only' = 'none';
          const savedEntries = new Map<keyof MutableTx, unknown>();
          const overrideMethod = <K extends keyof MutableTx>(
            key: K,
            fn: MutableTx[K]
          ) => {
            if (!savedEntries.has(key)) {
              savedEntries.set(key, tx[key]);
            }
            tx[key] = fn;
          };
          const restoreSavedEntries = () => {
            for (const [key, orig] of savedEntries) {
              (tx as unknown as Record<string, unknown>)[key] = orig;
            }
          };
          const origTags = tx.tags;
          if (origTags && typeof origTags.add === 'function') {
            const origTagsAdd = origTags.add.bind(origTags);
            overrideMethod('tags', {
              ...origTags,
              add: (tag: string) => {
                origTagsAdd(tag);
                if (tag === 'collaboration') {
                  txCollaborationBypass = true;
                  restoreSavedEntries();
                }
              },
              has: (tag: string) => origTags.has?.(tag) ?? false,
            });
          }

          if (txRefusedAbort) {
            return { allow: false, reason: 'authored-refusal' };
          }
          if (txCellSpanExpanded && !txGridInsertedInTx) {
            emitRefusal({
              code: 'unrepresentable',
              message: GRID_UNSUPPORTED_MESSAGE,
              reasons: ['grid'],
            });
            return { allow: false, reason: 'authored-refusal' };
          }
          if (isPreviewViewActive()) {
            let attemptedMutation = false;
            const dropMutation = () => {
              attemptedMutation = true;
            };
            overrideMethod('setSelection', (sel) => {
              if (!attemptedMutation) origSetSelection(sel);
            });
            overrideMethod('pushStep', (step) => {
              if (step.kind === 'setSelection') {
                if (!attemptedMutation) origPushStep(step);
                return;
              }
              attemptedMutation = true;
            });
            for (const k of [
              'insertText',
              'deleteText',
              'insertNodes',
              'removeNodes',
              'splitNode',
              'splitLeaf',
              'joinNodes',
              'moveNode',
              'setNodeProps',
              'setLeafMarks',
              'createRoot',
              'deleteRoot',
              'setMeta',
              'setStoredMarks',
            ] as const) {
              overrideMethod(k, dropMutation as MutableTx[typeof k]);
            }
            if (origText && typeof origText === 'object') {
              overrideMethod('text', {
                ...origText,
                delete: dropMutation,
                deleteBackward: dropMutation,
                deleteForward: dropMutation,
                insert: dropMutation,
              });
            }
            if (origSlice && typeof origSlice === 'object') {
              overrideMethod('slice', {
                ...origSlice,
                delete: dropMutation,
                replace: dropMutation,
              });
            }
            if (origBreak && typeof origBreak === 'object') {
              overrideMethod('break', {
                ...origBreak,
                insert: dropMutation,
              });
            }
            if (origMarks && typeof origMarks === 'object') {
              overrideMethod('marks', {
                ...origMarks,
                add: dropMutation,
                remove: dropMutation,
                set: dropMutation,
                setStored: dropMutation,
              });
            }
            if (origNodes && typeof origNodes === 'object') {
              overrideMethod('nodes', {
                ...origNodes,
                insert: dropMutation,
                move: dropMutation,
                remove: dropMutation,
                replace: dropMutation,
                replaceChildren: dropMutation,
                set: dropMutation,
                split: dropMutation,
                unset: dropMutation,
                unwrap: dropMutation,
                wrap: dropMutation,
              });
            }
            try {
              next();
            } finally {
              for (const [key, orig] of savedEntries) {
                (tx as unknown as Record<string, unknown>)[key] = orig;
              }
            }
            return undefined;
          }

          const collectUsedInlineAuthoredIds = (): Set<string> => {
            const used = new Set<string>();
            const docVal = tx.getValue();
            const existingSugs = docVal.records?.suggestions;
            if (existingSugs && typeof existingSugs === 'object') {
              for (const k of Object.keys(existingSugs)) used.add(k);
            }
            const walkIds = (nodes: readonly Descendant[]): void => {
              for (const n of nodes) {
                for (const m of getAuthoredEntries(n)) {
                  for (const field of ['change', 'groupId', 'id']) {
                    const v = m[field];
                    if (typeof v === 'string' && v.length > 0) used.add(v);
                  }
                }
                if (isElementNode(n) && n.children.length > 0) {
                  walkIds(n.children);
                }
              }
            };
            walkIds(docVal.children);
            if (docVal.roots) {
              for (const rKey of Object.keys(docVal.roots)) {
                if (
                  isSafeObjectKey(rKey) &&
                  Object.hasOwn(docVal.roots, rKey)
                ) {
                  walkIds(docVal.roots[rKey]);
                }
              }
            }
            return used;
          };

          const makeSugId = (actorOverride?: string): string => {
            const actor = actorOverride ?? resolveAuthorId();
            const used = collectUsedInlineAuthoredIds();
            if (options.createChangeId) {
              for (let attempt = 0; attempt < 16; attempt += 1) {
                const id = options.createChangeId();
                if (id && isSafeObjectKey(id) && !used.has(id)) return id;
              }
            }
            for (let attempt = 0; attempt < 16; attempt += 1) {
              const candidate = `sug_${actor}_${state.nextSugId}`;
              state.nextSugId += 1;
              if (!used.has(candidate)) {
                return candidate;
              }
            }
            const safeActor = actor.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
            for (let attempt = 0; attempt < 16; attempt += 1) {
              const nonce =
                globalThis.crypto
                  ?.randomUUID?.()
                  .replace(/-/g, '')
                  .slice(0, 12) ??
                `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
              const candidate = `sug_${safeActor}_${nonce}`;
              if (!used.has(candidate)) return candidate;
            }
            return `sug_${safeActor}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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
            ...(txProposeData ? { data: cloneValue(txProposeData) } : {}),
            ...(txProposeGroupId ? { groupId: txProposeGroupId } : {}),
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
            __allowInternalSuggestRecord = true;
            origSetRecord('suggestions', rec.id, rec);
            origSetRecord('authored-changes', rec.id, {
              author: actor,
              authorId: actor,
              change: rec.id,
              createdAt: rec.createdAt,
              ...(txProposeGroupId ? { groupId: txProposeGroupId } : {}),
              kind,
            });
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
            if (state.viewMode === 'proposed' && !txProposeActive) {
              const resolved = resolveProposedInsertTarget(
                baseText,
                offset,
                getTxSuggestions(path, docRoot),
                actor
              );
              if (resolved.kind === 'inside-insert') {
                __allowInternalSuggestRecord = true;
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
                __allowInternalSuggestRecord = true;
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

            if (state.viewMode === 'proposed' && !txProposeActive) {
              const plan = planProposedDeleteOps(
                leaf.text,
                offset,
                length,
                getTxSuggestions(path, docRoot)
              );
              for (const op of plan) {
                if (op.kind === 'shrink-insert') {
                  __allowInternalSuggestRecord = true;
                  if (op.nextText.length === 0) {
                    origDeleteRecord('suggestions', op.target.id);
                    origDeleteRecord('authored-changes', op.target.id);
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

          let txSharedChangeId: string | null = null;
          const getTxSharedChangeId = (): string => {
            if (!txSharedChangeId) {
              txSharedChangeId = txProposeGroupId ?? makeSugId();
            }
            return txSharedChangeId;
          };
          const getTxSharedDeleteId = (): string => getTxSharedChangeId();
          const getTxSharedInsertId = (): string => getTxSharedChangeId();
          const getTxSharedFormatId = (): string => getTxSharedChangeId();
          const getTxSharedSplitId = (): string => getTxSharedChangeId();
          const getTxSharedGridId = (): string => getTxSharedChangeId();
          const getTxIgnoreGridIds = (): Set<string> => {
            const set = new Set<string>();
            if (txSharedChangeId) set.add(txSharedChangeId);
            if (txProposeGroupId) set.add(txProposeGroupId);
            return set;
          };
          const mintBoundaryKey = (): string => {
            const k = `k${state.nextSugId}`;
            state.nextSugId += 1;
            return k;
          };

          const makeInlineMark = (
            kind:
              | 'delete'
              | 'end'
              | 'format'
              | 'insert'
              | 'join'
              | 'reserve'
              | 'split'
              | 'unwrap'
              | 'update'
              | 'wrap',
            prev?: Readonly<Record<string, unknown>>,
            forcedId?: string,
            extra?: Readonly<Record<string, unknown>>
          ): Record<string, unknown> => {
            const author = resolveAuthorId();
            const id = forcedId ?? txProposeGroupId ?? getTxSharedChangeId();
            const ts = nextMonotonicCreatedAt();
            return {
              at: ts,
              author,
              change: id,
              ...(txProposeData ? { data: cloneValue(txProposeData) } : {}),
              kind,
              ...(prev ? { prev: cloneValue(prev) } : {}),
              ...(extra ? cloneValue(extra) : {}),
            };
          };

          const emitGridRefusal = (message: string): null => {
            if (!txRefused) {
              txRefused = true;
              txRefusedAbort = true;
              emitRefusal({
                code: 'unrepresentable',
                message,
                reasons: ['grid'],
              });
              const curSel = tx.selection();
              if (curSel) redirectedSelection = curSel;
            }
            return null;
          };

          const readActiveStoredMarks = (): Record<string, unknown> | null => {
            if (txStoredMarks !== undefined) return txStoredMarks;
            const session = getHostEditor()?.getSession() as
              | { readonly storedMarks?: Record<string, unknown> | null }
              | undefined;
            return sanitizeStoredMarks(session?.storedMarks ?? null);
          };

          const applySanitizedSetStoredMarks = (
            marks: Readonly<Record<string, unknown>> | null
          ): void => {
            const cleaned = sanitizeStoredMarks(marks);
            txStoredMarks = cleaned;
            origSetStoredMarks(cleaned);
          };

          const findTableAncestors = (
            doc: DocumentValue,
            path: Path,
            docRoot: string | undefined
          ): {
            cell?: ElementNode;
            cellPath?: Path;
            row?: ElementNode;
            rowPath?: Path;
            table?: ElementNode;
            tablePath?: Path;
          } => {
            const result: {
              cell?: ElementNode;
              cellPath?: Path;
              row?: ElementNode;
              rowPath?: Path;
              table?: ElementNode;
              tablePath?: Path;
            } = {};
            for (let len = 1; len <= path.length; len += 1) {
              const p = path.slice(0, len);
              const n = getNodeAtDoc(doc, p, docRoot);
              if (!n || !isElementNode(n)) continue;
              if (isTableElement(n)) {
                result.table = n;
                result.tablePath = p;
              } else if (isTableRowElement(n)) {
                result.row = n;
                result.rowPath = p;
              } else if (isTableCellElement(n)) {
                result.cell = n;
                result.cellPath = p;
              }
            }
            return result;
          };

          const checkInsideStruckTable = (
            doc: DocumentValue,
            path: Path,
            docRoot: string | undefined
          ): boolean => {
            const ignoreIds = getTxIgnoreGridIds();
            const isStruckOutsideTx = (
              node: ElementNode | undefined
            ): boolean =>
              Boolean(
                node &&
                getAuthoredEntries(node).some((m) => {
                  if (m.kind !== 'delete') return false;
                  const cid = getMarkChangeId(m);
                  return !(cid && ignoreIds.has(cid));
                })
              );
            const anc = findTableAncestors(doc, path, docRoot);
            if (
              isStruckOutsideTx(anc.table) ||
              isStruckOutsideTx(anc.row) ||
              isStruckOutsideTx(anc.cell)
            ) {
              emitGridRefusal(GRID_DELETED_MESSAGE);
              return true;
            }
            return false;
          };

          const markSubtreeDeleted = (
            nodePath: Path,
            docRoot: string | undefined,
            changeId: string,
            sharedDeleteMark?: Record<string, unknown>
          ): void => {
            const cur = getNodeAtDoc(tx.getValue(), nodePath, docRoot);
            if (!cur) return;
            const actor = currentAuthorId();
            const existing = getAuthoredEntries(cur);
            if (
              isTextNode(cur) &&
              nodePath.length > 0 &&
              existing.length > 0 &&
              existing.every(
                (m) => m.kind === 'insert' && getMarkAuthor(m) === actor
              )
            ) {
              const parentPath = nodePath.slice(0, -1);
              const parent = getNodeAtDoc(tx.getValue(), parentPath, docRoot);
              if (
                parent &&
                isElementNode(parent) &&
                parent.children.length > 1
              ) {
                origRemoveNodes(parentPath, nodePath.at(-1) ?? 0, 1, docRoot);
                return;
              }
            }
            const delMark =
              sharedDeleteMark ?? makeInlineMark('delete', undefined, changeId);
            const alreadyMarked = existing.some(
              (m) => m.kind === 'delete' && getMarkChangeId(m) === changeId
            );
            if (!alreadyMarked) {
              origSetNodeProps(
                nodePath,
                {
                  authored: [...existing, delMark],
                },
                docRoot
              );
            }
            // A grid part is removed atomically. Its descendants may carry
            // independent text, row or column decisions.
            if (
              isTableElement(cur) ||
              isTableRowElement(cur) ||
              isTableCellElement(cur)
            ) {
              return;
            }
            if (isElementNode(cur)) {
              for (let i = cur.children.length - 1; i >= 0; i -= 1) {
                markSubtreeDeleted(
                  [...nodePath, i],
                  docRoot,
                  changeId,
                  delMark
                );
              }
              let updated = getNodeAtDoc(tx.getValue(), nodePath, docRoot);
              if (
                updated &&
                isElementNode(updated) &&
                updated.children.length > 1
              ) {
                const sameMarkList = (
                  a: ReadonlyArray<Record<string, unknown>>,
                  b: ReadonlyArray<Record<string, unknown>>
                ): boolean =>
                  a.length === b.length &&
                  a.every(
                    (ma, idx) =>
                      ma.kind === b[idx].kind &&
                      getMarkChangeId(ma) === getMarkChangeId(b[idx]) &&
                      getMarkAuthor(ma) === getMarkAuthor(b[idx]) &&
                      ma.key === b[idx].key
                  );
                for (let i = updated.children.length - 1; i > 0; i -= 1) {
                  const left = updated.children[i - 1];
                  const right = updated.children[i];
                  if (
                    isTextNode(left) &&
                    isTextNode(right) &&
                    samePropsObj(
                      nonReviewLeafProps(left),
                      nonReviewLeafProps(right)
                    ) &&
                    sameMarkList(
                      getAuthoredEntries(left),
                      getAuthoredEntries(right)
                    )
                  ) {
                    const leftPath = [...nodePath, i - 1];
                    if (right.text.length > 0) {
                      origInsertText(
                        leftPath,
                        left.text.length,
                        right.text,
                        docRoot
                      );
                    }
                    origRemoveNodes(nodePath, i, 1, docRoot);
                    updated = getNodeAtDoc(tx.getValue(), nodePath, docRoot);
                    if (!updated || !isElementNode(updated)) break;
                    i = Math.min(i, updated.children.length);
                  }
                }
              }
            }
          };

          const getSiblingsAtParent = (
            doc: DocumentValue,
            parentPath: Path,
            docRoot: string | undefined
          ): readonly Descendant[] => {
            if (parentPath.length === 0) {
              return docRoot && doc.roots && Object.hasOwn(doc.roots, docRoot)
                ? doc.roots[docRoot]
                : doc.children;
            }
            const parent = getNodeAtDoc(doc, parentPath, docRoot);
            return parent && isElementNode(parent) ? parent.children : [];
          };

          const findNearestLiveBlockBefore = (
            doc: DocumentValue,
            blockPath: Path,
            docRoot: string | undefined
          ): Path | null => {
            if (blockPath.length === 0) return null;
            const parentPath = blockPath.slice(0, -1);
            const startIdx = (blockPath.at(-1) ?? 0) - 1;
            const siblings = getSiblingsAtParent(doc, parentPath, docRoot);
            for (let i = startIdx; i >= 0; i -= 1) {
              const sib = siblings[i];
              if (isElementNode(sib) && !isStruckNode(sib)) {
                if (isVoidElementLike(getHostEditor(), sib)) return null;
                return [...parentPath, i];
              }
            }
            return null;
          };

          const findNearestLiveBlockAfter = (
            doc: DocumentValue,
            blockPath: Path,
            docRoot: string | undefined
          ): Path | null => {
            if (blockPath.length === 0) return null;
            const parentPath = blockPath.slice(0, -1);
            const startIdx = (blockPath.at(-1) ?? 0) + 1;
            const siblings = getSiblingsAtParent(doc, parentPath, docRoot);
            for (let i = startIdx; i < siblings.length; i += 1) {
              const sib = siblings[i];
              if (
                isElementNode(sib) &&
                !isStruckNode(sib) &&
                !isVoidElementLike(getHostEditor(), sib)
              ) {
                return [...parentPath, i];
              }
            }
            return null;
          };

          const findNearestLiveLeafInParent = (
            doc: DocumentValue,
            parentPath: Path,
            fromIdx: number,
            direction: -1 | 1,
            docRoot: string | undefined
          ): { readonly leaf: TextNode; readonly path: Path } | null => {
            const parent = getNodeAtDoc(doc, parentPath, docRoot);
            if (!parent || !isElementNode(parent)) return null;
            for (
              let i = fromIdx + direction;
              i >= 0 && i < parent.children.length;
              i += direction
            ) {
              const child = parent.children[i];
              if (
                isTextNode(child) &&
                !isStruckNode(child) &&
                child.text.length > 0
              ) {
                return { leaf: child, path: [...parentPath, i] };
              }
              if (
                isElementNode(child) &&
                !isStruckNode(child) &&
                !isVoidElementLike(getHostEditor(), child)
              ) {
                const hit =
                  direction < 0
                    ? findLastNonStruckTextPoint(
                        doc,
                        [...parentPath, i],
                        docRoot
                      )
                    : findFirstTextPoint(doc, [...parentPath, i], docRoot);
                if (hit) {
                  const n = getNodeAtDoc(doc, hit.path, docRoot);
                  if (
                    n &&
                    isTextNode(n) &&
                    !isStruckNode(n) &&
                    n.text.length > 0
                  ) {
                    return { leaf: n, path: hit.path };
                  }
                }
              }
            }
            return null;
          };

          const refuseSingleTextEdit = (): null => {
            emitRefusal({
              code: 'unrepresentable',
              message:
                'Cannot suggest edits inside an element that holds one text node.',
              reasons: ['single-text-element'],
            });
            const curSel = tx.selection();
            if (curSel) redirectedSelection = curSel;
            return null;
          };

          const comparePaths = (a: Path, b: Path): number => {
            const len = Math.min(a.length, b.length);
            for (let i = 0; i < len; i += 1) {
              if (a[i] !== b[i]) return a[i] - b[i];
            }
            return a.length - b.length;
          };

          const findFirstTextPath = (
            nodes: readonly Descendant[],
            prefix: readonly number[] = []
          ): Path | null => {
            for (let i = 0; i < nodes.length; i += 1) {
              const cur = nodes[i];
              const path = [...prefix, i];
              if (isTextNode(cur)) return path;
              if (isElementNode(cur)) {
                const hit = findFirstTextPath(cur.children, path);
                if (hit) return hit;
              }
            }
            return null;
          };

          const resolvePointFromAt = (
            at: unknown,
            optRoot?: string
          ): {
            readonly offset: number;
            readonly path: Path;
            readonly root?: string;
          } | null => {
            if (Array.isArray(at)) {
              const curVal = applyStepsToValue(host.getValue(), tx.steps);
              const node = getNodeAtDoc(curVal, at as Path, optRoot);
              if (node && isTextNode(node)) {
                return {
                  offset: node.text.length,
                  path: at as Path,
                  root: optRoot,
                };
              }
              if (node && isElementNode(node)) {
                const leafPath = findFirstTextPath(node.children, at as Path);
                if (leafPath) {
                  const leaf = getNodeAtDoc(curVal, leafPath, optRoot);
                  return {
                    offset: leaf && isTextNode(leaf) ? leaf.text.length : 0,
                    path: leafPath,
                    root: optRoot,
                  };
                }
              }
              return null;
            }
            if (at && typeof at === 'object') {
              const rec = at as Record<string, unknown>;
              const root = typeof rec.root === 'string' ? rec.root : optRoot;
              if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
                return { offset: rec.offset, path: rec.path as Path, root };
              }
              if (rec.anchor && typeof rec.anchor === 'object') {
                const anchor = rec.anchor as { offset?: number; path?: Path };
                if (
                  Array.isArray(anchor.path) &&
                  typeof anchor.offset === 'number'
                ) {
                  return { offset: anchor.offset, path: anchor.path, root };
                }
              }
            }
            return null;
          };

          const recordExpandedRangeDelete = (
            anchor: { readonly offset: number; readonly path: Path },
            focus: { readonly offset: number; readonly path: Path },
            root?: string
          ): { readonly offset: number; readonly path: Path } => {
            const cmp = comparePaths(anchor.path, focus.path);
            const ordered =
              cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset);
            const start = ordered ? anchor : focus;
            const end = ordered ? focus : anchor;
            if (pathEquals(start.path, end.path)) {
              const len = Math.max(0, end.offset - start.offset);
              if (len > 0) {
                recordTextDelete(start.path, start.offset, len, root);
              }
              return start;
            }
            const curVal = applyStepsToValue(host.getValue(), tx.steps);
            const startLeaf = getNodeAtDoc(curVal, start.path, root);
            if (startLeaf && isTextNode(startLeaf)) {
              const tail = Math.max(0, startLeaf.text.length - start.offset);
              if (tail > 0) {
                recordTextDelete(start.path, start.offset, tail, root);
              }
            }
            if (end.offset > 0) {
              recordTextDelete(end.path, 0, end.offset, root);
            }
            return start;
          };

          const isInlineReviewMode = (): boolean => {
            if (txProposeActive) return true;
            if (activeViewAuthored()?.intent === 'propose') return true;
            if (options.inlineReview === false) return false;
            if (state.viewMode !== 'raw') return false;
            if (options.inlineReview === true) return true;
            const curDoc = tx.getValue();
            if (collectAllInlineAuthored(curDoc).length > 0) return true;
            if (options.mode === 'suggesting') return false;
            return readSuggestionsFromValue(curDoc).length === 0;
          };

          const isForwardDeleteFromSelection = (
            path: Path,
            offset: number,
            sel: Selection | null
          ): boolean => {
            if (!sel || sel.kind !== 'text') return false;
            if (
              !pathEquals(sel.anchor.path, sel.focus.path) ||
              sel.anchor.offset !== sel.focus.offset
            ) {
              return false;
            }
            const cmp = comparePaths(path, sel.anchor.path);
            if (cmp > 0) return true;
            if (cmp < 0) return false;
            return offset >= sel.anchor.offset;
          };

          let lastInlineDeleteRedirect: {
            readonly afterStruck: Point;
            readonly preOffset: number;
            readonly prePath: Path;
            readonly root: string | undefined;
          } | null = null;

          const recordInlineDeleteRedirect = (
            prePath: Path,
            preOffset: number,
            root: string | undefined,
            afterStruck: Point
          ): void => {
            lastInlineDeleteRedirect = {
              afterStruck,
              preOffset,
              prePath,
              root,
            };
          };

          const resolvePostDeleteInsertPoint = (
            path: Path,
            offset: number,
            root: string | undefined
          ): { readonly offset: number; readonly path: Path } => {
            const pending = lastInlineDeleteRedirect;
            lastInlineDeleteRedirect = null;
            if (
              pending &&
              pending.root === normalizeRoot(root) &&
              pathEquals(pending.prePath, path) &&
              pending.preOffset === offset
            ) {
              return pending.afterStruck;
            }
            return { offset, path };
          };

          const mergeAdjacentEqualTextLeaves = (
            parentPath: Path,
            aroundIdx: number,
            root?: string,
            caret?: Point
          ): Point | undefined => {
            let curCaret = caret;
            const curDoc = tx.getValue();
            const parent = getNodeAtDoc(curDoc, parentPath, root);
            if (!parent || !isElementNode(parent)) return curCaret;
            const tryMergePair = (leftIdx: number): boolean => {
              const pNode = getNodeAtDoc(tx.getValue(), parentPath, root);
              if (!pNode || !isElementNode(pNode)) return false;
              if (leftIdx < 0 || leftIdx + 1 >= pNode.children.length) {
                return false;
              }
              const left = pNode.children[leftIdx];
              const right = pNode.children[leftIdx + 1];
              if (
                !left ||
                !right ||
                !isTextNode(left) ||
                !isTextNode(right) ||
                !sameAllLeafProps(left, right)
              ) {
                return false;
              }
              const leftLen = left.text.length;
              const leftPath = [...parentPath, leftIdx];
              const rightPath = [...parentPath, leftIdx + 1];
              if (right.text.length > 0) {
                origInsertText(leftPath, leftLen, right.text, root);
              }
              origRemoveNodes(parentPath, leftIdx + 1, 1, root);
              if (curCaret) {
                if (pathEquals(curCaret.path, rightPath)) {
                  curCaret = {
                    offset: leftLen + curCaret.offset,
                    path: leftPath,
                  };
                } else if (
                  curCaret.path.length === parentPath.length + 1 &&
                  pathEquals(curCaret.path.slice(0, -1), parentPath) &&
                  (curCaret.path.at(-1) ?? 0) > leftIdx + 1
                ) {
                  curCaret = {
                    offset: curCaret.offset,
                    path: [...parentPath, (curCaret.path.at(-1) ?? 0) - 1],
                  };
                }
              }
              return true;
            };
            // Merge right neighbor first, then left neighbor.
            tryMergePair(aroundIdx);
            if (aroundIdx > 0) tryMergePair(aroundIdx - 1);
            return curCaret;
          };

          const samePropsObj = (
            a: Readonly<Record<string, unknown>>,
            b: Readonly<Record<string, unknown>>
          ): boolean => {
            const aKeys = Object.keys(a);
            const bKeys = Object.keys(b);
            if (aKeys.length !== bKeys.length) return false;
            for (const k of aKeys) {
              if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
            }
            return true;
          };

          const applyInlineInsert = (
            path: Path,
            offset: number,
            text: string,
            root: string | undefined,
            proposing: boolean
          ): Point | null => {
            lastInlineDeleteRedirect = null;
            if (txRefused || text.length === 0) return null;
            const docRoot = normalizeRoot(root);
            if (isTargetLocked(path, docRoot)) return null;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return null;

            // A struck block occupies the gap between its live neighbors.
            const blockPath = findBlockAncestorPath(curDoc, path, docRoot);
            const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
            if (
              curBlock &&
              isElementNode(curBlock) &&
              isStruckNode(curBlock) &&
              !hasAuthoredKind(curBlock, 'join')
            ) {
              const prevLivePath = findNearestLiveBlockBefore(
                curDoc,
                blockPath,
                docRoot
              );
              if (prevLivePath) {
                const endPt =
                  findLastNonStruckTextPoint(curDoc, prevLivePath, docRoot) ??
                  findLastTextPoint(curDoc, prevLivePath, docRoot);
                if (endPt) {
                  const pt = applyInlineInsert(
                    endPt.path,
                    endPt.offset,
                    text,
                    docRoot,
                    proposing
                  );
                  if (pt) {
                    redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                  }
                  return pt;
                }
              }
              const nextPath = findNearestLiveBlockAfter(
                curDoc,
                blockPath,
                docRoot
              );
              const start =
                nextPath && findFirstTextPoint(curDoc, nextPath, docRoot);
              if (start) {
                return applyInlineInsert(
                  start.path,
                  start.offset,
                  text,
                  docRoot,
                  proposing
                );
              }
              const blockParentPath = blockPath.slice(0, -1);
              const blockIdx = blockPath.at(-1) ?? 0;
              if (proposing) allowInternalInlineAuthored = true;
              const activeStored = readActiveStoredMarks();
              if (activeStored !== null) {
                txStoredMarks = null;
                origSetStoredMarks(null);
              }
              const leafProps = activeStored ?? {};
              const insLeaf = (proposing
                ? {
                    ...leafProps,
                    authored: [makeInlineMark('insert')],
                    text,
                  }
                : { ...leafProps, text }) as unknown as TextNode;
              const newPara: ElementNode = {
                ...(proposing ? { authored: [makeInlineMark('insert')] } : {}),
                children: [insLeaf],
                type: 'paragraph',
              };
              origInsertNodes(blockParentPath, blockIdx, [newPara], docRoot);
              const pt: Point = {
                offset: text.length,
                path: [...blockParentPath, blockIdx, 0],
              };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            const origLeaf = getNodeAtDoc(curDoc, path, docRoot);
            if (!origLeaf || !isTextNode(origLeaf)) return null;
            const parentPath = path.slice(0, -1);
            const origLeafIdx = path.at(-1) ?? 0;
            const parent = getNodeAtDoc(curDoc, parentPath, docRoot);
            if (!parent || !isElementNode(parent)) return null;
            if (
              proposing &&
              isSingleTextElement(getHostEditor(), parent.type)
            ) {
              return refuseSingleTextEdit();
            }
            const parentSplitKey = `${docRoot ?? ''}:${parentPath.join(',')}`;
            let resolvedPath = path;
            let leafIdx = origLeafIdx;
            let leaf = origLeaf;
            let resolvedOffset = offset;
            if (
              proposing &&
              resolvedOffset > leaf.text.length &&
              txEagerSplitParents.has(parentSplitKey)
            ) {
              let rem = resolvedOffset;
              let curIdx = leafIdx;
              while (
                rem > leaf.text.length &&
                curIdx + 1 < parent.children.length
              ) {
                const nextChild = parent.children[curIdx + 1];
                if (!isTextNode(nextChild)) break;
                rem -= leaf.text.length;
                curIdx += 1;
                leaf = nextChild;
              }
              leafIdx = curIdx;
              resolvedPath = [...parentPath, curIdx];
              resolvedOffset = rem;
            }
            const clampedOff = Math.max(
              0,
              Math.min(resolvedOffset, leaf.text.length)
            );
            const actor = currentAuthorId();
            const struck = isStruckNode(leaf);

            const activeStored = readActiveStoredMarks();
            const hasStored = activeStored !== null;
            let baseProps: Record<string, unknown> = hasStored
              ? { ...activeStored }
              : nonReviewLeafProps(leaf);
            if (hasStored) {
              txStoredMarks = null;
              origSetStoredMarks(null);
            } else if (
              struck &&
              Object.keys(baseProps).length === 0 &&
              clampedOff > 0 &&
              clampedOff < leaf.text.length
            ) {
              const nextLive = findNearestLiveLeafInParent(
                curDoc,
                parentPath,
                leafIdx,
                1,
                docRoot
              );
              if (
                nextLive &&
                pathEquals(nextLive.path.slice(0, -1), parentPath)
              ) {
                const nextMarks = nonReviewLeafProps(nextLive.leaf);
                if (Object.keys(nextMarks).length > 0) {
                  baseProps = nextMarks;
                }
              }
            }

            if (proposing) allowInternalInlineAuthored = true;

            const makeInsertedLeaf = (
              outerInsertions: ReadonlyArray<Record<string, unknown>> = []
            ): TextNode =>
              proposing
                ? {
                    ...baseProps,
                    authored: [...outerInsertions, makeInlineMark('insert')],
                    text,
                  }
                : { ...baseProps, text };

            const matchesInsertion = (mark: Record<string, unknown>) =>
              getMarkAuthor(mark) === actor &&
              (!txProposeGroupId ||
                getMarkChangeId(mark) === txProposeGroupId) &&
              sameValue(
                isPlainRecord(mark.data) ? mark.data : undefined,
                txProposeData
              );

            const canExtend = (node: TextNode) => {
              if (!samePropsObj(nonReviewLeafProps(node), baseProps)) {
                return false;
              }
              const entries = getAuthoredEntries(node);
              if (!proposing) return entries.length === 0;
              const last = entries.at(-1);
              if (!last || entries.some((m) => m.kind !== 'insert')) {
                return false;
              }
              // Only a caret inside a nested insertion inherits its outer authors.
              return node === leaf
                ? matchesInsertion(last)
                : entries.every(matchesInsertion);
            };

            const insertBeside = (after: boolean): Point => {
              const index = leafIdx + (after ? 1 : -1);
              const sibling = parent.children[index];
              let pt: Point;
              if (isTextNode(sibling) && canExtend(sibling)) {
                const target = [...parentPath, index];
                const start = after ? 0 : sibling.text.length;
                origInsertText(target, start, text, docRoot);
                pt = { offset: start + text.length, path: target };
              } else {
                if (proposing) txEagerSplitParents.add(parentSplitKey);
                const at = after ? index : leafIdx;
                origInsertNodes(parentPath, at, [makeInsertedLeaf()], docRoot);
                pt = { offset: text.length, path: [...parentPath, at] };
              }
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            };

            // 1. Struck [delete] leaf: paste lands after; typing/IME splits strictly inside and stays outside at edges.
            if (struck) {
              if (isPaste || clampedOff >= leaf.text.length) {
                return insertBeside(true);
              }
              if (clampedOff === 0) return insertBeside(false);
              origSplitLeaf(resolvedPath, clampedOff, docRoot);
              if (proposing) txEagerSplitParents.add(parentSplitKey);
              origInsertNodes(
                parentPath,
                leafIdx + 1,
                [makeInsertedLeaf()],
                docRoot
              );
              const pt: Point = {
                offset: text.length,
                path: [...parentPath, leafIdx + 1],
              };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // 2. Editing mode on non-struck leaf: native insert (honoring sanitized storedMarks if changed).
            if (!proposing) {
              if (
                hasStored &&
                !samePropsObj(nonReviewLeafProps(leaf), baseProps)
              ) {
                if (leaf.text.length === 0) {
                  const clearPatch: Record<string, unknown> = {};
                  for (const k of Object.keys(nonReviewLeafProps(leaf))) {
                    if (!Object.hasOwn(baseProps, k)) clearPatch[k] = undefined;
                  }
                  origSetLeafMarks(
                    resolvedPath,
                    { ...clearPatch, ...baseProps },
                    docRoot
                  );
                  origInsertText(resolvedPath, 0, text, docRoot);
                  const pt: Point = { offset: text.length, path: resolvedPath };
                  redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                  return pt;
                }
                if (clampedOff === 0) return insertBeside(false);
                if (clampedOff >= leaf.text.length) return insertBeside(true);
                const rightText = leaf.text.slice(clampedOff);
                origDeleteText(
                  resolvedPath,
                  clampedOff,
                  rightText.length,
                  docRoot
                );
                const rightLeaf = {
                  ...cloneValue(leaf),
                  text: rightText,
                } as unknown as TextNode;
                origInsertNodes(
                  parentPath,
                  leafIdx + 1,
                  [makeInsertedLeaf(), rightLeaf],
                  docRoot
                );
                const pt: Point = {
                  offset: text.length,
                  path: [...parentPath, leafIdx + 1],
                };
                redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                return pt;
              }
              origInsertText(resolvedPath, clampedOff, text, docRoot);
              return { offset: clampedOff + text.length, path: resolvedPath };
            }

            // 3. Suggesting mode on own extensible [insert:actor] leaf: extend in place when marks match.
            if (canExtend(leaf)) {
              origInsertText(resolvedPath, clampedOff, text, docRoot);
              const pt: Point = {
                offset: clampedOff + text.length,
                path: resolvedPath,
              };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // 4. Suggesting mode on empty plain leaf: replace in place with [insert:actor].
            if (
              leaf.text.length === 0 &&
              getAuthoredEntries(leaf).length === 0
            ) {
              const clearPatch: Record<string, unknown> = {};
              if (hasStored) {
                for (const k of Object.keys(nonReviewLeafProps(leaf))) {
                  if (!Object.hasOwn(baseProps, k)) clearPatch[k] = undefined;
                }
              }
              origSetNodeProps(
                resolvedPath,
                {
                  ...clearPatch,
                  ...baseProps,
                  authored: [makeInlineMark('insert')],
                },
                docRoot
              );
              origInsertText(resolvedPath, 0, text, docRoot);
              const pt: Point = { offset: text.length, path: resolvedPath };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // 5. Suggesting mode at edges or inside plain / other-author leaf.
            if (clampedOff === 0) return insertBeside(false);
            if (clampedOff >= leaf.text.length) return insertBeside(true);
            origSplitLeaf(resolvedPath, clampedOff, docRoot);
            txEagerSplitParents.add(parentSplitKey);
            const outerInsertions = getAuthoredEntries(leaf).filter(
              (mark) => mark.kind === 'insert'
            );
            origInsertNodes(
              parentPath,
              leafIdx + 1,
              [makeInsertedLeaf(outerInsertions)],
              docRoot
            );
            const pt: Point = {
              offset: text.length,
              path: [...parentPath, leafIdx + 1],
            };
            redirectedSelection = makeCollapsedTextSel(pt, docRoot);
            return pt;
          };

          const applyInlineDelete = (
            path: Path,
            offset: number,
            length: number,
            root: string | undefined,
            preferForward = false,
            forcedId?: string
          ): Point | null => {
            if (txRefused || length <= 0) return null;
            const docRoot = normalizeRoot(root);
            if (isTargetLocked(path, docRoot)) return null;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return null;
            const leaf = getNodeAtDoc(curDoc, path, docRoot);
            if (!leaf || !isTextNode(leaf)) return null;
            const parentPath = path.slice(0, -1);
            const leafIdx = path.at(-1) ?? 0;
            const parent = getNodeAtDoc(curDoc, parentPath, docRoot);
            if (!parent || !isElementNode(parent)) return null;
            if (isSingleTextElement(getHostEditor(), parent.type)) {
              return refuseSingleTextEdit();
            }

            const start = Math.max(0, Math.min(offset, leaf.text.length));
            const end = Math.max(
              start,
              Math.min(offset + length, leaf.text.length)
            );
            const delLen = end - start;
            if (delLen <= 0) return { offset: start, path };

            allowInternalInlineAuthored = true;
            const actor = currentAuthorId();

            // 1. Already struck: redirect single-character Backspace/Delete to nearest live sibling text.
            if (isStruckNode(leaf)) {
              if (delLen === 1 && !forcedId) {
                const liveNeighbor = findNearestLiveLeafInParent(
                  curDoc,
                  parentPath,
                  leafIdx,
                  preferForward ? 1 : -1,
                  docRoot
                );
                if (liveNeighbor) {
                  const targetOff = preferForward
                    ? 0
                    : liveNeighbor.leaf.text.length - 1;
                  return applyInlineDelete(
                    liveNeighbor.path,
                    targetOff,
                    1,
                    docRoot,
                    preferForward
                  );
                }
              }
              recordInlineDeleteRedirect(path, start, docRoot, {
                offset: end,
                path,
              });
              const pt: Point = preferForward
                ? { offset: end, path }
                : { offset: start, path };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // 2. Own [insert:actor] leaf (including nested inside another author's insert): delete characters directly.
            const leafEntries = getAuthoredEntries(leaf);
            const lastLeafEntry = leafEntries.at(-1);
            const isOwnInsertLeaf =
              lastLeafEntry !== undefined &&
              leafEntries.every((m) => m.kind === 'insert') &&
              getMarkAuthor(lastLeafEntry) === actor;
            if (isOwnInsertLeaf) {
              origDeleteText(path, start, delLen, docRoot);
              if (delLen === leaf.text.length && parent.children.length > 1) {
                origRemoveNodes(parentPath, leafIdx, 1, docRoot);
                const afterParent = getNodeAtDoc(
                  tx.getValue(),
                  parentPath,
                  docRoot
                );
                if (afterParent && isElementNode(afterParent)) {
                  const prev =
                    leafIdx > 0 ? afterParent.children[leafIdx - 1] : undefined;
                  const nextLeaf = afterParent.children[leafIdx];
                  let pt: Point =
                    prev && isTextNode(prev)
                      ? {
                          offset: prev.text.length,
                          path: [...parentPath, leafIdx - 1],
                        }
                      : nextLeaf && isTextNode(nextLeaf)
                        ? { offset: 0, path: [...parentPath, leafIdx] }
                        : { offset: 0, path: [...parentPath, 0] };
                  pt =
                    mergeAdjacentEqualTextLeaves(
                      parentPath,
                      Math.max(0, leafIdx - 1),
                      docRoot,
                      pt
                    ) ?? pt;
                  recordInlineDeleteRedirect(path, start, docRoot, pt);
                  redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                  return pt;
                }
              }
              const pt: Point = { offset: start, path };
              recordInlineDeleteRedirect(path, start, docRoot, pt);
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            const deletedText = leaf.text.slice(start, end);
            const nextSib = parent.children[leafIdx + 1];
            const prevSib =
              leafIdx > 0 ? parent.children[leafIdx - 1] : undefined;

            // 3. Coalesce backward into adjacent trailing [delete:actor] leaf (contiguous Backspaces -> 1 proposal).
            if (
              end === leaf.text.length &&
              nextSib &&
              isTextNode(nextSib) &&
              getSingleInlineAuthor(nextSib, 'delete') === actor &&
              sameNonReviewMarks(nextSib, leaf)
            ) {
              const nextPath = [...parentPath, leafIdx + 1];
              const mergedLen = deletedText.length + nextSib.text.length;
              origDeleteText(path, start, delLen, docRoot);
              origInsertText(nextPath, 0, deletedText, docRoot);
              if (start === 0 && parent.children.length > 1) {
                origRemoveNodes(parentPath, leafIdx, 1, docRoot);
                recordInlineDeleteRedirect(path, start, docRoot, {
                  offset: mergedLen,
                  path: [...parentPath, leafIdx],
                });
                const pt: Point =
                  prevSib && isTextNode(prevSib)
                    ? {
                        offset: prevSib.text.length,
                        path: [...parentPath, leafIdx - 1],
                      }
                    : { offset: 0, path: [...parentPath, leafIdx] };
                redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                return pt;
              }
              recordInlineDeleteRedirect(path, start, docRoot, {
                offset: mergedLen,
                path: nextPath,
              });
              const pt: Point = { offset: start, path };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // 4. Coalesce forward into adjacent preceding [delete:actor] leaf (contiguous Delete keys -> 1 proposal).
            if (
              start === 0 &&
              prevSib &&
              isTextNode(prevSib) &&
              getSingleInlineAuthor(prevSib, 'delete') === actor &&
              sameNonReviewMarks(prevSib, leaf)
            ) {
              const prevPath = [...parentPath, leafIdx - 1];
              const prevLen = prevSib.text.length;
              const afterStruck: Point = {
                offset: prevLen + deletedText.length,
                path: prevPath,
              };
              origInsertText(prevPath, prevLen, deletedText, docRoot);
              origDeleteText(path, 0, delLen, docRoot);
              recordInlineDeleteRedirect(path, start, docRoot, afterStruck);
              if (end === leaf.text.length && parent.children.length > 1) {
                origRemoveNodes(parentPath, leafIdx, 1, docRoot);
                redirectedSelection = makeCollapsedTextSel(
                  afterStruck,
                  docRoot
                );
                return afterStruck;
              }
              const pt: Point = { offset: 0, path };
              redirectedSelection = makeCollapsedTextSel(pt, docRoot);
              return pt;
            }

            // Split in place so the proposal never removes and reinserts unchanged text.
            const hasSuffix = end < leaf.text.length;
            if (hasSuffix) origSplitLeaf(path, end, docRoot);
            if (start > 0) origSplitLeaf(path, start, docRoot);
            const struckIndex = start > 0 ? leafIdx + 1 : leafIdx;
            const struckEnd = {
              offset: deletedText.length,
              path: [...parentPath, struckIndex],
            };
            const deleteMark = makeInlineMark('delete', undefined, forcedId);
            origSetNodeProps(
              struckEnd.path,
              { authored: [...getAuthoredEntries(leaf), deleteMark] },
              docRoot
            );
            recordInlineDeleteRedirect(path, start, docRoot, struckEnd);
            let pt: Point = { offset: start, path };
            if (preferForward) {
              pt = hasSuffix
                ? { offset: 0, path: [...parentPath, struckIndex + 1] }
                : struckEnd;
            } else if (
              start === 0 &&
              !hasSuffix &&
              prevSib &&
              isTextNode(prevSib)
            ) {
              pt = {
                offset: prevSib.text.length,
                path: [...parentPath, leafIdx - 1],
              };
            }
            redirectedSelection = makeCollapsedTextSel(pt, docRoot);
            return pt;
          };

          const findBlockAncestorPath = (
            doc: DocumentValue,
            leafPath: Path,
            root?: string
          ): Path => {
            const editorInst = getHostEditor();
            for (let len = leafPath.length - 1; len >= 1; len -= 1) {
              const candPath = leafPath.slice(0, len);
              const cand = getNodeAtDoc(doc, candPath, root);
              if (
                cand &&
                isElementNode(cand) &&
                !editorInst?.kit.schema.isInline(cand.type) &&
                cand.type !== 'link' &&
                cand.type !== 'a'
              ) {
                return candPath;
              }
            }
            return leafPath.slice(0, 1);
          };

          const findLastTextPoint = (
            doc: DocumentValue,
            targetPath: Path,
            root?: string
          ): Point | null => {
            const node = getNodeAtDoc(doc, targetPath, root);
            if (!node) return null;
            if (isTextNode(node)) {
              return { offset: node.text.length, path: targetPath };
            }
            if (isVoidElementLike(getHostEditor(), node)) return null;
            for (let i = node.children.length - 1; i >= 0; i -= 1) {
              const hit = findLastTextPoint(doc, [...targetPath, i], root);
              if (hit) return hit;
            }
            return null;
          };

          const findFirstTextPoint = (
            doc: DocumentValue,
            targetPath: Path,
            root?: string
          ): Point | null => {
            const node = getNodeAtDoc(doc, targetPath, root);
            if (!node) return null;
            if (isTextNode(node)) return { offset: 0, path: targetPath };
            if (isVoidElementLike(getHostEditor(), node)) return null;
            for (let i = 0; i < node.children.length; i += 1) {
              const hit = findFirstTextPoint(doc, [...targetPath, i], root);
              if (hit) return hit;
            }
            return null;
          };

          const isInlineElementNode = (node: Descendant): boolean => {
            if (!isElementNode(node)) return false;
            return (
              Boolean(getHostEditor()?.kit.schema.isInline(node.type)) ||
              node.type === 'link' ||
              node.type === 'a'
            );
          };

          const isBlockEmptyPlain = (block: ElementNode): boolean =>
            block.children.length === 1 &&
            isTextNode(block.children[0]) &&
            block.children[0].text.length === 0;

          const applyStruckBlockEnter = (
            blockPath: Path,
            docRoot: string | undefined,
            proposing: boolean
          ): void => {
            const curDoc = tx.getValue();
            const blockParentPath = blockPath.slice(0, -1);
            const blockIdx = blockPath.at(-1) ?? 0;
            const prevLivePath = findNearestLiveBlockBefore(
              curDoc,
              blockPath,
              docRoot
            );
            const insertIdx = prevLivePath
              ? (prevLivePath.at(-1) ?? 0) + 1
              : blockIdx;
            let newPara: ElementNode;
            if (proposing) {
              allowInternalInlineAuthored = true;
              const splitId = getTxSharedSplitId();
              const splitKey = mintBoundaryKey();
              let priorEnds: Array<Record<string, unknown>> = [];
              if (prevLivePath) {
                const prevNode = getNodeAtDoc(
                  tx.getValue(),
                  prevLivePath,
                  docRoot
                );
                if (prevNode && isElementNode(prevNode)) {
                  const prevMarks = getAuthoredEntries(prevNode);
                  priorEnds = prevMarks.filter((m) => m.kind === 'end');
                  const prevNonEnds = prevMarks.filter((m) => m.kind !== 'end');
                  origSetNodeProps(
                    prevLivePath,
                    {
                      authored: [
                        ...prevNonEnds,
                        makeInlineMark('end', undefined, splitId, {
                          key: splitKey,
                        }),
                      ],
                    },
                    docRoot
                  );
                }
              }
              newPara = {
                authored: [
                  ...priorEnds,
                  makeInlineMark('split', undefined, splitId, {
                    key: splitKey,
                  }),
                ],
                children: [{ text: '' }],
                type: 'paragraph',
              };
            } else {
              newPara = {
                children: [{ text: '' }],
                type: 'paragraph',
              };
            }
            origInsertNodes(blockParentPath, insertIdx, [newPara], docRoot);
            const pt: Point = {
              offset: 0,
              path: [...blockParentPath, insertIdx, 0],
            };
            redirectedSelection = makeCollapsedTextSel(pt, docRoot);
          };

          const applyInlineSplit = (
            path: Path,
            position: number,
            props: Readonly<Record<string, unknown>> | undefined,
            root?: string
          ): void => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            if (isTargetLocked(path, docRoot)) return;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return;
            const target = getNodeAtDoc(curDoc, path, docRoot);
            if (!target) return;

            // Splitting an inline element (e.g. link during Enter inside a link):
            // tag left/right halves with paired cut marks under the tx's shared split id.
            if (isElementNode(target) && isInlineElementNode(target)) {
              allowInternalInlineAuthored = true;
              const splitId = getTxSharedSplitId();
              const cutKey = mintBoundaryKey();
              origSplitNode(path, position, props, docRoot);
              const rightPath = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
              const leftAfter = getNodeAtDoc(tx.getValue(), path, docRoot);
              const rightAfter = getNodeAtDoc(
                tx.getValue(),
                rightPath,
                docRoot
              );
              if (leftAfter && isElementNode(leftAfter)) {
                origSetNodeProps(
                  path,
                  {
                    authored: [
                      ...getAuthoredEntries(leftAfter),
                      makeInlineMark('split', undefined, splitId, {
                        cut: cutKey,
                        side: 'end',
                      }),
                    ],
                  },
                  docRoot
                );
              }
              if (rightAfter && isElementNode(rightAfter)) {
                origSetNodeProps(
                  rightPath,
                  {
                    authored: [
                      ...getAuthoredEntries(rightAfter),
                      makeInlineMark('split', undefined, splitId, {
                        cut: cutKey,
                        side: 'start',
                      }),
                    ],
                  },
                  docRoot
                );
              }
              return;
            }

            const blockPath = isTextNode(target) ? path.slice(0, -1) : path;
            const blockNode = getNodeAtDoc(curDoc, blockPath, docRoot);
            if (
              blockNode &&
              isElementNode(blockNode) &&
              isSingleTextElement(getHostEditor(), blockNode.type)
            ) {
              refuseSingleTextEdit();
              return;
            }
            if (
              blockNode &&
              isElementNode(blockNode) &&
              isStruckNode(blockNode) &&
              !hasAuthoredKind(blockNode, 'join')
            ) {
              applyStruckBlockEnter(blockPath, docRoot, true);
              return;
            }
            allowInternalInlineAuthored = true;
            const splitId = getTxSharedSplitId();
            const splitKey = mintBoundaryKey();

            // Enter inside an inline element (e.g. link) when caller passes blockPath and position = inlineIdx + 1:
            // split the inline element at the caret first so both halves carry paired `cut` marks and reject merges cleanly.
            let splitPath = path;
            let splitPos = position;
            let splitInsideInline = false;
            const curSel = redirectedSelection ?? tx.selection();
            if (
              isElementNode(target) &&
              curSel?.kind === 'text' &&
              pathEquals(curSel.anchor.path, curSel.focus.path) &&
              curSel.anchor.offset === curSel.focus.offset &&
              curSel.anchor.path.length >= path.length + 2 &&
              isPathPrefix(path, curSel.anchor.path)
            ) {
              const childIdx = curSel.anchor.path[path.length];
              const inlineChild =
                childIdx !== undefined ? target.children[childIdx] : undefined;
              if (
                inlineChild &&
                isElementNode(inlineChild) &&
                isInlineElementNode(inlineChild)
              ) {
                const inlinePath = [...path, childIdx];
                const leafIdxInInline =
                  curSel.anchor.path[path.length + 1] ?? 0;
                const inlineLeaf = inlineChild.children[leafIdxInInline];
                if (
                  inlineLeaf &&
                  isTextNode(inlineLeaf) &&
                  curSel.anchor.offset > 0 &&
                  curSel.anchor.offset < inlineLeaf.text.length
                ) {
                  const cutKey = mintBoundaryKey();
                  origSplitNode(
                    [...inlinePath, leafIdxInInline],
                    curSel.anchor.offset,
                    undefined,
                    docRoot
                  );
                  const rightInlinePath = [...path, childIdx + 1];
                  const leftInline = getNodeAtDoc(
                    tx.getValue(),
                    inlinePath,
                    docRoot
                  );
                  const rightInline = getNodeAtDoc(
                    tx.getValue(),
                    rightInlinePath,
                    docRoot
                  );
                  if (leftInline && isElementNode(leftInline)) {
                    origSetNodeProps(
                      inlinePath,
                      {
                        authored: [
                          ...getAuthoredEntries(leftInline),
                          makeInlineMark('split', undefined, splitId, {
                            cut: cutKey,
                            side: 'end',
                          }),
                        ],
                      },
                      docRoot
                    );
                  }
                  if (rightInline && isElementNode(rightInline)) {
                    origSetNodeProps(
                      rightInlinePath,
                      {
                        authored: [
                          ...getAuthoredEntries(rightInline),
                          makeInlineMark('split', undefined, splitId, {
                            cut: cutKey,
                            side: 'start',
                          }),
                        ],
                      },
                      docRoot
                    );
                  }
                  splitPath = path;
                  splitPos = childIdx + 1;
                  splitInsideInline = true;
                }
              }
            } else if (
              isTextNode(target) &&
              blockNode &&
              isElementNode(blockNode) &&
              blockPath.length > 0
            ) {
              const leafIdx = path.at(-1) ?? 0;
              if (
                position === target.text.length &&
                leafIdx + 1 < blockNode.children.length
              ) {
                splitPath = blockPath;
                splitPos = leafIdx + 1;
              } else if (position === 0 && leafIdx > 0) {
                splitPath = blockPath;
                splitPos = leafIdx;
              }
            }

            origSplitNode(splitPath, splitPos, props, docRoot);
            if (blockPath.length === 0) return;

            const leftBlock = getNodeAtDoc(tx.getValue(), blockPath, docRoot);
            const newBlockPath = [
              ...blockPath.slice(0, -1),
              (blockPath.at(-1) ?? 0) + 1,
            ];
            const newBlock = getNodeAtDoc(tx.getValue(), newBlockPath, docRoot);
            const hasNewBlock = Boolean(newBlock && isElementNode(newBlock));
            let priorEnds: Array<Record<string, unknown>> = [];
            if (leftBlock && isElementNode(leftBlock)) {
              // If splitting at the start of a struck/inserted leaf created an empty leading leaf carrying inherited review marks, strip those review marks.
              if (
                leftBlock.children.length === 1 &&
                isTextNode(leftBlock.children[0]) &&
                leftBlock.children[0].text.length === 0 &&
                getAuthoredEntries(leftBlock.children[0]).length > 0
              ) {
                origSetNodeProps(
                  [...blockPath, 0],
                  { authored: undefined },
                  docRoot
                );
              }
              if (hasNewBlock) {
                const leftMarks = getAuthoredEntries(leftBlock);
                priorEnds = leftMarks.filter((m) => m.kind === 'end');
                const leftNonEnds = leftMarks.filter((m) => m.kind !== 'end');
                origSetNodeProps(
                  blockPath,
                  {
                    authored: [
                      ...leftNonEnds,
                      makeInlineMark('end', undefined, splitId, {
                        key: splitKey,
                      }),
                    ],
                  },
                  docRoot
                );
              }
            }

            if (newBlock && isElementNode(newBlock)) {
              // Keep the author's insertion mark on an empty continuation of their own suggestion.
              if (
                newBlock.children.length === 1 &&
                isTextNode(newBlock.children[0]) &&
                newBlock.children[0].text.length === 0 &&
                getAuthoredEntries(newBlock.children[0]).length > 0 &&
                !getAuthoredEntries(newBlock.children[0]).some(
                  (m) =>
                    m.kind === 'insert' &&
                    getMarkAuthor(m) === resolveAuthorId()
                )
              ) {
                origSetNodeProps(
                  [...newBlockPath, 0],
                  { authored: undefined },
                  docRoot
                );
              }
              const keptMarks = getAuthoredEntries(newBlock).filter(
                (m) =>
                  m.kind !== 'split' &&
                  m.kind !== 'join' &&
                  m.kind !== 'end' &&
                  !(
                    (m.kind === 'format' || m.kind === 'update') &&
                    typeof m.key === 'string' &&
                    blockNode &&
                    Object.hasOwn(blockNode, m.key) &&
                    !Object.hasOwn(newBlock, m.key)
                  )
              );
              origSetNodeProps(
                newBlockPath,
                {
                  authored: [
                    ...keptMarks,
                    ...priorEnds,
                    makeInlineMark('split', undefined, splitId, {
                      key: splitKey,
                    }),
                  ],
                },
                docRoot
              );
              if (splitInsideInline) {
                const firstPt = findFirstTextPoint(
                  tx.getValue(),
                  newBlockPath,
                  docRoot
                );
                if (firstPt) {
                  redirectedSelection = makeCollapsedTextSel(firstPt, docRoot);
                }
              }
            }
          };

          const isPathPrefix = (prefix: Path, target: Path): boolean =>
            prefix.length <= target.length &&
            prefix.every((seg, i) => target[i] === seg);

          const findLastNonStruckTextPoint = (
            doc: DocumentValue,
            targetPath: Path,
            root?: string
          ): Point | null => {
            const node = getNodeAtDoc(doc, targetPath, root);
            if (!node) return null;
            if (isTextNode(node)) {
              return isStruckNode(node)
                ? null
                : { offset: node.text.length, path: targetPath };
            }
            if (
              isVoidElementLike(getHostEditor(), node) ||
              isStruckNode(node)
            ) {
              return null;
            }
            for (let i = node.children.length - 1; i >= 0; i -= 1) {
              const hit = findLastNonStruckTextPoint(
                doc,
                [...targetPath, i],
                root
              );
              if (hit) return hit;
            }
            return null;
          };

          const stripDeleteMarksInSubtree = (
            nodePath: Path,
            docRoot: string | undefined
          ): void => {
            const cur = getNodeAtDoc(tx.getValue(), nodePath, docRoot);
            if (!cur) return;
            if (isTextNode(cur)) {
              const entries = getAuthoredEntries(cur);
              if (!entries.some((m) => m.kind === 'delete')) return;
              const kept = entries.filter((m) => m.kind !== 'delete');
              origSetNodeProps(
                nodePath,
                { authored: kept.length > 0 ? kept : undefined },
                docRoot
              );
              if (nodePath.length > 1) {
                mergeAdjacentEqualTextLeaves(
                  nodePath.slice(0, -1),
                  nodePath.at(-1) ?? 0,
                  docRoot
                );
              }
              return;
            }
            if (isElementNode(cur)) {
              for (let i = cur.children.length - 1; i >= 0; i -= 1) {
                stripDeleteMarksInSubtree([...nodePath, i], docRoot);
              }
            }
          };

          const applyInlineJoin = (
            path: Path,
            root?: string,
            forcedId?: string
          ): void => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            if (path.length === 0 || (path.at(-1) ?? 0) <= 0) return;
            if (isTargetLocked(path, docRoot)) return;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return;
            const block = getNodeAtDoc(curDoc, path, docRoot);
            if (!block || !isElementNode(block)) return;
            const parentPath = path.slice(0, -1);
            const blockIdx = path.at(-1) ?? 1;
            const prevPath = [...parentPath, blockIdx - 1];
            const prevBlock = getNodeAtDoc(curDoc, prevPath, docRoot);
            if (!prevBlock || !isElementNode(prevBlock)) return;
            if (isTableElement(prevBlock) || isTableElement(block)) {
              if (isStruckNode(prevBlock) || isStruckNode(block)) {
                emitGridRefusal(GRID_DELETED_MESSAGE);
              }
              return;
            }
            const joinSiblings = getSiblingsAtParent(
              curDoc,
              parentPath,
              docRoot
            );
            for (let scan = blockIdx - 1; scan >= 0; scan -= 1) {
              const sib = joinSiblings[scan];
              if (!isElementNode(sib)) break;
              if (isTableElement(sib)) {
                if (isStruckNode(sib)) {
                  emitGridRefusal(GRID_DELETED_MESSAGE);
                  return;
                }
                break;
              }
              if (!isStruckNode(sib)) break;
            }
            if (isStruckNode(block)) {
              const liveNextPath = findNearestLiveBlockAfter(
                curDoc,
                prevPath,
                docRoot
              );
              if (liveNextPath) {
                const liveNext = getNodeAtDoc(curDoc, liveNextPath, docRoot);
                if (liveNext && isElementNode(liveNext)) {
                  allowInternalInlineAuthored = true;
                  if (!hasAuthoredKind(liveNext, 'join')) {
                    origSetNodeProps(
                      liveNextPath,
                      {
                        authored: [
                          ...getAuthoredEntries(liveNext),
                          makeInlineMark('join', undefined, forcedId, {
                            key: mintBoundaryKey(),
                          }),
                        ],
                      },
                      docRoot
                    );
                  }
                  const wasCollapsedForwardJoin = Boolean(
                    !forcedId &&
                    txInitialSel?.kind === 'text' &&
                    pathEquals(
                      txInitialSel.anchor.path,
                      txInitialSel.focus.path
                    ) &&
                    txInitialSel.anchor.offset === txInitialSel.focus.offset &&
                    isPathPrefix(prevPath, txInitialSel.anchor.path)
                  );
                  const targetPt = wasCollapsedForwardJoin
                    ? (findFirstTextPoint(
                        tx.getValue(),
                        liveNextPath,
                        docRoot
                      ) ??
                      findLastNonStruckTextPoint(curDoc, prevPath, docRoot) ??
                      findLastTextPoint(curDoc, prevPath, docRoot))
                    : (findLastNonStruckTextPoint(curDoc, prevPath, docRoot) ??
                      findLastTextPoint(curDoc, prevPath, docRoot));
                  if (targetPt) {
                    redirectedSelection = makeCollapsedTextSel(
                      targetPt,
                      docRoot
                    );
                  }
                }
              }
              return;
            }
            allowInternalInlineAuthored = true;
            const actor = currentAuthorId();

            const blockMarks = getAuthoredEntries(block);
            const nonEndBlockMarks = blockMarks.filter((m) => m.kind !== 'end');
            const ownSplitMark =
              nonEndBlockMarks.length === 1 &&
              nonEndBlockMarks[0].kind === 'split' &&
              getMarkAuthor(nonEndBlockMarks[0]) === actor
                ? nonEndBlockMarks[0]
                : null;

            // Owner's sequence & own-split handling:
            // Only withdraw an own split when prevBlock is NOT struck.
            if (ownSplitMark && !isStruckNode(prevBlock)) {
              const prevMarks = getAuthoredEntries(prevBlock);
              const prevOwnSplit = prevMarks.find(
                (m) => m.kind === 'split' && getMarkAuthor(m) === actor
              );
              // Case A: prevBlock is an empty own-split block (e.g. second Enter -> Backspace):
              // withdraw prevBlock and transfer its `end` marks onto the block before prevBlock.
              if (
                isBlockEmptyPlain(prevBlock) &&
                prevOwnSplit &&
                blockIdx >= 2
              ) {
                const prevSplitKey =
                  typeof prevOwnSplit.key === 'string'
                    ? prevOwnSplit.key
                    : null;
                const transferredEnds = prevMarks.filter(
                  (m) =>
                    m.kind === 'end' &&
                    (prevSplitKey === null || m.key !== prevSplitKey)
                );
                const prevPrevPath = [...parentPath, blockIdx - 2];
                const prevPrev = getNodeAtDoc(curDoc, prevPrevPath, docRoot);
                if (prevPrev && isElementNode(prevPrev)) {
                  const keptPrevPrev = getAuthoredEntries(prevPrev).filter(
                    (m) =>
                      !(
                        m.kind === 'end' &&
                        prevSplitKey !== null &&
                        m.key === prevSplitKey
                      )
                  );
                  const nextPrevPrev = [...keptPrevPrev, ...transferredEnds];
                  origSetNodeProps(
                    prevPrevPath,
                    {
                      authored:
                        nextPrevPrev.length > 0 ? nextPrevPrev : undefined,
                    },
                    docRoot
                  );
                }
                origRemoveNodes(parentPath, blockIdx - 1, 1, docRoot);
                redirectedSelection = makeCollapsedTextSel(
                  { offset: 0, path: [...parentPath, blockIdx - 1, 0] },
                  docRoot
                );
                return;
              }
              // Case B: prevBlock is an empty original (non-split) block while block has struck content:
              // strike prevBlock (and its empty leaf) instead of merging struck text into it.
              if (
                isBlockEmptyPlain(prevBlock) &&
                !prevOwnSplit &&
                block.children.some((ch) => isStruckNode(ch))
              ) {
                const delId = forcedId ?? getTxSharedDeleteId();
                markSubtreeDeleted(prevPath, docRoot, delId);
                redirectedSelection = makeCollapsedTextSel(
                  { offset: 0, path: [...path, 0] },
                  docRoot
                );
                return;
              }
              // Case C: normal withdrawal of own split back into prevBlock.
              const splitKey =
                typeof ownSplitMark.key === 'string' ? ownSplitMark.key : null;
              const carryEnds = blockMarks.filter((m) => m.kind === 'end');
              const keptPrev = prevMarks.filter(
                (m) =>
                  !(m.kind === 'end' && splitKey !== null && m.key === splitKey)
              );
              const nextPrev = [...keptPrev, ...carryEnds];
              if (
                nextPrev.length !== prevMarks.length ||
                carryEnds.length > 0
              ) {
                origSetNodeProps(
                  prevPath,
                  { authored: nextPrev.length > 0 ? nextPrev : undefined },
                  docRoot
                );
              }
              const endPrev = findLastTextPoint(
                tx.getValue(),
                prevPath,
                docRoot
              );
              const onlyChild = block.children[0];
              if (
                block.children.length === 1 &&
                isTextNode(onlyChild) &&
                onlyChild.text === '' &&
                getAuthoredEntries(onlyChild).some(
                  (m) => m.kind === 'insert' && getMarkAuthor(m) === actor
                )
              ) {
                origRemoveNodes(parentPath, blockIdx, 1, docRoot);
              } else {
                origSetNodeProps(path, { authored: undefined }, docRoot);
                origJoinNodes(path, docRoot);
              }
              if (endPrev) {
                redirectedSelection = makeCollapsedTextSel(endPrev, docRoot);
              }
              return;
            }

            const alreadyRedirectedInPrev =
              redirectedSelection !== null &&
              redirectedSelection.kind === 'text' &&
              normalizeRoot(SelectionApi.root(redirectedSelection)) ===
                docRoot &&
              isPathPrefix(prevPath, redirectedSelection.anchor.path);

            // When prevBlock is struck, jump caret past all contiguous struck blocks to the nearest live block before.
            const livePrevPath = isStruckNode(prevBlock)
              ? findNearestLiveBlockBefore(curDoc, path, docRoot)
              : prevPath;
            const fallbackEndPrev = alreadyRedirectedInPrev
              ? null
              : livePrevPath
                ? (findLastNonStruckTextPoint(curDoc, livePrevPath, docRoot) ??
                  findLastTextPoint(curDoc, livePrevPath, docRoot))
                : null;

            const editorInst = getHostEditor();
            const isBlockContainer = (el: ElementNode): boolean =>
              el.children.length > 0 &&
              !isVoidElementLike(editorInst, el) &&
              !isTableElement(el) &&
              el.children.every(
                (c) =>
                  isElementNode(c) && !editorInst?.kit.schema.isInline(c.type)
              );

            // Joining a paragraph into a preceding block container (e.g. Backspace across a blockquote's edge).
            if (
              !isStruckNode(prevBlock) &&
              isBlockContainer(prevBlock) &&
              !isBlockContainer(block)
            ) {
              if (!hasAuthoredKind(block, 'delete')) {
                const groupId = forcedId ?? getTxSharedDeleteId();
                const joinKey = mintBoundaryKey();
                const clonedBlock = cloneValue(block);
                const markedChildren = clonedBlock.children.map((ch) => {
                  if (isTextNode(ch)) {
                    return {
                      ...ch,
                      authored: [
                        ...getAuthoredEntries(ch),
                        makeInlineMark('insert', undefined, groupId),
                      ],
                    };
                  }
                  return ch;
                });
                const insertedCopy: ElementNode = {
                  ...clonedBlock,
                  authored: [
                    ...getAuthoredEntries(clonedBlock),
                    makeInlineMark('join', undefined, groupId, {
                      key: joinKey,
                    }),
                    makeInlineMark('insert', undefined, groupId),
                  ],
                  children: markedChildren,
                };
                origInsertNodes(
                  prevPath,
                  prevBlock.children.length,
                  [insertedCopy],
                  docRoot
                );
                markSubtreeDeleted(path, docRoot, groupId);
              }
              if (!alreadyRedirectedInPrev && fallbackEndPrev) {
                redirectedSelection = makeCollapsedTextSel(
                  fallbackEndPrev,
                  docRoot
                );
              }
              return;
            }

            if (
              !isStruckNode(prevBlock) &&
              prevBlock.type === block.type &&
              isBlockContainer(prevBlock) &&
              isBlockContainer(block)
            ) {
              if (!hasAuthoredKind(block, 'delete')) {
                const groupId = forcedId ?? getTxSharedDeleteId();
                const joinKey = mintBoundaryKey();
                const clonedChildren = block.children.map((child, idx) => {
                  const cloned = cloneValue(child);
                  if (!isElementNode(cloned)) return cloned;
                  const existingChildMarks = getAuthoredEntries(cloned);
                  const addedMarks =
                    idx === 0
                      ? [
                          makeInlineMark('insert', undefined, groupId),
                          makeInlineMark('join', undefined, groupId, {
                            key: joinKey,
                          }),
                        ]
                      : [makeInlineMark('insert', undefined, groupId)];
                  return {
                    ...cloned,
                    authored: [...existingChildMarks, ...addedMarks],
                  };
                });
                origInsertNodes(
                  prevPath,
                  prevBlock.children.length,
                  clonedChildren,
                  docRoot
                );
                stripDeleteMarksInSubtree(path, docRoot);
                const liveBlock = getNodeAtDoc(tx.getValue(), path, docRoot);
                if (liveBlock && isElementNode(liveBlock)) {
                  const existingBlockMarks = getAuthoredEntries(liveBlock);
                  origSetNodeProps(
                    path,
                    {
                      authored: [
                        ...existingBlockMarks,
                        makeInlineMark('delete', undefined, groupId),
                      ],
                    },
                    docRoot
                  );
                }
              }
              if (!alreadyRedirectedInPrev && fallbackEndPrev) {
                redirectedSelection = makeCollapsedTextSel(
                  fallbackEndPrev,
                  docRoot
                );
              }
              return;
            }

            if (!hasAuthoredKind(block, 'join')) {
              const existing = getAuthoredEntries(block);
              const groupId = forcedId ?? getTxSharedDeleteId();
              origSetNodeProps(
                path,
                {
                  authored: [
                    ...existing,
                    makeInlineMark('join', undefined, groupId, {
                      key: mintBoundaryKey(),
                    }),
                  ],
                },
                docRoot
              );
            }
            if (!alreadyRedirectedInPrev && fallbackEndPrev) {
              redirectedSelection = makeCollapsedTextSel(
                fallbackEndPrev,
                docRoot
              );
            }
          };

          const applyInlineRangeDelete = (
            anchor: { readonly offset: number; readonly path: Path },
            focus: { readonly offset: number; readonly path: Path },
            root?: string,
            preferAfterStruck = false
          ): Point => {
            const docRoot = normalizeRoot(root);
            const cmp = comparePaths(anchor.path, focus.path);
            const ordered =
              cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset);
            const start = ordered ? anchor : focus;
            const end = ordered ? focus : anchor;
            if (txRefused) return start;
            if (pathEquals(start.path, end.path)) {
              const len = Math.max(0, end.offset - start.offset);
              if (len > 0) {
                return (
                  applyInlineDelete(
                    start.path,
                    start.offset,
                    len,
                    docRoot,
                    preferAfterStruck
                  ) ?? start
                );
              }
              return start;
            }
            const curDocBefore = tx.getValue();
            if (
              checkInsideStruckTable(curDocBefore, start.path, docRoot) ||
              checkInsideStruckTable(curDocBefore, end.path, docRoot)
            ) {
              return start;
            }
            const rangeId = getTxSharedDeleteId();
            const startBlockPath = findBlockAncestorPath(
              curDocBefore,
              start.path,
              docRoot
            );
            const endBlockPath = findBlockAncestorPath(
              curDocBefore,
              end.path,
              docRoot
            );

            // Refuse deleting a container block that holds a table (e.g. blockquote > table)
            // or a table whose deletion is already pending.
            const spanStartTop = start.path[0];
            const spanEndTop = end.path[0];
            if (
              spanStartTop !== undefined &&
              spanEndTop !== undefined &&
              spanEndTop >= spanStartTop
            ) {
              const topSiblings = getSiblingsAtParent(
                curDocBefore,
                [],
                docRoot
              );
              const ignoreIds = txProposeGroupId
                ? new Set([txProposeGroupId])
                : undefined;
              for (let bi = spanStartTop; bi <= spanEndTop; bi += 1) {
                const cand = topSiblings[bi];
                if (!cand || !isElementNode(cand)) continue;
                if (isTableElement(cand)) {
                  const pending = getTableGridPending(cand, ignoreIds);
                  if (
                    spanStartTop !== spanEndTop &&
                    !pending.hasStruckTable &&
                    (pending.hasPendingColumn ||
                      pending.hasPendingRow ||
                      pending.hasPendingSpan ||
                      pending.hasPendingColumnWidths)
                  ) {
                    emitGridRefusal(GRID_PENDING_MESSAGE);
                    return start;
                  }
                  if (
                    pending.hasStruckTable &&
                    (bi === spanStartTop || bi === spanEndTop)
                  ) {
                    emitGridRefusal(GRID_DELETED_MESSAGE);
                    return start;
                  }
                } else if (
                  containsTableElement(cand) &&
                  !(spanStartTop === bi && spanEndTop === bi)
                ) {
                  emitGridRefusal(GRID_CONTAINER_MESSAGE);
                  return start;
                }
              }
            }

            // Check if selection spans across different table cells (cannot join across cells).
            const startTableAnc = findTableAncestors(
              curDocBefore,
              start.path,
              docRoot
            );
            const endTableAnc = findTableAncestors(
              curDocBefore,
              end.path,
              docRoot
            );
            if (
              startTableAnc.cellPath &&
              endTableAnc.cellPath &&
              !pathEquals(startTableAnc.cellPath, endTableAnc.cellPath) &&
              startTableAnc.tablePath &&
              endTableAnc.tablePath &&
              pathEquals(startTableAnc.tablePath, endTableAnc.tablePath)
            ) {
              allowInternalInlineAuthored = true;
              const tableNode = startTableAnc.table;
              const cellPaths: Path[] = [];
              if (tableNode) {
                for (let r = 0; r < tableNode.children.length; r += 1) {
                  const row = tableNode.children[r];
                  if (!isTableRowElement(row)) continue;
                  for (let c = 0; c < row.children.length; c += 1) {
                    const cp = [...startTableAnc.tablePath, r, c];
                    if (
                      comparePaths(cp, startTableAnc.cellPath) >= 0 &&
                      comparePaths(cp, endTableAnc.cellPath) <= 0
                    ) {
                      cellPaths.push(cp);
                    }
                  }
                }
              }
              let lastInsertedPt: Point = start;
              for (const cp of cellPaths) {
                const cell = getNodeAtDoc(tx.getValue(), cp, docRoot);
                if (!cell || !isElementNode(cell)) continue;
                for (let ci = cell.children.length - 1; ci >= 0; ci -= 1) {
                  markSubtreeDeleted([...cp, ci], docRoot, rangeId);
                }
                const liveCell = getNodeAtDoc(tx.getValue(), cp, docRoot);
                const insIdx =
                  liveCell && isElementNode(liveCell)
                    ? liveCell.children.length
                    : 1;
                const emptyPara: ElementNode = {
                  authored: [makeInlineMark('insert', undefined, rangeId)],
                  children: [
                    {
                      authored: [makeInlineMark('insert', undefined, rangeId)],
                      text: '',
                    },
                  ],
                  type: 'paragraph',
                };
                origInsertNodes(cp, insIdx, [emptyPara], docRoot);
                lastInsertedPt = { offset: 0, path: [...cp, insIdx, 0] };
              }
              redirectedSelection = makeCollapsedTextSel(
                lastInsertedPt,
                docRoot
              );
              return lastInsertedPt;
            }

            // Detect full-document Select-All range delete.
            const rootNodes = getSiblingsAtParent(curDocBefore, [], docRoot);
            const docFirstPt =
              rootNodes.length > 0
                ? findFirstTextPoint(curDocBefore, [0], docRoot)
                : null;
            const docLastPt =
              rootNodes.length > 0
                ? findLastTextPoint(
                    curDocBefore,
                    [rootNodes.length - 1],
                    docRoot
                  )
                : null;
            const isSelectAll = Boolean(
              rootNodes.length > 1 &&
              docFirstPt &&
              docLastPt &&
              pathEquals(start.path, docFirstPt.path) &&
              start.offset === 0 &&
              pathEquals(end.path, docLastPt.path) &&
              end.offset === docLastPt.offset
            );
            if (isSelectAll) {
              allowInternalInlineAuthored = true;
              for (let bi = rootNodes.length - 1; bi >= 0; bi -= 1) {
                if (
                  !isTargetLocked([bi], docRoot) &&
                  !(
                    isTableElement(rootNodes[bi]) && isStruckNode(rootNodes[bi])
                  )
                ) {
                  markSubtreeDeleted([bi], docRoot, rangeId);
                }
              }
              const insertIdx = getSiblingsAtParent(
                tx.getValue(),
                [],
                docRoot
              ).length;
              const replacementPara: ElementNode = {
                authored: [makeInlineMark('insert', undefined, rangeId)],
                children: [
                  {
                    authored: [makeInlineMark('insert', undefined, rangeId)],
                    text: '',
                  },
                ],
                type: 'paragraph',
              };
              origInsertNodes([], insertIdx, [replacementPara], docRoot);
              const nextPt: Point = { offset: 0, path: [insertIdx, 0] };
              redirectedSelection = makeCollapsedTextSel(nextPt, docRoot);
              return nextPt;
            }

            // Check if range covers exact whole block(s) from start of startBlock to offset 0 of endBlock.
            const startBlockFirstPt = findFirstTextPoint(
              curDocBefore,
              startBlockPath,
              docRoot
            );
            const endBlockFirstPt = findFirstTextPoint(
              curDocBefore,
              endBlockPath,
              docRoot
            );
            const coversWholeStartToEndBoundary = Boolean(
              !pathEquals(startBlockPath, endBlockPath) &&
              startBlockPath.length === endBlockPath.length &&
              pathEquals(
                startBlockPath.slice(0, -1),
                endBlockPath.slice(0, -1)
              ) &&
              startBlockFirstPt &&
              pathEquals(start.path, startBlockFirstPt.path) &&
              start.offset === 0 &&
              endBlockFirstPt &&
              pathEquals(end.path, endBlockFirstPt.path) &&
              end.offset === 0
            );
            if (coversWholeStartToEndBoundary) {
              allowInternalInlineAuthored = true;
              const sharedParent = startBlockPath.slice(0, -1);
              const sIdx = startBlockPath.at(-1) ?? 0;
              const eIdx = endBlockPath.at(-1) ?? 0;
              const first = getNodeAtDoc(curDocBefore, startBlockPath, docRoot);
              // Selecting an empty line selects only the paragraph boundary.
              if (
                sIdx > 0 &&
                eIdx === sIdx + 1 &&
                isElementNode(first) &&
                isBlockEmptyPlain(first) &&
                !isVoidElementLike(getHostEditor(), first)
              ) {
                applyInlineJoin(startBlockPath, docRoot, rangeId);
                return start;
              }
              for (let bi = eIdx - 1; bi >= sIdx; bi -= 1) {
                const bp = [...sharedParent, bi];
                if (!isTargetLocked(bp, docRoot)) {
                  markSubtreeDeleted(bp, docRoot, rangeId);
                }
              }
              redirectedSelection = makeCollapsedTextSel(end, docRoot);
              return end;
            }

            const targets = collectLeafPathsBetween(
              curDocBefore,
              start.path,
              end.path,
              comparePaths,
              docRoot
            );
            allowInternalInlineAuthored = true;
            let finalStart: Point = start;
            for (let i = targets.length - 1; i >= 0; i -= 1) {
              const item = targets[i];
              if (isTargetLocked(item.path, docRoot)) continue;
              if (item.isElement) {
                const node = getNodeAtDoc(tx.getValue(), item.path, docRoot);
                if (node && !isStruckNode(node)) {
                  const existing = getAuthoredEntries(node);
                  origSetNodeProps(
                    item.path,
                    {
                      authored: [
                        ...existing,
                        makeInlineMark('delete', undefined, rangeId),
                      ],
                    },
                    docRoot
                  );
                }
                continue;
              }
              const leaf = getNodeAtDoc(tx.getValue(), item.path, docRoot);
              if (!leaf || !isTextNode(leaf)) continue;
              if (pathEquals(item.path, end.path)) {
                if (end.offset > 0) {
                  applyInlineDelete(
                    item.path,
                    0,
                    end.offset,
                    docRoot,
                    false,
                    rangeId
                  );
                }
              } else if (pathEquals(item.path, start.path)) {
                const tail = Math.max(0, leaf.text.length - start.offset);
                if (tail > 0) {
                  finalStart =
                    applyInlineDelete(
                      item.path,
                      start.offset,
                      tail,
                      docRoot,
                      false,
                      rangeId
                    ) ?? start;
                }
              } else if (leaf.text.length > 0) {
                applyInlineDelete(
                  item.path,
                  0,
                  leaf.text.length,
                  docRoot,
                  false,
                  rangeId
                );
              }
            }
            if (!pathEquals(startBlockPath, endBlockPath)) {
              // If deletion starts at offset 0 of startBlock's first leaf and reaches into a later block,
              // mark startBlock with block-level 'delete' so numbered lists skip numbering it.
              const startBlockBefore = getNodeAtDoc(
                curDocBefore,
                startBlockPath,
                docRoot
              );
              const startFirstLeaf =
                startBlockBefore && isElementNode(startBlockBefore)
                  ? findFirstTextPath(startBlockBefore.children, startBlockPath)
                  : null;
              let startBlockMarkedDeleted = false;
              if (
                start.offset === 0 &&
                startFirstLeaf !== null &&
                pathEquals(start.path, startFirstLeaf) &&
                !hasAuthoredKind(
                  getNodeAtDoc(curDocBefore, endBlockPath, docRoot),
                  'join'
                ) &&
                !isTargetLocked(startBlockPath, docRoot)
              ) {
                const startBlock = getNodeAtDoc(
                  tx.getValue(),
                  startBlockPath,
                  docRoot
                );
                if (startBlock && isElementNode(startBlock)) {
                  if (!hasAuthoredKind(startBlock, 'delete')) {
                    const existing = getAuthoredEntries(startBlock);
                    origSetNodeProps(
                      startBlockPath,
                      {
                        authored: [
                          ...existing,
                          makeInlineMark('delete', undefined, rangeId),
                        ],
                      },
                      docRoot
                    );
                  }
                  startBlockMarkedDeleted = true;
                }
              }
              // Mark any strictly intermediate top-level sibling blocks between startBlock and endBlock as deleted.
              const startTop = startBlockPath[0];
              const endTop = endBlockPath[0];
              if (
                startTop !== undefined &&
                endTop !== undefined &&
                endTop > startTop + 1
              ) {
                for (let bi = endTop - 1; bi > startTop; bi -= 1) {
                  const bp: Path = [bi];
                  if (!isTargetLocked(bp, docRoot)) {
                    markSubtreeDeleted(bp, docRoot, rangeId);
                  }
                }
              }
              const endBlock = getNodeAtDoc(
                tx.getValue(),
                endBlockPath,
                docRoot
              );
              if (
                !startBlockMarkedDeleted &&
                !startTableAnc.cellPath &&
                !endTableAnc.cellPath &&
                endBlock &&
                isElementNode(endBlock) &&
                !hasAuthoredKind(endBlock, 'join') &&
                !isTargetLocked(endBlockPath, docRoot)
              ) {
                const left = startBlockPath.slice(0, -1);
                const right = endBlockPath.slice(0, -1);
                if (left.length && pathEquals(PathApi.next(left), right)) {
                  applyInlineJoin(right, docRoot, rangeId);
                  redirectedSelection = makeCollapsedTextSel(
                    finalStart,
                    docRoot
                  );
                  return finalStart;
                }
                const existing = getAuthoredEntries(endBlock);
                origSetNodeProps(
                  endBlockPath,
                  {
                    authored: [
                      ...existing,
                      makeInlineMark('join', undefined, rangeId, {
                        key: mintBoundaryKey(),
                      }),
                    ],
                  },
                  docRoot
                );
              }
            }
            redirectedSelection = makeCollapsedTextSel(finalStart, docRoot);
            return finalStart;
          };

          const tryConsumeInitialSelectAll = (
            docRoot: string | undefined,
            editing = false
          ): boolean => {
            if (txSelectAllConsumed) return true;
            if (tx.steps.length > 0) return false;
            if (!txInitialSel || txInitialSel.kind !== 'text') return false;
            const selRoot = normalizeRoot(txInitialSel.root);
            if (selRoot !== docRoot) return false;
            if (
              pathEquals(txInitialSel.anchor.path, txInitialSel.focus.path) &&
              txInitialSel.anchor.offset === txInitialSel.focus.offset
            ) {
              return false;
            }
            const [start, end] =
              (comparePaths(
                txInitialSel.anchor.path,
                txInitialSel.focus.path
              ) || txInitialSel.anchor.offset - txInitialSel.focus.offset) <= 0
                ? [txInitialSel.anchor, txInitialSel.focus]
                : [txInitialSel.focus, txInitialSel.anchor];
            const curDoc = tx.getValue();
            const rootNodes = getSiblingsAtParent(curDoc, [], docRoot);
            if (rootNodes.length <= 1) return false;
            const docFirstPt = findFirstTextPoint(curDoc, [0], docRoot);
            const docLastPt = findLastTextPoint(
              curDoc,
              [rootNodes.length - 1],
              docRoot
            );
            if (
              !docFirstPt ||
              !docLastPt ||
              !pathEquals(start.path, docFirstPt.path) ||
              start.offset !== 0 ||
              !pathEquals(end.path, docLastPt.path) ||
              end.offset !== docLastPt.offset
            ) {
              return false;
            }
            if (editing) {
              if (
                !rootNodes.some(
                  (node) => isTableElement(node) && isStruckNode(node)
                )
              ) {
                return false;
              }
              for (let i = rootNodes.length - 1; i >= 0; i--) {
                const node = rootNodes[i];
                if (
                  !(isTableElement(node) && isStruckNode(node)) &&
                  !isTargetLocked([i], docRoot)
                ) {
                  origRemoveNodes([], i, 1, docRoot);
                }
              }
              const index = getSiblingsAtParent(
                tx.getValue(),
                [],
                docRoot
              ).length;
              origInsertNodes(
                [],
                index,
                [{ type: 'paragraph', children: [{ text: '' }] }],
                docRoot
              );
              origSetSelection(
                makeCollapsedTextSel({ path: [index, 0], offset: 0 }, docRoot)
              );
              return true;
            }
            const nextPt = applyInlineRangeDelete(start, end, docRoot);
            txSelectAllConsumed = true;
            txSelectAllInsertPt = nextPt;
            return true;
          };

          const applyInlineRemoveNodes = (
            parentPath: Path,
            index: number,
            count: number,
            root?: string
          ) => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            if (
              txCrossContainerJoinPath &&
              count === 1 &&
              pathEquals([...parentPath, index], txCrossContainerJoinPath)
            ) {
              txCrossContainerJoinPath = null;
              return;
            }
            if (tryConsumeInitialSelectAll(docRoot)) return;
            const actor = currentAuthorId();
            const ignoreIds = getTxIgnoreGridIds();
            const docBefore = tx.getValue();
            const parentBefore =
              parentPath.length === 0
                ? null
                : getNodeAtDoc(docBefore, parentPath, docRoot);

            // Check table / container-around-table refusals before mutating.
            if (
              getSiblingsAtParent(docBefore, parentPath, docRoot)
                .slice(index, index + count)
                .some(
                  (node) =>
                    isElementNode(node) &&
                    node.children.some(containsTableElement)
                )
            ) {
              emitGridRefusal(GRID_CONTAINER_MESSAGE);
              return;
            }
            if (
              txCellSpanExpanded &&
              parentBefore &&
              (isTableElement(parentBefore) || isTableRowElement(parentBefore))
            ) {
              emitGridRefusal(GRID_UNSUPPORTED_MESSAGE);
              return;
            }
            if (parentBefore && isTableElement(parentBefore)) {
              // Removing a table row.
              const pending = getTableGridPending(parentBefore, ignoreIds);
              const targetRow = parentBefore.children[index];
              const ownInsertedRowWithOther =
                targetRow &&
                isTableRowElement(targetRow) &&
                hasAuthoredKind(targetRow, 'insert') &&
                hasOtherAuthorMarksInSubtree(targetRow, actor, ignoreIds);
              if (
                parentBefore.children
                  .slice(index, index + count)
                  .some(isStruckNode)
              ) {
                emitGridRefusal(GRID_DELETED_MESSAGE);
                return;
              }
              if (
                ownInsertedRowWithOther ||
                pending.hasPendingSpan ||
                (pending.hasPendingColumnWidths && !pending.hasStruckCell)
              ) {
                emitGridRefusal(GRID_PENDING_MESSAGE);
                return;
              }
            } else if (parentBefore && isTableRowElement(parentBefore)) {
              // Removing a table cell (column deletion).
              const tablePath = parentPath.slice(0, -1);
              const tableNode = getNodeAtDoc(docBefore, tablePath, docRoot);
              if (tableNode && isTableElement(tableNode)) {
                const cell = parentBefore.children[index];
                if (
                  getSingleInlineAuthor(cell, 'insert') === actor &&
                  !hasOtherAuthorMarksInSubtree(cell, actor)
                ) {
                  const id = getMarkChangeId(getAuthoredEntries(cell)[0]);
                  if (id && !hasAuthoredKind(tableNode, 'insert')) {
                    withdrawingColumn = id;
                    ignoreIds.add(id);
                  }
                }
                const pending = getTableGridPending(tableNode, ignoreIds);
                if (
                  pending.hasStruckRow &&
                  !pending.hasPendingColumn &&
                  !pending.hasPendingColumnWidths &&
                  !pending.hasPendingSpan
                ) {
                  emitGridRefusal(GRID_DELETED_MESSAGE);
                  return;
                }
                if (
                  pending.hasPendingRow ||
                  pending.hasPendingColumn ||
                  pending.hasPendingColumnWidths ||
                  pending.hasPendingSpan
                ) {
                  emitGridRefusal(GRID_PENDING_MESSAGE);
                  return;
                }
              }
            } else {
              for (let offset = 0; offset < count; offset += 1) {
                const cand = getNodeAtDoc(
                  docBefore,
                  [...parentPath, index + offset],
                  docRoot
                );
                if (cand && isElementNode(cand)) {
                  if (isTableElement(cand)) {
                    const pending = getTableGridPending(cand, ignoreIds);
                    if (
                      pending.hasPendingRow ||
                      pending.hasPendingColumn ||
                      pending.hasPendingColumnWidths ||
                      pending.hasPendingSpan
                    ) {
                      emitGridRefusal(GRID_PENDING_MESSAGE);
                      return;
                    }
                    if (pending.hasStruckTable) {
                      emitGridRefusal(GRID_DELETED_MESSAGE);
                      return;
                    }
                  } else if (containsTableElement(cand)) {
                    emitGridRefusal(GRID_CONTAINER_MESSAGE);
                    return;
                  }
                }
              }
            }

            allowInternalInlineAuthored = true;
            const sharedDelId = getTxSharedDeleteId();
            let keptNodeIdx = -1;
            for (let offset = count - 1; offset >= 0; offset -= 1) {
              const targetIdx = index + offset;
              const targetPath = [...parentPath, targetIdx];
              if (isTargetLocked(targetPath, docRoot)) continue;
              const curDoc = tx.getValue();
              const curNode = getNodeAtDoc(curDoc, targetPath, docRoot);
              if (!curNode) continue;
              const parent =
                parentPath.length === 0
                  ? null
                  : getNodeAtDoc(curDoc, parentPath, docRoot);
              const parentChildCount =
                parent && isElementNode(parent)
                  ? parent.children.length
                  : getSiblingsAtParent(curDoc, [], docRoot).length;

              // Empty text leaves and own-author insertions (without teammate nested marks) can be removed cleanly.
              if (
                isTextNode(curNode) &&
                curNode.text.length === 0 &&
                parentChildCount > 1
              ) {
                origRemoveNodes(parentPath, targetIdx, 1, docRoot);
                continue;
              }
              if (
                getSingleInlineAuthor(curNode, 'insert') === actor &&
                !hasOtherAuthorMarksInSubtree(curNode, actor, ignoreIds) &&
                parentChildCount > 1
              ) {
                origRemoveNodes(parentPath, targetIdx, 1, docRoot);
                continue;
              }

              // Table, tableRow, tableCell, or container block: mark entire subtree deleted while preserving teammate marks (e.g. bob:1).
              if (
                isTableElement(curNode) ||
                isTableRowElement(curNode) ||
                isTableCellElement(curNode) ||
                (isElementNode(curNode) &&
                  !isVoidElementLike(getHostEditor(), curNode))
              ) {
                const schema = getHostEditor()?.kit.schema;
                const prefix =
                  parent && isElementNode(parent)
                    ? schema?.element(parent.type)?.contentPrefix
                    : docRoot === undefined
                      ? schema?.rootConstraint?.prefix
                      : undefined;
                if (targetIdx < (prefix?.length ?? 0)) {
                  for (let ci = curNode.children.length - 1; ci >= 0; ci -= 1) {
                    markSubtreeDeleted(
                      [...targetPath, ci],
                      docRoot,
                      sharedDelId
                    );
                  }
                } else {
                  markSubtreeDeleted(targetPath, docRoot, sharedDelId);
                }
                keptNodeIdx = targetIdx;
                continue;
              }

              if (isStruckNode(curNode)) {
                keptNodeIdx = targetIdx;
                continue;
              }
              const existing = getAuthoredEntries(curNode);
              origSetNodeProps(
                targetPath,
                {
                  authored: [
                    ...existing,
                    makeInlineMark('delete', undefined, sharedDelId),
                  ],
                },
                docRoot
              );
              keptNodeIdx = targetIdx;
            }

            // When an expanded range delete removes intermediate container block(s) (e.g. blockquote)
            // between two compatible sibling textblocks ending at offset 0 of the trailing block,
            // mark the trailing block with [join] using the same changeId because DOM canJoinElements
            // cannot join across the kept struck container.
            if (
              txInitialSel?.kind === 'text' &&
              (!pathEquals(txInitialSel.anchor.path, txInitialSel.focus.path) ||
                txInitialSel.anchor.offset !== txInitialSel.focus.offset)
            ) {
              const selRoot = normalizeRoot(txInitialSel.root);
              if (selRoot === docRoot) {
                const [selFrom, selTo] =
                  (comparePaths(
                    txInitialSel.anchor.path,
                    txInitialSel.focus.path
                  ) ||
                    txInitialSel.anchor.offset - txInitialSel.focus.offset) <= 0
                    ? [txInitialSel.anchor, txInitialSel.focus]
                    : [txInitialSel.focus, txInitialSel.anchor];
                const afterDoc = tx.getValue();
                const fromSibIdx =
                  selFrom.path.length > parentPath.length &&
                  isPathPrefix(parentPath, selFrom.path)
                    ? selFrom.path[parentPath.length]
                    : -1;
                const toSibIdx =
                  selTo.path.length > parentPath.length &&
                  isPathPrefix(parentPath, selTo.path)
                    ? selTo.path[parentPath.length]
                    : -1;
                if (
                  fromSibIdx >= 0 &&
                  fromSibIdx < index &&
                  toSibIdx >= index + count
                ) {
                  const toBlockPath = [...parentPath, toSibIdx];
                  const toBlockFirst = findFirstTextPoint(
                    afterDoc,
                    toBlockPath,
                    docRoot
                  );
                  const toBlock = getNodeAtDoc(afterDoc, toBlockPath, docRoot);
                  const fromBlock = getNodeAtDoc(
                    afterDoc,
                    [...parentPath, fromSibIdx],
                    docRoot
                  );
                  const edInst = getHostEditor();
                  const isContainer = (el: Descendant | null): boolean =>
                    Boolean(
                      el &&
                      isElementNode(el) &&
                      el.children.length > 0 &&
                      !isVoidElementLike(edInst, el) &&
                      !isTableElement(el) &&
                      el.children.every(
                        (c) =>
                          isElementNode(c) &&
                          !edInst?.kit.schema.isInline(c.type)
                      )
                    );
                  let hasStruckContainer = false;
                  for (let k = 0; k < count; k += 1) {
                    const mid = getNodeAtDoc(
                      afterDoc,
                      [...parentPath, index + k],
                      docRoot
                    );
                    if (isContainer(mid)) {
                      hasStruckContainer = true;
                      break;
                    }
                  }
                  if (
                    hasStruckContainer &&
                    fromBlock &&
                    isElementNode(fromBlock) &&
                    !isContainer(fromBlock) &&
                    toBlock &&
                    isElementNode(toBlock) &&
                    !isContainer(toBlock) &&
                    !isStruckNode(toBlock) &&
                    !hasAuthoredKind(toBlock, 'join') &&
                    toBlockFirst &&
                    pathEquals(selTo.path, toBlockFirst.path) &&
                    selTo.offset === 0
                  ) {
                    origSetNodeProps(
                      toBlockPath,
                      {
                        authored: [
                          ...getAuthoredEntries(toBlock),
                          makeInlineMark('join', undefined, sharedDelId, {
                            key: mintBoundaryKey(),
                          }),
                        ],
                      },
                      docRoot
                    );
                    redirectedSelection = makeCollapsedTextSel(
                      selFrom,
                      docRoot
                    );
                  }
                }
              }
            }

            // On column deletion of a resized table, record deferred columnWidths format mark once per tx
            // while keeping live columnWidths intact so DOM column widths stay aligned while pending.
            if (
              !txTableWidthUpdated &&
              !withdrawingColumn &&
              parentBefore &&
              isTableRowElement(parentBefore) &&
              count === 1
            ) {
              const tablePath = parentPath.slice(0, -1);
              const liveTable = getNodeAtDoc(tx.getValue(), tablePath, docRoot);
              if (
                liveTable &&
                isTableElement(liveTable) &&
                Array.isArray(liveTable.columnWidths) &&
                index >= 0 &&
                index < liveTable.columnWidths.length &&
                liveTable.columnWidths.length > 1
              ) {
                txTableWidthUpdated = true;
                const oldWidths = cloneValue(
                  liveTable.columnWidths as readonly number[]
                );
                const nextWidths = oldWidths.filter((_, ci) => ci !== index);
                const existingTableMarks = getAuthoredEntries(liveTable);
                origSetNodeProps(
                  tablePath,
                  {
                    authored: [
                      ...existingTableMarks,
                      makeInlineMark(
                        'format',
                        { columnWidths: oldWidths },
                        sharedDelId,
                        {
                          before: oldWidths,
                          key: 'columnWidths',
                          write: { kind: 'set', value: nextWidths },
                        }
                      ),
                    ],
                  },
                  docRoot
                );
              }
            }

            if (
              keptNodeIdx >= 0 &&
              parentPath.length > 0 &&
              !(
                parentBefore &&
                (isTableElement(parentBefore) ||
                  isTableRowElement(parentBefore))
              )
            ) {
              const parent = getNodeAtDoc(tx.getValue(), parentPath, docRoot);
              if (parent && isElementNode(parent)) {
                const prev =
                  keptNodeIdx > 0
                    ? parent.children[keptNodeIdx - 1]
                    : undefined;
                const nextNode = parent.children[keptNodeIdx + 1];
                if (prev && isTextNode(prev)) {
                  redirectedSelection = makeCollapsedTextSel(
                    {
                      offset: prev.text.length,
                      path: [...parentPath, keptNodeIdx - 1],
                    },
                    docRoot
                  );
                } else if (nextNode && isTextNode(nextNode)) {
                  redirectedSelection = makeCollapsedTextSel(
                    { offset: 0, path: [...parentPath, keptNodeIdx + 1] },
                    docRoot
                  );
                }
              }
            }
          };

          const detectCrossContainerBackwardJoin = (
            docBefore: DocumentValue,
            parentPath: Path,
            docRoot: string | undefined,
            matchesBlockContent: (curBlock: ElementNode) => boolean
          ): Path | null => {
            if (
              isPaste ||
              parentPath.length < 2 ||
              txInitialSel?.kind !== 'text' ||
              !pathEquals(txInitialSel.anchor.path, txInitialSel.focus.path) ||
              txInitialSel.anchor.offset !== 0
            ) {
              return null;
            }
            const selRoot = normalizeRoot(txInitialSel.root);
            if (selRoot !== docRoot) return null;
            const containerPath = parentPath.slice(0, -1);
            const containerParentPath = containerPath.slice(0, -1);
            const containerIdx = containerPath.at(-1) ?? -1;
            const containerNode = getNodeAtDoc(
              docBefore,
              containerPath,
              docRoot
            );
            const curBlockPath = findBlockAncestorPath(
              docBefore,
              txInitialSel.anchor.path,
              docRoot
            );
            const curBlock = getNodeAtDoc(docBefore, curBlockPath, docRoot);
            const curFirstPt = curBlock
              ? findFirstTextPoint(docBefore, curBlockPath, docRoot)
              : null;
            const edInst = getHostEditor();
            const containerIsBlockContainer = Boolean(
              containerNode &&
              isElementNode(containerNode) &&
              !isStruckNode(containerNode) &&
              containerNode.children.length > 0 &&
              parentPath.at(-1) === containerNode.children.length - 1 &&
              !isVoidElementLike(edInst, containerNode) &&
              !isTableElement(containerNode) &&
              containerNode.children.every(
                (c) => isElementNode(c) && !edInst?.kit.schema.isInline(c.type)
              )
            );
            if (
              containerIsBlockContainer &&
              curBlock &&
              isElementNode(curBlock) &&
              curFirstPt &&
              pathEquals(txInitialSel.anchor.path, curFirstPt.path) &&
              curBlockPath.length === containerPath.length &&
              pathEquals(curBlockPath.slice(0, -1), containerParentPath) &&
              curBlockPath.at(-1) === containerIdx + 1 &&
              matchesBlockContent(curBlock)
            ) {
              return curBlockPath;
            }
            return null;
          };

          const applyInlineInsertNodes = (
            parentPath: Path,
            index: number,
            nodes: readonly Descendant[],
            root?: string
          ) => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            if (isTargetLocked(parentPath, docRoot)) return;
            if (
              txCrossContainerJoinPath &&
              parentPath.length >= 2 &&
              pathEquals(parentPath.slice(0, -1), [
                ...txCrossContainerJoinPath.slice(0, -1),
                (txCrossContainerJoinPath.at(-1) ?? 0) - 1,
              ])
            ) {
              return;
            }
            const docBefore = tx.getValue();
            const ignoreIds = getTxIgnoreGridIds();
            const parentBefore =
              parentPath.length === 0
                ? null
                : getNodeAtDoc(docBefore, parentPath, docRoot);

            // Detect Backspace across a preceding block container's edge (e.g. blockquote):
            // DOM emits insertNodes(lastChildOfContainer, end, curBlockLeaves) + removeNodes(curBlock).
            // Route to applyInlineJoin so it records a paired [join, insert] copy inside the container
            // and strikes the outside block under one shared changeId.
            if (
              parentBefore &&
              isElementNode(parentBefore) &&
              index === parentBefore.children.length &&
              nodes.length > 0 &&
              nodes.every(
                (n) =>
                  isTextNode(n) || (isElementNode(n) && isInlineElementNode(n))
              )
            ) {
              const joinedPath = detectCrossContainerBackwardJoin(
                docBefore,
                parentPath,
                docRoot,
                (curBlock) =>
                  nodes.map(getBlockPlainText).join('') ===
                  getBlockPlainText(curBlock)
              );
              if (joinedPath) {
                applyInlineJoin(joinedPath, docRoot);
                txCrossContainerJoinPath = joinedPath;
                return;
              }
            }

            // Check table structural refusals for Insert row / Insert column.
            if (
              nodes.some(
                (n) => isElementNode(n) && n.children.some(containsTableElement)
              )
            ) {
              emitGridRefusal(GRID_CONTAINER_MESSAGE);
              return;
            }
            if (
              (isTableElement(parentBefore) ||
                isTableRowElement(parentBefore)) &&
              !txSharedChangeId &&
              !txProposeGroupId
            ) {
              const prior = parentBefore.children[index - 1];
              const owner = isTableRowElement(parentBefore)
                ? getNodeAtDoc(docBefore, parentPath.slice(0, -1), docRoot)
                : parentBefore;
              if (
                isTableElement(owner) &&
                !hasAuthoredKind(owner, 'insert') &&
                (!isTableRowElement(parentBefore) ||
                  (!hasAuthoredKind(parentBefore, 'insert') &&
                    !Array.isArray(owner.columnWidths))) &&
                getSingleInlineAuthor(prior, 'insert') === currentAuthorId()
              ) {
                txSharedChangeId = getMarkChangeId(
                  getAuthoredEntries(prior)[0]
                );
                if (txSharedChangeId) ignoreIds.add(txSharedChangeId);
              }
            }
            if (parentBefore && isTableElement(parentBefore)) {
              const pending = getTableGridPending(parentBefore, ignoreIds);
              if (
                pending.hasStruckTable ||
                (txInitialSel?.kind === 'text' &&
                  checkInsideStruckTable(
                    docBefore,
                    txInitialSel.anchor.path,
                    docRoot
                  ))
              ) {
                emitGridRefusal(GRID_DELETED_MESSAGE);
                return;
              }
              if (
                pending.hasPendingColumn ||
                pending.hasPendingColumnWidths ||
                pending.hasPendingSpan
              ) {
                emitGridRefusal(GRID_PENDING_MESSAGE);
                return;
              }
            } else if (parentBefore && isTableRowElement(parentBefore)) {
              const tablePath = parentPath.slice(0, -1);
              const tableNode = getNodeAtDoc(docBefore, tablePath, docRoot);
              if (tableNode && isTableElement(tableNode)) {
                const pending = getTableGridPending(tableNode, ignoreIds);
                if (pending.hasStruckTable) {
                  emitGridRefusal(GRID_DELETED_MESSAGE);
                  return;
                }
                if (
                  pending.hasStruckRow &&
                  !pending.hasPendingColumn &&
                  !pending.hasPendingColumnWidths &&
                  !pending.hasPendingSpan
                ) {
                  emitGridRefusal(GRID_DELETED_MESSAGE);
                  return;
                }
                if (
                  pending.hasPendingRow ||
                  pending.hasPendingColumn ||
                  pending.hasPendingColumnWidths ||
                  pending.hasPendingSpan
                ) {
                  emitGridRefusal(GRID_PENDING_MESSAGE);
                  return;
                }
              }
            }

            allowInternalInlineAuthored = true;
            let targetIdx = index;
            if (
              suppressedSplitForPaste &&
              pathEquals(suppressedSplitForPaste.parentPath, parentPath)
            ) {
              targetIdx = suppressedSplitForPaste.leafIdx + 1;
              suppressedSplitForPaste = null;
            }
            const isGridInsert = Boolean(
              parentBefore &&
              (isTableElement(parentBefore) || isTableRowElement(parentBefore))
            );
            if (isGridInsert) {
              txGridInsertedInTx = true;
            }
            const sharedInsId = isGridInsert
              ? getTxSharedGridId()
              : getTxSharedInsertId();
            const shouldMarkElements =
              isGridInsert ||
              txProposeActive ||
              nodes.some((n) => isElementNode(n) && !isInlineElementNode(n));
            const tagged = markPastedNodesInserted(
              nodes,
              () => makeInlineMark('insert', undefined, sharedInsId),
              shouldMarkElements
            );
            origInsertNodes(parentPath, targetIdx, tagged, docRoot);
          };

          const buildFormatPropMarks = (
            curNode: Readonly<Record<string, unknown>>,
            props: Readonly<Record<string, unknown>>,
            actor: string,
            sharedId: string
          ): {
            readonly changed: boolean;
            readonly nextAuthored: Array<Record<string, unknown>>;
            readonly nextProps: Record<string, unknown>;
          } => {
            const existing = getAuthoredEntries(curNode).map((m) =>
              cloneValue(m)
            );
            const nextProps: Record<string, unknown> = {};
            let changed = false;

            const normalizeFalse = isTextNode(curNode);
            const orderedKeys = Object.keys(props).sort((a, b) =>
              a === 'type' ? -1 : b === 'type' ? 1 : 0
            );
            for (const k of orderedKeys) {
              if (
                k === 'authored' ||
                k === 'children' ||
                k === 'text' ||
                !isSafeObjectKey(k)
              ) {
                continue;
              }
              const rawPrev = Object.hasOwn(curNode, k)
                ? curNode[k]
                : undefined;
              const prevNorm =
                normalizeFalse && rawPrev === false ? undefined : rawPrev;
              const rawNext = props[k];
              const nextNorm =
                normalizeFalse && rawNext === false ? undefined : rawNext;
              if (sameValue(prevNorm, nextNorm)) continue;
              changed = true;
              nextProps[k] = rawNext;

              // If reversing an existing own-author pending format mark for this key back to its before value, withdraw it.
              let ownIdx = -1;
              for (let i = existing.length - 1; i >= 0; i -= 1) {
                const m = existing[i];
                if (
                  (m.kind === 'format' || m.kind === 'update') &&
                  m.key === k &&
                  getMarkAuthor(m) === actor
                ) {
                  ownIdx = i;
                  break;
                }
              }
              if (ownIdx >= 0) {
                const ownMark = existing[ownIdx];
                const ownBefore = Object.hasOwn(ownMark, 'before')
                  ? ownMark.before
                  : isPlainRecord(ownMark.prev) &&
                      Object.hasOwn(ownMark.prev, k)
                    ? ownMark.prev[k]
                    : undefined;
                const ownBeforeNorm =
                  normalizeFalse && ownBefore === false ? undefined : ownBefore;
                if (sameValue(ownBeforeNorm, nextNorm)) {
                  existing.splice(ownIdx, 1);
                  continue;
                }
                existing[ownIdx] = {
                  ...ownMark,
                  ...(isTableRowElement(curNode) && k === 'height'
                    ? { change: sharedId }
                    : {}),
                  write:
                    nextNorm === undefined
                      ? { kind: 'unset' }
                      : { kind: 'set', value: cloneValue(nextNorm) },
                };
                continue;
              }

              let priorFormatId: string | undefined;
              for (let i = existing.length - 1; i >= 0; i -= 1) {
                const m = existing[i];
                if (
                  (m.kind === 'format' || m.kind === 'update') &&
                  m.key === k
                ) {
                  priorFormatId = getMarkChangeId(m) || undefined;
                  break;
                }
              }

              existing.push(
                makeInlineMark(
                  'format',
                  prevNorm === undefined ? undefined : { [k]: prevNorm },
                  sharedId,
                  {
                    ...(priorFormatId ? { after: priorFormatId } : {}),
                    ...(prevNorm === undefined ? {} : { before: prevNorm }),
                    key: k,
                    write:
                      nextNorm === undefined
                        ? { kind: 'unset' }
                        : { kind: 'set', value: cloneValue(nextNorm) },
                  }
                )
              );
            }

            return { changed, nextAuthored: existing, nextProps };
          };

          const applyInlineSetLeafMarks = (
            path: Path,
            marks: Readonly<Record<string, unknown>>,
            root?: string
          ): void => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            if (isTargetLocked(path, docRoot)) return;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return;
            const curNode = getNodeAtDoc(curDoc, path, docRoot);
            if (!curNode || !isTextNode(curNode)) return;
            const parent = getNodeAtDoc(curDoc, path.slice(0, -1), docRoot);
            if (
              parent &&
              isElementNode(parent) &&
              isSingleTextElement(getHostEditor(), parent.type)
            ) {
              refuseSingleTextEdit();
              return;
            }
            const actor = currentAuthorId();
            const fmtId = getTxSharedFormatId();
            const { changed, nextAuthored, nextProps } = buildFormatPropMarks(
              curNode,
              marks,
              actor,
              fmtId
            );
            if (!changed) return;
            redirectedSelection = null;
            allowInternalInlineAuthored = true;
            origSetLeafMarks(
              path,
              {
                ...nextProps,
                authored: nextAuthored.length > 0 ? nextAuthored : undefined,
              },
              docRoot
            );
          };

          const resolveWrapOrUnwrapPath = (opts?: {
            readonly at?: unknown;
            readonly match?: (node: Descendant, path: Path) => boolean;
            readonly root?: string;
            readonly type?: string;
          }): {
            readonly path: Path;
            readonly root: string | undefined;
          } | null => {
            const curSel = redirectedSelection ?? tx.selection();
            const selRoot = normalizeRoot(
              opts?.root ??
                (curSel && 'root' in curSel && typeof curSel.root === 'string'
                  ? curSel.root
                  : undefined)
            );
            const curDoc = tx.getValue();
            if (Array.isArray(opts?.at)) {
              return { path: opts.at as Path, root: selRoot };
            }
            if (opts?.at && typeof opts.at === 'object') {
              const atRec = opts.at as Record<string, unknown>;
              if (Array.isArray(atRec.path)) {
                return {
                  path: atRec.path as Path,
                  root: normalizeRoot(
                    typeof atRec.root === 'string' ? atRec.root : selRoot
                  ),
                };
              }
              if (
                atRec.anchor &&
                typeof atRec.anchor === 'object' &&
                Array.isArray((atRec.anchor as { path?: unknown }).path)
              ) {
                const ap = (atRec.anchor as { path: Path }).path;
                return {
                  path: findBlockAncestorPath(curDoc, ap, selRoot),
                  root: selRoot,
                };
              }
            }
            if (curSel?.kind === 'text') {
              if (opts?.match || opts?.type) {
                for (let len = curSel.anchor.path.length; len >= 1; len -= 1) {
                  const cand = curSel.anchor.path.slice(0, len);
                  const n = getNodeAtDoc(curDoc, cand, selRoot);
                  if (!n) continue;
                  if (
                    opts.type &&
                    (!isElementNode(n) || n.type !== opts.type)
                  ) {
                    continue;
                  }
                  if (opts.match && !opts.match(n, cand)) continue;
                  return { path: cand, root: selRoot };
                }
              }
              return {
                path: findBlockAncestorPath(
                  curDoc,
                  curSel.anchor.path,
                  selRoot
                ),
                root: selRoot,
              };
            }
            if (curSel?.kind === 'node' && curSel.paths.length > 0) {
              return { path: curSel.paths[0], root: selRoot };
            }
            return null;
          };

          const applyInlineWrap = (
            wrapper: ElementNode,
            opts?: {
              readonly at?: unknown;
              readonly match?: (node: Descendant, path: Path) => boolean;
              readonly replace?: boolean;
              readonly root?: string;
              readonly split?: boolean;
            }
          ): boolean => {
            if (txRefused) return false;
            if (opts?.split) {
              const curDoc = tx.getValue();
              const prevSel = redirectedSelection ?? tx.selection();
              const atRec =
                opts.at &&
                typeof opts.at === 'object' &&
                !Array.isArray(opts.at)
                  ? (opts.at as Record<string, unknown>)
                  : null;
              const rangeSource =
                atRec &&
                atRec.anchor &&
                atRec.focus &&
                typeof atRec.anchor === 'object' &&
                typeof atRec.focus === 'object' &&
                Array.isArray((atRec.anchor as { path?: unknown }).path) &&
                Array.isArray((atRec.focus as { path?: unknown }).path)
                  ? {
                      anchor: atRec.anchor as Point,
                      focus: atRec.focus as Point,
                      root:
                        typeof atRec.root === 'string'
                          ? atRec.root
                          : (atRec.anchor as Point).root,
                    }
                  : !opts.at && prevSel?.kind === 'text'
                    ? {
                        anchor: prevSel.anchor,
                        focus: prevSel.focus,
                        root: prevSel.root,
                      }
                    : null;
              if (rangeSource) {
                const docRoot = normalizeRoot(opts.root ?? rangeSource.root);
                const cmp = pathCompare(
                  rangeSource.anchor.path,
                  rangeSource.focus.path
                );
                const [startPt, endPt] =
                  cmp < 0 ||
                  (cmp === 0 &&
                    rangeSource.anchor.offset <= rangeSource.focus.offset)
                    ? [rangeSource.anchor, rangeSource.focus]
                    : [rangeSource.focus, rangeSource.anchor];
                if (
                  pathCompare(startPt.path, endPt.path) === 0 &&
                  endPt.offset > startPt.offset &&
                  startPt.path.length >= 2
                ) {
                  if (isTargetLocked(startPt.path, docRoot)) return false;
                  if (checkInsideStruckTable(curDoc, startPt.path, docRoot)) {
                    return false;
                  }
                  const leaf = getNodeAtDoc(curDoc, startPt.path, docRoot);
                  if (leaf && isTextNode(leaf)) {
                    const parentPath = startPt.path.slice(0, -1);
                    const baseLeafIdx = startPt.path.at(-1) ?? 0;
                    const parentNode = getNodeAtDoc(
                      curDoc,
                      parentPath,
                      docRoot
                    );
                    const leafMarks: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(leaf)) {
                      if (k !== 'text' && v !== undefined) {
                        leafMarks[k] = cloneValue(v);
                      }
                    }
                    const prefixText = leaf.text.slice(0, startPt.offset);
                    const selectedText = leaf.text.slice(
                      startPt.offset,
                      endPt.offset
                    );
                    const suffixText = leaf.text.slice(endPt.offset);
                    const prevSib =
                      baseLeafIdx > 0 && parentNode && isElementNode(parentNode)
                        ? parentNode.children[baseLeafIdx - 1]
                        : undefined;
                    const nextSib =
                      parentNode && isElementNode(parentNode)
                        ? parentNode.children[baseLeafIdx + 1]
                        : undefined;
                    allowInternalInlineAuthored = true;
                    const wrapId = txProposeGroupId ?? makeSugId();
                    const wrappedNode: ElementNode = {
                      ...stripReviewMarksFromNode(wrapper),
                      authored: [
                        makeInlineMark('reserve', undefined, wrapId, {
                          type: wrapper.type,
                        }),
                        makeInlineMark('wrap', undefined, wrapId),
                      ],
                      children: [{ ...leafMarks, text: selectedText }],
                    };
                    const replacement: Descendant[] = [];
                    if (prefixText.length > 0) {
                      replacement.push({ ...leafMarks, text: prefixText });
                    } else if (!prevSib || !isTextNode(prevSib)) {
                      replacement.push({ text: '' });
                    }
                    replacement.push(wrappedNode);
                    if (suffixText.length > 0) {
                      replacement.push({ ...leafMarks, text: suffixText });
                    } else if (!nextSib || !isTextNode(nextSib)) {
                      replacement.push({ text: '' });
                    }
                    origRemoveNodes(parentPath, baseLeafIdx, 1, docRoot);
                    origInsertNodes(
                      parentPath,
                      baseLeafIdx,
                      replacement,
                      docRoot
                    );
                    return true;
                  }
                }
              }
            }
            const resolved = resolveWrapOrUnwrapPath(opts);
            if (!resolved || resolved.path.length === 0) return false;
            const { path: targetPath, root: docRoot } = resolved;
            if (isTargetLocked(targetPath, docRoot)) return false;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, targetPath, docRoot)) {
              return false;
            }
            const target = getNodeAtDoc(curDoc, targetPath, docRoot);
            if (!target) return false;
            if (containsTableElement(target)) {
              emitGridRefusal(GRID_CONTAINER_MESSAGE);
              return false;
            }
            allowInternalInlineAuthored = true;
            const wrapId = txProposeGroupId ?? makeSugId();
            const parentPath = targetPath.slice(0, -1);
            const idx = targetPath.at(-1) ?? 0;
            const prevSel = redirectedSelection ?? tx.selection();
            const wrappedNode: ElementNode = {
              ...stripReviewMarksFromNode(wrapper),
              authored: [
                makeInlineMark('reserve', undefined, wrapId, {
                  type: wrapper.type,
                }),
                makeInlineMark('wrap', undefined, wrapId),
              ],
              children: [cloneValue(target)],
            };
            origRemoveNodes(parentPath, idx, 1, docRoot);
            origInsertNodes(parentPath, idx, [wrappedNode], docRoot);
            if (prevSel?.kind === 'text') {
              const remapPt = (pt: Point): Point =>
                isPathPrefix(targetPath, pt.path)
                  ? {
                      offset: pt.offset,
                      path: [
                        ...targetPath,
                        0,
                        ...pt.path.slice(targetPath.length),
                      ],
                    }
                  : pt;
              redirectedSelection = {
                anchor: remapPt(prevSel.anchor),
                focus: remapPt(prevSel.focus),
                kind: 'text',
                ...(docRoot !== undefined ? { root: docRoot } : {}),
              };
            }
            return true;
          };

          const applyInlineUnwrap = (opts?: {
            readonly at?: unknown;
            readonly match?: (node: Descendant, path: Path) => boolean;
            readonly root?: string;
            readonly split?: boolean;
            readonly type?: string;
          }): boolean => {
            if (txRefused) return false;
            const resolved = resolveWrapOrUnwrapPath(opts);
            if (!resolved || resolved.path.length === 0) return false;
            const { path: targetPath, root: docRoot } = resolved;
            if (isTargetLocked(targetPath, docRoot)) return false;
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, targetPath, docRoot)) {
              return false;
            }
            const target = getNodeAtDoc(curDoc, targetPath, docRoot);
            if (!target || !isElementNode(target)) return false;
            if (opts?.match && !opts.match(target, targetPath)) return false;
            if (containsTableElement(target)) {
              emitGridRefusal(GRID_CONTAINER_MESSAGE);
              return false;
            }
            allowInternalInlineAuthored = true;
            const actor = currentAuthorId();
            const entries = getAuthoredEntries(target);
            const isOwnPendingWrap =
              entries.length > 0 &&
              entries.every(
                (m) =>
                  (m.kind === 'wrap' || m.kind === 'reserve') &&
                  getMarkAuthor(m) === actor
              ) &&
              entries.some((m) => m.kind === 'wrap');
            if (isOwnPendingWrap) {
              const parentPath = targetPath.slice(0, -1);
              const idx = targetPath.at(-1) ?? 0;
              const prevSel = redirectedSelection ?? tx.selection();
              const children = cloneValue(target.children);
              origRemoveNodes(parentPath, idx, 1, docRoot);
              if (children.length > 0) {
                origInsertNodes(parentPath, idx, children, docRoot);
              }
              if (prevSel?.kind === 'text') {
                const remapPt = (pt: Point): Point =>
                  isPathPrefix(targetPath, pt.path) &&
                  pt.path.length > targetPath.length
                    ? {
                        offset: pt.offset,
                        path: [
                          ...parentPath,
                          idx + pt.path[targetPath.length],
                          ...pt.path.slice(targetPath.length + 1),
                        ],
                      }
                    : pt;
                redirectedSelection = {
                  anchor: remapPt(prevSel.anchor),
                  focus: remapPt(prevSel.focus),
                  kind: 'text',
                  ...(docRoot !== undefined ? { root: docRoot } : {}),
                };
              }
              return true;
            }
            if (!hasAuthoredKind(target, 'unwrap')) {
              origSetNodeProps(
                targetPath,
                {
                  authored: [...entries, makeInlineMark('unwrap')],
                },
                docRoot
              );
            }
            return true;
          };

          const applyInlineSetNodeProps = (
            path: Path,
            props: Readonly<Record<string, unknown>>,
            root?: string
          ): void => {
            if (txRefused) return;
            const docRoot = normalizeRoot(root);
            const propKeys = Object.keys(props);
            if (propKeys.length > 0 && propKeys.every((k) => k === 'locked')) {
              origSetNodeProps(path, props, docRoot);
              return;
            }
            const curDoc = tx.getValue();
            if (checkInsideStruckTable(curDoc, path, docRoot)) return;
            const curNode = getNodeAtDoc(curDoc, path, docRoot);
            if (!curNode) return;

            // Blockquote prefix rule (`> `) on a paragraph wraps in a blockquote container with [reserve, wrap].
            if (
              isElementNode(curNode) &&
              (curNode.type === 'paragraph' || curNode.type === 'p') &&
              props.type === 'blockquote' &&
              propKeys.length === 1
            ) {
              applyInlineWrap(
                { children: [], type: 'blockquote' },
                {
                  at: path,
                  root: docRoot,
                }
              );
              return;
            }

            // Cross-type retype involving a void element becomes a delete on the old node + insert of the new node.
            const hostEditor = getHostEditor();
            if (
              isElementNode(curNode) &&
              typeof props.type === 'string' &&
              props.type !== curNode.type &&
              curNode.type !==
                hostEditor?.kit.pluginsByKey.get('upload')?.elementType &&
              (isVoidElementLike(hostEditor, curNode) ||
                hostEditor?.kit.schema.isVoid(props.type))
            ) {
              const nextEl: Record<string, unknown> = {
                children: [{ text: '' }],
                type: props.type,
              };
              for (const [k, v] of Object.entries(props)) {
                if (k === 'children' || k === 'authored' || v === undefined) {
                  continue;
                }
                nextEl[k] = v;
              }
              const targetSchema = hostEditor?.kit.schema;
              if (
                targetSchema?.validateNodeProps &&
                !targetSchema.validateNodeProps(
                  nextEl as unknown as ElementNode
                )
              ) {
                throw new Error(
                  `Invalid node properties for type "${props.type}".`
                );
              }
              const retypeId = txProposeGroupId ?? makeSugId();
              const delMark = makeInlineMark('delete', undefined, retypeId);
              allowInternalInlineAuthored = true;
              markSubtreeDeleted(path, docRoot, retypeId, delMark);
              const parentPath = path.slice(0, -1);
              const insertIdx = (path.at(-1) ?? 0) + 1;
              const tagged = markPastedNodesInserted(
                [nextEl as unknown as ElementNode],
                () => makeInlineMark('insert', undefined, retypeId),
                true
              );
              allowInternalInlineAuthored = true;
              origInsertNodes(parentPath, insertIdx, tagged, docRoot);
              return;
            }

            // Table columnWidths / span refusal checks.
            const touchesTableWidths =
              isTableElement(curNode) &&
              (Object.hasOwn(props, 'columnWidths') ||
                Object.hasOwn(props, 'colSizes'));
            if (touchesTableWidths) {
              if (txTableWidthUpdated) return;
              const ignored = getTxIgnoreGridIds();
              if (withdrawingColumn) ignored.add(withdrawingColumn);
              const pending = getTableGridPending(curNode, ignored);
              if (pending.hasStruckTable) {
                emitGridRefusal(GRID_DELETED_MESSAGE);
                return;
              }
              if (
                pending.hasPendingColumn ||
                pending.hasPendingRow ||
                pending.hasPendingColumnWidths ||
                pending.hasPendingSpan
              ) {
                emitGridRefusal(GRID_PENDING_MESSAGE);
                return;
              }
              txTableWidthUpdated = true;
            }
            const touchesSpan =
              isTableCellElement(curNode) &&
              (Object.hasOwn(props, 'colSpan') ||
                Object.hasOwn(props, 'rowSpan'));
            if (touchesSpan) {
              const cellRec = curNode as Readonly<Record<string, unknown>>;
              const curColSpan =
                typeof cellRec.colSpan === 'number' &&
                Number.isFinite(cellRec.colSpan) &&
                cellRec.colSpan > 1
                  ? Math.floor(cellRec.colSpan)
                  : 1;
              const curRowSpan =
                typeof cellRec.rowSpan === 'number' &&
                Number.isFinite(cellRec.rowSpan) &&
                cellRec.rowSpan > 1
                  ? Math.floor(cellRec.rowSpan)
                  : 1;
              const colSpanValid =
                !Object.hasOwn(props, 'colSpan') ||
                (props.colSpan == null && curColSpan > 1) ||
                (typeof props.colSpan === 'number' &&
                  Number.isSafeInteger(props.colSpan) &&
                  props.colSpan > curColSpan);
              const rowSpanValid =
                !Object.hasOwn(props, 'rowSpan') ||
                (props.rowSpan == null && curRowSpan > 1) ||
                (typeof props.rowSpan === 'number' &&
                  Number.isSafeInteger(props.rowSpan) &&
                  props.rowSpan > curRowSpan);
              if (!colSpanValid || !rowSpanValid) {
                emitGridRefusal(GRID_UNSUPPORTED_MESSAGE);
                return;
              }
              const tablePath = path.length >= 3 ? path.slice(0, -2) : null;
              const tableNode = tablePath
                ? getNodeAtDoc(curDoc, tablePath, docRoot)
                : null;
              if (tableNode && isTableElement(tableNode)) {
                const pending = getTableGridPending(
                  tableNode,
                  getTxIgnoreGridIds()
                );
                if (pending.hasStruckTable) {
                  emitGridRefusal(GRID_DELETED_MESSAGE);
                  return;
                }
                if (
                  pending.hasPendingColumn ||
                  pending.hasPendingRow ||
                  pending.hasPendingColumnWidths ||
                  pending.hasPendingSpan
                ) {
                  emitGridRefusal(GRID_PENDING_MESSAGE);
                  return;
                }
              }
              txCellSpanExpanded = true;
            }

            const actor = currentAuthorId();
            if (
              isElementNode(curNode) &&
              curNode.type ===
                hostEditor?.kit.pluginsByKey.get('field')?.elementType &&
              propKeys.length === 1 &&
              propKeys[0] === 'value'
            ) {
              const marks = getAuthoredEntries(curNode);
              if (
                marks.length &&
                marks.every(
                  (mark) =>
                    mark.kind === 'insert' && getMarkAuthor(mark) === actor
                )
              ) {
                allowInternalInlineAuthored = true;
                origSetNodeProps(path, props, docRoot);
                return;
              }
            }
            const fmtId =
              touchesTableWidths || touchesSpan
                ? getTxSharedGridId()
                : getTxSharedFormatId();
            const { changed, nextAuthored, nextProps } = buildFormatPropMarks(
              curNode,
              touchesTableWidths &&
                'columnWidths' in props &&
                'colSizes' in props
                ? { columnWidths: props.columnWidths }
                : props,
              actor,
              fmtId
            );
            if (withdrawingColumn && touchesTableWidths) {
              for (const mark of nextAuthored) {
                if (
                  getMarkChangeId(mark) === withdrawingColumn &&
                  mark.key === 'columnWidths'
                ) {
                  mark.change = fmtId;
                }
              }
            }
            if (!changed) return;
            allowInternalInlineAuthored = true;
            origSetNodeProps(
              path,
              {
                ...nextProps,
                authored: nextAuthored.length > 0 ? nextAuthored : undefined,
              },
              docRoot
            );
          };

          const applyInlineMoveNode = (
            from: Path,
            to: Path,
            fromRoot?: string,
            toRoot?: string
          ): void => {
            if (txRefused) return;
            const docFromRoot = normalizeRoot(fromRoot);
            const docToRoot = normalizeRoot(toRoot ?? fromRoot);
            const curDoc = tx.getValue();
            const target = getNodeAtDoc(curDoc, from, docFromRoot);
            if (!target) return;
            const anc = findTableAncestors(curDoc, from, docFromRoot);
            const gridMove =
              isTableRowElement(target) || isTableCellElement(target);
            if (
              gridMove &&
              anc.table &&
              docFromRoot === docToRoot &&
              pathEquals(from.slice(0, -1), to.slice(0, -1))
            ) {
              const pending = getTableGridPending(
                anc.table,
                getTxIgnoreGridIds()
              );
              if (
                pending.hasStruckTable ||
                pending.hasPendingRow ||
                pending.hasPendingColumn ||
                pending.hasPendingSpan ||
                pending.hasPendingColumnWidths
              ) {
                emitGridRefusal(GRID_PENDING_MESSAGE);
                return;
              }
            } else if ((anc.table && !isTableElement(target)) || gridMove) {
              emitGridRefusal(GRID_UNSUPPORTED_MESSAGE);
              return;
            } else if (to.length > 0) {
              const toParent = to.slice(0, -1);
              if (toParent.length > 0) {
                const toAnc = findTableAncestors(curDoc, toParent, docToRoot);
                if (toAnc.table) {
                  emitGridRefusal(GRID_UNSUPPORTED_MESSAGE);
                  return;
                }
              }
            }
            if (isTargetLocked(from, docFromRoot)) return;
            if (to.length > 0 && isTargetLocked(to.slice(0, -1), docToRoot)) {
              return;
            }
            if (
              docFromRoot === docToRoot &&
              (pathEquals(from, to) || pathIsAncestor(from, to))
            ) {
              return;
            }
            const moveChangeId = gridMove
              ? getTxSharedGridId()
              : (txProposeGroupId ?? makeSugId());
            const moveId = `move_${state.nextSugId}`;
            state.nextSugId += 1;
            const cloned = cloneValue(target);
            const delMark = makeInlineMark('delete', undefined, moveChangeId, {
              move: moveId,
            });
            allowInternalInlineAuthored = true;
            if (gridMove) {
              origSetNodeProps(
                from,
                { authored: [...getAuthoredEntries(target), delMark] },
                docFromRoot
              );
            } else {
              markSubtreeDeleted(from, docFromRoot, moveChangeId, delMark);
            }
            const toParent = to.slice(0, -1);
            let toIndex = to.at(-1) ?? 0;
            if (
              docFromRoot === docToRoot &&
              from.length === to.length &&
              pathEquals(from.slice(0, -1), toParent) &&
              toIndex > (from.at(-1) ?? 0)
            ) {
              toIndex += 1;
            }
            const parentAfter = getNodeAtDoc(
              tx.getValue(),
              toParent,
              docToRoot
            );
            const maxIdx =
              toParent.length === 0
                ? docToRoot === undefined
                  ? tx.children().length
                  : tx.children(docToRoot).length
                : parentAfter && isElementNode(parentAfter)
                  ? parentAfter.children.length
                  : 0;
            const clampedIdx = Math.max(0, Math.min(toIndex, maxIdx));
            const insertMark = () =>
              makeInlineMark('insert', undefined, moveChangeId, {
                move: moveId,
              });
            const tagged =
              gridMove || isTableElement(cloned)
                ? [
                    {
                      ...cloned,
                      authored: [...getAuthoredEntries(cloned), insertMark()],
                    },
                  ]
                : markPastedNodesInserted([cloned], insertMark, true);
            origInsertNodes(toParent, clampedIdx, tagged, docToRoot);
          };

          const backspaceAtReviewedBoundary = (
            point: Point,
            root: string | undefined,
            proposing: boolean,
            opts: Parameters<Transaction['text']['deleteBackward']>[0]
          ): boolean => {
            if (point.offset !== 0 || point.path.at(-1) !== 0) return false;
            const doc = tx.getValue();
            const path = point.path.slice(0, -1);
            const parent = path.slice(0, -1);
            const index = path.at(-1) ?? 0;
            const siblings = getSiblingsAtParent(doc, parent, root);
            const block = siblings[index];
            if (
              !block ||
              !isElementNode(block) ||
              isStruckNode(block) ||
              isInlineElementNode(block) ||
              isVoidElementLike(getHostEditor(), block)
            ) {
              return false;
            }
            let i = index - 1;
            while (i >= 0 && isStruckNode(siblings[i])) i -= 1;
            const previous = siblings[i];
            if (!previous || !isElementNode(previous)) return false;
            const previousPath = [...parent, i];
            if (isVoidElementLike(getHostEditor(), previous)) {
              if (i === index - 1) return false;
              const deletion = isPlainRecord(opts) ? opts : {};
              if (
                (deletion.unit ?? 'character') === 'character' &&
                (deletion.distance ?? 1) === 1 &&
                tx.schema.getElementBehavior(previous.type).selectable
              ) {
                const end = tx.points.end(previousPath, root);
                if (end) origSetSelection(makeCollapsedTextSel(end, root));
              }
              return true;
            }
            if (hasAuthoredKind(block, 'join')) {
              const end = findLastNonStruckTextPoint(doc, previousPath, root);
              if (!end || end.offset === 0) return true;
              origSetSelection(makeCollapsedTextSel(end, root));
              tx.text.deleteBackward(opts);
              return true;
            }
            if (
              !previous.children.length ||
              !previous.children.every(
                (child) => isTextNode(child) && isStruckNode(child)
              )
            ) {
              return false;
            }
            if (
              isTargetLocked(previousPath, root) ||
              isTargetLocked(path, root)
            ) {
              return true;
            }
            if (proposing) {
              applyInlineRemoveNodes(parent, i, 1, root);
            } else {
              // Keep the struck text recoverable without carrying over the empty block's type.
              origRemoveNodes(parent, i, 1, root);
              const kept = [...parent, index - 1];
              origInsertNodes(kept, 0, previous.children, root);
              origSetSelection(
                makeCollapsedTextSel(
                  { path: [...kept, previous.children.length], offset: 0 },
                  root
                )
              );
            }
            return true;
          };

          const installSuggestInterception = (
            allowStructuralInline: boolean
          ) => {
            if (interceptionMode === 'full') return;
            if (interceptionMode === 'text-only' && !allowStructuralInline) {
              return;
            }
            const noop = () => {};
            if (interceptionMode === 'none') {
              countWork('command.baseline');
              overrideMethod('setSelection', (sel) => {
                if (redirectedSelection !== null) {
                  const nextSel = redirectedSelection;
                  redirectedSelection = null;
                  origSetSelection(nextSel);
                  return;
                }
                origSetSelection(sel);
              });
              overrideMethod('insertText', (path, offset, text, root) => {
                if (isInlineReviewMode()) {
                  const docRoot = normalizeRoot(root);
                  if (txSelectAllConsumed && txSelectAllInsertPt) {
                    origInsertText(
                      txSelectAllInsertPt.path,
                      txSelectAllInsertPt.offset,
                      text,
                      docRoot
                    );
                    txSelectAllInsertPt = {
                      offset: txSelectAllInsertPt.offset + text.length,
                      path: txSelectAllInsertPt.path,
                    };
                    redirectedSelection = makeCollapsedTextSel(
                      txSelectAllInsertPt,
                      docRoot
                    );
                    return;
                  }
                  if (path.length >= 3 && text.length > 0) {
                    const docBefore = tx.getValue();
                    const parentPath = path.slice(0, -1);
                    const parentBefore = getNodeAtDoc(
                      docBefore,
                      parentPath,
                      docRoot
                    );
                    const targetLeaf = getNodeAtDoc(docBefore, path, docRoot);
                    if (
                      parentBefore &&
                      isElementNode(parentBefore) &&
                      path.at(-1) === parentBefore.children.length - 1 &&
                      targetLeaf &&
                      isTextNode(targetLeaf) &&
                      offset === targetLeaf.text.length
                    ) {
                      const joinedPath = detectCrossContainerBackwardJoin(
                        docBefore,
                        parentPath,
                        docRoot,
                        (curBlock) => {
                          const firstChild = curBlock.children[0];
                          return (
                            text === getBlockPlainText(curBlock) ||
                            Boolean(
                              firstChild &&
                              isTextNode(firstChild) &&
                              text === firstChild.text
                            )
                          );
                        }
                      );
                      if (joinedPath) {
                        applyInlineJoin(joinedPath, docRoot);
                        txCrossContainerJoinPath = joinedPath;
                        return;
                      }
                    }
                  }
                  const target = resolvePostDeleteInsertPoint(
                    path,
                    offset,
                    root
                  );
                  applyInlineInsert(
                    target.path,
                    target.offset,
                    text,
                    root,
                    true
                  );
                  return;
                }
                recordTextInsert(path, offset, text, root);
              });
              overrideMethod('deleteText', (path, offset, length, root) => {
                if (isInlineReviewMode()) {
                  if (tryConsumeInitialSelectAll(normalizeRoot(root))) return;
                  const preferForward = isForwardDeleteFromSelection(
                    path,
                    offset,
                    redirectedSelection ?? tx.selection()
                  );
                  applyInlineDelete(path, offset, length, root, preferForward);
                  return;
                }
                recordTextDelete(path, offset, length, root);
              });
              const baseText =
                origText && typeof origText === 'object' ? origText : {};
              overrideMethod('text', {
                ...baseText,
                delete: (
                  pathOrOpts?: Path | Record<string, unknown>,
                  offset?: number,
                  length?: number,
                  root?: string
                ) => {
                  const inline = isInlineReviewMode();
                  if (Array.isArray(pathOrOpts)) {
                    if (inline) {
                      applyInlineDelete(
                        pathOrOpts,
                        offset ?? 0,
                        length ?? 0,
                        root,
                        false
                      );
                    } else {
                      recordTextDelete(
                        pathOrOpts,
                        offset ?? 0,
                        length ?? 0,
                        root
                      );
                    }
                    return;
                  }
                  if (pathOrOpts && typeof pathOrOpts === 'object') {
                    const optsObj = pathOrOpts as Record<string, unknown>;
                    const optRoot =
                      typeof optsObj.root === 'string' ? optsObj.root : root;
                    const { at } = optsObj;
                    if (at && typeof at === 'object' && !Array.isArray(at)) {
                      const atRec = at as Record<string, unknown>;
                      const anchorRoot =
                        atRec.anchor &&
                        typeof atRec.anchor === 'object' &&
                        typeof (atRec.anchor as { root?: unknown }).root ===
                          'string'
                          ? (atRec.anchor as { root: string }).root
                          : undefined;
                      const focusRoot =
                        atRec.focus &&
                        typeof atRec.focus === 'object' &&
                        typeof (atRec.focus as { root?: unknown }).root ===
                          'string'
                          ? (atRec.focus as { root: string }).root
                          : undefined;
                      const atRoot =
                        typeof atRec.root === 'string'
                          ? atRec.root
                          : (anchorRoot ?? focusRoot ?? optRoot);
                      if (atRec.anchor && atRec.focus) {
                        const nextPt = inline
                          ? applyInlineRangeDelete(
                              atRec.anchor as { offset: number; path: Path },
                              atRec.focus as { offset: number; path: Path },
                              atRoot,
                              optsObj.reverse === false
                            )
                          : recordExpandedRangeDelete(
                              atRec.anchor as { offset: number; path: Path },
                              atRec.focus as { offset: number; path: Path },
                              atRoot
                            );
                        const curSel = tx.selection();
                        if (curSel?.kind === 'text') {
                          tx.setSelection(makeCollapsedTextSel(nextPt, atRoot));
                        }
                        return;
                      }
                      if (
                        Array.isArray(atRec.path) &&
                        typeof atRec.offset === 'number'
                      ) {
                        const delLen =
                          typeof optsObj.length === 'number'
                            ? optsObj.length
                            : typeof optsObj.distance === 'number'
                              ? optsObj.distance
                              : 1;
                        const startOff = Math.max(0, atRec.offset - delLen);
                        const actualLen = atRec.offset - startOff;
                        if (actualLen > 0) {
                          if (inline) {
                            applyInlineDelete(
                              atRec.path as Path,
                              startOff,
                              actualLen,
                              atRoot,
                              false
                            );
                          } else {
                            recordTextDelete(
                              atRec.path as Path,
                              startOff,
                              actualLen,
                              atRoot
                            );
                          }
                        }
                        return;
                      }
                    }
                  }
                  const curSel = tx.selection();
                  if (curSel?.kind === 'text') {
                    const isExpanded =
                      !pathEquals(curSel.anchor.path, curSel.focus.path) ||
                      curSel.anchor.offset !== curSel.focus.offset;
                    if (isExpanded) {
                      const nextPt = inline
                        ? applyInlineRangeDelete(
                            curSel.anchor,
                            curSel.focus,
                            curSel.root
                          )
                        : recordExpandedRangeDelete(
                            curSel.anchor,
                            curSel.focus,
                            curSel.root
                          );
                      tx.setSelection(
                        makeCollapsedTextSel(nextPt, curSel.root)
                      );
                    } else if (curSel.anchor.offset > 0) {
                      const nextPt = inline
                        ? (applyInlineDelete(
                            curSel.anchor.path,
                            curSel.anchor.offset - 1,
                            1,
                            curSel.root,
                            false
                          ) ?? {
                            offset: curSel.anchor.offset - 1,
                            path: curSel.anchor.path,
                          })
                        : (recordTextDelete(
                            curSel.anchor.path,
                            curSel.anchor.offset - 1,
                            1,
                            curSel.root
                          ),
                          {
                            offset: curSel.anchor.offset - 1,
                            path: curSel.anchor.path,
                          });
                      tx.setSelection(
                        makeCollapsedTextSel(nextPt, curSel.root)
                      );
                    }
                  }
                },
                deleteBackward: (opts?: {
                  readonly distance?: number;
                  readonly root?: string;
                  readonly unit?: 'character' | 'line' | 'word';
                }) => {
                  const curSel = tx.selection();
                  if (!curSel) return;
                  const inline = isInlineReviewMode();
                  if (curSel.kind === 'node') {
                    if (!inline) return;
                    const selRoot =
                      opts?.root ??
                      (typeof curSel.root === 'string'
                        ? curSel.root
                        : undefined);
                    const sorted = [...curSel.paths].sort((a, b) =>
                      comparePaths(b, a)
                    );
                    for (const p of sorted) {
                      if (p.length > 0) {
                        applyInlineRemoveNodes(
                          p.slice(0, -1),
                          p.at(-1) ?? 0,
                          1,
                          selRoot
                        );
                      }
                    }
                    return;
                  }
                  if (curSel.kind !== 'text') return;
                  const selRoot = opts?.root ?? curSel.root;
                  const isExpanded =
                    !pathEquals(curSel.anchor.path, curSel.focus.path) ||
                    curSel.anchor.offset !== curSel.focus.offset;
                  if (isExpanded) {
                    const nextPt = inline
                      ? applyInlineRangeDelete(
                          curSel.anchor,
                          curSel.focus,
                          selRoot
                        )
                      : recordExpandedRangeDelete(
                          curSel.anchor,
                          curSel.focus,
                          selRoot
                        );
                    tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                    return;
                  }
                  const curDoc = tx.getValue();
                  const leaf = getNodeAtDoc(
                    curDoc,
                    curSel.anchor.path,
                    selRoot
                  );
                  if (leaf && isTextNode(leaf) && curSel.anchor.offset > 0) {
                    let delLen = Math.max(1, opts?.distance ?? 1);
                    if (opts?.unit === 'line') {
                      delLen = curSel.anchor.offset;
                    } else if (opts?.unit === 'word') {
                      const before = leaf.text.slice(0, curSel.anchor.offset);
                      const match = /(\S+\s*|\s+)$/u.exec(before);
                      delLen = match ? match[0].length : 1;
                    }
                    const clamped = Math.min(delLen, curSel.anchor.offset);
                    const nextOff = curSel.anchor.offset - clamped;
                    const nextPt = inline
                      ? applyInlineDelete(
                          curSel.anchor.path,
                          nextOff,
                          clamped,
                          selRoot,
                          false
                        )
                      : (recordTextDelete(
                          curSel.anchor.path,
                          nextOff,
                          clamped,
                          selRoot
                        ),
                        { offset: nextOff, path: curSel.anchor.path });
                    if (nextPt) {
                      tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                    }
                    return;
                  }
                  if (!inline) return;
                  if (
                    backspaceAtReviewedBoundary(
                      curSel.anchor,
                      selRoot,
                      true,
                      opts
                    )
                  ) {
                    return;
                  }
                  const anchorPath = curSel.anchor.path;
                  const leafParentPath = anchorPath.slice(0, -1);
                  const leafIdx = anchorPath.at(-1) ?? 0;
                  if (leafIdx > 0) {
                    const prevSibPath = [...leafParentPath, leafIdx - 1];
                    const prevSib = getNodeAtDoc(curDoc, prevSibPath, selRoot);
                    if (prevSib) {
                      if (isVoidElementLike(getHostEditor(), prevSib)) {
                        applyInlineRemoveNodes(
                          leafParentPath,
                          leafIdx - 1,
                          1,
                          selRoot
                        );
                        return;
                      }
                      if (isElementNode(prevSib)) {
                        const lastPt = findLastTextPoint(
                          curDoc,
                          prevSibPath,
                          selRoot
                        );
                        if (lastPt && lastPt.offset > 0) {
                          const nextPt = applyInlineDelete(
                            lastPt.path,
                            lastPt.offset - 1,
                            1,
                            selRoot,
                            false
                          );
                          if (nextPt) {
                            tx.setSelection(
                              makeCollapsedTextSel(nextPt, selRoot)
                            );
                          }
                        }
                        return;
                      }
                      if (isTextNode(prevSib) && prevSib.text.length > 0) {
                        const nextPt = applyInlineDelete(
                          prevSibPath,
                          prevSib.text.length - 1,
                          1,
                          selRoot,
                          false
                        );
                        if (nextPt) {
                          tx.setSelection(
                            makeCollapsedTextSel(nextPt, selRoot)
                          );
                        }
                        return;
                      }
                    }
                  }
                  const blockPath = findBlockAncestorPath(
                    curDoc,
                    anchorPath,
                    selRoot
                  );
                  const curBlock = getNodeAtDoc(curDoc, blockPath, selRoot);
                  if (
                    curBlock &&
                    isVoidElementLike(getHostEditor(), curBlock) &&
                    blockPath.length > 0
                  ) {
                    applyInlineRemoveNodes(
                      blockPath.slice(0, -1),
                      blockPath.at(-1) ?? 0,
                      1,
                      selRoot
                    );
                    return;
                  }
                  if (blockPath.length > 0 && (blockPath.at(-1) ?? 0) > 0) {
                    const prevBlockPath = [
                      ...blockPath.slice(0, -1),
                      (blockPath.at(-1) ?? 1) - 1,
                    ];
                    const prevBlock = getNodeAtDoc(
                      curDoc,
                      prevBlockPath,
                      selRoot
                    );
                    if (
                      prevBlock &&
                      isVoidElementLike(getHostEditor(), prevBlock)
                    ) {
                      applyInlineRemoveNodes(
                        blockPath.slice(0, -1),
                        (blockPath.at(-1) ?? 1) - 1,
                        1,
                        selRoot
                      );
                      return;
                    }
                    applyInlineJoin(blockPath, selRoot);
                  }
                },
                deleteForward: (opts?: {
                  readonly distance?: number;
                  readonly root?: string;
                  readonly unit?: 'character' | 'line' | 'word';
                }) => {
                  const curSel = tx.selection();
                  if (!curSel) return;
                  const inline = isInlineReviewMode();
                  if (curSel.kind === 'node') {
                    if (!inline) return;
                    const selRoot =
                      opts?.root ??
                      (typeof curSel.root === 'string'
                        ? curSel.root
                        : undefined);
                    const sorted = [...curSel.paths].sort((a, b) =>
                      comparePaths(b, a)
                    );
                    for (const p of sorted) {
                      if (p.length > 0) {
                        applyInlineRemoveNodes(
                          p.slice(0, -1),
                          p.at(-1) ?? 0,
                          1,
                          selRoot
                        );
                      }
                    }
                    return;
                  }
                  if (curSel.kind !== 'text') return;
                  const selRoot = opts?.root ?? curSel.root;
                  const isExpanded =
                    !pathEquals(curSel.anchor.path, curSel.focus.path) ||
                    curSel.anchor.offset !== curSel.focus.offset;
                  if (isExpanded) {
                    const nextPt = inline
                      ? applyInlineRangeDelete(
                          curSel.anchor,
                          curSel.focus,
                          selRoot
                        )
                      : recordExpandedRangeDelete(
                          curSel.anchor,
                          curSel.focus,
                          selRoot
                        );
                    tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                    return;
                  }
                  const curDoc = tx.getValue();
                  const leaf = getNodeAtDoc(
                    curDoc,
                    curSel.anchor.path,
                    selRoot
                  );
                  if (
                    leaf &&
                    isTextNode(leaf) &&
                    curSel.anchor.offset < leaf.text.length
                  ) {
                    const remaining = leaf.text.length - curSel.anchor.offset;
                    let delLen = Math.max(1, opts?.distance ?? 1);
                    if (opts?.unit === 'line') {
                      delLen = remaining;
                    } else if (opts?.unit === 'word') {
                      const after = leaf.text.slice(curSel.anchor.offset);
                      const match = /^(\s*\S+|\s+)/u.exec(after);
                      delLen = match ? match[0].length : 1;
                    }
                    const clamped = Math.min(delLen, remaining);
                    if (clamped > 0) {
                      if (inline) {
                        const nextPt = applyInlineDelete(
                          curSel.anchor.path,
                          curSel.anchor.offset,
                          clamped,
                          selRoot,
                          true
                        );
                        if (nextPt) {
                          tx.setSelection(
                            makeCollapsedTextSel(nextPt, selRoot)
                          );
                        }
                      } else {
                        recordTextDelete(
                          curSel.anchor.path,
                          curSel.anchor.offset,
                          clamped,
                          selRoot
                        );
                      }
                    }
                    return;
                  }
                  if (!inline) return;
                  const anchorPath = curSel.anchor.path;
                  const leafParentPath = anchorPath.slice(0, -1);
                  const leafIdx = anchorPath.at(-1) ?? 0;
                  const leafParent = getNodeAtDoc(
                    curDoc,
                    leafParentPath,
                    selRoot
                  );
                  if (
                    leafParent &&
                    isElementNode(leafParent) &&
                    leafIdx + 1 < leafParent.children.length
                  ) {
                    const nextSibPath = [...leafParentPath, leafIdx + 1];
                    const nextSib = leafParent.children[leafIdx + 1];
                    if (isVoidElementLike(getHostEditor(), nextSib)) {
                      applyInlineRemoveNodes(
                        leafParentPath,
                        leafIdx + 1,
                        1,
                        selRoot
                      );
                      return;
                    }
                    if (isElementNode(nextSib)) {
                      const firstPt = findFirstTextPoint(
                        curDoc,
                        nextSibPath,
                        selRoot
                      );
                      if (firstPt) {
                        const nextPt = applyInlineDelete(
                          firstPt.path,
                          0,
                          1,
                          selRoot,
                          true
                        );
                        if (nextPt) {
                          tx.setSelection(
                            makeCollapsedTextSel(nextPt, selRoot)
                          );
                        }
                      }
                      return;
                    }
                    if (isTextNode(nextSib) && nextSib.text.length > 0) {
                      const nextPt = applyInlineDelete(
                        nextSibPath,
                        0,
                        1,
                        selRoot,
                        true
                      );
                      if (nextPt) {
                        tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                      }
                      return;
                    }
                  }
                  const blockPath = findBlockAncestorPath(
                    curDoc,
                    anchorPath,
                    selRoot
                  );
                  const curBlock = getNodeAtDoc(curDoc, blockPath, selRoot);
                  if (
                    curBlock &&
                    isVoidElementLike(getHostEditor(), curBlock) &&
                    blockPath.length > 0
                  ) {
                    applyInlineRemoveNodes(
                      blockPath.slice(0, -1),
                      blockPath.at(-1) ?? 0,
                      1,
                      selRoot
                    );
                    return;
                  }
                  const blockParentPath = blockPath.slice(0, -1);
                  const blockIdx = blockPath.at(-1) ?? 0;
                  const blockParent =
                    blockParentPath.length === 0
                      ? null
                      : getNodeAtDoc(curDoc, blockParentPath, selRoot);
                  const siblingBlocks =
                    blockParent && isElementNode(blockParent)
                      ? blockParent.children
                      : selRoot &&
                          curDoc.roots &&
                          Object.hasOwn(curDoc.roots, selRoot)
                        ? curDoc.roots[selRoot]
                        : curDoc.children;
                  if (blockIdx + 1 < siblingBlocks.length) {
                    const nextBlockPath = [...blockParentPath, blockIdx + 1];
                    const nextBlock = siblingBlocks[blockIdx + 1];
                    if (isVoidElementLike(getHostEditor(), nextBlock)) {
                      applyInlineRemoveNodes(
                        blockParentPath,
                        blockIdx + 1,
                        1,
                        selRoot
                      );
                      return;
                    }
                    if (isStruckNode(nextBlock)) {
                      const liveNextPath = findNearestLiveBlockAfter(
                        curDoc,
                        blockPath,
                        selRoot
                      );
                      if (liveNextPath) {
                        const liveNext = getNodeAtDoc(
                          curDoc,
                          liveNextPath,
                          selRoot
                        );
                        if (liveNext && isElementNode(liveNext)) {
                          allowInternalInlineAuthored = true;
                          if (!hasAuthoredKind(liveNext, 'join')) {
                            origSetNodeProps(
                              liveNextPath,
                              {
                                authored: [
                                  ...getAuthoredEntries(liveNext),
                                  makeInlineMark('join', undefined, undefined, {
                                    key: mintBoundaryKey(),
                                  }),
                                ],
                              },
                              selRoot
                            );
                          }
                          const firstPt = findFirstTextPoint(
                            tx.getValue(),
                            liveNextPath,
                            selRoot
                          );
                          if (firstPt) {
                            redirectedSelection = makeCollapsedTextSel(
                              firstPt,
                              selRoot
                            );
                            tx.setSelection(redirectedSelection);
                          }
                        }
                      }
                      return;
                    }
                    applyInlineJoin(nextBlockPath, selRoot);
                  }
                },
                insert: (
                  pathOrText: Path | string,
                  offsetOrOpts?:
                    | number
                    | {
                        readonly at?: unknown;
                        readonly root?: string;
                      },
                  text?: string,
                  root?: string
                ) => {
                  const inline = isInlineReviewMode();
                  const doInsert = (
                    p: Path,
                    off: number,
                    str: string,
                    r?: string
                  ) =>
                    inline
                      ? applyInlineInsert(p, off, str, r, true)
                      : (recordTextInsert(p, off, str, r),
                        { offset: off + str.length, path: p });
                  if (Array.isArray(pathOrText)) {
                    doInsert(
                      pathOrText,
                      typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
                      text ?? '',
                      root
                    );
                    return;
                  }
                  if (
                    typeof pathOrText !== 'string' ||
                    pathOrText.length === 0
                  ) {
                    return;
                  }
                  const opts =
                    offsetOrOpts && typeof offsetOrOpts === 'object'
                      ? offsetOrOpts
                      : undefined;
                  const optRoot =
                    typeof opts?.root === 'string' ? opts.root : undefined;
                  if (opts?.at !== undefined && opts.at !== null) {
                    const atObj =
                      typeof opts.at === 'object' && !Array.isArray(opts.at)
                        ? (opts.at as Record<string, unknown>)
                        : null;
                    if (atObj?.anchor && atObj?.focus) {
                      const atRoot =
                        typeof atObj.root === 'string' ? atObj.root : optRoot;
                      const startPt = inline
                        ? applyInlineRangeDelete(
                            atObj.anchor as { offset: number; path: Path },
                            atObj.focus as { offset: number; path: Path },
                            atRoot,
                            true
                          )
                        : recordExpandedRangeDelete(
                            atObj.anchor as { offset: number; path: Path },
                            atObj.focus as { offset: number; path: Path },
                            atRoot
                          );
                      doInsert(
                        startPt.path,
                        startPt.offset,
                        pathOrText,
                        atRoot
                      );
                      return;
                    }
                    const pt = resolvePointFromAt(opts.at, optRoot);
                    if (pt) {
                      const savedSelection = redirectedSelection;
                      const hasSelection = tx.selection() !== null;
                      doInsert(pt.path, pt.offset, pathOrText, pt.root);
                      if (!hasSelection) redirectedSelection = savedSelection;
                      return;
                    }
                  }
                  const curSel = tx.selection();
                  if (curSel?.kind === 'text') {
                    const selRoot = optRoot ?? curSel.root;
                    const curDoc = tx.getValue();
                    const curBlockPath = findBlockAncestorPath(
                      curDoc,
                      curSel.anchor.path,
                      selRoot
                    );
                    const curBlock = getNodeAtDoc(
                      curDoc,
                      curBlockPath,
                      selRoot
                    );
                    const inVoidBlock = Boolean(
                      curBlock && isVoidElementLike(getHostEditor(), curBlock)
                    );
                    if (!inVoidBlock) {
                      const isExpanded =
                        !pathEquals(curSel.anchor.path, curSel.focus.path) ||
                        curSel.anchor.offset !== curSel.focus.offset;
                      const targetPt = isExpanded
                        ? inline
                          ? applyInlineRangeDelete(
                              curSel.anchor,
                              curSel.focus,
                              selRoot,
                              true
                            )
                          : recordExpandedRangeDelete(
                              curSel.anchor,
                              curSel.focus,
                              selRoot
                            )
                        : curSel.anchor;
                      const nextPt = doInsert(
                        targetPt.path,
                        targetPt.offset,
                        pathOrText,
                        selRoot
                      );
                      if ((inline || state.viewMode === 'proposed') && nextPt) {
                        tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                      }
                      return;
                    }
                  }
                  const curVal = tx.getValue();
                  const selRoot =
                    optRoot ??
                    (curSel &&
                    'root' in curSel &&
                    typeof curSel.root === 'string'
                      ? curSel.root
                      : undefined);
                  const docRoot = normalizeRoot(selRoot);
                  const rootNodes =
                    docRoot &&
                    curVal.roots &&
                    Object.hasOwn(curVal.roots, docRoot)
                      ? curVal.roots[docRoot]
                      : curVal.children;
                  const allStruckOrVoid = rootNodes.every(
                    (n) =>
                      isVoidElementLike(getHostEditor(), n) || isStruckNode(n)
                  );
                  if (inline && allStruckOrVoid) {
                    allowInternalInlineAuthored = true;
                    const newPara: ElementNode = {
                      children: [
                        {
                          authored: [makeInlineMark('insert')],
                          text: pathOrText,
                        },
                      ],
                      type: 'paragraph',
                    };
                    origInsertNodes([], 0, [newPara], docRoot);
                    const nextPt: Point = {
                      offset: pathOrText.length,
                      path: [0, 0],
                    };
                    tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
                    return;
                  }
                  if (curSel?.kind === 'text') return;
                  const firstPath = findFirstTextPath(rootNodes);
                  if (firstPath) {
                    doInsert(firstPath, 0, pathOrText, docRoot);
                  }
                },
              });
              if (origSlice && typeof origSlice === 'object') {
                overrideMethod('slice', {
                  ...origSlice,
                  delete: (opts?: Record<string, unknown>) => {
                    const inline = isInlineReviewMode();
                    const at = opts?.at as Selection | undefined;
                    const targetSel = at ?? tx.selection();
                    if (!targetSel) return;
                    if (
                      targetSel.kind === 'text' ||
                      ('anchor' in targetSel && 'focus' in targetSel)
                    ) {
                      const textSel = targetSel as {
                        readonly anchor: Point & { readonly root?: string };
                        readonly focus: Point & { readonly root?: string };
                        readonly root?: string;
                      };
                      const selRoot = SelectionApi.root(targetSel);
                      const nextPt = inline
                        ? applyInlineRangeDelete(
                            textSel.anchor,
                            textSel.focus,
                            selRoot
                          )
                        : recordExpandedRangeDelete(
                            textSel.anchor,
                            textSel.focus,
                            selRoot
                          );
                      tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
                    } else if (targetSel.kind === 'node' && inline) {
                      const selRoot =
                        typeof targetSel.root === 'string'
                          ? targetSel.root
                          : undefined;
                      const sorted = [...targetSel.paths].sort((a, b) =>
                        comparePaths(b, a)
                      );
                      for (const p of sorted) {
                        if (p.length > 0) {
                          applyInlineRemoveNodes(
                            p.slice(0, -1),
                            p.at(-1) ?? 0,
                            1,
                            selRoot
                          );
                        }
                      }
                    }
                  },
                });
              }
              overrideMethod('pushStep', (step) => {
                if (step.kind === 'setSelection') {
                  if (redirectedSelection !== null) {
                    const nextSel = redirectedSelection;
                    redirectedSelection = null;
                    origSetSelection(nextSel);
                    return;
                  }
                  origPushStep(step);
                  return;
                }
                if (step.kind === 'spliceText') {
                  const inline = isInlineReviewMode();
                  if (step.removed.length > 0) {
                    if (inline) {
                      // An input rule can turn an author's pending prefix into block properties.
                      if (
                        !txSharedChangeId &&
                        !txProposeGroupId &&
                        step.offset === 0
                      ) {
                        const leaf = getNodeAtDoc(
                          tx.getValue(),
                          step.path,
                          step.root
                        );
                        if (
                          leaf &&
                          isTextNode(leaf) &&
                          leaf.text === step.removed &&
                          getSingleInlineAuthor(leaf, 'insert') ===
                            currentAuthorId()
                        ) {
                          txSharedChangeId = getMarkChangeId(
                            getAuthoredEntries(leaf)[0]
                          );
                        }
                      }
                      applyInlineDelete(
                        step.path,
                        step.offset,
                        step.removed.length,
                        step.root,
                        false
                      );
                    } else {
                      recordTextDelete(
                        step.path,
                        step.offset,
                        step.removed.length,
                        step.root
                      );
                    }
                  }
                  if (step.insert.length > 0) {
                    if (inline) {
                      const target = resolvePostDeleteInsertPoint(
                        step.path,
                        step.offset,
                        step.root
                      );
                      applyInlineInsert(
                        target.path,
                        target.offset,
                        step.insert,
                        step.root,
                        true
                      );
                    } else {
                      recordTextInsert(
                        step.path,
                        step.offset,
                        step.insert,
                        step.root
                      );
                    }
                  }
                  return;
                }
                if (isLockPropOnlySetProps(step)) {
                  origPushStep(step);
                } else if (step.kind === 'setProps' && isInlineReviewMode()) {
                  applyInlineSetNodeProps(step.path, step.next, step.root);
                }
              });
            }
            const installInlineStructuralMethods = () => {
              overrideMethod('splitLeaf', (path, offset, root) => {
                if (txRefused) return;
                const docRoot = normalizeRoot(root);
                if (isTargetLocked(path, docRoot)) return;
                const leaf = getNodeAtDoc(tx.getValue(), path, docRoot);
                if (isPaste && leaf && isTextNode(leaf) && isStruckNode(leaf)) {
                  suppressedSplitForPaste = {
                    leafIdx: path.at(-1) ?? 0,
                    parentPath: path.slice(0, -1),
                  };
                  return;
                }
                allowInternalInlineAuthored = true;
                origSplitLeaf(path, offset, docRoot);
              });
              overrideMethod(
                'insertNodes',
                (parentPath, index, nodes, root) => {
                  applyInlineInsertNodes(parentPath, index, nodes, root);
                }
              );
              overrideMethod(
                'removeNodes',
                (parentPath, index, count, root) => {
                  applyInlineRemoveNodes(parentPath, index, count, root);
                }
              );
              overrideMethod('splitNode', (path, position, props, root) => {
                applyInlineSplit(path, position, props, root);
              });
              overrideMethod('joinNodes', (path, root) => {
                if (txSelectAllConsumed) return;
                applyInlineJoin(path, root);
              });
              overrideMethod('setNodeProps', (path, props, root) => {
                applyInlineSetNodeProps(path, props, root);
              });
              overrideMethod('setLeafMarks', (path, marks, root) => {
                applyInlineSetLeafMarks(path, marks, root);
              });
              overrideMethod('setStoredMarks', (marks) => {
                applySanitizedSetStoredMarks(marks);
              });
              overrideMethod('moveNode', applyInlineMoveNode);
              if (origNodes && typeof origNodes === 'object') {
                overrideMethod('nodes', {
                  ...origNodes,
                  replaceChildren: (nodes, opts) => {
                    const table = Array.isArray(opts?.at)
                      ? getNodeAtDoc(tx.getValue(), opts.at, opts.root)
                      : null;
                    if (isTableElement(table)) {
                      const pending = getTableGridPending(
                        table,
                        getTxIgnoreGridIds()
                      );
                      if (
                        pending.hasPendingRow ||
                        pending.hasPendingColumn ||
                        pending.hasPendingColumnWidths ||
                        pending.hasPendingSpan
                      ) {
                        emitGridRefusal(GRID_PENDING_MESSAGE);
                        return;
                      }
                      const count = opts?.count ?? table.children.length;
                      const width = Math.max(
                        ...table.children.map((row) =>
                          isTableRowElement(row) ? row.children.length : 0
                        )
                      );
                      if (
                        nodes.length !== count ||
                        nodes.some(
                          (row) =>
                            isTableRowElement(row) &&
                            row.children.length > width
                        )
                      ) {
                        emitGridRefusal(GRID_UNSUPPORTED_MESSAGE);
                        return;
                      }
                    }
                    origNodes.replaceChildren(nodes, opts);
                  },
                  move: (opts?: {
                    readonly at?: Path;
                    readonly fromRoot?: string;
                    readonly root?: string;
                    readonly to?: Path;
                    readonly toRoot?: string;
                  }) => {
                    if (opts?.at) {
                      applyInlineMoveNode(
                        opts.at,
                        opts.to ?? [],
                        opts.fromRoot ?? opts.root,
                        opts.toRoot ?? opts.root
                      );
                    }
                  },
                  unwrap: (opts?: {
                    readonly at?: unknown;
                    readonly match?: (node: Descendant, path: Path) => boolean;
                    readonly root?: string;
                    readonly split?: boolean;
                    readonly type?: string;
                  }) => applyInlineUnwrap(opts),
                  wrap: (
                    wrapper: ElementNode,
                    opts?: {
                      readonly at?: unknown;
                      readonly match?: (
                        node: Descendant,
                        path: Path
                      ) => boolean;
                      readonly replace?: boolean;
                      readonly root?: string;
                      readonly split?: boolean;
                    }
                  ) => applyInlineWrap(wrapper, opts),
                });
              }
              if (origBreak && typeof origBreak === 'object') {
                overrideMethod('break', {
                  ...origBreak,
                  insert: (opts?: {
                    readonly at?: unknown;
                    readonly root?: string;
                  }) => {
                    if (txRefused) return;
                    const curSel = tx.selection();
                    const selRoot = normalizeRoot(
                      opts?.root ??
                        (curSel &&
                        'root' in curSel &&
                        typeof curSel.root === 'string'
                          ? curSel.root
                          : undefined)
                    );
                    const curDoc = tx.getValue();
                    const targetPath = Array.isArray(opts?.at)
                      ? (opts.at as Path)
                      : curSel?.kind === 'text'
                        ? curSel.anchor.path
                        : null;
                    if (targetPath) {
                      if (checkInsideStruckTable(curDoc, targetPath, selRoot)) {
                        return;
                      }
                      const blockPath = findBlockAncestorPath(
                        curDoc,
                        targetPath,
                        selRoot
                      );
                      const blockNode = getNodeAtDoc(
                        curDoc,
                        blockPath,
                        selRoot
                      );
                      if (
                        blockNode &&
                        isElementNode(blockNode) &&
                        isStruckNode(blockNode) &&
                        !hasAuthoredKind(blockNode, 'join')
                      ) {
                        applyStruckBlockEnter(blockPath, selRoot, true);
                        return;
                      }
                    }
                    if (
                      !opts?.at &&
                      tryConsumeInitialSelectAll(selRoot) &&
                      txSelectAllInsertPt
                    ) {
                      const first = getNodeAtDoc(curDoc, [0], selRoot);
                      if (
                        first &&
                        isElementNode(first) &&
                        first.type === 'paragraph'
                      ) {
                        const {
                          authored: _marks,
                          children: _children,
                          id: _id,
                          ...props
                        } = first;
                        origSetNodeProps(
                          txSelectAllInsertPt.path.slice(0, -1),
                          props,
                          selRoot
                        );
                      }
                      origSetSelection(
                        makeCollapsedTextSel(txSelectAllInsertPt, selRoot)
                      );
                      redirectedSelection = null;
                    }
                    (origBreak.insert as (o?: unknown) => void)(opts);
                  },
                });
              }
              for (const k of [
                'createRoot',
                'deleteRoot',
                'setMeta',
              ] as const) {
                overrideMethod(k, noop as MutableTx[typeof k]);
              }
            };
            if (allowStructuralInline) {
              interceptionMode = 'full';
              installInlineStructuralMethods();
            } else {
              interceptionMode = 'text-only';
              if (isInlineReviewMode()) {
                installInlineStructuralMethods();
              } else {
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
              }
            }
          };

          const installEditingReviewInterception = () => {
            countWork('command.baseline');
            if (origSlice) {
              overrideMethod('slice', {
                ...origSlice,
                delete: (opts) => {
                  if (
                    !opts?.at &&
                    txInitialSel?.kind === 'text' &&
                    tryConsumeInitialSelectAll(
                      normalizeRoot(txInitialSel.root),
                      true
                    )
                  ) {
                    return;
                  }
                  origSlice.delete(opts);
                },
              });
            }
            overrideMethod('setSelection', (sel) => {
              if (redirectedSelection !== null) {
                const nextSel = redirectedSelection;
                redirectedSelection = null;
                origSetSelection(nextSel);
                return;
              }
              origSetSelection(sel);
            });
            overrideMethod('setStoredMarks', (marks) => {
              applySanitizedSetStoredMarks(marks);
            });
            overrideMethod('insertText', (path, offset, text, root) => {
              if (typeof path === 'string') {
                origInsertText(path, offset, text, root);
                return;
              }
              const docRoot = normalizeRoot(root);
              const curDoc = tx.getValue();
              if (checkInsideStruckTable(curDoc, path, docRoot)) return;
              const blockPath = findBlockAncestorPath(curDoc, path, docRoot);
              const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
              const leaf = getNodeAtDoc(curDoc, path, docRoot);
              if (
                (curBlock &&
                  isElementNode(curBlock) &&
                  isStruckNode(curBlock) &&
                  !hasAuthoredKind(curBlock, 'join')) ||
                (leaf && isTextNode(leaf) && isStruckNode(leaf)) ||
                readActiveStoredMarks() !== null
              ) {
                applyInlineInsert(path, offset, text, docRoot, false);
                return;
              }
              origInsertText(path, offset, text, docRoot);
            });
            overrideMethod('deleteText', (path, offset, length, root) => {
              const docRoot = normalizeRoot(root);
              const curDoc = tx.getValue();
              if (checkInsideStruckTable(curDoc, path, docRoot)) return;
              const leaf = getNodeAtDoc(curDoc, path, docRoot);
              if (leaf && isTextNode(leaf) && isStruckNode(leaf)) {
                const parentPath = path.slice(0, -1);
                const leafIdx = path.at(-1) ?? 0;
                const preferForward = isForwardDeleteFromSelection(
                  path,
                  offset,
                  redirectedSelection ?? tx.selection()
                );
                if (length === 1) {
                  const liveNeighbor = findNearestLiveLeafInParent(
                    curDoc,
                    parentPath,
                    leafIdx,
                    preferForward ? 1 : -1,
                    docRoot
                  );
                  if (liveNeighbor) {
                    const targetOff = preferForward
                      ? 0
                      : liveNeighbor.leaf.text.length - 1;
                    origDeleteText(liveNeighbor.path, targetOff, 1, docRoot);
                    const pt: Point = {
                      offset: targetOff,
                      path: liveNeighbor.path,
                    };
                    redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                    return;
                  }
                }
                const pt: Point = preferForward
                  ? {
                      offset: Math.min(leaf.text.length, offset + length),
                      path,
                    }
                  : { offset: Math.max(0, offset), path };
                redirectedSelection = makeCollapsedTextSel(pt, docRoot);
                return;
              }
              origDeleteText(path, offset, length, docRoot);
              if (
                offset === 0 &&
                length > 0 &&
                isTextNode(leaf) &&
                length === leaf.text.length &&
                hasAuthoredKind(leaf, 'insert')
              ) {
                // A retained empty leaf must not attribute the next edit to
                // the proposal whose last character was just removed.
                const remaining = getAuthoredEntries(leaf).filter(
                  (entry) => entry.kind !== 'insert'
                );
                origSetLeafMarks(
                  path,
                  { authored: remaining.length ? remaining : undefined },
                  docRoot
                );
              }
            });
            overrideMethod('splitNode', (path, position, props, root) => {
              const docRoot = normalizeRoot(root);
              const curDoc = tx.getValue();
              if (checkInsideStruckTable(curDoc, path, docRoot)) return;
              const target = getNodeAtDoc(curDoc, path, docRoot);
              const blockPath =
                target && isTextNode(target) ? path.slice(0, -1) : path;
              const blockNode = getNodeAtDoc(curDoc, blockPath, docRoot);
              if (
                blockNode &&
                isElementNode(blockNode) &&
                isStruckNode(blockNode) &&
                !hasAuthoredKind(blockNode, 'join')
              ) {
                applyStruckBlockEnter(blockPath, docRoot, false);
                return;
              }
              if (
                isPaste &&
                target &&
                isTextNode(target) &&
                isStruckNode(target)
              ) {
                origSplitNode(
                  blockPath,
                  (path.at(-1) ?? 0) + 1,
                  props,
                  docRoot
                );
                return;
              }
              origSplitNode(path, position, props, docRoot);
            });
            overrideMethod('joinNodes', (path, root) => {
              const docRoot = normalizeRoot(root);
              const curDoc = tx.getValue();
              if (checkInsideStruckTable(curDoc, path, docRoot)) return;
              if (path.length > 0 && (path.at(-1) ?? 0) > 0) {
                const parentPath = path.slice(0, -1);
                const blockIdx = path.at(-1) ?? 1;
                const prevPath = [...parentPath, blockIdx - 1];
                const prevBlock = getNodeAtDoc(curDoc, prevPath, docRoot);
                const curBlock = getNodeAtDoc(curDoc, path, docRoot);
                const editJoinSiblings = getSiblingsAtParent(
                  curDoc,
                  parentPath,
                  docRoot
                );
                for (let scan = blockIdx - 1; scan >= 0; scan -= 1) {
                  const sib = editJoinSiblings[scan];
                  if (!isElementNode(sib)) break;
                  if (isTableElement(sib)) {
                    if (isStruckNode(sib)) {
                      emitGridRefusal(GRID_DELETED_MESSAGE);
                      return;
                    }
                    break;
                  }
                  if (!isStruckNode(sib)) break;
                }
                if (
                  prevBlock &&
                  isElementNode(prevBlock) &&
                  isStruckNode(prevBlock) &&
                  curBlock &&
                  isElementNode(curBlock)
                ) {
                  if (!hasAuthoredKind(curBlock, 'join')) {
                    origSetNodeProps(
                      path,
                      {
                        authored: [
                          ...getAuthoredEntries(curBlock),
                          makeInlineMark('join', undefined, undefined, {
                            key: mintBoundaryKey(),
                          }),
                        ],
                      },
                      docRoot
                    );
                  }
                  const livePrevBlock = findNearestLiveBlockBefore(
                    tx.getValue(),
                    path,
                    docRoot
                  );
                  const endPt = livePrevBlock
                    ? (findLastNonStruckTextPoint(
                        tx.getValue(),
                        livePrevBlock,
                        docRoot
                      ) ??
                      findLastTextPoint(tx.getValue(), livePrevBlock, docRoot))
                    : null;
                  if (endPt) {
                    redirectedSelection = makeCollapsedTextSel(endPt, docRoot);
                  }
                  return;
                }
                if (
                  curBlock &&
                  isElementNode(curBlock) &&
                  isStruckNode(curBlock)
                ) {
                  const liveNextPath = findNearestLiveBlockAfter(
                    curDoc,
                    prevPath,
                    docRoot
                  );
                  if (liveNextPath) {
                    const liveNext = getNodeAtDoc(
                      curDoc,
                      liveNextPath,
                      docRoot
                    );
                    if (liveNext && isElementNode(liveNext)) {
                      if (!hasAuthoredKind(liveNext, 'join')) {
                        origSetNodeProps(
                          liveNextPath,
                          {
                            authored: [
                              ...getAuthoredEntries(liveNext),
                              makeInlineMark('join', undefined, undefined, {
                                key: mintBoundaryKey(),
                              }),
                            ],
                          },
                          docRoot
                        );
                      }
                      const firstPt = findFirstTextPoint(
                        tx.getValue(),
                        liveNextPath,
                        docRoot
                      );
                      if (firstPt) {
                        redirectedSelection = makeCollapsedTextSel(
                          firstPt,
                          docRoot
                        );
                      }
                    }
                  }
                  return;
                }
              }
              origJoinNodes(path, docRoot);
            });
            overrideMethod('pushStep', (step) => {
              if (step.kind === 'setSelection') {
                if (redirectedSelection !== null) {
                  const nextSel = redirectedSelection;
                  redirectedSelection = null;
                  origSetSelection(nextSel);
                  return;
                }
                origPushStep(step);
                return;
              }
              if (
                step.kind === 'spliceText' &&
                step.insert.length > 0 &&
                step.removed.length === 0
              ) {
                const docRoot = normalizeRoot(step.root);
                const curDoc = tx.getValue();
                if (checkInsideStruckTable(curDoc, step.path, docRoot)) return;
                const blockPath = findBlockAncestorPath(
                  curDoc,
                  step.path,
                  docRoot
                );
                const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
                const leaf = getNodeAtDoc(curDoc, step.path, docRoot);
                if (
                  (curBlock &&
                    isElementNode(curBlock) &&
                    isStruckNode(curBlock) &&
                    !hasAuthoredKind(curBlock, 'join')) ||
                  (leaf && isTextNode(leaf) && isStruckNode(leaf))
                ) {
                  applyInlineInsert(
                    step.path,
                    step.offset,
                    step.insert,
                    docRoot,
                    false
                  );
                  return;
                }
              }
              origPushStep(step);
            });
            if (origBreak && typeof origBreak === 'object') {
              overrideMethod('break', {
                ...origBreak,
                insert: (opts?: {
                  readonly at?: unknown;
                  readonly root?: string;
                }) => {
                  const curSel = tx.selection();
                  const selRoot = normalizeRoot(
                    opts?.root ??
                      (curSel &&
                      'root' in curSel &&
                      typeof curSel.root === 'string'
                        ? curSel.root
                        : undefined)
                  );
                  const curDoc = tx.getValue();
                  const targetPath = Array.isArray(opts?.at)
                    ? (opts.at as Path)
                    : curSel?.kind === 'text'
                      ? curSel.anchor.path
                      : null;
                  if (targetPath) {
                    if (checkInsideStruckTable(curDoc, targetPath, selRoot)) {
                      return;
                    }
                    const blockPath = findBlockAncestorPath(
                      curDoc,
                      targetPath,
                      selRoot
                    );
                    const blockNode = getNodeAtDoc(curDoc, blockPath, selRoot);
                    if (
                      blockNode &&
                      isElementNode(blockNode) &&
                      isStruckNode(blockNode) &&
                      !hasAuthoredKind(blockNode, 'join')
                    ) {
                      applyStruckBlockEnter(blockPath, selRoot, false);
                      return;
                    }
                  }
                  (origBreak.insert as (o?: unknown) => void)(opts);
                },
              });
            }
            if (origText && typeof origText === 'object') {
              overrideMethod('text', {
                ...origText,
                deleteBackward: (opts?: {
                  readonly distance?: number;
                  readonly root?: string;
                  readonly unit?: 'character' | 'line' | 'word';
                }) => {
                  const curSel = tx.selection();
                  if (curSel?.kind === 'text') {
                    const selRoot = normalizeRoot(opts?.root ?? curSel.root);
                    const isCollapsed =
                      pathEquals(curSel.anchor.path, curSel.focus.path) &&
                      curSel.anchor.offset === curSel.focus.offset;
                    if (isCollapsed) {
                      const curDoc = tx.getValue();
                      if (
                        checkInsideStruckTable(
                          curDoc,
                          curSel.anchor.path,
                          selRoot
                        )
                      ) {
                        return;
                      }
                      const leaf = getNodeAtDoc(
                        curDoc,
                        curSel.anchor.path,
                        selRoot
                      );
                      const parentPath = curSel.anchor.path.slice(0, -1);
                      const leafIdx = curSel.anchor.path.at(-1) ?? 0;
                      if (
                        backspaceAtReviewedBoundary(
                          curSel.anchor,
                          selRoot,
                          false,
                          opts
                        )
                      ) {
                        return;
                      }
                      // Inside a struck leaf or right after a struck leaf: remove nearest preceding live char.
                      const prevSib =
                        leafIdx > 0
                          ? getNodeAtDoc(
                              curDoc,
                              [...parentPath, leafIdx - 1],
                              selRoot
                            )
                          : undefined;
                      const insideStruckLeaf = Boolean(
                        leaf && isTextNode(leaf) && isStruckNode(leaf)
                      );
                      const atEdgeAfterStruck = Boolean(
                        curSel.anchor.offset === 0 &&
                        prevSib &&
                        isTextNode(prevSib) &&
                        isStruckNode(prevSib)
                      );
                      if (insideStruckLeaf || atEdgeAfterStruck) {
                        const livePrev = findNearestLiveLeafInParent(
                          curDoc,
                          parentPath,
                          leafIdx,
                          -1,
                          selRoot
                        );
                        if (livePrev) {
                          const delOff = livePrev.leaf.text.length - 1;
                          origDeleteText(livePrev.path, delOff, 1, selRoot);
                          const pt: Point = {
                            offset: delOff,
                            path: livePrev.path,
                          };
                          redirectedSelection = makeCollapsedTextSel(
                            pt,
                            selRoot
                          );
                          origSetSelection(redirectedSelection);
                          return;
                        }
                      }
                      // At start of block right after a struck block: record waiting join and jump caret before struck block.
                      if (curSel.anchor.offset === 0 && leafIdx === 0) {
                        const blockPath = findBlockAncestorPath(
                          curDoc,
                          curSel.anchor.path,
                          selRoot
                        );
                        const blockIdx = blockPath.at(-1) ?? 0;
                        if (blockPath.length > 0 && blockIdx > 0) {
                          const prevBlockPath = [
                            ...blockPath.slice(0, -1),
                            blockIdx - 1,
                          ];
                          const prevBlock = getNodeAtDoc(
                            curDoc,
                            prevBlockPath,
                            selRoot
                          );
                          if (
                            prevBlock &&
                            isElementNode(prevBlock) &&
                            isStruckNode(prevBlock)
                          ) {
                            const curBlock = getNodeAtDoc(
                              curDoc,
                              blockPath,
                              selRoot
                            );
                            if (curBlock && isElementNode(curBlock)) {
                              if (!hasAuthoredKind(curBlock, 'join')) {
                                origSetNodeProps(
                                  blockPath,
                                  {
                                    authored: [
                                      ...getAuthoredEntries(curBlock),
                                      makeInlineMark(
                                        'join',
                                        undefined,
                                        undefined,
                                        { key: mintBoundaryKey() }
                                      ),
                                    ],
                                  },
                                  selRoot
                                );
                              }
                              const livePrevBlock = findNearestLiveBlockBefore(
                                tx.getValue(),
                                blockPath,
                                selRoot
                              );
                              const endPt = livePrevBlock
                                ? (findLastNonStruckTextPoint(
                                    tx.getValue(),
                                    livePrevBlock,
                                    selRoot
                                  ) ??
                                  findLastTextPoint(
                                    tx.getValue(),
                                    livePrevBlock,
                                    selRoot
                                  ))
                                : null;
                              if (endPt) {
                                redirectedSelection = makeCollapsedTextSel(
                                  endPt,
                                  selRoot
                                );
                                origSetSelection(redirectedSelection);
                              }
                              return;
                            }
                          }
                        }
                      }
                    }
                  }
                  (origText.deleteBackward as (o?: unknown) => void)(opts);
                },
                deleteForward: (opts?: {
                  readonly distance?: number;
                  readonly root?: string;
                  readonly unit?: 'character' | 'line' | 'word';
                }) => {
                  const curSel = tx.selection();
                  if (curSel?.kind === 'text') {
                    const selRoot = normalizeRoot(opts?.root ?? curSel.root);
                    const isCollapsed =
                      pathEquals(curSel.anchor.path, curSel.focus.path) &&
                      curSel.anchor.offset === curSel.focus.offset;
                    if (isCollapsed) {
                      const curDoc = tx.getValue();
                      if (
                        checkInsideStruckTable(
                          curDoc,
                          curSel.anchor.path,
                          selRoot
                        )
                      ) {
                        return;
                      }
                      const leaf = getNodeAtDoc(
                        curDoc,
                        curSel.anchor.path,
                        selRoot
                      );
                      const parentPath = curSel.anchor.path.slice(0, -1);
                      const leafIdx = curSel.anchor.path.at(-1) ?? 0;
                      const parent = getNodeAtDoc(curDoc, parentPath, selRoot);
                      const nextSib =
                        parent &&
                        isElementNode(parent) &&
                        leafIdx + 1 < parent.children.length
                          ? parent.children[leafIdx + 1]
                          : undefined;
                      const insideStruckLeaf = Boolean(
                        leaf && isTextNode(leaf) && isStruckNode(leaf)
                      );
                      const atEdgeBeforeStruck = Boolean(
                        leaf &&
                        isTextNode(leaf) &&
                        curSel.anchor.offset >= leaf.text.length &&
                        nextSib &&
                        isTextNode(nextSib) &&
                        isStruckNode(nextSib)
                      );
                      if (insideStruckLeaf || atEdgeBeforeStruck) {
                        const liveNext = findNearestLiveLeafInParent(
                          curDoc,
                          parentPath,
                          leafIdx,
                          1,
                          selRoot
                        );
                        if (liveNext) {
                          origDeleteText(liveNext.path, 0, 1, selRoot);
                          const pt: Point = {
                            offset: curSel.anchor.offset,
                            path: curSel.anchor.path,
                          };
                          redirectedSelection = makeCollapsedTextSel(
                            atEdgeBeforeStruck
                              ? pt
                              : { offset: 0, path: liveNext.path },
                            selRoot
                          );
                          origSetSelection(redirectedSelection);
                          return;
                        }
                      }
                      // At end of block right before a struck block: record waiting join on next live block.
                      const isAtEndOfLeaf = Boolean(
                        leaf &&
                        isTextNode(leaf) &&
                        curSel.anchor.offset >= leaf.text.length
                      );
                      const isLastChild = Boolean(
                        parent &&
                        isElementNode(parent) &&
                        leafIdx === parent.children.length - 1
                      );
                      if (isAtEndOfLeaf && isLastChild) {
                        const blockPath = findBlockAncestorPath(
                          curDoc,
                          curSel.anchor.path,
                          selRoot
                        );
                        const blockParentPath = blockPath.slice(0, -1);
                        const blockIdx = blockPath.at(-1) ?? 0;
                        const siblings = getSiblingsAtParent(
                          curDoc,
                          blockParentPath,
                          selRoot
                        );
                        if (blockIdx + 1 < siblings.length) {
                          const nextBlock = siblings[blockIdx + 1];
                          if (
                            isElementNode(nextBlock) &&
                            isStruckNode(nextBlock)
                          ) {
                            const liveNextPath = findNearestLiveBlockAfter(
                              curDoc,
                              blockPath,
                              selRoot
                            );
                            if (liveNextPath) {
                              const liveNext = getNodeAtDoc(
                                curDoc,
                                liveNextPath,
                                selRoot
                              );
                              if (liveNext && isElementNode(liveNext)) {
                                if (!hasAuthoredKind(liveNext, 'join')) {
                                  origSetNodeProps(
                                    liveNextPath,
                                    {
                                      authored: [
                                        ...getAuthoredEntries(liveNext),
                                        makeInlineMark(
                                          'join',
                                          undefined,
                                          undefined,
                                          { key: mintBoundaryKey() }
                                        ),
                                      ],
                                    },
                                    selRoot
                                  );
                                }
                                const firstPt = findFirstTextPoint(
                                  tx.getValue(),
                                  liveNextPath,
                                  selRoot
                                );
                                if (firstPt) {
                                  redirectedSelection = makeCollapsedTextSel(
                                    firstPt,
                                    selRoot
                                  );
                                  origSetSelection(redirectedSelection);
                                }
                                return;
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                  (origText.deleteForward as (o?: unknown) => void)(opts);
                },
                insert: (
                  pathOrText: Path | string,
                  offsetOrOpts?:
                    | number
                    | {
                        readonly at?: unknown;
                        readonly root?: string;
                      },
                  text?: string,
                  root?: string
                ) => {
                  if (typeof pathOrText === 'string' && pathOrText.length > 0) {
                    const opts =
                      offsetOrOpts && typeof offsetOrOpts === 'object'
                        ? offsetOrOpts
                        : undefined;
                    const curSel = tx.selection();
                    if (!opts?.at && curSel?.kind === 'text') {
                      const selRoot = normalizeRoot(
                        typeof opts?.root === 'string' ? opts.root : curSel.root
                      );
                      const curDoc = tx.getValue();
                      if (
                        checkInsideStruckTable(
                          curDoc,
                          curSel.anchor.path,
                          selRoot
                        )
                      ) {
                        return;
                      }
                      const curBlockPath = findBlockAncestorPath(
                        curDoc,
                        curSel.anchor.path,
                        selRoot
                      );
                      const curBlock = getNodeAtDoc(
                        curDoc,
                        curBlockPath,
                        selRoot
                      );
                      const leaf = getNodeAtDoc(
                        curDoc,
                        curSel.anchor.path,
                        selRoot
                      );
                      const isCollapsed =
                        pathEquals(curSel.anchor.path, curSel.focus.path) &&
                        curSel.anchor.offset === curSel.focus.offset;
                      // Replacing a complete leaf must not inherit the adjacent deletion.
                      if (
                        !isCollapsed &&
                        leaf &&
                        isTextNode(leaf) &&
                        !isStruckNode(leaf) &&
                        pathEquals(curSel.anchor.path, curSel.focus.path) &&
                        Math.min(curSel.anchor.offset, curSel.focus.offset) ===
                          0 &&
                        Math.max(curSel.anchor.offset, curSel.focus.offset) ===
                          leaf.text.length &&
                        curBlock &&
                        isElementNode(curBlock) &&
                        !isStruckNode(curBlock) &&
                        isStruckNode(
                          curBlock.children[
                            (curSel.anchor.path.at(-1) ?? 0) + 1
                          ]
                        ) &&
                        readActiveStoredMarks() === null
                      ) {
                        const { path } = curSel.anchor;
                        origDeleteText(path, 0, leaf.text.length, selRoot);
                        origInsertText(path, 0, pathOrText, selRoot);
                        origSetSelection(
                          makeCollapsedTextSel(
                            { path, offset: pathOrText.length },
                            selRoot
                          )
                        );
                        return;
                      }
                      if (
                        isCollapsed &&
                        ((curBlock &&
                          isElementNode(curBlock) &&
                          isStruckNode(curBlock) &&
                          !hasAuthoredKind(curBlock, 'join')) ||
                          (leaf && isTextNode(leaf) && isStruckNode(leaf)))
                      ) {
                        const pt = applyInlineInsert(
                          curSel.anchor.path,
                          curSel.anchor.offset,
                          pathOrText,
                          selRoot,
                          false
                        );
                        if (pt) {
                          origSetSelection(makeCollapsedTextSel(pt, selRoot));
                        }
                        return;
                      }
                    }
                    if (!opts?.at && (!curSel || curSel.kind !== 'text')) {
                      const selRoot =
                        typeof opts?.root === 'string'
                          ? opts.root
                          : curSel &&
                              'root' in curSel &&
                              typeof curSel.root === 'string'
                            ? curSel.root
                            : undefined;
                      const docRoot = normalizeRoot(selRoot);
                      const curVal = tx.getValue();
                      const rootNodes =
                        docRoot &&
                        curVal.roots &&
                        Object.hasOwn(curVal.roots, docRoot)
                          ? curVal.roots[docRoot]
                          : curVal.children;
                      if (
                        rootNodes.every(
                          (n) =>
                            isVoidElementLike(getHostEditor(), n) ||
                            isStruckNode(n)
                        )
                      ) {
                        origInsertNodes(
                          [],
                          0,
                          [
                            {
                              children: [{ text: pathOrText }],
                              type: 'paragraph',
                            },
                          ],
                          docRoot
                        );
                        tx.setSelection(
                          makeCollapsedTextSel(
                            { offset: pathOrText.length, path: [0, 0] },
                            docRoot
                          )
                        );
                        return;
                      }
                    }
                  }
                  (origText.insert as (...a: unknown[]) => unknown)(
                    pathOrText,
                    offsetOrOpts,
                    text,
                    root
                  );
                },
              });
            }
            overrideMethod('splitLeaf', (path, offset, root) => {
              if (isPaste) {
                const leaf = getNodeAtDoc(
                  tx.getValue(),
                  path,
                  normalizeRoot(root)
                );
                if (leaf && isTextNode(leaf) && isStruckNode(leaf)) {
                  suppressedSplitForPaste = {
                    leafIdx: path.at(-1) ?? 0,
                    parentPath: path.slice(0, -1),
                  };
                  return;
                }
              }
              origSplitLeaf(path, offset, root);
            });
            overrideMethod('insertNodes', (parentPath, index, nodes, root) => {
              const docRoot = normalizeRoot(root);
              let targetIdx = index;
              if (
                suppressedSplitForPaste &&
                pathEquals(suppressedSplitForPaste.parentPath, parentPath)
              ) {
                targetIdx = suppressedSplitForPaste.leafIdx + 1;
                suppressedSplitForPaste = null;
              }
              const cleaned = isPaste
                ? nodes.map((n) => stripReviewMarksFromNode(n))
                : nodes;
              origInsertNodes(parentPath, targetIdx, cleaned, docRoot);
              if (isPaste && cleaned.length === 1 && isTextNode(cleaned[0])) {
                const endPt: Point = {
                  offset: cleaned[0].text.length,
                  path: [...parentPath, targetIdx],
                };
                const mergedPt = mergeAdjacentEqualTextLeaves(
                  parentPath,
                  targetIdx,
                  docRoot,
                  endPt
                );
                if (mergedPt) {
                  redirectedSelection = makeCollapsedTextSel(mergedPt, docRoot);
                }
              }
            });
            overrideMethod('removeNodes', (parentPath, index, count, root) => {
              if (txRefused) return;
              const docRoot = normalizeRoot(root);
              const curDoc = tx.getValue();
              if (
                parentPath.length > 0 &&
                checkInsideStruckTable(curDoc, parentPath, docRoot)
              ) {
                return;
              }
              for (let offset = 0; offset < count; offset += 1) {
                if (
                  checkInsideStruckTable(
                    curDoc,
                    [...parentPath, index + offset],
                    docRoot
                  )
                ) {
                  return;
                }
              }
              origRemoveNodes(parentPath, index, count, docRoot);
            });
          };

          const activatePropose = (opts?: AuthoredProposeOptions): string => {
            const explicit =
              typeof opts?.changeId === 'string' && opts.changeId.length > 0
                ? opts.changeId
                : typeof opts?.id === 'string' && opts.id.length > 0
                  ? opts.id
                  : undefined;
            const rawOptsRec = opts as
              | Readonly<Record<string, unknown>>
              | undefined;
            const proposeOpts = {
              ...rawOptsRec,
              authorId:
                typeof rawOptsRec?.authorId === 'string' &&
                rawOptsRec.authorId.length > 0
                  ? rawOptsRec.authorId
                  : resolveAuthorId(),
            };
            const resolvedId =
              explicit ??
              (origAuthoredPropose && !options.createChangeId
                ? String(origAuthoredPropose(proposeOpts))
                : makeSugId(proposeOpts.authorId));
            if (origAuthoredPropose && (explicit || options.createChangeId)) {
              origAuthoredPropose({
                ...proposeOpts,
                id: resolvedId,
              });
            }
            txProposeActive = true;
            txProposeGroupId = resolvedId;
            txProposeData =
              opts?.data && isPlainRecord(opts.data) ? opts.data : undefined;
            if (interceptionMode !== 'full') {
              installSuggestInterception(true);
            }
            return resolvedId;
          };

          const prevActiveTx = activeTx;
          activeTx = { pushStep: origPushStep, tx: rawTx };
          const prevRawTxRestorer = activeRawTxRestorer;
          activeRawTxRestorer = () => {
            const snapshot = new Map<keyof MutableTx, unknown>();
            for (const [key, orig] of savedEntries) {
              snapshot.set(key, tx[key]);
              (tx as unknown as Record<string, unknown>)[key] = orig;
            }
            return () => {
              for (const [key, fn] of snapshot) {
                (tx as unknown as Record<string, unknown>)[key] = fn;
              }
            };
          };
          const prevActivator = activeTxProposeActivator;
          activeTxProposeActivator = activatePropose;
          const prevAuthoredObj = tx.authored;
          if (tx.authored && typeof tx.authored === 'object') {
            tx.authored = {
              ...tx.authored,
              decide: (
                id: string | AuthoredDecision,
                action?: 'accept' | 'reject'
              ): AuthoredResult | undefined => {
                const editor = getHostEditor();
                if (!editor) return { ids: [], status: 'invalid' };
                if (typeof id === 'object') {
                  return editor.plugin(AuthoredPlugin).commands.decide(id);
                }
                if (action !== 'accept' && action !== 'reject') {
                  return { ids: [], status: 'invalid' };
                }
                const plugin = editor.plugin(AuthoredPlugin);
                const change = plugin.api.change(id);
                if (!change) return { ids: [], status: 'unchanged' };
                const result = plugin.commands.decide({
                  action,
                  changes: [change],
                });
                if (result?.status !== 'applied') return result;
                const key = JSON.stringify([id, change.createdAt]);
                const events = tx.getValue().records?.['authored-events'];
                if (events?.[key]) return result;
                let clock = 1;
                for (const event of Object.values(events ?? {})) {
                  if (
                    typeof event.lamport === 'number' &&
                    Number.isSafeInteger(event.lamport)
                  ) {
                    clock = Math.max(clock, event.lamport + 1);
                  }
                }
                origSetRecord('authored-events', key, {
                  author: change.authorId,
                  clock,
                  id: key,
                  lamport: clock,
                  member: { at: change.createdAt, change: id },
                  scope: 'doc',
                  vv: { doc: clock },
                });
                return result;
              },
              propose: activatePropose,
            };
          }

          if (effectiveMode() === 'suggesting') {
            installSuggestInterception(false);
            try {
              next();
              if (redirectedSelection !== null) {
                const nextSel = redirectedSelection;
                redirectedSelection = null;
                origSetSelection(nextSel);
              }
            } finally {
              txCollaborationBypass = false;
              activeTx = prevActiveTx;
              activeRawTxRestorer = prevRawTxRestorer;
              activeTxProposeActivator = prevActivator;
              tx.authored = prevAuthoredObj;
              restoreSavedEntries();
            }
            return undefined;
          }

          const beforeValue = host.getValue();
          const hasBeforeSugs = hasAnyRecordSuggestions(beforeValue);
          if (sessionHasInlineAuthored === null) {
            sessionHasInlineAuthored = docHasAnyInlineAuthored(beforeValue);
          }
          if (sessionHasInlineAuthored || hasBeforeSugs) {
            installEditingReviewInterception();
          }
          const beforeSuggestions = hasBeforeSugs
            ? readSuggestionsFromValue(beforeValue)
            : [];
          try {
            next();
            if (redirectedSelection !== null) {
              const nextSel = redirectedSelection;
              redirectedSelection = null;
              origSetSelection(nextSel);
            }
          } finally {
            txCollaborationBypass = false;
            activeTx = prevActiveTx;
            activeRawTxRestorer = prevRawTxRestorer;
            activeTxProposeActivator = prevActivator;
            tx.authored = prevAuthoredObj;
            restoreSavedEntries();
          }
          if (allowInternalDecide) {
            for (const step of rawTx.steps) {
              remappedStepObjects.add(step);
            }
            return undefined;
          }
          if (txProposeActive || beforeSuggestions.length === 0) {
            return undefined;
          }
          const recordedSteps = rawTx.steps;
          if (!recordedSteps.some(stepAffectsPositions)) return undefined;

          const explicitlyTouched = new Set<string>();
          for (const step of recordedSteps) {
            if (step.kind === 'recordOp' && step.collection === 'suggestions') {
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
          return undefined;
        },
        onAbort: () => {
          __allowInternalSuggestRecord = false;
          allowInternalInlineAuthored = false;
          allowInternalDecide = false;
          txCollaborationBypass = false;
          txRefusedAbort = false;
          txCellSpanExpanded = false;
          txGridInsertedInTx = false;
        },
        onCommit: (commit) => {
          const wasCollaboration =
            txCollaborationBypass ||
            Boolean(commit.tags?.includes('collaboration'));
          __allowInternalSuggestRecord = false;
          allowInternalInlineAuthored = false;
          allowInternalDecide = false;
          txCollaborationBypass = false;
          txRefusedAbort = false;
          txCellSpanExpanded = false;
          txGridInsertedInTx = false;
          if (commit.sessionSwapped) {
            sessionHasInlineAuthored = null;
          } else if (sessionHasInlineAuthored === false) {
            if (commit.steps.some(stepIntroducesInlineAuthored)) {
              sessionHasInlineAuthored = true;
            }
          } else if (
            sessionHasInlineAuthored === true &&
            commit.steps.some(
              (s) =>
                s.kind === 'setProps' ||
                s.kind === 'setLeafMarks' ||
                s.kind === 'spliceChildren' ||
                s.kind === 'rootOp'
            )
          ) {
            sessionHasInlineAuthored = null;
          }
          const { origin } = commit.meta;
          if (
            wasCollaboration ||
            origin === 'history:undo' ||
            origin === 'history:redo'
          ) {
            const ed = getHostEditor();
            if (ed) AUTHORED_OUTCOMES.delete(resolveAuthoredOutcomeEditor(ed));
          }
          if (
            !wasCollaboration &&
            origin !== 'authored:rewind' &&
            origin !== 'history:undo' &&
            origin !== 'history:redo'
          ) {
            const decidedIds = new Set<string>();
            for (const step of commit.steps) {
              if (
                step.kind === 'recordOp' &&
                step.collection === 'authored-verdicts' &&
                step.next !== undefined
              ) {
                decidedIds.add(step.id);
                if (isPlainRecord(step.next)) {
                  if (typeof step.next.changeId === 'string') {
                    decidedIds.add(step.next.changeId);
                  }
                  if (typeof step.next.change === 'string') {
                    decidedIds.add(step.next.change);
                  }
                }
              }
            }
            if (decidedIds.size > 0) {
              const inverseSteps = invertSteps(commit.steps).filter(
                (s) => s.kind !== 'setSelection'
              );
              if (inverseSteps.length > 0) {
                const rewindStepSeq = nextRewindStepSeq;
                nextRewindStepSeq += 1;
                decisionRewindStack.push({
                  changeIds: decidedIds,
                  inverseSteps,
                  rewound: false,
                  stepId: `authored_decision_${rewindStepSeq}`,
                });
              }
            }
          }
          if (commit.steps.some((step) => remappedStepObjects.has(step))) {
            return;
          }
          if (
            origin === 'authored:remap' ||
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'authored:rewind' ||
            origin === 'read:invalidate' ||
            origin === 'history:undo' ||
            origin === 'history:redo' ||
            Boolean(commit.tags?.includes('collaboration-snapshot'))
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

interface AuthoredDocIndex {
  readonly maskedBlocks?: {
    readonly main: ReadonlySet<number>;
    readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
  };
  readonly rawDoc: DocumentValue;
  rawNodeLocations: WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  > | null;
  readonly readDoc: DocumentValue;
  readNodeLocations: WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  > | null;
  readonly reviewCache: WeakMap<object, AuthoredReview>;
  readonly suggestions: readonly SuggestionRecord[];
  suggestionsByPath: Map<string, SuggestionRecord[]> | null;
  readonly viewMode: 'accepted' | 'proposed' | 'raw';
}

interface AuthoredDocIndexCacheEntry {
  readonly index: AuthoredDocIndex;
  readonly preViewChildren: readonly Descendant[];
  readonly preViewRoots:
    | Readonly<Record<string, readonly Descendant[]>>
    | undefined;
  readonly readDoc: DocumentValue;
  readonly viewMode: 'accepted' | 'proposed' | 'raw';
}

const AUTHORED_DOC_INDEX_CACHE = new WeakMap<
  DocumentValue,
  AuthoredDocIndexCacheEntry[]
>();

function buildDocNodeLocationMap(
  doc: DocumentValue
): WeakMap<object, { readonly path: Path; readonly root?: string }> {
  const map = new WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  >();
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root?: string
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const cur = nodes[i];
      const path = [...prefix, i];
      if (!map.has(cur)) {
        map.set(cur, root === undefined ? { path } : { path, root });
      }
      if (isElementNode(cur) && cur.children.length > 0) {
        walk(cur.children, path, root);
      }
    }
  };
  walk(doc.children, []);
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      walk(doc.roots[rootKey], [], rootKey);
    }
  }
  return map;
}

function getOrBuildAuthoredDocIndex(
  rawDoc: DocumentValue,
  readDoc: DocumentValue,
  preView: {
    readonly children: readonly Descendant[];
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  },
  viewMode: 'accepted' | 'proposed' | 'raw'
): AuthoredDocIndex {
  let entries = AUTHORED_DOC_INDEX_CACHE.get(rawDoc);
  if (entries) {
    for (const entry of entries) {
      if (
        entry.readDoc === readDoc &&
        entry.preViewChildren === preView.children &&
        entry.preViewRoots === preView.roots &&
        entry.viewMode === viewMode
      ) {
        return entry.index;
      }
    }
  }
  const prep = prepareAuthoredProjection(
    rawDoc.children,
    rawDoc.roots,
    preView as ReadView
  );
  const maskedBlocks =
    prep.maskedMain.size > 0 || prep.maskedRoots.size > 0
      ? { main: prep.maskedMain, roots: prep.maskedRoots }
      : undefined;
  const suggestions = filterSuggestionsByPreView(
    rawDoc.children,
    rawDoc.roots,
    preView as ReadView
  );
  const index: AuthoredDocIndex = {
    ...(maskedBlocks ? { maskedBlocks } : {}),
    rawDoc,
    rawNodeLocations: null,
    readDoc,
    readNodeLocations: null,
    reviewCache: new WeakMap(),
    suggestions,
    suggestionsByPath: null,
    viewMode,
  };
  if (!entries) {
    entries = [];
    AUTHORED_DOC_INDEX_CACHE.set(rawDoc, entries);
  } else if (entries.length >= 4) {
    entries.shift();
  }
  entries.push({
    index,
    preViewChildren: preView.children,
    preViewRoots: preView.roots,
    readDoc,
    viewMode,
  });
  return index;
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
  },
  docIndex?: AuthoredDocIndex
): AuthoredReview {
  if (!isPlainRecord(rawNode)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      hidden: false,
      marks: Object.freeze([]),
    });
  }
  if (docIndex) {
    const cached = docIndex.reviewCache.get(rawNode);
    if (cached) return cached;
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

  const rawVerdicts = rawDoc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts && typeof rawVerdicts === 'object'
      ? (rawVerdicts as Readonly<Record<string, unknown>>)
      : undefined;

  if (Array.isArray(inspected.authored)) {
    for (const entry of inspected.authored) {
      if (!isPlainRecord(entry)) continue;
      if (verdicts) {
        const entryId = firstNonEmptyString(entry.change, entry.id);
        const entryGroupId =
          typeof entry.groupId === 'string' && entry.groupId.length > 0
            ? entry.groupId
            : undefined;
        if (
          (entryId && readVerdictOutcomeFromMap(verdicts, entryId) !== null) ||
          (entryGroupId &&
            readVerdictOutcomeFromMap(verdicts, entryGroupId) !== null)
        ) {
          continue;
        }
      }
      const { kind } = entry;
      if (
        kind !== 'insert' &&
        kind !== 'delete' &&
        kind !== 'format' &&
        kind !== 'update' &&
        kind !== 'unwrap' &&
        kind !== 'wrap' &&
        kind !== 'split' &&
        kind !== 'join'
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
      if (kind === 'update' || kind === 'format') {
        if (
          typeof entry.key === 'string' &&
          isSafeObjectKey(entry.key) &&
          entry.key !== 'children' &&
          entry.key !== 'text' &&
          !Object.hasOwn(accepted, entry.key)
        ) {
          if (Object.hasOwn(entry, 'before')) {
            accepted[entry.key] = cloneValue(entry.before);
          } else {
            accepted[entry.key] =
              isPlainRecord(entry.prev) && Object.hasOwn(entry.prev, entry.key)
                ? cloneValue(entry.prev[entry.key])
                : undefined;
          }
        }
        if (isPlainRecord(entry.prev)) {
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
      }
      const author =
        firstNonEmptyString(entry.author, entry.authorId) ?? 'local';
      const id = firstNonEmptyString(entry.change, entry.id);
      const entryCreatedAt =
        typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
          ? entry.createdAt
          : typeof entry.at === 'number' && Number.isFinite(entry.at)
            ? entry.at
            : undefined;
      pushMark({
        ...(typeof entry.at === 'number' ? { at: entry.at } : {}),
        author,
        authorId: typeof entry.authorId === 'string' ? entry.authorId : author,
        ...(id ? { change: id, id } : {}),
        ...(entryCreatedAt !== undefined ? { createdAt: entryCreatedAt } : {}),
        ...(typeof entry.groupId === 'string'
          ? { groupId: entry.groupId }
          : id
            ? { groupId: id }
            : {}),
        ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
        kind: kind as AuthoredMark['kind'],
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
        author: 'local',
        authorId: 'local',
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
      firstNonEmptyString(val.userId, val.authorId, val.author) ?? 'local';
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
      pushMark({ author: 'local', authorId: 'local', kind: 'insert' });
    }
  }

  let coversFullLeafDelete = false;
  if (suggestions.length > 0) {
    let loc: { readonly path: Path; readonly root?: string } | null = null;
    if (docIndex) {
      docIndex.rawNodeLocations ??= buildDocNodeLocationMap(rawDoc);
      if (originNode !== rawNode) {
        loc = docIndex.rawNodeLocations.get(originNode) ?? null;
      }
      if (loc === null) {
        loc = docIndex.rawNodeLocations.get(rawNode) ?? null;
      }
      if (loc === null) {
        docIndex.readNodeLocations ??= buildDocNodeLocationMap(readDoc);
        loc = docIndex.readNodeLocations.get(rawNode) ?? null;
        if (loc === null && originNode !== rawNode) {
          loc = docIndex.readNodeLocations.get(originNode) ?? null;
        }
      }
    } else {
      loc =
        (originNode !== rawNode
          ? findNodeLocationInDoc(rawDoc, originNode)
          : null) ??
        findNodeLocationInDoc(rawDoc, rawNode) ??
        findNodeLocationInDoc(readDoc, rawNode) ??
        (originNode !== rawNode
          ? findNodeLocationInDoc(readDoc, originNode)
          : null);
    }
    if (loc) {
      const normLocRoot = normalizeRoot(loc.root);
      let matching: readonly SuggestionRecord[];
      if (docIndex) {
        if (!docIndex.suggestionsByPath) {
          const byPath = new Map<string, SuggestionRecord[]>();
          for (const s of suggestions) {
            const k = `${normalizeRoot(s.root) ?? ''}:${s.path.join(',')}`;
            let bucket = byPath.get(k);
            if (!bucket) {
              bucket = [];
              byPath.set(k, bucket);
            }
            bucket.push(s);
          }
          docIndex.suggestionsByPath = byPath;
        }
        matching =
          docIndex.suggestionsByPath.get(
            `${normLocRoot ?? ''}:${loc.path.join(',')}`
          ) ?? [];
      } else {
        matching = suggestions.filter(
          (s) =>
            normalizeRoot(s.root) === normLocRoot &&
            pathEquals(s.path, loc.path)
        );
      }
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

  const result = Object.freeze({
    accepted: Object.freeze(accepted),
    hidden,
    marks: Object.freeze(marks),
  });
  if (docIndex) {
    docIndex.reviewCache.set(rawNode, result);
  }
  return result;
}

interface CollectedInlineAuthoredEntry {
  readonly afterProps?: Readonly<Record<string, unknown>>;
  readonly authorId: string;
  readonly beforeProps?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly groupId: string;
  readonly id: string;
  readonly kind:
    | 'delete'
    | 'end'
    | 'format'
    | 'insert'
    | 'join'
    | 'reserve'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap';
  readonly move?: string;
  readonly node?: Descendant;
  readonly nodeType?: string;
  readonly path: Path;
  readonly root?: string;
  readonly text?: string;
}

function collectInlineAuthoredEntries(
  nodes: readonly Descendant[],
  root?: string,
  prefix: readonly number[] = [],
  out: CollectedInlineAuthoredEntry[] = [],
  verdicts?: Readonly<Record<string, unknown>>
): CollectedInlineAuthoredEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];
    const rawAuthored = (node as Record<string, unknown>).authored;
    if (Array.isArray(rawAuthored)) {
      for (let j = 0; j < rawAuthored.length; j += 1) {
        const entry = rawAuthored[j];
        if (!isPlainRecord(entry)) continue;
        if (verdicts) {
          const rawId =
            typeof entry.change === 'string' && entry.change.length > 0
              ? entry.change
              : typeof entry.id === 'string' && entry.id.length > 0
                ? entry.id
                : undefined;
          const rawGroupId =
            typeof entry.groupId === 'string' && entry.groupId.length > 0
              ? entry.groupId
              : undefined;
          if (
            (rawId && readVerdictOutcomeFromMap(verdicts, rawId) !== null) ||
            (rawGroupId &&
              readVerdictOutcomeFromMap(verdicts, rawGroupId) !== null)
          ) {
            continue;
          }
        }
        const { kind } = entry;
        if (
          kind !== 'insert' &&
          kind !== 'delete' &&
          kind !== 'format' &&
          kind !== 'update' &&
          kind !== 'split' &&
          kind !== 'join' &&
          kind !== 'wrap' &&
          kind !== 'unwrap'
        ) {
          continue;
        }
        const authorId =
          typeof entry.authorId === 'string' && entry.authorId.length > 0
            ? entry.authorId
            : typeof entry.author === 'string' && entry.author.length > 0
              ? entry.author
              : 'local';
        const id =
          typeof entry.change === 'string' && entry.change.length > 0
            ? entry.change
            : typeof entry.id === 'string' && entry.id.length > 0
              ? entry.id
              : `inline_${root ?? 'main'}_${path.join('_')}_${j}`;
        const groupId =
          typeof entry.groupId === 'string' && entry.groupId.length > 0
            ? entry.groupId
            : id;
        const createdAt =
          typeof entry.createdAt === 'number' &&
          Number.isFinite(entry.createdAt)
            ? entry.createdAt
            : typeof entry.at === 'number' && Number.isFinite(entry.at)
              ? entry.at
              : 0;
        let beforeProps: Record<string, unknown> | undefined;
        let afterProps: Record<string, unknown> | undefined;
        if (kind === 'format' || kind === 'update') {
          const nodeRec = node as Readonly<Record<string, unknown>>;
          const before: Record<string, unknown> = {};
          const after: Record<string, unknown> = {};
          if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
            const k = entry.key;
            before[k] = Object.hasOwn(entry, 'before')
              ? entry.before
              : isPlainRecord(entry.prev) && Object.hasOwn(entry.prev, k)
                ? entry.prev[k]
                : undefined;
            if (isPlainRecord(entry.write)) {
              after[k] =
                entry.write.kind === 'unset' ? undefined : entry.write.value;
            } else {
              after[k] = Object.hasOwn(nodeRec, k) ? nodeRec[k] : undefined;
            }
          } else if (isPlainRecord(entry.prev)) {
            for (const k of Object.keys(entry.prev)) {
              if (
                !isSafeObjectKey(k) ||
                k === 'authored' ||
                k === 'children' ||
                k === 'text'
              ) {
                continue;
              }
              before[k] = entry.prev[k];
              after[k] = Object.hasOwn(nodeRec, k) ? nodeRec[k] : undefined;
            }
          }
          if (Object.keys(before).length > 0 || Object.keys(after).length > 0) {
            beforeProps = before;
            afterProps = after;
          }
        }
        out.push({
          ...(afterProps ? { afterProps } : {}),
          authorId,
          ...(beforeProps ? { beforeProps } : {}),
          createdAt,
          ...(isPlainRecord(entry.data) ? { data: entry.data } : {}),
          groupId,
          id,
          kind,
          ...(typeof entry.move === 'string' && entry.move.length > 0
            ? { move: entry.move }
            : {}),
          node,
          ...(isElementNode(node) ? { nodeType: node.type } : {}),
          path,
          ...(root !== undefined ? { root } : {}),
          ...(isTextNode(node) ? { text: node.text } : {}),
        });
      }
    }
    if (isElementNode(node)) {
      collectInlineAuthoredEntries(node.children, root, path, out, verdicts);
    }
  }
  return out;
}

function collectAllInlineAuthored(
  doc: DocumentValue
): CollectedInlineAuthoredEntry[] {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts && typeof rawVerdicts === 'object'
      ? (rawVerdicts as Readonly<Record<string, unknown>>)
      : undefined;
  const out = collectInlineAuthoredEntries(
    doc.children,
    undefined,
    [],
    [],
    verdicts
  );
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      collectInlineAuthoredEntries(
        doc.roots[rootKey],
        rootKey,
        [],
        out,
        verdicts
      );
    }
  }
  return out;
}

function getBlockPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text;
  let out = '';
  for (const child of node.children) out += getBlockPlainText(child);
  return out;
}

function groupAllAuthoredItems(
  items: ReadonlyArray<{
    readonly authorId: string;
    readonly createdAt: number;
    readonly groupId?: string;
    readonly id: string;
  }>,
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
  for (const s of items) {
    const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
    const existing = buckets.get(groupId);
    if (existing) {
      existing.changeCount += 1;
      if (
        s.createdAt > 0 &&
        (existing.createdAt === 0 || s.createdAt < existing.createdAt)
      ) {
        existing.createdAt = s.createdAt;
      }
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

const EMPTY_PRE_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_PRE_RECORDS: ReadView['records'] = Object.freeze({});
const EMPTY_PRE_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});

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
      meta: lensDoc.meta ?? EMPTY_PRE_META,
      records: lensDoc.records ?? EMPTY_PRE_RECORDS,
      roots: lensDoc.roots ?? EMPTY_PRE_ROOTS,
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
    meta: rawDoc.meta ?? EMPTY_PRE_META,
    records: rawDoc.records ?? EMPTY_PRE_RECORDS,
    roots: rawDoc.roots ?? EMPTY_PRE_ROOTS,
    selection: rawSession.selection ?? null,
    storedMarks: rawSession.storedMarks ?? null,
  };
  return {
    preView: runNonAuthoredCapsAndViewLenses(editor, rawSession, rawView),
    rawDoc,
    rawSession,
  };
}

function readVisibleEditorSuggestionsFromPreView(
  preView: ReadView,
  rawDoc: DocumentValue
): SuggestionRecord[] {
  const sugs = readSuggestionsFromRecords(preView.records);
  if (sugs.length === 0) return sugs;
  if (
    preView.children === rawDoc.children &&
    (preView.roots === rawDoc.roots ||
      (rawDoc.roots === undefined && preView.roots === EMPTY_PRE_ROOTS))
  ) {
    return sugs;
  }
  return filterSuggestionsByPreView(rawDoc.children, rawDoc.roots, preView);
}

function readVisibleEditorSuggestions(editor: Editor): SuggestionRecord[] {
  const { preView, rawDoc } = readPreAuthoredView(editor);
  return readVisibleEditorSuggestionsFromPreView(preView, rawDoc);
}

const AUTHORED_OUTCOMES = new WeakMap<object, Map<string, AuthoredOutcome>>();

const PENDING_AUTHORED_VIEW = new WeakMap<Editor, AuthoredView>();
const PENDING_COMP_UNSUB = new WeakMap<Editor, () => void>();

function applyAuthoredViewImmediate(editor: Editor, next: AuthoredView): void {
  const isIntentView =
    !('preview' in next && next.preview !== undefined) &&
    'intent' in next &&
    next.intent !== undefined;
  const normalizedNext: AuthoredView = isIntentView
    ? { intent: next.intent }
    : next;
  const handledByView = setEditorViewAuthored(editor, normalizedNext);
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if ('preview' in normalizedNext && normalizedNext.preview !== undefined) {
    if (!handledByView) {
      port?.setViewMode(normalizedNext.preview);
    }
  } else if (isIntentView) {
    if (!handledByView) {
      port?.setViewMode('raw');
      port?.setMode(
        normalizedNext.intent === 'propose' ? 'suggesting' : 'editing'
      );
      port?.refreshRead?.();
    } else if (port && port.getViewMode() !== 'raw') {
      port.setViewMode('raw');
      port.refreshRead?.();
    }
  }
}

export { setEditorViewComposing } from '../view/editor-view';

function resolveAuthoredOutcomeEditor(editor: object): object {
  let current: object = editor;
  const seen = new Set<object>();
  while (!seen.has(current)) {
    seen.add(current);
    const parent = EDITOR_INTERNALS.get(current as Editor)?.parentEditor;
    if (!parent) break;
    current = parent;
  }
  return current;
}

function recordAuthoredOutcome(
  editor: object,
  id: string | undefined,
  outcome: AuthoredOutcome
): void {
  if (!id) return;
  const rootEditor = resolveAuthoredOutcomeEditor(editor);
  let map = AUTHORED_OUTCOMES.get(rootEditor);
  if (!map) {
    map = new Map();
    AUTHORED_OUTCOMES.set(rootEditor, map);
  }
  map.set(id, outcome);
}

/** Editor plugin enabling tracked authored changes and inline suggestion review. */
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
        ...(s.data ? { data: s.data } : {}),
        groupId,
        id: s.id,
        incarnations: [`at:${s.createdAt}`],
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
    const resolveNodeLeafRange = (
      node: Descendant | undefined,
      path: Path,
      root?: string
    ): Range => {
      const rootField = root !== undefined ? { root } : {};
      if (!node || isTextNode(node)) {
        return {
          anchor: { offset: 0, path, ...rootField },
          focus: {
            offset: node && isTextNode(node) ? node.text.length : 0,
            path,
            ...rootField,
          },
        };
      }
      let first: { readonly path: Path } | null = null;
      let last: { readonly offset: number; readonly path: Path } | null = null;
      const walkLeaves = (cur: Descendant, curPath: Path): void => {
        if (isTextNode(cur)) {
          if (!first) first = { path: curPath };
          last = { offset: cur.text.length, path: curPath };
          return;
        }
        for (let i = 0; i < cur.children.length; i += 1) {
          walkLeaves(cur.children[i], [...curPath, i]);
        }
      };
      walkLeaves(node, path);
      if (first && last) {
        return {
          anchor: {
            offset: 0,
            path: (first as { readonly path: Path }).path,
            ...rootField,
          },
          focus: {
            offset: (last as { readonly offset: number; readonly path: Path })
              .offset,
            path: (last as { readonly offset: number; readonly path: Path })
              .path,
            ...rootField,
          },
        };
      }
      return {
        anchor: { offset: 0, path, ...rootField },
        focus: { offset: 0, path, ...rootField },
      };
    };
    const inlineToAuthoredChange = (
      entry: CollectedInlineAuthoredEntry
    ): AuthoredChange => ({
      authorId: entry.authorId,
      createdAt: entry.createdAt,
      ...(entry.data ? { data: entry.data } : {}),
      groupId: entry.groupId,
      id: entry.id,
      incarnations: [`at:${entry.createdAt}`],
      kind: entry.move
        ? 'move'
        : entry.kind === 'update'
          ? 'format'
          : entry.kind === 'split' ||
              entry.kind === 'join' ||
              entry.kind === 'wrap' ||
              entry.kind === 'unwrap' ||
              entry.kind === 'end' ||
              entry.kind === 'reserve'
            ? 'structure'
            : entry.kind,
      path: entry.path,
      ranges: [resolveNodeLeafRange(entry.node, entry.path, entry.root)],
      revision: getSessionVersion(),
      ...(entry.text !== undefined ? { text: entry.text } : {}),
    });
    const assignLiveGroups = (
      items: readonly AuthoredChange[],
      docForLinks?: DocumentValue
    ): AuthoredChange[] => {
      if (items.length <= 1) return [...items];
      const getRoot = (c: AuthoredChange): string =>
        SelectionApi.root(c.ranges?.[0]) ?? 'main';
      const sorted = items
        .map((item, origIdx) => ({ item, origIdx, root: getRoot(item) }))
        .sort((a, b) => {
          if (a.root !== b.root) return a.root.localeCompare(b.root);
          const pa = a.item.path ?? [];
          const pb = b.item.path ?? [];
          const cmp = pathCompare(pa, pb);
          if (cmp !== 0) return cmp;
          const oa = a.item.ranges?.[0]?.anchor.offset ?? 0;
          const ob = b.item.ranges?.[0]?.anchor.offset ?? 0;
          if (oa !== ob) return oa - ob;
          if (a.item.createdAt !== b.item.createdAt) {
            return a.item.createdAt - b.item.createdAt;
          }
          return a.item.id.localeCompare(b.item.id);
        });

      const parent = sorted.map((_, i) => i);
      const find = (x: number): number => {
        let cur = x;
        while (parent[cur] !== cur) {
          parent[cur] = parent[parent[cur]];
          cur = parent[cur];
        }
        return cur;
      };
      const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const firstById = new Map<string, number>();
      const firstByExplicitGroup = new Map<string, number>();
      for (let i = 0; i < sorted.length; i += 1) {
        const { item } = sorted[i];
        const prevIdIdx = firstById.get(item.id);
        if (prevIdIdx !== undefined) union(prevIdIdx, i);
        else firstById.set(item.id, i);
        if (item.groupId && item.groupId !== item.id) {
          const prevGrpIdx = firstByExplicitGroup.get(item.groupId);
          if (prevGrpIdx !== undefined) union(prevGrpIdx, i);
          else firstByExplicitGroup.set(item.groupId, i);
        }
      }

      type DocUnitSpan = {
        readonly edgeFirstPath: Path;
        readonly edgeLastPath: Path;
        readonly first: number;
        readonly last: number;
      };
      const unitSpanByKey = new Map<string, DocUnitSpan>();
      if (docForLinks) {
        const indexDocUnits = (
          nodes: readonly Descendant[],
          rootKey: string
        ) => {
          let units = 0;
          const walk = (
            node: Descendant,
            path: Path
          ): {
            readonly edgeFirstPath: Path;
            readonly edgeLastPath: Path;
          } => {
            const start = units;
            let edgeFirstPath = path;
            let edgeLastPath = path;
            if (isTextNode(node)) {
              if (node.text.length > 0) units += 1;
            } else {
              let sawFirst = false;
              for (let ci = 0; ci < node.children.length; ci += 1) {
                const child = node.children[ci];
                if (!child) continue;
                const sub = walk(child, [...path, ci]);
                if (!sawFirst) {
                  ({ edgeFirstPath } = sub);
                  sawFirst = true;
                }
                ({ edgeLastPath } = sub);
              }
              if (units === start) units += 1;
            }
            unitSpanByKey.set(`${rootKey}:${path.join(',')}`, {
              edgeFirstPath,
              edgeLastPath,
              first: start,
              last: units - 1,
            });
            return { edgeFirstPath, edgeLastPath };
          };
          for (let bi = 0; bi < nodes.length; bi += 1) {
            const block = nodes[bi];
            if (block) walk(block, [bi]);
          }
        };
        indexDocUnits(docForLinks.children, 'main');
        if (docForLinks.roots) {
          for (const rk of Object.keys(docForLinks.roots)) {
            if (!isSafeObjectKey(rk) || !Object.hasOwn(docForLinks.roots, rk)) {
              continue;
            }
            const rNodes = docForLinks.roots[rk];
            if (Array.isArray(rNodes)) indexDocUnits(rNodes, rk);
          }
        }
      }

      const isNextSiblingPath = (a: Path, b: Path): boolean =>
        a.length === b.length &&
        a.length > 0 &&
        pathEquals(a.slice(0, -1), b.slice(0, -1)) &&
        (b.at(-1) ?? 0) === (a.at(-1) ?? 0) + 1;

      const pathsTouch = (
        a: Path | undefined,
        b: Path | undefined
      ): boolean => {
        if (!a || !b || a.length === 0 || b.length === 0) return false;
        if (pathEquals(a, b)) return true;
        if (pathIsAncestor(a, b) || pathIsAncestor(b, a)) return true;
        if (isNextSiblingPath(a, b)) return true;
        return false;
      };

      const isAtBlockEnd = (
        doc: DocumentValue,
        itemPath: Path,
        blockPath: Path,
        rootKey: string
      ): boolean => {
        if (!pathIsAncestor(blockPath, itemPath)) return false;
        const docRoot = rootKey === 'main' ? undefined : rootKey;
        const curParentPath = [...blockPath];
        for (
          let depth = blockPath.length;
          depth < itemPath.length;
          depth += 1
        ) {
          const parentNode = getNodeAtDoc(doc, curParentPath, docRoot);
          if (!parentNode || !isElementNode(parentNode)) return false;
          const childIdx = itemPath[depth] ?? 0;
          for (let j = childIdx + 1; j < parentNode.children.length; j += 1) {
            const sib = parentNode.children[j];
            if (isTextNode(sib) && sib.text.length === 0) continue;
            return false;
          }
          curParentPath.push(childIdx);
        }
        return true;
      };

      const entriesTouchInDoc = (
        prevEntry: (typeof sorted)[number],
        curEntry: (typeof sorted)[number]
      ): boolean => {
        const a = prevEntry.item.path;
        const b = curEntry.item.path;
        if (pathsTouch(a, b)) return true;
        if (!docForLinks || !a || !b || a.length === 0 || b.length === 0) {
          return false;
        }
        const docRoot = curEntry.root === 'main' ? undefined : curEntry.root;

        // When prev is inside an ancestor block that is the immediate previous
        // sibling of cur, touch if that ancestor itself carries a mark by the
        // same author or if cur starts a same-author split/join boundary.
        if (a.length > b.length) {
          const prevAncPath = a.slice(0, b.length);
          if (isNextSiblingPath(prevAncPath, b)) {
            const prevAnc = getNodeAtDoc(docForLinks, prevAncPath, docRoot);
            if (
              prevAnc &&
              getAuthoredEntries(prevAnc).some(
                (m) => getMarkAuthor(m) === prevEntry.item.authorId
              )
            ) {
              return true;
            }
            if (isAtBlockEnd(docForLinks, a, prevAncPath, prevEntry.root)) {
              const curBlock = getNodeAtDoc(docForLinks, b, docRoot);
              if (
                curBlock &&
                getAuthoredEntries(curBlock).some(
                  (m) =>
                    (m.kind === 'split' || m.kind === 'join') &&
                    getMarkAuthor(m) === curEntry.item.authorId
                )
              ) {
                return true;
              }
            }
          }
        }

        // Adjacent inline/text boundary within a shared ancestor block (e.g.
        // inside a <link> at [0, 1, 0] and right after it at [0, 2]).
        const lSpan = unitSpanByKey.get(`${prevEntry.root}:${a.join(',')}`);
        const rSpan = unitSpanByKey.get(`${curEntry.root}:${b.join(',')}`);
        if (lSpan && rSpan && rSpan.first === lSpan.last + 1) {
          const endParent = lSpan.edgeLastPath.slice(0, -1);
          const startParent = rSpan.edgeFirstPath.slice(0, -1);
          if (
            (startParent.length > 0 &&
              (pathEquals(startParent, lSpan.edgeLastPath) ||
                pathIsAncestor(startParent, lSpan.edgeLastPath))) ||
            (endParent.length > 0 &&
              (pathEquals(endParent, rSpan.edgeFirstPath) ||
                pathIsAncestor(endParent, rSpan.edgeFirstPath)))
          ) {
            return true;
          }
        }

        return false;
      };

      for (let i = 1; i < sorted.length; i += 1) {
        const cur = sorted[i];
        const curPath = cur.item.path;
        let j = i - 1;
        if (curPath) {
          while (j > 0) {
            const cand = sorted[j];
            if (
              cand.root !== cur.root ||
              cand.item.authorId === cur.item.authorId ||
              !cand.item.path ||
              !pathEquals(cand.item.path, curPath)
            ) {
              break;
            }
            j -= 1;
          }
        }
        const prev = sorted[j];
        if (
          prev.root === cur.root &&
          prev.item.authorId === cur.item.authorId &&
          entriesTouchInDoc(prev, cur)
        ) {
          union(j, i);
        }
      }

      const groupRep = new Map<
        number,
        { readonly createdAt: number; readonly id: string }
      >();
      for (let i = 0; i < sorted.length; i += 1) {
        const rootIdx = find(i);
        const { item } = sorted[i];
        const cur = groupRep.get(rootIdx);
        const candId = item.id;
        if (
          !cur ||
          item.createdAt < cur.createdAt ||
          (item.createdAt === cur.createdAt && candId < cur.id)
        ) {
          groupRep.set(rootIdx, { createdAt: item.createdAt, id: candId });
        }
      }

      const out = new Array<AuthoredChange>(items.length);
      for (let i = 0; i < sorted.length; i += 1) {
        const rep = groupRep.get(find(i));
        const { item, origIdx } = sorted[i];
        out[origIdx] =
          rep && rep.id !== item.groupId ? { ...item, groupId: rep.id } : item;
      }
      return out;
    };
    type AuthoredChangesCache = {
      changes: readonly AuthoredChange[];
      byIncarnation: Map<string, Map<string, AuthoredChange>>;
      groupByChangeId: Map<string, AuthoredChangeGroup> | null;
      groupById: Map<string, AuthoredChangeGroup> | null;
      groups: readonly AuthoredChangeGroup[] | null;
      preChildren: readonly Descendant[];
      preRecords: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
      preRoots: Readonly<Record<string, readonly Descendant[]>>;
      rawDoc: DocumentValue;
      sessionVersion: number;
      viewMode: 'accepted' | 'proposed' | 'raw';
    };
    let changesCache: AuthoredChangesCache | null = null;
    const getChangesCache = (): AuthoredChangesCache => {
      const { preView, rawDoc } = readPreAuthoredView(editor);
      const sessionVersion = getSessionVersion();
      const viewMode =
        getEditorViewAuthored(editor)?.preview ??
        getPort()?.getViewMode?.() ??
        'raw';
      if (
        changesCache !== null &&
        changesCache.rawDoc === rawDoc &&
        changesCache.sessionVersion === sessionVersion &&
        changesCache.viewMode === viewMode &&
        changesCache.preChildren === preView.children &&
        changesCache.preRoots === preView.roots &&
        changesCache.preRecords === preView.records
      ) {
        return changesCache;
      }
      const fromRecords = readVisibleEditorSuggestionsFromPreView(
        preView,
        rawDoc
      ).map(toAuthoredChange);
      const preDoc: DocumentValue = {
        children: preView.children,
        ...(Object.keys(preView.roots).length > 0
          ? { roots: preView.roots }
          : {}),
      };
      const inlineCollected = collectAllInlineAuthored(preDoc);
      const leafSpanByIdAndRoot = new Map<
        string,
        Map<string, { first: Range; last: Range }>
      >();
      const fallbackRangeByIdAndRoot = new Map<string, Map<string, Range>>();
      for (const entry of inlineCollected) {
        const r = resolveNodeLeafRange(entry.node, entry.path, entry.root);
        const rRoot = SelectionApi.root(r) ?? 'main';
        if (isTextNode(entry.node)) {
          let byRoot = leafSpanByIdAndRoot.get(entry.id);
          if (!byRoot) {
            byRoot = new Map();
            leafSpanByIdAndRoot.set(entry.id, byRoot);
          }
          const existing = byRoot.get(rRoot);
          if (!existing) {
            byRoot.set(rRoot, { first: r, last: r });
          } else {
            existing.last = r;
          }
        } else {
          let byRoot = fallbackRangeByIdAndRoot.get(entry.id);
          if (!byRoot) {
            byRoot = new Map();
            fallbackRangeByIdAndRoot.set(entry.id, byRoot);
          }
          if (!byRoot.has(rRoot)) {
            byRoot.set(rRoot, r);
          }
        }
      }
      const fromInlineRaw = inlineCollected.map(inlineToAuthoredChange);
      const groupedAll = assignLiveGroups(
        [...fromRecords, ...fromInlineRaw],
        preDoc
      );
      const byIncarnation = new Map<string, Map<string, AuthoredChange>>();
      for (const item of groupedAll) {
        const incarnations =
          byIncarnation.get(item.id) ?? new Map<string, AuthoredChange>();
        byIncarnation.set(item.id, incarnations);
        const key = item.incarnations[0];
        const previous = incarnations.get(key);
        incarnations.set(
          key,
          previous
            ? { ...previous, ranges: [...previous.ranges, ...item.ranges] }
            : item
        );
      }
      const seenIds = new Set<string>();
      const deduped: AuthoredChange[] = [];
      for (const change of groupedAll) {
        if (seenIds.has(change.id)) continue;
        const item = {
          ...change,
          incarnations: [...(byIncarnation.get(change.id)?.keys() ?? [])],
        };
        seenIds.add(item.id);
        const leafByRoot = leafSpanByIdAndRoot.get(item.id);
        const fallbackByRoot = fallbackRangeByIdAndRoot.get(item.id);
        if (leafByRoot || fallbackByRoot) {
          const allRootKeys = new Set<string>([
            ...(leafByRoot?.keys() ?? []),
            ...(fallbackByRoot?.keys() ?? []),
          ]);
          const mergedRanges: Range[] = [];
          for (const rk of allRootKeys) {
            const span = leafByRoot?.get(rk);
            if (span) {
              mergedRanges.push({
                anchor: span.first.anchor,
                focus: span.last.focus,
              });
            } else {
              const fb = fallbackByRoot?.get(rk);
              if (fb) mergedRanges.push(fb);
            }
          }
          deduped.push(
            mergedRanges.length > 0 ? { ...item, ranges: mergedRanges } : item
          );
        } else {
          deduped.push(item);
        }
      }
      changesCache = {
        byIncarnation,
        changes: deduped,
        groupByChangeId: null,
        groupById: null,
        groups: null,
        preChildren: preView.children,
        preRecords: preView.records,
        preRoots: preView.roots,
        rawDoc,
        sessionVersion,
        viewMode,
      };
      return changesCache;
    };
    const getGroupsCache = (): {
      readonly allGroups: readonly AuthoredChangeGroup[];
      readonly allItems: readonly AuthoredChange[];
      readonly groupByChangeId: ReadonlyMap<string, AuthoredChangeGroup>;
      readonly groupById: ReadonlyMap<string, AuthoredChangeGroup>;
    } => {
      const cache = getChangesCache();
      if (
        cache.groups === null ||
        cache.groupById === null ||
        cache.groupByChangeId === null
      ) {
        const allGroups = Object.freeze(
          groupAllAuthoredItems(cache.changes, cache.sessionVersion)
        );
        const groupById = new Map<string, AuthoredChangeGroup>();
        for (const g of allGroups) {
          groupById.set(g.id, g);
        }
        const groupByChangeId = new Map<string, AuthoredChangeGroup>();
        for (const c of cache.changes) {
          const targetGroupId = c.groupId || c.id;
          const grp = groupById.get(targetGroupId);
          if (!grp) continue;
          if (!groupByChangeId.has(c.id)) {
            groupByChangeId.set(c.id, grp);
          }
          if (c.groupId && !groupByChangeId.has(c.groupId)) {
            groupByChangeId.set(c.groupId, grp);
          }
        }
        cache.groups = allGroups;
        cache.groupById = groupById;
        cache.groupByChangeId = groupByChangeId;
      }
      return {
        allGroups: cache.groups,
        allItems: cache.changes,
        groupByChangeId: cache.groupByChangeId,
        groupById: cache.groupById,
      };
    };
    const listAllChanges = (): readonly AuthoredChange[] =>
      getChangesCache().changes;
    const compareDocPoints = (a: Point, b: Point): number => {
      const pc = pathCompare(a.path, b.path);
      return pc !== 0 ? pc : a.offset - b.offset;
    };
    const rangesTouch = (a: Range, b: Range): boolean => {
      const aRev = compareDocPoints(a.anchor, a.focus) > 0;
      const aStart = aRev ? a.focus : a.anchor;
      const aEnd = aRev ? a.anchor : a.focus;
      const bRev = compareDocPoints(b.anchor, b.focus) > 0;
      const bStart = bRev ? b.focus : b.anchor;
      const bEnd = bRev ? b.anchor : b.focus;
      const aCollapsed = compareDocPoints(aStart, aEnd) === 0;
      const bCollapsed = compareDocPoints(bStart, bEnd) === 0;
      if (!aCollapsed && !bCollapsed) {
        return (
          compareDocPoints(aStart, bEnd) < 0 &&
          compareDocPoints(bStart, aEnd) < 0
        );
      }
      return (
        compareDocPoints(aStart, bEnd) <= 0 &&
        compareDocPoints(bStart, aEnd) <= 0
      );
    };
    const filterChangesByLocation = (
      items: readonly AuthoredChange[],
      at: unknown
    ): readonly AuthoredChange[] => {
      if (at === undefined || items.length === 0) return items;
      const viewRoot = editor.read.view.root() ?? 'main';
      const children = editor.read.children();
      const rawDoc = getRawDocumentValue(editor);
      const rawChildren =
        viewRoot === 'main'
          ? rawDoc.children
          : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
            ? rawDoc.roots[viewRoot]
            : [];

      const pathMatchesPrefix = (
        candidate: readonly number[] | undefined,
        prefix: readonly number[]
      ): boolean => {
        if (!Array.isArray(candidate)) return false;
        if (prefix.length === 0) return true;
        return (
          (candidate.length >= prefix.length &&
            prefix.every((n, i) => candidate[i] === n)) ||
          (candidate.length > 0 &&
            candidate.length < prefix.length &&
            candidate.every((n, i) => prefix[i] === n))
        );
      };

      const matchByPrefix = (
        prefix: readonly number[],
        targetRoot: string
      ): readonly AuthoredChange[] =>
        items.filter((s) => {
          const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
          if (prefix.length === 0) return primaryRoot === targetRoot;
          if (primaryRoot === targetRoot && pathMatchesPrefix(s.path, prefix)) {
            return true;
          }
          return Boolean(
            s.ranges?.some((r) => {
              if ((SelectionApi.root(r) ?? 'main') !== targetRoot) return false;
              if (
                pathMatchesPrefix(r.anchor.path, prefix) ||
                pathMatchesPrefix(r.focus.path, prefix)
              ) {
                return true;
              }
              if (prefix.length === 1) {
                const lo = Math.min(
                  r.anchor.path[0] ?? 0,
                  r.focus.path[0] ?? 0
                );
                const hi = Math.max(
                  r.anchor.path[0] ?? 0,
                  r.focus.path[0] ?? 0
                );
                return prefix[0] >= lo && prefix[0] <= hi;
              }
              return false;
            })
          );
        });

      if (Array.isArray(at)) {
        const prefix = at as readonly number[];
        if (prefix.length === 0) return matchByPrefix([], viewRoot);
        const projBlock = children[prefix[0]];
        const rawIdx = projBlock
          ? resolveRawBlockIndex(projBlock, rawChildren)
          : prefix[0];
        return rawIdx >= 0
          ? matchByPrefix([rawIdx, ...prefix.slice(1)], viewRoot)
          : [];
      }

      if (typeof at === 'string' || typeof at === 'number') {
        const keyStr = String(at);
        const session = (EDITOR_INTERNALS.get(editor)?.getRawSession() ??
          editor.getSession()) as InternalSession | undefined;
        const matchesNodeKey = (node: Descendant): boolean => {
          if (!session) return false;
          const hasKey =
            typeof session.hasNodeKey === 'function'
              ? (target: object) => session.hasNodeKey(target)
              : () => true;
          if (hasKey(node) && String(session.getNodeKey(node)) === keyStr) {
            return true;
          }
          return (
            walkOriginChain(node, (cur) =>
              hasKey(cur) && String(session.getNodeKey(cur)) === keyStr
                ? true
                : undefined
            ) === true
          );
        };
        const findPath = (
          nodes: readonly Descendant[],
          pred: (node: ElementNode, idx: number, depth: number) => boolean,
          prefix: readonly number[] = []
        ): Path | null => {
          for (let idx = 0; idx < nodes.length; idx += 1) {
            const node = nodes[idx];
            if (!isElementNode(node)) continue;
            const p = [...prefix, idx];
            if (pred(node, idx, prefix.length)) return p;
            const nested = findPath(node.children, pred, p);
            if (nested) return nested;
          }
          return null;
        };
        const matched =
          findPath(children, (node) => matchesNodeKey(node)) ??
          findPath(
            children,
            (node, idx, depth) =>
              node.id === keyStr || (depth === 0 && `block-${idx}` === keyStr)
          ) ??
          editor.read.nodes.path(at as NodeKey);
        if (!matched || matched.length === 0) return [];
        const rawIdx = resolveRawBlockIndex(children[matched[0]], rawChildren);
        return rawIdx >= 0
          ? matchByPrefix([rawIdx, ...matched.slice(1)], viewRoot)
          : [];
      }

      if (at && typeof at === 'object') {
        const rec = at as Record<string, unknown>;
        if (rec.kind === 'node' && Array.isArray(rec.paths)) {
          const targetRoot =
            typeof rec.root === 'string' && rec.root.length > 0
              ? rec.root
              : viewRoot;
          const outIds = new Set<string>();
          for (const p of rec.paths as readonly Path[]) {
            if (!Array.isArray(p) || p.length === 0) continue;
            const projBlock = children[p[0]];
            const rawIdx = projBlock
              ? resolveRawBlockIndex(projBlock, rawChildren)
              : p[0];
            if (rawIdx < 0) continue;
            for (const hit of matchByPrefix(
              [rawIdx, ...p.slice(1)],
              targetRoot
            )) {
              outIds.add(hit.id);
            }
          }
          return items.filter((s) => outIds.has(s.id));
        }
        if (
          'anchor' in rec &&
          'focus' in rec &&
          rec.anchor &&
          rec.focus &&
          Array.isArray((rec.anchor as Point).path) &&
          Array.isArray((rec.focus as Point).path)
        ) {
          const targetRange = rec as unknown as Range;
          const targetRoot = SelectionApi.root(targetRange) ?? viewRoot;
          const mapProjPointToRaw = (pt: Point): Point => {
            if (pt.path.length === 0) return pt;
            const projBlock = children[pt.path[0]];
            const rawIdx = projBlock
              ? resolveRawBlockIndex(projBlock, rawChildren)
              : pt.path[0];
            return rawIdx >= 0 && rawIdx !== pt.path[0]
              ? { ...pt, path: [rawIdx, ...pt.path.slice(1)] }
              : pt;
          };
          const rawRange: Range = {
            anchor: mapProjPointToRaw(targetRange.anchor),
            focus: mapProjPointToRaw(targetRange.focus),
          };
          return items.filter((s) => {
            if (s.ranges && s.ranges.length > 0) {
              return s.ranges.some(
                (r) =>
                  (SelectionApi.root(r) ?? 'main') === targetRoot &&
                  rangesTouch(rawRange, r)
              );
            }
            const lo = Math.min(
              rawRange.anchor.path[0] ?? 0,
              rawRange.focus.path[0] ?? 0
            );
            const hi = Math.max(
              rawRange.anchor.path[0] ?? 0,
              rawRange.focus.path[0] ?? 0
            );
            return (
              Array.isArray(s.path) &&
              s.path.length > 0 &&
              s.path[0] >= lo &&
              s.path[0] <= hi
            );
          });
        }
        if ('path' in rec && Array.isArray(rec.path)) {
          const pt = rec as unknown as Point;
          const targetRoot =
            typeof pt.root === 'string' && pt.root.length > 0
              ? pt.root
              : viewRoot;
          if (typeof pt.offset === 'number') {
            return filterChangesByLocation(items, {
              anchor: pt,
              focus: pt,
              ...(targetRoot !== 'main' ? { root: targetRoot } : {}),
            });
          }
          const prefix = rec.path as readonly number[];
          if (prefix.length === 0) return matchByPrefix([], targetRoot);
          const projBlock = children[prefix[0]];
          const rawIdx = projBlock
            ? resolveRawBlockIndex(projBlock, rawChildren)
            : prefix[0];
          return rawIdx >= 0
            ? matchByPrefix([rawIdx, ...prefix.slice(1)], targetRoot)
            : [];
        }
      }
      return [];
    };
    const review = {
      acceptAll: () => {
        const port = getPort();
        if (!port) return;
        for (const item of readVisibleEditorSuggestions(editor)) {
          if (
            readVisibleEditorSuggestions(editor).some(
              (s) => s.id === item.id
            ) &&
            port.acceptSuggestion(item.id)
          ) {
            recordAuthoredOutcome(editor, item.id, 'accepted');
            recordAuthoredOutcome(editor, item.groupId, 'accepted');
          }
        }
      },
      acceptSuggestion: (id: string) => {
        const visible = readVisibleEditorSuggestions(editor);
        const match = visible.find((s) => s.id === id);
        if (!match) return false;
        const ok = getPort()?.acceptSuggestion(id) ?? false;
        if (ok) {
          recordAuthoredOutcome(editor, id, 'accepted');
          recordAuthoredOutcome(editor, match.groupId, 'accepted');
        }
        return ok;
      },
      canRewind: (target?: AuthoredRewindTarget): boolean => {
        if (editor.read.readOnly() || editor.read.view.isReadOnly()) {
          return false;
        }
        const historyEntry = editor.kit.pluginsByKey.get('history');
        if (historyEntry?.options.enabled === false) {
          return false;
        }
        return getPort()?.canRewind?.(target) ?? false;
      },
      rewind: (target?: AuthoredRewindTarget): AuthoredRewindResult => {
        if (editor.read.readOnly() || editor.read.view.isReadOnly()) {
          return Object.freeze({
            reason: 'read-only',
            status: 'blocked' as const,
          });
        }
        return (
          getPort()?.rewind?.(target) ??
          Object.freeze({ status: 'empty' as const })
        );
      },
      change: (id: string, incarnation?: string): AuthoredChange | null =>
        incarnation === undefined
          ? (listAllChanges().find((c) => c.id === id) ?? null)
          : (getChangesCache().byIncarnation.get(id)?.get(incarnation) ?? null),
      changes: (query?: AuthoredQuery): AuthoredPage => {
        let items = listAllChanges();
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
        if (query?.at !== undefined) {
          items = filterChangesByLocation(items, query.at);
        }
        const start =
          query?.cursor && /^\d+$/.test(query.cursor)
            ? Number.parseInt(query.cursor, 10)
            : 0;
        const limit =
          query?.limit !== undefined ? Math.max(0, query.limit) : undefined;
        const sliced =
          limit !== undefined
            ? items.slice(start, start + limit)
            : items.slice(start);
        const nextOffset = start + sliced.length;
        const cursor =
          limit !== undefined && nextOffset < items.length
            ? String(nextOffset)
            : null;
        return { cursor, items: sliced };
      },
      conflicts: (
        query?: Readonly<{ changeId?: string; groupId?: string }>
      ): readonly AuthoredConflict[] => {
        const list = readSuggestionsFromRecords(editor.read.records());
        const out: AuthoredConflict[] = [];
        const seenPairs = new Set<string>();
        const pushConflict = (
          aId: string,
          bId: string,
          aAuthor: string,
          bAuthor: string,
          kind: AuthoredConflict['kind'],
          propertyKey?: string
        ) => {
          const pairKey =
            aId < bId
              ? `${aId}::${bId}::${kind}::${propertyKey ?? ''}`
              : `${bId}::${aId}::${kind}::${propertyKey ?? ''}`;
          if (seenPairs.has(pairKey)) return;
          seenPairs.add(pairKey);
          out.push(
            Object.freeze({
              authorIds: [aAuthor, bAuthor] as const,
              changeIds: [aId, bId] as const,
              id: `conflict:${aId}:${bId}`,
              kind,
              ...(propertyKey !== undefined ? { propertyKey } : {}),
            })
          );
        };
        for (let i = 0; i < list.length; i += 1) {
          const a = list[i];
          const aEnd = a.offset + Math.max(1, a.text.length);
          for (let j = i + 1; j < list.length; j += 1) {
            const b = list[j];
            if (a.authorId === b.authorId) continue;
            if (a.root !== b.root || !pathEquals(a.path, b.path)) continue;
            const bEnd = b.offset + Math.max(1, b.text.length);
            if (a.offset < bEnd && b.offset < aEnd) {
              pushConflict(
                a.id,
                b.id,
                a.authorId,
                b.authorId,
                'content-overlap'
              );
            }
          }
        }
        const scanInlineConflicts = (nodes: readonly Descendant[]): void => {
          for (const node of nodes) {
            const entries = getAuthoredEntries(node);
            if (entries.length >= 2) {
              for (let i = 0; i < entries.length; i += 1) {
                const a = entries[i];
                const aId = getMarkChangeId(a);
                const aAuthor = getMarkAuthor(a);
                if (!aId || !aAuthor) continue;
                for (let j = i + 1; j < entries.length; j += 1) {
                  const b = entries[j];
                  const bId = getMarkChangeId(b);
                  const bAuthor = getMarkAuthor(b);
                  if (!bId || !bAuthor || aId === bId || aAuthor === bAuthor) {
                    continue;
                  }
                  if (
                    (a.kind === 'format' || a.kind === 'update') &&
                    (b.kind === 'format' || b.kind === 'update') &&
                    typeof a.key === 'string' &&
                    a.key === b.key
                  ) {
                    pushConflict(
                      aId,
                      bId,
                      aAuthor,
                      bAuthor,
                      'format-overlap',
                      a.key
                    );
                  } else if (a.kind === 'delete' && b.kind === 'delete') {
                    pushConflict(aId, bId, aAuthor, bAuthor, 'content-overlap');
                  }
                }
              }
            }
            if (isElementNode(node)) {
              scanInlineConflicts(node.children);
            }
          }
        };
        const rawDoc = getRawDocumentValue(editor);
        scanInlineConflicts(rawDoc.children);
        if (rawDoc.roots) {
          for (const rk of Object.keys(rawDoc.roots)) {
            if (isSafeObjectKey(rk) && Object.hasOwn(rawDoc.roots, rk)) {
              scanInlineConflicts(rawDoc.roots[rk] ?? []);
            }
          }
        }
        if (!query?.changeId && !query?.groupId) return out;
        const { groupByChangeId } = getGroupsCache();
        return out.filter((c) => {
          if (query.changeId && !c.changeIds.includes(query.changeId)) {
            return false;
          }
          if (query.groupId) {
            const matchesGroup = c.changeIds.some(
              (cid) =>
                cid === query.groupId ||
                groupByChangeId.get(cid)?.id === query.groupId
            );
            if (!matchesGroup) return false;
          }
          return true;
        });
      },
      getMode: () => getPort()?.getMode() ?? 'editing',
      getSuggestions: () => readVisibleEditorSuggestions(editor),
      getViewMode: () => getPort()?.getViewMode() ?? 'raw',
    };
    const inspectParts =
      (scope: 'change' | 'group') =>
      (limited: readonly AuthoredChange[]): AuthoredChangePart[] => {
        const { preView } = readPreAuthoredView(editor);
        const preDoc: DocumentValue = {
          children: preView.children,
          ...(Object.keys(preView.roots).length > 0
            ? { roots: preView.roots }
            : {}),
        };
        const limitedChangeIds = new Set(limited.map((c) => c.id));
        const allInlineEntries = collectAllInlineAuthored(preDoc).filter((e) =>
          limitedChangeIds.has(e.id)
        );
        const inlineByChangeId = new Map<
          string,
          CollectedInlineAuthoredEntry[]
        >();
        for (const entry of allInlineEntries) {
          const list = inlineByChangeId.get(entry.id);
          if (list) list.push(entry);
          else inlineByChangeId.set(entry.id, [entry]);
        }

        const unmarkedNode = (node: Descendant): Descendant => {
          if (isTextNode(node)) {
            const { authored: _a, ...rest } = node as TextNode & {
              authored?: unknown;
            };
            return rest;
          }
          const { authored: _a, ...rest } = node as ElementNode & {
            authored?: unknown;
          };
          return {
            ...rest,
            children: node.children.map(unmarkedNode),
          };
        };

        type LeafSpan = {
          readonly edgeFirstPath: Path;
          readonly edgeLastPath: Path;
          readonly first: number;
          readonly last: number;
        };
        const leafSpanByKey = new Map<string, LeafSpan>();
        const indexRootLeaves = (
          nodes: readonly Descendant[],
          root?: string
        ) => {
          let units = 0;
          const walk = (
            node: Descendant,
            path: Path
          ): {
            readonly edgeFirstPath: Path;
            readonly edgeLastPath: Path;
          } => {
            const start = units;
            let edgeFirstPath = path;
            let edgeLastPath = path;
            if (isTextNode(node)) {
              if (node.text.length > 0) units += 1;
            } else {
              let sawFirst = false;
              for (let i = 0; i < node.children.length; i += 1) {
                const child = node.children[i];
                if (!child) continue;
                const sub = walk(child, [...path, i]);
                if (!sawFirst) {
                  ({ edgeFirstPath } = sub);
                  sawFirst = true;
                }
                ({ edgeLastPath } = sub);
              }
              if (units === start) units += 1;
            }
            leafSpanByKey.set(`${root ?? ''}:${path.join(',')}`, {
              edgeFirstPath,
              edgeLastPath,
              first: start,
              last: units - 1,
            });
            return { edgeFirstPath, edgeLastPath };
          };
          for (let i = 0; i < nodes.length; i += 1) {
            const block = nodes[i];
            if (block) walk(block, [i]);
          }
        };
        indexRootLeaves(preDoc.children);
        if (preDoc.roots) {
          for (const rk of Object.keys(preDoc.roots)) {
            if (!isSafeObjectKey(rk) || !Object.hasOwn(preDoc.roots, rk)) {
              continue;
            }
            const rNodes = preDoc.roots[rk];
            if (Array.isArray(rNodes)) indexRootLeaves(rNodes, rk);
          }
        }

        const effectivePropDiff = (
          entry: CollectedInlineAuthoredEntry
        ): {
          readonly after: Record<string, unknown>;
          readonly before: Record<string, unknown>;
        } | null => {
          if (entry.kind !== 'format' && entry.kind !== 'update') return null;
          const keys = new Set<string>([
            ...Object.keys(entry.beforeProps ?? {}),
            ...Object.keys(entry.afterProps ?? {}),
          ]);
          const before: Record<string, unknown> = {};
          const after: Record<string, unknown> = {};
          let changed = false;
          for (const k of keys) {
            const bv = entry.beforeProps?.[k];
            const av = entry.afterProps?.[k];
            if (sameValue(bv, av)) continue;
            before[k] = bv;
            after[k] = av;
            changed = true;
          }
          return changed ? { after, before } : null;
        };

        const writesNothing = (
          entry: CollectedInlineAuthoredEntry
        ): boolean => {
          if (entry.kind !== 'format' && entry.kind !== 'update') return false;
          return effectivePropDiff(entry) === null;
        };

        const canonicalPropKey = (
          before: Readonly<Record<string, unknown>>,
          after: Readonly<Record<string, unknown>>
        ): string => {
          const keys = [
            ...new Set([...Object.keys(before), ...Object.keys(after)]),
          ].sort();
          return JSON.stringify(
            keys.map((k) => [k, before[k] ?? null, after[k] ?? null])
          );
        };

        const isNextSiblingPath = (left: Path, right: Path): boolean => {
          if (left.length !== right.length || left.length === 0) return false;
          for (let i = 0; i < left.length - 1; i += 1) {
            if (left[i] !== right[i]) return false;
          }
          return (left.at(-1) ?? -1) + 1 === (right.at(-1) ?? -1);
        };

        const spanOfCell = (raw: unknown): number =>
          typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;

        const isContiguousNums = (nums: readonly number[]): boolean => {
          if (nums.length === 0) return false;
          for (let i = 1; i < nums.length; i += 1) {
            if (nums[i] !== nums[i - 1] + 1) return false;
          }
          return true;
        };

        const isPureColumnSizesSplice = (
          before: unknown,
          after: unknown,
          action: 'delete' | 'insert',
          places: readonly number[]
        ): boolean => {
          const placeSet = new Set(places);
          const withoutPlaces = (list: readonly unknown[]) =>
            list.filter((_, idx) => !placeSet.has(idx));
          if (action === 'delete') {
            if (!Array.isArray(before)) return false;
            if (Array.isArray(after)) {
              return (
                before.length === after.length + places.length &&
                sameValue(withoutPlaces(before), after)
              );
            }
            return (
              after === undefined &&
              withoutPlaces(before).every((x) => x == null)
            );
          }
          if (!Array.isArray(after)) return false;
          if (Array.isArray(before)) {
            return (
              after.length === before.length + places.length &&
              sameValue(withoutPlaces(after), before)
            );
          }
          return (
            before === undefined && withoutPlaces(after).every((x) => x == null)
          );
        };

        const isPureColumnSizesMove = (
          before: unknown,
          after: unknown,
          fromIndex: number,
          toIndex: number,
          count: number
        ): boolean => {
          if (
            !Array.isArray(before) ||
            !Array.isArray(after) ||
            before.length !== after.length
          ) {
            return false;
          }
          const moved = before.slice(fromIndex, fromIndex + count);
          const remaining = [
            ...before.slice(0, fromIndex),
            ...before.slice(fromIndex + count),
          ];
          if (toIndex < 0 || toIndex > remaining.length) return false;
          const expected = [
            ...remaining.slice(0, toIndex),
            ...moved,
            ...remaining.slice(toIndex),
          ];
          return sameValue(expected, after);
        };

        const isValidColSize = (v: unknown): boolean =>
          v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);

        const isPureColumnSizesSplit = (
          before: unknown,
          after: unknown,
          extraColumns: number
        ): boolean => {
          if (!Array.isArray(after)) return false;
          if (before === undefined) {
            return (
              extraColumns > 0 &&
              after.length > extraColumns &&
              after.every(isValidColSize)
            );
          }
          if (!Array.isArray(before)) return false;
          if (after.length !== before.length + extraColumns) return false;
          for (let col = 0; col < before.length; col += 1) {
            let ok = true;
            for (let i = 0; i < col; i += 1) {
              if (
                !sameValue(before[i], after[i]) &&
                !(before[i] === null && isValidColSize(after[i]))
              ) {
                ok = false;
                break;
              }
            }
            if (!ok) continue;
            for (let i = col + 1; i < before.length; i += 1) {
              const target = after[i + extraColumns];
              if (
                !sameValue(before[i], target) &&
                !(before[i] === null && isValidColSize(target))
              ) {
                ok = false;
                break;
              }
            }
            if (ok) return true;
          }
          return false;
        };

        const rectangularWidthOf = (
          rows: readonly ElementNode[]
        ): number | null => {
          let width: number | null = null;
          const occupied = Array.from(
            { length: rows.length },
            () => new Set<number>()
          );
          for (let ri = 0; ri < rows.length; ri += 1) {
            let col = 0;
            const rowOcc = occupied[ri];
            for (const child of rows[ri].children) {
              if (!isElementNode(child) || !isTableCellElement(child)) continue;
              while (rowOcc.has(col)) col += 1;
              const cs = spanOfCell((child as Record<string, unknown>).colSpan);
              const rs = spanOfCell((child as Record<string, unknown>).rowSpan);
              if (ri + rs > rows.length) return null;
              for (let dr = 0; dr < rs; dr += 1) {
                for (let dc = 0; dc < cs; dc += 1) {
                  occupied[ri + dr].add(col + dc);
                }
              }
              col += cs;
            }
            while (rowOcc.has(col)) col += 1;
            if (width === null) width = col;
            else if (width !== col) return null;
          }
          return width;
        };

        const totalCellSpans = (rows: readonly ElementNode[]) => {
          let cells = 0;
          let spanned = 0;
          for (const r of rows) {
            for (const child of r.children) {
              if (!isElementNode(child) || !isTableCellElement(child)) continue;
              cells += 1;
              const cs = spanOfCell((child as Record<string, unknown>).colSpan);
              const rs = spanOfCell((child as Record<string, unknown>).rowSpan);
              if (cs > 1 || rs > 1) spanned += 1;
            }
          }
          return { cells, spanned };
        };

        type ClassifiedGridPart = {
          readonly memberPaths: readonly Path[];
          readonly part: Extract<AuthoredGroupPart, { kind: 'grid' }>;
          readonly root: string | undefined;
        };

        // The review tree contains both copies. Each settled tree contains only one.
        const moveIndices = (deleted: number[], inserted: number[]) => ({
          fromIndex:
            deleted[0] - (inserted[0] < deleted[0] ? inserted.length : 0),
          toIndex:
            inserted[0] - (deleted[0] < inserted[0] ? deleted.length : 0),
        });

        const classifyGridChange = (
          list: readonly CollectedInlineAuthoredEntry[]
        ): ClassifiedGridPart | null => {
          const active = list.filter((e) => !writesNothing(e));
          if (active.length === 0) return null;
          const { root } = active[0];
          if (!active.every((e) => e.root === root)) return null;

          const marksByPath = new Map<string, CollectedInlineAuthoredEntry[]>();
          for (const e of active) {
            const k = e.path.join(',');
            const bucket = marksByPath.get(k);
            if (bucket) bucket.push(e);
            else marksByPath.set(k, [e]);
          }
          const directContentMarkKindAt = (
            path: Path
          ): 'delete' | 'insert' | undefined => {
            const entries = marksByPath.get(path.join(','));
            if (!entries) return undefined;
            let found: 'delete' | 'insert' | undefined;
            for (const e of entries) {
              if (e.kind === 'insert' || e.kind === 'delete') {
                if (found && found !== e.kind) return undefined;
                found = e.kind;
              }
            }
            return found;
          };

          const firstPath = active[0].path;
          const grids: Array<{
            readonly node: ElementNode;
            readonly path: Path;
          }> = [];
          for (let depth = 1; depth <= firstPath.length; depth += 1) {
            const candidatePath = firstPath.slice(0, depth);
            const candidate = getNodeAtDoc(preDoc, candidatePath, root);
            if (
              candidate &&
              isElementNode(candidate) &&
              isTableElement(candidate)
            ) {
              grids.push({ node: candidate, path: candidatePath });
            }
          }

          type ColumnInfo =
            | {
                readonly action: 'delete' | 'insert';
                readonly places: readonly number[];
              }
            | {
                readonly action: 'move';
                readonly count: number;
                readonly fromIndex: number;
                readonly toIndex: number;
              }
            | { readonly action: 'split'; readonly extraColumns: number }
            | null;

          const coversAll = (
            gridPath: Path,
            action: 'delete' | 'insert' | 'merge' | 'move' | 'split',
            memberPaths: readonly Path[],
            columnInfo: ColumnInfo,
            allowCellSpanFormat = false
          ): boolean => {
            const allowsBoth =
              action === 'move' || action === 'merge' || action === 'split';
            return active.every((e) => {
              if (
                columnInfo !== null &&
                (e.kind === 'format' || e.kind === 'update') &&
                pathEquals(e.path, gridPath)
              ) {
                const diff = effectivePropDiff(e);
                if (!diff) return true;
                const keys = Object.keys(diff.after);
                const widthKey = keys.length === 1 ? keys[0] : null;
                if (widthKey !== 'columnWidths' && widthKey !== 'colSizes') {
                  return false;
                }
                const bv = diff.before[widthKey];
                const av = diff.after[widthKey];
                return columnInfo.action === 'move'
                  ? isPureColumnSizesMove(
                      bv,
                      av,
                      columnInfo.fromIndex,
                      columnInfo.toIndex,
                      columnInfo.count
                    )
                  : columnInfo.action === 'split'
                    ? isPureColumnSizesSplit(bv, av, columnInfo.extraColumns)
                    : isPureColumnSizesSplice(
                        bv,
                        av,
                        columnInfo.action,
                        columnInfo.places
                      );
              }
              if (
                allowCellSpanFormat &&
                (e.kind === 'format' || e.kind === 'update') &&
                e.node &&
                isElementNode(e.node) &&
                isTableCellElement(e.node) &&
                pathIsAncestor(gridPath, e.path)
              ) {
                const diff = effectivePropDiff(e);
                if (!diff) return true;
                return Object.keys(diff.after).every(
                  (k) => k === 'colSpan' || k === 'rowSpan'
                );
              }
              return (
                (allowsBoth
                  ? e.kind === 'delete' || e.kind === 'insert'
                  : e.kind === action) &&
                memberPaths.some(
                  (mp) => pathEquals(mp, e.path) || pathIsAncestor(mp, e.path)
                )
              );
            });
          };

          for (const { node: gridNode, path: gridPath } of grids) {
            if (
              !active.every(
                (e) =>
                  pathEquals(gridPath, e.path) ||
                  pathIsAncestor(gridPath, e.path)
              )
            ) {
              continue;
            }
            const gridType = gridNode.type || 'table';
            const gridAction = directContentMarkKindAt(gridPath);
            if (gridAction) {
              if (coversAll(gridPath, gridAction, [gridPath], null)) {
                return {
                  memberPaths: [gridPath],
                  part: {
                    action: gridAction,
                    count: 1,
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'grid',
                  },
                  root,
                };
              }
              continue;
            }

            const allRows: Array<{
              readonly node: ElementNode;
              readonly path: Path;
            }> = [];
            for (let ri = 0; ri < gridNode.children.length; ri += 1) {
              const child = gridNode.children[ri];
              if (isElementNode(child) && isTableRowElement(child)) {
                allRows.push({ node: child, path: [...gridPath, ri] });
              }
            }
            const rowMarks = allRows.map(({ path }) =>
              directContentMarkKindAt(path)
            );
            const deletedRowIndices: number[] = [];
            const insertedRowIndices: number[] = [];
            const deletedRowPaths: Path[] = [];
            const insertedRowPaths: Path[] = [];
            const deletedRowNodes: ElementNode[] = [];
            const insertedRowNodes: ElementNode[] = [];
            const deletedCellPaths: Path[] = [];
            const insertedCellPaths: Path[] = [];
            let deletedColsSig: string | null = null;
            let insertedColsSig: string | null = null;
            let lone = false;
            let markedCellSpanned = false;
            let crossesRowMerge = false;
            const occupied: Array<Set<number>> = Array.from(
              { length: allRows.length },
              () => new Set<number>()
            );

            for (let rowIndex = 0; rowIndex < allRows.length; rowIndex += 1) {
              const { node: row, path: rowPath } = allRows[rowIndex];
              const rowMark = rowMarks[rowIndex];
              const rowDeletedCols: number[] = [];
              const rowInsertedCols: number[] = [];
              const rowOccupied = occupied[rowIndex];
              let visualCol = 0;

              if (rowMark === 'delete') {
                deletedRowIndices.push(rowIndex);
                deletedRowPaths.push(rowPath);
                deletedRowNodes.push(row);
              } else if (rowMark === 'insert') {
                insertedRowIndices.push(rowIndex);
                insertedRowPaths.push(rowPath);
                insertedRowNodes.push(row);
              }

              for (let ci = 0; ci < row.children.length; ci += 1) {
                const cell = row.children[ci];
                if (!isElementNode(cell) || !isTableCellElement(cell)) continue;
                const cellPath = [...rowPath, ci];
                while (rowOccupied.has(visualCol)) visualCol += 1;
                const cs = spanOfCell(
                  (cell as Record<string, unknown>).colSpan
                );
                const rs = spanOfCell(
                  (cell as Record<string, unknown>).rowSpan
                );
                for (
                  let dr = 0;
                  dr < rs && rowIndex + dr < allRows.length;
                  dr += 1
                ) {
                  for (let dc = 0; dc < cs; dc += 1) {
                    occupied[rowIndex + dr].add(visualCol + dc);
                  }
                }
                if (rs > 1) {
                  const baseKind = rowMark ?? null;
                  for (let k = 1; k < rs; k += 1) {
                    const targetIdx = rowIndex + k;
                    if (targetIdx >= allRows.length) {
                      if (baseKind !== null) crossesRowMerge = true;
                      break;
                    }
                    if ((rowMarks[targetIdx] ?? null) !== baseKind) {
                      crossesRowMerge = true;
                      break;
                    }
                  }
                }
                const cellMark = rowMark
                  ? undefined
                  : directContentMarkKindAt(cellPath);
                if (cellMark === 'delete') {
                  if (cs > 1 || rs > 1) markedCellSpanned = true;
                  rowDeletedCols.push(visualCol);
                  deletedCellPaths.push(cellPath);
                } else if (cellMark === 'insert') {
                  if (cs > 1 || rs > 1) markedCellSpanned = true;
                  rowInsertedCols.push(visualCol);
                  insertedCellPaths.push(cellPath);
                }
                visualCol += cs;
              }
              const delSig = rowDeletedCols.join(',');
              const insSig = rowInsertedCols.join(',');
              lone ||=
                (deletedColsSig !== null && deletedColsSig !== delSig) ||
                (insertedColsSig !== null && insertedColsSig !== insSig);
              deletedColsSig = delSig;
              insertedColsSig = insSig;
            }

            const deletedCols = deletedColsSig
              ? deletedColsSig.split(',').map(Number)
              : [];
            const insertedCols = insertedColsSig
              ? insertedColsSig.split(',').map(Number)
              : [];
            const totalRows =
              deletedRowIndices.length + insertedRowIndices.length;
            const totalCols = deletedCols.length + insertedCols.length;

            // Check in-place cell span split (cell colSpan/rowSpan format + inserted cells/rows).
            const hasCellSpanFormat = active.some((e) => {
              if (
                (e.kind !== 'format' && e.kind !== 'update') ||
                !e.node ||
                !isElementNode(e.node) ||
                !isTableCellElement(e.node)
              ) {
                return false;
              }
              const diff = effectivePropDiff(e);
              return Boolean(
                diff &&
                (Object.hasOwn(diff.after, 'colSpan') ||
                  Object.hasOwn(diff.after, 'rowSpan'))
              );
            });
            if (
              hasCellSpanFormat &&
              deletedRowPaths.length === 0 &&
              deletedCellPaths.length === 0
            ) {
              const splitCoverPaths: Path[] = [];
              const splitCellKeys = new Set<string>();
              for (const rp of insertedRowPaths) {
                splitCoverPaths.push(rp);
                const rNode = getNodeAtDoc(preDoc, rp, root);
                if (rNode && isElementNode(rNode)) {
                  for (let ci = 0; ci < rNode.children.length; ci += 1) {
                    if (isTableCellElement(rNode.children[ci])) {
                      splitCellKeys.add([...rp, ci].join(','));
                    }
                  }
                }
              }
              for (const cp of insertedCellPaths) {
                splitCoverPaths.push(cp);
                splitCellKeys.add(cp.join(','));
              }
              if (
                splitCellKeys.size > 0 &&
                coversAll(
                  gridPath,
                  'split',
                  splitCoverPaths,
                  insertedCellPaths.length
                    ? {
                        action: 'split',
                        extraColumns: insertedCellPaths.length,
                      }
                    : null,
                  true
                )
              ) {
                return {
                  memberPaths: splitCoverPaths,
                  part: {
                    action: 'split',
                    count: splitCellKeys.size,
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'cell',
                  },
                  root,
                };
              }
            }

            if (lone) continue;
            if (totalRows === 0 && totalCols === 0) continue;

            if (totalRows > 0 && totalCols === 0) {
              if (crossesRowMerge) continue;
              if (insertedRowIndices.length === 0) {
                if (coversAll(gridPath, 'delete', deletedRowPaths, null)) {
                  return {
                    memberPaths: deletedRowPaths,
                    part: {
                      action: 'delete',
                      count: deletedRowIndices.length,
                      kind: 'grid',
                      path: gridPath,
                      type: gridType,
                      unit: 'row',
                    },
                    root,
                  };
                }
                continue;
              }
              if (deletedRowIndices.length === 0) {
                if (coversAll(gridPath, 'insert', insertedRowPaths, null)) {
                  return {
                    memberPaths: insertedRowPaths,
                    part: {
                      action: 'insert',
                      count: insertedRowIndices.length,
                      kind: 'grid',
                      path: gridPath,
                      type: gridType,
                      unit: 'row',
                    },
                    root,
                  };
                }
                continue;
              }
              if (insertedRowIndices.length < deletedRowIndices.length) {
                continue;
              }
              const delWidth = rectangularWidthOf(deletedRowNodes);
              const insWidth = rectangularWidthOf(insertedRowNodes);
              if (delWidth === null || insWidth === null) continue;
              const delStats = totalCellSpans(deletedRowNodes);
              const insStats = totalCellSpans(insertedRowNodes);
              const memberPaths = [...deletedRowPaths, ...insertedRowPaths];
              if (
                deletedRowIndices.length !== insertedRowIndices.length ||
                delWidth !== insWidth ||
                delStats.cells !== insStats.cells ||
                delStats.spanned !== insStats.spanned
              ) {
                if (
                  !isContiguousNums(deletedRowIndices) ||
                  !isContiguousNums(insertedRowIndices)
                ) {
                  continue;
                }
                const widens = insWidth > delWidth;
                const addsRows =
                  insertedRowIndices.length > deletedRowIndices.length;
                if (insWidth < delWidth) continue;
                if (
                  widens &&
                  deletedRowIndices.length + insertedRowIndices.length !==
                    allRows.length
                ) {
                  continue;
                }
                if ((addsRows || widens) && insStats.cells <= delStats.cells) {
                  continue;
                }
                const action =
                  insStats.cells < delStats.cells ? 'merge' : 'split';
                const colInfo: ColumnInfo =
                  action === 'split' && widens
                    ? { action: 'split', extraColumns: insWidth - delWidth }
                    : null;
                if (coversAll(gridPath, action, memberPaths, colInfo)) {
                  return {
                    memberPaths,
                    part: {
                      action,
                      count:
                        Math.abs(delStats.cells - insStats.cells) ||
                        deletedRowIndices.length,
                      kind: 'grid',
                      path: gridPath,
                      type: gridType,
                      unit: 'cell',
                    },
                    root,
                  };
                }
                continue;
              }
              if (coversAll(gridPath, 'move', memberPaths, null)) {
                return {
                  memberPaths,
                  part: {
                    action: 'move',
                    count: deletedRowIndices.length,
                    ...moveIndices(deletedRowIndices, insertedRowIndices),
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'row',
                  },
                  root,
                };
              }
              continue;
            }

            if (markedCellSpanned || totalRows > 0) continue;

            if (insertedCols.length === 0 && isContiguousNums(deletedCols)) {
              const colInfo: ColumnInfo = {
                action: 'delete',
                places: deletedCols,
              };
              if (coversAll(gridPath, 'delete', deletedCellPaths, colInfo)) {
                return {
                  memberPaths: deletedCellPaths,
                  part: {
                    action: 'delete',
                    count: deletedCols.length,
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'column',
                  },
                  root,
                };
              }
            } else if (
              deletedCols.length === 0 &&
              isContiguousNums(insertedCols)
            ) {
              const colInfo: ColumnInfo = {
                action: 'insert',
                places: insertedCols,
              };
              if (coversAll(gridPath, 'insert', insertedCellPaths, colInfo)) {
                return {
                  memberPaths: insertedCellPaths,
                  part: {
                    action: 'insert',
                    count: insertedCols.length,
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'column',
                  },
                  root,
                };
              }
            } else if (
              deletedCols.length > 0 &&
              deletedCols.length === insertedCols.length &&
              isContiguousNums(deletedCols) &&
              isContiguousNums(insertedCols)
            ) {
              const memberPaths = [...deletedCellPaths, ...insertedCellPaths];
              const colInfo: ColumnInfo = {
                action: 'move',
                count: deletedCols.length,
                ...moveIndices(deletedCols, insertedCols),
              };
              if (coversAll(gridPath, 'move', memberPaths, colInfo)) {
                return {
                  memberPaths,
                  part: {
                    ...colInfo,
                    kind: 'grid',
                    path: gridPath,
                    type: gridType,
                    unit: 'column',
                  },
                  root,
                };
              }
            }
          }

          return null;
        };

        type ContentItem = {
          readonly contentNode: Descendant;
          readonly isRecord: boolean;
          readonly kind: 'delete' | 'insert';
          readonly path: Path;
          readonly range: Range;
          readonly root?: string;
        };

        const seenCoverage: Record<
          'delete' | 'insert',
          Array<{ readonly path: Path; readonly root?: string }>
        > = {
          delete: [],
          insert: [],
        };
        const hasCoveredAncestor = (
          root: string | undefined,
          action: 'delete' | 'insert',
          path: Path
        ): boolean =>
          seenCoverage[action].some(
            (c) =>
              c.root === root &&
              (pathEquals(c.path, path) || pathIsAncestor(c.path, path))
          );
        const markSeen = (
          root: string | undefined,
          action: 'delete' | 'insert',
          path: Path
        ) => {
          seenCoverage[action].push({
            path,
            ...(root !== undefined ? { root } : {}),
          });
        };

        const deletedInlinePaths = allInlineEntries
          .filter((e) => e.kind === 'delete')
          .map((e) => ({ path: e.path, root: e.root }));
        const isPathDeleted = (path: Path, root?: string): boolean =>
          deletedInlinePaths.some(
            (d) =>
              d.root === root &&
              (pathEquals(d.path, path) || pathIsAncestor(d.path, path))
          );

        const contentItemsTouch = (
          left: ContentItem,
          right: ContentItem
        ): boolean => {
          if (left.root !== right.root) return false;
          if (left.isRecord && right.isRecord) return true;
          if (
            pathEquals(left.path, right.path) ||
            isNextSiblingPath(left.path, right.path)
          ) {
            return true;
          }
          const lSpan = leafSpanByKey.get(
            `${left.root ?? ''}:${left.path.join(',')}`
          );
          const rSpan = leafSpanByKey.get(
            `${right.root ?? ''}:${right.path.join(',')}`
          );
          if (!lSpan || !rSpan || rSpan.first !== lSpan.last + 1) return false;
          const endParent = lSpan.edgeLastPath.slice(0, -1);
          const startParent = rSpan.edgeFirstPath.slice(0, -1);
          return (
            (startParent.length > 0 &&
              (pathEquals(startParent, lSpan.edgeLastPath) ||
                pathIsAncestor(startParent, lSpan.edgeLastPath))) ||
            (endParent.length > 0 &&
              (pathEquals(endParent, rSpan.edgeFirstPath) ||
                pathIsAncestor(endParent, rSpan.edgeFirstPath)))
          );
        };
        const contentItemsApart = (
          left: ContentItem,
          right: ContentItem
        ): boolean =>
          (left.isRecord && right.isRecord) ||
          (!pathEquals(left.path, right.path) &&
            !pathIsAncestor(left.path, right.path) &&
            !pathIsAncestor(right.path, left.path));

        const parts: AuthoredChangePart[] = [];
        const shownProps = new Set<string>();
        let lastDeleteEnd: ContentItem | null = null;
        let openRun: {
          action: 'delete' | 'insert';
          first: ContentItem;
          last: ContentItem;
          nodes: Descendant[];
          range: Range;
        } | null = null;

        const flushContentRun = () => {
          if (!openRun) return;
          const prevPart = parts.at(-1);
          if (
            openRun.action === 'insert' &&
            prevPart?.kind === 'content' &&
            prevPart.action === 'delete' &&
            lastDeleteEnd &&
            contentItemsTouch(lastDeleteEnd, openRun.first) &&
            contentItemsApart(lastDeleteEnd, openRun.first) &&
            !isPathDeleted(openRun.first.path, openRun.first.root)
          ) {
            parts[parts.length - 1] = {
              action: 'replace',
              after: { content: openRun.nodes },
              before: prevPart.before,
              kind: 'content',
              range: {
                anchor: prevPart.range.anchor,
                focus: openRun.range.focus,
              },
            };
          } else {
            parts.push({
              action: openRun.action,
              after:
                openRun.action === 'insert' ? { content: openRun.nodes } : null,
              before:
                openRun.action === 'delete' ? { content: openRun.nodes } : null,
              kind: 'content',
              range: openRun.range,
            });
          }
          lastDeleteEnd = openRun.action === 'delete' ? openRun.last : null;
          openRun = null;
        };

        const pushContentItem = (item: ContentItem) => {
          if (
            openRun &&
            openRun.action === item.kind &&
            contentItemsTouch(openRun.last, item)
          ) {
            openRun.nodes.push(item.contentNode);
            openRun.last = item;
            openRun.range = {
              anchor: openRun.range.anchor,
              focus: item.range.focus,
            };
          } else {
            flushContentRun();
            openRun = {
              action: item.kind,
              first: item,
              last: item,
              nodes: [item.contentNode],
              range: item.range,
            };
          }
        };

        for (const change of limited) {
          const list = inlineByChangeId.get(change.id);
          if (list && list.length > 0) {
            const gridPart = classifyGridChange(list);
            if (gridPart) {
              flushContentRun();
              const gridActions: ReadonlyArray<'delete' | 'insert'> =
                gridPart.part.action === 'delete' ||
                gridPart.part.action === 'insert'
                  ? [gridPart.part.action]
                  : ['delete', 'insert'];
              const uncovered = gridPart.memberPaths.filter((mp) =>
                gridActions.some(
                  (act) => !hasCoveredAncestor(gridPart.root, act, mp)
                )
              );
              if (uncovered.length > 0) {
                for (const mp of uncovered) {
                  for (const act of gridActions) {
                    markSeen(gridPart.root, act, mp);
                  }
                }
                parts.push(gridPart.part);
              }
              continue;
            }

            const moveGroups = new Map<
              string,
              {
                from: CollectedInlineAuthoredEntry[];
                to: CollectedInlineAuthoredEntry[];
              }
            >();
            for (const entry of list) {
              if (writesNothing(entry) || !entry.move) continue;
              if (entry.kind !== 'delete' && entry.kind !== 'insert') continue;
              if (hasCoveredAncestor(entry.root, entry.kind, entry.path)) {
                continue;
              }
              const bucket = moveGroups.get(entry.move) ?? {
                from: [],
                to: [],
              };
              const side = entry.kind === 'delete' ? bucket.from : bucket.to;
              if (
                side.some(
                  (prev) =>
                    prev.root === entry.root &&
                    (pathEquals(prev.path, entry.path) ||
                      pathIsAncestor(prev.path, entry.path))
                )
              ) {
                continue;
              }
              side.push(entry);
              moveGroups.set(entry.move, bucket);
            }
            const pairedMoveIds = new Set<string>();
            for (const [moveId, bucket] of moveGroups) {
              if (bucket.from.length > 0 && bucket.to.length > 0) {
                pairedMoveIds.add(moveId);
              } else {
                moveGroups.delete(moveId);
              }
            }
            const emittedMoves = new Set<string>();

            for (const entry of list) {
              if (writesNothing(entry)) continue;
              if (
                (entry.kind === 'insert' || entry.kind === 'delete') &&
                hasCoveredAncestor(entry.root, entry.kind, entry.path)
              ) {
                continue;
              }
              if (entry.move && pairedMoveIds.has(entry.move)) {
                if (!emittedMoves.has(entry.move)) {
                  emittedMoves.add(entry.move);
                  flushContentRun();
                  const bucket = moveGroups.get(entry.move);
                  if (
                    bucket &&
                    bucket.from.length > 0 &&
                    bucket.to.length > 0
                  ) {
                    for (const f of bucket.from) {
                      markSeen(f.root, 'delete', f.path);
                    }
                    for (const t of bucket.to) {
                      markSeen(t.root, 'insert', t.path);
                    }
                    const firstFrom = bucket.from[0];
                    const lastFrom = bucket.from.at(-1) ?? firstFrom;
                    const firstTo = bucket.to[0];
                    const lastTo = bucket.to.at(-1) ?? firstTo;
                    const firstFromRange = resolveNodeLeafRange(
                      firstFrom.node,
                      firstFrom.path,
                      firstFrom.root
                    );
                    const lastFromRange = resolveNodeLeafRange(
                      lastFrom.node,
                      lastFrom.path,
                      lastFrom.root
                    );
                    const firstToRange = resolveNodeLeafRange(
                      firstTo.node,
                      firstTo.path,
                      firstTo.root
                    );
                    const lastToRange = resolveNodeLeafRange(
                      lastTo.node,
                      lastTo.path,
                      lastTo.root
                    );
                    const sourceId =
                      firstFrom.node &&
                      isElementNode(firstFrom.node) &&
                      typeof firstFrom.node.id === 'string' &&
                      firstFrom.node.id.length > 0
                        ? firstFrom.node.id
                        : undefined;
                    const parentPath = firstFrom.path.slice(0, -1);
                    const parentNode =
                      parentPath.length > 0
                        ? getNodeAtDoc(preDoc, parentPath, firstFrom.root)
                        : null;
                    const unit =
                      firstFrom.node && isTextNode(firstFrom.node)
                        ? ('text' as const)
                        : parentNode &&
                            isElementNode(parentNode) &&
                            parentNode.children.some(isTextNode)
                          ? ('inline' as const)
                          : ('block' as const);
                    const moveNodes = bucket.from
                      .map((occ) => occ.node)
                      .filter((n): n is Descendant => n !== undefined)
                      .map(unmarkedNode);
                    parts.push({
                      content: { content: moveNodes },
                      fromPath: firstFrom.path,
                      fromRange: {
                        anchor: firstFromRange.anchor,
                        focus: lastFromRange.focus,
                      },
                      fromRoot: firstFrom.root ?? 'main',
                      kind: 'move',
                      moveId: entry.move,
                      ...(sourceId !== undefined ? { sourceId } : {}),
                      toPath: firstTo.path,
                      toRange: {
                        anchor: firstToRange.anchor,
                        focus: lastToRange.focus,
                      },
                      toRoot: firstTo.root ?? 'main',
                      unit,
                    });
                  }
                }
                continue;
              }

              const range = resolveNodeLeafRange(
                entry.node,
                entry.path,
                entry.root
              );
              if (entry.kind === 'insert' || entry.kind === 'delete') {
                if (typeof entry.text === 'string' && entry.text.length > 0) {
                  pushContentItem({
                    contentNode: { text: entry.text },
                    isRecord: false,
                    kind: entry.kind,
                    path: entry.path,
                    range,
                    ...(entry.root !== undefined ? { root: entry.root } : {}),
                  });
                } else if (entry.node && isElementNode(entry.node)) {
                  markSeen(entry.root, entry.kind, entry.path);
                  pushContentItem({
                    contentNode: unmarkedNode(entry.node),
                    isRecord: false,
                    kind: entry.kind,
                    path: entry.path,
                    range,
                    ...(entry.root !== undefined ? { root: entry.root } : {}),
                  });
                }
              } else if (entry.kind === 'format' || entry.kind === 'update') {
                flushContentRun();
                const diff = effectivePropDiff(entry);
                if (diff) {
                  const key = canonicalPropKey(diff.before, diff.after);
                  if (scope === 'change' || !shownProps.has(key)) {
                    shownProps.add(key);
                    parts.push({
                      after: diff.after,
                      before: diff.before,
                      kind: 'properties',
                      nodeKind: isTextNode(entry.node) ? 'text' : 'element',
                      path: entry.path,
                    });
                  }
                }
              } else if (entry.kind === 'split' || entry.kind === 'join') {
                flushContentRun();
                parts.push({
                  action: entry.kind,
                  at: {
                    offset: 0,
                    path: entry.path,
                    ...(entry.root !== undefined ? { root: entry.root } : {}),
                  },
                  kind: 'boundary',
                });
              } else if (entry.kind === 'wrap' || entry.kind === 'unwrap') {
                flushContentRun();
                parts.push({
                  action: entry.kind,
                  kind: 'enclosure',
                  path: entry.path,
                  type: entry.nodeType ?? 'blockquote',
                });
              }
            }
            flushContentRun();
            continue;
          }

          const range: Range = change.ranges[0] ?? {
            anchor: { offset: 0, path: change.path ?? [0, 0] },
            focus: {
              offset: change.text?.length ?? 0,
              path: change.path ?? [0, 0],
            },
          };
          if (change.kind === 'insert' || change.kind === 'delete') {
            const itemPath = change.path ?? [0, 0];
            const itemRoot = SelectionApi.root(range);
            if (typeof change.text === 'string' && change.text.length > 0) {
              pushContentItem({
                contentNode: { text: change.text },
                isRecord: true,
                kind: change.kind,
                path: itemPath,
                range,
                ...(itemRoot !== undefined ? { root: itemRoot } : {}),
              });
            } else if (change.path) {
              const targetNode = getNodeAtDoc(preDoc, change.path, itemRoot);
              if (targetNode) {
                pushContentItem({
                  contentNode: unmarkedNode(targetNode),
                  isRecord: true,
                  kind: change.kind,
                  path: itemPath,
                  range,
                  ...(itemRoot !== undefined ? { root: itemRoot } : {}),
                });
              }
            }
          }
          flushContentRun();
        }

        return parts;
      };
    return {
      ...review,
      details: (id: string): AuthoredChangeDetails | null => {
        const change = review.change(id);
        return change
          ? { change, parts: inspectParts('change')([change]) }
          : null;
      },
      groupDetails: (
        groupId: string,
        options?: { readonly limit?: number }
      ): AuthoredGroupDetails | null => {
        const matches = listAllChanges().filter(
          (c) => c.id === groupId || c.groupId === groupId
        );
        if (matches.length === 0) return null;
        const changes =
          options?.limit !== undefined
            ? matches.slice(0, Math.max(0, options.limit))
            : matches;
        const parts = inspectParts('group')(changes).map((part) =>
          part.kind === 'properties'
            ? { after: part.after, before: part.before, kind: part.kind }
            : part
        );
        return { changes, parts };
      },
      groupMembers: (
        groupId: string
      ): readonly AuthoredChangeMember[] | null => {
        const matches = listAllChanges().filter(
          (c) => c.id === groupId || c.groupId === groupId
        );
        return matches.length > 0
          ? matches.map((c) => ({ id: c.id, incarnations: c.incarnations }))
          : null;
      },
      groupOf: (changeId: string): AuthoredChangeGroup | null =>
        getGroupsCache().groupByChangeId.get(changeId) ?? null,
      groups: (query?: AuthoredGroupQuery): readonly AuthoredChangeGroup[] => {
        const { allGroups, allItems } = getGroupsCache();

        let candidateGroups = allGroups;
        if (query?.authorId) {
          candidateGroups = candidateGroups.filter(
            (g) => g.authorId === query.authorId
          );
        }
        if (query?.groupId) {
          candidateGroups = candidateGroups.filter(
            (g) => g.id === query.groupId
          );
        }
        if (query?.at === undefined || candidateGroups.length === 0) {
          return candidateGroups === allGroups
            ? allGroups
            : Object.freeze(candidateGroups);
        }

        const { at } = query;
        const viewRoot = editor.read.view.root() ?? 'main';
        const children = editor.read.children();
        const rawDoc = getRawDocumentValue(editor);
        const rawChildren =
          viewRoot === 'main'
            ? rawDoc.children
            : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
              ? rawDoc.roots[viewRoot]
              : [];
        const viewMode =
          getEditorViewAuthored(editor)?.preview ??
          getPort()?.getViewMode?.() ??
          'raw';
        const isPreview = viewMode !== 'raw';
        const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawChildren);
        const rawToProjIdx = new Map<number, number>();
        for (let pi = 0; pi < children.length; pi += 1) {
          const ri = resolveRawBlockIndex(
            children[pi],
            rawChildren,
            rawIndexByRef,
            rawIdCounts
          );
          if (ri >= 0 && !rawToProjIdx.has(ri)) {
            rawToProjIdx.set(ri, pi);
          }
        }

        const resolveProjBlockIdx = (rawIdx: number): number | null => {
          const mapped = rawToProjIdx.get(rawIdx);
          if (mapped !== undefined) return mapped;
          if (isPreview) {
            const rawNode = rawChildren[rawIdx];
            if (rawNode && isElementNode(rawNode)) {
              const entries = getAuthoredEntries(rawNode);
              const omitted =
                viewMode === 'accepted'
                  ? entries.some((m) => m.kind === 'insert')
                  : entries.some((m) => m.kind === 'delete');
              const mergedIntoPrev =
                !omitted &&
                ((viewMode === 'accepted' &&
                  entries.some((m) => m.kind === 'split')) ||
                  (viewMode === 'proposed' &&
                    entries.some((m) => m.kind === 'join')));
              if (mergedIntoPrev) {
                for (let prev = rawIdx - 1; prev >= 0; prev -= 1) {
                  const prevMapped = rawToProjIdx.get(prev);
                  if (prevMapped !== undefined) return prevMapped;
                }
              }
            }
            return null;
          }
          return rawIdx >= 0 && rawIdx < children.length ? rawIdx : null;
        };

        let effectivePrefix: readonly number[] | null = null;
        let minProjIdx: number | null = null;
        let maxProjIdx: number | null = null;

        if (Array.isArray(at)) {
          const prefix = at as readonly number[];
          if (prefix.length === 0) {
            effectivePrefix = [];
            minProjIdx = 0;
            maxProjIdx = Math.max(0, children.length - 1);
          } else {
            const projBlock = children[prefix[0]];
            const rawIdx = projBlock
              ? resolveRawBlockIndex(projBlock, rawChildren)
              : -1;
            if (rawIdx >= 0) {
              effectivePrefix = [rawIdx, ...prefix.slice(1)];
              minProjIdx = prefix[0];
              maxProjIdx = prefix[0];
            }
          }
        } else if (typeof at === 'string') {
          const session = (EDITOR_INTERNALS.get(editor)?.getRawSession() ??
            editor.getSession()) as InternalSession | undefined;
          const matchesExistingNodeKey = (node: Descendant): boolean => {
            if (!session) return false;
            const hasKey =
              typeof session.hasNodeKey === 'function'
                ? (target: object) => session.hasNodeKey(target)
                : () => true;
            if (hasKey(node) && String(session.getNodeKey(node)) === at) {
              return true;
            }
            return (
              walkOriginChain(node, (cur) =>
                hasKey(cur) && String(session.getNodeKey(cur)) === at
                  ? true
                  : undefined
              ) === true
            );
          };
          const findElementPath = (
            nodes: readonly Descendant[],
            predicate: (
              node: ElementNode,
              idx: number,
              depth: number
            ) => boolean,
            prefix: readonly number[] = []
          ): Path | null => {
            for (let idx = 0; idx < nodes.length; idx += 1) {
              const node = nodes[idx];
              if (!isElementNode(node)) continue;
              const p = [...prefix, idx];
              if (predicate(node, idx, prefix.length)) return p;
              const nested = findElementPath(node.children, predicate, p);
              if (nested) return nested;
            }
            return null;
          };
          const matchedPath =
            findElementPath(children, (node) => matchesExistingNodeKey(node)) ??
            findElementPath(
              children,
              (node, idx, depth) =>
                node.id === at || (depth === 0 && `block-${idx}` === at)
            );
          if (matchedPath && matchedPath.length > 0) {
            const blockIdx = matchedPath[0];
            const rawIdx = resolveRawBlockIndex(
              children[blockIdx],
              rawChildren
            );
            if (rawIdx !== -1) {
              effectivePrefix = [rawIdx, ...matchedPath.slice(1)];
            }
            minProjIdx = blockIdx;
            maxProjIdx = blockIdx;
          }
        } else if (at && typeof at === 'object') {
          if (
            'anchor' in at &&
            'focus' in at &&
            at.anchor &&
            at.focus &&
            Array.isArray(at.anchor.path) &&
            Array.isArray(at.focus.path)
          ) {
            const r = at;
            const a0 = r.anchor.path[0];
            const f0 = r.focus.path[0];
            if (typeof a0 === 'number' && typeof f0 === 'number') {
              minProjIdx = Math.min(a0, f0);
              maxProjIdx = Math.max(a0, f0);
              if (minProjIdx === maxProjIdx) {
                const projBlock = children[minProjIdx];
                const rawIdx = projBlock
                  ? resolveRawBlockIndex(projBlock, rawChildren)
                  : -1;
                if (rawIdx >= 0) effectivePrefix = [rawIdx];
              }
            }
          } else if ('path' in at && Array.isArray(at.path)) {
            const pt = at;
            if (pt.path.length > 0) {
              const projIdx = pt.path[0];
              const projBlock = children[projIdx];
              const rawIdx = projBlock
                ? resolveRawBlockIndex(projBlock, rawChildren)
                : -1;
              if (rawIdx >= 0) {
                effectivePrefix = [rawIdx];
                minProjIdx = projIdx;
                maxProjIdx = projIdx;
              }
            }
          }
        }

        if (minProjIdx === null || maxProjIdx === null) {
          return Object.freeze([]);
        }

        const itemProjBlocks = (s: AuthoredChange): number[] => {
          const out: number[] = [];
          const seen = new Set<number>();
          const addRaw = (rawBlockIdx: number) => {
            const p = resolveProjBlockIdx(rawBlockIdx);
            if (p !== null && !seen.has(p)) {
              seen.add(p);
              out.push(p);
            }
          };
          const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
          if (
            primaryRoot === viewRoot &&
            Array.isArray(s.path) &&
            s.path.length > 0
          ) {
            addRaw(s.path[0]);
          }
          if (s.ranges) {
            for (const r of s.ranges) {
              const rRoot = SelectionApi.root(r) ?? 'main';
              if (rRoot !== viewRoot) continue;
              const lo = Math.min(
                r.anchor.path[0] ?? 0,
                r.focus.path[0] ?? r.anchor.path[0] ?? 0
              );
              const hi = Math.max(
                r.anchor.path[0] ?? 0,
                r.focus.path[0] ?? r.anchor.path[0] ?? 0
              );
              for (let b = lo; b <= hi; b += 1) {
                addRaw(b);
              }
            }
          }
          return out;
        };

        const rangeMatchedIds =
          at &&
          typeof at === 'object' &&
          !Array.isArray(at) &&
          (('anchor' in at && 'focus' in at) ||
            ('path' in at && Array.isArray((at as { path?: unknown }).path)) ||
            ('kind' in at && (at as { kind?: unknown }).kind === 'node'))
            ? new Set(filterChangesByLocation(allItems, at).map((s) => s.id))
            : null;
        const itemMatchesTarget = (s: AuthoredChange): boolean => {
          if (rangeMatchedIds !== null) return rangeMatchedIds.has(s.id);
          const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
          if (effectivePrefix && effectivePrefix.length > 1) {
            if (primaryRoot === viewRoot) {
              const itemPath = s.path;
              return (
                Array.isArray(itemPath) &&
                itemPath.length >= effectivePrefix.length &&
                effectivePrefix.every((n, i) => itemPath[i] === n)
              );
            }
            return Boolean(
              s.ranges?.some((r) => {
                if ((SelectionApi.root(r) ?? 'main') !== viewRoot) return false;
                return (
                  (r.anchor.path.length >= effectivePrefix.length &&
                    effectivePrefix.every((n, i) => r.anchor.path[i] === n)) ||
                  (r.focus.path.length >= effectivePrefix.length &&
                    effectivePrefix.every((n, i) => r.focus.path[i] === n))
                );
              })
            );
          }
          const blocks = itemProjBlocks(s);
          return blocks.some((b) => b >= minProjIdx && b <= maxProjIdx);
        };

        const matchingGroupIds = new Set<string>();
        const firstShownRankByGroup = new Map<string, number>();

        for (const s of allItems) {
          const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
          if (itemMatchesTarget(s)) {
            matchingGroupIds.add(gId);
          }
          if (query.anchored) {
            const blocks = itemProjBlocks(s);
            for (const b of blocks) {
              const cur = firstShownRankByGroup.get(gId);
              if (cur === undefined || b < cur) {
                firstShownRankByGroup.set(gId, b);
              }
            }
          }
        }

        const filtered = candidateGroups.filter((g) => {
          if (!matchingGroupIds.has(g.id)) return false;
          if (query.anchored) {
            const firstRank = firstShownRankByGroup.get(g.id);
            return (
              firstRank !== undefined &&
              firstRank >= minProjIdx &&
              firstRank <= maxProjIdx
            );
          }
          return true;
        });

        return Object.freeze(filtered);
      },
      outcome: (id: string, incarnation?: string): AuthoredOutcome | null => {
        const found = listAllChanges().some(
          (s) =>
            (s.id === id || s.groupId === id) &&
            (incarnation === undefined || s.incarnations.includes(incarnation))
        );
        if (found) return 'pending';
        const rootEditor = resolveAuthoredOutcomeEditor(editor);
        const inMemory = AUTHORED_OUTCOMES.get(rootEditor)?.get(id);
        if (inMemory) return inMemory;
        const rawVerdicts = getRawDocumentValue(rootEditor as Editor).records?.[
          'authored-verdicts'
        ];
        if (rawVerdicts && typeof rawVerdicts === 'object') {
          const persisted = readVerdictOutcomeFromMap(rawVerdicts, id);
          if (persisted) return persisted;
        }
        return null;
      },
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
          for (const s of visible) {
            recordAuthoredOutcome(editor, s.id, 'rejected');
            recordAuthoredOutcome(editor, s.groupId, 'rejected');
          }
          return;
        }
        for (const item of visible) {
          if (port.rejectSuggestion(item.id)) {
            recordAuthoredOutcome(editor, item.id, 'rejected');
            recordAuthoredOutcome(editor, item.groupId, 'rejected');
          }
        }
      },
      rejectSuggestion: (id: string) => {
        const visible = readVisibleEditorSuggestions(editor);
        const match = visible.find((s) => s.id === id);
        if (!match) return false;
        const ok = getPort()?.rejectSuggestion(id) ?? false;
        if (ok) {
          recordAuthoredOutcome(editor, id, 'rejected');
          recordAuthoredOutcome(editor, match.groupId, 'rejected');
        }
        return ok;
      },
      subscribeChanges: (listener: (delta: AuthoredChangesDelta) => void) => {
        interface ChangeSnap {
          readonly blockKeys: ReadonlyMap<string, NodeKey | string>;
          readonly blockSigs: ReadonlyMap<string, string>;
          readonly changeGroups: ReadonlyMap<string, string>;
          readonly groupMembers: ReadonlyMap<string, string>;
        }

        const captureSnap = (): ChangeSnap => {
          const items = listAllChanges();
          const changeGroups = new Map<string, string>();
          const membersByGroup = new Map<string, string[]>();
          const viewRoot = editor.read.view.root() ?? 'main';
          const children = editor.read.children();
          const rawDoc = getRawDocumentValue(editor);
          const rawChildren =
            viewRoot === 'main'
              ? rawDoc.children
              : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
                ? rawDoc.roots[viewRoot]
                : [];
          const viewMode =
            getEditorViewAuthored(editor)?.preview ??
            getPort()?.getViewMode?.() ??
            'raw';
          const isPreview = viewMode !== 'raw';
          const { rawIdCounts, rawIndexByRef } =
            buildRawIndexTables(rawChildren);
          const rawToProjIdx = new Map<number, number>();
          for (let pi = 0; pi < children.length; pi += 1) {
            const ri = resolveRawBlockIndex(
              children[pi],
              rawChildren,
              rawIndexByRef,
              rawIdCounts
            );
            if (ri >= 0 && !rawToProjIdx.has(ri)) {
              rawToProjIdx.set(ri, pi);
            }
          }

          const blocksByItem = new Map<string, Set<number>>();
          const firstBlockByGroup = new Map<string, number>();

          for (const item of items) {
            const gId =
              item.groupId && item.groupId.length > 0 ? item.groupId : item.id;
            changeGroups.set(item.id, gId);
            let mList = membersByGroup.get(gId);
            if (!mList) {
              mList = [];
              membersByGroup.set(gId, mList);
            }
            mList.push(item.id);

            const primaryRoot = SelectionApi.root(item.ranges?.[0]) ?? 'main';
            const touched = new Set<number>();
            const addRaw = (rawIdx: number) => {
              const p =
                rawToProjIdx.get(rawIdx) ??
                (!isPreview && rawIdx >= 0 && rawIdx < children.length
                  ? rawIdx
                  : -1);
              if (p >= 0 && p < children.length) touched.add(p);
            };
            if (
              primaryRoot === viewRoot &&
              Array.isArray(item.path) &&
              item.path.length > 0
            ) {
              addRaw(item.path[0]);
            }
            if (item.ranges) {
              for (const r of item.ranges) {
                if ((SelectionApi.root(r) ?? 'main') !== viewRoot) continue;
                const lo = Math.min(
                  r.anchor.path[0] ?? 0,
                  r.focus.path[0] ?? r.anchor.path[0] ?? 0
                );
                const hi = Math.max(
                  r.anchor.path[0] ?? 0,
                  r.focus.path[0] ?? r.anchor.path[0] ?? 0
                );
                for (let b = lo; b <= hi; b += 1) addRaw(b);
              }
            }
            if (touched.size === 0) continue;
            blocksByItem.set(item.id, touched);
            for (const b of touched) {
              const prevFirst = firstBlockByGroup.get(gId);
              if (prevFirst === undefined || b < prevFirst) {
                firstBlockByGroup.set(gId, b);
              }
            }
          }

          const groupMembers = new Map<string, string>();
          for (const [gId, mList] of membersByGroup) {
            mList.sort();
            groupMembers.set(gId, mList.join(','));
          }

          const blockEntries = new Map<number, string[]>();
          for (const item of items) {
            const touched = blocksByItem.get(item.id);
            if (!touched) continue;
            const gId = changeGroups.get(item.id) ?? item.id;
            const anchorBlock = firstBlockByGroup.get(gId) ?? -1;
            for (const b of touched) {
              let list = blockEntries.get(b);
              if (!list) {
                list = [];
                blockEntries.set(b, list);
              }
              list.push(
                `${item.id}|${gId}|${item.authorId}|${item.kind}|${anchorBlock === b ? 'A' : 'S'}`
              );
            }
          }

          const blockSigs = new Map<string, string>();
          const blockKeys = new Map<string, NodeKey | string>();
          for (let i = 0; i < children.length; i += 1) {
            const block = children[i];
            const rawKey =
              editor.read.key(block) ??
              editor.read.key([i]) ??
              (isElementNode(block) && typeof block.id === 'string' && block.id
                ? block.id
                : `block-${i}`);
            const keyStr = String(rawKey);
            blockKeys.set(keyStr, rawKey);
            const entries = blockEntries.get(i);
            if (entries && entries.length > 0) {
              entries.sort();
              blockSigs.set(keyStr, entries.join(';'));
            }
          }

          return { blockKeys, blockSigs, changeGroups, groupMembers };
        };

        let prevSnap = captureSnap();

        return editor.subscribe((commit) => {
          if (!commit.docChanged && !commit.sessionSwapped) return;
          const nextSnap = captureSnap();

          const changedSet = new Set<string>();
          const removedSet = new Set<string>();
          const groupsSet = new Set<string>();
          const blocksList: Array<NodeKey | string> = [];
          const blocksSeen = new Set<string>();

          const addBlock = (keyStr: string) => {
            if (blocksSeen.has(keyStr)) return;
            blocksSeen.add(keyStr);
            const keyVal =
              nextSnap.blockKeys.get(keyStr) ?? prevSnap.blockKeys.get(keyStr);
            if (keyVal !== undefined) blocksList.push(keyVal);
          };

          for (const [cId, prevG] of prevSnap.changeGroups) {
            const nextG = nextSnap.changeGroups.get(cId);
            if (nextG === undefined) {
              removedSet.add(cId);
              changedSet.add(cId);
              groupsSet.add(prevG);
            } else if (nextG !== prevG) {
              changedSet.add(cId);
              groupsSet.add(prevG);
              groupsSet.add(nextG);
            }
          }
          for (const [cId, nextG] of nextSnap.changeGroups) {
            if (!prevSnap.changeGroups.has(cId)) {
              changedSet.add(cId);
              groupsSet.add(nextG);
            }
          }
          for (const [gId, prevM] of prevSnap.groupMembers) {
            const nextM = nextSnap.groupMembers.get(gId);
            if (nextM === undefined) {
              removedSet.add(gId);
              groupsSet.add(gId);
            } else if (nextM !== prevM) {
              groupsSet.add(gId);
            }
          }
          for (const gId of nextSnap.groupMembers.keys()) {
            if (!prevSnap.groupMembers.has(gId)) {
              groupsSet.add(gId);
            }
          }

          if (commit.sessionSwapped) {
            for (const keyStr of nextSnap.blockSigs.keys()) {
              addBlock(keyStr);
            }
          } else {
            for (const [keyStr, sig] of nextSnap.blockSigs) {
              if (prevSnap.blockSigs.get(keyStr) !== sig) {
                addBlock(keyStr);
              }
            }
            for (const keyStr of prevSnap.blockSigs.keys()) {
              if (
                !nextSnap.blockSigs.has(keyStr) &&
                nextSnap.blockKeys.has(keyStr)
              ) {
                addBlock(keyStr);
              }
            }
          }

          prevSnap = nextSnap;
          if (
            !commit.sessionSwapped &&
            blocksList.length === 0 &&
            changedSet.size === 0 &&
            groupsSet.size === 0 &&
            removedSet.size === 0
          ) {
            return;
          }
          listener({
            blocks: blocksList,
            changed: [...changedSet],
            groups: [...groupsSet],
            removed: [...removedSet],
          });
        });
      },
      proposeComparison: (
        input: Readonly<{
          comparison?: unknown;
          data?: Readonly<Record<string, unknown>>;
          granularity?: 'block' | 'document';
          groupIds?: readonly string[];
        }>
      ): AuthoredComparisonImportResult => {
        const cmp = input?.comparison as
          | {
              readonly after?: { readonly document?: DocumentValue };
              readonly before?: { readonly document?: DocumentValue };
              readonly changes?: ReadonlyArray<{
                readonly afterSpan?: ReadonlyArray<{
                  readonly from: number;
                  readonly to: number;
                }>;
                readonly beforeSpan?: ReadonlyArray<{
                  readonly from: number;
                  readonly to: number;
                }>;
                readonly id?: string;
                readonly kind?: string;
              }>;
            }
          | undefined;
        const beforeDoc = cmp?.before?.document;
        const afterDoc = cmp?.after?.document;
        if (!beforeDoc || !afterDoc) {
          return { conflicts: [], importedCount: 0, status: 'unchanged' };
        }

        const rootNames: Array<string | undefined> = [undefined];
        const allRootKeys = new Set<string>([
          ...Object.keys(beforeDoc.roots ?? {}),
          ...Object.keys(afterDoc.roots ?? {}),
        ]);
        for (const rk of allRootKeys) {
          if (isSafeObjectKey(rk)) rootNames.push(rk);
        }

        type RootDiffOp =
          | {
              readonly afterBlock: Descendant;
              readonly index: number;
              readonly kind: 'insert';
              readonly order: number;
              readonly root?: string;
            }
          | {
              readonly index: number;
              readonly kind: 'delete';
              readonly order: number;
              readonly root?: string;
            }
          | {
              readonly afterBlock: Descendant;
              readonly beforeBlock: Descendant;
              readonly index: number;
              readonly kind: 'modify';
              readonly order: number;
              readonly root?: string;
            };

        const ops: RootDiffOp[] = [];
        const indexMaps = new Map<string, number[]>();
        const liveDoc = editor.read.value();

        const stripElementIds = (node: unknown): unknown => {
          if (Array.isArray(node)) return node.map(stripElementIds);
          if (node && typeof node === 'object') {
            const rec = node as Record<string, unknown>;
            const isEl =
              typeof rec.type === 'string' && Array.isArray(rec.children);
            const out: Record<string, unknown> = {};
            for (const k of Object.keys(rec)) {
              if (isEl && k === 'id') continue;
              out[k] = stripElementIds(rec[k]);
            }
            return out;
          }
          return node;
        };
        const sameNodeIgnoringId = (a: unknown, b: unknown): boolean =>
          sameValue(stripElementIds(a), stripElementIds(b));

        const isEmptyTextBlock = (node: Descendant): boolean =>
          isElementNode(node) &&
          node.children.every((ch) => isTextNode(ch) && ch.text.length === 0) &&
          Object.keys(node).every(
            (k) => k === 'type' || k === 'children' || k === 'id'
          );

        const nonChildPropsPatch = (
          beforeEl: ElementNode,
          afterEl: ElementNode
        ): Record<string, unknown> => {
          const ignored = new Set(['authored', 'children', 'id']);
          const patch: Record<string, unknown> = {};
          for (const k of Object.keys(beforeEl)) {
            if (ignored.has(k)) continue;
            if (!Object.hasOwn(afterEl, k)) {
              patch[k] = undefined;
            }
          }
          for (const k of Object.keys(afterEl)) {
            if (ignored.has(k) || k === 'locked') continue;
            if (
              !Object.hasOwn(beforeEl, k) ||
              !sameValue(
                (beforeEl as Record<string, unknown>)[k],
                (afterEl as Record<string, unknown>)[k]
              )
            ) {
              patch[k] = cloneValue((afterEl as Record<string, unknown>)[k]);
            }
          }
          return patch;
        };

        const wordDiffTokenRe =
          /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|\s+|./gsu;
        const dmp = new DiffMatchPatch();
        dmp.Diff_Timeout = 0.2;
        const semanticWordDiff = (
          beforeText: string,
          afterText: string
        ): ReadonlyArray<readonly [DiffOp, string]> => {
          const runDmp = (a: string, b: string) => {
            const chunks = dmp.diff_main(a, b);
            dmp.diff_cleanupSemantic(chunks);
            return chunks;
          };
          const tokens: string[] = [];
          const codes = new Map<string, string>();
          const encode = (text: string): string | null => {
            let encoded = '';
            for (const [token] of text.matchAll(wordDiffTokenRe)) {
              let code = codes.get(token);
              if (code === undefined) {
                if (tokens.length > 0xff_ff) return null;
                code = String.fromCharCode(tokens.length);
                tokens.push(token);
                codes.set(token, code);
              }
              encoded += code;
            }
            return encoded;
          };
          const beforeCodes = encode(beforeText);
          const afterCodes = encode(afterText);
          if (beforeCodes === null || afterCodes === null) {
            return runDmp(beforeText, afterText);
          }
          return runDmp(beforeCodes, afterCodes).map(([op, codesText]) => {
            let text = '';
            for (let at = 0; at < codesText.length; at += 1) {
              text += tokens[codesText.charCodeAt(at)];
            }
            return [op, text] as const;
          });
        };

        for (const root of rootNames) {
          const bBlocks =
            root === undefined
              ? beforeDoc.children
              : beforeDoc.roots && Object.hasOwn(beforeDoc.roots, root)
                ? beforeDoc.roots[root]
                : [];
          const aBlocks =
            root === undefined
              ? afterDoc.children
              : afterDoc.roots && Object.hasOwn(afterDoc.roots, root)
                ? afterDoc.roots[root]
                : [];
          const liveBlocks =
            root === undefined
              ? liveDoc.children
              : liveDoc.roots && Object.hasOwn(liveDoc.roots, root)
                ? liveDoc.roots[root]
                : [];
          if (sameNodeIgnoringId(bBlocks, aBlocks)) continue;
          if (
            liveBlocks.length === 0 &&
            bBlocks.length === 0 &&
            aBlocks.length === 0
          ) {
            continue;
          }

          indexMaps.set(
            root ?? '',
            Array.from({ length: bBlocks.length + 1 }, (_, i) => i)
          );

          const matchedAfter = new Set<number>();
          const beforeToAfter = new Map<number, number>();

          // 1. Trim identical prefix and suffix (ignoring ephemeral element ids).
          let prefixLen = 0;
          const minBlocks = Math.min(bBlocks.length, aBlocks.length);
          while (
            prefixLen < minBlocks &&
            sameNodeIgnoringId(bBlocks[prefixLen], aBlocks[prefixLen])
          ) {
            beforeToAfter.set(prefixLen, prefixLen);
            matchedAfter.add(prefixLen);
            prefixLen += 1;
          }
          let suffixLen = 0;
          while (
            suffixLen < minBlocks - prefixLen &&
            sameNodeIgnoringId(
              bBlocks[bBlocks.length - 1 - suffixLen],
              aBlocks[aBlocks.length - 1 - suffixLen]
            )
          ) {
            const bi = bBlocks.length - 1 - suffixLen;
            const ai = aBlocks.length - 1 - suffixLen;
            beforeToAfter.set(bi, ai);
            matchedAfter.add(ai);
            suffixLen += 1;
          }

          // 2. Align middle range using weighted LCS over exact content matches
          // (ignoring ephemeral ids) and matching explicit element ids.
          const bStart = prefixLen;
          const bEnd = bBlocks.length - suffixLen;
          const aStart = prefixLen;
          const aEnd = aBlocks.length - suffixLen;
          const m = bEnd - bStart;
          const n = aEnd - aStart;
          const anchors: Array<readonly [number, number]> = [];

          if (m > 0 && n > 0 && m * n <= 250_000) {
            const bIds = bBlocks
              .slice(bStart, bEnd)
              .map((b) =>
                isElementNode(b) && typeof b.id === 'string' && b.id.length > 0
                  ? b.id
                  : null
              );
            const aIds = aBlocks
              .slice(aStart, aEnd)
              .map((a) =>
                isElementNode(a) && typeof a.id === 'string' && a.id.length > 0
                  ? a.id
                  : null
              );
            const bStripped = bBlocks
              .slice(bStart, bEnd)
              .map((b) => stripElementIds(b));
            const aStripped = aBlocks
              .slice(aStart, aEnd)
              .map((a) => stripElementIds(a));
            const bNonEmpty = bBlocks
              .slice(bStart, bEnd)
              .map((b) => !isEmptyTextBlock(b));

            const dp: Uint32Array[] = Array.from(
              { length: m + 1 },
              () => new Uint32Array(n + 1)
            );
            const matchWeight = (i: number, j: number): number => {
              const sameContent = sameValue(bStripped[i], aStripped[j]);
              const sameId = bIds[i] !== null && bIds[i] === aIds[j];
              if (sameContent) {
                return (bNonEmpty[i] ? 10 : 1) + (sameId ? 2 : 0);
              }
              if (sameId) return 5;
              return 0;
            };
            for (let i = m - 1; i >= 0; i -= 1) {
              const row = dp[i];
              const nextRow = dp[i + 1];
              for (let j = n - 1; j >= 0; j -= 1) {
                const w = matchWeight(i, j);
                const diag = w > 0 ? w + nextRow[j + 1] : 0;
                const bestSkip =
                  nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
                row[j] = diag > bestSkip ? diag : bestSkip;
              }
            }
            let i = 0;
            let j = 0;
            while (i < m && j < n) {
              const w = matchWeight(i, j);
              if (w > 0 && dp[i][j] === w + dp[i + 1][j + 1]) {
                anchors.push([bStart + i, aStart + j]);
                beforeToAfter.set(bStart + i, aStart + j);
                matchedAfter.add(aStart + j);
                i += 1;
                j += 1;
              } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                i += 1;
              } else {
                j += 1;
              }
            }
          }

          // 3. Pair unmatched blocks inside each anchor gap (same-type preferred)
          // so modified paragraphs/blocks still inline-diff while keeping matched
          // unchanged blocks intact.
          const gapBounds: Array<readonly [number, number, number, number]> =
            [];
          let prevBi = bStart;
          let prevAi = aStart;
          for (const [bi, ai] of anchors) {
            gapBounds.push([prevBi, bi, prevAi, ai]);
            prevBi = bi + 1;
            prevAi = ai + 1;
          }
          gapBounds.push([prevBi, bEnd, prevAi, aEnd]);

          for (const [gb0, gb1, ga0, ga1] of gapBounds) {
            const gm = gb1 - gb0;
            const gn = ga1 - ga0;
            if (gm <= 0 || gn <= 0) continue;
            const pairCount = Math.min(gm, gn);
            for (let k = 0; k < pairCount; k += 1) {
              const bi = gb0 + k;
              const ai = ga0 + k;
              beforeToAfter.set(bi, ai);
              matchedAfter.add(ai);
            }
          }

          const rootOps: RootDiffOp[] = [];

          // Emit modifications & deletions on existing before blocks.
          for (let bi = 0; bi < bBlocks.length; bi += 1) {
            const ai = beforeToAfter.get(bi);
            if (ai === undefined) {
              rootOps.push({
                index: bi,
                kind: 'delete',
                order: bi * 2 + 1,
                ...(root ? { root } : {}),
              });
            } else if (!sameNodeIgnoringId(bBlocks[bi], aBlocks[ai])) {
              rootOps.push({
                afterBlock: aBlocks[ai],
                beforeBlock: bBlocks[bi],
                index: bi,
                kind: 'modify',
                order: bi * 2 + 1,
                ...(root ? { root } : {}),
              });
            }
          }

          // Emit newly inserted after blocks at their relative position.
          for (let ai = 0; ai < aBlocks.length; ai += 1) {
            if (matchedAfter.has(ai)) continue;
            let targetBeforeIdx = bBlocks.length;
            for (let scanAi = ai + 1; scanAi < aBlocks.length; scanAi += 1) {
              let foundBi = -1;
              for (const [bi, mappedAi] of beforeToAfter) {
                if (mappedAi === scanAi) {
                  foundBi = bi;
                  break;
                }
              }
              if (foundBi !== -1) {
                targetBeforeIdx = foundBi;
                break;
              }
            }
            rootOps.push({
              afterBlock: aBlocks[ai],
              index: targetBeforeIdx,
              kind: 'insert',
              order: targetBeforeIdx * 2,
              ...(root ? { root } : {}),
            });
          }

          rootOps.sort((a, b) => a.order - b.order);
          ops.push(...rootOps);
        }

        if (ops.length === 0) {
          return { conflicts: [], importedCount: 0, status: 'unchanged' };
        }

        const applyOpInTx = (
          tx: Transaction,
          op: RootDiffOp,
          nestedPath?: Path
        ): number => {
          const idxMap = indexMaps.get(op.root ?? '');
          if (!idxMap) return 0;
          const lenBefore =
            op.root === undefined
              ? tx.children().length
              : tx.children(op.root).length;

          if (op.kind === 'modify') {
            const { afterBlock, beforeBlock, root } = op;
            const blockPath = nestedPath ?? [idxMap[op.index]];
            let usedInlineDiff = false;
            if (
              isElementNode(beforeBlock) &&
              isElementNode(afterBlock) &&
              beforeBlock.type === afterBlock.type
            ) {
              const blockPropPatch = nonChildPropsPatch(
                beforeBlock,
                afterBlock
              );
              const hasBlockPropDiff = Object.keys(blockPropPatch).length > 0;
              const sameChildren = sameNodeIgnoringId(
                beforeBlock.children,
                afterBlock.children
              );

              const lockPolicy = editor.getPort(LockPolicyPort);
              if (
                !sameChildren &&
                lockPolicy?.isPathLocked(blockPath, root, {
                  includeDescendants: true,
                }) &&
                !lockPolicy.isPathLocked(blockPath, root) &&
                beforeBlock.children.length === afterBlock.children.length &&
                beforeBlock.children.every((child, i) => {
                  const next = afterBlock.children[i];
                  return (
                    isElementNode(child) &&
                    isElementNode(next) &&
                    child.type === next.type &&
                    !editor.kit.schema.isInline(child.type)
                  );
                })
              ) {
                // A whole-container replacement would also remove its locked
                // descendants. Diff the matching child blocks in place.
                for (let i = beforeBlock.children.length - 1; i >= 0; i--) {
                  const path = [...blockPath, i];
                  const beforeChild = beforeBlock.children[i];
                  const afterChild = afterBlock.children[i];
                  if (
                    !lockPolicy.isPathLocked(path, root) &&
                    !sameNodeIgnoringId(beforeChild, afterChild)
                  ) {
                    applyOpInTx(
                      tx,
                      {
                        ...op,
                        beforeBlock: beforeChild,
                        afterBlock: afterChild,
                      },
                      path
                    );
                  }
                }
                if (hasBlockPropDiff) {
                  tx.setNodeProps(blockPath, blockPropPatch, root);
                }
                usedInlineDiff = true;
              } else if (sameChildren) {
                if (hasBlockPropDiff) {
                  tx.setNodeProps(blockPath, blockPropPatch, root);
                }
                usedInlineDiff = true;
              } else if (
                beforeBlock.children.length > 0 &&
                afterBlock.children.length > 0 &&
                beforeBlock.children.every(isTextNode) &&
                afterBlock.children.every(isTextNode)
              ) {
                const beforeText = getBlockPlainText(beforeBlock);
                const afterText = getBlockPlainText(afterBlock);

                if (beforeText === afterText) {
                  type LeafRun = {
                    readonly end: number;
                    readonly marks: Record<string, unknown>;
                    readonly start: number;
                  };
                  const extractMarks = (
                    leaf: TextNode
                  ): Record<string, unknown> => {
                    const out: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(leaf)) {
                      if (k === 'text' || k === 'authored' || v === undefined) {
                        continue;
                      }
                      out[k] = v;
                    }
                    return out;
                  };
                  const toRuns = (leaves: readonly TextNode[]): LeafRun[] => {
                    const runs: LeafRun[] = [];
                    let off = 0;
                    for (const leaf of leaves) {
                      const nextOff = off + leaf.text.length;
                      if (nextOff > off) {
                        runs.push({
                          end: nextOff,
                          marks: extractMarks(leaf),
                          start: off,
                        });
                      }
                      off = nextOff;
                    }
                    return runs;
                  };
                  const bRuns = toRuns(beforeBlock.children);
                  const aRuns = toRuns(afterBlock.children);
                  const boundarySet = new Set<number>([0, beforeText.length]);
                  for (const r of bRuns) {
                    boundarySet.add(r.start);
                    boundarySet.add(r.end);
                  }
                  for (const r of aRuns) {
                    boundarySet.add(r.start);
                    boundarySet.add(r.end);
                  }
                  const boundaries = [...boundarySet].sort((x, y) => x - y);
                  const marksAt = (
                    runs: readonly LeafRun[],
                    pos: number
                  ): Record<string, unknown> => {
                    for (const r of runs) {
                      if (pos >= r.start && pos < r.end) return r.marks;
                    }
                    return {};
                  };
                  const diffSegments: Array<{
                    readonly end: number;
                    readonly patch: Record<string, unknown>;
                    readonly start: number;
                  }> = [];
                  for (let bIdx = 0; bIdx + 1 < boundaries.length; bIdx += 1) {
                    const segStart = boundaries[bIdx];
                    const segEnd = boundaries[bIdx + 1];
                    if (segEnd <= segStart) continue;
                    const bm = marksAt(bRuns, segStart);
                    const am = marksAt(aRuns, segStart);
                    if (sameValue(bm, am)) continue;
                    const patch: Record<string, unknown> = {};
                    for (const k of Object.keys(bm)) {
                      if (!Object.hasOwn(am, k)) patch[k] = undefined;
                    }
                    for (const [k, v] of Object.entries(am)) {
                      if (!Object.hasOwn(bm, k) || !sameValue(bm[k], v)) {
                        patch[k] = v;
                      }
                    }
                    if (Object.keys(patch).length > 0) {
                      diffSegments.push({
                        end: segEnd,
                        patch,
                        start: segStart,
                      });
                    }
                  }
                  if (diffSegments.length > 0) {
                    const splitAtOffset = (targetOff: number): void => {
                      const liveBlock = getNodeAtDoc(
                        tx.getValue(),
                        blockPath,
                        root
                      );
                      if (!liveBlock || !isElementNode(liveBlock)) return;
                      let acc = 0;
                      for (
                        let li = 0;
                        li < liveBlock.children.length;
                        li += 1
                      ) {
                        const ch = liveBlock.children[li];
                        if (!isTextNode(ch)) continue;
                        const len = ch.text.length;
                        if (targetOff > acc && targetOff < acc + len) {
                          tx.splitLeaf(
                            [...blockPath, li],
                            targetOff - acc,
                            root
                          );
                          return;
                        }
                        acc += len;
                      }
                    };
                    const splitPoints = new Set<number>();
                    for (const seg of diffSegments) {
                      if (seg.start > 0) splitPoints.add(seg.start);
                      if (seg.end < beforeText.length) splitPoints.add(seg.end);
                    }
                    for (const sp of [...splitPoints].sort((x, y) => y - x)) {
                      splitAtOffset(sp);
                    }
                    const liveBlock = getNodeAtDoc(
                      tx.getValue(),
                      blockPath,
                      root
                    );
                    if (liveBlock && isElementNode(liveBlock)) {
                      let acc = 0;
                      for (
                        let li = 0;
                        li < liveBlock.children.length;
                        li += 1
                      ) {
                        const ch = liveBlock.children[li];
                        if (!isTextNode(ch)) continue;
                        const len = ch.text.length;
                        const hit = diffSegments.find(
                          (seg) => acc >= seg.start && acc + len <= seg.end
                        );
                        if (hit && len > 0) {
                          tx.setLeafMarks([...blockPath, li], hit.patch, root);
                        }
                        acc += len;
                      }
                    }
                  }
                  if (hasBlockPropDiff) {
                    tx.setNodeProps(blockPath, blockPropPatch, root);
                  }
                  usedInlineDiff = true;
                } else if (
                  beforeText !== afterText &&
                  beforeBlock.children.length === 1 &&
                  afterBlock.children.length === 1
                ) {
                  const chunks = semanticWordDiff(beforeText, afterText);
                  const hunks: Array<{
                    delLen: number;
                    insStr: string;
                    offset: number;
                  }> = [];
                  let curOffset = 0;
                  let pendingStart = -1;
                  let pendingDel = 0;
                  let pendingIns = '';
                  const flushPending = () => {
                    if (pendingDel > 0 || pendingIns.length > 0) {
                      hunks.push({
                        delLen: pendingDel,
                        insStr: pendingIns,
                        offset: pendingStart,
                      });
                    }
                    pendingStart = -1;
                    pendingDel = 0;
                    pendingIns = '';
                  };
                  for (const [diffOp, text] of chunks) {
                    if (diffOp === DiffOp.Equal) {
                      flushPending();
                      curOffset += text.length;
                    } else if (diffOp === DiffOp.Delete) {
                      if (pendingStart === -1) pendingStart = curOffset;
                      pendingDel += text.length;
                      curOffset += text.length;
                    } else if (diffOp === DiffOp.Insert) {
                      if (pendingStart === -1) pendingStart = curOffset;
                      pendingIns += text;
                    }
                  }
                  flushPending();

                  // Apply hunks in reverse offset order, inserting at offset + delLen before deleting at offset
                  // so earlier offsets on [...blockPath, 0] stay valid and deleted text precedes inserted text.
                  for (let h = hunks.length - 1; h >= 0; h -= 1) {
                    const hunk = hunks[h];
                    if (hunk.insStr.length > 0) {
                      tx.insertText(
                        [...blockPath, 0],
                        hunk.offset + hunk.delLen,
                        hunk.insStr,
                        root
                      );
                    }
                    if (hunk.delLen > 0) {
                      tx.deleteText(
                        [...blockPath, 0],
                        hunk.offset,
                        hunk.delLen,
                        root
                      );
                    }
                  }
                  if (hasBlockPropDiff) {
                    tx.setNodeProps(blockPath, blockPropPatch, root);
                  }
                  usedInlineDiff = true;
                }
              } else {
                // Inline elements (e.g. links): diff wrap, unwrap, and inline element prop updates
                // when plain text matches and every element child is an inline container of text.
                const beforeText = getBlockPlainText(beforeBlock);
                const afterText = getBlockPlainText(afterBlock);
                const isInlineLeafChildren = (list: readonly Descendant[]) =>
                  list.every(
                    (ch) =>
                      isTextNode(ch) ||
                      (isElementNode(ch) &&
                        ch.children.length > 0 &&
                        ch.children.every(isTextNode))
                  );
                if (
                  beforeText === afterText &&
                  beforeText.length > 0 &&
                  isInlineLeafChildren(beforeBlock.children) &&
                  isInlineLeafChildren(afterBlock.children)
                ) {
                  type InlineSpan = {
                    readonly childIdx: number;
                    readonly end: number;
                    readonly node: ElementNode;
                    readonly start: number;
                    readonly type: string;
                  };
                  const collectInlines = (
                    list: readonly Descendant[]
                  ): InlineSpan[] => {
                    const spans: InlineSpan[] = [];
                    let off = 0;
                    for (let ci = 0; ci < list.length; ci += 1) {
                      const ch = list[ci];
                      if (isTextNode(ch)) {
                        off += ch.text.length;
                      } else if (isElementNode(ch)) {
                        const len = getBlockPlainText(ch).length;
                        spans.push({
                          childIdx: ci,
                          end: off + len,
                          node: ch,
                          start: off,
                          type: ch.type,
                        });
                        off += len;
                      }
                    }
                    return spans;
                  };
                  const beforeInlines = collectInlines(beforeBlock.children);
                  const afterInlines = collectInlines(afterBlock.children);
                  const matchedAfterInlines = new Set<number>();
                  const matchedBeforeInlines = new Set<number>();
                  const propUpdates: Array<{
                    readonly childIdx: number;
                    readonly patch: Record<string, unknown>;
                  }> = [];
                  let inlineChildrenCompatible = true;
                  for (let bi = 0; bi < beforeInlines.length; bi += 1) {
                    const bSpan = beforeInlines[bi];
                    const ai = afterInlines.findIndex(
                      (aSpan, idx) =>
                        !matchedAfterInlines.has(idx) &&
                        aSpan.start === bSpan.start &&
                        aSpan.end === bSpan.end &&
                        aSpan.type === bSpan.type
                    );
                    if (ai !== -1) {
                      matchedBeforeInlines.add(bi);
                      matchedAfterInlines.add(ai);
                      const aSpan = afterInlines[ai];
                      if (
                        !sameNodeIgnoringId(
                          bSpan.node.children,
                          aSpan.node.children
                        )
                      ) {
                        inlineChildrenCompatible = false;
                        break;
                      }
                      const inlinePatch = nonChildPropsPatch(
                        bSpan.node,
                        aSpan.node
                      );
                      if (Object.keys(inlinePatch).length > 0) {
                        propUpdates.push({
                          childIdx: bSpan.childIdx,
                          patch: inlinePatch,
                        });
                      }
                    }
                  }
                  const toUnwrap = beforeInlines.filter(
                    (_, idx) => !matchedBeforeInlines.has(idx)
                  );
                  const toWrap = afterInlines.filter(
                    (_, idx) => !matchedAfterInlines.has(idx)
                  );
                  if (inlineChildrenCompatible) {
                    for (const upd of propUpdates) {
                      tx.setNodeProps(
                        [...blockPath, upd.childIdx],
                        upd.patch,
                        root
                      );
                    }
                    for (const u of toUnwrap) {
                      tx.nodes.unwrap({ at: [...blockPath, u.childIdx], root });
                    }
                    const sortedWraps = [...toWrap].sort(
                      (a, b) => b.start - a.start
                    );
                    let wrapsOk = true;
                    for (const w of sortedWraps) {
                      const splitAtOffset = (targetOff: number): void => {
                        const liveBlock = getNodeAtDoc(
                          tx.getValue(),
                          blockPath,
                          root
                        );
                        if (!liveBlock || !isElementNode(liveBlock)) return;
                        let acc = 0;
                        for (
                          let ci = 0;
                          ci < liveBlock.children.length;
                          ci += 1
                        ) {
                          const ch = liveBlock.children[ci];
                          const len = getBlockPlainText(ch).length;
                          if (
                            isTextNode(ch) &&
                            targetOff > acc &&
                            targetOff < acc + len
                          ) {
                            tx.splitLeaf(
                              [...blockPath, ci],
                              targetOff - acc,
                              root
                            );
                            return;
                          }
                          acc += len;
                        }
                      };
                      splitAtOffset(w.end);
                      splitAtOffset(w.start);
                      const liveBlock = getNodeAtDoc(
                        tx.getValue(),
                        blockPath,
                        root
                      );
                      if (!liveBlock || !isElementNode(liveBlock)) {
                        wrapsOk = false;
                        break;
                      }
                      let acc = 0;
                      let targetCi = -1;
                      for (
                        let ci = 0;
                        ci < liveBlock.children.length;
                        ci += 1
                      ) {
                        const ch = liveBlock.children[ci];
                        const len = getBlockPlainText(ch).length;
                        if (
                          isTextNode(ch) &&
                          acc === w.start &&
                          acc + len === w.end
                        ) {
                          targetCi = ci;
                          break;
                        }
                        acc += len;
                      }
                      if (targetCi === -1) {
                        wrapsOk = false;
                        break;
                      }
                      const wrapperProps: Record<string, unknown> = {};
                      for (const [k, v] of Object.entries(w.node)) {
                        if (
                          k === 'children' ||
                          k === 'authored' ||
                          k === 'id'
                        ) {
                          continue;
                        }
                        wrapperProps[k] = cloneValue(v);
                      }
                      tx.nodes.wrap(
                        {
                          ...wrapperProps,
                          children: [],
                          type: w.node.type,
                        },
                        { at: [...blockPath, targetCi], root }
                      );
                    }
                    if (wrapsOk) {
                      if (hasBlockPropDiff) {
                        tx.setNodeProps(blockPath, blockPropPatch, root);
                      }
                      usedInlineDiff = true;
                    }
                  }
                }
              }
            }
            if (!usedInlineDiff) {
              const parent = blockPath.slice(0, -1);
              const index = blockPath.at(-1);
              if (index === undefined) return 0;
              tx.removeNodes(parent, index, 1, root);
              tx.insertNodes(parent, index, [cloneValue(afterBlock)], root);
            }
          } else if (op.kind === 'delete') {
            const index = idxMap[op.index];
            tx.removeNodes([], index, 1, op.root);
          } else if (op.kind === 'insert') {
            const targetIdx = idxMap[op.index];
            const clamped = Math.max(0, Math.min(targetIdx, lenBefore));
            tx.insertNodes([], clamped, [cloneValue(op.afterBlock)], op.root);
          }

          const lenAfter =
            op.root === undefined
              ? tx.children().length
              : tx.children(op.root).length;
          return lenAfter - lenBefore;
        };

        const updateIndexMap = (op: RootDiffOp, delta: number): void => {
          if (delta === 0) return;
          const idxMap = indexMaps.get(op.root ?? '');
          if (!idxMap) return;
          const startK = op.kind === 'insert' ? op.index : op.index + 1;
          for (let k = startK; k < idxMap.length; k += 1) {
            idxMap[k] += delta;
          }
        };

        let importedCount = 0;
        if (input.granularity === 'block') {
          const ids: string[] = [];
          let refused = false;
          for (const op of ops) {
            let opChangeId = '';
            let opDelta = 0;
            const committed = editor.tx(
              (tx) => {
                opChangeId = tx.authored.propose(
                  input.data ? { data: input.data } : undefined
                );
                opDelta = applyOpInTx(tx, op);
              },
              { merge: false, origin: 'authored:comparison', save: true }
            );
            if (committed !== null) {
              updateIndexMap(op, opDelta);
              importedCount += 1;
              if (opChangeId) ids.push(opChangeId);
            } else if (
              EDITOR_INTERNALS.get(editor)?.getLastRefusal?.() !== undefined
            ) {
              refused = true;
            }
          }
          if (importedCount === 0) {
            if (refused) return { status: 'blocked', reason: 'dependency' };
            return {
              conflicts: [],
              ids: [],
              importedCount: 0,
              status: 'unchanged',
            };
          }
          return {
            conflicts: [],
            ids,
            importedCount,
            status: 'applied',
          };
        }

        let docChangeId = '';
        const committed = editor.tx(
          (tx) => {
            docChangeId = tx.authored.propose(
              input.data ? { data: input.data } : undefined
            );
            for (const op of ops) {
              const opDelta = applyOpInTx(tx, op);
              updateIndexMap(op, opDelta);
              importedCount += 1;
            }
          },
          { origin: 'authored:comparison', save: true }
        );

        if (committed === null || importedCount === 0) {
          return {
            conflicts: [],
            ids: [],
            importedCount: 0,
            status: 'unchanged',
          };
        }
        return {
          conflicts: [],
          ids: docChangeId ? [docChangeId] : [],
          importedCount,
          status: 'applied',
        };
      },
      reviewOf: (node: unknown): AuthoredReview => {
        const readDoc = editor.read.value();
        const { preView, rawDoc } = readPreAuthoredView(editor);
        const viewMode = getPort()?.getViewMode() ?? 'raw';
        const docIndex = getOrBuildAuthoredDocIndex(
          rawDoc,
          readDoc,
          preView,
          viewMode
        );
        return computeAuthoredReview(
          rawDoc,
          readDoc,
          docIndex.suggestions,
          viewMode,
          node,
          docIndex.maskedBlocks,
          docIndex
        );
      },
      setMode: (mode: 'editing' | 'suggesting') => getPort()?.setMode(mode),
      setView: (next: AuthoredView): void => {
        if (isEditorViewComposing(editor)) {
          PENDING_AUTHORED_VIEW.set(editor, next);
          if (!PENDING_COMP_UNSUB.has(editor)) {
            const unsub = onEditorViewCompositionEnd(editor, () => {
              const deferred = PENDING_AUTHORED_VIEW.get(editor);
              if (deferred === undefined) return;
              PENDING_AUTHORED_VIEW.delete(editor);
              queueMicrotask(() => {
                if (!isEditorViewComposing(editor)) {
                  applyAuthoredViewImmediate(editor, deferred);
                }
              });
            });
            PENDING_COMP_UNSUB.set(editor, unsub);
          }
          return;
        }
        PENDING_AUTHORED_VIEW.delete(editor);
        applyAuthoredViewImmediate(editor, next);
      },
      setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') =>
        getPort()?.setViewMode(viewMode),
      subscribeRefusals: (
        listener: (refusal: AuthoredRefusal) => void
      ): (() => void) => getPort()?.subscribeRefusals?.(listener) ?? (() => {}),
      view: (): AuthoredView => {
        const viewAuthored = getEditorViewAuthored(editor);
        if (viewAuthored) return viewAuthored;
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
        target: AuthoredViewBlockTarget
      ): readonly AuthoredViewBlock[] => {
        const { allItems } = getGroupsCache();
        const viewRoot = editor.read.view.root() ?? 'main';
        const children = editor.read.children();
        const rawDoc = getRawDocumentValue(editor);
        const rawChildren =
          viewRoot === 'main'
            ? rawDoc.children
            : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
              ? rawDoc.roots[viewRoot]
              : [];
        const viewMode =
          getEditorViewAuthored(editor)?.preview ??
          getPort()?.getViewMode?.() ??
          'raw';
        const isPreview = viewMode !== 'raw';
        const rawToProjIdx = new Map<number, number>();
        for (let pi = 0; pi < children.length; pi += 1) {
          const ri = resolveRawBlockIndex(children[pi], rawChildren);
          if (ri >= 0 && !rawToProjIdx.has(ri)) {
            rawToProjIdx.set(ri, pi);
          }
        }
        const resolveProjIdx = (rawIdx: number): number | null => {
          const mapped = rawToProjIdx.get(rawIdx);
          if (mapped !== undefined) return mapped;
          if (isPreview) {
            const rawNode = rawChildren[rawIdx];
            if (rawNode && isElementNode(rawNode)) {
              const entries = getAuthoredEntries(rawNode);
              const omitted =
                viewMode === 'accepted'
                  ? entries.some((m) => m.kind === 'insert')
                  : entries.some((m) => m.kind === 'delete');
              const mergedIntoPrev =
                !omitted &&
                ((viewMode === 'accepted' &&
                  entries.some((m) => m.kind === 'split')) ||
                  (viewMode === 'proposed' &&
                    entries.some((m) => m.kind === 'join')));
              if (mergedIntoPrev) {
                for (let prev = rawIdx - 1; prev >= 0; prev -= 1) {
                  const prevMapped = rawToProjIdx.get(prev);
                  if (prevMapped !== undefined) return prevMapped;
                }
              }
            }
            return null;
          }
          return rawIdx >= 0 && rawIdx < children.length ? rawIdx : null;
        };
        const projIndices = new Set<number>();
        const visibleProjIndices = new Set<number>();
        const addRawBlockIdx = (rawIdx: number, visible = true) => {
          const p = resolveProjIdx(rawIdx);
          if (p !== null && p >= 0 && p < children.length) {
            projIndices.add(p);
            if (visible) visibleProjIndices.add(p);
          }
        };
        const addFromChange = (s: AuthoredChange) => {
          const hiddenInPreview =
            isPreview &&
            ((viewMode === 'accepted' && s.kind === 'insert') ||
              (viewMode === 'proposed' && s.kind === 'delete'));
          const visible = !hiddenInPreview;
          const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
          if (
            primaryRoot === viewRoot &&
            Array.isArray(s.path) &&
            s.path.length > 0
          ) {
            addRawBlockIdx(s.path[0], visible);
          }
          if (s.ranges) {
            for (const r of s.ranges) {
              const rRoot = SelectionApi.root(r) ?? 'main';
              if (rRoot !== viewRoot) continue;
              const lo = Math.min(
                r.anchor.path[0] ?? 0,
                r.focus.path[0] ?? r.anchor.path[0] ?? 0
              );
              const hi = Math.max(
                r.anchor.path[0] ?? 0,
                r.focus.path[0] ?? r.anchor.path[0] ?? 0
              );
              for (let b = lo; b <= hi; b += 1) {
                addRawBlockIdx(b, visible);
              }
            }
          }
        };
        if ('changeId' in target) {
          for (const s of allItems) {
            if (s.id === target.changeId) addFromChange(s);
          }
        } else if ('groupId' in target) {
          for (const s of allItems) {
            const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
            if (gId === target.groupId || s.id === target.groupId) {
              addFromChange(s);
            }
          }
        } else if ('range' in target) {
          const { range } = target;
          if (range?.anchor?.path && range?.focus?.path) {
            const rRoot = SelectionApi.root(range) ?? 'main';
            if (rRoot === viewRoot) {
              const lo = Math.min(
                range.anchor.path[0] ?? 0,
                range.focus.path[0] ?? 0
              );
              const hi = Math.max(
                range.anchor.path[0] ?? 0,
                range.focus.path[0] ?? 0
              );
              for (let b = lo; b <= hi; b += 1) {
                addRawBlockIdx(b, true);
              }
            }
          }
        }
        const sorted = [...projIndices].sort((a, b) => a - b);
        const rootOpt = viewRoot === 'main' ? undefined : viewRoot;
        return Object.freeze(
          sorted.map((projIdx) => {
            const block = children[projIdx];
            const rawKey =
              editor.read.key(block) ??
              editor.read.key([projIdx]) ??
              (isElementNode(block) && typeof block.id === 'string' && block.id
                ? block.id
                : `block-${projIdx}`);
            const ranges = visibleProjIndices.has(projIdx)
              ? Object.freeze([resolveNodeLeafRange(block, [projIdx], rootOpt)])
              : Object.freeze([]);
            return Object.freeze({
              ...(isElementNode(block) &&
              typeof block.id === 'string' &&
              block.id
                ? { id: block.id }
                : {}),
              key: String(rawKey),
              path: [projIdx],
              ranges,
            });
          })
        );
      },
    };
  },
  capabilities: (options) => [createAuthoredCapability(options)],
  commands: ({ around, editor }) => {
    const getPort = () =>
      editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
    const mergeNeighborsInTx = (
      tx: Transaction,
      parentPath: Path,
      aroundIdx: number,
      root?: string
    ) => {
      const mergePair = (leftIdx: number) => {
        const parent = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (!parent || !isElementNode(parent)) return;
        if (leftIdx < 0 || leftIdx + 1 >= parent.children.length) return;
        const left = parent.children[leftIdx];
        const rightIdx = leftIdx + 1;
        let right = parent.children[rightIdx];
        if (
          left &&
          isElementNode(left) &&
          right &&
          isTextNode(right) &&
          right.text.length === 0 &&
          getAuthoredEntries(right).length === 0 &&
          rightIdx + 1 < parent.children.length
        ) {
          const afterEmpty = parent.children[rightIdx + 1];
          if (
            afterEmpty &&
            isElementNode(afterEmpty) &&
            afterEmpty.type === left.type &&
            (left.type === 'link' ||
              left.type === 'a' ||
              editor.kit.schema.isInline(left.type))
          ) {
            tx.removeNodes(parentPath, rightIdx, 1, root);
            const updatedParent = getNodeAtDoc(tx.getValue(), parentPath, root);
            if (!updatedParent || !isElementNode(updatedParent)) return;
            right = updatedParent.children[rightIdx];
          }
        }
        if (
          left &&
          right &&
          isElementNode(left) &&
          isElementNode(right) &&
          left.type === right.type &&
          (left.type === 'link' ||
            left.type === 'a' ||
            editor.kit.schema.isInline(left.type))
        ) {
          const leftUrl = (left as Record<string, unknown>).url;
          const rightUrl = (right as Record<string, unknown>).url;
          if (sameValue(leftUrl, rightUrl)) {
            const leftChildCount = left.children.length;
            const leftPath = [...parentPath, leftIdx];
            const rightChildren = cloneValue(right.children);
            const stripCut = (n: ElementNode) =>
              getAuthoredEntries(n).filter((m) => m.cut === undefined);
            const nextLeftAuthored = stripCut(left);
            tx.setNodeProps(
              leftPath,
              {
                authored:
                  nextLeftAuthored.length > 0 ? nextLeftAuthored : undefined,
              },
              root
            );
            if (rightChildren.length > 0) {
              tx.insertNodes(leftPath, leftChildCount, rightChildren, root);
            }
            tx.removeNodes(parentPath, leftIdx + 1, 1, root);
            if (leftChildCount > 0) {
              mergeNeighborsInTx(
                tx,
                leftPath,
                Math.max(0, leftChildCount - 1),
                root
              );
            }
            return;
          }
        }
        if (
          !left ||
          !right ||
          !isTextNode(left) ||
          !isTextNode(right) ||
          !sameAllLeafProps(left, right)
        ) {
          return;
        }
        tx.joinNodes([...parentPath, leftIdx + 1], root);
      };
      mergePair(aroundIdx);
      if (aroundIdx > 0) mergePair(aroundIdx - 1);
    };

    const decideInlineBatch = (
      actionForMark: (
        mark: Record<string, unknown>
      ) => 'accept' | 'reject' | null,
      intent: 'decide' | 'withdraw',
      groupIdByChangeId?: ReadonlyMap<string, string>
    ): {
      readonly appliedIds: readonly string[];
      readonly outcomeById: ReadonlyMap<string, AuthoredOutcome>;
      readonly refused?: boolean;
    } => {
      if (editor.read.readOnly()) {
        return { appliedIds: [], outcomeById: new Map() };
      }
      const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
      const appliedIds: string[] = [];
      const seenApplied = new Set<string>();
      const appliedVerdictOutcomes = new Map<string, AuthoredOutcome>();
      const matchesMark = (mark: Record<string, unknown>): boolean =>
        actionForMark(mark) !== null;
      const recordAppliedMark = (
        mark: Record<string, unknown>,
        overrideAction?: 'accept' | 'reject'
      ) => {
        const resolvedAction = overrideAction ?? actionForMark(mark);
        if (!resolvedAction) return;
        const outcome: AuthoredOutcome =
          resolvedAction === 'accept' ? 'accepted' : 'rejected';
        const cid = getMarkChangeId(mark);
        if (cid && !seenApplied.has(cid)) {
          seenApplied.add(cid);
          appliedIds.push(cid);
        }
        if (cid && isSafeObjectKey(cid)) {
          appliedVerdictOutcomes.set(cid, outcome);
          const mappedGroupId = groupIdByChangeId?.get(cid);
          if (mappedGroupId && isSafeObjectKey(mappedGroupId)) {
            appliedVerdictOutcomes.set(mappedGroupId, outcome);
          }
        }
        const gid =
          typeof mark.groupId === 'string' && mark.groupId.length > 0
            ? mark.groupId
            : undefined;
        if (gid && isSafeObjectKey(gid)) {
          appliedVerdictOutcomes.set(gid, outcome);
        }
      };
      const recordMatchedSubtree = (node: Descendant) => {
        for (const m of getAuthoredEntries(node)) {
          const act = actionForMark(m);
          if (act !== null) recordAppliedMark(m, act);
        }
        if (isElementNode(node)) {
          for (const child of node.children) {
            recordMatchedSubtree(child);
          }
        }
      };

      const collectRootNames = (
        doc: DocumentValue
      ): Array<string | undefined> => {
        const out: Array<string | undefined> = [undefined];
        if (doc.roots) {
          for (const rk of Object.keys(doc.roots)) {
            if (isSafeObjectKey(rk) && Object.hasOwn(doc.roots, rk)) {
              out.push(rk);
            }
          }
        }
        return out;
      };

      const getRootList = (
        doc: DocumentValue,
        root: string | undefined
      ): readonly Descendant[] =>
        root && doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : doc.children;

      const walkDocPostOrder = (
        doc: DocumentValue,
        visit: (node: Descendant, path: Path, root: string | undefined) => void
      ) => {
        const walk = (
          nodes: readonly Descendant[],
          prefix: Path,
          root: string | undefined
        ) => {
          for (let i = nodes.length - 1; i >= 0; i -= 1) {
            const node = nodes[i];
            const path = [...prefix, i];
            if (isElementNode(node)) {
              walk(node.children, path, root);
            }
            visit(node, path, root);
          }
        };
        for (const r of collectRootNames(doc)) {
          walk(getRootList(doc, r), [], r);
        }
      };

      const walkDocPreOrder = (
        doc: DocumentValue,
        visit: (
          node: Descendant,
          path: Path,
          root: string | undefined
        ) => boolean | void
      ) => {
        const walk = (
          nodes: readonly Descendant[],
          prefix: Path,
          root: string | undefined
        ) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            const path = [...prefix, i];
            const stop = visit(node, path, root);
            if (stop === true) continue;
            if (isElementNode(node)) {
              walk(node.children, path, root);
            }
          }
        };
        for (const r of collectRootNames(doc)) {
          walk(getRootList(doc, r), [], r);
        }
      };

      const findNodeWithEndKey = (
        doc: DocumentValue,
        root: string | undefined,
        splitKey: string
      ): { readonly node: ElementNode; readonly path: Path } | null => {
        let hit: { readonly node: ElementNode; readonly path: Path } | null =
          null;
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            if (hit) return;
            const node = nodes[i];
            const path = [...prefix, i];
            if (isElementNode(node)) {
              if (
                getAuthoredEntries(node).some(
                  (m) => m.kind === 'end' && m.key === splitKey
                )
              ) {
                hit = { node, path };
                return;
              }
              walk(node.children, path);
            }
          }
        };
        walk(getRootList(doc, root), []);
        return hit;
      };

      const findKeptSiblingAfter = (
        doc: DocumentValue,
        sourcePath: Path,
        root: string | undefined
      ): Path | null => {
        if (sourcePath.length === 0) return null;
        const parentPath = sourcePath.slice(0, -1);
        const startIdx = (sourcePath.at(-1) ?? 0) + 1;
        const siblings =
          parentPath.length === 0
            ? getRootList(doc, root)
            : (() => {
                const p = getNodeAtDoc(doc, parentPath, root);
                return p && isElementNode(p) ? p.children : [];
              })();
        for (let i = startIdx; i < siblings.length; i += 1) {
          const sib = siblings[i];
          if (isElementNode(sib) && !isStruckNode(sib)) {
            return [...parentPath, i];
          }
        }
        return null;
      };

      const findPrecedingSurvivingSibling = (
        doc: DocumentValue,
        blockPath: Path,
        root: string | undefined
      ): Path | null => {
        if (blockPath.length === 0) return null;
        const parentPath = blockPath.slice(0, -1);
        const startIdx = (blockPath.at(-1) ?? 0) - 1;
        const siblings =
          parentPath.length === 0
            ? getRootList(doc, root)
            : (() => {
                const p = getNodeAtDoc(doc, parentPath, root);
                return p && isElementNode(p) ? p.children : [];
              })();
        for (let i = startIdx; i >= 0; i -= 1) {
          const sib = siblings[i];
          if (isElementNode(sib) && !isStruckNode(sib)) {
            return [...parentPath, i];
          }
        }
        return null;
      };

      const joinBlockIntoTarget = (
        tx: Transaction,
        targetPath: Path,
        sourcePath: Path,
        root: string | undefined,
        carryEnds: ReadonlyArray<Record<string, unknown>>
      ) => {
        const curDoc = tx.getValue();
        const targetNode = getNodeAtDoc(curDoc, targetPath, root);
        const sourceNode = getNodeAtDoc(curDoc, sourcePath, root);
        if (
          !targetNode ||
          !sourceNode ||
          !isElementNode(targetNode) ||
          !isElementNode(sourceNode)
        ) {
          return;
        }
        const targetParent = targetPath.slice(0, -1);
        const sourceParent = sourcePath.slice(0, -1);
        const targetIdx = targetPath.at(-1) ?? 0;
        const sourceIdx = sourcePath.at(-1) ?? 0;
        const joinChildIdx = targetNode.children.length;

        if (carryEnds.length > 0) {
          const targetMarks = getAuthoredEntries(targetNode);
          tx.setNodeProps(
            targetPath,
            { authored: [...targetMarks, ...carryEnds] },
            root
          );
        }

        const sourceHasUnmatchedDelete = getAuthoredEntries(sourceNode).some(
          (m) => m.kind === 'delete' && !matchesMark(m)
        );
        const directlyAdjacent =
          pathEquals(targetParent, sourceParent) && sourceIdx === targetIdx + 1;

        if (directlyAdjacent && !sourceHasUnmatchedDelete) {
          tx.joinNodes(sourcePath, root);
        } else {
          const clonedChildren = cloneValue(sourceNode.children);
          if (clonedChildren.length > 0) {
            tx.insertNodes(targetPath, joinChildIdx, clonedChildren, root);
          }
          tx.removeNodes(sourceParent, sourceIdx, 1, root);
        }

        if (joinChildIdx > 0) {
          mergeNeighborsInTx(
            tx,
            targetPath,
            Math.max(0, joinChildIdx - 1),
            root
          );
        }
      };

      let txOrigin: string = 'authored:decide';
      const runBatch = () =>
        targetEditor.tx(
          (tx) => {
            const rejectedInsertions = new Set<string>();
            // A cross-block move can share a change ID without replacing text in place.
            const replacementKey = (id: string, path: Path, root?: string) =>
              JSON.stringify([root, path.slice(0, -1), id]);
            // Phase 1: Whole-node removals (accept delete, reject insert).
            // Collect highest removable ancestors so deleting a table/row/cell removes its entire subtree once.
            const toRemove: Array<{
              readonly path: Path;
              readonly removedByAccept: boolean;
              readonly root?: string;
            }> = [];
            walkDocPreOrder(tx.getValue(), (node, path, root) => {
              if (
                isTableElement(node) &&
                node.children.length &&
                node.children.every((row) =>
                  getAuthoredEntries(row).some(
                    (m) => m.kind === 'delete' && actionForMark(m) === 'accept'
                  )
                )
              ) {
                recordMatchedSubtree(node);
                toRemove.push({ path, removedByAccept: true, root });
                return true;
              }
              const entries = getAuthoredEntries(node);
              if (entries.length === 0) return false;
              const matched = entries.filter(matchesMark);
              if (matched.length === 0) return false;
              const removeByAccept = matched.some(
                (m) => actionForMark(m) === 'accept' && m.kind === 'delete'
              );
              let removeByReject = false;
              for (const m of matched) {
                if (m.kind !== 'insert' || actionForMark(m) !== 'reject') {
                  continue;
                }
                removeByReject = true;
                const id = getMarkChangeId(m);
                if (intent === 'decide' && id && isTextNode(node)) {
                  rejectedInsertions.add(replacementKey(id, path, root));
                }
              }
              if (removeByAccept || removeByReject) {
                recordMatchedSubtree(node);
                toRemove.push({
                  path,
                  removedByAccept: removeByAccept,
                  root,
                });
                // Skip descendants because the whole subtree is removed.
                return true;
              }
              return false;
            });

            const donatedFirstIds = new Map<
              string,
              {
                readonly donorDeleteIds: ReadonlySet<string>;
                readonly donorId: string;
                readonly parentPath: Path;
                readonly root?: string;
              }
            >();
            const preRemoveDoc = tx.getValue();
            const movedIds = movedElementIds(
              preRemoveDoc.children,
              (mark) => actionForMark(mark) === 'accept'
            );
            for (const item of toRemove) {
              if (!item.removedByAccept) continue;
              if ((item.path.at(-1) ?? -1) !== 0) continue;
              const parentPath = item.path.slice(0, -1);
              const containerKey = `${item.root ?? ''}:${parentPath.join(',')}`;
              if (donatedFirstIds.has(containerKey)) continue;
              const firstNode = getNodeAtDoc(
                preRemoveDoc,
                item.path,
                item.root
              );
              if (!firstNode || !isElementNode(firstNode)) continue;
              const rawId = firstNode.id;
              if (typeof rawId !== 'string' || rawId.length === 0) continue;
              const donorDeleteIds = new Set<string>();
              for (const m of getAuthoredEntries(firstNode)) {
                if (m.kind === 'delete' && actionForMark(m) === 'accept') {
                  const cid = getMarkChangeId(m);
                  if (cid) donorDeleteIds.add(cid);
                }
              }
              donatedFirstIds.set(containerKey, {
                donorDeleteIds,
                donorId: rawId,
                parentPath,
                ...(item.root !== undefined ? { root: item.root } : {}),
              });
            }

            const findFirstLeafInNode = (
              node: Descendant,
              prefix: Path
            ): Path | null => {
              if (isTextNode(node)) return prefix;
              for (let ci = 0; ci < node.children.length; ci += 1) {
                const hit = findFirstLeafInNode(node.children[ci], [
                  ...prefix,
                  ci,
                ]);
                if (hit) return hit;
              }
              return null;
            };

            const selectionWasInsideTopBlock = (
              sel: Selection | null,
              blockIdx: number,
              root?: string
            ): boolean => {
              if (!sel) return false;
              const selRoot =
                'root' in sel &&
                typeof sel.root === 'string' &&
                sel.root !== 'main'
                  ? sel.root
                  : undefined;
              const itemRoot =
                typeof root === 'string' && root !== 'main' ? root : undefined;
              if (selRoot !== itemRoot) return false;
              if (sel.kind === 'text') {
                return (
                  sel.anchor.path[0] === blockIdx ||
                  sel.focus.path[0] === blockIdx
                );
              }
              if (sel.kind === 'node') {
                return sel.paths.some((p) => p[0] === blockIdx);
              }
              if (sel.kind === 'grid') {
                const { tablePath } = sel as unknown as {
                  readonly tablePath?: Path;
                };
                return Array.isArray(tablePath) && tablePath[0] === blockIdx;
              }
              return false;
            };

            // Apply removals in reverse document order so earlier indices stay valid.
            toRemove.reverse();
            for (const item of toRemove) {
              const curDoc = tx.getValue();
              const target = getNodeAtDoc(curDoc, item.path, item.root);
              if (!target || item.path.length === 0) continue;
              const parentPath = item.path.slice(0, -1);
              const idx = item.path.at(-1) ?? 0;
              const selBeforeRemove =
                parentPath.length === 0 && item.removedByAccept
                  ? tx.selection()
                  : null;
              const shouldPlaceAtNextBlock =
                parentPath.length === 0 &&
                item.removedByAccept &&
                selectionWasInsideTopBlock(selBeforeRemove, idx, item.root);
              if (parentPath.length === 0) {
                const rootNodes = getRootList(curDoc, item.root);
                if (rootNodes.length <= 1) {
                  tx.removeNodes([], idx, 1, item.root);
                  if (
                    item.removedByAccept &&
                    (!item.root || item.root === 'main') &&
                    // A shared replacement line needs an identity before peers can type into it.
                    (targetEditor.kit.schema.rootMin ??
                      (targetEditor.kit.pluginsByKey.get('sync')?.options
                        .transport
                        ? 1
                        : 0)) >= 1
                  ) {
                    const fallbackType =
                      targetEditor.kit.schema.rootConstraint?.prefix[0]?.type ??
                      'paragraph';
                    const donatedId = donatedFirstIds.get(
                      `${item.root ?? ''}:`
                    )?.donorId;
                    tx.insertNodes(
                      [],
                      0,
                      [
                        {
                          ...(donatedId ? { id: donatedId } : {}),
                          children: [{ text: '' }],
                          type: fallbackType,
                        },
                      ],
                      item.root
                    );
                    tx.setSelection(
                      makeCollapsedTextSel(
                        { offset: 0, path: [0, 0] },
                        item.root
                      )
                    );
                  } else {
                    tx.setSelection(null);
                  }
                  continue;
                }
              } else {
                const parent = getNodeAtDoc(curDoc, parentPath, item.root);
                if (
                  parent &&
                  isElementNode(parent) &&
                  parent.children.length <= 1
                ) {
                  if (isTextNode(target)) {
                    if (target.text.length > 0) {
                      tx.deleteText(
                        item.path,
                        0,
                        target.text.length,
                        item.root
                      );
                    }
                    // Clear all formatting marks too so an emptied bold line stays plain.
                    const clearPatch: Record<string, unknown> = {
                      authored: undefined,
                    };
                    for (const k of Object.keys(target)) {
                      if (k !== 'text' && isSafeObjectKey(k)) {
                        clearPatch[k] = undefined;
                      }
                    }
                    tx.setNodeProps(item.path, clearPatch, item.root);
                  } else {
                    const { schema } = targetEditor.kit;
                    const def = schema.element(parent.type) as
                      | {
                          readonly content?: string;
                          readonly defaultChild?: string;
                        }
                      | undefined;
                    let fallbackChild: Descendant | undefined;
                    if (def?.defaultChild || def?.content) {
                      const candidate = schema.createDefaultChild(
                        parent.type
                      ) as Descendant | undefined;
                      if (
                        candidate &&
                        (isTextNode(candidate) || isElementNode(candidate))
                      ) {
                        fallbackChild = candidate;
                      }
                    }
                    if (!fallbackChild) {
                      const isBlockContainer =
                        parent.type === 'blockquote' ||
                        parent.type === 'callout' ||
                        parent.type === 'td' ||
                        parent.type === 'th' ||
                        parent.type === 'table-cell' ||
                        parent.type === 'tableCell' ||
                        parent.type === 'tableHeaderCell' ||
                        parent.type === 'li' ||
                        parent.type === 'list_item' ||
                        parent.type === 'column';
                      if (parent.type === 'table') {
                        fallbackChild = {
                          children: [
                            {
                              children: [
                                {
                                  children: [{ text: '' }],
                                  type: 'paragraph',
                                },
                              ],
                              type: 'td',
                            },
                          ],
                          type: 'tr',
                        };
                      } else if (parent.type === 'tr') {
                        fallbackChild = {
                          children: [
                            { children: [{ text: '' }], type: 'paragraph' },
                          ],
                          type: 'td',
                        };
                      } else if (isBlockContainer || isElementNode(target)) {
                        fallbackChild = {
                          children: [{ text: '' }],
                          type: 'paragraph',
                        };
                      } else {
                        fallbackChild = { text: '' };
                      }
                    }
                    tx.removeNodes(parentPath, idx, 1, item.root);
                    tx.insertNodes(parentPath, idx, [fallbackChild], item.root);
                  }
                  continue;
                }
              }
              tx.removeNodes(parentPath, idx, 1, item.root);
              if (shouldPlaceAtNextBlock) {
                const afterNodes = getRootList(tx.getValue(), item.root);
                const nextIdx =
                  idx < afterNodes.length ? idx : afterNodes.length - 1;
                if (nextIdx >= 0) {
                  const firstLeaf = findFirstLeafInNode(afterNodes[nextIdx], [
                    nextIdx,
                  ]);
                  if (firstLeaf) {
                    tx.setSelection(
                      makeCollapsedTextSel(
                        { offset: 0, path: firstLeaf },
                        item.root
                      )
                    );
                  }
                }
              }
              if (parentPath.length > 0) {
                mergeNeighborsInTx(
                  tx,
                  parentPath,
                  Math.max(0, idx - 1),
                  item.root
                );
              }
            }

            if (movedIds.size) {
              walkDocPreOrder(tx.getValue(), (node, path, root) => {
                if (!root && isElementNode(node) && node.id) {
                  const id = movedIds.get(node.id);
                  if (id) tx.nodes.replace({ ...node, id }, { at: path, root });
                }
                return false;
              });
            }

            // Donate the removed first block's id to a surviving replacement paragraph
            // inserted for a full-container delete (mirroring plitejs donateReservedIds).
            if (donatedFirstIds.size > 0) {
              for (const donation of donatedFirstIds.values()) {
                const curDoc = tx.getValue();
                const siblings =
                  donation.parentPath.length === 0
                    ? getRootList(curDoc, donation.root)
                    : (() => {
                        const p = getNodeAtDoc(
                          curDoc,
                          donation.parentPath,
                          donation.root
                        );
                        return p && isElementNode(p) ? p.children : [];
                      })();
                if (siblings.length !== 1) continue;
                const survivor = siblings[0];
                if (!survivor || !isElementNode(survivor)) continue;
                if (survivor.id === donation.donorId) continue;
                const isReplacementBlock = getAuthoredEntries(survivor).some(
                  (m) => {
                    if (m.kind !== 'insert' || actionForMark(m) !== 'accept') {
                      return false;
                    }
                    const cid = getMarkChangeId(m);
                    return cid !== null && donation.donorDeleteIds.has(cid);
                  }
                );
                if (!isReplacementBlock) continue;
                tx.nodes.replace(
                  { ...survivor, id: donation.donorId },
                  { at: [...donation.parentPath, 0], root: donation.root }
                );
              }
            }

            // Phase 2: Pending join & keyed split/end boundary resolution (multi-author safe).
            // Process iteratively on live tree so path shifts are always reflected accurately.
            type BoundaryHit = {
              readonly kind: 'accept-join' | 'reject-split';
              readonly mark: Record<string, unknown>;
              readonly path: Path;
              readonly root?: string;
            };
            const findNextBoundary = (
              doc: DocumentValue
            ): BoundaryHit | null => {
              let hit: BoundaryHit | null = null;
              walkDocPostOrder(doc, (node, path, root) => {
                if (hit || !isElementNode(node)) return;
                const entries = getAuthoredEntries(node);
                for (const m of entries) {
                  const act = actionForMark(m);
                  if (act === null) continue;
                  if (act === 'accept' && m.kind === 'join') {
                    hit = { kind: 'accept-join', mark: m, path, root };
                    return;
                  }
                  if (
                    act === 'reject' &&
                    m.kind === 'split' &&
                    m.cut === undefined
                  ) {
                    hit = { kind: 'reject-split', mark: m, path, root };
                    return;
                  }
                }
              });
              return hit;
            };
            const acceptedJoinKeys = new Set<string>();
            const acceptedJoinChanges = new Set<string>();
            const phase2Budget = countDocElements(tx.getValue()) + 16;
            for (let guard = 0; guard < phase2Budget; guard += 1) {
              const foundBoundary = findNextBoundary(tx.getValue());
              if (!foundBoundary) break;
              const { kind, mark, path, root } = foundBoundary;
              const curDoc = tx.getValue();
              const block = getNodeAtDoc(curDoc, path, root);
              if (!block || !isElementNode(block)) {
                throw DECIDE_NON_PROGRESS_ABORT;
              }
              const stepsBefore = tx.steps.length;
              const allMarks = getAuthoredEntries(block);
              const matchedHere = allMarks.filter(matchesMark);
              for (const m of matchedHere) recordAppliedMark(m);
              const remainingHere = allMarks.filter((m) => !matchesMark(m));

              if (kind === 'accept-join') {
                if (typeof mark.key === 'string') {
                  acceptedJoinKeys.add(mark.key);
                }
                const jCid = getMarkChangeId(mark);
                if (jCid) acceptedJoinChanges.add(jCid);
                const carryEnds = remainingHere.filter((m) => m.kind === 'end');
                const remainingOnBlock = remainingHere.filter(
                  (m) => m.kind !== 'end'
                );
                tx.setNodeProps(
                  path,
                  {
                    authored:
                      remainingOnBlock.length > 0
                        ? remainingOnBlock
                        : undefined,
                  },
                  root
                );
                const targetPath = findPrecedingSurvivingSibling(
                  tx.getValue(),
                  path,
                  root
                );
                if (targetPath) {
                  joinBlockIntoTarget(tx, targetPath, path, root, carryEnds);
                }
              } else {
                // reject-split
                const splitKey =
                  typeof mark.key === 'string' ? mark.key : undefined;
                const carryEnds = remainingHere.filter((m) => m.kind === 'end');
                const remainingOnSplit = remainingHere.filter(
                  (m) => m.kind !== 'end'
                );
                tx.setNodeProps(
                  path,
                  {
                    authored:
                      remainingOnSplit.length > 0
                        ? remainingOnSplit
                        : undefined,
                  },
                  root
                );
                if (splitKey !== undefined) {
                  const sourceHit = findNodeWithEndKey(
                    tx.getValue(),
                    root,
                    splitKey
                  );
                  if (sourceHit) {
                    const sourceMarks = getAuthoredEntries(sourceHit.node);
                    const nextSourceMarks = sourceMarks.filter(
                      (m) => !(m.kind === 'end' && m.key === splitKey)
                    );
                    tx.setNodeProps(
                      sourceHit.path,
                      {
                        authored:
                          nextSourceMarks.length > 0
                            ? nextSourceMarks
                            : undefined,
                      },
                      root
                    );
                    const keptAfter = findKeptSiblingAfter(
                      tx.getValue(),
                      sourceHit.path,
                      root
                    );
                    if (keptAfter) {
                      if (pathEquals(keptAfter, path)) {
                        // Adjacent split: rejoin right half into source.
                        joinBlockIntoTarget(
                          tx,
                          sourceHit.path,
                          path,
                          root,
                          carryEnds
                        );
                      } else {
                        // Stranded right half (another block like GAP stands after source):
                        // keep X where it stands, and join keptAfter (GAP) into source!
                        const keptNode = getNodeAtDoc(
                          tx.getValue(),
                          keptAfter,
                          root
                        );
                        const keptEnds =
                          keptNode && isElementNode(keptNode)
                            ? getAuthoredEntries(keptNode).filter(
                                (m) => m.kind === 'end'
                              )
                            : [];
                        if (carryEnds.length > 0) {
                          tx.setNodeProps(
                            path,
                            {
                              authored: [...remainingOnSplit, ...carryEnds],
                            },
                            root
                          );
                        }
                        joinBlockIntoTarget(
                          tx,
                          sourceHit.path,
                          keptAfter,
                          root,
                          keptEnds
                        );
                      }
                    }
                  }
                } else {
                  const prevPath = findPrecedingSurvivingSibling(
                    tx.getValue(),
                    path,
                    root
                  );
                  if (prevPath) {
                    joinBlockIntoTarget(tx, prevPath, path, root, carryEnds);
                  }
                }
              }
              if (tx.steps.length === stepsBefore && tx.getValue() === curDoc) {
                throw DECIDE_NON_PROGRESS_ABORT;
              }
            }
            if (findNextBoundary(tx.getValue()) !== null) {
              throw DECIDE_NON_PROGRESS_ABORT;
            }

            // Clear `follows` pointers referencing any join accepted in Phase 2.
            if (acceptedJoinKeys.size > 0 || acceptedJoinChanges.size > 0) {
              const followsUpdates: Array<{
                readonly nextAuthored: Array<Record<string, unknown>>;
                readonly path: Path;
                readonly root?: string;
              }> = [];
              walkDocPostOrder(tx.getValue(), (node, path, root) => {
                const entries = getAuthoredEntries(node);
                if (!entries.some((m) => typeof m.follows === 'string')) return;
                let changed = false;
                const nextEntries = entries.map((m) => {
                  if (typeof m.follows !== 'string') return m;
                  let referencesAccepted = false;
                  try {
                    const parsed = JSON.parse(m.follows);
                    if (Array.isArray(parsed)) {
                      const [refChange, , refKey] = parsed;
                      if (
                        (typeof refChange === 'string' &&
                          acceptedJoinChanges.has(refChange)) ||
                        (typeof refKey === 'string' &&
                          acceptedJoinKeys.has(refKey))
                      ) {
                        referencesAccepted = true;
                      }
                    }
                  } catch {
                    // ignore non-JSON follows
                  }
                  if (!referencesAccepted) return m;
                  changed = true;
                  const copy = { ...m };
                  delete copy.follows;
                  return copy;
                });
                if (changed) {
                  followsUpdates.push({
                    nextAuthored: nextEntries,
                    path,
                    root,
                  });
                }
              });
              for (const upd of followsUpdates) {
                tx.setNodeProps(
                  upd.path,
                  {
                    authored:
                      upd.nextAuthored.length > 0
                        ? upd.nextAuthored
                        : undefined,
                  },
                  upd.root
                );
              }
            }

            // Phase 3: Enclosure resolution (accept unwrap / reject wrap lifts children).
            type LiftHit = {
              readonly path: Path;
              readonly root?: string;
            };
            const shouldLift = (node: Descendant) =>
              isElementNode(node) &&
              getAuthoredEntries(node).some(
                (mark) =>
                  (mark.kind === 'unwrap' &&
                    actionForMark(mark) === 'accept') ||
                  (mark.kind === 'wrap' && actionForMark(mark) === 'reject')
              );
            // Nested wrappers can require each other in the schema. Lift them together.
            const liftChildren = (node: Descendant): Descendant[] => {
              if (!isElementNode(node) || !shouldLift(node)) return [node];
              for (const mark of getAuthoredEntries(node)) {
                if (matchesMark(mark)) recordAppliedMark(mark);
              }
              return node.children.flatMap(liftChildren);
            };
            const findNextLiftTarget = (doc: DocumentValue): LiftHit | null => {
              let hit: LiftHit | null = null;
              walkDocPreOrder(doc, (node, path, root) => {
                if (!hit && shouldLift(node)) hit = { path, root };
                return hit !== null;
              });
              return hit;
            };
            const phase3Budget = countDocElements(tx.getValue()) + 16;
            for (let guard = 0; guard < phase3Budget; guard += 1) {
              const docBefore = tx.getValue();
              const liftTarget = findNextLiftTarget(docBefore);
              if (!liftTarget) break;
              const { path, root } = liftTarget;
              const target = getNodeAtDoc(docBefore, path, root);
              if (!target || !isElementNode(target)) {
                throw DECIDE_NON_PROGRESS_ABORT;
              }
              const stepsBefore = tx.steps.length;
              const parentPath = path.slice(0, -1);
              const idx = path.at(-1) ?? 0;
              const children = liftChildren(target);
              tx.removeNodes(parentPath, idx, 1, root);
              if (children.length > 0) {
                tx.insertNodes(parentPath, idx, children, root);
              }
              if (parentPath.length > 0) {
                mergeNeighborsInTx(tx, parentPath, Math.max(0, idx - 1), root);
              }
              if (
                tx.steps.length === stepsBefore &&
                tx.getValue() === docBefore
              ) {
                throw DECIDE_NON_PROGRESS_ABORT;
              }
            }
            if (findNextLiftTarget(tx.getValue()) !== null) {
              throw DECIDE_NON_PROGRESS_ABORT;
            }

            // Phase 4: Property/format resolution and stripping all remaining matched marks
            // (including accept insert, reject delete, accept split/end, reject join, accept wrap/reserve, reject unwrap, format/update).
            const remainingUpdates: Array<{
              readonly isText: boolean;
              readonly patch: Record<string, unknown>;
              readonly path: Path;
              readonly root?: string;
            }> = [];
            const docVerdicts = tx.getValue().records?.['authored-verdicts'];
            walkDocPostOrder(tx.getValue(), (node, path, root) => {
              const entries = getAuthoredEntries(node);
              if (entries.length === 0) return;
              const matched = entries.filter(matchesMark);
              if (matched.length === 0) return;
              for (const m of matched) recordAppliedMark(m);

              const rejectedMatched: Array<{
                readonly mark: Record<string, unknown>;
                readonly origIdx: number;
              }> = [];
              const acceptedMatched: Array<Record<string, unknown>> = [];
              for (let ei = 0; ei < entries.length; ei += 1) {
                const act = actionForMark(entries[ei]);
                if (act === 'reject') {
                  rejectedMatched.push({ mark: entries[ei], origIdx: ei });
                } else if (act === 'accept') {
                  acceptedMatched.push(entries[ei]);
                }
              }
              if (
                rejectedMatched.length === 0 &&
                acceptedMatched.length === matched.length &&
                docVerdicts &&
                typeof docVerdicts === 'object' &&
                acceptedMatched.every(
                  (m) =>
                    (m.kind === 'format' || m.kind === 'update') &&
                    m.key !== 'columnWidths' &&
                    m.key !== 'colSizes' &&
                    typeof m.after === 'string' &&
                    readVerdictOutcomeFromMap(
                      docVerdicts as Readonly<Record<string, unknown>>,
                      m.after
                    ) === 'rejected'
                )
              ) {
                return;
              }

              const remainingIndexed: Array<{
                readonly origIdx: number;
                mark: Record<string, unknown>;
              }> = [];
              for (let ei = 0; ei < entries.length; ei += 1) {
                if (!matchesMark(entries[ei])) {
                  remainingIndexed.push({
                    mark: { ...entries[ei] },
                    origIdx: ei,
                  });
                }
              }
              const patch: Record<string, unknown> = {};

              const touchesPropKey = (
                m: Record<string, unknown>,
                key: string
              ): boolean =>
                (m.kind === 'format' || m.kind === 'update') &&
                (m.key === key ||
                  (isPlainRecord(m.prev) && Object.hasOwn(m.prev, key)));

              const relinkNextSurvivingBefore = (
                rejectedIdx: number,
                key: string,
                hasInheritedBefore: boolean,
                inheritedBefore: unknown
              ): void => {
                for (const item of remainingIndexed) {
                  if (item.origIdx <= rejectedIdx) continue;
                  if (!touchesPropKey(item.mark, key)) continue;
                  if (item.mark.key === key) {
                    if (hasInheritedBefore) {
                      item.mark.before = cloneValue(inheritedBefore);
                    } else {
                      delete item.mark.before;
                    }
                  }
                  if (
                    isPlainRecord(item.mark.prev) &&
                    Object.hasOwn(item.mark.prev, key)
                  ) {
                    const nextPrev = { ...item.mark.prev };
                    if (hasInheritedBefore) {
                      nextPrev[key] = cloneValue(inheritedBefore);
                    } else {
                      delete nextPrev[key];
                    }
                    item.mark.prev = nextPrev;
                  }
                  break;
                }
              };

              if (rejectedMatched.length > 0) {
                for (let i = rejectedMatched.length - 1; i >= 0; i -= 1) {
                  const { mark: m, origIdx } = rejectedMatched[i];
                  if (!m || (m.kind !== 'format' && m.kind !== 'update')) {
                    continue;
                  }
                  if (
                    typeof m.key === 'string' &&
                    isSafeObjectKey(m.key) &&
                    m.key !== 'children' &&
                    m.key !== 'text'
                  ) {
                    const { key } = m;
                    const hasBefore = Object.hasOwn(m, 'before');
                    const hasPrevKey =
                      isPlainRecord(m.prev) && Object.hasOwn(m.prev, key);
                    const inheritedVal = hasBefore
                      ? m.before
                      : hasPrevKey
                        ? (m.prev as Record<string, unknown>)[key]
                        : undefined;
                    relinkNextSurvivingBefore(
                      origIdx,
                      key,
                      hasBefore || hasPrevKey,
                      inheritedVal
                    );
                    const remainingForKey = remainingIndexed
                      .map((r) => r.mark)
                      .filter((r) => touchesPropKey(r, key));
                    if (remainingForKey.length > 0) {
                      const latest = remainingForKey.at(-1);
                      if (latest && isPlainRecord(latest.write)) {
                        patch[key] =
                          latest.write.kind === 'set'
                            ? cloneValue(latest.write.value)
                            : undefined;
                      }
                    } else if (hasBefore) {
                      patch[key] = cloneValue(m.before);
                    } else if (hasPrevKey) {
                      patch[key] = cloneValue(
                        (m.prev as Record<string, unknown>)[key]
                      );
                    } else {
                      patch[key] = undefined;
                    }
                  } else if (isPlainRecord(m.prev)) {
                    for (const k of Object.keys(m.prev)) {
                      if (
                        !isSafeObjectKey(k) ||
                        k === 'children' ||
                        k === 'text'
                      ) {
                        continue;
                      }
                      relinkNextSurvivingBefore(origIdx, k, true, m.prev[k]);
                      const remainingForKey = remainingIndexed
                        .map((r) => r.mark)
                        .filter((r) => touchesPropKey(r, k));
                      if (remainingForKey.length === 0) {
                        patch[k] = cloneValue(m.prev[k]);
                      }
                    }
                  }
                }
              }
              if (acceptedMatched.length > 0) {
                // Accept: apply deferred format writes (such as columnWidths after Delete column).
                for (const m of acceptedMatched) {
                  if (
                    (m.kind === 'format' || m.kind === 'update') &&
                    (m.key === 'columnWidths' || m.key === 'colSizes') &&
                    isPlainRecord(m.write)
                  ) {
                    patch[m.key] =
                      m.write.kind === 'set'
                        ? cloneValue(m.write.value)
                        : undefined;
                  }
                }
              }

              const nextRemaining = remainingIndexed.map((r) => r.mark);
              // Retain the deletion half of a rejected replacement for later decisions.
              for (const { mark } of rejectedMatched) {
                if (
                  mark.kind === 'delete' &&
                  mark.move === undefined &&
                  isTextNode(node) &&
                  rejectedInsertions.has(
                    replacementKey(getMarkChangeId(mark) ?? '', path, root)
                  )
                ) {
                  nextRemaining.push({ ...mark, kind: 'held' });
                }
              }
              patch.authored =
                nextRemaining.length > 0 ? nextRemaining : undefined;

              remainingUpdates.push({
                isText: isTextNode(node),
                patch,
                path,
                root,
              });
            });

            const touchedContainers = new Map<
              string,
              { readonly path: Path; readonly root?: string }
            >();
            const recordContainer = (path: Path, root?: string) => {
              if (path.length === 0) return;
              const key = `${root ?? ''}:${path.join(',')}`;
              if (!touchedContainers.has(key)) {
                touchedContainers.set(key, { path, root });
              }
            };

            for (const upd of remainingUpdates) {
              tx.setNodeProps(upd.path, upd.patch, upd.root);
              if (!upd.isText) {
                recordContainer(upd.path, upd.root);
              }
              if (upd.path.length > 1) {
                recordContainer(upd.path.slice(0, -1), upd.root);
              }
            }

            const sortedContainers = [...touchedContainers.values()].sort(
              (a, b) => b.path.length - a.path.length
            );
            for (const container of sortedContainers) {
              for (let guard = 0; guard < 256; guard += 1) {
                const parent = getNodeAtDoc(
                  tx.getValue(),
                  container.path,
                  container.root
                );
                if (
                  !parent ||
                  !isElementNode(parent) ||
                  parent.children.length < 2
                ) {
                  break;
                }
                const beforeLen = parent.children.length;
                for (let idx = parent.children.length - 2; idx >= 0; idx -= 1) {
                  mergeNeighborsInTx(tx, container.path, idx, container.root);
                }
                const afterParent = getNodeAtDoc(
                  tx.getValue(),
                  container.path,
                  container.root
                );
                if (
                  !afterParent ||
                  !isElementNode(afterParent) ||
                  afterParent.children.length >= beforeLen
                ) {
                  break;
                }
              }
            }
            for (const [vid, batchOutcome] of appliedVerdictOutcomes) {
              const recordKey = `${vid}:${batchOutcome}`;
              tx.setRecord('authored-verdicts', recordKey, {
                change: vid,
                changeId: vid,
                outcome: batchOutcome,
              });
            }
          },
          {
            merge: false,
            origin: txOrigin,
            save: true,
          }
        );

      const batchOutcomes = new Set<AuthoredOutcome>();
      walkDocPreOrder(getRawDocumentValue(targetEditor), (node) => {
        for (const m of getAuthoredEntries(node)) {
          const act = actionForMark(m);
          if (act === 'accept') batchOutcomes.add('accepted');
          else if (act === 'reject') batchOutcomes.add('rejected');
        }
      });
      if (batchOutcomes.size === 1) {
        txOrigin = batchOutcomes.has('accepted')
          ? 'authored:accept'
          : 'authored:reject';
      }

      const batchPort =
        (targetEditor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined) ??
        getPort();
      let abortedNonProgress = false;
      const runBatchSafe = () => {
        try {
          return runBatch();
        } catch (error) {
          if (error === DECIDE_NON_PROGRESS_ABORT) {
            abortedNonProgress = true;
            return null;
          }
          throw error;
        }
      };
      const batchCommit = batchPort?.withDecidingBypass
        ? batchPort.withDecidingBypass(runBatchSafe)
        : runBatchSafe();
      if (abortedNonProgress) {
        return { appliedIds: [], outcomeById: new Map() };
      }
      const lastRefusal =
        EDITOR_INTERNALS.get(targetEditor)?.getLastRefusal?.();
      if (!batchCommit && lastRefusal !== undefined) {
        return {
          appliedIds: [],
          outcomeById: new Map(),
          refused: true,
        };
      }
      if (appliedIds.length > 0) {
        for (const [vid, batchOutcome] of appliedVerdictOutcomes) {
          recordAuthoredOutcome(targetEditor, vid, batchOutcome);
        }
        if (!batchCommit) {
          batchPort?.refreshRead?.();
        }
      }

      return { appliedIds, outcomeById: appliedVerdictOutcomes };
    };

    const collectDecisionBlockers = (
      doc: DocumentValue,
      actionForMark: (
        mark: Record<string, unknown>
      ) => 'accept' | 'reject' | null,
      decidedIds: ReadonlySet<string>,
      pendingOrder: ReadonlyMap<string, number>
    ): readonly string[] => {
      const rootNames: Array<string | undefined> = [undefined];
      if (doc.roots) {
        for (const rk of Object.keys(doc.roots)) {
          if (isSafeObjectKey(rk) && Object.hasOwn(doc.roots, rk)) {
            rootNames.push(rk);
          }
        }
      }
      const rootList = (root: string | undefined): readonly Descendant[] =>
        root && doc.roots && Object.hasOwn(doc.roots, root)
          ? (doc.roots[root] ?? [])
          : doc.children;

      const decidingAuthors = new Set<string>();
      type SourceLineInfo = {
        readonly index: number;
        readonly node: ElementNode;
        readonly parentChildren: readonly Descendant[];
        readonly parentMarkIds: ReadonlySet<string>;
      };
      const sourceLinesByKey = new Map<string, SourceLineInfo>();

      const indexTree = (
        nodes: readonly Descendant[],
        parentMarkIds: ReadonlySet<string>
      ) => {
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          if (!node) continue;
          const entries = getAuthoredEntries(node);
          const ownIds = new Set<string>();
          for (const m of entries) {
            const cid = getMarkChangeId(m);
            if (cid) ownIds.add(cid);
            if (actionForMark(m) !== null) {
              const author = getMarkAuthor(m);
              if (author) decidingAuthors.add(author);
            }
            if (
              isElementNode(node) &&
              m.kind === 'end' &&
              typeof m.key === 'string' &&
              !sourceLinesByKey.has(m.key)
            ) {
              sourceLinesByKey.set(m.key, {
                index: i,
                node,
                parentChildren: nodes,
                parentMarkIds,
              });
            }
          }
          if (isElementNode(node)) {
            indexTree(node.children, ownIds);
          }
        }
      };

      for (const rk of rootNames) {
        indexTree(rootList(rk), new Set());
      }

      const blockerSet = new Set<string>();
      const addBlocker = (mark: Record<string, unknown>) => {
        const cid = getMarkChangeId(mark);
        if (!cid || decidedIds.has(cid)) return;
        if (actionForMark(mark) !== null) return;
        blockerSet.add(cid);
      };

      const isGridNode = (node: Descendant): boolean =>
        isTableElement(node) ||
        isTableRowElement(node) ||
        isTableCellElement(node);

      const collectInnerBlockers = (
        node: Descendant,
        ancestorRemovingIds: ReadonlySet<string>,
        inGrid: boolean,
        outerAcceptDelete: boolean
      ) => {
        const entries = getAuthoredEntries(node);
        const independentlyRemoved = entries.some((m) => {
          const act = actionForMark(m);
          if (
            !(
              (act === 'accept' && m.kind === 'delete') ||
              (act === 'reject' && m.kind === 'insert')
            )
          ) {
            return false;
          }
          const cid = getMarkChangeId(m);
          return cid !== null && !ancestorRemovingIds.has(cid);
        });
        if (!independentlyRemoved) {
          for (const m of entries) {
            if (actionForMark(m) !== null) continue;
            if (inGrid) {
              if (m.cut !== undefined) {
                addBlocker(m);
              }
              continue;
            }
            if (
              m.kind === 'insert' ||
              (m.kind === 'delete' &&
                !(outerAcceptDelete && isTextNode(node))) ||
              m.cut !== undefined
            ) {
              addBlocker(m);
            }
          }
        }
        if (isElementNode(node)) {
          const nextGrid = inGrid || isGridNode(node);
          for (const child of node.children) {
            collectInnerBlockers(
              child,
              ancestorRemovingIds,
              nextGrid,
              outerAcceptDelete
            );
          }
        }
      };

      const visitLevel = (
        nodes: readonly Descendant[],
        parentMarkIds: ReadonlySet<string>
      ) => {
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          if (!node) continue;
          const entries = getAuthoredEntries(node);
          const ownIds = new Set<string>();
          const removingIds = new Set<string>();
          let removedByAcceptDelete = false;
          let removedByRejectInsert = false;
          let unwrappedLine = false;
          const isTextBlockNode =
            isElementNode(node) &&
            (node.children.length === 0 ||
              node.children.some((ch) => isTextNode(ch)));

          for (const m of entries) {
            const cid = getMarkChangeId(m);
            if (cid) ownIds.add(cid);
            const act = actionForMark(m);
            if (act === 'accept' && m.kind === 'delete') {
              removedByAcceptDelete = true;
              if (cid) removingIds.add(cid);
            } else if (act === 'reject' && m.kind === 'insert') {
              removedByRejectInsert = true;
              if (cid) removingIds.add(cid);
            } else if (
              isTextBlockNode &&
              act === 'accept' &&
              m.kind === 'unwrap'
            ) {
              unwrappedLine = true;
              if (cid) removingIds.add(cid);
            }
          }

          const ownRemoved = removedByAcceptDelete || removedByRejectInsert;

          if (isElementNode(node) && (ownRemoved || unwrappedLine)) {
            const inGrid = isGridNode(node);
            for (const child of node.children) {
              collectInnerBlockers(
                child,
                removingIds,
                inGrid,
                removedByAcceptDelete
              );
            }
            for (const m of entries) {
              if (actionForMark(m) !== null) continue;
              if (m.cut !== undefined) {
                addBlocker(m);
              } else if (removedByAcceptDelete && m.kind === 'end') {
                addBlocker(m);
              }
            }
          } else if (isTextNode(node) && ownRemoved) {
            for (const m of entries) {
              if (actionForMark(m) !== null) continue;
              if (m.cut !== undefined) {
                addBlocker(m);
              } else if (m.kind === 'insert' && node.text.length > 0) {
                const author = getMarkAuthor(m);
                if (author && decidingAuthors.has(author)) {
                  addBlocker(m);
                }
              }
            }
          }

          if (isElementNode(node)) {
            // Accepting a join on the next sibling after a block holding a pending split `end`
            // removes the break that split created, so it waits on the split.
            const nextSib = nodes[i + 1];
            if (nextSib && isElementNode(nextSib)) {
              const nextAcceptsJoin = getAuthoredEntries(nextSib).some((jm) => {
                if (jm.kind !== 'join' || actionForMark(jm) !== 'accept') {
                  return false;
                }
                const jCid = getMarkChangeId(jm);
                return jCid === null || !parentMarkIds.has(jCid);
              });
              if (nextAcceptsJoin) {
                for (const m of entries) {
                  if (m.kind === 'end' && actionForMark(m) === null) {
                    addBlocker(m);
                  }
                }
              }
            }

            // Rejecting a keyed split waits on any pending deletion of its source line
            // and any pending whole-line insert/delete on the sibling right after its source line.
            for (const m of entries) {
              if (
                m.kind === 'split' &&
                m.cut === undefined &&
                typeof m.key === 'string' &&
                actionForMark(m) === 'reject'
              ) {
                const splitCid = getMarkChangeId(m);
                const sourceLine = sourceLinesByKey.get(m.key);
                if (!sourceLine) continue;
                for (const sm of getAuthoredEntries(sourceLine.node)) {
                  if (sm.kind === 'delete' && actionForMark(sm) === null) {
                    addBlocker(sm);
                  }
                }
                const afterSource =
                  sourceLine.parentChildren[sourceLine.index + 1];
                if (afterSource && isElementNode(afterSource)) {
                  for (const am of getAuthoredEntries(afterSource)) {
                    if (am.kind !== 'insert' && am.kind !== 'delete') continue;
                    const amCid = getMarkChangeId(am);
                    if (
                      amCid &&
                      amCid !== splitCid &&
                      !sourceLine.parentMarkIds.has(amCid) &&
                      actionForMark(am) === null
                    ) {
                      addBlocker(am);
                    }
                  }
                }
              }
            }

            if (!ownRemoved) {
              visitLevel(node.children, ownIds);
            }
          }
        }
      };

      for (const rk of rootNames) {
        visitLevel(rootList(rk), new Set());
      }

      if (blockerSet.size === 0) return [];
      return [...blockerSet].sort((left, right) => {
        const lo = pendingOrder.get(left) ?? Number.MAX_SAFE_INTEGER;
        const ro = pendingOrder.get(right) ?? Number.MAX_SAFE_INTEGER;
        if (lo !== ro) return lo - ro;
        return left < right ? -1 : left > right ? 1 : 0;
      });
    };

    const resolveDecisions = (
      input: AuthoredDecision | readonly AuthoredDecision[],
      intent: 'decide' | 'withdraw'
    ): AuthoredResult | undefined => {
      const decisions = Array.isArray(input) ? input : [input];
      const port = getPort();
      if (!port) return { ids: [], status: 'unchanged' };
      if (decisions.length === 0) return { ids: [], status: 'unchanged' };
      if (editor.read.readOnly()) return { ids: [], status: 'unchanged' };

      const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
      const rawDoc = getRawDocumentValue(targetEditor);
      const visible = readVisibleEditorSuggestions(editor);

      const authInst = (
        editor.plugin as (p: unknown) => {
          readonly api?: {
            readonly changes?: (query?: AuthoredQuery) => AuthoredPage;
          };
          readonly installed: boolean;
        }
      )(AuthoredPlugin);

      const pendingOrder = new Map<string, number>();
      const changeGroupById = new Map<string, string>();
      const membersByGroupId = new Map<string, Set<string>>();
      const authorsByChangeId = new Map<string, Set<string>>();
      const addAuthorForChange = (cid: string, author: string | null) => {
        if (!author) return;
        let set = authorsByChangeId.get(cid);
        if (!set) {
          set = new Set();
          authorsByChangeId.set(cid, set);
        }
        set.add(author);
      };

      let orderSeq = 0;
      const recordOrder = (cid: string) => {
        if (!pendingOrder.has(cid)) {
          pendingOrder.set(cid, orderSeq);
          orderSeq += 1;
        }
      };

      if (authInst.installed && typeof authInst.api?.changes === 'function') {
        for (let cursor: string | undefined; ;) {
          const page = authInst.api.changes({ cursor, limit: 500 });
          for (const c of page.items) {
            recordOrder(c.id);
            addAuthorForChange(c.id, c.authorId);
            if (c.groupId !== undefined && c.groupId.length > 0) {
              changeGroupById.set(c.id, c.groupId);
              let members = membersByGroupId.get(c.groupId);
              if (!members) {
                members = new Set();
                membersByGroupId.set(c.groupId, members);
              }
              members.add(c.id);
            }
          }
          if (!page.cursor) break;
          ({ cursor } = page);
        }
      }

      const walkIndexMarks = (nodes: readonly Descendant[]) => {
        for (const node of nodes) {
          for (const m of getAuthoredEntries(node)) {
            const cid = getMarkChangeId(m);
            if (cid) {
              recordOrder(cid);
              addAuthorForChange(cid, getMarkAuthor(m));
            }
            const gid =
              typeof m.groupId === 'string' && m.groupId.length > 0
                ? m.groupId
                : null;
            if (cid && gid) {
              if (!changeGroupById.has(cid)) changeGroupById.set(cid, gid);
              let members = membersByGroupId.get(gid);
              if (!members) {
                members = new Set();
                membersByGroupId.set(gid, members);
              }
              members.add(cid);
            }
          }
          if (isElementNode(node)) {
            walkIndexMarks(node.children);
          }
        }
      };
      walkIndexMarks(rawDoc.children);
      if (rawDoc.roots) {
        for (const rk of Object.keys(rawDoc.roots)) {
          if (isSafeObjectKey(rk) && Object.hasOwn(rawDoc.roots, rk)) {
            walkIndexMarks(rawDoc.roots[rk] ?? []);
          }
        }
      }
      for (const s of visible) {
        recordOrder(s.id);
        addAuthorForChange(s.id, s.authorId ?? null);
        if (s.groupId) {
          if (!changeGroupById.has(s.id)) changeGroupById.set(s.id, s.groupId);
          let members = membersByGroupId.get(s.groupId);
          if (!members) {
            members = new Set();
            membersByGroupId.set(s.groupId, members);
          }
          members.add(s.id);
        }
      }

      const actions = new Map<string, 'accept' | 'reject'>();
      const initialIds: string[] = [];
      const seenInitial = new Set<string>();
      const addTargetId = (id: string, action: 'accept' | 'reject') => {
        actions.set(id, action);
        if (!seenInitial.has(id)) {
          seenInitial.add(id);
          initialIds.push(id);
        }
      };

      const allDecisionsFallback: Array<{
        readonly action: 'accept' | 'reject';
        readonly authorId?: string;
      }> = [];
      let includeRelated = false;
      let anyCascade = false;
      let allCascade = true;

      for (const decision of decisions) {
        if (
          'related' in decision &&
          (decision as { readonly related?: unknown }).related === 'include'
        ) {
          includeRelated = true;
        }
        if ('cascade' in decision && decision.cascade === true) {
          anyCascade = true;
        } else {
          allCascade = false;
        }

        if (decision.all) {
          allDecisionsFallback.push({
            action: decision.action,
            authorId: decision.authorId,
          });
          for (const s of visible) {
            if (!decision.authorId || s.authorId === decision.authorId) {
              addTargetId(s.id, decision.action);
            }
          }
          for (const cid of pendingOrder.keys()) {
            const authors = authorsByChangeId.get(cid);
            if (
              !decision.authorId ||
              (authors !== undefined && authors.has(decision.authorId))
            ) {
              addTargetId(cid, decision.action);
            }
          }
        } else if (decision.changes) {
          for (const c of decision.changes) {
            addTargetId(c.id, decision.action);
            if (c.groupId !== undefined && c.groupId.length > 0) {
              changeGroupById.set(c.id, c.groupId);
            }
          }
        } else if (decision.groups) {
          for (const g of decision.groups) {
            const members = membersByGroupId.get(g.id);
            if (members && members.size > 0) {
              for (const memberId of members) {
                addTargetId(memberId, decision.action);
              }
            }
            addTargetId(g.id, decision.action);
          }
        } else if (
          'at' in decision &&
          decision.at !== undefined &&
          authInst.installed &&
          typeof authInst.api?.changes === 'function'
        ) {
          for (let cursor: string | undefined; ;) {
            const page = authInst.api.changes({
              at: decision.at,
              authorId: decision.authorId,
              cursor,
              limit: 500,
            });
            for (const c of page.items) {
              addTargetId(c.id, decision.action);
              if (c.groupId !== undefined && c.groupId.length > 0) {
                changeGroupById.set(c.id, c.groupId);
              }
            }
            if (!page.cursor) break;
            ({ cursor } = page);
          }
        }
      }

      const makeActionForMark =
        (
          map: ReadonlyMap<string, 'accept' | 'reject'>
        ): ((mark: Record<string, unknown>) => 'accept' | 'reject' | null) =>
        (m) => {
          const change =
            typeof m.change === 'string' && m.change.length > 0
              ? m.change
              : null;
          if (change && map.has(change)) return map.get(change) ?? null;
          const id = typeof m.id === 'string' && m.id.length > 0 ? m.id : null;
          if (id && map.has(id)) return map.get(id) ?? null;
          const groupId =
            typeof m.groupId === 'string' && m.groupId.length > 0
              ? m.groupId
              : null;
          if (groupId && map.has(groupId)) return map.get(groupId) ?? null;
          if (allDecisionsFallback.length > 0) {
            const markAuthor = getMarkAuthor(m);
            for (let i = allDecisionsFallback.length - 1; i >= 0; i -= 1) {
              const entry = allDecisionsFallback[i];
              if (!entry) continue;
              if (!entry.authorId || markAuthor === entry.authorId) {
                return entry.action;
              }
            }
          }
          return null;
        };

      const uniformAuthorOf = (cid: string): string | null => {
        const set = authorsByChangeId.get(cid);
        if (!set || set.size !== 1) return null;
        return [...set][0] ?? null;
      };

      const expandActionsWithBlocker = (
        map: Map<string, 'accept' | 'reject'>,
        blockerId: string,
        action: 'accept' | 'reject'
      ) => {
        map.set(blockerId, action);
        const groupId = changeGroupById.get(blockerId);
        if (groupId) {
          const members = membersByGroupId.get(groupId);
          if (members) {
            for (const memberId of members) {
              if (!map.has(memberId)) map.set(memberId, action);
            }
          }
        }
      };

      let blockers = collectDecisionBlockers(
        rawDoc,
        makeActionForMark(actions),
        new Set(actions.keys()),
        pendingOrder
      );

      if (includeRelated && blockers.length > 0) {
        const distinctActions = new Set(actions.values());
        const commonAction: 'accept' | 'reject' =
          distinctActions.size === 1
            ? ([...distinctActions][0] ?? 'reject')
            : (decisions[0]?.action ?? 'reject');
        for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
          let addedAny = false;
          for (const blockerId of blockers) {
            if (!actions.has(blockerId)) {
              expandActionsWithBlocker(actions, blockerId, commonAction);
              addedAny = true;
            }
          }
          if (!addedAny) break;
          blockers = collectDecisionBlockers(
            rawDoc,
            makeActionForMark(actions),
            new Set(actions.keys()),
            pendingOrder
          );
        }
      } else if (anyCascade && allCascade && blockers.length > 0) {
        let commonAction: 'accept' | 'reject' | undefined;
        let commonAuthor: string | undefined;
        let eligible = true;
        for (const [cid, act] of actions) {
          const author = uniformAuthorOf(cid);
          if (
            author === null ||
            (commonAuthor !== undefined && commonAuthor !== author) ||
            (commonAction !== undefined && commonAction !== act)
          ) {
            eligible = false;
            break;
          }
          commonAuthor = author;
          commonAction = act;
        }
        if (
          eligible &&
          commonAuthor !== undefined &&
          commonAction !== undefined
        ) {
          for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
            const canCascade = blockers.every(
              (bid) =>
                !actions.has(bid) && uniformAuthorOf(bid) === commonAuthor
            );
            if (!canCascade) break;
            for (const bid of blockers) {
              expandActionsWithBlocker(actions, bid, commonAction);
            }
            blockers = collectDecisionBlockers(
              rawDoc,
              makeActionForMark(actions),
              new Set(actions.keys()),
              pendingOrder
            );
          }
        }
      }

      if (blockers.length > 0) {
        const verifiedOptions: AuthoredBlockResolutionOption[] = [];
        const distinctActions = new Set(actions.values());
        if (distinctActions.size === 1) {
          const commonAction = [...distinctActions][0];
          if (commonAction) {
            const candidateActions = new Map(actions);
            let currentBlockers = blockers;
            for (
              let hop = 0;
              hop < 16 && currentBlockers.length > 0;
              hop += 1
            ) {
              let addedAny = false;
              for (const bid of currentBlockers) {
                if (!candidateActions.has(bid)) {
                  expandActionsWithBlocker(candidateActions, bid, commonAction);
                  addedAny = true;
                }
              }
              if (!addedAny) break;
              currentBlockers = collectDecisionBlockers(
                rawDoc,
                makeActionForMark(candidateActions),
                new Set(candidateActions.keys()),
                pendingOrder
              );
            }
            if (currentBlockers.length === 0) {
              verifiedOptions.push(
                Object.freeze({
                  decisions: Object.freeze([
                    Object.freeze({
                      action: commonAction,
                      ids: Object.freeze([...candidateActions.keys()]),
                    }),
                  ]),
                  kind: 'together',
                })
              );
            }
          }
        }

        return {
          ids: initialIds,
          ...(verifiedOptions.length > 0
            ? { options: Object.freeze(verifiedOptions) }
            : {}),
          status: 'blocked',
          with: Object.freeze(blockers),
        };
      }

      const applied: string[] = [];
      const seenAppliedIds = new Set<string>();
      const pushApplied = (id: string) => {
        if (!seenAppliedIds.has(id)) {
          seenAppliedIds.add(id);
          applied.push(id);
        }
      };

      for (const s of visible) {
        const act =
          actions.get(s.id) ??
          (s.groupId ? actions.get(s.groupId) : undefined) ??
          null;
        if (!act) continue;
        const ok =
          act === 'accept'
            ? port.acceptSuggestion(s.id)
            : port.rejectSuggestion(s.id);
        if (ok) {
          pushApplied(s.id);
          const outcome: AuthoredOutcome =
            act === 'accept' ? 'accepted' : 'rejected';
          recordAuthoredOutcome(editor, s.id, outcome);
          recordAuthoredOutcome(editor, s.groupId, outcome);
        }
      }

      const droppedChanges: Array<{
        readonly by: string;
        readonly id: string;
        readonly kind: AuthoredConflict['kind'];
      }> = [];
      const seenDropped = new Set<string>();
      const conflictPolicy = decisions.some(
        (d) =>
          'onConflict' in d &&
          (d as { readonly onConflict?: unknown }).onConflict === 'block'
      )
        ? 'block'
        : 'either-or';
      const activeConflicts =
        authInst.installed &&
        typeof (
          authInst.api as {
            readonly conflicts?: () => readonly AuthoredConflict[];
          }
        )?.conflicts === 'function'
          ? (
              authInst.api as {
                readonly conflicts: () => readonly AuthoredConflict[];
              }
            ).conflicts()
          : [];
      if (activeConflicts.length > 0) {
        const conflictBlockers: string[] = [];
        for (const [cid, act] of [...actions.entries()]) {
          if (act !== 'accept') continue;
          for (const conflict of activeConflicts) {
            const [c0, c1] = conflict.changeIds;
            const otherId = c0 === cid ? c1 : c1 === cid ? c0 : null;
            if (!otherId || actions.has(otherId)) continue;
            if (conflictPolicy === 'block') {
              if (!conflictBlockers.includes(otherId)) {
                conflictBlockers.push(otherId);
              }
            } else {
              actions.set(otherId, 'reject');
              const otherGroup = changeGroupById.get(otherId);
              if (otherGroup) {
                const members = membersByGroupId.get(otherGroup);
                if (members) {
                  for (const mId of members) {
                    if (!actions.has(mId)) actions.set(mId, 'reject');
                  }
                }
              }
              if (!seenDropped.has(otherId)) {
                seenDropped.add(otherId);
                droppedChanges.push(
                  Object.freeze({
                    by: cid,
                    id: otherId,
                    kind: conflict.kind,
                  })
                );
              }
            }
          }
        }
        if (conflictBlockers.length > 0) {
          return {
            ids: initialIds,
            status: 'blocked',
            with: Object.freeze(conflictBlockers),
          };
        }
      }

      const inlineResult = decideInlineBatch(
        makeActionForMark(actions),
        intent,
        changeGroupById
      );
      if (inlineResult.refused && !applied.length) return undefined;
      for (const id of inlineResult.appliedIds) {
        pushApplied(id);
        const outcome =
          inlineResult.outcomeById.get(id) ??
          (actions.get(id) === 'accept' ? 'accepted' : 'rejected');
        recordAuthoredOutcome(editor, id, outcome);
      }

      return applied.length > 0
        ? {
            ...(droppedChanges.length > 0
              ? { dropped: Object.freeze(droppedChanges) }
              : {}),
            ids: applied,
            status: 'applied',
          }
        : { ids: [], status: 'unchanged' };
    };
    const insertDecodedFragment = (
      nodes: readonly Descendant[],
      tracker: PasteTracker | undefined
    ): boolean => {
      const sel = editor.read.selection();
      if (sel && sel.kind !== 'text' && sel.kind !== 'node') return false;
      const docRoot =
        sel && 'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : undefined;
      if (tracker) tracker.active += 1;
      try {
        const committed = editor.tx(
          (tx) => {
            const curSel = tx.selection();
            if (!curSel || curSel.kind !== 'text') {
              const docVal = tx.getValue();
              const rootNodes =
                docRoot && docVal.roots && Object.hasOwn(docVal.roots, docRoot)
                  ? docVal.roots[docRoot]
                  : docVal.children;
              if (
                rootNodes.every(
                  (n) => isVoidElementLike(editor, n) || isStruckNode(n)
                )
              ) {
                const toInsert = nodes.every((n) => isTextNode(n))
                  ? [{ children: nodes, type: 'paragraph' }]
                  : nodes;
                tx.insertNodes([], 0, toInsert, docRoot);
                const lastBlock = toInsert.at(-1);
                if (
                  lastBlock &&
                  isElementNode(lastBlock) &&
                  lastBlock.children.length > 0
                ) {
                  const lastChildIdx = lastBlock.children.length - 1;
                  const lastChild = lastBlock.children[lastChildIdx];
                  if (isTextNode(lastChild)) {
                    tx.setSelection(
                      makeCollapsedTextSel(
                        {
                          offset: lastChild.text.length,
                          path: [toInsert.length - 1, lastChildIdx],
                        },
                        docRoot
                      )
                    );
                  }
                }
              }
              return;
            }
            const isExpanded =
              !pathEquals(curSel.anchor.path, curSel.focus.path) ||
              curSel.anchor.offset !== curSel.focus.offset;
            const pt = isExpanded
              ? (tx.text.delete({
                  at: { anchor: curSel.anchor, focus: curSel.focus },
                  root: docRoot,
                }),
                tx.selection()?.kind === 'text'
                  ? (tx.selection() as { readonly anchor: Point }).anchor
                  : curSel.anchor)
              : curSel.anchor;

            // Single plain text leaf: route through insertText so struck-leaf and suggesting rules apply uniformly.
            if (nodes.length === 1 && isTextNode(nodes[0])) {
              const single = nodes[0];
              const hasExtraMarks = Object.keys(single).some(
                (k) =>
                  k !== 'text' && single[k] !== undefined && single[k] !== false
              );
              if (!hasExtraMarks) {
                tx.insertText(pt.path, pt.offset, single.text, docRoot);
                const nextPt: Point = {
                  offset: pt.offset + single.text.length,
                  path: pt.path,
                };
                tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
                return;
              }
            }

            // Inline nodes or single paragraph: insert inline children at caret.
            const inlineNodes =
              nodes.length === 1 &&
              isElementNode(nodes[0]) &&
              (nodes[0].type === 'paragraph' || nodes[0].type === 'p')
                ? nodes[0].children
                : nodes.every((n) => isTextNode(n))
                  ? nodes
                  : null;
            if (inlineNodes) {
              if (
                inlineNodes.length === 1 &&
                isTextNode(inlineNodes[0]) &&
                Object.keys(inlineNodes[0]).every(
                  (k) =>
                    k === 'text' ||
                    inlineNodes[0][k] === undefined ||
                    inlineNodes[0][k] === false
                )
              ) {
                tx.insertText(pt.path, pt.offset, inlineNodes[0].text, docRoot);
                const nextPt: Point = {
                  offset: pt.offset + inlineNodes[0].text.length,
                  path: pt.path,
                };
                tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
                return;
              }
              const parentPath = pt.path.slice(0, -1);
              const leafIdx = pt.path.at(-1) ?? 0;
              const leaf = getNodeAtDoc(tx.getValue(), pt.path, docRoot);
              let insertIdx = leafIdx;
              if (leaf && isTextNode(leaf)) {
                if (pt.offset === 0) {
                  insertIdx = leafIdx;
                } else if (pt.offset >= leaf.text.length) {
                  insertIdx = leafIdx + 1;
                } else {
                  tx.splitLeaf(pt.path, pt.offset, docRoot);
                  insertIdx = leafIdx + 1;
                }
              }
              tx.insertNodes(parentPath, insertIdx, inlineNodes, docRoot);
              const lastNode = inlineNodes.at(-1);
              if (lastNode && isTextNode(lastNode)) {
                const endPt: Point = {
                  offset: lastNode.text.length,
                  path: [...parentPath, insertIdx + inlineNodes.length - 1],
                };
                tx.setSelection(makeCollapsedTextSel(endPt, docRoot));
              }
              return;
            }

            // Block fragment: insert after current block.
            const blockPath = pt.path.slice(0, 1);
            const blockIdx = blockPath[0] ?? 0;
            tx.insertNodes([], blockIdx + 1, nodes, docRoot);
          },
          { merge: false, origin: 'clipboard:paste' }
        );
        return committed !== null;
      } finally {
        if (tracker) tracker.active = Math.max(0, tracker.active - 1);
      }
    };

    const isSuggestingNow = (): boolean => {
      const viewAuthored = getEditorViewAuthored(editor);
      if (viewAuthored) {
        return 'intent' in viewAuthored && viewAuthored.intent === 'propose';
      }
      return getPort()?.getMode?.() === 'suggesting';
    };

    const replaceDecodedSlice = (
      slice: DecodedEditorFragmentSlice,
      tracker: PasteTracker | undefined
    ): boolean => {
      if (tracker) tracker.active += 1;
      try {
        const updateWithMeta = editor.update({
          merge: false,
          origin: 'clipboard:paste',
        }) as unknown as {
          readonly slice?: {
            readonly replace?: (s: DecodedEditorFragmentSlice) => unknown;
          };
        } | null;
        if (typeof updateWithMeta?.slice?.replace === 'function') {
          updateWithMeta.slice.replace(slice);
          return true;
        }
        if (typeof editor.update?.slice?.replace === 'function') {
          editor.update.slice.replace(slice);
          return true;
        }
        return false;
      } finally {
        if (tracker) tracker.active = Math.max(0, tracker.active - 1);
      }
    };

    const insertDataMiddleware = around?.(
      'insertData',
      ({ input, next: runNext }) => {
        const port = getPort();
        const tracker = port ? PORT_PASTE_STATE.get(port) : undefined;
        const dt = input as
          | { readonly getData?: (type: string) => string }
          | undefined;
        const html =
          typeof dt?.getData === 'function' ? dt.getData('text/html') : '';
        if (
          isSuggestingNow() &&
          html &&
          html.includes('data-editor-fragment=')
        ) {
          const decoded = decodeEditorFragmentHtml(html);
          if (decoded) {
            const handled =
              decoded.roots !== undefined
                ? replaceDecodedSlice(decoded, tracker)
                : insertDecodedFragment(decoded.content, tracker);
            if (handled) {
              return true;
            }
          }
        }
        if (!tracker) return runNext();
        tracker.active += 1;
        if (html) tracker.pendingHtml += 1;
        try {
          return runNext();
        } finally {
          tracker.active = Math.max(0, tracker.active - 1);
          if (html) {
            setTimeout(() => {
              tracker.pendingHtml = Math.max(0, tracker.pendingHtml - 1);
            }, 250);
          }
        }
      }
    );

    const commandMap = {
      decide: (input: AuthoredDecision | readonly AuthoredDecision[]) =>
        resolveDecisions(input, 'decide'),
      propose: (opts?: AuthoredProposeOptions): string =>
        getPort()?.activateTxPropose?.(opts) ??
        opts?.changeId ??
        opts?.id ??
        `chg_${Date.now().toString(36)}`,
      withdraw: (
        changes: readonly AuthoredChange[]
      ): AuthoredResult | undefined =>
        resolveDecisions({ action: 'reject', changes }, 'withdraw'),
    };
    return insertDataMiddleware
      ? Object.assign([insertDataMiddleware], commandMap)
      : commandMap;
  },
  dependencies: [SyncPlugin],
  inject: {
    nodeProps: {
      nodeKey: 'authored',
      textScope: 'nodeKey',
      transformProps: ({
        editor,
        element,
        nodeValue,
        text,
      }: {
        readonly editor?: Editor;
        readonly element?: ElementNode;
        readonly nodeValue?: unknown;
        readonly text?: TextNode;
      }) => {
        if (!nodeValue || !editor) return {};
        const inst = editor.plugin(AuthoredPlugin);
        if (!inst.installed) return {};
        const target = element ?? text;
        if (!target) return {};
        const review = inst.api.reviewOf(target);
        const { marks } = review;
        if (marks.length === 0) return {};

        const markTime = (m: AuthoredMark): number =>
          typeof m.at === 'number'
            ? m.at
            : typeof m.createdAt === 'number'
              ? m.createdAt
              : 0;
        const markChange = (m: AuthoredMark): string => m.change ?? m.id ?? '';
        const joinUnique = (values: readonly string[]): string =>
          [...new Set(values.filter((v) => v.length > 0))].join(' ');

        const youngest = marks.reduce((left, right) => {
          const lt = markTime(left);
          const rt = markTime(right);
          return rt > lt || (rt === lt && markChange(right) > markChange(left))
            ? right
            : left;
        });

        const seenChangeIds = new Set<string>();
        const cards: string[] = [];
        for (const mark of [youngest, ...marks]) {
          const cid = markChange(mark);
          if (cid) {
            if (seenChangeIds.has(cid)) continue;
            seenChangeIds.add(cid);
            const groupId = inst.api.groupOf(cid)?.id ?? mark.groupId ?? cid;
            if (groupId) cards.push(groupId);
          } else if (mark.groupId) {
            cards.push(mark.groupId);
          }
        }

        const elRec = element as Readonly<Record<string, unknown>> | undefined;
        const urlBefore =
          elRec &&
          marks.some(
            (mark) =>
              (mark.kind === 'format' || mark.kind === 'update') &&
              (mark.key === 'url' || typeof review.accepted.url === 'string')
          ) &&
          typeof review.accepted.url === 'string'
            ? review.accepted.url
            : undefined;
        const urlAfter =
          elRec && typeof elRec.url === 'string' ? elRec.url : undefined;
        const urlDiff =
          urlBefore !== undefined &&
          urlAfter !== undefined &&
          urlBefore !== urlAfter
            ? {
                'data-editor-authored-url-after': urlAfter,
                'data-editor-authored-url-before': urlBefore,
                title: `${urlBefore} → ${urlAfter}`,
              }
            : {};

        const opts = inst.options as AuthoredOptions | undefined;
        const rawAuthorOpt =
          typeof opts?.authorId === 'function'
            ? opts.authorId()
            : opts?.authorId;
        const userId =
          (typeof editor.userId === 'string' && editor.userId.length > 0
            ? editor.userId
            : undefined) ??
          (typeof rawAuthorOpt === 'string' && rawAuthorOpt.length > 0
            ? rawAuthorOpt
            : undefined);

        const groups = joinUnique(cards);
        const authors = joinUnique(marks.map((mark) => mark.author));
        const changes = joinUnique(marks.map((mark) => markChange(mark)));
        const kinds = joinUnique(
          marks.flatMap((mark) =>
            'move' in mark && mark.move !== undefined
              ? [mark.kind, mark.kind === 'delete' ? 'moveFrom' : 'moveTo']
              : [mark.kind]
          )
        );

        return {
          'data-editor-authored-color': String(
            suggestionColorOf(youngest.author, {
              ...(userId !== undefined ? { userId } : {}),
            })
          ),
          ...(groups ? { 'data-editor-authored-groups': groups } : {}),
          ...(authors ? { 'data-editor-authored-author': authors } : {}),
          ...(changes ? { 'data-editor-authored-change': changes } : {}),
          ...(kinds ? { 'data-editor-authored-kind': kinds } : {}),
          ...urlDiff,
        };
      },
    },
  },
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
  slots: inputStages(
    { feature: 'compositionPoint', intent: compositionPoint },
    { feature: 'requireModelInput', intent: isSuggestingModeActive },
    { feature: 'applyModelEdit', intent: applyAuthoredEdit }
  ),
  schema: {
    properties: [
      {
        key: 'authored',
        placement: 'element',
        target: { kind: 'all' },
      },
      {
        key: 'authored',
        placement: 'text',
      },
    ],
  },
});

/** Configures `AuthoredPlugin` with inline review enabled by default. */
export function authored(options?: AuthoredOptions) {
  return AuthoredPlugin.configure({ inlineReview: true, ...options });
}
