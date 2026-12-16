import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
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
  validateStepsSchemaProps,
  viewToDocumentValue,
  wrapProjectedTransaction,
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
  type CapabilitySlot,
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
import { applyStep, mapSelection } from './steps';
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

export { getRawDocumentValue, getRawSessionId } from './commit-pipeline';
export type * from './editor-types';

const kitToPluginInputs = (kit: CompiledKit): AnyPlugin[] =>
  kit.pluginsOrdered.map((e) =>
    Object.keys(e.options).length > 0 ? e.handle.configure(e.options) : e.handle
  );

const isRefusedResult = (res: unknown): boolean =>
  res === false ||
  (Boolean(res) &&
    typeof res === 'object' &&
    (('allow' in (res as object) &&
      (res as { allow?: unknown }).allow === false) ||
      ('ok' in (res as object) && (res as { ok?: unknown }).ok === false)));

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

  if (session.destroyed) {
    throw new Error(`Cannot attach destroyed DocumentSession "${session.id}"`);
  }

  const listeners = new Set<(commit: Commit) => void>();
  const viewStateListeners = new Set<() => void>();
  const optionOverrides = new Map<string, Record<string, unknown>>();
  if (options?.overrides) {
    for (const ov of options.overrides) {
      optionOverrides.set(ov.handle.key, {
        ...optionOverrides.get(ov.handle.key),
        ...(ov.options as Record<string, unknown>),
      });
    }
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

  const viewFlags = {
    focused: false,
    readOnly: false,
    readOnlySet: false,
    root: 'main',
    viewing: false,
    viewingSet: false,
  };
  const historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }> = [];
  const admissionChecks = new Set<EditorAdmissionCheck>();
  const scopedAdmissionChecks: EditorAdmissionCheck[] = [];
  const txProjectorStack: Array<(doc: DocumentValue) => DocumentValue> = [];
  const pendingDeliveries: Array<{
    readonly commit: Commit;
    readonly skipCapabilities?: boolean;
    readonly targetSession: InternalSession;
  }> = [];

  let cachedReadSession: InternalSession | null = null;
  let cachedReadVersion = -1;
  let cachedReadEpoch = -1;
  let cachedReadKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  const getOrderedCapabilities = (): ReadonlyArray<CapabilitySlot<any, any>> =>
    activeKit.capabilities;
  const isEditorReadOnlyNow = (): boolean =>
    Boolean(session.getPort(DOMHostPort)?.isReadOnly() || viewFlags.readOnly);

  const runCollectingFirstError = (fns: Iterable<() => void>): void => {
    let firstError: unknown;
    let hasError = false;
    for (const fn of fns) {
      try {
        fn();
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
    if (hasError) throw firstError;
  };

  const notifyListeners = (commit: Commit): void => {
    runCollectingFirstError([...listeners].map((l) => () => l(commit)));
  };

  const sessionHost: SessionHost = {
    applySteps: (steps, meta) =>
      meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(session, () => applySteps(steps, meta))
        : applySteps(steps, meta),
    canMutate: () =>
      !destroyed &&
      !session.destroyed &&
      !isEditorReadOnlyNow() &&
      readOnlyGuardDepth === 0 &&
      dryRunDepth === 0,
    getPort: (token) => session.getPort(token),
    getValue: () => session.valueRef,
    invalidateRead: () => {
      cachedReadView = null;
      cachedDocValue = null;
      if (destroyed || session.destroyed || session.detached || inCommitLock) {
        return;
      }
      notifyListeners({
        after: session.valueRef,
        before: session.valueRef,
        changed: makeChangedSet(false, false),
        changes: { empty: true },
        docChanged: false,
        meta: { origin: 'read:invalidate', save: false },
        selectionAfter: session.selection,
        selectionBefore: session.selection,
        selectionChanged: false,
        steps: [],
        tags: [],
        version: session.version,
      });
    },
    projectOtherReadCaps: (view, skipCapId) =>
      runReadProjectionCaps(
        session,
        view,
        getOrderedCapabilities(),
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
      getOrderedCapabilities(),
      activeKit.hookMask,
      skipCapIds
    );

  const getProjectedRead = (): ReadView => {
    if (destroyed || session.destroyed) return DESTROYED_READ_VIEW;
    if (
      cachedReadView !== null &&
      cachedReadSession === session &&
      cachedReadVersion === session.version &&
      cachedReadEpoch === session.readEpoch &&
      cachedReadKit === activeKit
    ) {
      return cachedReadView;
    }
    const view = projectReadView(session.valueRef);
    cachedReadSession = session;
    cachedReadVersion = session.version;
    cachedReadEpoch = session.readEpoch;
    cachedReadKit = activeKit;
    cachedReadView = view;
    cachedDocValue =
      (activeKit.hookMask & HOOK_PROJECT_READ) === 0
        ? attachMetadataAlias(session.valueRef)
        : viewToDocumentValue(view);
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      try {
        inst.onAbort?.();
      } catch {
        /* isolate abort failures */
      }
    }
  };

  const deliverOneCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    const callbacks: Array<() => void> = [];
    if (!skipCapabilities && (activeKit.hookMask & HOOK_ON_COMMIT) !== 0) {
      for (const cap of getOrderedCapabilities()) {
        if ((cap.hookMask & HOOK_ON_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        const onCommit = inst?.onCommit;
        if (onCommit) callbacks.push(() => onCommit(commit));
      }
    }
    if (!skipCapabilities) {
      for (const h of [...pluginRuntime.getCommitHandlers()]) {
        callbacks.push(() => h(commit));
      }
    }
    callbacks.push(() => notifyListeners(commit));
    runCollectingFirstError(callbacks);
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    if (deliveringCommit) {
      pendingDeliveries.push({ commit, skipCapabilities, targetSession });
      return;
    }
    deliveringCommit = true;
    let firstError: unknown;
    let hasError = false;
    try {
      const invoke = (s: InternalSession, c: Commit, skip?: boolean) => {
        try {
          deliverOneCommit(s, c, skip);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      };
      const isEditorDestroyed = () => destroyed;
      invoke(targetSession, commit, skipCapabilities);
      while (pendingDeliveries.length > 0 && !isEditorDestroyed()) {
        const next = pendingDeliveries.shift();
        if (next) {
          invoke(next.targetSession, next.commit, next.skipCapabilities);
        }
      }
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
    if (hasError) throw firstError;
  };

  const isSessionOwned = (target: InternalSession): boolean =>
    !destroyed &&
    !target.destroyed &&
    !target.detached &&
    target.getActiveHost() === sessionHost;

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
    if ((activeKit.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
      for (const cap of getOrderedCapabilities()) {
        if ((cap.hookMask & HOOK_BEFORE_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        if (inst?.beforeCommit && !inst.beforeCommit(draft).allow) return false;
      }
    }
    return true;
  };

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
    beforePublishHooks?: {
      readonly finalize: () => readonly string[];
      readonly tx: Transaction;
    }
  ): Commit | null => {
    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }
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
      abortCapabilities(targetSession);
      return null;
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
      abortCapabilities(targetSession);
      return null;
    };

    const hasMutableChange =
      docChanged || storedMarksChanged || hasFieldUpdates;
    if (
      hasMutableChange &&
      isEditorReadOnlyNow() &&
      !isInternalReadOnlyBypassActive(targetSession) &&
      !isTrustedRemoteActive(targetSession)
    ) {
      return veto();
    }
    if (
      docChanged &&
      !validateStepsSchemaProps(frozenSteps, afterValue, activeKit.schema)
    ) {
      return veto();
    }
    if (!checkAdmission(targetSession, draft)) return veto();
    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }

    if ((activeKit.hookMask & HOOK_PREPARE_COMMIT) !== 0) {
      for (const cap of getOrderedCapabilities()) {
        if ((cap.hookMask & HOOK_PREPARE_COMMIT) === 0) continue;
        targetSession.capabilityInstances.get(cap.id)?.prepareCommit?.(draft);
      }
    }
    const beforePublishTx = beforePublishHooks?.tx ?? activeUpdateTx;
    for (const handler of [...pluginRuntime.getBeforePublishHandlers()]) {
      if (
        isRefusedResult(
          handler({ commit: draft, draft, editor, tx: beforePublishTx })
        )
      ) {
        return veto();
      }
    }
    const extraTags = beforePublishHooks?.finalize();

    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }
    if (docChanged) targetSession.anchors.mapSteps(frozenSteps);

    targetSession.valueRef = afterValue;
    targetSession.selection = afterSel;
    targetSession.storedMarks = afterStoredMarks;
    targetSession.version += 1;
    if (docChanged) targetSession.docVersion += 1;
    if (selectionChanged) targetSession.selectionVersion += 1;
    cachedReadView = null;
    cachedDocValue = null;
    countWork('commit.publish');

    const baseTags =
      typeof meta.tags === 'string'
        ? [meta.tags]
        : Array.isArray(meta.tags)
          ? [...meta.tags]
          : [];
    const finalTags =
      extraTags && extraTags.length > 0
        ? Array.from(new Set([...baseTags, ...extraTags]))
        : baseTags;
    const commit: Commit = {
      after: afterValue,
      before: beforeValue,
      changed: makeChangedSet(
        docChanged,
        selectionChanged,
        docChanged
          ? collectChangedNodeKeys(targetSession, frozenSteps, afterValue)
          : []
      ),
      changes: { empty: !docChanged },
      docChanged,
      meta: finalTags.length > 0 ? { ...meta, tags: finalTags } : meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      selectionChanged,
      steps: frozenSteps,
      tags: finalTags,
      version: targetSession.version,
    };
    lastCommitRef = commit;
    onPublish?.();
    deliverCommit(targetSession, commit);
    return commit;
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
      if (activeDryRunner === null) {
        throw new Error(
          'Cannot call editor.applySteps() during editor.can() admission check'
        );
      }
      for (const step of steps) activeDryRunner.txHandle.pushStep(step);
      return null;
    }
    if (inCommitLock) {
      throw new Error('Nested editor.applySteps() calls are not allowed');
    }
    if (
      steps.some(isMeaningfulDocStep) &&
      isEditorReadOnlyNow() &&
      !isInternalReadOnlyBypassActive(session) &&
      !isTrustedRemoteActive(session)
    ) {
      countWork('commit.veto');
      return null;
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    let didCommit = false;
    try {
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
        () => {
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      inCommitLock = false;
    }
  }

  const resolveActiveTxProjector = ():
    | ((doc: DocumentValue) => DocumentValue)
    | undefined => {
    if (txProjectorStack.length > 0) {
      return txProjectorStack.at(-1);
    }
    return (activeKit.hookMask & HOOK_PROJECT_READ) !== 0
      ? (val) => viewToDocumentValue(projectReadView(val))
      : undefined;
  };

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (readOnlyGuardDepth > 0 || !isSessionOwned(session)) return null;
    if (inCommitLock) {
      throw new Error('Nested editor.tx() calls are not allowed');
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    const beforeValue = targetSession.valueRef;
    const beforeSel = targetSession.selection;
    const txProjector = resolveActiveTxProjector();

    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: targetSession.storedMarks,
      beforeValue,
      getNodeKey: targetSession.getNodeKey,
      onReplaceNode: stagedTracker,
      projectForRead: txProjector,
      resolvePlugin: (handle) => {
        const inst = editor.plugin(handle);
        return { ...inst.api, ...inst.commands };
      },
      schema: activeKit.schema,
      stateFields: targetSession.stateFields,
    });
    const userTx = txProjector
      ? wrapProjectedTransaction(
          runner.txHandle,
          runner.getCurValue,
          txProjector,
          targetSession.getNodeKey
        )
      : runner.txHandle;

    let didCommit = false;
    try {
      const prevUpdateTx = activeUpdateTx;
      activeUpdateTx = userTx;
      try {
        if ((activeKit.hookMask & HOOK_INTERCEPT_TX) !== 0) {
          const interceptors: Array<
            (t: Transaction, next: () => void) => void
          > = [];
          for (const cap of getOrderedCapabilities()) {
            if ((cap.hookMask & HOOK_INTERCEPT_TX) === 0) continue;
            const inst = targetSession.capabilityInstances.get(cap.id);
            if (inst?.interceptTx) interceptors.push(inst.interceptTx);
          }
          let idx = 0;
          const dispatch = (): void => {
            if (idx < interceptors.length) {
              const interceptor = interceptors[idx];
              idx += 1;
              interceptor(runner.txHandle, dispatch);
            } else fn(userTx);
          };
          dispatch();
        } else {
          fn(userTx);
        }

        runPluginCorrections(runner, editor, pluginRuntime.getCorrections());
      } finally {
        activeUpdateTx = prevUpdateTx;
      }

      const runnerFlags = runner.getHistoryFlags();
      let mergedSave = runnerFlags.save ?? meta.save;
      let mergedMerge = runnerFlags.merge;
      for (const scope of historyMetaStack) {
        if (scope.save === false) mergedSave = false;
        if (scope.merge === false) mergedMerge = false;
      }
      const effectiveMeta: CommitMeta & Record<string, unknown> = {
        ...meta,
        ...(mergedSave !== undefined ? { save: mergedSave } : {}),
        ...(mergedMerge !== undefined ? { merge: mergedMerge } : {}),
        ...(runner.hasFieldChanges() ? { __hasFieldChanges: true } : {}),
      };
      return commitSteps(
        targetSession,
        beforeValue,
        runner.getCurValue(),
        beforeSel,
        runner.getCurSel(),
        runner.getCurStoredMarks(),
        runner.getSteps(),
        effectiveMeta,
        () => {
          runner.applyStagedFields();
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        },
        {
          finalize: () => {
            const tags = runner.getTags();
            runner.seal();
            return tags;
          },
          tx: runner.txHandle,
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      runner.seal();
      inCommitLock = false;
    }
  }

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    if (dryRunDepth > 0) {
      if (activeDryRunner === null) {
        throw new Error(
          'Cannot call editor.tx() during editor.can() admission check'
        );
      }
      const targetTx = activeDryUserTx ?? activeDryRunner.txHandle;
      const prevUpdateTx = activeUpdateTx;
      activeUpdateTx = targetTx;
      try {
        fn(targetTx);
      } finally {
        activeUpdateTx = prevUpdateTx;
      }
      return null;
    }
    return runTxNow(fn, meta);
  }

  const pluginRuntime = createPluginRuntime({
    clonePluginOptions: options?.clonePluginOptions,
    getActiveKit: () => activeKit,
    getActiveUpdateTx: () => activeUpdateTx,
    getEditor: () => editor,
    getSession: () => session,
    optionOverrides,
    setActiveUpdateTx: (nextTx) => {
      activeUpdateTx = nextTx;
    },
    skipPluginActivation: options?.skipPluginActivation,
    tx,
  });

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => session.getPort(HistoryReplayPort);

  const isWriteBlocked = () =>
    destroyed ||
    session.destroyed ||
    isEditorReadOnlyNow() ||
    readOnlyGuardDepth > 0;
  const surface: EditorSurfaceRuntime = {
    getDocValue: () => {
      getProjectedRead();
      return cachedDocValue ?? session.valueRef;
    },
    getEditor: () => editor,
    getHistoryPort,
    getLastCommit: () => lastCommitRef,
    getProjectedRead,
    getSession: () => session,
    hasReadMiddleware: pluginRuntime.hasReadMiddleware,
    historyMetaStack,
    isDestroyed: () => destroyed || session.destroyed,
    isFocused: () =>
      session.getPort(DOMHostPort)?.isFocused() ?? viewFlags.focused,
    isProjected: () => (activeKit.hookMask & HOOK_PROJECT_READ) !== 0,
    isReadOnly: isEditorReadOnlyNow,
    isViewing: () => viewFlags.viewing,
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

  const editor: Editor = {
    _resolvePlugin: pluginRuntime.resolvePlugin,
    anchor: <T = any>(target: any, _opts?: Record<string, unknown>) => {
      let released = false;
      const anchorVal =
        target &&
        typeof target === 'object' &&
        'anchor' in target &&
        'focus' in target
          ? session.anchors.createRange(
              target.anchor,
              target.focus,
              target.root
            )
          : target && typeof target === 'object' && 'path' in target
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
            : !anchorVal
              ? ((target ?? null) as T | null)
              : ((anchorVal.read() ?? null) as T | null),
      };
    },
    api: editorApi,
    applySteps,
    attach: (lazyPlugins) => {
      if (!isSessionOwned(session) || lazyPlugins.length === 0) return;
      if (inCommitLock) {
        throw new Error('Cannot call editor.attach() inside a transaction');
      }
      const reconfiguredCapIds = new Set<symbol>();
      const prevKit = activeKit;
      const prevOverrides = new Map(optionOverrides);
      const prevCapIds = new Set(session.capabilityInstances.keys());
      const prevPorts = new Map(session.ports);
      const nextKit = createKit([
        ...kitToPluginInputs(activeKit),
        ...lazyPlugins,
      ]);
      try {
        for (const lp of lazyPlugins) {
          if (!isConfiguredPlugin(lp)) continue;
          const { handle } = lp;
          optionOverrides.set(handle.key, {
            ...optionOverrides.get(handle.key),
            ...(lp.options as Record<string, unknown>),
          });
          if (handle.spec.capabilities) {
            const tempCaps =
              typeof handle.spec.capabilities === 'function'
                ? handle.spec.capabilities({
                    ...(handle.defaultOptions as Record<string, unknown>),
                    ...optionOverrides.get(handle.key),
                  })
                : handle.spec.capabilities;
            for (const c of tempCaps) reconfiguredCapIds.add(c.id);
          }
        }
        activeKit = nextKit;
        cachedReadView = null;
        cachedDocValue = null;
        if (reconfiguredCapIds.size > 0) {
          session.mountCapabilities(
            activeKit.capabilities.filter((c) => !reconfiguredCapIds.has(c.id)),
            sessionHost,
            false
          );
          session.mountCapabilities(
            activeKit.capabilities.filter((c) => reconfiguredCapIds.has(c.id)),
            sessionHost,
            true
          );
        } else {
          session.mountCapabilities(activeKit.capabilities, sessionHost, false);
        }
        pluginRuntime.activateKitLifecyclePlugins(activeKit);
      } catch (error) {
        activeKit = prevKit;
        optionOverrides.clear();
        for (const [k, v] of prevOverrides) optionOverrides.set(k, v);
        cachedReadView = null;
        cachedDocValue = null;
        for (const capId of [...session.capabilityInstances.keys()]) {
          if (!prevCapIds.has(capId)) {
            const inst = session.capabilityInstances.get(capId);
            session.capabilityInstances.delete(capId);
            try {
              inst?.onDestroy?.();
            } catch {
              // isolate rollback cleanup error
            }
          }
        }
        for (const portId of [...session.ports.keys()]) {
          if (!prevPorts.has(portId)) session.ports.delete(portId);
        }
        if (reconfiguredCapIds.size > 0) {
          const prevReconfigured = prevKit.capabilities.filter((c) =>
            reconfiguredCapIds.has(c.id)
          );
          if (prevReconfigured.length > 0) {
            try {
              session.mountCapabilities(prevReconfigured, sessionHost, true);
            } catch {
              // best-effort restore of reconfigured capabilities
            }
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
        const prevEntry = prevKit.pluginsByKey.get(entry.key);
        if (!prevEntry || prevEntry.handle !== entry.handle) {
          affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
        }
      }
      const hasGlobalSpecRefresh =
        activeKit.domLeafSpecs.length !== prevKit.domLeafSpecs.length ||
        activeKit.domLeafSpecs.some(
          (fn, i) => prevKit.domLeafSpecs[i] !== fn
        ) ||
        activeKit.injects.length !== prevKit.injects.length ||
        activeKit.injects.some((inj, i) => prevKit.injects[i] !== inj);

      deliverCommit(
        session,
        {
          after: session.valueRef,
          before: session.valueRef,
          changed: makeChangedSet(false, false),
          changes: { empty: true },
          docChanged: false,
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasGlobalSpecRefresh ? { hasNewLeafSpecs: true } : {}),
          },
          meta: { origin: 'kit:attach', save: false },
          selectionAfter: session.selection,
          selectionBefore: session.selection,
          selectionChanged: false,
          steps: [],
          tags: [],
          version: session.version,
        },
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
          const txProjector = resolveActiveTxProjector();
          const dryRunner = createTransactionHandle({
            beforeSel: session.selection,
            beforeStoredMarks: session.storedMarks,
            beforeValue: session.valueRef,
            getNodeKey: session.getNodeKey,
            onReplaceNode: () => {},
            projectForRead: txProjector,
            resolvePlugin: (handle) => {
              const inst = editor.plugin(handle);
              return {
                ...inst.api,
                ...inst.commands,
                api: inst.api,
                commands: inst.commands,
                do: inst.do,
                update: inst.update,
              };
            },
            schema: activeKit.schema,
            stateFields: new Map(session.stateFields),
          });
          const dryUserTx = txProjector
            ? wrapProjectedTransaction(
                dryRunner.txHandle,
                dryRunner.getCurValue,
                txProjector,
                session.getNodeKey
              )
            : dryRunner.txHandle;
          activeDryRunner = dryRunner;
          activeDryUserTx = dryUserTx;
          const prevUpdateTx = activeUpdateTx;
          activeUpdateTx = dryUserTx;
          try {
            fn(dryUserTx);
            runPluginCorrections(
              dryRunner,
              editor,
              pluginRuntime.getCorrections()
            );
          } finally {
            activeUpdateTx = prevUpdateTx;
            activeDryRunner = null;
            activeDryUserTx = null;
            dryRunner.seal();
          }
          const steps = Object.freeze(dryRunner.getSteps().slice());
          const hasFieldChanges = dryRunner.hasFieldChanges();
          const storedMarksChanged =
            dryRunner.getCurStoredMarks() !== session.storedMarks;
          if (steps.length === 0 && !hasFieldChanges && !storedMarksChanged) {
            return false;
          }
          const afterValue = dryRunner.getCurValue();
          const docChanged =
            steps.some(isMeaningfulDocStep) && afterValue !== session.valueRef;
          const hasMutableChange =
            docChanged || hasFieldChanges || storedMarksChanged;
          if (
            hasMutableChange &&
            (isEditorReadOnlyNow() || readOnlyGuardDepth > 0) &&
            !isInternalReadOnlyBypassActive(session) &&
            !isTrustedRemoteActive(session)
          ) {
            return false;
          }
          if (
            docChanged &&
            !validateStepsSchemaProps(steps, afterValue, activeKit.schema)
          ) {
            return false;
          }
          return checkAdmission(session, {
            after: afterValue,
            before: session.valueRef,
            meta: { origin: 'dry-run', save: false },
            selectionAfter: dryRunner.getCurSel(),
            selectionBefore: session.selection,
            steps,
          });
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
            destroyed ||
            session.destroyed ||
            (isWriteBlocked() && cmdName !== 'select')
          ) {
            return false;
          }
          if (cmdName === 'undo') {
            return session.getPort(HistoryReplayPort)?.canUndo() ?? false;
          }
          if (cmdName === 'redo') {
            return session.getPort(HistoryReplayPort)?.canRedo() ?? false;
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
            const cmds = inst.do as Record<string, unknown>;
            const updates = inst.update as unknown as Record<string, unknown>;
            const sub = cmdName.startsWith(`${entry.key}.`)
              ? cmdName.slice(entry.key.length + 1)
              : cmdName;
            if (
              typeof cmds[cmdName] === 'function' ||
              typeof updates[cmdName] === 'function' ||
              typeof cmds[sub] === 'function' ||
              typeof updates[sub] === 'function'
            ) {
              return true;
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
      cachedReadView = null;
      cachedDocValue = null;
      cachedReadSession = null;
      cachedReadKit = null;
      lastCommitRef = null;
      listeners.clear();
      viewStateListeners.clear();
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort: (token) => session.getPort(token),
    getSession: () => session,
    id: editorKeyId,
    key: editorKey,
    get kit() {
      return activeKit;
    },
    lastCommit: () => lastCommitRef,
    plugin: pluginRuntime.getPluginInstance,
    read,
    root: (name = 'main') =>
      createRootScope({ api: editorApi, read, tx }, name),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeCommit: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    swapSession: (next) => {
      if (destroyed) return session;
      if (inCommitLock) {
        throw new Error(
          'Cannot call editor.swapSession() inside a transaction'
        );
      }
      if (!isDocumentSession(next)) {
        throw new Error('swapSession requires a valid DocumentSession');
      }
      if (next.destroyed) {
        throw new Error(
          `Cannot swap to destroyed DocumentSession "${next.id}"`
        );
      }
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        throw new Error(
          `DocumentSession "${next.id}" is already attached to another editor; detach() it first`
        );
      }
      const prev = session;
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      next.resume(activeKit.capabilities, sessionHost);
      session = next;
      cachedReadView = null;
      cachedDocValue = null;
      try {
        pluginRuntime.onSessionSwapped();
      } catch (error) {
        session = prev;
        cachedReadView = null;
        cachedDocValue = null;
        try {
          if (!next.detached && !next.destroyed) next.detach();
        } catch {
          // isolate rollback detach error
        }
        throw error;
      }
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
      const swapCommit: Commit = {
        after: session.valueRef,
        before: beforeValue,
        changed: makeChangedSet(true, true),
        changes: { empty: false },
        docChanged: true,
        meta: { origin: 'session:swap', save: false },
        selectionAfter: session.selection,
        selectionBefore: beforeSel,
        selectionChanged: true,
        sessionSwapped: true,
        steps: [],
        tags: [],
        version: session.version,
      };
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
    getRawSession: () => session,
    getViewFlags: () => ({
      focused: viewFlags.focused,
      readOnly: viewFlags.readOnlySet ? viewFlags.readOnly : undefined,
      root: viewFlags.root,
      viewing: viewFlags.viewingSet ? viewFlags.viewing : undefined,
    }),
    isDestroyed: () => destroyed || session.destroyed,
    isDryRun: () => dryRunDepth > 0,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    projectRawReadView: (skipCapIds) =>
      destroyed || session.destroyed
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
    runWithTxProjector: <T>(
      projector: (doc: DocumentValue) => DocumentValue,
      fn: () => T
    ): T => {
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
        if (patch.readOnly === undefined) {
          viewFlags.readOnlySet = false;
          if (viewFlags.readOnly) {
            viewFlags.readOnly = false;
            changed = true;
          }
        } else {
          viewFlags.readOnlySet = true;
          if (viewFlags.readOnly !== patch.readOnly) {
            viewFlags.readOnly = patch.readOnly;
            changed = true;
          }
        }
      }
      if (patch.viewing !== undefined) {
        viewFlags.viewingSet = true;
        if (viewFlags.viewing !== patch.viewing) {
          viewFlags.viewing = patch.viewing;
          changed = true;
        }
      }
      if (patch.root !== undefined && viewFlags.root !== patch.root) {
        viewFlags.root = patch.root;
        changed = true;
      }
      if (changed) {
        for (const l of [...viewStateListeners]) l();
        if (!destroyed && !session.destroyed && !inCommitLock) {
          sessionHost.invalidateRead?.();
        }
      }
    },
    subscribeViewState: (listener) => {
      viewStateListeners.add(listener);
      return () => {
        viewStateListeners.delete(listener);
      };
    },
  });

  pluginRuntime.activateKitLifecyclePlugins(activeKit);
  return editor;
}

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export function withEditorReadOnlyGuard<T>(editor: Editor, fn: () => T): T {
  const controls = EDITOR_INTERNALS.get(editor);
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
  EDITOR_INTERNALS.get(editor)?.setViewFlags(patch);
}

/** Sets an editor or editor view's read-only flag and notifies view-state subscribers. */
export function setEditorReadOnly(editor: Editor, readOnly: boolean): void {
  EDITOR_INTERNALS.get(editor)?.setViewFlags({ readOnly });
}

/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export function setEditorViewing(editor: Editor, viewing: boolean): void {
  EDITOR_INTERNALS.get(editor)?.setViewFlags({ viewing });
}

/** Reads an editor or editor view's explicit read-only state if set. */
export function getEditorReadOnlyState(editor: Editor): boolean | undefined {
  return EDITOR_INTERNALS.get(editor)?.getViewFlags().readOnly;
}

/** Reads an editor or editor view's explicit viewing state if set. */
export function getEditorViewingState(editor: Editor): boolean | undefined {
  return EDITOR_INTERNALS.get(editor)?.getViewFlags().viewing;
}

/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export function subscribeEditorViewState(
  editor: Editor,
  listener: () => void
): () => void {
  const controls = EDITOR_INTERNALS.get(editor);
  return controls ? controls.subscribeViewState(listener) : () => {};
}

/** Returns the compiled schema for an editor's active kit. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const base = editor.kit.schema;
  if ('recordSets' in base && base.recordSets instanceof Map) {
    return base as CompiledSchema & {
      readonly recordSets: ReadonlyMap<string, unknown>;
    };
  }
  return Object.assign({}, base, { recordSets: new Map<string, unknown>() });
}

/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export function isEditorDryRun(editor: Editor): boolean {
  return EDITOR_INTERNALS.get(editor)?.isDryRun() ?? false;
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
  const controls = EDITOR_INTERNALS.get(editor);
  if (!controls) return () => {};
  controls.admissionChecks.add(check);
  return () => {
    controls.admissionChecks.delete(check);
  };
}
