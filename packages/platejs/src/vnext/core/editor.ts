import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  applyProjectedTxWrapper,
  attachMetadataAlias,
  collectChangedNodeKeys,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  makeChangedSet,
  normalizeInitialMetadata,
  projectSessionReadView,
  runPluginCorrections,
  runReadProjectionCaps,
  runWithInternalReadOnlyBypass,
  type TxProjectorContext,
  validateStepsSchemaProps,
  viewToDocumentValue,
} from './commit-pipeline';
import {
  createEditorApi,
  createEditorUpdate,
  createRootScope,
} from './editor-api';
import {
  BUILTIN_EDITOR_COMMANDS,
  createPluginRuntime,
  EDITOR_PLUGIN_RUNTIMES,
  resolveCommandName,
} from './editor-plugins';
import { createEditorRead } from './editor-read';
import type {
  CreateEditorOptions,
  EditorAdmissionCheck,
  EditorApi,
  EditorKeyHelper,
  EditorRead,
  EditorUpdateHelper,
  PluginInstanceAccess,
  RootScope,
} from './editor-types';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createKit,
  getPluginExtendFns,
  isConfiguredPlugin,
  type PluginHandle,
  type PluginHandleAccess,
} from './plugins';
import {
  countWork,
  DOMHostPort,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
} from './ports';
import type { CompiledSchema } from './schema';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  isDocumentSession,
} from './session';
import { applyStep, mapSelection, type StepNodeObserver } from './steps';
import { createTransactionHandle, type Transaction } from './transaction';
import { isTrustedRemoteActive } from './trusted-remote';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryReplayExtensions,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';

export type * from './editor-types';

const noop = () => {};
function fail(msg: string): never {
  throw new Error(msg);
}
const arrChanged = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length !== b.length || a.some((v, i) => b[i] !== v);
const makeSub =
  <T>(set: Set<T>) =>
  (fn: T) => {
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  };

const kitToPluginInputs = (kit: CompiledKit): AnyPlugin[] =>
  kit.pluginsOrdered.map((e) =>
    Object.keys(e.options).length > 0 ? e.handle.configure(e.options) : e.handle
  );

const isRefusedResult = (res: unknown): boolean =>
  res === false ||
  (Boolean(res) &&
    typeof res === 'object' &&
    ((res as { allow?: unknown }).allow === false ||
      (res as { ok?: unknown }).ok === false));

