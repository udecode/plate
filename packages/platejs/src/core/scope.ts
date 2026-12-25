import { getNodeAt, getOwn, isSafeObjectKey } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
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
  unwrapProjectionOrigin,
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
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
  SyncPolicyPort,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import { buildCommitSummary, createEditorUpdate } from './publish';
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
import type { projectSelectionForLens } from './scope-selection';
import { resolveSelectionRoot } from './selection-root';
import type {
  AnchorHandle,
  DocumentSession,
  InternalSession,
  RangeAnchorHandle,
} from './session';
import { normalizeRoot } from './step-validate';
import { wrapSurfaceTransaction } from './tx';
import { readRootSafe } from './tx-utils';
import {
  type Commit,
  type CommitDraft,
  type CommitMeta,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type ReadView,
  type Selection,
} from './types';
import {
  VIEW_AUTHORED_CONTROLLERS,
  type ViewAuthoredState,
} from './view-authored-state';
import { unregisterViewIfTracked, withViewCaretActor } from './view-carets';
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
type AuthoredPortShape = {
  readonly prepareScopedTx?: (
    meta: CommitMeta | undefined,
    proposeOnly: boolean,
    scopedUserId: string | undefined,
    rootUserId: string | undefined
  ) => readonly [CommitMeta | undefined, EditorAdmissionCheck | undefined];
  readonly project?: (
    v: DocumentValue,
    m: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projectTransaction?: ProjectedTxWrapper;
  readonly projectViewDoc?: (
    rawValue: DocumentValue,
    rawView: ReadView,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<OptRec> | null,
    mode: 'accepted' | 'proposed' | undefined,
    lenses: readonly NormalizedLens[],
    staticFn: CoreEditorViewScope['projectAuthored'] | undefined,
    runCapsAndLenses: (view: ReadView, skipAuthored: boolean) => ReadView,
    internalSession: InternalSession,
    skipAuth: boolean
  ) => ReadView;
  readonly runInViewGate?: <R>(
    run: () => R,
    authorId: string | undefined,
    viewState: ViewAuthoredState | undefined
  ) => R;
  readonly wrapForView?: (
    wrap: typeof wrapPlainPort,
    getActive: () => ViewAuthoredState | undefined,
    proposeOnly: boolean,
    blocked: () => boolean,
    gate: <R>(fn: () => R) => R
  ) => unknown;
};

const NOOP = () => {};
const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle =
  /*#__PURE__*/
  Object.freeze({ destroy: NOOP, id: 0, read: () => null });
const EMPTY_NEVER = EMPTY_STEPS as unknown as readonly never[];
const INVALIDATE_META =
  /*#__PURE__*/
  Object.freeze({ origin: 'read:invalidate', save: false });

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
  for (const prop of Reflect.ownKeys(raw)) {
    const val = Reflect.get(raw, prop, raw);
    Object.defineProperty(out, prop, {
      configurable: true,
      enumerable:
        Object.getOwnPropertyDescriptor(raw, prop)?.enumerable ?? true,
      value:
        isFunction(val) && fallback
          ? fallback(prop, val as (...a: unknown[]) => unknown, raw)
          : val,
      writable: true,
    });
  }
  return Object.assign(out, overrides) as T;
}

function parseInitialViewAuthored(scope: CoreEditorViewScope) {
  const opts = scope.rawOptions ?? (scope as unknown as OptRec);
  const raw = (scope.authored ?? opts?.authored) as
    | Readonly<OptRec>
    | undefined;
  const proposeOnly = Boolean(
    raw?.mode === 'propose-only' ||
    [scope as OptRec, opts, raw].some(
      (o) => o?.proposeOnly || o?.writePolicy === 'propose-only'
    )
  );
  const mode = [scope.projectionMode, scope.projection, raw?.preview].find(
    (v): v is 'accepted' | 'proposed' => v === 'accepted' || v === 'proposed'
  );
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

const rootBlocks = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  r: string
): readonly Descendant[] | null =>
  r === 'main'
    ? doc.children
    : isSafeObjectKey(r)
      ? (readRootSafe(doc.roots, r) ?? null)
      : null;

