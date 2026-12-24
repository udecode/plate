import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  getSurfaceRuntime,
  hasActiveReadProjection,
  isMeaningfulDocStep,
  preserveDocProjectedNodeKeys,
  type ProjectedTxWrapper,
  runReadProjectionCaps,
  SURFACE_RUNTIMES,
  unwrapParentEditor,
  viewToDocumentValue,
} from './commit-pipeline';
import { withEditorReadOnlyGuard } from './editor';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
} from './editor-types';
import { type CompiledPlugins, SET_PLUGINS_SYMBOL } from './plugin-core';
import {
  asObject,
  asString,
  failErr,
  getOrInit,
  isFunction,
  isObj,
  isString,
} from './plugin-utils';
import {
  AuthoredPolicyPort,
  DOMHostPort,
  type DOMHostPortApi,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
  SyncPolicyPort,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import { createEditorUpdate } from './publish';
import { nodeGet, valueGet } from './queries/roots';
import {
  attachSurfaceReaderProps,
  type EditorView,
  readStateOf,
} from './reader';
import {
  rootEditor as resolveRootEditor,
  VIEW_LENS_ERROR_FACTORIES,
  wrapRootScopedTransaction,
} from './scope-root';
import { projectSelectionForLens } from './scope-selection';
import { resolveSelectionRoot } from './selection-root';
import type {
  AnchorHandle,
  DocumentSession,
  InternalSession,
  RangeAnchorHandle,
} from './session';
import { normalizeRoot } from './step-validate';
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
import { unregisterMountedView, withViewCaretActor } from './view-carets';
import { setEditorViewComposing } from './view-composition';
import {
  reviveEditorView,
  unwrapViewProxyTarget,
  VIEW_LOCAL_PORTS,
  VIEW_REVIVERS,
} from './view-local-ports';

export { rootEditor } from './scope-root';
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
type HistoryPort = HistoryReplayPortApi & HistoryReplayExtensions;
type AuthoredPortShape = {
  readonly clampSelection?: (
    sel: Selection | null,
    doc: DocumentValue,
    rawDoc?: DocumentValue
  ) => Selection | null;
  readonly getMode?: () => 'editing' | 'suggesting';
  readonly project?: (
    v: DocumentValue,
    m: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projectTransaction?: ProjectedTxWrapper;
  readonly setAuthor?: (authorId?: string) => void;
  readonly setMode?: (mode: 'editing' | 'suggesting') => void;
  readonly withAuthor?: <R>(authorId: string, run: () => R) => R;
  readonly withViewAuthored?: <R>(s: ViewAuthoredState, run: () => R) => R;
};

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
    'project reviewOf subscribeRefusals withViewAuthored'.split(' ')
  );

const PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS =
  /*#__PURE__*/
  new Set<PropertyKey>(
    'accept acceptAll acceptGroup acceptSuggestion decide reject rejectAll rejectGroup rejectSuggestion setAuthor setMode'.split(
      ' '
    )
  );

const LAST_EXPLICIT_VIEW_AUTHORED =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, ViewAuthoredState>>();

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

function wrapPlainPort<T extends object>(
  raw: T,
  overrides: Record<PropertyKey, unknown>,
  fallback?: (
    prop: PropertyKey,
    fn: (...a: unknown[]) => unknown,
    obj: T
  ) => unknown
): T {
  const out = Object.create(Object.getPrototypeOf(raw)) as Record<
    PropertyKey,
    unknown
  >;
  const keys = new Set<PropertyKey>([
    ...Reflect.ownKeys(raw),
    ...Reflect.ownKeys(overrides),
  ]);
  for (const prop of keys) {
    if (Object.hasOwn(overrides, prop)) {
      out[prop] = overrides[prop];
      continue;
    }
    const val = Reflect.get(raw, prop, raw);
    out[prop] =
      isFunction(val) && fallback
        ? fallback(prop, val as (...a: unknown[]) => unknown, raw)
        : val;
  }
  return out as T;
}

function parseInitialViewAuthored(scope: CoreEditorViewScope) {
  const opts = scope.rawOptions ?? (scope as unknown as OptRec);
  const raw = (scope.authored ?? opts?.authored) as
    | Readonly<OptRec>
    | undefined;
  const proposeOnly = Boolean(
    scope.writePolicy === 'propose-only' ||
    scope.proposeOnly ||
    opts?.writePolicy === 'propose-only' ||
    opts?.proposeOnly ||
    raw?.proposeOnly ||
    raw?.mode === 'propose-only'
  );
  const pickMode = (v: unknown) =>
    v === 'accepted' || v === 'proposed' ? v : undefined;
  const mode =
    scope.projectionMode ??
    pickMode(scope.projection) ??
    pickMode(raw?.preview);
  if (mode) {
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
  const canDir = (dir: 'redo' | 'undo') => (opts?: Readonly<OptRec>) =>
    allowed(dir, opts) === true &&
    (dir === 'undo' ? raw.canUndo(opts) : raw.canRedo(opts));
  const runDir = (dir: 'redo' | 'undo') => (opts?: Readonly<OptRec>) =>
    allowed(dir, opts) === true &&
    runInWriteGate(() => (dir === 'undo' ? raw.undo(opts) : raw.redo(opts)));
  return wrapPlainPort(raw, {
    canRedo: canDir('redo'),
    canUndo: canDir('undo'),
    clear: admin(raw.clear, undefined),
    record: (effect: unknown, value: unknown, opts?: Readonly<OptRec>) =>
      isBlocked() || Boolean(ctx.getActiveProjectionMode())
        ? ({ reason: 'readOnly', status: 'blocked' } as const)
        : (runInWriteGate(() => raw.record?.(effect, value, opts)) ??
          ({ reason: 'unavailable', status: 'blocked' } as const)),
    recordEffect: admin(raw.recordEffect, undefined),
    redo: runDir('redo'),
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
    undo: runDir('undo'),
    undoResult:
      raw.undoResult && ((opts?: Readonly<OptRec>) => replay('undo', opts)),
  });
}

type NormalizedLens = import('./ports').EditorLensPort & {
  readonly capabilityId?: symbol;
  readonly projectTransaction?: ProjectedTxWrapper;
};

function normalizeLensOption(rawLens: unknown): NormalizedLens | undefined {
  if (!isObj(rawLens) || rawLens === ('allow-all' as unknown)) return undefined;
  const rec = rawLens as OptRec;
  if (typeof rec.projectValue !== 'function') return undefined;
  const readOnly = rec.readOnly === true;
  const checkWrite =
    typeof rec.checkWrite === 'function'
      ? (rec.checkWrite as NormalizedLens['checkWrite'])
      : typeof rec.allowWrite === 'function'
        ? (rec.allowWrite as NormalizedLens['checkWrite'])
        : () =>
            readOnly
              ? { allow: false as const, reason: 'Lens is read-only' }
              : { allow: true as const };
  const out: Record<string, unknown> = {
    checkWrite,
    name: typeof rec.name === 'string' ? rec.name : 'custom-lens',
    projectValue: rec.projectValue,
    readOnly,
  };
  if (typeof rec.capabilityId === 'symbol') out.capabilityId = rec.capabilityId;
  for (const k of [
    'blockParent',
    'createLensError',
    'prepareInsert',
    'projectTransaction',
  ]) {
    if (typeof rec[k] === 'function') out[k] = rec[k];
  }
  return out as unknown as NormalizedLens;
}

/** Creates a zero-Proxy scoped, lensed, or authored view over `parentEditor`. */
export function createView(
  parentEditor: Editor,
  rawScope: CoreEditorViewScope = {}
): EditorView {
  const normalizedLens = normalizeLensOption(rawScope.lens);
  const rawUserId =
    asString(rawScope.userId) ??
    asString(rawScope.authorId) ??
    asString(rawScope.authored?.authorId) ??
    asString(asObject(rawScope.author)?.id) ??
    asString(rawScope.author);
  const scope: CoreEditorViewScope = {
    ...rawScope,
    ...(normalizedLens ? { lens: normalizedLens } : { lens: undefined }),
    rawOptions: rawScope.rawOptions ?? (rawScope as OptRec),
    ...(rawUserId !== undefined ? { userId: rawUserId } : {}),
  };

  const unwrappedParent = unwrapViewProxyTarget(parentEditor);
  const parentControls =
    EDITOR_INTERNALS.get(parentEditor) ?? EDITOR_INTERNALS.get(unwrappedParent);
  const rootEd = unwrapViewProxyTarget(
    unwrapParentEditor(parentControls?.parentEditor ?? unwrappedParent)
  );
  const rootControls = EDITOR_INTERNALS.get(rootEd) ?? parentControls;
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
    const cand = s.document ?? s.rawOptions?.document;
    if (isRec(cand) && Array.isArray(cand.children)) {
      rawStaticDocument = cand as unknown as DocumentValue;
    }
  }

  const ancestorLenses = scopeChain
    .map((s) => normalizeLensOption(s.lens))
    .filter((l): l is NormalizedLens => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const parsedAuthored = parseInitialViewAuthored(scope);
  const isProposeOnlyView = parsedAuthored.proposeOnly;
  const authoredSlotKey = `${scopedRoot ?? ''}|${parsedAuthored.key}`;
  let localAuthoredView: ViewAuthoredState | undefined =
    (localReadOnly === true && parsedAuthored.initial !== undefined
      ? LAST_EXPLICIT_VIEW_AUTHORED.get(rootEd)?.get(authoredSlotKey)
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

  const lensSkipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    if (lens.capabilityId) lensSkipCapIds.add(lens.capabilityId);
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

  const getPlugins = (): CompiledPlugins =>
    rootControls ? rootControls.getPlugins() : parentEditor.state.plugins;
  const getSchema = () =>
    rootControls ? rootControls.getSchema() : parentEditor.state.schema;
  const getCapabilities = () => rootControls?.getCapabilities?.() ?? [];
  const getHookMask = () => rootControls?.getHookMask?.() ?? 0;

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
  let cachedPlugins: CompiledPlugins | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;
  const clearCache = () => {
    cachedReadView = null;
    cachedDocValue = null;
  };
  const notifyViewState = () => {
    for (const l of [...viewStateListeners]) l();
  };
  const getAuthoredPort = () =>
    rootEd.getPort(AuthoredPolicyPort) as AuthoredPortShape | undefined;

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<OptRec> | null,
    session: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const caps = getCapabilities();
    const mode = getActiveProjectionMode();
    const authoredPort = mode ? getAuthoredPort() : undefined;
    const projectAuthoredFn = mode
      ? (staticProjectAuthored ?? authoredPort?.project)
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
          authoredPort?.clampSelection
            ? authoredPort.clampSelection(rawSelection, authoredDoc, rawValue)
            : rawSelection,
          rawStoredMarks
        ),
        caps,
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
      curView = runReadProjectionCaps(session, rawView, caps, baseSkip);
    }

    for (const lens of ancestorLenses) {
      // Fail-closed: NEVER swallow lens.projectValue errors.
      const lensDoc = lens.projectValue(viewToDocumentValue(curView));
      const projSelFn =
        (
          lens as {
            readonly projectSelection?: typeof projectSelectionForLens;
          }
        ).projectSelection ?? projectSelectionForLens;
      curView = toReadView(
        lensDoc,
        projSelFn(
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

  const resolveTxWrap = (): ProjectedTxWrapper | undefined =>
    ancestorLenses.find((l) => l.projectTransaction)?.projectTransaction ??
    scopeChain.find((s) => s.projectTransaction)?.projectTransaction ??
    getAuthoredPort()?.projectTransaction;

  const hasTxProjection = () =>
    Boolean(hasActiveProjection() && rootControls && resolveTxWrap());

  const runInWriteGate = <T>(fn: () => T): T => {
    const syncPort = rootEd.getPort(SyncPolicyPort);
    const shouldSuggest =
      isProposeOnlyView ||
      Boolean(
        scopedUserId && syncPort?.getActorAccess?.(scopedUserId) === 'suggest'
      );
    const activeAuthored =
      getActiveAuthoredView() ??
      (shouldSuggest ? { intent: 'propose' } : undefined);
    const authoredPort =
      activeAuthored || explicitScopedUserId ? getAuthoredPort() : undefined;
    let run = fn;
    const wrap = (next: (prev: () => T) => () => T) => {
      run = next(run);
    };
    const withTemp = (enter: () => (() => void) | void) =>
      wrap((prev) => () => {
        const leave = enter();
        try {
          return prev();
        } finally {
          leave?.();
        }
      });
    if (explicitScopedUserId && authoredPort) {
      const uid = explicitScopedUserId;
      if (isFunction(authoredPort.withAuthor)) {
        const wa = authoredPort.withAuthor;
        wrap((prev) => () => wa(uid, prev));
      } else if (isFunction(authoredPort.setAuthor)) {
        const sa = authoredPort.setAuthor;
        withTemp(() => {
          sa(uid);
          return () => sa(undefined);
        });
      }
    }
    if (activeAuthored && authoredPort) {
      if (isFunction(authoredPort.withViewAuthored)) {
        const wva = authoredPort.withViewAuthored;
        wrap((prev) => () => wva(activeAuthored, prev));
      } else if (
        activeAuthored.intent === 'propose' &&
        isFunction(authoredPort.setMode)
      ) {
        const gm = authoredPort.getMode;
        const sm = authoredPort.setMode;
        withTemp(() => {
          const prevMode = gm?.() ?? 'editing';
          if (prevMode === 'suggesting') return undefined;
          sm('suggesting');
          return () => sm(prevMode);
        });
      }
    } else if (shouldSuggest && !authoredPort) {
      wrap((prev) => () => withEditorReadOnlyGuard(rootEd, prev));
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
    const raw = getRawSession();
    if (!raw || raw.destroyed) return DESTROYED_READ_VIEW;
    if (!rawStaticDocument && !hasReadProjection()) {
      return (
        parentControls?.projectRawReadView() ??
        rootControls?.projectRawReadView() ??
        DESTROYED_READ_VIEW
      );
    }
    const curPlugins = getPlugins();
    if (
      cachedReadView &&
      cachedPlugins === curPlugins &&
      (rawStaticDocument ||
        (cachedSess === raw &&
          cachedVer === raw.version &&
          cachedEpoch === raw.readEpoch))
    ) {
      return cachedReadView;
    }
    cachedSess = raw;
    cachedVer = raw.version;
    cachedEpoch = raw.readEpoch;
    cachedPlugins = curPlugins;
    cachedReadView = rawStaticDocument
      ? projectDocFromRaw(rawStaticDocument, null, null, raw)
      : projectDocFromRaw(raw.valueRef, raw.selection, raw.storedMarks, raw);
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

  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    hasTxProjection()
      ? fn
      : scopedRoot !== undefined
        ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot, view))
        : (rawTx) => fn(wrapSurfaceTransaction(rawTx, view));

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isDead()) return null;
    const txFn = wrapTxFn(fn);
    const isForeignProposeOnly =
      isProposeOnlyView &&
      Boolean(scopedUserId && rootEd.userId && scopedUserId !== rootEd.userId);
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
                rootEd.tx(txFn, mergedMeta)
              )
            : rootEd.tx(txFn, mergedMeta)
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

  const guardPortMethod =
    <T extends object>(
      _prop: PropertyKey,
      fn: (...a: unknown[]) => unknown,
      obj: T
    ) =>
    (...args: unknown[]) =>
      isBlocked()
        ? withEditorReadOnlyGuard(rootEd, () => fn.apply(obj, args))
        : runInWriteGate(() => fn.apply(obj, args));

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
      const lockPort = rootEd.getPort(LockPolicyPort);
      if (!lockPort) return undefined;
      return (scopedRoot === undefined
        ? wrapPlainPort(lockPort, {}, guardPortMethod)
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
      return rootEd.getPort(token);
    }
    const rawPort = parentEditor.getPort(token);
    if (!isObj(rawPort)) return rawPort;
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return wrapPlainPort(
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
          isProposeOnlyView && PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS.has(prop)
            ? () => false
            : AUTHORED_PASS.has(prop)
              ? (...args: unknown[]) => fn.apply(obj, args)
              : (...args: unknown[]) =>
                  isBlocked()
                    ? false
                    : runInWriteGate(() => fn.apply(obj, args))
      );
    }
    return wrapPlainPort(rawPort, {}, guardPortMethod);
  };

  const runParentHistoryMeta = (
    meta: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
    const stack = getSurfaceRuntime(parentEditor)?.historyMetaStack;
    if (!stack) {
      fn();
      return;
    }
    stack.push(meta);
    try {
      fn();
    } finally {
      stack.pop();
    }
  };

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
      isDead() ? null : sanitizeCommit(rootEd.lastCommit()),
    getLastRefusal: () => rootControls?.getLastRefusal?.(),
    getProjectedRead,
    getSession: () =>
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    isDestroyed: isDead,
    isFocused: () => {
      if (isDead()) return false;
      const localDom = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
        | { readonly isFocused?: () => boolean }
        | undefined;
      return localDom
        ? Boolean(localDom.isFocused?.()) || localFocused
        : localFocused || Boolean(getSurfaceRuntime(parentEditor)?.isFocused());
    },
    isProjected: () =>
      hasReadProjection() ||
      Boolean(scopedRoot) ||
      hasActiveReadProjection(
        getCapabilities(),
        getHookMask(),
        parentEditor.getPort
      ),
    isReadOnly: () => isReadOnly(),
    isViewing: () =>
      localViewing ?? Boolean(getSurfaceRuntime(parentEditor)?.isViewing()),
    isWriteBlocked: () => isBlocked(),
    rootName: () => scopedRoot,
    scopedRoot,
    setFocused: (focused: boolean) => {
      localFocused = focused;
    },
    tx: scopedTx,
    withoutMerging: (fn: () => void) =>
      runParentHistoryMeta({ merge: false }, fn),
    withoutSaving: (fn: () => void) =>
      runParentHistoryMeta({ save: false }, fn),
  };

  const scopedUpdate = createEditorUpdate(
    scopedTx,
    () => isBlocked() || rootControls?.getLastRefusal?.() !== undefined,
    () => {
      if (isBlocked(false)) throwReadOnlyViewWrite();
      return true;
    },
    true
  );

  const retireView = (): void => {
    if (retired) return;
    retired = true;
    setEditorViewComposing(view, false);
    VIEW_LOCAL_PORTS.delete(view);
    clearCache();
    for (const fn of [...viewCleanups]) {
      try {
        fn();
      } catch {
        // isolate view cleanup errors
      }
    }
    for (const c of [
      viewCleanups,
      viewAdmissionChecks,
      viewStateListeners,
      viewCommitListeners,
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
    value: () => (destroyed ? DESTROYED_DOC_VALUE : valueGet(view)),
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
    clearCache();
    if (isDead()) return;
    notifyViewState();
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
      const target = Array.isArray(node) ? nodeGet(view, node) : node;
      return target
        ? String(rawSession.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: parentEditor.key.id }
  );

  const viewBase: Omit<EditorView, 'state' | '~state'> = {
    anchor: <T = any>(target: any, aOpts?: OptRec) => {
      if (isDead()) return { release: NOOP, resolve: () => null };
      const resolvedOpts =
        scopedRoot && !aOpts?.root ? { ...aOpts, root: scopedRoot } : aOpts;
      const a = parentEditor.anchor<T>(target, resolvedOpts);
      return {
        ...a,
        release: trackCleanup(() => a.release()),
        resolve: (ed?: any) => (isDead() ? null : a.resolve(ed)),
      };
    },
    applySteps: (steps, meta) =>
      isBlocked()
        ? null
        : withViewCaretActor(view, () =>
            runInWriteGate(() => rootEd.applySteps(steps, meta))
          ),
    attach: (lazyPlugins) => {
      if (!isBlocked() && !hasActiveProjection()) {
        parentEditor.attach(lazyPlugins);
      }
    },
    can: (fn) =>
      isBlocked() ? false : runInWriteGate(() => rootEd.can(wrapTxFn(fn))),
    createAnchor: (point, root) =>
      trackAnchor(() =>
        rootEd.createAnchor(point, normalizeRoot(root) ?? scopedRoot)
      ),
    createRangeAnchor: (anchor, focus, root) =>
      trackAnchor(() =>
        rootEd.createRangeAnchor(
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
    install: (...plugins) => parentEditor.install(...plugins),
    key: viewKey,
    lastCommit: () => (isDead() ? null : sanitizeCommit(rootEd.lastCommit())),
    options: scope.rawOptions ?? {},
    subscribe: (listener) => subscribeViewCommit(rootEd.subscribe, listener),
    subscribeCommit: (listener) =>
      subscribeViewCommit(rootEd.subscribeCommit, listener),
    swapSession: (next) =>
      isBlocked() || hasActiveProjection()
        ? viewSessionFacade
        : parentEditor.swapSession(next),
    tx: scopedTx,
    update: scopedUpdate,
    userId: scopedUserId,
  };

  Object.defineProperty(viewBase, 'userId', {
    configurable: false,
    writable: false,
  });

  const view: EditorView = attachSurfaceReaderProps(
    viewBase,
    surface,
    getRawSession,
    getSchema,
    getPlugins,
    (next: CompiledPlugins) => {
      if (isDead()) return;
      if (hasActiveProjection() || isBlocked()) {
        const msg = 'Cannot setPlugins() on a lensed or read-only view.';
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
          ((pl: CompiledPlugins) => void) | undefined
        >
      )[SET_PLUGINS_SYMBOL]?.(next);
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
    clearCache();
    return true;
  });

  SURFACE_RUNTIMES.set(view, surface);
  EDITOR_INTERNALS.set(view, {
    admissionChecks: viewAdmissionChecks,
    getActiveProjectionMode,
    getCapabilities,
    getHookMask,
    getPlugins,
    getRawSession: () =>
      getRawSession() ?? (parentEditor.getSession() as InternalSession),
    getSchema,
    getSchemaConfig: () => rootControls?.getSchemaConfig?.(),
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
    notifyViewState,
    parentEditor: rootEd,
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
    runReadOnlyGuarded: (fn) => withEditorReadOnlyGuard(rootEd, fn),
    runReadTransaction: (source, fn) => {
      if (!rootControls) failErr('Cannot read a detached editor view');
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
        failErr('Cannot change authored mode on a propose-only view.');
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
          rootEd,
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

/** Returns the underlying runtime editor, throwing `LENS_OWNER_ESCAPE` if called on a lensed view. */
export function getEditorRuntimeOwner(editor: Editor): Editor {
  return resolveRootEditor(editor);
}