const runCollectingFirstError = <T>(
  items: Iterable<T>,
  invoke: (item: T) => void
): void => {
  let firstError: unknown;
  let hasError = false;
  for (const item of items) {
    try {
      invoke(item);
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
  }
  if (hasError) throw firstError;
};

/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  let activeKit =
    options?.overrides && options.overrides.length > 0
      ? createKit([...kitToPluginInputs(kit), ...options.overrides])
      : kit;

  const normalizedInitial = normalizeInitialMetadata(
    initial as DocumentValue | InternalSession | readonly Descendant[]
  );
  let session: InternalSession = isDocumentSession(normalizedInitial)
    ? normalizedInitial
    : (createDocumentSession(normalizedInitial) as InternalSession);

  if (session.destroyed) fail(`Destroyed session "${session.id}"`);

  const listeners = new Set<(commit: Commit) => void>();
  const viewStateListeners = new Set<() => void>();
  const optionOverrides = new Map<string, Record<string, unknown>>();
  const mergeOptionOverride = (key: string, opts: unknown) => {
    optionOverrides.set(key, {
      ...optionOverrides.get(key),
      ...(opts as Record<string, unknown>),
    });
  };
  for (const ov of options?.overrides ?? []) {
    mergeOptionOverride(ov.handle.key, ov.options);
  }

  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  let dryRunDepth = 0;
  let readOnlyGuardDepth = 0;
  let activeDryRunner: ReturnType<typeof createTransactionHandle> | null = null;
  let activeDryUserTx: Transaction | null = null;
  let activeUpdateTx: Transaction | null = null;

  const viewFlags: {
    focused: boolean;
    readOnly: boolean | undefined;
    root: string;
    viewing: boolean | undefined;
  } = {
    focused: false,
    readOnly: undefined,
    root: 'main',
    viewing: undefined,
  };
  const historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }> = [];
  const admissionChecks = new Set<EditorAdmissionCheck>();
  const scopedAdmissionChecks: EditorAdmissionCheck[] = [];
  const txProjectorStack: TxProjectorContext[] = [];
  const pendingDeliveries: Array<{
    readonly commit: Commit;
    readonly skipCapabilities?: boolean;
    readonly targetSession: InternalSession;
  }> = [];

  let readCache: {
    doc: DocumentValue;
    epoch: number;
    kit: CompiledKit;
    session: InternalSession;
    version: number;
    view: ReadView;
  } | null = null;

  const clearReadCache = () => {
    readCache = null;
  };
  const getSession = () => session;
  const getEditor = () => editor;
  const getPort = <T>(token: PortToken<T>) => session.getPort(token);
  const isDryRun = () => dryRunDepth > 0;
  const isEditorDestroyed = () => destroyed;
  const isDestroyed = () => destroyed || session.destroyed;
  const isEditorReadOnlyNow = (ignoreHost?: unknown): boolean => {
    const host = getPort(DOMHostPort);
    return Boolean(
      (host && host !== ignoreHost && host.isReadOnly()) || viewFlags.readOnly
    );
  };
  const isWriteBlocked = () =>
    isDestroyed() || isEditorReadOnlyNow() || readOnlyGuardDepth > 0;
  const isMutationBlockedByReadOnly = (
    targetSession: InternalSession,
    includeGuard = false
  ): boolean =>
    (isEditorReadOnlyNow() || (includeGuard && readOnlyGuardDepth > 0)) &&
    !isInternalReadOnlyBypassActive(targetSession) &&
    !isTrustedRemoteActive(targetSession);

  const makeCommit = (
    originOrMeta: string | CommitMeta,
    overrides?: Partial<Commit>
  ): Commit => {
    const docChanged = overrides?.docChanged ?? false;
    const selectionChanged = overrides?.selectionChanged ?? false;
    return {
      after: session.valueRef,
      before: session.valueRef,
      changed: makeChangedSet(docChanged, selectionChanged),
      changes: { empty: !docChanged },
      docChanged,
      meta:
        typeof originOrMeta === 'string'
          ? { origin: originOrMeta, save: false }
          : originOrMeta,
      selectionAfter: session.selection,
      selectionBefore: session.selection,
      selectionChanged,
      steps: [],
      tags: [],
      version: session.version,
      ...overrides,
    };
  };

  const forEachCapHook = (
    targetSession: InternalSession,
    mask: number,
    fn: (inst: any) => boolean | void
  ): boolean => {
    if ((activeKit.hookMask & mask) === 0) return true;
    for (const cap of activeKit.capabilities) {
      if ((cap.hookMask & mask) === 0) continue;
      const inst = targetSession.capabilityInstances.get(cap.id);
      if (inst && fn(inst) === false) return false;
    }
    return true;
  };

  const withActiveUpdateTx = <T>(nextTx: Transaction, fn: () => T): T => {
    const prev = activeUpdateTx;
    activeUpdateTx = nextTx;
    try {
      return fn();
    } finally {
      activeUpdateTx = prev;
    }
  };

  const sessionHost: SessionHost = {
    applySteps: (steps, meta) =>
      meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(session, () => applySteps(steps, meta))
        : applySteps(steps, meta),
    canMutate: () => !isWriteBlocked() && dryRunDepth === 0,
    getPort,
    getValue: () => session.valueRef,
    invalidateRead: () => {
      clearReadCache();
      if (isDestroyed() || session.detached || inCommitLock) return;
      const commit = makeCommit('read:invalidate');
      runCollectingFirstError([...listeners], (l) => l(commit));
    },
    isDryRun,
    projectOtherReadCaps: (view, skipCapId) =>
      runReadProjectionCaps(
        session,
        view,
        activeKit.capabilities,
        new Set([skipCapId])
      ),
    registerPort: (token, impl) => session.registerPort(token, impl),
    userId: options?.userId,
  };

  if (session.detached) session.resume(activeKit.capabilities, sessionHost);
  else session.mountCapabilities(activeKit.capabilities, sessionHost);

  const projectReadView = (
    rawValue: DocumentValue,
    skipCapIds?: ReadonlySet<symbol>
  ): ReadView =>
    projectSessionReadView(
      session,
      rawValue,
      activeKit.capabilities,
      activeKit.hookMask,
      skipCapIds
    );

  const getProjectedRead = (): ReadView => {
    if (isDestroyed()) return DESTROYED_READ_VIEW;
    if (
      readCache !== null &&
      readCache.session === session &&
      readCache.version === session.version &&
      readCache.epoch === session.readEpoch &&
      readCache.kit === activeKit
    ) {
      return readCache.view;
    }
    const view = projectReadView(session.valueRef);
    readCache = {
      doc:
        (activeKit.hookMask & HOOK_PROJECT_READ) === 0
          ? attachMetadataAlias(session.valueRef)
          : viewToDocumentValue(view),
      epoch: session.readEpoch,
      kit: activeKit,
      session,
      version: session.version,
      view,
    };
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      try {
        inst.onAbort?.();
      } catch {
        // isolate abort failures
      }
    }
  };

  const deliverOneCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    const callbacks: Array<(c: Commit) => void> = [];
    if (!skipCapabilities) {
      forEachCapHook(targetSession, HOOK_ON_COMMIT, (inst) => {
        if (inst.onCommit) callbacks.push(inst.onCommit);
      });
      callbacks.push(...pluginRuntime.getCommitHandlers());
    }
    callbacks.push(...listeners);
    runCollectingFirstError(callbacks, (cb) => cb(commit));
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    pendingDeliveries.push({ commit, skipCapabilities, targetSession });
    if (deliveringCommit) return;
    deliveringCommit = true;
    try {
      runCollectingFirstError(
        (function* drainDeliveries() {
          while (pendingDeliveries.length > 0 && !isEditorDestroyed()) {
            const next = pendingDeliveries.shift();
            if (next) yield next;
          }
        })(),
        (d) => deliverOneCommit(d.targetSession, d.commit, d.skipCapabilities)
      );
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
  };

  const isSessionOwned = (target: InternalSession): boolean =>
    !destroyed &&
    !target.destroyed &&
    !target.detached &&
    target.getActiveHost() === sessionHost;

  const isActiveOwned = (target: InternalSession): boolean =>
    isSessionOwned(target) && session === target;

  const checkAdmission = (
    targetSession: InternalSession,
    draft: CommitDraft
  ): boolean => {
    for (const check of [...admissionChecks, ...scopedAdmissionChecks]) {
      if (isRefusedResult(check(draft))) return false;
    }
    const invariants = pluginRuntime.getInvariants();
    if (invariants.length > 0) {
      const invCtx = { ...draft, document: draft.after, draft, editor };
      for (const inv of [...invariants]) {
        if (isRefusedResult(inv.check(invCtx))) return false;
      }
    }
    return forEachCapHook(
      targetSession,
      HOOK_BEFORE_COMMIT,
      (inst) => !inst.beforeCommit || Boolean(inst.beforeCommit(draft).allow)
    );
  };

  const admitDraft = (
    targetSession: InternalSession,
    draft: CommitDraft,
    docChanged: boolean,
    hasMutableChange: boolean,
    includeReadOnlyGuard: boolean
  ): boolean =>
    !(
      hasMutableChange &&
      isMutationBlockedByReadOnly(targetSession, includeReadOnlyGuard)
    ) &&
    (!docChanged ||
      validateStepsSchemaProps(draft.steps, draft.after, activeKit.schema)) &&
    checkAdmission(targetSession, draft);

  const commitSteps = (
    targetSession: InternalSession,
    beforeValue: DocumentValue,
    afterValue: DocumentValue,
    beforeSel: Selection | null,
    afterSel: Selection | null,
    afterStoredMarks: Readonly<Record<string, unknown>> | null,
    steps: readonly Step[],
    meta: CommitMeta,
    onPublish?: () => void,
    beforePublishTx?: Transaction,
    extraTags?: Set<string>
  ): Commit | null => {
    const abort = (): null => {
      abortCapabilities(targetSession);
      return null;
    };
    if (!isActiveOwned(targetSession)) return abort();
    const docChanged =
      steps.some(isMeaningfulDocStep) && afterValue !== beforeValue;
    const selectionChanged =
      afterSel !== beforeSel || steps.some((s) => s.kind === 'setSelection');
    const storedMarksChanged = afterStoredMarks !== targetSession.storedMarks;
    const hasFieldUpdates = Boolean(
      (meta as Record<string, unknown>).__hasFieldChanges
    );
    if (
      !docChanged &&
      !selectionChanged &&
      !storedMarksChanged &&
      !hasFieldUpdates
    ) {
      return abort();
    }

    const frozenSteps = Object.freeze(steps.slice());
    const draft: CommitDraft = {
      after: afterValue,
      before: beforeValue,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };

    const veto = (): null => {
      countWork('commit.veto');
      return abort();
    };

    if (
      !admitDraft(
        targetSession,
        draft,
        docChanged,
        docChanged || storedMarksChanged || hasFieldUpdates,
        false
      )
    ) {
      return veto();
    }
    if (!isActiveOwned(targetSession)) return abort();

    forEachCapHook(targetSession, HOOK_PREPARE_COMMIT, (inst) => {
      inst.prepareCommit?.(draft);
    });
    for (const handler of [...pluginRuntime.getBeforePublishHandlers()]) {
      if (
        isRefusedResult(
          handler({ commit: draft, draft, editor, tx: beforePublishTx ?? null })
        )
      ) {
        return veto();
      }
    }

    if (!isActiveOwned(targetSession)) return abort();
    if (docChanged) targetSession.anchors.mapSteps(frozenSteps);

    targetSession.valueRef = afterValue;
    targetSession.selection = afterSel;
    targetSession.storedMarks = afterStoredMarks;
    targetSession.version += 1;
    if (docChanged) targetSession.docVersion += 1;
    if (selectionChanged) targetSession.selectionVersion += 1;
    clearReadCache();
    countWork('commit.publish');

    const baseTags =
      typeof meta.tags === 'string'
        ? [meta.tags]
        : Array.isArray(meta.tags)
          ? meta.tags
          : [];
    const finalTags = extraTags?.size
      ? [...new Set([...baseTags, ...extraTags])]
      : [...baseTags];
    const commit = makeCommit(meta, {
      ...draft,
      changed: makeChangedSet(
        docChanged,
        selectionChanged,
        docChanged
          ? collectChangedNodeKeys(targetSession, frozenSteps, afterValue)
          : []
      ),
      docChanged,
      meta: finalTags.length > 0 ? { ...meta, tags: finalTags } : meta,
      selectionChanged,
      tags: finalTags,
      version: targetSession.version,
    });
    lastCommitRef = commit;
    onPublish?.();
    deliverCommit(targetSession, commit);
    return commit;
  };

  const runLockedCommit = (
    errMsg: string,
    body: (
      targetSession: InternalSession,
      stagedTracker: ReturnType<InternalSession['createStagedTracker']>,
      markCommitted: () => void
    ) => Commit | null,
    onFinally?: () => void
  ): Commit | null => {
    if (inCommitLock) fail(errMsg);
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    let didCommit = false;
    try {
      return body(targetSession, stagedTracker, () => {
        stagedTracker.commit();
        didCommit = true;
        inCommitLock = false;
      });
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      onFinally?.();
      inCommitLock = false;
    }
  };

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (
      readOnlyGuardDepth > 0 ||
      !isSessionOwned(session) ||
      steps.length === 0
    ) {
      return null;
    }
    if (dryRunDepth > 0) {
      if (activeDryRunner === null) fail('applySteps() in editor.can()');
      for (const step of steps) activeDryRunner.txHandle.pushStep(step);
      return null;
    }
    if (
      steps.some(isMeaningfulDocStep) &&
      isMutationBlockedByReadOnly(session)
    ) {
      countWork('commit.veto');
      return null;
    }
    return runLockedCommit(
      'Nested editor.applySteps()',
      (targetSession, stagedTracker, markCommitted) => {
        const beforeValue = targetSession.valueRef;
        const beforeSel = targetSession.selection;
        let curValue = beforeValue;
        let curSel = beforeSel;
        for (const step of steps) {
          if (step.kind === 'setSelection') curSel = step.next;
          else {
            curValue = applyStep(curValue, step, stagedTracker);
            curSel = mapSelection(curSel, step);
          }
        }
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          targetSession.storedMarks,
          steps,
          meta ?? {},
          markCommitted
        );
      }
    );
  }

  const resolveActiveTxProjector = (): TxProjectorContext | undefined => {
    if (txProjectorStack.length > 0) return txProjectorStack.at(-1);
    if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) return undefined;
    return {
      projectView: (val, sel, marks) =>
        runReadProjectionCaps(
          session,
          {
            children: val.children,
            meta: val.meta ?? {},
            records: val.records ?? {},
            roots: val.roots ?? {},
            selection: sel,
            storedMarks: marks,
          },
          activeKit.capabilities
        ),
    };
  };

  const createPreparedTx = (
    targetSession: InternalSession,
    onReplaceNode: StepNodeObserver,
    stateFields: Map<object, unknown>
  ) => {
    const beforeValue = targetSession.valueRef;
    const beforeSel = targetSession.selection;
    const txProjector = resolveActiveTxProjector();
    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: targetSession.storedMarks,
      beforeValue,
      getNodeKey: targetSession.getNodeKey,
      onReplaceNode,
      projectForRead: txProjector
        ? (doc) =>
            viewToDocumentValue(
              txProjector.projectView(doc, beforeSel, targetSession.storedMarks)
            )
        : undefined,
      resolvePlugin: (handle) => {
        const {
          api,
          commands,
          do: d,
          update,
        } = (txProjector?.txEditor ?? editor).plugin(handle);
        return { ...api, ...commands, api, commands, do: d, update };
      },
      schema: activeKit.schema,
      stateFields,
    });
    const userTx = txProjector
      ? applyProjectedTxWrapper(
          runner.txHandle,
          runner.getCurValue,
          runner.getCurSel,
          runner.getCurStoredMarks,
          txProjector.projectView,
          targetSession,
          txProjector.txEditor
        )
      : runner.txHandle;
    return { beforeSel, beforeValue, runner, userTx };
  };

  const buildEffectiveMeta = (
    runner: ReturnType<typeof createTransactionHandle>,
    targetSession: InternalSession,
    baseMeta: CommitMeta
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...baseMeta };
    if (runner.hasFieldChanges()) out.__hasFieldChanges = true;
    if (runner.getCurStoredMarks() !== targetSession.storedMarks) {
      out.__hasStoredMarksChange = true;
    }
    return out;
  };

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (readOnlyGuardDepth > 0 || !isSessionOwned(session)) return null;
    let runnerRef: ReturnType<typeof createTransactionHandle> | undefined;
    return runLockedCommit(
      'Nested editor.tx()',
      (targetSession, stagedTracker, markCommitted) => {
        const { beforeSel, beforeValue, runner, userTx } = createPreparedTx(
          targetSession,
          stagedTracker,
          targetSession.stateFields
        );
        runnerRef = runner;
        withActiveUpdateTx(userTx, () => {
          const interceptors: Array<
            (t: Transaction, next: () => void) => void
          > = [];
          forEachCapHook(targetSession, HOOK_INTERCEPT_TX, (inst) => {
            if (inst.interceptTx) interceptors.push(inst.interceptTx);
          });
          let idx = 0;
          const dispatch = (): void => {
            if (idx < interceptors.length) {
              const cur = interceptors[idx];
              idx += 1;
              cur(runner.txHandle, dispatch);
            } else fn(userTx);
          };
          dispatch();
          runPluginCorrections(runner, editor, pluginRuntime.getCorrections());
        });

        const runnerFlags = runner.getHistoryFlags();
        let mergedSave = runnerFlags.save ?? meta.save;
        let mergedMerge = runnerFlags.merge;
        for (const scope of historyMetaStack) {
          if (scope.save === false) mergedSave = false;
          if (scope.merge === false) mergedMerge = false;
        }
        const effectiveMeta = buildEffectiveMeta(runner, targetSession, meta);
        if (mergedSave !== undefined) effectiveMeta.save = mergedSave;
        if (mergedMerge !== undefined) effectiveMeta.merge = mergedMerge;
        const curValue = runner.getCurValue();
        const curSel = runner.getCurSel();
        const curStoredMarks = runner.getCurStoredMarks();
        const recordedSteps = runner.getSteps();
        const extraTags = new Set(runner.getTags());
        runner.seal();
        const bpTags = {
          add: (tag: string) => {
            extraTags.add(tag);
          },
          has: (tag: string) => extraTags.has(tag),
        };
        const beforePublishTx = new Proxy(userTx, {
          get: (t, p) => (p === 'tags' ? bpTags : Reflect.get(t, p, t)),
        });
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          curStoredMarks,
          recordedSteps,
          effectiveMeta,
          () => {
            runner.applyStagedFields();
            markCommitted();
          },
          beforePublishTx,
          extraTags
        );
      },
      () => runnerRef?.seal()
    );
  }

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    if (dryRunDepth > 0) {
      if (activeDryRunner === null) fail('editor.tx() in editor.can()');
      const targetTx = activeDryUserTx ?? activeDryRunner.txHandle;
      withActiveUpdateTx(targetTx, () => fn(targetTx));
      return null;
    }
    return runTxNow(fn, meta);
  }

  const pluginRuntime = createPluginRuntime({
    clonePluginOptions: options?.clonePluginOptions,
    getActiveKit: () => activeKit,
    getActiveUpdateTx: () => activeUpdateTx,
    getEditor,
    getSession,
    optionOverrides,
    setActiveUpdateTx: (nextTx) => {
      activeUpdateTx = nextTx;
    },
    skipPluginActivation: options?.skipPluginActivation,
    tx,
  });

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => getPort(HistoryReplayPort);
  const getLastCommit = () => lastCommitRef;

  const surface: EditorSurfaceRuntime = {
    getDocValue: () => {
      getProjectedRead();
      return readCache?.doc ?? session.valueRef;
    },
    getEditor,
    getHistoryPort,
    getLastCommit,
    getProjectedRead,
    getSession,
    hasReadMiddleware: pluginRuntime.hasReadMiddleware,
    historyMetaStack,
    isDestroyed,
    isFocused: () => getPort(DOMHostPort)?.isFocused() ?? viewFlags.focused,
    isProjected: () => (activeKit.hookMask & HOOK_PROJECT_READ) !== 0,
    isReadOnly: isEditorReadOnlyNow,
    isViewing: () => Boolean(viewFlags.viewing),
    isWriteBlocked,
    resolveInstalledPluginApi: pluginRuntime.resolveInstalledPluginApi,
    rootName: () => viewFlags.root,
    runWithCommandMiddleware: pluginRuntime.runWithCommandMiddleware,
    runWithReadMiddleware: pluginRuntime.runWithReadMiddleware,
    setFocused: (focused: boolean) => {
      viewFlags.focused = focused;
    },
    tx,
  };

  const read = createEditorRead(surface);
  const editorUpdate = createEditorUpdate(surface, read);
  const editorApi = createEditorApi(surface, read);
  const editorKeyId = options?.id ?? `ed_${session.id}`;
  const editorKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node) return editorKeyId;
      const target = Array.isArray(node) ? read.node(node) : node;
      return target ? String(session.getNodeKey(target)) : editorKeyId;
    },
    { id: editorKeyId }
  );

  const subscribe = makeSub(listeners);

  const editor: Editor = {
    _resolvePlugin: pluginRuntime.resolvePlugin,
    anchor: <T = any>(target: any) => {
      let released = false;
      const isObj = Boolean(target && typeof target === 'object');
      const anchorVal =
        isObj && 'anchor' in target && 'focus' in target
          ? session.anchors.createRange(
              target.anchor,
              target.focus,
              target.root
            )
          : isObj && 'path' in target
            ? session.anchors.createPoint(target, target.root)
            : null;
      return {
        release: () => {
          released = true;
          anchorVal?.destroy();
        },
        resolve: () =>
          released
            ? null
            : (((anchorVal ? anchorVal.read() : target) ?? null) as T | null),
      };
    },
    api: editorApi,
    applySteps,
    attach: (lazyPlugins) => {
      if (!isSessionOwned(session) || lazyPlugins.length === 0) return;
      if (inCommitLock) fail('editor.attach() in tx');
      const reconfiguredCapIds = new Set<symbol>();
      const prevKit = activeKit;
      const prevOverrides = new Map(optionOverrides);
      const prevCapIds = new Set(session.capabilityInstances.keys());
      const replacedReconfiguredIds = new Set<symbol>();
      const nextKit = createKit([
        ...kitToPluginInputs(activeKit),
        ...lazyPlugins,
      ]);
      try {
        for (const lp of lazyPlugins) {
          if (!isConfiguredPlugin(lp)) continue;
          const { handle } = lp;
          mergeOptionOverride(handle.key, lp.options);
          const { capabilities: caps } = handle.spec;
          if (!caps) continue;
          const list =
            typeof caps === 'function'
              ? caps({
                  ...(handle.defaultOptions as Record<string, unknown>),
                  ...optionOverrides.get(handle.key),
                })
              : caps;
          for (const c of list) reconfiguredCapIds.add(c.id);
        }
        activeKit = nextKit;
        clearReadCache();
        session.mountCapabilities(
          activeKit.capabilities.filter((c) => !prevCapIds.has(c.id)),
          sessionHost,
          false
        );
        pluginRuntime.activateKitLifecyclePlugins(activeKit);
        for (const cap of activeKit.capabilities) {
          if (reconfiguredCapIds.has(cap.id) && prevCapIds.has(cap.id)) {
            session.mountCapabilities([cap], sessionHost, true);
            replacedReconfiguredIds.add(cap.id);
          }
        }
      } catch (error) {
        activeKit = prevKit;
        optionOverrides.clear();
        for (const [k, v] of prevOverrides) optionOverrides.set(k, v);
        clearReadCache();
        for (const capId of [...session.capabilityInstances.keys()]) {
          if (!prevCapIds.has(capId)) session.removeCapability(capId);
        }
        const prevReconfigured = prevKit.capabilities.filter((c) =>
          replacedReconfiguredIds.has(c.id)
        );
        if (prevReconfigured.length > 0) {
          try {
            session.mountCapabilities(prevReconfigured, sessionHost, true);
          } catch {
            // best-effort restore of reconfigured capabilities
          }
        }
        throw error;
      }

      const affectedSet = new Set<string>();
      for (const [type, fn] of activeKit.domElementSpecs) {
        if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
      }
      for (const [type, entry] of activeKit.renderStaticByType) {
        if (prevKit.renderStaticByType.get(type)?.render !== entry.render) {
          affectedSet.add(type);
        }
      }
      for (const entry of activeKit.pluginsOrdered) {
        if (prevKit.pluginsByKey.get(entry.key)?.handle !== entry.handle) {
          affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
        }
      }
      const hasGlobalSpecRefresh =
        arrChanged(activeKit.domLeafSpecs, prevKit.domLeafSpecs) ||
        arrChanged(activeKit.injects, prevKit.injects);

      deliverCommit(
        session,
        makeCommit('kit:attach', {
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasGlobalSpecRefresh ? { hasNewLeafSpecs: true } : {}),
          },
        }),
        true
      );
    },
    can: Object.assign(
      (fn: (tx: Transaction) => void) => {
        if (!isSessionOwned(session)) return false;
        dryRunDepth += 1;
        const prevDryRunner = activeDryRunner;
        const prevDryUserTx = activeDryUserTx;
        try {
          const { runner: dryRunner, userTx: dryUserTx } = createPreparedTx(
            session,
            noop,
            new Map(session.stateFields)
          );
          activeDryRunner = dryRunner;
          activeDryUserTx = dryUserTx;
          try {
            withActiveUpdateTx(dryUserTx, () => {
              fn(dryUserTx);
              runPluginCorrections(
                dryRunner,
                editor,
                pluginRuntime.getCorrections()
              );
            });
          } finally {
            activeDryRunner = null;
            activeDryUserTx = null;
            dryRunner.seal();
          }
          const steps = Object.freeze(dryRunner.getSteps().slice());
          const dryMeta = buildEffectiveMeta(dryRunner, session, {
            origin: 'dry-run',
            save: false,
          });
          const hasFieldOrMarks = Boolean(
            dryMeta.__hasFieldChanges || dryMeta.__hasStoredMarksChange
          );
          if (steps.length === 0 && !hasFieldOrMarks) return false;
          const afterValue = dryRunner.getCurValue();
          const docChanged =
            steps.some(isMeaningfulDocStep) && afterValue !== session.valueRef;
          return admitDraft(
            session,
            {
              after: afterValue,
              before: session.valueRef,
              meta: dryMeta,
              selectionAfter: dryRunner.getCurSel(),
              selectionBefore: session.selection,
              steps,
            },
            docChanged,
            docChanged || hasFieldOrMarks,
            true
          );
        } catch {
          return false;
        } finally {
          activeDryRunner = prevDryRunner;
          activeDryUserTx = prevDryUserTx;
          dryRunDepth -= 1;
        }
      },
      {
        command: (name: unknown) => {
          const cmdName = resolveCommandName(name);
          if (
            !cmdName ||
            isDestroyed() ||
            (isWriteBlocked() && cmdName !== 'select')
          ) {
            return false;
          }
          if (cmdName === 'undo' || cmdName === 'redo') {
            const h = getHistoryPort();
            return (cmdName === 'undo' ? h?.canUndo() : h?.canRedo()) ?? false;
          }
          if (
            BUILTIN_EDITOR_COMMANDS.has(cmdName) ||
            pluginRuntime.hasCommandMiddleware(cmdName)
          ) {
            return true;
          }
          for (const entry of activeKit.pluginsOrdered) {
            const { spec } = entry.handle;
            if (
              typeof spec.commands !== 'function' &&
              typeof spec.update !== 'function' &&
              getPluginExtendFns(entry.handle).length === 0
            ) {
              continue;
            }
            const inst = pluginRuntime.getPluginInstance(entry.handle);
            const sub = cmdName.startsWith(`${entry.key}.`)
              ? cmdName.slice(entry.key.length + 1)
              : cmdName;
            for (const bag of [
              inst.do as Record<string, unknown>,
              inst.update as Record<string, unknown>,
            ]) {
              if (
                typeof bag[cmdName] === 'function' ||
                typeof bag[sub] === 'function'
              ) {
                return true;
              }
            }
          }
          return false;
        },
      }
    ),
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      pluginRuntime.cleanupAll();
      clearReadCache();
      lastCommitRef = null;
      listeners.clear();
      viewStateListeners.clear();
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort,
    getSession,
    id: editorKeyId,
    key: editorKey,
    get kit() {
      return activeKit;
    },
    lastCommit: getLastCommit,
    plugin: pluginRuntime.getPluginInstance,
    read,
    root: (name = 'main') =>
      createRootScope({ api: editorApi, read, tx }, name),
    subscribe,
    subscribeCommit: subscribe,
    swapSession: (next) => {
      if (destroyed) return session;
      if (inCommitLock) fail('editor.swapSession() in tx');
      if (!isDocumentSession(next)) fail('Invalid DocumentSession');
      if (next.destroyed) fail(`Destroyed session "${next.id}"`);
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        fail(`Session "${next.id}" already attached`);
      }
      const prev = session;
      const prevDomHost = prev.getPort(DOMHostPort);
      const moveDomHost = (from: InternalSession, to: InternalSession) => {
        if (prevDomHost) {
          from.unregisterPort(DOMHostPort, prevDomHost);
          to.replacePort(DOMHostPort, prevDomHost);
        }
      };
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      next.resume(activeKit.capabilities, sessionHost);
      pluginRuntime.onSessionSwapped(
        () => {
          moveDomHost(prev, next);
          session = next;
          clearReadCache();
        },
        () => {
          moveDomHost(next, prev);
          session = prev;
          clearReadCache();
          try {
            if (!next.detached && !next.destroyed) next.detach();
          } catch {
            // isolate rollback detach error
          }
        }
      );
      let detachErr: Error | undefined;
      if (
        !prev.detached &&
        !prev.destroyed &&
        prev.getActiveHost() === sessionHost
      ) {
        try {
          prev.detach();
        } catch (error) {
          detachErr = error instanceof Error ? error : new Error(String(error));
        }
      }
      const swapCommit = makeCommit('session:swap', {
        before: beforeValue,
        docChanged: true,
        selectionBefore: beforeSel,
        selectionChanged: true,
        sessionSwapped: true,
      });
      lastCommitRef = swapCommit;
      deliverCommit(session, swapCommit, true);
      if (detachErr !== undefined) throw detachErr;
      return prev;
    },
    tx,
    update: editorUpdate,
    use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
      handle: THandle
    ) => handle.of(editor) as ReturnType<THandle['of']>,
    userId: options?.userId,
  };

  EDITOR_PLUGIN_RUNTIMES.set(editor, pluginRuntime);
  EDITOR_INTERNALS.set(editor, {
    admissionChecks,
    getRawSession: getSession,
    getViewFlags: () => ({ ...viewFlags }),
    isDestroyed,
    isDryRun,
    isReadOnly: isEditorReadOnlyNow,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    notifyViewState: () => {
      for (const l of [...viewStateListeners]) l();
    },
    projectRawReadView: (skipCapIds) =>
      isDestroyed()
        ? DESTROYED_READ_VIEW
        : projectReadView(session.valueRef, skipCapIds),
    runReadOnlyGuarded: <T>(fn: () => T): T => {
      readOnlyGuardDepth += 1;
      try {
        return fn();
      } finally {
        readOnlyGuardDepth -= 1;
      }
    },
    runWithAdmissionCheck: <T>(check: EditorAdmissionCheck, fn: () => T): T => {
      scopedAdmissionChecks.push(check);
      try {
        return fn();
      } finally {
        const idx = scopedAdmissionChecks.lastIndexOf(check);
        if (idx !== -1) scopedAdmissionChecks.splice(idx, 1);
      }
    },
    runWithTxProjector: <T>(projector: TxProjectorContext, fn: () => T): T => {
      txProjectorStack.push(projector);
      try {
        return fn();
      } finally {
        txProjectorStack.pop();
      }
    },
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && viewFlags.focused !== patch.focused) {
        viewFlags.focused = patch.focused;
        changed = true;
      }
      if ('readOnly' in patch) {
        if (Boolean(viewFlags.readOnly) !== Boolean(patch.readOnly)) {
          changed = true;
        }
        viewFlags.readOnly = patch.readOnly;
      }
      if (
        patch.viewing !== undefined &&
        Boolean(viewFlags.viewing) !== patch.viewing
      ) {
        viewFlags.viewing = patch.viewing;
        changed = true;
      } else if (patch.viewing !== undefined) {
        viewFlags.viewing = patch.viewing;
      }
      if (patch.root !== undefined && viewFlags.root !== patch.root) {
        viewFlags.root = patch.root;
        changed = true;
      }
      if (changed) {
        for (const l of [...viewStateListeners]) l();
        if (!isDestroyed() && !inCommitLock) sessionHost.invalidateRead?.();
      }
    },
    subscribeViewState: makeSub(viewStateListeners),
  });

  pluginRuntime.activateKitLifecyclePlugins(activeKit);
  return editor;
}