function projectPlainLensSelection(
  rawSel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  session?: InternalSession,
  parent?: number
): Selection | null {
  if (!rawSel) return null;
  if (rawSel.kind === 'record') {
    const col = isSafeObjectKey(rawSel.collection)
      ? getOwn(projDoc.records, rawSel.collection)
      : undefined;
    const ids = col
      ? rawSel.ids.filter((i) => getOwn(col, i) !== undefined)
      : [];
    return !ids.length
      ? null
      : ids.length === rawSel.ids.length
        ? rawSel
        : { ...rawSel, ids };
  }
  const sr = rawSel.root ?? 'main';
  const rb = rootBlocks(rawView, sr) ?? EMPTY_CHILDREN;
  const pb = rootBlocks(projDoc, sr);
  if (!pb) return null;
  const mapPath = (path: Path): Path | null => {
    const depth = parent === undefined ? 0 : 1;
    if (
      path.length <= depth ||
      (parent !== undefined &&
        (sr !== 'main' || path[0] !== parent || parent < 0))
    ) {
      return null;
    }
    const pNode = parent !== undefined ? rb[parent] : undefined;
    let rl: readonly Descendant[] = depth
      ? isElementNode(pNode)
        ? pNode.children
        : EMPTY_CHILDREN
      : rb;
    let pl = pb;
    const out: number[] = [];
    for (let d = depth; d < path.length; d += 1) {
      const seg = path[d];
      const rn = Number.isInteger(seg) ? rl[seg] : undefined;
      if (!rn) return null;
      const orig = unwrapProjectionOrigin(rn);
      const rk = session?.hasNodeKey(rn) ? session.getNodeKey(rn) : undefined;
      let idx = pl.findIndex(
        (c) =>
          c === rn ||
          unwrapProjectionOrigin(c) === orig ||
          (rk !== undefined &&
            session?.hasNodeKey(c) &&
            session.getNodeKey(c) === rk)
      );
      if (idx < 0 && isTextNode(rn) && pl.length) {
        idx = Math.min(seg, pl.length - 1);
      }
      if (idx < 0) return null;
      out.push(idx);
      if (d + 1 < path.length) {
        const pn = pl[idx];
        if (!isElementNode(rn) || !isElementNode(pn)) return null;
        rl = rn.children;
        pl = pn.children;
      }
    }
    return out;
  };
  const pt = (p: Point): Point | null => {
    const mp = mapPath(p.path);
    if (!mp) return null;
    const cur = getNodeAt(pb, mp);
    return {
      ...p,
      offset: isTextNode(cur)
        ? Math.max(0, Math.min(p.offset, cur.text.length))
        : cur
          ? p.offset
          : 0,
      path: mp,
    };
  };
  const mapR = <T extends { readonly anchor: Point; readonly focus: Point }>(
    r: T
  ): T | null => {
    const a = pt(r.anchor);
    const f = pt(r.focus);
    return a && f ? { ...r, anchor: a, focus: f } : null;
  };
  if (rawSel.kind === 'node') {
    const paths = rawSel.paths
      .map(mapPath)
      .filter((p): p is Path => Boolean(p));
    return paths.length ? { ...rawSel, paths } : null;
  }
  if (rawSel.kind === 'grid') {
    const tablePath = mapPath(rawSel.tablePath);
    return tablePath ? { ...rawSel, tablePath } : null;
  }
  if (rawSel.kind !== 'multi-range') return mapR(rawSel);
  const ranges = rawSel.ranges
    .map(mapR)
    .filter((r): r is NonNullable<typeof r> => Boolean(r));
  return ranges.length ? { ...rawSel, ranges } : null;
}

const throwReadOnlyViewWrite = (): never =>
  failErr('Cannot update a read-only editor view.');

type NormalizedLens = import('./ports').EditorLensPort & {
  readonly capabilityId?: symbol;
  readonly projectSelection?: typeof projectSelectionForLens;
  readonly projectTransaction?: ProjectedTxWrapper;
};

