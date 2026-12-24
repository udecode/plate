import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  SURFACE_RUNTIMES,
  type EditorSurfaceRuntime,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  hasActiveReadProjection,
  isMeaningfulDocStep,
  preserveDocProjectedNodeKeys,
  refreshPluginProperties,
  runReadProjectionCaps,
  unwrapParentEditor,
  viewToDocumentValue,
} from './commit-pipeline';
import {
  runNormalizedCommandMiddleware,
  withEditorReadOnlyGuard,
} from './editor';
import {
  createEditorUpdate,
  createMountedApi,
  createRootScope,
} from './editor-api';
import {
  buildEmptyPluginInstance,
  EDITOR_PLUGIN_RUNTIMES,
  type PluginReadMeta,
} from './editor-plugins';
import { createMountedRead } from './editor-read';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
  PluginInstanceAccess,
} from './editor-types';
import {
  type CompiledExtensions,
  SET_EXTENSIONS_SYMBOL,
} from './extension-core';
import { getOrInit, isFunction, isObj, isString } from './plugin-utils';
import {
  type AnyPluginHandle,
  type CompiledKit,
  createStateStore,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  AuthoredPolicyPort,
  DOMHostPort,
  type DOMHostPortApi,
  EditorHtmlApiPort,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import {
  isEditorFocused,
  isEditorViewing,
  runHistoryMeta,
} from './queries/editor';
import { nodeGet, valueGet } from './queries/roots';
import { attachSurfaceReaderProps, readStateOf } from './reader';
import {
  VIEW_LENS_ERROR_FACTORIES,
  wrapRootScopedTransaction,
} from './scope-root';
import {
  clampSelectionForDoc,
  projectSelectionForLens,
} from './scope-selection';
import { resolveSelectionRoot } from './selection-root';
import type {
  AnchorHandle,
  DocumentSession,
  InternalSession,
  RangeAnchorHandle,
} from './session';
import { isPlainRecord, normalizeRoot } from './step-validate';
import { wrapSurfaceTransaction } from './tx';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  ReadView,
  Selection,
} from './types';
import {
  VIEW_AUTHORED_CONTROLLERS,
  type ViewAuthoredState,
} from './view-authored-state';
import {
  aliasViewCaret,
  unregisterMountedView,
  withViewCaretActor,
} from './view-carets';
import { setEditorViewComposing } from './view-composition';
import {
  EDITOR_VIEW_PROXY_TARGET,
  reviveEditorView,
  unwrapViewProxyTarget,
  VIEW_LOCAL_PORTS,
  VIEW_REVIVERS,
} from './view-local-ports';

export { rootEditor, wrapRootScopedTransaction } from './scope-root';
export {
  getEditorViewAuthored,
  isEditorViewProposeOnly,
  type ViewAuthoredState,
} from './view-authored-state';
export {
  isEditorViewComposing,
  onEditorViewCompositionEnd,
  setEditorViewComposing,
} from './view-composition';
export { reviveEditorView };

type OptRec = Record<string, unknown>;
type ScopeProxyMode = 'guard' | 'refuse' | 'throw';
type HistoryPort = HistoryReplayPortApi & HistoryReplayExtensions;

const LIST_AWARE_HTML_KEY = Symbol.for('platejs.vnext.listAwareHtml');
const NOOP = () => {};
const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle = Object.freeze({
  destroy: NOOP,
  id: 0,
  read: () => null,
});
const EMPTY_ARR: readonly never[] = Object.freeze([]);
const EMPTY_ROOTS_SET: ReadonlySet<string> = Object.freeze(new Set<string>());
const EMPTY_COMMIT_BASE = Object.freeze({
  changed: Object.freeze({
    anchors: () => EMPTY_ARR,
    document: false,
    has: (k: string) => k === 'state' || k === 'snapshot',
    hasAny: (...ks: string[]) =>
      ks.includes('state') || ks.includes('snapshot'),
    nodeKeys: () => EMPTY_ARR as readonly NodeKey[],
    selection: false,
  }),
  changes: Object.freeze({
    createRoots: EMPTY_ROOTS_SET,
    deleteRoots: EMPTY_ROOTS_SET,
    empty: true,
    iterChangedRanges: NOOP,
    steps: EMPTY_STEPS,
    toJSON: () =>
      Object.freeze({ empty: true, steps: EMPTY_STEPS, version: 4 }),
  }),
  dirtyStateKeys: EMPTY_ARR,
  docChanged: false,
  effects: EMPTY_ARR,
  meta: Object.freeze({ origin: 'read:invalidate', save: false }),
  selectionChanged: false,
  steps: EMPTY_STEPS,
  tags: EMPTY_ARR,
});

const AUTHORED_PASS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    /*#__PURE__*/
    'project reviewOf subscribeRefusals withViewAuthored'.split(' ')
  );
const THROW_UPDATE_NS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    /*#__PURE__*/
    'blocks inline marks nodes slice text value'.split(' ')
  );
const LAST_EXPLICIT_VIEW_AUTHORED = new WeakMap<
  Editor,
  Map<string, ViewAuthoredState>
>();

const isRec = (v: unknown): v is OptRec => isObj(v) && !Array.isArray(v);
const toReadView = (
  doc: DocumentValue,
  selection: Selection | null,
  storedMarks: Readonly<OptRec> | null
): ReadView => ({
  children: doc.children,
  meta: doc.meta ?? EMPTY_META,
  records: doc.records ?? EMPTY_RECORDS,
  roots: doc.roots ?? EMPTY_ROOTS,
  selection,
  storedMarks,
});

const extractPluginKey = (handle: unknown): string =>
  isString(handle)
    ? handle
    : isRec(handle)
      ? isString(handle.key)
        ? handle.key
        : isRec(handle.handle) && isString(handle.handle.key)
          ? handle.handle.key
          : ''
      : '';

const guardPortProxy = <T extends object>(
  raw: T,
  overrides: Record<PropertyKey, unknown>,
  fallback?: (
    prop: PropertyKey,
    fn: (...a: unknown[]) => unknown,
    obj: T
  ) => unknown
): T =>
  new Proxy(raw, {
    get(obj, prop) {
      if (Object.hasOwn(overrides, prop)) return overrides[prop];
      const val = Reflect.get(obj, prop, obj);
      return isFunction(val) && fallback
        ? fallback(prop, val as (...a: unknown[]) => unknown, obj)
        : val;
    },
  });

export function aliasEditorViewAuthored(proxy: object, baseView: object): void {
  const ctrl = VIEW_AUTHORED_CONTROLLERS.get(baseView);
  if (ctrl) VIEW_AUTHORED_CONTROLLERS.set(proxy, ctrl);
  const proxyEd = proxy as Editor;
  const baseEd = baseView as Editor;
  EDITOR_VIEW_PROXY_TARGET.set(proxyEd, baseEd);
  aliasViewCaret(proxyEd, baseEd);
  const internals = EDITOR_INTERNALS.get(baseEd);
  if (internals) EDITOR_INTERNALS.set(proxyEd, internals);
  const baseSurface = SURFACE_RUNTIMES.get(baseEd);
  if (baseSurface) SURFACE_RUNTIMES.set(proxyEd, baseSurface);
  const pluginRt =
    EDITOR_PLUGIN_RUNTIMES.get(baseEd) ??
    (internals?.parentEditor
      ? EDITOR_PLUGIN_RUNTIMES.get(internals.parentEditor)
      : undefined);
  if (pluginRt) EDITOR_PLUGIN_RUNTIMES.set(proxyEd, pluginRt);
}

