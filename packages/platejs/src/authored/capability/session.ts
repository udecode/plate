import {
  applyStep,
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type DocumentValue,
  type Editor,
  isSafeObjectKey,
  LockPolicyPort,
  type Path,
  pathEquals,
  type ReadView,
  type Step,
  type Transaction,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import type { ViewAuthoredState } from '../../core/view-authored-state';
import {
  AUTHORED_CAPABILITY_ID,
  type AuthoredApi,
  type AuthoredOptions,
  type AuthoredProposeOptions,
  type AuthoredState,
} from '../contracts';
import type { PasteTracker } from '../paste';
import { prepareAuthoredProjection, toReadView } from '../pre-view';
import { readSuggestionsFromValue, type SuggestionRecord } from '../projection';
import { buildRemapRecordSteps, seedNextSuggestionId } from '../remap';
import type {
  AuthoredOutcome,
  AuthoredRefusal,
  AuthoredRewindTarget,
} from '../types';
import {
  makeDeleteSuggestionStep,
  readVerdictOutcomeFromMap,
} from '../verdict-helpers';

type AuthoredCapabilityHost = Parameters<
  CapabilitySlot<AuthoredState, AuthoredApi>['createSessionState']
>[0];

const MAX_DECISION_REWIND_ENTRIES = 100;

type DecisionRewindEntry = {
  readonly changeIds: ReadonlySet<string>;
  readonly inverseSteps: readonly Step[];
  rewound: boolean;
  readonly stepId: string;
};

export function pushDecisionRewindEntry(
  session: AuthoredSession,
  entry: DecisionRewindEntry
): void {
  const stack = session.decisionRewindStack;
  let writeIdx = 0;
  for (const cur of stack) {
    if (cur && !cur.rewound) {
      stack[writeIdx] = cur;
      writeIdx += 1;
    }
  }
  stack.length = writeIdx;
  stack.push(entry);
  if (stack.length > MAX_DECISION_REWIND_ENTRIES) {
    stack.splice(0, stack.length - MAX_DECISION_REWIND_ENTRIES);
  }
}

export interface AuthoredSession {
  activeAuthorOverride: string | undefined;
  activeRawTxRestorer: (() => () => void) | null;
  activeTx: {
    readonly pushStep: Transaction['pushStep'];
    readonly tx: Transaction;
  } | null;
  activeTxProposeActivator: ((opts?: AuthoredProposeOptions) => string) | null;
  allowInternalDecide: boolean;
  allowInternalInlineAuthored: boolean;
  allowInternalSuggestRecord: boolean;
  authorOverride: string | undefined;
  decidingDepth: number;
  readonly decisionRewindStack: DecisionRewindEntry[];
  readonly host: AuthoredCapabilityHost;
  inInternalRemap: boolean;
  lastTimestamp: number;
  nextRewindStepSeq: number;
  readonly options: AuthoredOptions;
  readonly pasteState: PasteTracker;
  readonly refusalListeners: Set<(refusal: AuthoredRefusal) => void>;
  readonly remappedStepObjects: WeakSet<Step>;
  sessionHasInlineAuthored: boolean | null;
  readonly state: AuthoredState;
  readonly trustedRemapSteps: WeakSet<Step>;
  txCellSpanExpanded: boolean;
  txCollaborationBypass: boolean;
  txGridInsertedInTx: boolean;
  txRefusedAbort: boolean;
  readonly viewAuthoredStack: ViewAuthoredState[];
}

export function createAuthoredSession(
  host: AuthoredCapabilityHost,
  options: AuthoredOptions
): AuthoredSession {
  const state: AuthoredState = {
    mode: options.intent
      ? options.intent === 'propose'
        ? 'suggesting'
        : 'editing'
      : (options.mode ?? 'editing'),
    nextSugId: seedNextSuggestionId(host.getValue()),
    viewMode: options.viewMode ?? 'raw',
  };
  return {
    activeAuthorOverride: undefined,
    activeRawTxRestorer: null,
    activeTx: null,
    activeTxProposeActivator: null,
    allowInternalDecide: false,
    allowInternalInlineAuthored: false,
    allowInternalSuggestRecord: false,
    authorOverride: undefined,
    decidingDepth: 0,
    decisionRewindStack: [],
    host,
    inInternalRemap: false,
    lastTimestamp: 0,
    nextRewindStepSeq: 1,
    options,
    pasteState: { active: 0, pendingHtml: 0, pendingHtmlReleases: new Set() },
    refusalListeners: new Set(),
    remappedStepObjects: new WeakSet(),
    sessionHasInlineAuthored: null,
    state,
    trustedRemapSteps: new WeakSet(),
    txCellSpanExpanded: false,
    txCollaborationBypass: false,
    txGridInsertedInTx: false,
    txRefusedAbort: false,
    viewAuthoredStack: [],
  };
}

export function resetSessionTxFlags(session: AuthoredSession): void {
  session.allowInternalSuggestRecord = false;
  session.allowInternalInlineAuthored = false;
  session.allowInternalDecide = false;
  session.txCollaborationBypass = false;
  session.txRefusedAbort = false;
  session.txCellSpanExpanded = false;
  session.txGridInsertedInTx = false;
}

export function emitGridRefusalOnSession(
  session: AuthoredSession,
  message: string
): { readonly allow: false; readonly reason: 'authored-refusal' } {
  emitRefusal(session, {
    code: 'unrepresentable',
    message,
    reasons: ['grid'],
  });
  return { allow: false, reason: 'authored-refusal' };
}

export function getHostEditor(session: AuthoredSession): Editor | undefined {
  return session.host.getEditor?.() as Editor | undefined;
}

export function emitRefusal(
  session: AuthoredSession,
  refusal: AuthoredRefusal
): void {
  for (const listener of [...session.refusalListeners]) {
    try {
      listener(refusal);
    } catch {
      // isolate refusal listener errors
    }
  }
}

export function activeViewAuthored(
  session: AuthoredSession
): ViewAuthoredState | undefined {
  return session.viewAuthoredStack.at(-1);
}

export function effectiveMode(
  session: AuthoredSession
): 'editing' | 'suggesting' {
  const av = activeViewAuthored(session);
  if (av && 'intent' in av && av.intent !== undefined) {
    return av.intent === 'propose' ? 'suggesting' : 'editing';
  }
  return session.state.mode;
}

export function isPreviewViewActive(session: AuthoredSession): boolean {
  const av = activeViewAuthored(session);
  return Boolean(av && 'preview' in av && av.preview !== undefined);
}

function resolveConfiguredAuthorId(
  options: AuthoredOptions
): string | undefined {
  const raw =
    typeof options.authorId === 'function'
      ? options.authorId()
      : options.authorId;
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

export function currentAuthorId(session: AuthoredSession): string {
  return (
    session.activeAuthorOverride ??
    session.authorOverride ??
    resolveConfiguredAuthorId(session.options) ??
    session.host.userId ??
    'local'
  );
}

export function nextMonotonicCreatedAt(session: AuthoredSession): number {
  const now = session.options.now?.() ?? Date.now();
  session.lastTimestamp = Math.max(now, session.lastTimestamp + 1);
  return session.lastTimestamp;
}

export function isTargetLocked(
  session: AuthoredSession,
  path: Path,
  root?: string
): boolean {
  const lockPort = session.host.getPort(LockPolicyPort);
  if (!lockPort) return false;
  const docRoot = normalizeRoot(root);
  return (
    lockPort.isRootLocked(docRoot) ||
    (docRoot !== undefined && lockPort.isRootLocked('main')) ||
    lockPort.isPathLocked(path, docRoot)
  );
}

export function runPreLens(
  session: AuthoredSession,
  view: ReadView
): ReadView | null {
  return session.host.projectOtherReadCaps
    ? session.host.projectOtherReadCaps(view, AUTHORED_CAPABILITY_ID)
    : null;
}

function getCurrentDoc(session: AuthoredSession): DocumentValue {
  return session.activeTx
    ? session.activeTx.tx.getValue()
    : session.host.getValue();
}

export function getLiveSuggestions(
  session: AuthoredSession
): SuggestionRecord[] {
  return readSuggestionsFromValue(getCurrentDoc(session));
}

export function buildDeleteAuthoredChangeStep(
  session: AuthoredSession,
  id: string
): Step[] {
  const existing = getCurrentDoc(session).records?.['authored-changes']?.[id];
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
}

export function buildSetAuthoredVerdictSteps(
  session: AuthoredSession,
  ids: ReadonlyArray<string | undefined>,
  outcome: AuthoredOutcome
): Step[] {
  const steps: Step[] = [];
  const seen = new Set<string>();
  const existingMap = getCurrentDoc(session).records?.['authored-verdicts'];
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
}

export function commitAuthoredSteps(
  session: AuthoredSession,
  steps: readonly Step[],
  origin: 'authored:accept' | 'authored:reject'
): boolean {
  if (steps.length === 0) return false;
  if (session.activeTx !== null) {
    session.allowInternalDecide = true;
    for (const step of steps) {
      session.activeTx.pushStep(step);
    }
    return true;
  }
  const committed = session.host.applySteps(steps, { origin, save: true });
  return committed !== null;
}

export function collectTouchedSuggestionIds(
  steps: readonly Step[]
): Set<string> {
  const touched = new Set<string>();
  for (const step of steps) {
    if (step.kind === 'recordOp' && step.collection === 'suggestions') {
      touched.add(step.id);
    }
  }
  return touched;
}

export function getVisibleLiveSuggestions(
  session: AuthoredSession
): SuggestionRecord[] {
  const raw = session.host.getValue();
  const rawView = toReadView(raw, null, null);
  const preView = runPreLens(session, rawView);
  if (!preView || preView === rawView) return getLiveSuggestions(session);
  return prepareAuthoredProjection(raw.children, raw.roots, preView)
    .suggestions;
}

export function buildAcceptSteps(
  session: AuthoredSession,
  sug: SuggestionRecord,
  allSuggestions: readonly SuggestionRecord[]
): Step[] {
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
  const afterSplice = applyStep(getCurrentDoc(session), spliceStep);
  const skipIds = new Set<string>([sug.id]);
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
    ...buildDeleteAuthoredChangeStep(session, sug.id),
    ...buildSetAuthoredVerdictSteps(session, [sug.id, sug.groupId], 'accepted'),
    ...buildRemapRecordSteps(
      allSuggestions,
      [spliceStep],
      afterSplice,
      skipIds
    ),
  ];
}

export function findDecisionRewindEntry(
  session: AuthoredSession,
  target?: AuthoredRewindTarget
): DecisionRewindEntry | null {
  for (let i = session.decisionRewindStack.length - 1; i >= 0; i -= 1) {
    const entry = session.decisionRewindStack[i];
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
}

export function canApplyDecisionRewind(
  session: AuthoredSession,
  entry: DecisionRewindEntry
): boolean {
  if (entry.inverseSteps.length === 0) return false;
  const currentDoc = session.host.getValue();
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
    const stepRec = step as Readonly<Record<string, unknown>>;
    const stepRoot =
      typeof stepRec.root === 'string' ? stepRec.root : undefined;
    for (const key of ['path', 'parentPath', 'from', 'to'] as const) {
      const candidate = stepRec[key];
      if (
        Array.isArray(candidate) &&
        isTargetLocked(session, candidate as Path, stepRoot)
      ) {
        return false;
      }
    }
  }
  try {
    applyStepsToValue(currentDoc, entry.inverseSteps);
    return true;
  } catch {
    return false;
  }
}

export function runWithDecidingBypass<T>(
  session: AuthoredSession,
  fn: () => T
): T {
  session.decidingDepth += 1;
  session.allowInternalDecide = true;
  const reapply = session.activeRawTxRestorer?.();
  try {
    return fn();
  } finally {
    reapply?.();
    session.decidingDepth = Math.max(0, session.decidingDepth - 1);
  }
}
