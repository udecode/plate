import {
  AuthoredPolicyPort,
  type DocumentValue,
  sameValue,
  type Selection,
} from '../../core';
import { decisionRepairs } from '../../core/element-ids';
import type { ViewAuthoredState } from '../../core/view-authored-state';
import { wrapProjectedTransaction } from '../../lens/scope-projection';
import { clampSelectionForDoc } from '../../lens/scope-selection';
import {
  type AuthoredApi,
  type AuthoredProposeOptions,
  type AuthoredRewindResult,
  GRID_REPLAY_MESSAGE,
} from '../contracts';
import { captureGridReplay } from '../grid-replay';
import { PORT_PASTE_STATE } from '../paste';
import { toReadView } from '../pre-view';
import { projectDocumentAuthored } from '../projection';
import { computeAuthoredReview } from '../review/compute';
import type {
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
} from '../types';
import { isPlainRecord } from '../verdict-helpers';
import { AUTHORED_OUTCOMES, resolveAuthoredOutcomeEditor } from '../view-state';
import {
  type AuthoredSession,
  canApplyDecisionRewind,
  effectiveView,
  emitRefusal,
  findDecisionRewindEntry,
  getHostEditor,
  nextChangeId,
  runWithDecidingBypass,
} from './session';

const AUTHORED_PASS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'getView isTxProposing markBypassedStepRange project reviewFor reviewOf runInViewGate subscribeRefusals withViewAuthored wrapForView'.split(
      ' '
    )
  );

const PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'accept acceptAll acceptGroup decide reject rejectAll rejectGroup setAuthor setView'.split(
      ' '
    )
  );