function parseInitialViewAuthored(scope: CoreEditorViewScope) {
  const opts = scope.rawOptions;
  const raw = opts?.authored as Readonly<OptRec> | undefined;
  const proposeOnly = Boolean(
    opts?.writePolicy === 'propose-only' ||
    opts?.proposeOnly ||
    raw?.proposeOnly ||
    raw?.mode === 'propose-only'
  );
  const mode = scope.projectionMode ?? raw?.preview;
  if (mode === 'accepted' || mode === 'proposed') {
    return {
      initial: { preview: mode } as ViewAuthoredState,
      key: `preview:${mode}`,
      proposeOnly,
    };
  }
  const intent =
    proposeOnly || raw?.intent === 'propose' || raw?.intent === 'suggest'
      ? ('propose' as const)
      : raw?.intent === 'edit'
        ? ('edit' as const)
        : undefined;
  return {
    initial: intent ? ({ intent } as ViewAuthoredState) : undefined,
    key: intent
      ? proposeOnly
        ? 'intent:propose-only'
        : `intent:${intent}`
      : 'none',
    proposeOnly,
  };
}

const throwReadOnlyViewWrite = (): never => {
  throw new Error('Cannot update a read-only editor view.');
};

function createScopedProxy(
  rootEditor: Editor,
  isBlocked: () => boolean,
  runInWriteGate: <T>(fn: () => T) => T
) {
  const caches: Record<ScopeProxyMode, WeakMap<object, object>> = {
    guard: new WeakMap(),
    refuse: new WeakMap(),
    throw: new WeakMap(),
  };
  const invoke = (
    mode: ScopeProxyMode,
    fn: (...a: unknown[]) => unknown,
    thisArg: unknown,
    args: unknown[]
  ) =>
    isBlocked()
      ? mode === 'throw'
        ? throwReadOnlyViewWrite()
        : mode === 'refuse'
          ? false
          : withEditorReadOnlyGuard(rootEditor, () => fn.apply(thisArg, args))
      : runInWriteGate(() => fn.apply(thisArg, args));

  const wrapVal = (
    mode: ScopeProxyMode,
    val: unknown,
    owner: object
  ): unknown =>
    isFunction(val)
      ? (...args: unknown[]) =>
          invoke(mode, val as (...a: unknown[]) => unknown, owner, args)
      : val && (mode === 'guard' ? typeof val === 'object' : isPlainRecord(val))
        ? wrapObj(mode, val)
        : val;

  const wrapObj = <T extends object>(mode: ScopeProxyMode, target: T): T => {
    const cache = caches[mode];
    const hit = cache.get(target);
    if (hit) return hit as T;
    if (mode === 'guard' && !Array.isArray(target) && Object.isFrozen(target)) {
      const guarded = Object.create(Object.getPrototypeOf(target)) as T;
      for (const key of Reflect.ownKeys(target)) {
        Object.defineProperty(guarded, key, {
          enumerable: Object.prototype.propertyIsEnumerable.call(target, key),
          get: () => wrapVal(mode, Reflect.get(target, key), target),
        });
      }
      cache.set(target, guarded);
      return Object.freeze(guarded);
    }
    const proxy = new Proxy(target, {
      ...(mode !== 'guard'
        ? {
            apply: (fn, thisArg, args) =>
              invoke(mode, fn as (...a: unknown[]) => unknown, thisArg, args),
          }
        : {}),
      get: (obj, prop) => wrapVal(mode, Reflect.get(obj, prop, obj), obj),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        return !desc || !desc.configurable || desc.get || desc.set
          ? desc
          : { ...desc, value: wrapVal(mode, desc.value, obj) };
      },
    });
    cache.set(target, proxy);
    return proxy;
  };
  return { wrapObj, wrapVal };
}

function wrapHistoryPort(
  raw: HistoryPort,
  view: Editor,
  ctx: {
    readonly getActiveProjectionMode: () => 'accepted' | 'proposed' | undefined;
    readonly hasActiveProjection: () => boolean;
    readonly isBlocked: () => boolean;
    readonly isDead: () => boolean;
    readonly runInWriteGate: <T>(fn: () => T) => T;
    readonly trackCleanup: (unsub: () => void) => () => void;
  }
): HistoryPort {
  const { isBlocked, isDead, runInWriteGate, hasActiveProjection } = ctx;
  const blockAdmin = () => isBlocked() || hasActiveProjection();
  const admin =
    <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
    (...args: A): R =>
      blockAdmin() || !fn ? fb : runInWriteGate(() => fn.apply(raw, args));
  const allowed = (dir: 'redo' | 'undo', opts?: Readonly<OptRec>) =>
    !isBlocked() && (raw.allowsReplay?.(view, dir, opts) ?? true);
  const blocked = { reason: 'read-only', status: 'blocked' } as const;
  const replay = (dir: 'redo' | 'undo', opts?: Readonly<OptRec>) => {
    const access = allowed(dir, opts);
    if (access === 'unavailable') {
      return { settled: Promise.resolve(blocked), status: 'pending' } as const;
    }
    const run = dir === 'undo' ? raw.undoResult : raw.redoResult;
    return access && run ? runInWriteGate(() => run(opts)) : blocked;
  };
  const { restore, subscribe, toJSON } = raw;
  return guardPortProxy(raw, {
    canRedo: (opts?: Readonly<OptRec>) =>
      allowed('redo', opts) === true && raw.canRedo(opts),
    canUndo: (opts?: Readonly<OptRec>) =>
      allowed('undo', opts) === true && raw.canUndo(opts),
    clear: admin(raw.clear, undefined),
    record: (effect: unknown, value: unknown, opts?: Readonly<OptRec>) =>
      isBlocked() || Boolean(ctx.getActiveProjectionMode())
        ? ({ reason: 'readOnly', status: 'blocked' } as const)
        : (runInWriteGate(() => raw.record?.(effect, value, opts)) ??
          ({ reason: 'unavailable', status: 'blocked' } as const)),
    recordEffect: admin(raw.recordEffect, undefined),
    redo: (opts?: Readonly<OptRec>) =>
      allowed('redo', opts) === true && runInWriteGate(() => raw.redo(opts)),
    redoResult:
      raw.redoResult && ((opts?: Readonly<OptRec>) => replay('redo', opts)),
    register: admin(
      raw.register as ((...a: unknown[]) => () => void) | undefined,
      NOOP
    ),
    ...(restore ? { restore: admin(restore, false) } : {}),
    ...(subscribe
      ? {
          subscribe: (listener: () => void) =>
            isDead()
              ? NOOP
              : ctx.trackCleanup(
                  subscribe(() => {
                    if (!isDead()) listener();
                  })
                ),
        }
      : {}),
    ...(toJSON
      ? {
          toJSON: () =>
            hasActiveProjection()
              ? { redos: [], schema: {}, undos: [], version: 9 }
              : toJSON(),
        }
      : {}),
    undo: (opts?: Readonly<OptRec>) =>
      allowed('undo', opts) === true && runInWriteGate(() => raw.undo(opts)),
    undoResult:
      raw.undoResult && ((opts?: Readonly<OptRec>) => replay('undo', opts)),
  });
}

