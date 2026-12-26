import {
  AuthoredPolicyPort,
  type DocumentValue,
  type Selection,
  type Step,
} from '../../core';
import { decisionRepairs } from '../../core/element-ids';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import { clampSelectionForDoc } from '../../core/scope-selection';
import type { ViewAuthoredState } from '../../core/view-authored-state';
import {
  type AuthoredApi,
  type AuthoredProposeOptions,
  type AuthoredRewindResult,
  GRID_REPLAY_MESSAGE,
} from '../contracts';
import { captureGridReplay } from '../grid-replay';
import { PORT_PASTE_STATE } from '../paste';
import {
  projectDocumentAuthored,
  readSuggestionsFromValue,
} from '../projection';
import { computeAuthoredReview } from '../review/compute';
import type { AuthoredReview, AuthoredRewindTarget } from '../types';
import { makeDeleteSuggestionStep } from '../verdict-helpers';
import { AUTHORED_OUTCOMES, resolveAuthoredOutcomeEditor } from '../view-state';
import {
  activeViewAuthored,
  type AuthoredSession,
  buildAcceptSteps,
  buildDeleteAuthoredChangeStep,
  buildSetAuthoredVerdictSteps,
  canApplyDecisionRewind,
  commitAuthoredSteps,
  currentAuthorId,
  effectiveMode,
  emitRefusal,
  findDecisionRewindEntry,
  getHostEditor,
  getLiveSuggestions,
  getVisibleLiveSuggestions,
  isTargetLocked,
  runWithDecidingBypass,
} from './session';

const AUTHORED_PASS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'project reviewOf runInViewGate subscribeRefusals withViewAuthored wrapForView'.split(
      ' '
    )
  );

const PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'accept acceptAll acceptGroup acceptSuggestion decide reject rejectAll rejectGroup rejectSuggestion setAuthor setMode'.split(
      ' '
    )
  );