function normalizeLensOption(rawLens: unknown): NormalizedLens | undefined {
  if (!isObj(rawLens) || rawLens === ('allow-all' as unknown)) return undefined;
  const rec = rawLens as OptRec;
  if (!isFunction(rec.projectValue)) return undefined;
  const readOnly = rec.readOnly === true;
  const out: OptRec = {
    checkWrite: isFunction(rec.checkWrite)
      ? rec.checkWrite
      : isFunction(rec.allowWrite)
        ? rec.allowWrite
        : () =>
            readOnly
              ? { allow: false, reason: 'Lens is read-only' }
              : { allow: true },
    name: isString(rec.name) ? rec.name : 'custom-lens',
    projectValue: rec.projectValue,
    readOnly,
    ...(typeof rec.capabilityId === 'symbol' && {
      capabilityId: rec.capabilityId,
    }),
  };
  for (const k of 'blockParent createLensError prepareInsert projectSelection projectTransaction'.split(
    ' '
  )) {
    if (isFunction(rec[k])) out[k] = rec[k];
  }
  return out as unknown as NormalizedLens;
}

/** Creates a zero-Proxy scoped, lensed, or authored view over `parentEditor`. */
export function createView(
  parentEditor: Editor,
  rawScope: CoreEditorViewScope = {}
): EditorView {
  const normalizedLens = normalizeLensOption(rawScope.lens);
  const rawUserId = [
    rawScope.userId,
    rawScope.authorId,
    rawScope.authored?.authorId,
    asObject(rawScope.author)?.id,
    rawScope.author,
  ].find((v): v is string => isString(v) && v.length > 0);
  const scope: CoreEditorViewScope = {
    ...rawScope,
    lens: normalizedLens,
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
  const ancestorLenses: NormalizedLens[] = [];
  const lensSkipCapIds = new Set<symbol>();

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
    const normLens = isLast ? normalizedLens : normalizeLensOption(s.lens);
    if (normLens) {
      ancestorLenses.push(normLens);
      if (normLens.capabilityId) lensSkipCapIds.add(normLens.capabilityId);
    }
  }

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
    rootControls?.getPlugins() ?? parentEditor.state.plugins;
  const getSchema = () =>
    rootControls?.getSchema() ?? parentEditor.state.schema;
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
    const authoredPort = getAuthoredPort();
    const skip = getSkipCapIds();
    const combinedSkip = extraSkip?.size
      ? new Set<symbol>([...skip, ...extraSkip])
      : skip;
    const rawView = toReadView(rawValue, rawSelection, rawStoredMarks);
    const applyLenses = (v: ReadView) => {
      let cur = v;
      for (const lens of ancestorLenses) {
        const lensDoc = lens.projectValue(viewToDocumentValue(cur));
        cur = toReadView(
          lensDoc,
          (lens.projectSelection ?? projectPlainLensSelection)(
            cur.selection,
            cur,
            lensDoc,
            session,
            lens.blockParent?.(cur.children)
          ),
          cur.storedMarks
        );
      }
      return cur;
    };
    const runCaps = (v: ReadView, deferAuth: boolean) => {
      const s = deferAuth
        ? withSkip(combinedSkip, AUTHORED_CAPABILITY_ID)
        : combinedSkip;
      const base =
        v === rawView &&
        rootControls &&
        rawValue === session.valueRef &&
        rawSelection === session.selection &&
        rawStoredMarks === session.storedMarks
          ? rootControls.projectRawReadView(s.size ? s : undefined)
          : runReadProjectionCaps(session, v, caps, s);
      return applyLenses(base);
    };
    const skipAuth = Boolean(extraSkip?.has(AUTHORED_CAPABILITY_ID));
    const curView = authoredPort?.projectViewDoc
      ? authoredPort.projectViewDoc(
          rawValue,
          rawView,
          rawSelection,
          rawStoredMarks,
          mode,
          ancestorLenses,
          staticProjectAuthored,
          runCaps,
          session,
          skipAuth
        )
      : mode && staticProjectAuthored && !skipAuth
        ? runCaps(
            toReadView(
              staticProjectAuthored(viewToDocumentValue(rawView), mode),
              rawSelection,
              rawStoredMarks
            ),
            false
          )
        : runCaps(rawView, false);
    preserveDocProjectedNodeKeys(rawValue, curView, session.copyNodeKey);
    return curView;
  };

  const resolveTxWrap = (): ProjectedTxWrapper | undefined =>
    ancestorLenses.find((l) => l.projectTransaction)?.projectTransaction ??
    scopeChain.find((s) => s.projectTransaction)?.projectTransaction ??
    getAuthoredPort()?.projectTransaction;

  const hasTxProjection = () =>
    Boolean(hasActiveProjection() && rootControls && resolveTxWrap());

  const lensErrorFactory = () =>
    ancestorLenses.find((l) => isFunction(l.createLensError))?.createLensError;
  const runInWriteGate = <T>(fn: () => T): T => {
    const shouldSuggest =
      isProposeOnlyView ||
      Boolean(
        scopedUserId &&
        rootEd.getPort(SyncPolicyPort)?.getActorAccess?.(scopedUserId) ===
          'suggest'
      );
    const activeAuthored =
      getActiveAuthoredView() ??
      (shouldSuggest ? { intent: 'propose' } : undefined);
    const ap =
      activeAuthored || explicitScopedUserId ? getAuthoredPort() : undefined;
    const txWrap = resolveTxWrap();
    const runCore = (): T => {
      const exec = () => {
        if (hasActiveProjection() && rootControls && txWrap) {
          const errFn = lensErrorFactory();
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
            fn
          );
        }
        return fn();
      };
      if (ap?.runInViewGate) {
        return ap.runInViewGate(exec, explicitScopedUserId, activeAuthored);
      }
      return shouldSuggest && !ap
        ? withEditorReadOnlyGuard(rootEd, exec)
        : exec();
    };
    return (ancestorLenses.length || viewAdmissionChecks.size) && rootControls
      ? rootControls.runWithAdmissionCheck(viewGateCheck, runCore)
      : runCore();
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
    const ap = getAuthoredPort();
    const [mergedMeta, proposeGate] = ap?.prepareScopedTx
      ? ap.prepareScopedTx(meta, isProposeOnlyView, scopedUserId, rootEd.userId)
      : [
          scopedUserId && !meta?.userId
            ? { ...meta, userId: scopedUserId }
            : meta,
          undefined,
        ];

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
      return run(proposeGate && rootControls ? proposeGate : undefined);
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
      const raw = isDead()
        ? undefined
        : getRawSession()?.getPort(HistoryReplayPort);
      if (!raw) return undefined;
      const { wrapForView } = raw as {
        readonly wrapForView?: (...a: any[]) => unknown;
      };
      if (wrapForView) {
        return wrapForView(
          wrapPlainPort,
          view,
          isBlocked,
          hasActiveProjection,
          getActiveProjectionMode,
          isDead,
          trackCleanup,
          runInWriteGate
        ) as T;
      }
      const admin =
        <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
        (...args: A): R =>
          isBlocked() || hasActiveProjection() || !fn
            ? fb
            : runInWriteGate(() => fn.apply(raw, args));
      const { restore, subscribe, toJSON } = raw;
      return wrapPlainPort(raw, {
        canRedo: (o?: Readonly<OptRec>) => !isBlocked() && raw.canRedo(o),
        canUndo: (o?: Readonly<OptRec>) => !isBlocked() && raw.canUndo(o),
        clear: admin(raw.clear, undefined),
        recordEffect: admin(raw.recordEffect, undefined),
        redo: (o?: Readonly<OptRec>) =>
          !isBlocked() && runInWriteGate(() => raw.redo(o)),
        register: admin(
          (raw as { readonly register?: (...a: unknown[]) => () => void })
            .register,
          NOOP
        ),
        ...(restore && { restore: admin(restore, false) }),
        ...(subscribe && {
          subscribe: (l: () => void) =>
            isDead() ? NOOP : trackCleanup(subscribe(() => !isDead() && l())),
        }),
        ...(toJSON && {
          toJSON: () =>
            hasActiveProjection()
              ? { redos: [], schema: {}, undos: [], version: 9 }
              : toJSON(),
        }),
        undo: (o?: Readonly<OptRec>) =>
          !isBlocked() && runInWriteGate(() => raw.undo(o)),
      }) as unknown as T;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>)) {
      const lp = rootEd.getPort(LockPolicyPort);
      return !lp
        ? undefined
        : ((scopedRoot === undefined
            ? wrapPlainPort(lp, {}, guardPortMethod)
            : ({
                isPathLocked: (p, r, o) =>
                  lp.isPathLocked(p, r ?? scopedRoot, o),
                isRootLocked: (r) => lp.isRootLocked(r ?? scopedRoot),
              } satisfies LockPolicyPortApi)) as unknown as T);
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
      const wf = (rawPort as AuthoredPortShape).wrapForView;
      if (wf) {
        return wf(
          wrapPlainPort,
          getActiveAuthoredView,
          isProposeOnlyView,
          isBlocked,
          runInWriteGate
        ) as T;
      }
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

  const getLastCommit = () =>
    isDead() ? null : sanitizeCommit(rootEd.lastCommit());

  const sessionOrParent = () =>
    getRawSession() ?? (parentEditor.getSession() as InternalSession);
  const surface: EditorSurfaceRuntime = {
    allowReadOnlyLensTx: anyReadOnlyLens,
    getDocValue: () =>
      isDead()
        ? DESTROYED_DOC_VALUE
        : !hasReadProjection()
          ? readStateOf(parentEditor).doc
          : (getProjectedRead(), cachedDocValue ?? DESTROYED_DOC_VALUE),
    getEditor: () => view,
    getHistoryPort: () => getGuardedPort(HistoryReplayPort),
    getLastCommit,
    getLastRefusal: () => rootControls?.getLastRefusal?.(),
    getProjectedRead,
    getSession: sessionOrParent,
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
    unregisterViewIfTracked(rootEd, view);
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
      ...buildCommitSummary(
        EMPTY_STEPS,
        EMPTY_NEVER,
        {},
        { hasFieldUpdates: true }
      ),
      after: curDoc,
      before: curDoc,
      dirtyStateKeys: EMPTY_NEVER,
      docChanged: false,
      effects: EMPTY_NEVER,
      meta: INVALIDATE_META,
      selectionAfter: curView.selection,
      selectionBefore: curView.selection,
      selectionChanged: false,
      steps: EMPTY_STEPS,
      tags: EMPTY_NEVER,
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
      destroy: trackCleanup(h.destroy),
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

  const anchorRoot = (r?: string) => normalizeRoot(r) ?? scopedRoot;
  const viewBase: Omit<EditorView, 'state' | '~state'> = {
    anchor: <T = any>(target: any, aOpts?: OptRec) => {
      if (isDead()) return { release: NOOP, resolve: () => null };
      const a = parentEditor.anchor<T>(
        target,
        scopedRoot && !aOpts?.root ? { ...aOpts, root: scopedRoot } : aOpts
      );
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
      trackAnchor(() => rootEd.createAnchor(point, anchorRoot(root))),
    createRangeAnchor: (anchor, focus, root) =>
      trackAnchor(() =>
        rootEd.createRangeAnchor(anchor, focus, anchorRoot(root))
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
    lastCommit: getLastCommit,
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
          lensErrorFactory()?.(msg, 'LENS_RECONFIGURE_FORBIDDEN') ??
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
    getRawSession: sessionOrParent,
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

  const setViewAuthoredState = (next: ViewAuthoredState | undefined) => {
    if (isProposeOnlyView && next?.intent !== 'propose') {
      failErr('Cannot change authored mode on a propose-only view.');
    }
    const norm: ViewAuthoredState | undefined = !next
      ? undefined
      : next.preview !== undefined
        ? { preview: next.preview }
        : { intent: next.intent ?? 'edit' };
    if (
      localAuthoredView?.intent === norm?.intent &&
      localAuthoredView?.preview === norm?.preview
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
      } else slots.set(authoredSlotKey, norm);
    }
    notifyViewAuthoredChanged();
  };
  VIEW_AUTHORED_CONTROLLERS.set(view, {
    getView: getActiveAuthoredView,
    isProposeOnly: () => isProposeOnlyView,
    setView: setViewAuthoredState,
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