/** Creates a scoped Editor view backed by the parent editor's core runtime and unified EDITOR_INTERNALS. */
export function createCoreEditorView(
  parentEditor: Editor,
  scope: CoreEditorViewScope
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: OptRec;
} {
  const unwrappedParent = unwrapViewProxyTarget(parentEditor);
  const parentControls =
    EDITOR_INTERNALS.get(parentEditor) ?? EDITOR_INTERNALS.get(unwrappedParent);
  const rootEditor = unwrapViewProxyTarget(
    unwrapParentEditor(parentControls?.parentEditor ?? unwrappedParent)
  );
  const rootControls = EDITOR_INTERNALS.get(rootEditor) ?? parentControls;
  const parentPluginRuntime =
    EDITOR_PLUGIN_RUNTIMES.get(rootEditor) ??
    EDITOR_PLUGIN_RUNTIMES.get(unwrappedParent) ??
    EDITOR_PLUGIN_RUNTIMES.get(parentEditor);
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentControls?.getViewScopeChain?.() ?? []),
    scope,
  ];
  const getRawSession = () => rootControls?.getRawSession();

  let destroyed = false;
  let retired = false;
  let localReadOnly = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  let explicitScopedUserId: string | undefined;
  let inheritedProposeOnlyRoot: string | undefined;
  let rawStaticDocument: DocumentValue | undefined;
  let staticProjectAuthored: CoreEditorViewScope['projectAuthored'];

  for (let i = 0; i < scopeChain.length; i += 1) {
    const s = scopeChain[i];
    const isLast = i === scopeChain.length - 1;
    if (isString(s.root) && s.root) scopedRoot = normalizeRoot(s.root);
    else if (isLast) scopedRoot = inheritedProposeOnlyRoot;
    if (!isLast && parseInitialViewAuthored(s).proposeOnly && scopedRoot) {
      inheritedProposeOnlyRoot = scopedRoot;
    }
    if (isString(s.userId) && s.userId) explicitScopedUserId = s.userId;
    if (s.projectAuthored) staticProjectAuthored = s.projectAuthored;
    const cand = s.rawOptions?.document;
    if (isRec(cand) && Array.isArray(cand.children)) {
      rawStaticDocument = cand as unknown as DocumentValue;
    }
  }

  const ancestorLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const parsedAuthored = parseInitialViewAuthored(scope);
  const isProposeOnlyView = parsedAuthored.proposeOnly;
  const authoredSlotKey = `${scopedRoot ?? ''}|${parsedAuthored.key}`;
  let localAuthoredView: ViewAuthoredState | undefined =
    (localReadOnly === true && parsedAuthored.initial !== undefined
      ? LAST_EXPLICIT_VIEW_AUTHORED.get(rootEditor)?.get(authoredSlotKey)
      : undefined) ?? parsedAuthored.initial;

  const getActiveAuthoredView = (): ViewAuthoredState | undefined =>
    localAuthoredView ?? VIEW_AUTHORED_CONTROLLERS.get(parentEditor)?.getView();
  const getActiveProjectionMode = (): 'accepted' | 'proposed' | undefined => {
    const active = getActiveAuthoredView();
    if (active !== undefined) return active.preview;
    for (let i = scopeChain.length - 1; i >= 0; i -= 1) {
      const m = scopeChain[i].projectionMode;
      if (m === 'accepted' || m === 'proposed') return m;
    }
    return undefined;
  };
  const isExplicitStoredAuthored = () => {
    const active = getActiveAuthoredView();
    return active?.intent !== undefined && active.preview === undefined;
  };
  const hasActiveProjection = () =>
    Boolean(
      rawStaticDocument ||
      getActiveProjectionMode() ||
      (localReadOnly === true && isExplicitStoredAuthored()) ||
      ancestorLenses.length
    );
  const hasReadProjection = () =>
    hasActiveProjection() || isExplicitStoredAuthored();
  const scopedUserId = explicitScopedUserId ?? parentEditor.userId;

  const viewAdmissionChecks = new Set<EditorAdmissionCheck>();
  const viewCleanups = new Set<() => void>();
  const viewStateListeners = new Set<() => void>();
  const viewCommitListeners = new Set<(commit: Commit) => void>();
  const trackCleanup = (unsub: () => void): (() => void) => {
    const dispose = () => {
      if (viewCleanups.delete(dispose)) unsub();
    };
    viewCleanups.add(dispose);
    return dispose;
  };

  type ViewPluginEntry = {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<OptRec>;
  };
  let cachedPluginKit: CompiledKit | null = null;
  const viewPluginCache = new Map<AnyPluginHandle, ViewPluginEntry>();
  const resolvingViewPlugins = new Map<AnyPluginHandle, ViewPluginEntry>();
  const viewPluginInstanceCache = new Map<string, PluginInstanceAccess<any>>();

  const ensurePluginCache = () => {
    const { kit } = parentEditor;
    if (cachedPluginKit !== kit) {
      viewPluginCache.clear();
      viewPluginInstanceCache.clear();
      cachedPluginKit = kit;
    }
    return kit;
  };

  const lensSkipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    if (lens.capabilityId) lensSkipCapIds.add(lens.capabilityId);
    const caps = lens.plugin?.spec?.capabilities;
    const list = isFunction(caps)
      ? caps(lens.plugin?.defaultOptions ?? {})
      : Array.isArray(caps)
        ? caps
        : [];
    for (const c of list) lensSkipCapIds.add(c.id);
  }
  const withSkip = (base: ReadonlySet<symbol>, id: symbol) =>
    new Set<symbol>([...base, id]);
  const getSkipCapIds = (): ReadonlySet<symbol> =>
    !getActiveProjectionMode() && !isExplicitStoredAuthored()
      ? lensSkipCapIds
      : withSkip(lensSkipCapIds, AUTHORED_CAPABILITY_ID);

  const parentDead = () =>
    Boolean(
      parentControls?.isDestroyed() ||
      rootControls?.isDestroyed() ||
      getRawSession()?.destroyed
    );
  const isDead = () => destroyed || parentDead();
  const isReadOnly = (includeLens = true, ignoreHost?: unknown): boolean => {
    if (
      destroyed ||
      retired ||
      (includeLens && anyReadOnlyLens) ||
      rawStaticDocument !== undefined ||
      localReadOnly === true ||
      localViewing === true
    ) {
      return true;
    }
    const localHost = includeLens
      ? (VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
          | DOMHostPortApi
          | undefined)
      : undefined;
    if (localHost && localHost !== ignoreHost && localHost.isReadOnly()) {
      return true;
    }
    return parentControls?.isReadOnly
      ? parentControls.isReadOnly(ignoreHost)
      : Boolean(readStateOf(parentEditor).readOnly);
  };
  const isBlocked = (includeLens = true) =>
    isDead() ||
    isReadOnly(includeLens) ||
    Boolean(rootControls?.isReadOnlyGuarded());

  const viewGateCheck: EditorAdmissionCheck = (draft: CommitDraft) => {
    for (const lens of ancestorLenses) {
      const res = lens.checkWrite(draft);
      if (res && !res.allow) {
        if (!rootControls?.isDryRun()) {
          const err = lens.createLensError?.(
            res.reason ?? `Lens "${lens.name}" denied write.`,
            res.reason ?? 'LENS_WRITE_DENIED'
          );
          if (err) throw err;
        }
        return res;
      }
    }
    for (const check of [...viewAdmissionChecks]) {
      const res = check(draft);
      if (
        res === false ||
        (isRec(res) && (!res.allow || (res as { ok?: unknown }).ok === false))
      ) {
        return res;
      }
    }
    return { allow: true };
  };

  let cachedSess: InternalSession | null = null;
  let cachedVer = -1;
  let cachedEpoch = -1;
  let cachedKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<OptRec> | null,
    session: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const { kit } = parentEditor;
    const mode = getActiveProjectionMode();
    const projectAuthoredFn = mode
      ? (staticProjectAuthored ??
        (
          rootEditor.getPort(AuthoredPolicyPort) as
            | {
                readonly project?: (
                  v: DocumentValue,
                  m: 'accepted' | 'proposed'
                ) => DocumentValue;
              }
            | undefined
        )?.project)
      : undefined;
    const skip = getSkipCapIds();
    const combinedSkip = extraSkip?.size
      ? new Set<symbol>([...skip, ...extraSkip])
      : skip;
    const rawView = toReadView(rawValue, rawSelection, rawStoredMarks);
    const deferAuthored =
      !(mode && projectAuthoredFn) &&
      ancestorLenses.length > 0 &&
      !extraSkip?.has(AUTHORED_CAPABILITY_ID) &&
      isFunction(
        session.capabilityInstances.get(AUTHORED_CAPABILITY_ID)?.projectRead
      );
    const baseSkip = deferAuthored
      ? withSkip(combinedSkip, AUTHORED_CAPABILITY_ID)
      : combinedSkip;

    let curView: ReadView;
    if (mode && projectAuthoredFn && !extraSkip?.has(AUTHORED_CAPABILITY_ID)) {
      let { records } = rawValue;
      for (const lens of ancestorLenses) {
        if (!records || !Object.keys(records).length) break;
        ({ records } = lens.projectValue(
          viewToDocumentValue({ ...rawView, records })
        ));
      }
      const authoredDoc = projectAuthoredFn(
        viewToDocumentValue({ ...rawView, records: records ?? EMPTY_RECORDS }),
        mode
      );
      curView = runReadProjectionCaps(
        session,
        toReadView(
          authoredDoc,
          clampSelectionForDoc(rawSelection, authoredDoc, rawValue),
          rawStoredMarks
        ),
        kit.capabilities,
        combinedSkip
      );
    } else if (
      rootControls &&
      rawValue === session.valueRef &&
      rawSelection === session.selection &&
      rawStoredMarks === session.storedMarks
    ) {
      curView = rootControls.projectRawReadView(
        baseSkip.size ? baseSkip : undefined
      );
    } else {
      curView = runReadProjectionCaps(
        session,
        rawView,
        kit.capabilities,
        baseSkip
      );
    }

    for (const lens of ancestorLenses) {
      // Fail-closed: NEVER swallow lens.projectValue errors.
      const lensDoc = lens.projectValue(viewToDocumentValue(curView));
      curView = toReadView(
        lensDoc,
        projectSelectionForLens(
          curView.selection,
          curView,
          lensDoc,
          session,
          lens.blockParent?.(curView.children)
        ),
        curView.storedMarks
      );
    }
    if (deferAuthored) {
      const inst = session.capabilityInstances.get(AUTHORED_CAPABILITY_ID);
      if (inst?.projectRead) curView = inst.projectRead(curView);
    }
    preserveDocProjectedNodeKeys(rawValue, curView, session.copyNodeKey);
    return curView;
  };

  const runInWriteGate = <T>(fn: () => T): T => {
    const activeAuthored = getActiveAuthoredView();
    const authoredPort =
      activeAuthored || explicitScopedUserId
        ? (rootEditor.getPort(AuthoredPolicyPort) as
            | {
                readonly withAuthor?: <R>(authorId: string, run: () => R) => R;
                readonly withViewAuthored?: <R>(
                  s: ViewAuthoredState,
                  run: () => R
                ) => R;
              }
            | undefined)
        : undefined;
    let run = fn;
    const wrap = (next: (prev: () => T) => () => T) => {
      run = next(run);
    };
    const withAuthor = authoredPort?.withAuthor;
    if (explicitScopedUserId && withAuthor) {
      const uid = explicitScopedUserId;
      wrap((prev) => () => withAuthor(uid, prev));
    }
    const withViewAuthored = authoredPort?.withViewAuthored;
    if (activeAuthored && withViewAuthored) {
      wrap((prev) => () => withViewAuthored(activeAuthored, prev));
    }
    const txWrap = resolveTxWrap();
    if (hasActiveProjection() && rootControls && txWrap) {
      wrap((prev) => () => {
        const errFn = ancestorLenses.find((l) =>
          isFunction(l.createLensError)
        )?.createLensError;
        if (errFn) VIEW_LENS_ERROR_FACTORIES.set(view, errFn);
        return rootControls.runWithTxProjector(
          {
            projectView: (rawDoc, rawSel, rawMarks) =>
              projectDocFromRaw(
                rawDoc,
                rawSel,
                rawMarks,
                rootControls.getRawSession()
              ),
            txEditor: view,
            wrap: txWrap,
          },
          prev
        );
      });
    }
    return (ancestorLenses.length || viewAdmissionChecks.size) && rootControls
      ? rootControls.runWithAdmissionCheck(viewGateCheck, run)
      : run();
  };

  const getProjectedRead = (): ReadView => {
    if (isDead()) return DESTROYED_READ_VIEW;
    const rawSession = getRawSession();
    if (!rawSession || rawSession.destroyed) return DESTROYED_READ_VIEW;
    if (!rawStaticDocument && !hasReadProjection()) {
      return (
        parentControls?.projectRawReadView() ??
        rootControls?.projectRawReadView() ??
        DESTROYED_READ_VIEW
      );
    }
    if (
      cachedReadView &&
      cachedKit === parentEditor.kit &&
      (rawStaticDocument ||
        (cachedSess === rawSession &&
          cachedVer === rawSession.version &&
          cachedEpoch === rawSession.readEpoch))
    ) {
      return cachedReadView;
    }
    cachedSess = rawSession;
    cachedVer = rawSession.version;
    cachedEpoch = rawSession.readEpoch;
    cachedKit = parentEditor.kit;
    cachedReadView = rawStaticDocument
      ? projectDocFromRaw(rawStaticDocument, null, null, rawSession)
      : projectDocFromRaw(
          rawSession.valueRef,
          rawSession.selection,
          rawSession.storedMarks,
          rawSession
        );
    cachedDocValue = viewToDocumentValue(cachedReadView);
    return cachedReadView;
  };

  const sanitizeCommit = (commit: Commit | null): Commit | null => {
    if (!commit || !hasActiveProjection()) return commit;
    const rawSession = getRawSession();
    if (!rawSession) return commit;
    const beforeView = projectDocFromRaw(
      commit.before,
      commit.selectionBefore,
      null,
      rawSession
    );
    const afterView = projectDocFromRaw(
      commit.after,
      commit.selectionAfter,
      rawSession.storedMarks,
      rawSession
    );
    return {
      ...commit,
      after: viewToDocumentValue(afterView),
      before: viewToDocumentValue(beforeView),
      selectionAfter: afterView.selection,
      selectionBefore: beforeView.selection,
      steps: EMPTY_STEPS,
    };
  };

  const resolveTxWrap = () =>
    ancestorLenses.find((l) => l.plugin?.spec?.projectTransaction)?.plugin?.spec
      ?.projectTransaction ??
    scopeChain.find((s) => s.projectTransaction)?.projectTransaction ??
    parentEditor.kit.surfaces.project;

  const hasTxProjection = () =>
    Boolean(hasActiveProjection() && rootControls && resolveTxWrap());

  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    scopedRoot !== undefined && !hasTxProjection()
      ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot, view))
      : !hasTxProjection()
        ? (rawTx) => fn(wrapSurfaceTransaction(rawTx, view))
        : fn;

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isDead()) return null;
    const txFn = wrapTxFn(fn);
    const isForeignProposeOnly =
      isProposeOnlyView &&
      Boolean(
        scopedUserId && rootEditor.userId && scopedUserId !== rootEditor.userId
      );
    const mergedMeta: CommitMeta | undefined = isForeignProposeOnly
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

    const run = (gate?: EditorAdmissionCheck) =>
      withViewCaretActor(view, () =>
        runInWriteGate(() =>
          gate && rootControls
            ? rootControls.runWithAdmissionCheck(gate, () =>
                rootEditor.tx(txFn, mergedMeta)
              )
            : rootEditor.tx(txFn, mergedMeta)
        )
      );

    if (!isBlocked(!anyReadOnlyLens)) {
      if (!isProposeOnlyView || !rootControls) return run();
      return run((draft) =>
        draft.steps.some(
          (step) =>
            step.kind === 'setProps' &&
            (Object.hasOwn(step.next, 'locked') ||
              Object.hasOwn(step.prev, 'locked'))
        )
          ? { allow: false, reason: 'propose-only' }
          : { allow: true }
      );
    }
    if (!rootControls || rootControls.isReadOnlyGuarded()) return null;
    return run((draft) => {
      const m = draft.meta as OptRec;
      return draft.steps.some(isMeaningfulDocStep) ||
        m.__hasStoredMarksChange ||
        m.__hasFieldChanges ||
        (Array.isArray(draft.meta.effects) && draft.meta.effects.length > 0)
        ? { allow: false, reason: 'readOnly' }
        : { allow: true };
    });
  };

  const { wrapObj: wrapScopedObject, wrapVal: wrapScopedValue } =
    createScopedProxy(rootEditor, () => isBlocked(), runInWriteGate);
  const guardIfObj = <T>(v: T): T =>
    isObj(v) ? wrapScopedObject('guard', v) : v;
  const refuseIfObj = <T>(v: T): T =>
    isObj(v) ? wrapScopedObject('refuse', v) : v;

  const wrapViewStateStore = <T extends object>(
    store: StateStore<T>
  ): StateStore<T> => ({
    get: store.get,
    set: ((...args: [any, any?]) => {
      if (!isDead()) (store.set as (...a: [any, any?]) => void)(...args);
    }) as StateStore<T>['set'],
    snapshot: () => store.snapshot(),
    subscribe: (listener) =>
      isDead() ? NOOP : trackCleanup(store.subscribe(listener)),
  });

  const getOrResolveViewPlugin = (key: string, handle: AnyPluginHandle) => {
    const curKit = ensurePluginCache();
    const activeHandle = curKit.pluginsByKey.get(key)?.handle ?? handle;
    const hit =
      viewPluginCache.get(activeHandle) ??
      resolvingViewPlugins.get(activeHandle);
    if (hit || !parentPluginRuntime) return hit;
    try {
      const resolved = parentPluginRuntime.resolvePluginForView(
        view,
        key,
        activeHandle,
        wrapViewStateStore,
        (partial) => resolvingViewPlugins.set(activeHandle, partial)
      );
      viewPluginCache.set(activeHandle, resolved);
      return resolved;
    } finally {
      resolvingViewPlugins.delete(activeHandle);
    }
  };

  const getGuardedPort = <T>(token: PortToken<T>): T | undefined => {
    if (destroyed) return undefined;
    const localPorts = VIEW_LOCAL_PORTS.get(view);
    if (localPorts?.has(token)) return localPorts.get(token) as T;
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      if (isDead()) return undefined;
      const raw = getRawSession()?.getPort(HistoryReplayPort);
      return (raw &&
        wrapHistoryPort(raw, view, {
          getActiveProjectionMode,
          hasActiveProjection,
          isBlocked: () => isBlocked(),
          isDead,
          runInWriteGate,
          trackCleanup,
        })) as unknown as T;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>)) {
      const lockPort = rootEditor.getPort(LockPolicyPort);
      if (!lockPort) return undefined;
      return (scopedRoot === undefined
        ? wrapScopedObject('guard', lockPort)
        : ({
            isPathLocked: (path, root, options) =>
              lockPort.isPathLocked(path, root ?? scopedRoot, options),
            isRootLocked: (root) => lockPort.isRootLocked(root ?? scopedRoot),
          } satisfies LockPolicyPortApi)) as unknown as T;
    }
    if (
      token === (DOMHostPort as unknown as PortToken<T>) &&
      scopedRoot === undefined &&
      readStateOf(parentEditor).root !== undefined
    ) {
      return rootEditor.getPort(token);
    }
    const rawPort = parentEditor.getPort(token);
    if (!isObj(rawPort)) return rawPort;
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return guardPortProxy(
        rawPort,
        {
          getMode: () => {
            const av = getActiveAuthoredView();
            return av?.intent === 'propose'
              ? 'suggesting'
              : av?.intent === 'edit'
                ? 'editing'
                : (rawPort.getMode as () => unknown)();
          },
          getViewMode: () => {
            const av = getActiveAuthoredView();
            return av?.preview === 'accepted' || av?.preview === 'proposed'
              ? av.preview
              : av?.intent !== undefined
                ? 'raw'
                : (rawPort.getViewMode as () => unknown)();
          },
        },
        (prop, fn, obj) =>
          AUTHORED_PASS.has(prop)
            ? (...args: unknown[]) => fn.apply(obj, args)
            : (...args: unknown[]) =>
                isBlocked() ? false : runInWriteGate(() => fn.apply(obj, args))
      );
    }
    return wrapScopedObject('guard', rawPort);
  };

  let cachedViewHtml: {
    readonly merged: Record<PropertyKey, unknown>;
    readonly root: object;
    readonly view: object;
  } | null = null;

  const surface: EditorSurfaceRuntime = {
    allowReadOnlyLensTx: anyReadOnlyLens,
    getDocValue: () => {
      if (isDead()) return DESTROYED_DOC_VALUE;
      if (!hasReadProjection()) return readStateOf(parentEditor).doc;
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: () => getGuardedPort(HistoryReplayPort),
    getLastCommit: () =>
      isDead() ? null : sanitizeCommit(rootEditor.lastCommit()),
    getLastRefusal: () => rootControls?.getLastRefusal?.(),
    getProjectedRead,
    getSession: () =>
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    hasReadMiddleware: (name) =>
      parentPluginRuntime?.hasReadMiddleware(name) ?? false,
    isDestroyed: isDead,
    isFocused: () => {
      if (isDead()) return false;
      const localDom = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
        | { readonly isFocused?: () => boolean }
        | undefined;
      return localDom
        ? Boolean(localDom.isFocused?.()) || localFocused
        : localFocused || isEditorFocused(parentEditor);
    },
    isProjected: () =>
      hasReadProjection() ||
      Boolean(scopedRoot) ||
      hasActiveReadProjection(parentEditor.kit, parentEditor.getPort),
    isReadOnly: () => isReadOnly(),
    isViewing: () => localViewing ?? isEditorViewing(parentEditor),
    isWriteBlocked: () => isBlocked(),
    resolveInstalledPluginApi: (keys: readonly string[]) => {
      for (const key of keys) {
        const entry = parentEditor.kit.pluginsByKey.get(key);
        const api =
          entry && getOrResolveViewPlugin(key, entry.handle)?.access.api;
        if (!isObj(api)) continue;
        if (key === 'html') {
          const rootHtml = rootEditor.getPort(EditorHtmlApiPort) as
            | Record<PropertyKey, unknown>
            | undefined;
          if (rootHtml?.[LIST_AWARE_HTML_KEY]) {
            if (
              cachedViewHtml?.root !== rootHtml ||
              cachedViewHtml.view !== api
            ) {
              cachedViewHtml = {
                merged: {
                  ...rootHtml,
                  [LIST_AWARE_HTML_KEY]: true,
                  ...(isFunction(api.serialize)
                    ? { serialize: api.serialize }
                    : {}),
                },
                root: rootHtml,
                view: api,
              };
            }
            return wrapScopedObject('guard', cachedViewHtml.merged);
          }
        }
        return wrapScopedObject('guard', api);
      }
      return undefined;
    },
    rootName: () => scopedRoot,
    runWithCommandMiddleware: (cmdName, input, baseFn) =>
      parentPluginRuntime
        ? runNormalizedCommandMiddleware(
            parentPluginRuntime.runWithCommandMiddleware,
            cmdName,
            input,
            baseFn,
            view
          )
        : baseFn(input),
    runWithReadMiddleware: (name, input, baseFn) =>
      parentPluginRuntime
        ? parentPluginRuntime.runWithReadMiddleware(name, input, baseFn, view)
        : baseFn(input),
    scopedRoot,
    setFocused: (focused: boolean) => {
      localFocused = focused;
    },
    tx: scopedTx,
    withoutMerging: (fn: () => void) =>
      runHistoryMeta(parentEditor, { merge: false }, fn),
    withoutSaving: (fn: () => void) =>
      runHistoryMeta(parentEditor, { save: false }, fn),
  };

  let surfaceKit = parentEditor.kit;
  const surfaces = surfaceKit.surfaces.editor;
  const scopedRead = (surfaces?.createEditorRead ?? createMountedRead)(
    surface,
    scopedRoot ?? 'main'
  );
  const rawScopedUpdate = createEditorUpdate(surface, scopedRead);
  const scopedUpdate = new Proxy(rawScopedUpdate, {
    apply(target, thisArg, args) {
      if (isBlocked(false) && args.some(isFunction)) throwReadOnlyViewWrite();
      try {
        return Reflect.apply(target, thisArg, args);
      } catch (error) {
        if (
          error instanceof Error &&
          error.name === 'EditorRefusalError' &&
          'refusal' in error
        ) {
          return undefined;
        }
        throw error;
      }
    },
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (prop === 'command') return wrapScopedObject('throw', target.command);
      return THROW_UPDATE_NS.has(prop) && isObj(val)
        ? wrapScopedObject('throw', val)
        : val;
    },
  });
  const scopedApi = (surfaces?.createEditorApi ?? createMountedApi)(
    surface,
    scopedRead
  );
  const bindSurfaces = (kit: CompiledKit) => {
    refreshPluginProperties(scopedRead, kit);
    refreshPluginProperties(rawScopedUpdate, kit);
    refreshPluginProperties(scopedApi, kit);
    surfaceKit = kit;
  };
  bindSurfaces(surfaceKit);
  const currentSurface = <T>(target: T): T => {
    if (surfaceKit !== parentEditor.kit) bindSurfaces(parentEditor.kit);
    return target;
  };
  let publicApi = scopedApi;
  let publicUpdate = scopedUpdate;

  const viewCustomApiOverrides = new Map<string, unknown>();
  const baseApiKeys = new Set(Object.keys(scopedApi));
  for (const [k, desc] of Object.entries(
    Object.getOwnPropertyDescriptors(parentEditor.api)
  )) {
    if (baseApiKeys.has(k)) continue;
    Object.defineProperty(scopedApi, k, {
      configurable: true,
      enumerable: desc.enumerable ?? true,
      get: () =>
        viewCustomApiOverrides.has(k)
          ? viewCustomApiOverrides.get(k)
          : wrapScopedValue(
              'guard',
              Reflect.get(parentEditor.api, k, parentEditor.api),
              parentEditor.api
            ),
      set: (val: unknown) => {
        if (!isBlocked()) viewCustomApiOverrides.set(k, val);
      },
    });
  }

  const retireView = (): void => {
    if (retired) return;
    retired = true;
    setEditorViewComposing(view, false);
    VIEW_LOCAL_PORTS.delete(view);
    cachedReadView = null;
    cachedDocValue = null;
    for (const fn of [...viewCleanups]) {
      try {
        fn();
      } catch {
        /* isolate view cleanup errors */
      }
    }
    for (const c of [
      viewCleanups,
      viewAdmissionChecks,
      viewStateListeners,
      viewCommitListeners,
      viewPluginCache,
      viewPluginInstanceCache,
    ]) {
      c.clear();
    }
    unregisterMountedView(view);
  };
  const destroyView = () => {
    retireView();
    destroyed = true;
  };

  const viewSessionFacade: DocumentSession & {
    readonly storedMarks: Readonly<OptRec> | null;
  } = {
    destroy: destroyView,
    detach: destroyView,
    get epoch() {
      return parentEditor.getSession().epoch;
    },
    get id() {
      return `${parentEditor.getSession().id}:view`;
    },
    get storedMarks() {
      return getRawSession()?.storedMarks ?? null;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : valueGet(scopedRead)),
  };

  const subscribeViewCommit = (
    subscribeFn: Editor['subscribe'],
    listener: (commit: Commit) => void
  ): (() => void) => {
    if (retired || parentDead()) return NOOP;
    viewCommitListeners.add(listener);
    const unsub = subscribeFn((commit) => {
      if (isDead()) return;
      const safe = sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    return trackCleanup(() => {
      viewCommitListeners.delete(listener);
      unsub();
    });
  };

  const notifyViewAuthoredChanged = (): void => {
    cachedReadView = null;
    cachedDocValue = null;
    if (isDead()) return;
    for (const l of [...viewStateListeners]) l();
    if (!viewCommitListeners.size) return;
    const curView = getProjectedRead();
    const curDoc = viewToDocumentValue(curView);
    const viewCommit: Commit = {
      ...EMPTY_COMMIT_BASE,
      after: curDoc,
      before: curDoc,
      selectionAfter: curView.selection,
      selectionBefore: curView.selection,
      version: getRawSession()?.version ?? 0,
    };
    for (const l of [...viewCommitListeners]) l(viewCommit);
  };

  const trackAnchor = <T extends AnchorHandle | RangeAnchorHandle>(
    create: () => T
  ): T => {
    if (isDead()) return INERT_ANCHOR as unknown as T;
    const h = create();
    return {
      ...h,
      destroy: trackCleanup(() => h.destroy()),
      read: () => (isDead() ? null : h.read()),
    };
  };

  const viewKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node || destroyed) return parentEditor.key.id;
      const rawSession = getRawSession();
      if (!rawSession) return parentEditor.key.id;
      const target = Array.isArray(node) ? nodeGet(scopedRead, node) : node;
      return target
        ? String(rawSession.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: parentEditor.key.id }
  );

  const viewBase: Omit<Editor, 'state' | '~state'> & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: OptRec;
  } = {
    _resolvePlugin: (key, handle) => {
      const resolved = getOrResolveViewPlugin(key, handle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(key, handle);
      return {
        ...access,
        api: guardIfObj(access.api),
        do: refuseIfObj(access.do),
        state: resolved ? access.state : wrapViewStateStore(access.state),
      };
    },
    get _runtimeContentAttributes() {
      return rootEditor._runtimeContentAttributes;
    },
    get _runtimeDecorators() {
      return rootEditor._runtimeDecorators;
    },
    get _runtimeShortcuts() {
      return rootEditor._runtimeShortcuts;
    },
    anchor: <T = any>(target: any, aOpts?: OptRec) => {
      if (isDead()) return { release: NOOP, resolve: () => null };
      const a = parentEditor.anchor<T>(target, aOpts);
      return {
        ...a,
        release: trackCleanup(() => a.release()),
        resolve: (ed?: any) => (isDead() ? null : a.resolve(ed)),
      };
    },
    get api() {
      return currentSurface(publicApi);
    },
    set api(value: Editor['api']) {
      publicApi = value;
    },
    applySteps: (steps, meta) =>
      isBlocked()
        ? null
        : withViewCaretActor(view, () =>
            runInWriteGate(() => rootEditor.applySteps(steps, meta))
          ),
    attach: (lazyPlugins) => {
      if (!isBlocked() && !hasActiveProjection()) {
        parentEditor.attach(lazyPlugins);
      }
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isBlocked()
          ? false
          : runInWriteGate(() => rootEditor.can(wrapTxFn(fn))),
      {
        command: (name: unknown, input?: unknown) => {
          if (isBlocked()) return false;
          if (
            isString(name) &&
            parentPluginRuntime?.hasCommandMiddleware(name) &&
            rootControls
          ) {
            return rootControls.runReadOnlyGuarded(() =>
              Boolean(
                parentPluginRuntime.runWithCommandMiddleware(
                  name,
                  input,
                  () => true,
                  view,
                  (fn) =>
                    rootControls.runReadTransaction(view, (tx) => {
                      fn(tx);
                      return true;
                    })
                )
              )
            );
          }
          return runInWriteGate(() => parentEditor.can.command(name, input));
        },
      }
    ),
    createAnchor: (point, root) =>
      trackAnchor(() =>
        rootEditor.createAnchor(point, normalizeRoot(root) ?? scopedRoot)
      ),
    createRangeAnchor: (anchor, focus, root) =>
      trackAnchor(() =>
        rootEditor.createRangeAnchor(
          anchor,
          focus,
          normalizeRoot(root) ?? scopedRoot
        )
      ),
    destroy: destroyView,
    get editor() {
      return ancestorLenses.length ? view : parentEditor;
    },
    getPort: getGuardedPort,
    getSession: () => viewSessionFacade,
    id: parentEditor.id,
    install: (...plugins: any[]) => parentEditor.install(...plugins),
    key: viewKey,
    get kit() {
      return parentEditor.kit;
    },
    lastCommit: () =>
      isDead() ? null : sanitizeCommit(rootEditor.lastCommit()),
    options: scope.rawOptions ?? {},
    plugin: <
      THandle extends {
        readonly handle?: { readonly key: string };
        readonly key?: string;
      },
    >(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      const pluginKey = extractPluginKey(handle);
      const curKit = ensurePluginCache();
      if (!curKit.pluginsByKey.has(pluginKey)) {
        return buildEmptyPluginInstance<THandle>(
          pluginKey,
          wrapViewStateStore(createStateStore<OptRec>({}))
        );
      }
      const rawHandle = (isRec(handle) && handle.handle
        ? handle.handle
        : handle) as unknown as AnyPluginHandle;
      const activeHandle =
        curKit.pluginsByKey.get(pluginKey)?.handle ?? rawHandle;
      const parentPlugin = parentEditor.plugin(handle);
      const resolved = getOrResolveViewPlugin(pluginKey, activeHandle);
      const canCache =
        parentPlugin.installed && !resolvingViewPlugins.has(activeHandle);
      const cached = canCache
        ? viewPluginInstanceCache.get(pluginKey)
        : undefined;
      if (cached) return cached as PluginInstanceAccess<THandle>;
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(pluginKey, rawHandle);
      const meta = resolved?.readMeta;
      const guardedCommands = refuseIfObj(access.do);
      const rawUpdateMethods: OptRec =
        meta?.updateMethods && Object.keys(meta.updateMethods).length
          ? { ...(access.do as OptRec), ...meta.updateMethods }
          : (access.do as OptRec);
      const guardedUpdate = wrapScopedObject('throw', rawUpdateMethods);
      const instance = Object.defineProperties(
        Object.assign(
          Object.defineProperties(
            {},
            Object.getOwnPropertyDescriptors(parentPlugin)
          ),
          access,
          {
            api: guardIfObj(access.api),
            commands: guardedCommands,
            do: guardedCommands,
            read: wrapScopedObject(
              'guard',
              meta?.readProxy ?? {
                list: () => [],
                reviewOf: () => ({ marks: [] }),
                ...(access.api as OptRec),
              }
            ),
            ...(meta
              ? {
                  contributions: meta.contributions,
                  dataTransferFormats: meta.formats,
                  on: meta.on,
                  shortcuts: meta.shortcuts,
                  slots: meta.slots,
                }
              : {}),
            store: access.state,
            update: Object.assign(
              (uOpts?: OptRec) =>
                isRec(uOpts) && parentPluginRuntime
                  ? wrapScopedObject(
                      'throw',
                      parentPluginRuntime.bindUpdateSurface(
                        rawUpdateMethods,
                        uOpts,
                        view
                      )
                    )
                  : guardedUpdate,
              guardedUpdate
            ),
            viewStore:
              resolved?.viewStore ??
              wrapViewStateStore(createStateStore<OptRec>({})),
          }
        ),
        {
          initialState: {
            configurable: true,
            enumerable: true,
            get: () => parentPlugin.initialState,
          },
          schema: {
            configurable: true,
            enumerable: true,
            get: () => parentPlugin.schema,
          },
        }
      ) as unknown as PluginInstanceAccess<THandle>;
      if (canCache) viewPluginInstanceCache.set(pluginKey, instance);
      return instance;
    },
    get read() {
      return currentSurface(scopedRead);
    },
    root: (name) =>
      createRootScope(
        {
          api: currentSurface(scopedApi),
          read: scopedRead,
          scopedRoot,
          tx: scopedTx,
        },
        name
      ),
    subscribe: (listener) =>
      subscribeViewCommit(rootEditor.subscribe, listener),
    subscribeCommit: (listener) =>
      subscribeViewCommit(rootEditor.subscribeCommit, listener),
    swapSession: (next) =>
      isBlocked() || hasActiveProjection()
        ? viewSessionFacade
        : parentEditor.swapSession(next),
    tx: scopedTx,
    get update() {
      return currentSurface(publicUpdate);
    },
    set update(value: Editor['update']) {
      publicUpdate = value;
    },
    use: ((handle: PluginHandle<any, any, any, any, any, any>) =>
      handle.of(view)) as Editor['use'],
    userId: scopedUserId,
  };

  Object.defineProperty(viewBase, 'userId', {
    configurable: false,
    writable: false,
  });
  const getExts = () =>
    rootControls?.getExtensions?.() ?? parentEditor.kit.extensions;
  const view: Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: OptRec;
  } = attachSurfaceReaderProps(
    viewBase,
    surface,
    () => scopedRead,
    getRawSession,
    () => getExts().getFacet,
    (next) => {
      if (isDead()) return;
      if (hasActiveProjection() || isBlocked()) {
        const msg = 'Cannot setExtensions() on a lensed or read-only view.';
        throw (
          ancestorLenses
            .find((l) => isFunction(l.createLensError))
            ?.createLensError?.(msg, 'LENS_RECONFIGURE_FORBIDDEN') ??
          new Error(msg)
        );
      }
      (
        parentEditor as unknown as Record<
          symbol,
          ((ext: CompiledExtensions) => void) | undefined
        >
      )[SET_EXTENSIONS_SYMBOL]?.(next);
    },
    false,
    () => {
      const sel = surface.getProjectedRead().selection;
      return (resolveSelectionRoot(sel) ?? 'main') === (scopedRoot ?? 'main')
        ? sel
        : null;
    }
  );

  VIEW_REVIVERS.set(view, () => {
    if (parentEditor !== view) reviveEditorView(parentEditor);
    if ((!destroyed && !retired) || parentDead()) return false;
    destroyed = false;
    retired = false;
    cachedReadView = null;
    cachedDocValue = null;
    return true;
  });

  SURFACE_RUNTIMES.set(view, surface);
  EDITOR_INTERNALS.set(view, {
    admissionChecks: viewAdmissionChecks,
    getActiveProjectionMode,
    getExtensions: getExts,
    getRawSession: () =>
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: retired || anyReadOnlyLens ? true : localReadOnly,
      root: scopedRoot,
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: isDead,
    isDryRun: () => rootControls?.isDryRun() ?? false,
    isReadOnly: (ignoreHost) => isReadOnly(true, ignoreHost),
    isReadOnlyGuarded: () => Boolean(rootControls?.isReadOnlyGuarded()),
    isView: true,
    notifyViewState: () => {
      for (const l of [...viewStateListeners]) l();
    },
    parentEditor: rootEditor,
    projectRawReadView: (extraSkip) => {
      if (!extraSkip?.size) return getProjectedRead();
      const rawSession = getRawSession();
      return !rawSession || isDead()
        ? DESTROYED_READ_VIEW
        : projectDocFromRaw(
            rawSession.valueRef,
            rawSession.selection,
            rawSession.storedMarks,
            rawSession,
            extraSkip
          );
    },
    registerAdmissionCheck: (check) => {
      if (isBlocked() || hasActiveProjection()) return NOOP;
      viewAdmissionChecks.add(check);
      return trackCleanup(() => viewAdmissionChecks.delete(check));
    },
    retireView,
    runReadOnlyGuarded: (fn) => withEditorReadOnlyGuard(rootEditor, fn),
    runReadTransaction: (source, fn) => {
      if (!rootControls) throw new Error('Cannot read a detached editor view');
      return rootControls.runReadTransaction(source, (tx) =>
        fn(scopedRoot ? wrapRootScopedTransaction(tx, scopedRoot) : tx)
      );
    },
    runWithAdmissionCheck: (check, fn) =>
      rootControls ? rootControls.runWithAdmissionCheck(check, fn) : fn(),
    runWithTxProjector: (projector, fn) =>
      rootControls ? rootControls.runWithTxProjector(projector, fn) : fn(),
    setViewFlags: (patch) => {
      const nextRo =
        'readOnly' in patch
          ? anyReadOnlyLens
            ? true
            : patch.readOnly
          : localReadOnly;
      const nextF = patch.focused ?? localFocused;
      const nextV = 'viewing' in patch ? patch.viewing : localViewing;
      if (
        nextF === localFocused &&
        nextRo === localReadOnly &&
        nextV === localViewing
      ) {
        return;
      }
      localFocused = nextF;
      localReadOnly = nextRo;
      localViewing = nextV;
      notifyViewAuthoredChanged();
    },
    subscribeChange: (event, listener) =>
      subscribeViewCommit(
        (notify) => rootControls?.subscribeChange(event, notify) ?? NOOP,
        listener
      ),
    subscribeViewState: (listener) => {
      if (retired) return NOOP;
      viewStateListeners.add(listener);
      const unsubParent = parentControls?.subscribeViewState(listener);
      return trackCleanup(() => {
        viewStateListeners.delete(listener);
        unsubParent?.();
      });
    },
  });

  VIEW_AUTHORED_CONTROLLERS.set(view, {
    getView: getActiveAuthoredView,
    isProposeOnly: () => isProposeOnlyView,
    setView: (next) => {
      if (isProposeOnlyView && next?.intent !== 'propose') {
        throw new Error('Cannot change authored mode on a propose-only view.');
      }
      const norm: ViewAuthoredState | undefined =
        next === undefined
          ? undefined
          : next.preview !== undefined
            ? { preview: next.preview }
            : { intent: next.intent ?? 'edit' };
      if (
        localAuthoredView === norm ||
        (localAuthoredView &&
          norm &&
          localAuthoredView.intent === norm.intent &&
          localAuthoredView.preview === norm.preview)
      ) {
        return;
      }
      localAuthoredView = norm;
      const init = parsedAuthored.initial;
      if (norm && localReadOnly !== true && init !== undefined) {
        const slots = getOrInit(
          LAST_EXPLICIT_VIEW_AUTHORED,
          rootEditor,
          () => new Map()
        );
        if (norm.intent === init.intent && norm.preview === init.preview) {
          slots.delete(authoredSlotKey);
        } else {
          slots.set(authoredSlotKey, norm);
        }
      }
      notifyViewAuthoredChanged();
    },
  });

  if (!rawStaticDocument) {
    const parentPresentation =
      EDITOR_PRESENTATIONS.get(parentEditor) ??
      EDITOR_PRESENTATIONS.get(unwrappedParent);
    if (parentPresentation) EDITOR_PRESENTATIONS.set(view, parentPresentation);
  }

  return view;
}