export function createAuthoredApi(session: AuthoredSession): AuthoredApi {
  const api: AuthoredApi = {
    activateTxPropose: (opts?: AuthoredProposeOptions) => {
      const explicit =
        typeof opts?.changeId === 'string' && opts.changeId.length > 0
          ? opts.changeId
          : typeof opts?.id === 'string' && opts.id.length > 0
            ? opts.id
            : undefined;
      const authorId =
        typeof opts?.authorId === 'string' && opts.authorId.length > 0
          ? opts.authorId
          : undefined;
      const changeId = explicit ?? nextChangeId(session, authorId);
      session.pendingPropose = {
        ...(authorId ? { authorId } : {}),
        changeId,
        ...(opts?.data && isPlainRecord(opts.data) ? { data: opts.data } : {}),
      };
      return changeId;
    },
    canRewind: (target?: AuthoredRewindTarget): boolean => {
      const entry = findDecisionRewindEntry(session, target);
      return entry !== null && canApplyDecisionRewind(session, entry);
    },
    captureReplayGuard: (commit) =>
      captureGridReplay(commit, () => {
        emitRefusal(session, {
          code: 'unrepresentable',
          message: GRID_REPLAY_MESSAGE,
          reasons: ['grid'],
        });
      }),
    clampSelection: clampSelectionForDoc,
    getView: () => effectiveView(session),
    isTxProposing: () =>
      session.decidingDepth === 0 &&
      session.bypassedStepIndices.size === 0 &&
      (session.pendingPropose !== null ||
        effectiveView(session).intent === 'propose'),
    project: (value: DocumentValue, mode: 'accepted' | 'proposed') =>
      projectDocumentAuthored(value, mode, true).document,
    projectTransaction: wrapProjectedTransaction,
    refreshRead: () => {
      session.host.invalidateRead?.();
    },
    reviewOf: (node: unknown): AuthoredReview => {
      const rawDoc = session.host.getValue();
      const curView = effectiveView(session);
      const viewMode = ('preview' in curView && curView.preview) || 'raw';
      return computeAuthoredReview(rawDoc, rawDoc, viewMode, node);
    },
    rewind: (target?: AuthoredRewindTarget): AuthoredRewindResult => {
      const entry = findDecisionRewindEntry(session, target);
      if (!entry) return Object.freeze({ status: 'empty' as const });
      if (!canApplyDecisionRewind(session, entry)) {
        return Object.freeze({
          reason: 'conflict',
          status: 'blocked' as const,
        });
      }
      const committed = runWithDecidingBypass(session, () =>
        session.host.applySteps(entry.inverseSteps, {
          origin: 'authored:rewind',
          save: true,
        })
      );
      if (!committed) {
        return Object.freeze({
          reason: 'locked',
          status: 'blocked' as const,
        });
      }
      entry.rewound = true;
      const entryIdx = session.decisionRewindStack.indexOf(entry);
      if (entryIdx !== -1) {
        session.decisionRewindStack.splice(entryIdx, 1);
      }
      const ed = getHostEditor(session);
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
      session.host.invalidateRead?.();
      return Object.freeze({ status: 'applied' as const });
    },
    setAuthor: (nextAuthor?: string) => {
      session.authorOverride = nextAuthor;
    },
    setView: (next: AuthoredView) => {
      if (sameValue(session.state.view, next)) return;
      session.state.view = next;
      session.host.invalidateRead?.();
    },
    subscribeRefusals: (listener) => {
      session.refusalListeners.add(listener);
      return () => {
        session.refusalListeners.delete(listener);
      };
    },
    withAuthor: <T>(authorId: string, fn: () => T): T => {
      const prev = session.activeAuthorOverride;
      session.activeAuthorOverride = authorId;
      try {
        return fn();
      } finally {
        session.activeAuthorOverride = prev;
      }
    },
    markBypassedStepRange: (start: number, end: number): void => {
      for (let i = start; i < end; i += 1) {
        session.bypassedStepIndices.add(i);
      }
    },
    withDecidingBypass: <T>(fn: () => T): T =>
      runWithDecidingBypass(session, fn),
    withViewAuthored: <T>(viewState: ViewAuthoredState, fn: () => T): T => {
      session.viewAuthoredStack.push(viewState);
      try {
        return fn();
      } finally {
        session.viewAuthoredStack.pop();
      }
    },
  };

  Object.assign(api, {
    decisionRepairs,
    createTxProjector: (
      sessionArg: unknown,
      stages: readonly any[],
      runCaps: (s: any, v: any, c: readonly any[]) => any
    ) => ({
      projectView: (val: DocumentValue, sel: any, marks: any) =>
        runCaps(sessionArg, toReadView(val, sel, marks), stages),
      wrap: api.projectTransaction,
    }),
    prepareScopedTx: (
      meta: import('../../core/types').CommitMeta | undefined,
      isProposeOnlyView: boolean,
      scopedUserId: string | undefined,
      rootUserId: string | undefined
    ) => {
      const isForeignProposeOnly =
        isProposeOnlyView &&
        Boolean(scopedUserId && rootUserId && scopedUserId !== rootUserId);
      const mergedMeta = isForeignProposeOnly
        ? {
            ...meta,
            save: false,
            tags: [
              ...(Array.isArray(meta?.tags)
                ? meta.tags.filter(
                    (t) => t !== 'history-push' && t !== 'history-merge'
                  )
                : []),
              'history-skip',
            ],
            userId: meta?.userId ?? scopedUserId,
          }
        : scopedUserId && !meta?.userId
          ? { ...meta, userId: scopedUserId }
          : meta;
      const gate = isProposeOnlyView
        ? (draft: import('../../core/types').CommitDraft) =>
            draft.steps.some(
              (step) =>
                step.kind === 'setProps' &&
                (Object.hasOwn(step.next, 'locked') ||
                  Object.hasOwn(step.prev, 'locked'))
            )
              ? { allow: false, reason: 'propose-only' }
              : { allow: true }
        : undefined;
      return [mergedMeta, gate] as const;
    },
    projectViewDoc: (
      rawValue: DocumentValue,
      rawView: {
        readonly children: DocumentValue['children'];
        readonly meta: NonNullable<DocumentValue['meta']>;
        readonly records: NonNullable<DocumentValue['records']>;
        readonly roots: NonNullable<DocumentValue['roots']>;
      },
      rawSelection: Selection | null,
      rawStoredMarks: Record<string, unknown> | null,
      mode: 'accepted' | 'proposed' | undefined,
      lenses: ReadonlyArray<{
        readonly projectValue: (doc: DocumentValue) => DocumentValue;
      }>,
      staticFn:
        | ((doc: DocumentValue, mode: 'accepted' | 'proposed') => DocumentValue)
        | undefined,
      runCapsAndLenses: (view: any, skipAuthored: boolean) => any,
      internalSession: any,
      skipAuth: boolean
    ) => {
      if (mode && !skipAuth) {
        let { records } = rawValue;
        for (const lens of lenses) {
          if (!records || !Object.keys(records).length) break;
          ({ records } = lens.projectValue({ ...rawView, records }));
        }
        const authoredDoc = (staticFn ?? api.project)(
          { ...rawView, records: records ?? {} },
          mode
        );
        return runCapsAndLenses(
          toReadView(
            authoredDoc,
            clampSelectionForDoc(rawSelection, authoredDoc, rawValue),
            rawStoredMarks
          ),
          false
        );
      }
      const capInst =
        !skipAuth && lenses.length > 0
          ? internalSession.capabilityInstances.get(
              Symbol.for('platejs.authored')
            )
          : undefined;
      const defer = typeof capInst?.projectRead === 'function';
      const after = runCapsAndLenses(rawView, defer);
      return defer ? capInst.projectRead(after) : after;
    },
    runInViewGate: <T>(
      fn: () => T,
      authorId: string | undefined,
      viewState: ViewAuthoredState | undefined
    ): T => {
      const withView = api.withViewAuthored;
      const inner = viewState && withView ? () => withView(viewState, fn) : fn;
      return authorId && api.withAuthor
        ? api.withAuthor(authorId, inner)
        : inner();
    },
    wrapForView: (
      wrapPlainPort: (
        raw: object,
        overrides: Record<PropertyKey, unknown>,
        fallback?: (
          prop: PropertyKey,
          fn: (...a: unknown[]) => unknown,
          obj: object
        ) => unknown
      ) => unknown,
      getActiveAuthoredView: () => ViewAuthoredState | undefined,
      isProposeOnlyView: boolean,
      isBlocked: () => boolean,
      runInWriteGate: <T>(fn: () => T) => T
    ) =>
      wrapPlainPort(
        api,
        {
          getView: () => getActiveAuthoredView() ?? api.getView(),
        },
        (prop, fn, obj) =>
          isProposeOnlyView && PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS.has(prop)
            ? () => false
            : AUTHORED_PASS.has(prop)
              ? (...a: unknown[]) => fn.apply(obj, a)
              : (...a: unknown[]) =>
                  !isBlocked() && runInWriteGate(() => fn.apply(obj, a))
      ),
  });

  PORT_PASTE_STATE.set(api, session.pasteState);
  session.host.registerPort(AuthoredPolicyPort, api);
  return api;
}