const getInternals = (editor: Editor) => EDITOR_INTERNALS.get(editor);

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export function withEditorReadOnlyGuard<T>(editor: Editor, fn: () => T): T {
  const controls = getInternals(editor);
  return controls ? controls.runReadOnlyGuarded(fn) : fn();
}

/** Updates reactive view state flags (`focused`, `readOnly`, `viewing`, `root`) for an editor. */
export function setEditorViewState(
  editor: Editor,
  patch: {
    readonly focused?: boolean;
    readonly readOnly?: boolean;
    readonly root?: string;
    readonly viewing?: boolean;
  }
): void {
  getInternals(editor)?.setViewFlags(patch);
}

/** Sets an editor or editor view's read-only flag and notifies view-state subscribers. */
export function setEditorReadOnly(editor: Editor, readOnly: boolean): void {
  setEditorViewState(editor, { readOnly });
}

/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export function setEditorViewing(editor: Editor, viewing: boolean): void {
  setEditorViewState(editor, { viewing });
}

/** Reads an editor or editor view's explicit read-only state if set. */
export function getEditorReadOnlyState(editor: Editor): boolean | undefined {
  return getInternals(editor)?.getViewFlags().readOnly;
}

/** Reads an editor or editor view's explicit viewing state if set. */
export function getEditorViewingState(editor: Editor): boolean | undefined {
  return getInternals(editor)?.getViewFlags().viewing;
}

