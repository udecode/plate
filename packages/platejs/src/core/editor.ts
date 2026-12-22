import { pathStartsWith } from './clone';
import {
  applyDocumentPropertyDefaults,
  attachMetadataAlias,
  AUTHORED_CAPABILITY_ID,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorInternalControls,
  type EditorSurfaceRuntime,
  getBranchSourceMeta,
  hasActiveReadProjection,
  inputSteps,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  localAnnotationChecks,
  mapInitialTrees,
  normalizeInitialMetadata,
  projectSessionReadView,
  refreshPluginProperties,
  runReadProjectionCaps,
  runWithInternalReadOnlyBypass,
  type TxProjectorContext,
  validateStepsSchemaProps,
  viewToDocumentValue,
  withPluginProperties,
} from './commit-pipeline';
import {
  canBuiltinCommandOverride,
  createPluginRuntime,
  EDITOR_PLUGIN_RUNTIMES,
  type PluginRuntime,
  resolveCommandName,
} from './editor-plugins';
import type {
  CreateEditorOptions,
  EditorAdmissionCheck,
  EditorApi,
  EditorKeyHelper,
  EditorRead,
  EditorRuntimeMeta,
  EditorUpdateHelper,
  PluginInstanceAccess,
  RootScope,
} from './editor-types';
import type { ElementIdDraft, elementIdServices } from './element-ids';
import { decisionRepairs } from './element-ids';
import {
  type CompiledExtensions,
  EMPTY_COMPILED_EXTENSIONS,
  findExtensionCompiler,
  isExtension,
  isExtensionNode,
} from './extension-core';
import type { Extension } from './facet';
import { afterInputCommit } from './input-rules';
import { createKernelRead } from './kernel-read';
import {
  flattenPlugins,
  getOrInit,
  isFunction as isFn,
  isObj,
  isString,
} from './plugin-utils';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createKit,
  getPluginLineage,
  isConfiguredPlugin,
  type PluginHandle,
  type PluginHandleAccess,
} from './plugins';
import { fillMissingContentRootsRich } from './plugins-rich';
import {
  AuthoredPolicyPort,
  countWork,
  DOMHostPort,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
  SyncPolicyPort,
} from './ports';
import {
  attachSurfaceReaderProps,
  type EditorState,
  type Reader,
} from './reader';
import {
  repairEmptyElements,
  repairInlineBoundaries,
  repairRootPrefix,
} from './repair';
import {
  assertValidRootKey,
  type CompiledSchema,
  EditorSchemaValidationError,
  mapElements,
  normalizeElementChildren,
  type SchemaIdentity,
} from './schema';
import {
  type AnchorHandle,
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  type RangeAnchorHandle,
  isDocumentSession,
  sessionSteps,
  type StagedNodeTracker,
} from './session';
import { normalizeMappedRoot } from './step-mapping';
import { applyStep, getNodeAtDoc, mapPoint, mapSelection } from './steps';
import {
  isTrustedInternalOriginActive,
  isTrustedRemoteActive,
} from './trusted-remote';
import { createTransactionHandle, type Transaction } from './tx';
import { gcOrphanedChildRoots } from './tx-operations';
import type { TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitEffect,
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
import { isElementNode, isTextNode } from './types';
import { onViewCaretCommit } from './view-carets';

declare module './commit-pipeline' {
  interface EditorInternalControls {
    readonly admitStandaloneChange?: (meta: CommitMeta) => boolean;
    readonly getStoredMarks?: () => Readonly<Record<string, unknown>> | null;
  }
}

export { decodePluginTransferFormats } from './transfer-formats';
export type * from './editor-types';
export { runNormalizedCommandMiddleware } from './command-middleware';

const { freeze } = Object;
const EMPTY_EFFECTS: readonly CommitEffect[] =
  /*#__PURE__*/
  freeze([]);
const EMPTY_STRING_LIST: readonly string[] =
  /*#__PURE__*/
  freeze([]);
const EMPTY_ROOT_SET: ReadonlySet<string> =
  /*#__PURE__*/
  freeze(new Set<string>());

const noop = () => {};
const fail: (msg: string) => never = (msg) => {
  throw new Error(msg);
};
const bestEffort = (fn: () => void) => {
  try {
    fn();
  } catch {
    // isolate rollback / cleanup errors
  }
};
const assertSyncTx = <T>(value: T): T => {
  if (value && isFn((value as { readonly then?: unknown }).then)) {
    throw new TypeError('Transaction authors must be synchronous');
  }
  return value;
};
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
const pluginInput = (e: CompiledKit['pluginsOrdered'][number]): AnyPlugin =>
  e.source ??
  (Object.keys(e.options).length ? e.handle.configure(e.options) : e.handle);
const isRefusedResult = (res: unknown): boolean =>
  res === false || (isObj(res) && (res.allow === false || res.ok === false));
const normTags = (tags: unknown): readonly string[] =>
  isString(tags) ? [tags] : Array.isArray(tags) ? tags : EMPTY_STRING_LIST;

const runCollectingFirstError = <T>(
  items: Iterable<T>,
  invoke: (item: T) => void
): void => {
  let first: unknown;
  let failed = false;
  for (const item of items) {
    try {
      invoke(item);
    } catch (error) {
      if (!failed) {
        failed = true;
        first = error;
      }
    }
  }
  if (failed) throw first;
};

interface CommitChangeFlags {
  readonly afterValue?: DocumentValue;
  readonly hasFieldUpdates?: boolean;
  readonly replaced?: boolean;
  readonly session?: InternalSession;
  readonly storedMarksChanged?: boolean;
}

function normalizeInitialInput(
  input: DocumentValue | InternalSession | readonly Descendant[],
  kit: CompiledKit,
  explicitSchemaConfig?: unknown,
  unknownRecords?: 'omit' | 'reject'
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(input)) return input;
  let doc = normalizeInitialMetadata(input) as
    | DocumentValue
    | readonly Descendant[];
  if (!Array.isArray(doc) && isObj(doc)) {
    if (isObj(doc.roots)) {
      for (const k of Object.keys(doc.roots)) assertValidRootKey(k);
    }
    const normalizeRecords = kit.surfaces.editor?.normalizeInitialRecords;
    if (normalizeRecords && 'children' in doc) {
      doc = normalizeRecords(
        doc as DocumentValue,
        kit,
        explicitSchemaConfig,
        unknownRecords
      );
    }
  }
  const { schema } = kit;
  let hasContentRoots = false;
  let hasInline = false;
  for (const d of schema.nodes.values()) {
    hasContentRoots ||= Boolean(d.contentRoots);
    hasInline ||= d.inline === true;
  }
  if (hasContentRoots) {
    doc = fillMissingContentRootsRich(doc, schema);
  }
  doc = applyDocumentPropertyDefaults(doc, schema) as
    | DocumentValue
    | readonly Descendant[];
  if (hasInline) {
    doc = mapInitialTrees(
      doc,
      (nodes) =>
        mapElements(nodes, (node) => {
          if (schema.isVoid(node.type) || !node.children.length) return node;
          const children = normalizeElementChildren(
            node.children,
            schema,
            true
          );
          return children === node.children ? node : { ...node, children };
        }),
      true
    );
  }
  return doc;
}

/** Binding registered by `HistoryCoordinator.attach()` so `useEditorHistory()` tracks coordinator actions. */
export interface HistoryCoordinatorBinding {
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly pending?: () => 'redo' | 'undo' | null;
  readonly redo: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: () => unknown;
}

interface CoordinatorState {
  binding?: HistoryCoordinatorBinding | null;
  detach?: () => void;
  readonly invalidate: () => void;
}
const HISTORY_COORDINATORS =
  /*#__PURE__*/
  new WeakMap<Editor, CoordinatorState>();
const RECONFIGURE_PLUGINS =
  /*#__PURE__*/
  new WeakMap<Editor, (slotOrPlugin: unknown, next?: unknown) => void>();

const getInternals = (editor: Editor) => EDITOR_INTERNALS.get(editor);
const getSelfOrParent = <T>(map: WeakMap<Editor, T>, editor: Editor) => {
  const hit = map.get(editor);
  if (hit !== undefined) return hit;
  const parent = getInternals(editor)?.parentEditor;
  return parent ? map.get(parent) : undefined;
};

/** Reconfigures a plugin compartment or plugin binding on an editor instance. */
export function reconfigureEditorPlugins(
  editor: Editor,
  slotOrPlugin: unknown,
  next?: unknown
): void {
  getSelfOrParent(RECONFIGURE_PLUGINS, editor)?.(slotOrPlugin, next);
}