export function createAuthoredApi(session: AuthoredSession): AuthoredApi {
  const api: AuthoredApi = {
    acceptAll: () => {
      const initial = getVisibleLiveSuggestions(session);
      for (const item of initial) {
        const visible = getVisibleLiveSuggestions(session);
        if (!visible.some((s) => s.id === item.id)) continue;
        const current = getLiveSuggestions(session);
        const live = current.find((s) => s.id === item.id);
        if (!live || isTargetLocked(session, live.path, live.root)) continue;
        try {
          const steps = buildAcceptSteps(session, live, current);
          commitAuthoredSteps(session, steps, 'authored:accept');
        } catch {
          // Skip stale suggestion without dropping the remaining ones
        }
      }
    },
    acceptSuggestion: (id) => {
      if (!getVisibleLiveSuggestions(session).some((s) => s.id === id)) {
        return false;
      }
      const current = getLiveSuggestions(session);
      const sug = current.find((s) => s.id === id);
      if (!sug) return false;
      const steps = buildAcceptSteps(session, sug, current);
      return commitAuthoredSteps(session, steps, 'authored:accept');
    },
    activateTxPropose: (opts?: AuthoredProposeOptions) => {
      if (session.activeTxProposeActivator) {
        return session.activeTxProposeActivator(opts);
      }
      const explicit =
        typeof opts?.changeId === 'string' && opts.changeId.length > 0
          ? opts.changeId
          : typeof opts?.id === 'string' && opts.id.length > 0
            ? opts.id
            : null;
      if (explicit) return explicit;
      const actor = currentAuthorId(session);
      const id = `chg_${actor}_${session.state.nextSugId}`;
      session.state.nextSugId += 1;
      return id;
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
    getMode: () => effectiveMode(session),
    getSuggestions: () => getVisibleLiveSuggestions(session),
    getViewMode: () => {
      const active = activeViewAuthored(session);
      return active ? (active.preview ?? 'raw') : session.state.viewMode;
    },
    clampSelection: clampSelectionForDoc,
    project: (value: DocumentValue, mode: 'accepted' | 'proposed') =>
      projectDocumentAuthored(
        value,
        readSuggestionsFromValue(value),
        mode,
        true
      ).document,
    projectTransaction: wrapProjectedTransaction,
    refreshRead: () => {
      session.host.invalidateRead?.();
    },
    rejectAll: () => {
      const current = getVisibleLiveSuggestions(session).filter(
        (sug) => !isTargetLocked(session, sug.path, sug.root)
      );
      if (current.length === 0) return;
      const steps: Step[] = [
        ...current.flatMap((sug) => [
          makeDeleteSuggestionStep(sug),
          ...buildDeleteAuthoredChangeStep(session, sug.id),
        ]),
        ...buildSetAuthoredVerdictSteps(
          session,
          current.flatMap((sug) => [sug.id, sug.groupId]),
          'rejected'
        ),
      ];
      commitAuthoredSteps(session, steps, 'authored:reject');
    },
    rejectSuggestion: (id) => {
      if (!getVisibleLiveSuggestions(session).some((s) => s.id === id)) {
        return false;
      }
      const sug = getLiveSuggestions(session).find((s) => s.id === id);
      if (!sug) return false;
      return commitAuthoredSteps(
        session,
        [
          makeDeleteSuggestionStep(sug),
          ...buildDeleteAuthoredChangeStep(session, sug.id),
          ...buildSetAuthoredVerdictSteps(
            session,
            [sug.id, sug.groupId],
            'rejected'
          ),
        ],
        'authored:reject'
      );
    },
    reviewOf: (node: unknown): AuthoredReview => {
      const rawDoc = session.host.getValue();
      return computeAuthoredReview(
        rawDoc,
        rawDoc,
        getLiveSuggestions(session),
        session.state.viewMode,
        node
      );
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
      const committed = runWithDecidingBypass(session, () => {
        session.allowInternalInlineAuthored = true;
        session.allowInternalSuggestRecord = true;
        return session.host.applySteps(entry.inverseSteps, {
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
    setMode: (mode) => {
      if (session.state.mode === mode) return;
      session.state.mode = mode;
      session.host.invalidateRead?.();
    },
    setViewMode: (viewMode) => {
      if (session.state.viewMode === viewMode) return;
      session.state.viewMode = viewMode;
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
        runCaps(
          sessionArg,
          {
            children: val.children,
            meta: val.meta ?? {},
            records: val.records ?? {},
            roots: val.roots ?? {},
            selection: sel,
            storedMarks: marks,
          },
          stages
        ),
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
          {
            children: authoredDoc.children,
            meta: authoredDoc.meta ?? {},
            records: authoredDoc.records ?? {},
            roots: authoredDoc.roots ?? {},
            selection: clampSelectionForDoc(
              rawSelection,
              authoredDoc,
              rawValue
            ),
            storedMarks: rawStoredMarks,
          },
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
    ) => {
      const avMode = (preview: boolean) => {
        const av = getActiveAuthoredView();
        return preview
          ? av?.preview === 'accepted' || av?.preview === 'proposed'
            ? av.preview
            : av?.intent !== undefined
              ? 'raw'
              : api.getViewMode()
          : av?.intent === 'propose'
            ? 'suggesting'
            : av?.intent === 'edit'
              ? 'editing'
              : api.getMode();
      };
      return wrapPlainPort(
        api,
        { getMode: () => avMode(false), getViewMode: () => avMode(true) },
        (prop, fn, obj) =>
          isProposeOnlyView && PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS.has(prop)
            ? () => false
            : AUTHORED_PASS.has(prop)
              ? (...a: unknown[]) => fn.apply(obj, a)
              : (...a: unknown[]) =>
                  !isBlocked() && runInWriteGate(() => fn.apply(obj, a))
      );
    },
  });

  PORT_PASTE_STATE.set(api, session.pasteState);
  session.host.registerPort(AuthoredPolicyPort, api);
  return api;
}