/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export function subscribeEditorViewState(
  editor: Editor,
  listener: () => void
): () => void {
  return getInternals(editor)?.subscribeViewState(listener) ?? noop;
}

/** Returns the compiled schema for an editor's active kit. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const base = editor.kit.schema;
  return 'recordSets' in base && base.recordSets instanceof Map
    ? (base as CompiledSchema & {
        readonly recordSets: ReadonlyMap<string, unknown>;
      })
    : { ...base, recordSets: new Map<string, unknown>() };
}

/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export function isEditorDryRun(editor: Editor): boolean {
  return getInternals(editor)?.isDryRun() ?? false;
}

/** Unified headless editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor<_T = any, _U = any> {
  readonly _resolvePlugin: (
    key: string,
    handle: AnyPluginHandle
  ) => PluginHandleAccess<any, any, any, any>;
  readonly anchor: <T = any>(
    target: any,
    options?: Record<string, unknown>
  ) => {
    readonly release: () => void;
    readonly resolve: (ed?: any) => T | null;
    readonly [key: string]: unknown;
  };
  readonly api: EditorApi;
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly attach: (lazyPlugins: readonly AnyPlugin[]) => void;
  readonly can: ((fn: (tx: Transaction) => void) => boolean) & {
    readonly command: (...args: any[]) => boolean;
  };
  readonly createAnchor: (point: Point, root?: string) => AnchorHandle;
  readonly createRangeAnchor: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => RangeAnchorHandle;
  readonly destroy: () => void;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSession: () => DocumentSession;
  readonly id: string;
  readonly key: EditorKeyHelper;
  readonly kit: CompiledKit;
  readonly lastCommit: () => Commit | null;
  readonly plugin: <THandle extends { readonly key: string }>(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly read: EditorRead;
  readonly root: (name?: string) => RootScope;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly subscribeCommit: (listener: (commit: Commit) => void) => () => void;
  readonly swapSession: (next: DocumentSession) => DocumentSession;
  readonly tx: (
    fn: (tx: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly update: EditorUpdateHelper;
  readonly use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
    handle: THandle
  ) => ReturnType<THandle['of']>;
  readonly userId?: string;
}

/** Registers a commit admission check invoked on both real commits and `editor.can(...)` dry-runs. */
export function registerEditorAdmissionCheck(
  editor: Editor,
  check: EditorAdmissionCheck
): () => void {
  const controls = getInternals(editor);
  if (!controls) return noop;
  if (controls.registerAdmissionCheck) {
    return controls.registerAdmissionCheck(check);
  }
  return makeSub(controls.admissionChecks)(check);
}