/** Returns the active HistoryCoordinator binding for an editor (or its parent view editor), if any. */
export function getEditorHistoryCoordinator(
  editor: Editor
): HistoryCoordinatorBinding | null {
  return getSelfOrParent(HISTORY_COORDINATORS, editor)?.binding ?? null;
}

/** Creates an editor from AX-first options (`extensions`, `value`, `selection`, `userId`, `id`, `readOnly`). */
export function createEditor(options: {
  readonly extensions: readonly Extension[];
  readonly id?: string;
  readonly readOnly?: boolean;
  readonly selection?: Selection | null;
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
}): Editor;
/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor;
export function createEditor(
  kitOrOptions:
    | CompiledKit
    | {
        readonly extensions: readonly Extension[];
        readonly id?: string;
        readonly readOnly?: boolean;
        readonly selection?: Selection | null;
        readonly userId?: string;
        readonly value?: DocumentValue | readonly Descendant[];
      },
  initial?: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  if (isObj(kitOrOptions) && !('pluginsOrdered' in kitOrOptions)) {
    const o = kitOrOptions;
    const ed = createEditor(
      createKit([], { extensions: o.extensions }),
      o.value ?? [{ children: [{ text: '' }], type: 'paragraph' }],
      o
    );
    if (o.selection !== undefined) {
      ed.tx((t) => t.setSelection(o.selection ?? null), {
        origin: 'editor:init',
        save: false,
      });
    }
    if (o.readOnly !== undefined) setEditorReadOnly(ed, o.readOnly);
    return ed;
  }
  const kit = kitOrOptions as CompiledKit;
  const explicitSchemaConfig = options?.schema ?? kit.explicitSchemaConfig;
  const resolvedSchemaConfig = options?.schema ?? kit.schemaConfig;
  let activeKit =
    options?.overrides?.length ||
    options?.extensions?.length ||
    (options?.schema !== undefined && options.schema !== kit.schemaConfig)
      ? createKit(
          [
            ...kit.pluginsOrdered.map(pluginInput),
            ...(options?.overrides ?? []),
          ],
          {
            extensions: [
              ...(kit.extensions?.rawExtensions ?? []),
              ...(options?.extensions ?? []),
            ],
            schema: resolvedSchemaConfig,
            surfaces: kit.surfaces.defaults,
          }
        )
      : kit;
  let activeExtensions: CompiledExtensions =
    activeKit.extensions ?? EMPTY_COMPILED_EXTENSIONS;

  const envelope =
    isObj(initial) &&
    !Array.isArray(initial) &&
    !isDocumentSession(initial) &&
    !Array.isArray(initial.children) &&
    isObj(initial.document)
      ? initial
      : undefined;
  const persistedSelection = isObj(envelope?.selection)
    ? (envelope.selection as unknown as Selection)
    : null;
  const fitted = normalizeInitialInput(
    envelope && !Array.isArray(envelope.document)
      ? (envelope.document as DocumentValue)
      : (initial as DocumentValue | InternalSession | readonly Descendant[]),
    activeKit,
    explicitSchemaConfig,
    options?.unknownRecords
  );
  const idService =
    activeKit.schema.unknown === 'reject' && !activeKit.schema.property?.('id')
      ? undefined
      : (activeKit.pluginsByKey.get('__elementIdStamp')?.options as
          | typeof elementIdServices
          | undefined);
  const normalizedInitial =
    idService && !isDocumentSession(fitted)
      ? Array.isArray(fitted)
        ? idService.fillElementIds({ children: fitted }).children
        : idService.fillElementIds(fitted as DocumentValue)
      : fitted;
  if (!isDocumentSession(normalizedInitial)) {
    activeKit.schema.assertDocument(normalizedInitial, { unknown: 'preserve' });
  }
  let session: InternalSession = isDocumentSession(normalizedInitial)
    ? normalizedInitial
    : (createDocumentSession(normalizedInitial) as InternalSession);

  const idIndexes = new WeakMap<
    InternalSession,
    ReturnType<typeof elementIdServices.createElementIdIndex>
  >();
  if (idService) {
    idIndexes.set(session, idService.createElementIdIndex(session.valueRef));
  }
  const beginIds = (target: InternalSession, origin?: string) =>
    idService &&
    getOrInit(idIndexes, target, () =>
      idService.createElementIdIndex(target.valueRef)
    )(origin?.startsWith('authored:') || origin === 'sync:remote');
  if (persistedSelection && session.selection === null) {
    session.selection = persistedSelection;
  }
  if (session.destroyed) fail(`Destroyed session "${session.id}"`);

  const listeners = new Set<(commit: Commit) => void>();
  const changeListeners = {
    nodeChange: new Set<(commit: Commit) => void>(),
    textChange: new Set<(commit: Commit) => void>(),
  };
  const viewStateListeners = new Set<() => void>();
  const notifyViewState = () => {
    for (const l of [...viewStateListeners]) l();
  };
  const optionOverrides = new Map<string, Record<string, unknown>>();
  const mergeOptionOverride = (key: string, opts: unknown) =>
    optionOverrides.set(key, {
      ...optionOverrides.get(key),
      ...(opts as Record<string, unknown>),
    });
  for (const ov of options?.overrides ?? []) {
    mergeOptionOverride(ov.handle.key, ov.options);
  }

  const resolvedUserId = options?.userId || 'local';
  if (resolvedUserId.includes('\u0000')) {
    fail('createEditor({ userId }) cannot contain a NUL character.');
  }

  let destroying = false;
  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  let dryRunDepth = 0;
  let readOnlyGuardDepth = 0;
  let activeDryRunner: TxDraft | null = null;
  let activeDryUserTx: Transaction | null = null;
  let activeTxRunner: TxDraft | null = null;
  let activeUpdateTx: Transaction | null = null;
  let lastAdmissionRefusal: unknown = undefined;

  const viewFlags: {
    focused: boolean;
    readOnly: boolean | undefined;
    root: string | undefined;
    viewing: boolean | undefined;
  } = {
    focused: false,
    readOnly: undefined,
    root: undefined,
    viewing: undefined,
  };
  const historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }> = [];
  const admissionChecks = new Set<EditorAdmissionCheck>();
  const withScope =
    <T>(stack: T[]) =>
    <R>(item: T, fn: () => R): R => {
      stack.push(item);
      try {
        return fn();
      } finally {
        stack.pop();
      }
    };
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
  const getActiveTx = () => activeUpdateTx ?? activeTxRunner?.txHandle ?? null;
  const getLastRefusal = () => lastAdmissionRefusal;
  const isDryRun = () => dryRunDepth > 0;
  const isDestroyed = () => destroyed || session.destroyed;
  const isEditorReadOnlyNow = (ignoreHost?: unknown): boolean => {
    const host = getPort(DOMHostPort);
    return Boolean(
      (host && host !== ignoreHost && host.isReadOnly()) ||
      viewFlags.readOnly ||
      viewFlags.viewing
    );
  };
  const isWriteBlocked = () =>
    isDestroyed() || isEditorReadOnlyNow() || readOnlyGuardDepth > 0;
  const canAnnotate = () =>
    viewFlags.readOnly === true &&
    !viewFlags.viewing &&
    !isDestroyed() &&
    !readOnlyGuardDepth &&
    !getBranchSourceMeta(editor) &&
    !getPort(SyncPolicyPort) &&
    localAnnotationChecks.has(editor);
  const isMutationBlockedByReadOnly = (
    targetSession: InternalSession,
    includeGuard = false
  ): boolean =>
    (isEditorReadOnlyNow() || (includeGuard && readOnlyGuardDepth > 0)) &&
    !isInternalReadOnlyBypassActive(targetSession) &&
    !isTrustedRemoteActive(targetSession);

  const makeCommit = (
    originOrMeta: string | CommitMeta,
    overrides: Partial<Commit>,
    flags?: CommitChangeFlags
  ): Commit => {
    const {
      docChanged = false,
      selectionChanged = false,
      steps = [],
    } = overrides;
    const resolvedMeta = isString(originOrMeta)
      ? { origin: originOrMeta, save: false }
      : originOrMeta;
    const richSurface = activeKit.surfaces.editor;
    const dirtyStateKeys =
      overrides.dirtyStateKeys ??
      richSurface?.collectDirtyStateKeys?.(steps, resolvedMeta) ??
      EMPTY_STRING_LIST;
    const richMeta = richSurface?.buildCommitSummary?.(
      steps,
      dirtyStateKeys,
      overrides,
      flags
    );
    return {
      after: session.valueRef,
      before: session.valueRef,
      changed: richMeta?.changed ?? {
        anchors: () => [],
        document: docChanged,
        has: () => false,
        hasAny: () => false,
        nodeKeys: () => EMPTY_STRING_LIST,
        selection: selectionChanged,
      },
      changes:
        richMeta?.changes ??
        ({
          createRoots: EMPTY_ROOT_SET,
          deleteRoots: EMPTY_ROOT_SET,
          empty: !docChanged,
          iterChangedRanges: noop,
          steps,
          toJSON: () => freeze({ empty: !docChanged, steps, version: 4 }),
        } as Commit['changes']),
      dirtyStateKeys,
      docChanged,
      effects: EMPTY_EFFECTS,
      meta: resolvedMeta,
      selectionAfter: session.selection,
      selectionBefore: session.selection,
      selectionChanged,
      steps,
      tags: EMPTY_STRING_LIST,
      version: session.version,
      ...overrides,
    };
  };

  const forEachCapHook = (
    targetSession: InternalSession,
    slots: CompiledKit['capabilities'],
    fn: (inst: import('./ports').CapabilityInstance<unknown>) => boolean | void
  ): boolean => {
    for (const cap of slots) {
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

  const sessionHost: SessionHost & {
    readonly getSchemaIdentity: () => SchemaIdentity;
  } = {
    applySteps: (steps, meta) =>
      meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(session, () => applySteps(steps, meta))
        : applySteps(steps, meta),
    canMutate: () => !isWriteBlocked() && !dryRunDepth,
    emitEffectCommit: (payload) => {
      if (isDestroyed() || session.detached) return;
      const effectCommit = makeCommit(
        payload.meta ?? { origin: 'history:effect', save: false },
        { effects: payload.effects ?? EMPTY_EFFECTS, tags: payload.tags ?? [] }
      );
      lastCommitRef = effectCommit;
      deliverCommit(session, effectCommit, true);
    },
    getEditor,
    getPort,
    getSchemaIdentity: () => activeKit.schema.identity(),
    getSelection: () => session.selection,
    getValue: () => session.valueRef,
    invalidateRead: () => {
      clearReadCache();
      if (isDestroyed() || session.detached || inCommitLock) return;
      const commit = makeCommit(
        'read:invalidate',
        {},
        { hasFieldUpdates: true }
      );
      notifyViewState();
      countWork('subscriber.visit', listeners.size);
      runCollectingFirstError([...listeners], (l) => l(commit));
    },
    isDryRun,
    isInTransaction: () => inCommitLock || activeTxRunner !== null,
    projectOtherReadCaps: (view, skipCapId) =>
      runReadProjectionCaps(
        session,
        view,
        activeKit.capabilities,
        new Set([skipCapId])
      ),
    registerPort: (token, impl) => session.registerPort(token, impl),
    reportError: (error) => {
      options?.lifecycleErrorSink?.(error);
    },
    steps: sessionSteps,
    userId: resolvedUserId,
  };

  if (session.detached) session.resume(activeKit.capabilities, sessionHost);
  else session.mountCapabilities(activeKit.capabilities, sessionHost);

  const projectReadView = (
    rawValue: DocumentValue,
    skipCapIds?: ReadonlySet<symbol>
  ) =>
    projectSessionReadView(
      session,
      rawValue,
      activeKit.stages.project,
      activeKit.hookMask,
      skipCapIds
    );

  const getProjectedRead = (): ReadView => {
    if (isDestroyed()) return DESTROYED_READ_VIEW;
    if (
      readCache &&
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
      bestEffort(() => inst.onAbort?.());
    }
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    pendingDeliveries.push({ commit, skipCapabilities, targetSession });
    if (deliveringCommit) return;
    deliveringCommit = true;
    let firstError: unknown;
    let failed = false;
    try {
      while (pendingDeliveries.length > 0) {
        if (destroyed) break;
        const d = pendingDeliveries.shift();
        if (!d) break;
        try {
          const callbacks: Array<(c: Commit) => void> = [];
          const derived = pluginRuntime.getDerived();
          if (!d.skipCapabilities) {
            forEachCapHook(
              d.targetSession,
              activeKit.stages.commit.observe,
              (inst) => {
                if (inst.onCommit) callbacks.push(inst.onCommit);
              }
            );
            callbacks.push(...derived.commit);
          }
          for (const ev of ['nodeChange', 'textChange'] as const) {
            const handlers = derived[ev];
            const subs = changeListeners[ev];
            if (
              (handlers.length || subs.size) &&
              (ev === 'nodeChange'
                ? d.commit.changed.hasAny('structure', 'properties')
                : d.commit.changed.has('text'))
            ) {
              countWork('subscriber.visit', subs.size);
              callbacks.push(...handlers, ...subs);
            }
          }
          countWork('subscriber.visit', listeners.size);
          callbacks.push(...listeners);
          runCollectingFirstError(callbacks, (cb) => {
            try {
              cb(d.commit);
            } catch (error) {
              if (!options?.lifecycleErrorSink) throw error;
              options.lifecycleErrorSink(error);
            }
          });
          if (!d.skipCapabilities && !destroyed) {
            runCollectingFirstError(derived.afterPublish, (h) => h(d.commit));
          }
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
        }
      }
      if (failed) throw firstError;
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
  };

  const isSessionOwned = (t: InternalSession) =>
    !destroyed &&
    !t.destroyed &&
    !t.detached &&
    t.getActiveHost() === sessionHost;
  const isActiveOwned = (t: InternalSession) =>
    isSessionOwned(t) && session === t;
  const rejectAdmit = (res: unknown) => {
    lastAdmissionRefusal = res;
    return false;
  };
  const checkStepsSchemaProps = (
    draft: CommitDraft,
    throwOnFail: boolean,
    onVeto?: () => void
  ): boolean => {
    let invalidProperty: string | undefined;
    if (
      validateStepsSchemaProps(
        draft.steps,
        draft.after,
        activeKit.schema,
        throwOnFail
          ? (p) => {
              invalidProperty = p;
            }
          : undefined
      )
    ) {
      return true;
    }
    onVeto?.();
    if (throwOnFail) {
      throw new EditorSchemaValidationError(
        invalidProperty
          ? `Editor element property "${invalidProperty}" fails custom property validation.`
          : 'Invalid node properties.'
      );
    }
    return false;
  };

  const admitDraft = (
    targetSession: InternalSession,
    draft: CommitDraft,
    docChanged: boolean,
    hasMutableChange: boolean,
    includeGuard: boolean
  ): boolean => {
    if (
      hasMutableChange &&
      isMutationBlockedByReadOnly(targetSession, includeGuard) &&
      !(
        docChanged &&
        canAnnotate() &&
        localAnnotationChecks.get(editor)?.(draft)
      )
    ) {
      return rejectAdmit({ allow: false, reason: 'read-only' });
    }
    if (docChanged && includeGuard && !checkStepsSchemaProps(draft, false)) {
      return rejectAdmit({ allow: false, reason: 'schema-validation' });
    }
    lastAdmissionRefusal = undefined;
    for (const check of [...admissionChecks, ...scopedAdmissionChecks]) {
      const res = check(draft);
      if (isRefusedResult(res)) return rejectAdmit(res);
    }
    const { invariants } = pluginRuntime.getDerived();
    if (invariants.length) {
      const ctx = { ...draft, document: draft.after, draft, editor };
      for (const inv of [...invariants]) {
        const res = inv.check(ctx);
        if (isRefusedResult(res)) return rejectAdmit(res);
      }
    }
    return forEachCapHook(targetSession, activeKit.stages.admit, (inst) => {
      if (!inst.beforeCommit) return true;
      const res = inst.beforeCommit(draft);
      return res.allow ? true : rejectAdmit(res.refusal ?? res);
    });
  };

  const admitStandaloneChange = (meta: CommitMeta) =>
    admitDraft(
      session,
      {
        after: session.valueRef,
        before: session.valueRef,
        meta,
        selectionAfter: session.selection,
        selectionBefore: session.selection,
        steps: [],
      },
      false,
      true,
      true
    );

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
    extraTags?: Set<string>,
    valueReplaced = false,
    pureReplacement = false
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
    const commitEffects = Array.isArray(meta.effects)
      ? meta.effects
      : EMPTY_EFFECTS;
    const isValueReplace =
      valueReplaced ||
      Boolean(extraTags?.has('replace') || extraTags?.has('value:replace'));
    if (
      !docChanged &&
      !selectionChanged &&
      !storedMarksChanged &&
      !hasFieldUpdates &&
      !commitEffects.length &&
      !isValueReplace
    ) {
      return abort();
    }

    const frozenSteps = freeze(steps.slice());
    const baseTags = normTags(meta.tags);
    const initialTagCount = extraTags?.size ?? 0;
    const draftTags = extraTags?.size
      ? [...new Set([...baseTags, ...extraTags])]
      : baseTags;
    const draft: CommitDraft = {
      ...(pureReplacement ? { replaced: true } : {}),
      after: afterValue,
      before: beforeValue,
      meta: initialTagCount ? { ...meta, tags: draftTags } : meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };
    const veto = (): null => {
      countWork('commit.veto');
      return abort();
    };
    const rejectWith = (error: Error): never => {
      veto();
      throw error;
    };

    const isTrustedRemote =
      meta.origin === 'sync:remote' && isTrustedRemoteActive(targetSession);
    const isHistoryReplay =
      (meta.origin === 'history:undo' || meta.origin === 'history:redo') &&
      isTrustedInternalOriginActive(targetSession, meta.origin);
    if (docChanged) {
      const schemaErr = activeKit.surfaces.editor?.validateCommitSchemaSteps?.(
        activeKit,
        afterValue,
        frozenSteps,
        meta.origin,
        isHistoryReplay,
        isTrustedRemote
      );
      if (schemaErr) rejectWith(schemaErr);
    }

    const validateDraft = (meta as Record<string, unknown>).__validateDraft;
    if (isFn(validateDraft)) validateDraft(draft);

    if (
      docChanged &&
      !checkStepsSchemaProps(
        draft,
        !(
          isTrustedRemote ||
          (meta.origin === 'sync:selective-undo' &&
            isTrustedRemoteActive(targetSession))
        ),
        veto
      )
    ) {
      return null;
    }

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

    forEachCapHook(targetSession, activeKit.stages.commit.prepare, (inst) => {
      inst.prepareCommit?.(draft);
    });
    for (const handler of [...pluginRuntime.getDerived().beforePublish]) {
      const res = handler({
        commit: draft,
        draft,
        editor,
        tx: beforePublishTx ?? null,
      });
      if (isRefusedResult(res)) {
        lastAdmissionRefusal = res;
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

    const resolveTags = activeKit.surfaces.editor?.resolveCommitTags;
    const rawTags =
      !isHistoryReplay && initialTagCount && extraTags?.size === initialTagCount
        ? draftTags
        : isHistoryReplay || extraTags?.size
          ? [
              ...new Set([
                ...(isHistoryReplay
                  ? ['semantic-command', 'history-skip', 'historic']
                  : []),
                ...baseTags,
                ...(extraTags ?? []),
              ]),
            ]
          : meta.tags === undefined
            ? EMPTY_STRING_LIST
            : [...baseTags];
    const finalTags = resolveTags
      ? resolveTags(meta, rawTags, isHistoryReplay)
      : rawTags;
    onPublish?.();
    const commit = makeCommit(
      meta,
      {
        ...draft,
        docChanged,
        effects: commitEffects,
        meta: finalTags.length ? { ...meta, tags: finalTags } : meta,
        selectionChanged,
        tags: finalTags,
        version: targetSession.version,
      },
      {
        afterValue,
        hasFieldUpdates,
        replaced: isValueReplace,
        session: targetSession,
        storedMarksChanged,
      }
    );
    lastCommitRef = commit;
    onViewCaretCommit(editor, commit);
    deliverCommit(targetSession, commit);
    afterInputCommit(commit);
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

  const guardWriteEntry = (
    label: string,
    onNested: (target: Transaction) => void,
    isApplySteps = false,
    isBlocked?: () => boolean
  ): boolean => {
    if (!isSessionOwned(session) || (isApplySteps && readOnlyGuardDepth > 0)) {
      return false;
    }
    if (dryRunDepth > 0) {
      if (!activeDryRunner) fail(`${label}() in editor.can()`);
      onNested(
        isApplySteps
          ? activeDryRunner.txHandle
          : (activeDryUserTx ?? activeDryRunner.txHandle)
      );
      return false;
    }
    if (readOnlyGuardDepth > 0) return false;
    if (isBlocked?.()) {
      countWork('commit.veto');
      return false;
    }
    if (inCommitLock && activeTxRunner) {
      onNested(
        isApplySteps
          ? activeTxRunner.txHandle
          : (activeUpdateTx ?? activeTxRunner.txHandle)
      );
      return false;
    }
    return true;
  };

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (
      !steps.length ||
      !guardWriteEntry(
        'applySteps',
        (target) => {
          for (const s of steps) target.pushStep(s);
        },
        true,
        () =>
          steps.some(isMeaningfulDocStep) &&
          isMutationBlockedByReadOnly(session)
      )
    ) {
      return null;
    }
    return runLockedCommit(
      'Nested editor.applySteps()',
      (targetSession, stagedTracker, markCommitted) => {
        const beforeValue = targetSession.valueRef;
        const beforeSel = targetSession.selection;
        let curValue = beforeValue;
        let curSel = beforeSel;
        const isRemote = meta?.origin === 'sync:remote';
        const selAssoc: -1 | 1 = isRemote ? -1 : 1;
        const ids = beginIds(targetSession, meta?.origin);
        const prepared: Step[] = [];
        const relocate = (
          pt: Point,
          step: Extract<Step, { readonly kind: 'spliceChildren' }>,
          root?: string
        ): Point | null => {
          const mapped = mapPoint(pt, step, root);
          if (
            mapped ||
            pt.path.length !== step.path.length + 1 ||
            !pathStartsWith(pt.path, step.path) ||
            !isTextNode(step.removed[pt.path[step.path.length] - step.index])
          ) {
            return mapped;
          }
          for (const idx of [step.index - 1, step.index]) {
            if (idx < 0) continue;
            const path = [...step.path, idx];
            const node = getNodeAtDoc(curValue, path, root);
            if (isTextNode(node)) {
              return {
                offset: idx === step.index ? 0 : node.text.length,
                path,
              };
            }
          }
          return null;
        };
        for (const rawStep of steps) {
          const step = ids?.prepare(curValue, rawStep) ?? rawStep;
          prepared.push(step);
          if (step.kind === 'setSelection') {
            curSel = step.next;
            continue;
          }
          const prevSel = curSel;
          curValue = applyStep(curValue, step, stagedTracker);
          let nextSel = mapSelection(prevSel, step, selAssoc);
          if (
            !nextSel &&
            prevSel?.kind === 'text' &&
            step.kind === 'spliceChildren' &&
            step.removed.length &&
            step.path.length &&
            step.root === prevSel.root
          ) {
            const anchor = relocate(prevSel.anchor, step, prevSel.root);
            const focus = anchor && relocate(prevSel.focus, step, prevSel.root);
            if (anchor && focus) nextSel = { ...prevSel, anchor, focus };
          }
          curSel = nextSel;
        }
        const prevRoot =
          !curSel && isRemote && beforeSel && 'root' in beforeSel
            ? beforeSel.root
            : undefined;
        if (prevRoot) {
          const owns = (n: Descendant) =>
            isElementNode(n) &&
            Object.values(n.childRoots ?? {}).includes(prevRoot);
          const oi = beforeValue.children.findIndex(owns);
          const owner = beforeValue.children[oi];
          if (isElementNode(owner) && activeKit.schema.isVoid(owner.type)) {
            const idx = curValue.children.findIndex(owns);
            if (idx !== -1) {
              curSel = { kind: 'node', mode: 'block', paths: [[idx]] };
            } else {
              const path = [oi];
              let node: Descendant | undefined = curValue.children[oi];
              while (isElementNode(node) && node.children.length) {
                path.push(0);
                node = node.children[0];
              }
              if (isTextNode(node)) {
                const pt = { offset: 0, path };
                curSel = { anchor: pt, focus: pt, kind: 'text' };
              }
            }
          }
        }
        if (ids && isRemote) {
          for (const repair of decisionRepairs(
            curValue,
            steps,
            activeKit.schema,
            ids
          )) {
            curValue = applyStep(curValue, repair, stagedTracker);
            curSel = mapSelection(curSel, repair);
            prepared.push(repair);
          }
        }
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          targetSession.storedMarks,
          prepared,
          meta ?? {},
          () => {
            ids?.commit();
            markCommitted();
          }
        );
      }
    );
  }

  const resolveActiveTxProjector = (): TxProjectorContext | undefined => {
    if (txProjectorStack.length) return txProjectorStack.at(-1);
    if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) return undefined;
    const wrap = options?.projectTransaction ?? activeKit.surfaces.project;
    if (!wrap) fail('A read projection requires a transaction projection.');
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
          activeKit.stages.project
        ),
      wrap,
    };
  };

  let liveEditorRef: Editor | undefined;
  const createPreparedTx = (
    targetSession: InternalSession,
    onReplaceNode: StagedNodeTracker | typeof noop,
    stateFields: Map<object, unknown>,
    ids?: ElementIdDraft,
    readSource?: Editor
  ) => {
    const beforeValue = readSource
      ? readSource.read.value()
      : targetSession.valueRef;
    const beforeSel = readSource
      ? readSource.read.selection()
      : targetSession.selection;
    const txProjector =
      readSource ||
      (isInternalReadOnlyBypassActive(targetSession) &&
        !txProjectorStack.length &&
        activeKit.stages.project.every(
          (cap) => cap.id === AUTHORED_CAPABILITY_ID
        ))
        ? undefined
        : resolveActiveTxProjector();
    const txEditor = readSource ?? txProjector?.txEditor ?? editor;
    const txKeySession = isFn(onReplaceNode) ? targetSession : onReplaceNode;
    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: readSource
        ? readSource.read.marks()
        : targetSession.storedMarks,
      beforeValue,
      editor: readSource ?? liveEditorRef,
      extensions: activeExtensions,
      getNodeKey: txKeySession.getNodeKey,
      hasNodeKey: txKeySession.hasNodeKey,
      ids,
      isSuggesting: () =>
        targetSession.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting',
      kit: activeKit,
      maxLength: options?.maxLength,
      onReplaceNode,
      resolvePlugin: (handle) =>
        pluginRuntime.resolveTxPlugin(
          txEditor,
          handle as AnyPluginHandle,
          runner.txHandle
        ),
      session: targetSession,
      stateFields,
    });
    const userTx = txProjector
      ? txProjector.wrap(
          runner.txHandle,
          () => runner.curValue,
          () => runner.curSel,
          () => runner.curStoredMarks,
          txProjector.projectView,
          txKeySession,
          txProjector.txEditor
        )
      : runner.txHandle;
    return {
      beforeSel,
      beforeValue,
      hasViewProjector: Boolean(txProjector?.txEditor),
      runner,
      userTx,
    };
  };

  const finalizeRunnerMeta = (
    runner: TxDraft,
    targetSession: InternalSession,
    baseMeta: CommitMeta,
    extraTags?: Set<string>,
    applyHistoryStack = false
  ): Record<string, unknown> => {
    let mergedSave: boolean | undefined;
    let mergedMerge: boolean | undefined;
    if (applyHistoryStack) {
      const h = (baseMeta as { readonly history?: unknown }).history;
      mergedSave =
        runner.saveFlag ??
        (h === 'skip' || extraTags?.has('history-skip')
          ? false
          : baseMeta.save);
      mergedMerge =
        runner.mergeFlag ??
        (h === 'new-batch' || h === 'isolate'
          ? false
          : h === 'merge' || extraTags?.has('history-merge')
            ? true
            : baseMeta.merge);
      for (const s of historyMetaStack) {
        if (s.save === false) mergedSave = false;
        if (s.merge === false) mergedMerge = false;
        else if (s.merge === true && mergedMerge === undefined) {
          mergedMerge = true;
        }
      }
    }
    const effects = runner.emittedEffects;
    const hasFields = Boolean(runner.stagedFields?.size);
    const marksChanged = runner.curStoredMarks !== targetSession.storedMarks;
    const saveChanged =
      mergedSave !== undefined && mergedSave !== baseMeta.save;
    const mergeChanged =
      mergedMerge !== undefined &&
      mergedMerge !== (baseMeta as Record<string, unknown>).merge;
    if (
      !effects?.length &&
      !hasFields &&
      !marksChanged &&
      !saveChanged &&
      !mergeChanged
    ) {
      return baseMeta;
    }
    return {
      ...baseMeta,
      ...(effects?.length
        ? {
            effects: [
              ...(Array.isArray(baseMeta.effects) ? baseMeta.effects : []),
              ...effects,
            ],
          }
        : {}),
      ...(hasFields ? { __hasFieldChanges: true } : {}),
      ...(marksChanged ? { __hasStoredMarksChange: true } : {}),
      ...(saveChanged ? { save: mergedSave } : {}),
      ...(mergeChanged ? { merge: mergedMerge } : {}),
    };
  };

  const runTransactionBody = (
    targetSession: InternalSession,
    runner: TxDraft,
    userTx: Transaction,
    fn: (tx: Transaction) => void,
    bypassInterceptOrigins: boolean,
    dryRun = false,
    bypassCorrections = bypassInterceptOrigins
  ) =>
    withActiveUpdateTx(userTx, () => {
      const interceptors: Array<(t: Transaction, next: () => void) => void> =
        [];
      if (!bypassInterceptOrigins) {
        forEachCapHook(targetSession, activeKit.interceptors, (inst) => {
          if (inst.interceptTx) interceptors.push(inst.interceptTx);
        });
      }
      runner.hasInterceptors = interceptors.length > 0;
      let idx = 0;
      const dispatch = (): void => {
        if (idx < interceptors.length) {
          const fnNext = interceptors[idx];
          idx += 1;
          fnNext(runner.txHandle, dispatch);
        } else fn(userTx);
      };
      dispatch();
      const pureReplacement =
        !dryRun && runner.recordedSteps.length === runner.replacementEnd;
      if (!bypassCorrections) {
        activeKit.stages.correct(
          runner,
          editor,
          pluginRuntime.getDerived().corrections,
          !dryRun && runner.repairRequested
        );
        repairEmptyElements(runner);
        repairInlineBoundaries(runner);
        repairRootPrefix(runner);
      }
      gcOrphanedChildRoots(runner);
      return pureReplacement;
    });

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (
      !guardWriteEntry('editor.tx', (target) =>
        withActiveUpdateTx(target, () => fn(target))
      )
    ) {
      return null;
    }
    lastAdmissionRefusal = undefined;
    let runnerRef: TxDraft | undefined;
    return runLockedCommit(
      'Nested editor.tx()',
      (targetSession, stagedTracker, markCommitted) => {
        const ids = beginIds(targetSession, meta.origin);
        const { beforeSel, beforeValue, hasViewProjector, runner, userTx } =
          createPreparedTx(
            targetSession,
            stagedTracker,
            targetSession.stateFields,
            ids
          );
        if (controls.dispatchCommand) {
          const dispatch = controls.dispatchCommand;
          Object.assign(runner.txHandle, {
            command: (command: unknown, input?: unknown) =>
              dispatch(userTx, command, input),
          });
        }
        runnerRef = runner;
        activeTxRunner = runner;
        if (activeKit.inputRules.length) {
          inputSteps.set(targetSession, () => runner.recordedSteps);
        }
        const bypassCorrections =
          meta.origin === 'sync:remote' && isTrustedRemoteActive(targetSession);
        let pureReplacement: boolean;
        try {
          pureReplacement = runTransactionBody(
            targetSession,
            runner,
            userTx,
            fn,
            bypassCorrections ||
              meta.origin === 'authored:accept' ||
              meta.origin === 'authored:reject',
            false,
            bypassCorrections
          );
        } catch (error) {
          const rawCode =
            error instanceof Error
              ? (error as Error & { readonly code?: unknown }).code
              : undefined;
          const code = typeof rawCode === 'string' ? rawCode : undefined;
          if (!hasViewProjector && code?.startsWith('lens-')) {
            abortCapabilities(targetSession);
            lastAdmissionRefusal = { allow: false, reason: code };
            return null;
          }
          throw error;
        }
        activeTxRunner = null;
        if (runner.reconfiguration) {
          if (
            runner.recordedSteps.length ||
            runner.stagedFields?.size ||
            runner.emittedEffects?.length
          ) {
            fail('A plugin configuration change requires its own transaction.');
          }
          runner.sealed = true;
          return (
            reconfigurePlugins(...runner.reconfiguration, markCommitted) ?? null
          );
        }
        const beforePublishHandlers = pluginRuntime.getDerived().beforePublish;
        const extraTags =
          runner.txTags?.size || beforePublishHandlers.length
            ? new Set(runner.txTags)
            : undefined;
        const effectiveMeta = finalizeRunnerMeta(
          runner,
          targetSession,
          meta,
          extraTags,
          true
        );
        runner.sealed = true;
        const beforePublishTx =
          beforePublishHandlers.length && extraTags
            ? Object.create(userTx, {
                tags: {
                  value: {
                    add: (tag: string) => extraTags.add(tag),
                    has: (tag: string) => extraTags.has(tag),
                  },
                },
              })
            : undefined;
        return commitSteps(
          targetSession,
          beforeValue,
          runner.curValue,
          beforeSel,
          runner.curSel,
          runner.curStoredMarks,
          runner.recordedSteps,
          effectiveMeta,
          () => {
            if (runner.stagedFields) {
              for (const [f, v] of runner.stagedFields) {
                targetSession.stateFields.set(f, v);
              }
            }
            ids?.commit();
            markCommitted();
          },
          beforePublishTx,
          extraTags,
          runner.valueReplaced,
          pureReplacement
        );
      },
      () => {
        activeTxRunner = null;
        inputSteps.delete(session);
        if (runnerRef) runnerRef.sealed = true;
      }
    );
  }

  const sharedBase = {
    getEditor,
    getLastRefusal,
    getSession,
    historyMetaStack,
    isReadOnly: isEditorReadOnlyNow,
    tx,
  };
  const pluginHost = {
    ...sharedBase,
    clonePluginOptions: options?.clonePluginOptions,
    getActiveKit: () => activeKit,
    getActiveUpdateTx: getActiveTx,
    lifecycleErrorSink: options?.lifecycleErrorSink,
    optionOverrides,
    setActiveUpdateTx: (nextTx: Transaction | null) => {
      activeUpdateTx = nextTx;
    },
    skipPluginActivation: options?.skipPluginActivation,
  };
  const pluginRuntime: PluginRuntime = createPluginRuntime(pluginHost);

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => getPort(HistoryReplayPort);

  const surface: EditorSurfaceRuntime = {
    ...sharedBase,
    canAnnotate,
    getDocValue: () => {
      getProjectedRead();
      return readCache?.doc ?? session.valueRef;
    },
    getHistoryPort,
    getLastCommit: () => lastCommitRef,
    getProjectedRead,
    hasReadMiddleware: (n) => pluginRuntime.hasReadMiddleware(n),
    isDestroyed,
    isFocused: () => getPort(DOMHostPort)?.isFocused() ?? viewFlags.focused,
    isProjected: () => hasActiveReadProjection(activeKit, getPort),
    isViewing: () => Boolean(viewFlags.viewing),
    isWriteBlocked,
    resolveInstalledPluginApi: (k) =>
      pluginRuntime.resolveInstalledPluginApi(k),
    rootName: () => viewFlags.root,
    runWithCommandMiddleware: (...a) =>
      pluginRuntime.runWithCommandMiddleware(...a),
    runWithReadMiddleware: (...a) => pluginRuntime.runWithReadMiddleware(...a),
    setFocused: (focused: boolean) => setEditorViewState(editor, { focused }),
  };

  let read = (activeKit.surfaces.editor?.createEditorRead ?? createKernelRead)(
    surface
  );
  let cachedUpdate: EditorUpdateHelper | null = null;
  let cachedApi: EditorApi | null = null;
  const requireSurfaces = () =>
    activeKit.surfaces.editor ??
    fail('Install StandardSurfacesPlugin to use this editor surface.');
  const getEditorUpdate = (): EditorUpdateHelper =>
    (cachedUpdate ??= refreshPluginProperties(
      requireSurfaces().createEditorUpdate(surface, read),
      activeKit
    ));
  const getEditorApi = (): EditorApi =>
    (cachedApi ??= refreshPluginProperties(
      activeKit.surfaces.editor?.createEditorApi(surface, read) ??
        withPluginProperties({} as EditorApi, (key) =>
          surface.resolveInstalledPluginApi([key])
        ),
      activeKit
    ));
  const refreshSurfaces = (previous?: CompiledKit) => {
    if (previous && previous.surfaces.editor !== activeKit.surfaces.editor) {
      read = (activeKit.surfaces.editor?.createEditorRead ?? createKernelRead)(
        surface
      );
      cachedUpdate = null;
      cachedApi = null;
    }
    for (const target of [read, cachedUpdate, cachedApi]) {
      refreshPluginProperties(target, activeKit);
    }
  };
  const withDryRun = <T>(
    runner: TxDraft,
    userTx: Transaction,
    fn: () => T
  ): T => {
    const prevRunner = activeDryRunner;
    const prevTx = activeDryUserTx;
    dryRunDepth += 1;
    activeDryRunner = runner;
    activeDryUserTx = userTx;
    try {
      return fn();
    } finally {
      runner.sealed = true;
      activeDryRunner = prevRunner;
      activeDryUserTx = prevTx;
      dryRunDepth -= 1;
    }
  };

  let cachedCan: Editor['can'] | null = null;
  const getEditorCan = (): Editor['can'] =>
    (cachedCan ??= Object.assign(
      (fn: (tx: Transaction) => unknown) => {
        if (!isSessionOwned(session)) return false;
        let result: unknown;
        try {
          const { runner, userTx } = createPreparedTx(
            session,
            noop,
            new Map(session.stateFields)
          );
          return withDryRun(runner, userTx, () => {
            runTransactionBody(
              session,
              runner,
              userTx,
              (draftTx) => {
                result = fn(draftTx);
              },
              false,
              true
            );
            const steps = freeze(runner.recordedSteps.slice());
            const dryMeta = finalizeRunnerMeta(runner, session, {
              origin: 'dry-run',
              save: false,
            });
            const hasFieldOrMarks = Boolean(
              dryMeta.__hasFieldChanges || dryMeta.__hasStoredMarksChange
            );
            if (!steps.length && !hasFieldOrMarks) return result === true;
            const docChanged =
              steps.some(isMeaningfulDocStep) &&
              runner.curValue !== session.valueRef;
            return admitDraft(
              session,
              {
                after: runner.curValue,
                before: session.valueRef,
                meta: dryMeta,
                selectionAfter: runner.curSel,
                selectionBefore: session.selection,
                steps,
              },
              docChanged,
              docChanged || hasFieldOrMarks,
              true
            );
          });
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === 'EditorRefusalError' &&
            'refusal' in error
          ) {
            lastAdmissionRefusal = error.refusal;
          }
          return false;
        } finally {
          if (!inCommitLock && !dryRunDepth) abortCapabilities(session);
        }
      },
      {
        command: (name: unknown, input?: unknown) => {
          const cmdName = resolveCommandName(name);
          if (cmdName === 'select' ? isDestroyed() : isWriteBlocked()) {
            return false;
          }
          if (cmdName === 'undo' || cmdName === 'redo') {
            return (
              (coordinator.binding ?? getHistoryPort())?.[
                cmdName === 'undo' ? 'canUndo' : 'canRedo'
              ]() ?? false
            );
          }
          const surfaceCan = activeKit.surfaces.editor?.canCommand;
          return surfaceCan
            ? Boolean(
                surfaceCan(
                  { activeKit, editor, pluginRuntime, read },
                  name,
                  input
                )
              )
            : ((cmdName
                ? canBuiltinCommandOverride(editor, cmdName, input)
                : undefined) ??
                Boolean(
                  cmdName && pluginRuntime.hasCommandMiddleware(cmdName)
                ));
        },
      }
    ));

  const commitExtensions = (next: CompiledExtensions) => {
    activeExtensions = next;
    activeKit = Object.freeze({ ...activeKit, extensions: next });
    clearReadCache();
    const commit = makeCommit('kit:reconfigure', {
      kitChanged: { affectedNodeTypes: [] },
    });
    lastCommitRef = commit;
    deliverCommit(session, commit, true);
  };

  const editorKeyId = options?.id ?? `ed_${session.id}`;
  const editorKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node) return editorKeyId;
      const target = Array.isArray(node) ? read.node(node) : node;
      return target
        ? String(session.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: editorKeyId }
  );

  const subscribe = makeSub(listeners);

  const editorBase: Omit<Editor, 'state' | '~state'> = {
    _resolvePlugin: (k, h) => pluginRuntime.resolvePlugin(k, h),
    get _runtimeContentAttributes() {
      return pluginRuntime.runtimeContentAttributes;
    },
    get _runtimeDecorators() {
      return pluginRuntime.runtimeDecorators;
    },
    get _runtimeShortcuts() {
      return pluginRuntime.runtimeShortcuts;
    },
    anchor: <T = any>(target: any) => {
      let released = false;
      const a = isObj(target)
        ? 'anchor' in target && 'focus' in target
          ? session.anchors.createRange(
              target.anchor as Point,
              target.focus as Point,
              target.root as string | undefined
            )
          : 'path' in target
            ? session.anchors.createPoint(
                target as any,
                target.root as string | undefined
              )
            : null
        : null;
      return {
        release: () => {
          released = true;
          a?.destroy();
        },
        resolve: () =>
          released ? null : (((a ? a.read() : target) ?? null) as T | null),
      };
    },
    get api() {
      return getEditorApi();
    },
    applySteps,
    attach: (lazyPlugins) => {
      const list: ReadonlyArray<AnyPlugin | Extension> = Array.isArray(
        lazyPlugins
      )
        ? lazyPlugins
        : isObj(lazyPlugins)
          ? [lazyPlugins as AnyPlugin | Extension]
          : [];
      if (!isSessionOwned(session) || !list.length) return;
      if (inCommitLock) fail('editor.attach() in tx');
      applyKitChange(
        createKit(
          [
            ...activeKit.pluginsOrdered.map(pluginInput),
            ...activeExtensions.rawExtensions,
            ...list,
          ],
          {
            schema: activeKit.schemaConfig,
            surfaces: activeKit.surfaces.defaults,
          }
        ),
        list.filter((item): item is AnyPlugin => !isExtension(item))
      );
    },
    get can() {
      return getEditorCan();
    },
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed || destroying) return;
      destroying = true;
      coordinator.detach?.();
      coordinator.detach = undefined;
      coordinator.binding = null;
      pluginRuntime.cleanupAll();
      destroyed = true;
      clearReadCache();
      lastCommitRef = null;
      for (const s of [
        listeners,
        changeListeners.nodeChange,
        changeListeners.textChange,
        viewStateListeners,
      ]) {
        s.clear();
      }
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort,
    getSession,
    id: editorKeyId,
    install: (...plugins: any[]) => {
      const legacyItems: AnyPlugin[] = [];
      const extItems: Extension[] = [];
      const collect = (item: unknown, d: number) => {
        if (isExtensionNode(item)) extItems.push(item);
        else if (Array.isArray(item)) {
          if (d > 0) for (const s of item) collect(s, d - 1);
          else if (isExtension(item)) extItems.push(item);
        } else legacyItems.push(...flattenPlugins(item, 0));
      };
      collect(plugins, 3);
      if (legacyItems.length || extItems.length) {
        editor.attach([...legacyItems, ...extItems]);
      }
      const installed = legacyItems.map((p) => {
        const k = isConfiguredPlugin(p) ? p.handle.key : p.key;
        return [k, activeKit.pluginsByKey.get(k)] as const;
      });
      let disposed = false;
      return () => {
        if (disposed || isDestroyed()) return;
        if (inCommitLock) fail('install() disposer in tx');
        disposed = true;
        const rem = extItems.length
          ? activeExtensions.rawExtensions.slice()
          : [];
        let removedExts = false;
        for (const ext of extItems) {
          const idx = rem.lastIndexOf(ext);
          if (idx !== -1) {
            rem.splice(idx, 1);
            removedExts = true;
          }
        }
        if (removedExts) {
          activeExtensions =
            findExtensionCompiler(rem)?.(rem) ?? EMPTY_COMPILED_EXTENSIONS;
        }
        let reconfigured = false;
        for (const [k, entry] of installed) {
          if (entry && activeKit.pluginsByKey.get(k) === entry) {
            reconfigurePlugins(k, []);
            reconfigured = true;
          }
        }
        if (removedExts && !reconfigured) commitExtensions(activeExtensions);
      };
    },
    key: editorKey,
    get kit() {
      return activeKit;
    },
    lastCommit: () => lastCommitRef,
    plugin: (h) => pluginRuntime.getPluginInstance(h),
    get read() {
      return read;
    },
    root: (name = 'main') =>
      requireSurfaces().createRootScope(
        { api: getEditorApi(), read, tx },
        name
      ),
    subscribe,
    subscribeCommit: (listener, opts) => {
      const unsubscribe = subscribe((commit) => listener(commit));
      if (
        opts &&
        lastCommitRef &&
        lastCommitRef.version > opts.catchUpFromVersion
      ) {
        try {
          listener(lastCommitRef);
        } catch (error) {
          unsubscribe();
          throw error;
        }
      }
      return unsubscribe;
    },
    swapSession: (nextArg) => {
      if (destroyed) return session;
      if (inCommitLock) fail('editor.swapSession() in tx');
      if (!isDocumentSession(nextArg)) fail('Invalid DocumentSession');
      const next = nextArg;
      if (next.destroyed) fail(`Destroyed session "${next.id}"`);
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        fail(`Session "${next.id}" already attached`);
      }
      const prev = session;
      const prevDomHost = prev.getPort(DOMHostPort);
      const switchSession = (from: InternalSession, to: InternalSession) => {
        if (prevDomHost) {
          from.unregisterPort(DOMHostPort, prevDomHost);
          to.replacePort(DOMHostPort, prevDomHost);
        }
        session = to;
        clearReadCache();
      };
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      next.resume(activeKit.capabilities, sessionHost);
      pluginRuntime.onSessionSwapped(
        () => switchSession(prev, next),
        () => {
          switchSession(next, prev);
          bestEffort(() => {
            if (!next.detached && !next.destroyed) next.detach();
          });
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
    get update() {
      return getEditorUpdate();
    },
    use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
      handle: THandle
    ) => handle.of(editor) as ReturnType<THandle['of']>,
    userId: resolvedUserId,
  };

  Object.defineProperties(editorBase, {
    update: { enumerable: false },
    userId: { configurable: false, writable: false },
  });
  const editor: Editor = attachSurfaceReaderProps(
    editorBase,
    surface,
    () => read,
    () => session,
    () => activeExtensions.getFacet,
    (next) => {
      if (isDestroyed()) return;
      if (inCommitLock) fail('setExtensions() in tx');
      commitExtensions(next);
    },
    true
  );

  const coordinator: CoordinatorState = {
    invalidate: () => {
      if (!isDestroyed() && !inCommitLock) sessionHost.invalidateRead?.();
    },
  };
  HISTORY_COORDINATORS.set(editor, coordinator);
  EDITOR_PLUGIN_RUNTIMES.set(editor, pluginRuntime);

  const controls: EditorInternalControls = {
    ...sharedBase,
    activeEffectCount: () =>
      activeTxRunner ? (activeTxRunner.emittedEffects?.length ?? 0) : undefined,
    admissionChecks,
    admitStandaloneChange,
    getActiveTransaction: getActiveTx,
    getExtensions: () => activeExtensions,
    getRawSession: getSession,
    getStoredMarks: () =>
      activeTxRunner ? activeTxRunner.curStoredMarks : session.storedMarks,
    getViewFlags: () => ({ ...viewFlags }),
    isDestroyed: () => destroying || isDestroyed(),
    isDryRun,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    notifyViewState,
    projectRawReadView: (skipCapIds) =>
      isDestroyed()
        ? DESTROYED_READ_VIEW
        : projectReadView(session.valueRef, skipCapIds),
    queuedCommits: () => pendingDeliveries.map((d) => d.commit),
    runReadOnlyGuarded: <T>(fn: () => T): T => {
      readOnlyGuardDepth += 1;
      try {
        return fn();
      } finally {
        readOnlyGuardDepth -= 1;
      }
    },
    runReadTransaction: <T>(source: Editor, fn: (tx: Transaction) => T): T => {
      const { runner, userTx } = createPreparedTx(
        session,
        session.createStagedTracker(),
        new Map(session.stateFields),
        undefined,
        source
      );
      return withDryRun(runner, userTx, () =>
        withActiveUpdateTx(userTx, () => assertSyncTx(fn(userTx)))
      );
    },
    runWithAdmissionCheck: withScope(scopedAdmissionChecks),
    runWithTxProjector: withScope(txProjectorStack),
    setViewFlags: (patch) => {
      let changed = false;
      for (const [k, raw] of Object.entries(patch)) {
        if (!(k in viewFlags) || (k === 'focused' && raw === undefined)) {
          continue;
        }
        const next =
          k === 'root' ? normalizeMappedRoot(raw as string | undefined) : raw;
        const cur = viewFlags[k as keyof typeof viewFlags];
        if (
          k === 'readOnly' || k === 'viewing'
            ? Boolean(cur) !== Boolean(next)
            : cur !== next
        ) {
          changed = true;
        }
        (viewFlags as Record<string, unknown>)[k] = next;
      }
      if (!changed) return;
      if (!isDestroyed() && !session.detached && !inCommitLock) {
        sessionHost.invalidateRead?.();
      } else notifyViewState();
    },
    subscribeChange: (event, listener) =>
      makeSub(changeListeners[event])(listener),
    subscribeViewState: makeSub(viewStateListeners),
  };
  EDITOR_INTERNALS.set(editor, controls);

  const applyKitChange = (
    nextKit: CompiledKit,
    plugins: readonly AnyPlugin[],
    removedKeys?: ReadonlySet<string>,
    extraAffected?: Iterable<string>
  ) => {
    const prevKit = activeKit;
    const prevExtensions = activeExtensions;
    const prevOverrides = new Map(optionOverrides);
    const prevCapIds = new Set(session.capabilityInstances.keys());
    const removedEntries = removedKeys
      ? prevKit.pluginsOrdered.filter((e) => {
          const next = nextKit.pluginsByKey.get(e.key);
          return (
            !next ||
            getPluginLineage(next.handle) !== getPluginLineage(e.handle)
          );
        })
      : [];
    const nextCapIds =
      removedKeys && new Set(nextKit.capabilities.map((c) => c.id));
    const removedCapIds = new Set<symbol>(
      nextCapIds ? [...prevCapIds].filter((id) => !nextCapIds.has(id)) : []
    );
    const reconfiguredCapIds = new Set<symbol>();
    const replacedReconfiguredIds = new Set<symbol>();
    try {
      if (removedKeys) for (const k of removedKeys) optionOverrides.delete(k);
      for (const lp of plugins) {
        if (!isConfiguredPlugin(lp)) continue;
        const { handle } = lp;
        mergeOptionOverride(handle.key, lp.options);
        const { capabilities: caps } = handle.spec;
        if (!caps) continue;
        const list = isFn(caps)
          ? caps({
              ...(handle.defaultOptions as Record<string, unknown>),
              ...optionOverrides.get(handle.key),
            })
          : caps;
        for (const c of list) reconfiguredCapIds.add(c.id);
      }
      for (const old of removedEntries) pluginRuntime.deactivate(old.handle);
      for (const capId of removedCapIds) session.removeCapability(capId);
      activeKit = nextKit;
      activeExtensions = nextKit.extensions;
      refreshSurfaces(prevKit);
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
      activeExtensions = prevExtensions;
      refreshSurfaces(nextKit);
      optionOverrides.clear();
      for (const [k, v] of prevOverrides) optionOverrides.set(k, v);
      clearReadCache();
      for (const capId of [...session.capabilityInstances.keys()]) {
        if (!prevCapIds.has(capId)) session.removeCapability(capId);
      }
      const restoreCaps = prevKit.capabilities.filter(
        (c) => removedCapIds.has(c.id) || replacedReconfiguredIds.has(c.id)
      );
      if (restoreCaps.length) {
        bestEffort(() =>
          session.mountCapabilities(restoreCaps, sessionHost, true)
        );
      }
      if (removedKeys) {
        bestEffort(() => pluginRuntime.activateKitLifecyclePlugins(prevKit));
      }
      throw error;
    }
    const affected = new Set<string>(extraAffected);
    for (const [t, fn] of activeKit.domElementSpecs) {
      if (prevKit.domElementSpecs.get(t) !== fn) affected.add(t);
    }
    for (const [t, entry] of activeKit.renderStaticByType) {
      if (prevKit.renderStaticByType.get(t)?.render !== entry.render) {
        affected.add(t);
      }
    }
    for (const e of [...activeKit.pluginsOrdered, ...removedEntries]) {
      if (
        removedEntries.includes(e) ||
        prevKit.pluginsByKey.get(e.key)?.handle !== e.handle
      ) {
        affected.add(e.handle.spec.node?.type ?? e.key);
      }
    }
    const commit = makeCommit(removedKeys ? 'kit:reconfigure' : 'kit:attach', {
      kitChanged: {
        affectedNodeTypes: [...affected],
        ...(arrChanged(activeKit.domLeafSpecs, prevKit.domLeafSpecs) ||
        arrChanged(activeKit.injects, prevKit.injects)
          ? { hasNewLeafSpecs: true }
          : {}),
      },
    });
    if (removedKeys) lastCommitRef = commit;
    deliverCommit(session, commit, true);
    return commit;
  };

  const reconfigurePlugins = (
    slotOrPlugin: unknown,
    next?: unknown,
    admit?: () => void
  ): Commit | undefined => {
    if (!isSessionOwned(session) || next === undefined) return undefined;
    if (inCommitLock && !admit) fail('editor.reconfigure() in tx');
    if (!admitStandaloneChange({ origin: 'kit:reconfigure', save: false })) {
      abortCapabilities(session);
      return undefined;
    }
    admit?.();
    const surfaces = requireSurfaces();
    return surfaces.reconfigurePlugins(
      {
        activeKit,
        createCompartment: surfaces.createCompartment,
        editor,
        explicitSchemaConfig,
        extensions: activeExtensions.rawExtensions,
        pluginInput,
        prepareKitChange: () => applyKitChange,
        session,
      },
      slotOrPlugin,
      next
    );
  };

  liveEditorRef = editor;
  refreshSurfaces();
  RECONFIGURE_PLUGINS.set(editor, reconfigurePlugins);
  pluginRuntime.activateKitLifecyclePlugins(activeKit);
  return editor;
}

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export const withEditorReadOnlyGuard = <T>(editor: Editor, fn: () => T): T =>
  getInternals(editor)?.runReadOnlyGuarded(fn) ?? fn();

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
export const setEditorReadOnly = (editor: Editor, readOnly: boolean): void =>
  setEditorViewState(editor, { readOnly });

