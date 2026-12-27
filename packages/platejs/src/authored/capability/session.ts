import {
  applyStepsToValue,
  type CapabilitySlot,
  type DocumentValue,
  type Editor,
  LockPolicyPort,
  type Path,
  type ReadView,
  type Step,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import type { ViewAuthoredState } from '../../core/view-authored-state';
import {
  AUTHORED_CAPABILITY_ID,
  type AuthoredApi,
  type AuthoredOptions,
  type AuthoredState,
} from '../contracts';
import { getAuthoredEntries, getMarkChangeId } from '../node-helpers';
import type { PasteTracker } from '../paste';
import type {
  AuthoredRefusal,
  AuthoredRewindTarget,
  AuthoredView,
} from '../types';
import { readVerdictOutcomeFromMap, walkDocPreOrder } from '../verdict-helpers';

type AuthoredCapabilityHost = Parameters<
  CapabilitySlot<AuthoredState, AuthoredApi>['createSessionState']
>[0];

const MAX_DECISION_REWIND_ENTRIES = 100;

export type DecisionRewindEntry = {
  readonly changeIds: ReadonlySet<string>;
  readonly inverseSteps: readonly Step[];
  rewound: boolean;
  readonly stepId: string;
};

interface PendingProposeSpec {
  readonly authorId?: string;
  readonly changeId: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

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
  authorOverride: string | undefined;
  readonly bypassedStepIndices: Set<number>;
  decidingDepth: number;
  readonly decisionRewindStack: DecisionRewindEntry[];
  readonly host: AuthoredCapabilityHost;
  lastTimestamp: number;
  nextRewindStepSeq: number;
  readonly options: AuthoredOptions;
  readonly pasteState: PasteTracker;
  pendingPropose: PendingProposeSpec | null;
  readonly refusalListeners: Set<(refusal: AuthoredRefusal) => void>;
  sessionHasInlineAuthored: boolean | null;
  readonly state: AuthoredState;
  readonly viewAuthoredStack: ViewAuthoredState[];
}

function initialViewFromOptions(options: AuthoredOptions): AuthoredView {
  if (options.view) return options.view;
  if (options.preview) return { preview: options.preview };
  return { intent: options.intent ?? 'edit' };
}

function seedNextSugId(doc: DocumentValue): number {
  let maxId = 0;
  const bumpFromId = (raw: string | null | undefined) => {
    if (!raw) return;
    const match = /_(\d+)(?::[a-z]+)?$/.exec(raw);
    if (!match) return;
    const n = Number.parseInt(match[1], 10);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  };
  walkDocPreOrder(doc, (node) => {
    for (const entry of getAuthoredEntries(node)) {
      bumpFromId(getMarkChangeId(entry));
      if (typeof entry.groupId === 'string') bumpFromId(entry.groupId);
    }
  });
  for (const colName of ['authored-verdicts', 'authored-changes'] as const) {
    const col = doc.records?.[colName];
    if (!col || typeof col !== 'object') continue;
    for (const [k, v] of Object.entries(col)) {
      bumpFromId(k);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const rec = v as Record<string, unknown>;
        if (typeof rec.change === 'string') bumpFromId(rec.change);
        if (typeof rec.changeId === 'string') bumpFromId(rec.changeId);
        if (typeof rec.id === 'string') bumpFromId(rec.id);
      }
    }
  }
  return maxId + 1;
}

export function createAuthoredSession(
  host: AuthoredCapabilityHost,
  options: AuthoredOptions
): AuthoredSession {
  const state: AuthoredState = {
    nextSugId: seedNextSugId(host.getValue()),
    view: initialViewFromOptions(options),
  };
  return {
    activeAuthorOverride: undefined,
    authorOverride: undefined,
    bypassedStepIndices: new Set<number>(),
    decidingDepth: 0,
    decisionRewindStack: [],
    host,
    lastTimestamp: 0,
    nextRewindStepSeq: 1,
    options,
    pasteState: { active: 0, pendingHtml: 0, pendingHtmlReleases: new Set() },
    pendingPropose: null,
    refusalListeners: new Set(),
    sessionHasInlineAuthored: null,
    state,
    viewAuthoredStack: [],
  };
}

export function resetSessionTxFlags(session: AuthoredSession): void {
  session.pendingPropose = null;
  session.bypassedStepIndices.clear();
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

function activeViewAuthored(
  session: AuthoredSession
): ViewAuthoredState | undefined {
  return session.viewAuthoredStack.at(-1);
}

export function effectiveView(session: AuthoredSession): AuthoredView {
  return activeViewAuthored(session) ?? session.state.view;
}

export function isProposingActive(session: AuthoredSession): boolean {
  const view = effectiveView(session);
  return 'intent' in view && view.intent === 'propose';
}

export function isPreviewViewActive(session: AuthoredSession): boolean {
  const view = effectiveView(session);
  return 'preview' in view && view.preview !== undefined;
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
    session.pendingPropose?.authorId ??
    session.authorOverride ??
    resolveConfiguredAuthorId(session.options) ??
    session.host.userId ??
    'local'
  );
}

export function nextChangeId(
  session: AuthoredSession,
  authorOverride?: string
): string {
  const custom = session.options.createChangeId?.();
  if (typeof custom === 'string' && custom.length > 0) return custom;
  const actor = authorOverride ?? currentAuthorId(session);
  const id = `sug_${actor}_${session.state.nextSugId}`;
  session.state.nextSugId += 1;
  return id;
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
  try {
    return fn();
  } finally {
    session.decidingDepth = Math.max(0, session.decidingDepth - 1);
  }
}