/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export const setEditorViewing = (editor: Editor, viewing: boolean): void =>
  setEditorViewState(editor, { viewing });

/** Reads an editor or editor view's explicit read-only state if set. */
export const getEditorReadOnlyState = (editor: Editor): boolean | undefined =>
  getInternals(editor)?.getViewFlags().readOnly;

/** Reads an editor or editor view's explicit viewing state if set. */
export const getEditorViewingState = (editor: Editor): boolean | undefined =>
  getInternals(editor)?.getViewFlags().viewing;

/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export const subscribeEditorViewState = (
  editor: Editor,
  listener: () => void
): (() => void) => getInternals(editor)?.subscribeViewState(listener) ?? noop;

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
export const isEditorDryRun = (editor: Editor): boolean =>
  getInternals(editor)?.isDryRun() ?? false;

/** Binds a `HistoryCoordinator` to `editor` so `editor.api.history` and `useEditorHistory()` mirror coordinator state. */
export function bindHistoryCoordinator(
  editor: Editor,
  binding: HistoryCoordinatorBinding | null
): () => void {
  const state = HISTORY_COORDINATORS.get(editor);
  if (!state) return noop;
  const setBinding = (next: HistoryCoordinatorBinding | null) => {
    state.detach?.();
    state.binding = next;
    state.detach = next?.subscribe(state.invalidate);
    state.invalidate();
  };
  setBinding(binding);
  return () => {
    if (state.binding === binding) setBinding(null);
  };
}

/** Unified headless editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor<_T = any, _U = any, _V = any>
  extends EditorRuntimeMeta, Reader {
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
  readonly attach: (
    lazyPlugins: ReadonlyArray<AnyPlugin | Extension> | AnyPlugin | Extension
  ) => void;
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
  readonly install: (...plugins: any[]) => any;
  readonly key: EditorKeyHelper;
  readonly kit: CompiledKit;
  readonly lastCommit: () => Commit | null;
  readonly plugin: <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly read: EditorRead;
  readonly root: (name?: string) => RootScope;
  readonly state: EditorState;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly subscribeCommit: (
    listener: (commit: Commit) => void,
    options?: { readonly catchUpFromVersion: number }
  ) => () => void;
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
  return controls
    ? (controls.registerAdmissionCheck?.(check) ??
        makeSub(controls.admissionChecks)(check))
    : noop;
}
