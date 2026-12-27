import { getOwn } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorInternalControls,
  type EditorSurfaceRuntime,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  getSurfaceRuntime,
  isMeaningfulDocStep,
  preserveDocProjectedNodeKeys,
  type ProjectedTxWrapper,
  SURFACE_RUNTIMES,
  unwrapParentEditor,
  unwrapProjectionOrigin,
  VIEW_CARET_HOOKS,
  viewToDocumentValue,
  withActiveViewActor,
} from './commit-pipeline';
import { withEditorReadOnlyGuard } from './editor';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import { type CompiledPlugins, SET_PLUGINS_SYMBOL } from './plugin-core';
import * as U from './plugin-utils';
import {
  AuthoredPolicyPort,
  DOMHostPort,
  HistoryReplayPort,
  LockPolicyPort,
  type PortToken,
  SyncPolicyPort,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import { buildCommit, createEditorUpdate } from './publish';
import {
  attachSurfaceReaderProps,
  type EditorView,
  readStateOf,
} from './reader';
import {
  makeLensError,
  rootEditor as resolveRootEditor,
  VIEW_LENS_ERROR_FACTORIES,
  wrapRootScopedTransaction,
} from './scope-root';
import { resolveSelectionRoot } from './selection-root';
import {
  type AnchorHandle,
  bestEffort,
  type InternalSession,
  type RangeAnchorHandle,
} from './session';
import { normalizeRoot } from './step-validate';
import { getNodeAtDoc } from './steps';
import { wrapSurfaceTransaction } from './tx';
import {
  type Commit,
  type CommitMeta,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Path,
  type ReadView,
  type Selection,
} from './types';
import {
  VIEW_AUTHORED_CONTROLLERS,
  type ViewAuthoredState,
} from './view-authored-state';
import { setEditorViewComposing } from './view-composition';
import {
  reviveEditorView,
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

const { isFunction: isFn, isObj, isPlainObj: isRec, isString } = U;
type OptRec = Record<string, unknown>;
type ProjMode = 'accepted' | 'proposed';
type OptMeta = CommitMeta | undefined;
type OptAuth = ViewAuthoredState | undefined;
type NormalizedLens = import('./ports').EditorLensPort & {
  readonly capabilityId?: symbol;
  readonly projectSelection?: (
    rawSel: Selection | null,
    rawView: ReadView,
    projDoc: DocumentValue,
    session?: InternalSession,
    parent?: number
  ) => Selection | null;
  readonly projectTransaction?: ProjectedTxWrapper;
};
type AuthoredPortShape = {
  readonly prepareScopedTx?: (
    m: OptMeta,
    po: boolean,
    su?: string,
    ru?: string
  ) => readonly [OptMeta, EditorAdmissionCheck | undefined];
  readonly projectTransaction?: ProjectedTxWrapper;
  readonly projectViewDoc?: (
    rv: DocumentValue,
    raw: ReadView,
    sel: Selection | null,
    marks: Readonly<OptRec> | null,
    mode: ProjMode | undefined,
    lenses: readonly NormalizedLens[],
    staticFn: CoreEditorViewScope['projectAuthored'] | undefined,
    runCaps: (v: ReadView, skipAuth: boolean) => ReadView,
    sess: InternalSession,
    skipAuth: boolean
  ) => ReadView;
  readonly runInViewGate?: <R>(
    run: () => R,
    uid?: string,
    st?: ViewAuthoredState
  ) => R;
  readonly wrapForView?: (
    wrap: typeof wrapPlainPort,
    getActive: () => OptAuth,
    po: boolean,
    blocked: () => boolean,
    gate: <R>(fn: () => R) => R
  ) => unknown;
};

const NOOP = () => {};
const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle =
  /*#__PURE__*/
  Object.freeze({
    destroy: NOOP,
    id: 0,
    read: () => null,
  });
const LAST_AUTHORED =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, ViewAuthoredState>>();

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

function projectPlainLensSelection(
  sel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  sess: InternalSession
): Selection | null {
  if (!sel) return null;
  if (sel.kind === 'record') {
    const col = getOwn(projDoc.records, sel.collection);
    const ids = col ? sel.ids.filter((id) => Object.hasOwn(col, id)) : [];
    return ids.length
      ? ids.length === sel.ids.length
        ? sel
        : { ...sel, ids }
      : null;
  }
  const sr = sel.root ?? 'main';
  const rb = sr === 'main' ? rawView.children : getOwn(rawView.roots, sr);
  const pb = sr === 'main' ? projDoc.children : getOwn(projDoc.roots, sr);
  if (!rb || !pb) return null;
  const mapPath = (path: Path): Path | null => {
    let rl = rb;
    let pl = pb;
    const out: number[] = [];
    for (let d = 0; d < path.length; d += 1) {
      const rn = rl[path[d]];
      if (!rn) return null;
      const orig = unwrapProjectionOrigin(rn);
      const k = sess.hasNodeKey(rn) ? sess.getNodeKey(rn) : undefined;
      const idx = pl.findIndex(
        (c) =>
          c === rn ||
          c === orig ||
          unwrapProjectionOrigin(c) === orig ||
          (k !== undefined && sess.hasNodeKey(c) && sess.getNodeKey(c) === k)
      );
      if (idx === -1) return null;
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
  const mapPt = (pt: { readonly offset: number; readonly path: Path }) => {
    const p = mapPath(pt.path);
    if (!p) return null;
    const cur = getNodeAtDoc(projDoc, p, sr === 'main' ? undefined : sr);
    return {
      ...pt,
      offset: isTextNode(cur)
        ? Math.max(0, Math.min(pt.offset, cur.text.length))
        : pt.offset,
      path: p,
    };
  };
  if (sel.kind === 'node') {
    const paths = sel.paths.map(mapPath).filter((p): p is Path => Boolean(p));
    return paths.length ? { ...sel, paths } : null;
  }
  if (sel.kind === 'grid') {
    const tablePath = mapPath(sel.tablePath);
    return tablePath ? { ...sel, tablePath } : null;
  }
  if (sel.kind === 'multi-range') {
    const ranges = sel.ranges
      .map((r) => {
        const a = mapPt(r.anchor);
        const f = mapPt(r.focus);
        return a && f ? { ...r, anchor: a, focus: f } : null;
      })
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    return ranges.length ? { ...sel, ranges } : null;
  }
  const a = mapPt(sel.anchor);
  const f = mapPt(sel.focus);
  return a && f ? { ...sel, anchor: a, focus: f } : null;
}

function wrapPlainPort<T extends object>(
  raw: T,
  overrides: Record<PropertyKey, unknown>,
  fallback?: (
    prop: PropertyKey,
    fn: (...a: unknown[]) => unknown,
    obj: T
  ) => unknown
): T {
  const ds: Record<PropertyKey, PropertyDescriptor> =
    Object.getOwnPropertyDescriptors(raw);
  for (const prop of Reflect.ownKeys(ds)) {
    const val = Reflect.get(raw, prop, raw);
    ds[prop] = {
      configurable: true,
      enumerable: ds[prop]?.enumerable ?? true,
      value:
        isFn(val) && fallback
          ? fallback(prop, val as (...a: unknown[]) => unknown, raw)
          : val,
      writable: true,
    };
  }
  return Object.assign(
    Object.create(Object.getPrototypeOf(raw), ds),
    overrides
  ) as T;
}

function parseViewAuthored(s: CoreEditorViewScope) {
  const opts = s.rawOptions ?? (s as unknown as OptRec);
  const raw = (s.authored ?? opts?.authored) as Readonly<OptRec> | undefined;
  const po =
    raw?.mode === 'propose-only' ||
    [s as OptRec, opts, raw].some((o) =>
      Boolean(o?.proposeOnly || o?.writePolicy === 'propose-only')
    );
  const mode = [s.projectionMode, s.projection, raw?.preview].find(
    (v): v is ProjMode => v === 'accepted' || v === 'proposed'
  );
  const intent = mode
    ? undefined
    : po || raw?.intent === 'propose' || raw?.intent === 'suggest'
      ? ('propose' as const)
      : raw?.intent === 'edit'
        ? ('edit' as const)
        : undefined;
  return {
    initial: mode
      ? ({ preview: mode } as ViewAuthoredState)
      : intent
        ? ({ intent } as ViewAuthoredState)
        : undefined,
    key: mode ? `p:${mode}` : !intent ? '' : po ? 'po' : `i:${intent}`,
    proposeOnly: po,
  };
}

const LENS_OPT_FNS =
  'blockParent createLensError prepareInsert projectSelection projectTransaction'.split(
    ' '
  );

function normalizeLensOption(rawLens: unknown): NormalizedLens | undefined {
  if (!isObj(rawLens) || !isFn(rawLens.projectValue)) return undefined;
  const r = rawLens as OptRec;
  const ro = r.readOnly === true;
  const out: OptRec = {
    checkWrite: isFn(r.checkWrite)
      ? r.checkWrite
      : isFn(r.allowWrite)
        ? r.allowWrite
        : () =>
            ro
              ? { allow: false, reason: 'Lens is read-only' }
              : { allow: true },
    name: isString(r.name) ? r.name : 'custom-lens',
    projectValue: r.projectValue,
    readOnly: ro,
  };
  if (typeof r.capabilityId === 'symbol') out.capabilityId = r.capabilityId;
  if (isObj(r.definition)) out.definition = r.definition;
  for (const k of LENS_OPT_FNS) if (isFn(r[k])) out[k] = r[k];
  return out as unknown as NormalizedLens;
}

/** Creates a zero-Proxy scoped, lensed, or authored view over `parentEditor`. */
export function createView(
  parentEditor: Editor,
  rawScope: CoreEditorViewScope = {}
): EditorView {
  const normLens = normalizeLensOption(rawScope.lens);
  const rawUid = [
    rawScope.userId,
    rawScope.authorId,
    rawScope.authored?.authorId,
    U.asObject(rawScope.author)?.id,
    rawScope.author,
  ].find((v): v is string => isString(v) && v.length > 0);
  const rawOpts = rawScope.rawOptions ?? (rawScope as OptRec);
  const scope: CoreEditorViewScope = {
    ...rawScope,
    lens: normLens,
    rawOptions: rawOpts,
    ...(rawUid !== undefined && { userId: rawUid }),
  };
  const parentCtl = EDITOR_INTERNALS.get(parentEditor);
  const rootEd = unwrapParentEditor(parentCtl?.parentEditor ?? parentEditor);
  const rootCtl = EDITOR_INTERNALS.get(rootEd) ?? parentCtl;
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentCtl?.getViewScopeChain?.() ?? []),
    scope,
  ];
  const rawSess = () => rootCtl?.getRawSession();
  let destroyed = false;
  let retired = false;
  let localRo = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  let explicitUid: string | undefined;
  let proposeRoot: string | undefined;
  let staticDoc: DocumentValue | undefined;
  let staticAuth: CoreEditorViewScope['projectAuthored'];
  const lenses: NormalizedLens[] = [];
  const lensSkipCaps = new Set<symbol>();
  for (let i = 0; i < scopeChain.length; i += 1) {
    const it = scopeChain[i];
    const last = i === scopeChain.length - 1;
    if (isString(it.root) && it.root) scopedRoot = normalizeRoot(it.root);
    else if (last) scopedRoot = proposeRoot;
    if (!last && parseViewAuthored(it).proposeOnly && scopedRoot) {
      proposeRoot = scopedRoot;
    }
    if (isString(it.userId) && it.userId) explicitUid = it.userId;
    if (it.projectAuthored) staticAuth = it.projectAuthored;
    const cand = it.document ?? it.rawOptions?.document;
    if (isRec(cand) && Array.isArray(cand.children)) {
      staticDoc = cand as unknown as DocumentValue;
    }
    const nl = last ? normLens : normalizeLensOption(it.lens);
    if (nl) {
      lenses.push(nl);
      if (nl.capabilityId) lensSkipCaps.add(nl.capabilityId);
    }
  }
  const anyRoLens = lenses.some((l) => l.readOnly);
  const parsedAuth = parseViewAuthored(scope);
  const isProposeOnly = parsedAuth.proposeOnly;
  const authSlotKey = `${scopedRoot ?? ''}|${parsedAuth.key}`;
  let localAuth: OptAuth =
    (localRo === true && parsedAuth.initial !== undefined
      ? LAST_AUTHORED.get(rootEd)?.get(authSlotKey)
      : undefined) ?? parsedAuth.initial;
  const activeAuth = () =>
    localAuth ?? VIEW_AUTHORED_CONTROLLERS.get(parentEditor)?.getView();
  const activeProjMode = (): ProjMode | undefined => {
    const a = activeAuth();
    if (a !== undefined) return a.preview;
    for (let i = scopeChain.length - 1; i >= 0; i -= 1) {
      const m = scopeChain[i].projectionMode;
      if (m === 'accepted' || m === 'proposed') return m;
    }
    return undefined;
  };
  const isStoredAuth = () => {
    const a = activeAuth();
    return a?.intent !== undefined && a.preview === undefined;
  };
  const hasActiveProj = () =>
    Boolean(
      staticDoc ||
      activeProjMode() ||
      (localRo === true && isStoredAuth()) ||
      lenses.length
    );
  const hasReadProj = () => hasActiveProj() || isStoredAuth();
  const scopedUid = explicitUid ?? parentEditor.userId;
  const checks = new Set<EditorAdmissionCheck>();
  const cleanups = new Set<() => void>();
  const stateSubs = new Set<() => void>();
  const commitSubs = new Set<(c: Commit) => void>();
  const track = (unsub: () => void): (() => void) => {
    const d = () => {
      if (cleanups.delete(d)) unsub();
    };
    cleanups.add(d);
    return d;
  };
  const parentDead = () =>
    Boolean(
      parentCtl?.isDestroyed() || rootCtl?.isDestroyed() || rawSess()?.destroyed
    );
  const isDead = () => destroyed || parentDead();
  const isReadOnly = (incLens = true, ignoreHost?: unknown): boolean => {
    if (
      destroyed ||
      retired ||
      (incLens && anyRoLens) ||
      staticDoc !== undefined ||
      localRo === true ||
      localViewing === true
    ) {
      return true;
    }
    const host = (
      incLens ? VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) : undefined
    ) as { readonly isReadOnly: () => boolean } | undefined;
    return Boolean(
      (host && host !== ignoreHost && host.isReadOnly()) ||
      (parentCtl?.isReadOnly
        ? parentCtl.isReadOnly(ignoreHost)
        : readStateOf(parentEditor).readOnly)
    );
  };
  const isBlocked = (incLens = true) =>
    isDead() || isReadOnly(incLens) || Boolean(rootCtl?.isReadOnlyGuarded());
  const getPlugins = (): CompiledPlugins =>
    rootCtl?.getPlugins() ?? parentEditor.state.plugins;
  const getSchema = () => rootCtl?.getSchema() ?? parentEditor.state.schema;
  const getCaps = () => rootCtl?.getCapabilities?.() ?? [];
  const getHookMask = () => rootCtl?.getHookMask?.() ?? 0;
  const getAuthPort = () =>
    rootEd.getPort(AuthoredPolicyPort) as AuthoredPortShape | undefined;
  const normScopedRoot = (r?: string) => normalizeRoot(r) ?? scopedRoot;
  const gateCheck: EditorAdmissionCheck = (draft) => {
    for (const l of lenses) {
      const res = l.checkWrite(draft);
      if (!res || res.allow) continue;
      if (!rootCtl?.isDryRun()) {
        const err = l.createLensError?.(
          res.reason ?? `Lens "${l.name}" denied write.`,
          res.reason ?? 'LENS_WRITE_DENIED'
        );
        if (err) throw err;
      }
      return res;
    }
    for (const c of [...checks]) {
      const res = c(draft);
      if (
        res === false ||
        (isRec(res) && (!res.allow || (res as { ok?: unknown }).ok === false))
      ) {
        return res;
      }
    }
    return { allow: true };
  };

  let cache:
    | [
        InternalSession,
        number,
        number,
        CompiledPlugins,
        ReadView,
        DocumentValue,
      ]
    | null = null;
  const notifyViewState = () => {
    for (const l of [...stateSubs]) l();
  };
  const projectRaw = (
    val: DocumentValue,
    sel: Selection | null,
    marks: Readonly<OptRec> | null,
    sess: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const caps = getCaps();
    const mode = activeProjMode();
    const ap = getAuthPort();
    const baseSkip =
      !mode && !isStoredAuth()
        ? lensSkipCaps
        : new Set([...lensSkipCaps, AUTHORED_CAPABILITY_ID]);
    const allSkip = extraSkip?.size
      ? new Set([...baseSkip, ...extraSkip])
      : baseSkip;
    const rawView = toReadView(val, sel, marks);
    const runCaps = (v: ReadView, deferAuth: boolean) => {
      const s = deferAuth
        ? new Set([...allSkip, AUTHORED_CAPABILITY_ID])
        : allSkip;
      let cur =
        v === rawView &&
        rootCtl &&
        val === sess.valueRef &&
        sel === sess.selection &&
        marks === sess.storedMarks
          ? rootCtl.projectRawReadView(s.size ? s : undefined)
          : (rootCtl
              ?.getCapRuntime?.()
              ?.runReadProjectionCaps(sess, v, caps, s) ?? v);
      for (const l of lenses) {
        const doc = l.projectValue(viewToDocumentValue(cur));
        cur = toReadView(
          doc,
          l.projectSelection
            ? l.projectSelection(
                cur.selection,
                cur,
                doc,
                sess,
                l.blockParent?.(cur.children)
              )
            : projectPlainLensSelection(cur.selection, cur, doc, sess),
          cur.storedMarks
        );
      }
      return cur;
    };
    const skipAuth = Boolean(extraSkip?.has(AUTHORED_CAPABILITY_ID));
    const curView = ap?.projectViewDoc
      ? ap.projectViewDoc(
          val,
          rawView,
          sel,
          marks,
          mode,
          lenses,
          staticAuth,
          runCaps,
          sess,
          skipAuth
        )
      : mode && staticAuth && !skipAuth
        ? runCaps(
            toReadView(
              staticAuth(viewToDocumentValue(rawView), mode),
              sel,
              marks
            ),
            false
          )
        : runCaps(rawView, false);
    preserveDocProjectedNodeKeys(val, curView, (a, b) =>
      sess.copyNodeKey(a, b)
    );
    return curView;
  };
  const resolveTxWrap = () =>
    lenses.find((l) => l.projectTransaction)?.projectTransaction ??
    scopeChain.find((it) => it.projectTransaction)?.projectTransaction ??
    getAuthPort()?.projectTransaction;
  const lensErrFactory = () =>
    lenses.find((l) => isFn(l.createLensError))?.createLensError;

  const runInWriteGate = <T>(fn: () => T): T => {
    const suggest =
      isProposeOnly ||
      (scopedUid
        ? rootEd.getPort(SyncPolicyPort)?.getActorAccess?.(scopedUid)
        : undefined) === 'suggest';
    const active =
      activeAuth() ?? (suggest ? { intent: 'propose' } : undefined);
    const ap = active || explicitUid ? getAuthPort() : undefined;
    const txWrap = resolveTxWrap();
    const runCore = (): T => {
      const exec = () => {
        if (!hasActiveProj() || !rootCtl || !txWrap) return fn();
        const errFn = lensErrFactory();
        if (errFn) VIEW_LENS_ERROR_FACTORIES.set(view, errFn);
        return rootCtl.runWithTxProjector(
          {
            projectView: (doc, sel, marks) =>
              projectRaw(doc, sel, marks, rootCtl.getRawSession()),
            txEditor: view,
            wrap: txWrap,
          },
          fn
        );
      };
      return ap?.runInViewGate
        ? ap.runInViewGate(exec, explicitUid, active)
        : suggest
          ? rootCtl
            ? rootCtl.runWithAdmissionCheck(
                (draft) =>
                  draft.steps.some(isMeaningfulDocStep)
                    ? { allow: false, reason: 'propose-only' }
                    : { allow: true },
                exec
              )
            : withEditorReadOnlyGuard(rootEd, exec)
          : exec();
    };
    return (lenses.length || checks.size) && rootCtl
      ? rootCtl.runWithAdmissionCheck(gateCheck, runCore)
      : runCore();
  };

  const getProjectedRead = (): ReadView => {
    const raw = isDead() ? undefined : rawSess();
    if (!raw || raw.destroyed) return DESTROYED_READ_VIEW;
    if (!staticDoc && !hasReadProj()) {
      return (
        parentCtl?.projectRawReadView() ??
        rootCtl?.projectRawReadView() ??
        DESTROYED_READ_VIEW
      );
    }
    const curP = getPlugins();
    if (
      cache &&
      cache[3] === curP &&
      (staticDoc ||
        (cache[0] === raw &&
          cache[1] === raw.version &&
          cache[2] === raw.readEpoch))
    ) {
      return cache[4];
    }
    const rv = staticDoc
      ? projectRaw(staticDoc, null, null, raw)
      : projectRaw(raw.valueRef, raw.selection, raw.storedMarks, raw);
    cache = [
      raw,
      raw.version,
      raw.readEpoch,
      curP,
      rv,
      viewToDocumentValue(rv),
    ];
    return rv;
  };
  const fieldRestr = lenses.some(
    (l) =>
      l.definition?.stateFields === 'deny' ||
      Array.isArray(l.definition?.stateFields)
  );
  const isStateFieldAllowed = (key: string | undefined): boolean =>
    lenses.every((l) => {
      const sf = l.definition?.stateFields;
      return (
        sf !== 'deny' &&
        (!Array.isArray(sf) || Boolean(key && sf.includes(key)))
      );
    });
  const sanitizeCommit = (commit: Commit | null): Commit | null => {
    const raw = commit && hasActiveProj() ? rawSess() : undefined;
    if (!commit || !raw) return commit;
    const b = projectRaw(commit.before, commit.selectionBefore, null, raw);
    const a = projectRaw(
      commit.after,
      commit.selectionAfter,
      raw.storedMarks,
      raw
    );
    return {
      ...commit,
      after: viewToDocumentValue(a),
      before: viewToDocumentValue(b),
      ...(fieldRestr && {
        dirtyStateKeys: commit.dirtyStateKeys.filter(isStateFieldAllowed),
        effects: commit.effects.filter((ef) => {
          const k = isRec(ef.type) && isString(ef.type.key) ? ef.type.key : '';
          return !k.startsWith('state:') || isStateFieldAllowed(k.slice(6));
        }),
      }),
      selectionAfter: a.selection,
      selectionBefore: b.selection,
      steps: EMPTY_STEPS,
    };
  };
  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    hasActiveProj() && rootCtl && resolveTxWrap()
      ? fn
      : scopedRoot !== undefined
        ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot, view))
        : (rawTx) => fn(wrapSurfaceTransaction(rawTx, view));
  const withActor = <T>(fn: () => T): T =>
    VIEW_CARET_HOOKS.withActor
      ? VIEW_CARET_HOOKS.withActor(view, fn)
      : withActiveViewActor(rootEd, view, fn);
  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isDead()) return null;
    const txFn = wrapTxFn(fn);
    const ap = getAuthPort();
    const [mergedMeta, proposeGate] = ap?.prepareScopedTx
      ? ap.prepareScopedTx(meta, isProposeOnly, scopedUid, rootEd.userId)
      : [
          scopedUid && !meta?.userId ? { ...meta, userId: scopedUid } : meta,
          undefined,
        ];
    const run = (gate?: EditorAdmissionCheck) =>
      withActor(() =>
        runInWriteGate(() => {
          const go = () => rootEd.tx(txFn, mergedMeta);
          return gate && rootCtl
            ? rootCtl.runWithAdmissionCheck(gate, go)
            : go();
        })
      );
    if (!isBlocked(!anyRoLens)) return run(rootCtl ? proposeGate : undefined);
    if (!rootCtl || rootCtl.isReadOnlyGuarded()) return null;
    return run((draft) => {
      const m = draft.meta as OptRec;
      return draft.steps.some(isMeaningfulDocStep) ||
        m.__hasStoredMarksChange ||
        m.__hasFieldChanges ||
        (Array.isArray(m.effects) && m.effects.length)
        ? { allow: false, reason: 'readOnly' }
        : { allow: true };
    });
  };
  const guardMethod =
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
    const lpLocal = VIEW_LOCAL_PORTS.get(view);
    if (lpLocal?.has(token)) return lpLocal.get(token) as T;
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      const raw = isDead() ? undefined : rawSess()?.getPort(HistoryReplayPort);
      if (!raw) return undefined;
      const wf = (raw as { readonly wrapForView?: (...a: any[]) => unknown })
        .wrapForView;
      if (wf) {
        return wf(
          wrapPlainPort,
          view,
          isBlocked,
          hasActiveProj,
          activeProjMode,
          isDead,
          track,
          runInWriteGate
        ) as T;
      }
      const adm =
        <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
        (...args: A): R =>
          isBlocked() || hasActiveProj() || !fn
            ? fb
            : runInWriteGate(() => fn.apply(raw, args));
      const gate =
        (fn: (o?: Readonly<OptRec>) => boolean, w: boolean) =>
        (o?: Readonly<OptRec>) =>
          !isBlocked() &&
          (w ? runInWriteGate(() => fn.call(raw, o)) : fn.call(raw, o));
      const { subscribe: sub, toJSON: toJ } = raw;
      const ov: OptRec = {
        canRedo: gate(raw.canRedo, false),
        canUndo: gate(raw.canUndo, false),
        clear: adm(raw.clear, undefined),
        recordEffect: adm(raw.recordEffect, undefined),
        redo: gate(raw.redo, true),
        register: adm(
          (raw as unknown as OptRec).register as (
            ...a: unknown[]
          ) => () => void,
          NOOP
        ),
        undo: gate(raw.undo, true),
        ...(raw.restore && { restore: adm(raw.restore, false) }),
        ...(sub && {
          subscribe: (l: () => void) =>
            isDead() ? NOOP : track(sub(() => !isDead() && l())),
        }),
        ...(toJ && {
          toJSON: () =>
            hasActiveProj()
              ? { redos: [], schema: {}, undos: [], version: 9 }
              : toJ(),
        }),
      };
      return wrapPlainPort(raw, ov) as unknown as T;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>)) {
      const lp = rootEd.getPort(LockPolicyPort);
      return !lp
        ? undefined
        : scopedRoot === undefined
          ? (wrapPlainPort(lp, {}, guardMethod) as unknown as T)
          : ({
              isPathLocked: (p: Path, r?: string, o?: OptRec) =>
                lp.isPathLocked(p, r ?? scopedRoot, o),
              isRootLocked: (r?: string) => lp.isRootLocked(r ?? scopedRoot),
            } as unknown as T);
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
          activeAuth,
          isProposeOnly,
          isBlocked,
          runInWriteGate
        ) as T;
      }
    }
    return wrapPlainPort(rawPort, {}, guardMethod);
  };
  const histMeta =
    (meta: { readonly merge?: boolean; readonly save?: boolean }) =>
    (fn: () => void) => {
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
  const pSess = () => parentEditor.getSession();
  const sessionOrParent = () => rawSess() ?? (pSess() as InternalSession);
  const retireView = (): void => {
    if (retired) return;
    retired = true;
    setEditorViewComposing(view, false);
    VIEW_LOCAL_PORTS.delete(view);
    cache = null;
    for (const fn of [...cleanups]) bestEffort(fn);
    for (const c of [cleanups, checks, stateSubs, commitSubs]) c.clear();
    VIEW_CARET_HOOKS.unregister?.(rootEd, view);
  };
  const destroyView = () => {
    retireView();
    destroyed = true;
  };
  const viewSession = {
    destroy: destroyView,
    detach: destroyView,
    get epoch() {
      return pSess().epoch;
    },
    get id() {
      return `${pSess().id}:view`;
    },
    get storedMarks() {
      return rawSess()?.storedMarks ?? null;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : ctl.getDocValue()),
  };
  const subscribeCommit = (
    sub: Editor['subscribe'],
    listener: (c: Commit) => void
  ) => {
    if (retired || parentDead()) return NOOP;
    commitSubs.add(listener);
    const unsub = sub((commit) => {
      const safe = isDead() ? null : sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    return track(() => {
      commitSubs.delete(listener);
      unsub();
    });
  };
  const notifyViewAuthoredChanged = () => {
    cache = null;
    if (isDead()) return;
    notifyViewState();
    if (!commitSubs.size) return;
    const rv = getProjectedRead();
    const vc = buildCommit(
      viewToDocumentValue(rv),
      rv.selection,
      rawSess()?.version ?? 0,
      'read:invalidate',
      {},
      { hasFieldUpdates: true }
    );
    for (const l of [...commitSubs]) l(vc);
  };
  const trackAnchor = <T extends AnchorHandle | RangeAnchorHandle>(
    create: () => T
  ): T => {
    if (isDead()) return INERT_ANCHOR as unknown as T;
    const h = create();
    return {
      ...h,
      destroy: track(h.destroy),
      read: () => (isDead() ? null : h.read()),
    };
  };

  const ctl: EditorSurfaceRuntime &
    EditorInternalControls & {
      readonly getView: () => OptAuth;
      readonly isProposeOnly: () => boolean;
      readonly setView: (next: OptAuth) => void;
    } = {
    admissionChecks: checks,
    allowReadOnlyLensTx: anyRoLens,
    getActiveProjectionMode: activeProjMode,
    getCapabilities: getCaps,
    getDocValue: () => {
      if (isDead()) return DESTROYED_DOC_VALUE;
      if (!hasReadProj()) return readStateOf(parentEditor).doc;
      getProjectedRead();
      return cache?.[5] ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: () => getGuardedPort(HistoryReplayPort),
    getHookMask,
    getLastCommit,
    getLastRefusal: () => rootCtl?.getLastRefusal?.(),
    getPlugins,
    getProjectedRead,
    getRawSession: sessionOrParent,
    getSchema,
    getSchemaConfig: () => rootCtl?.getSchemaConfig?.(),
    getSession: sessionOrParent,
    getView: activeAuth,
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: retired || anyRoLens ? true : localRo,
      root: scopedRoot,
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: isDead,
    ...(lenses.length ? { isStateFieldAllowed } : {}),
    isDryRun: () => Boolean(rootCtl?.isDryRun()),
    isFocused: () => {
      if (isDead()) return false;
      const dom = VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) as
        | { readonly isFocused?: () => boolean }
        | undefined;
      return Boolean(
        localFocused ||
        (dom ? dom.isFocused?.() : getSurfaceRuntime(parentEditor)?.isFocused())
      );
    },
    isProjected: () =>
      hasReadProj() ||
      Boolean(scopedRoot) ||
      Boolean(
        rootCtl
          ?.getCapRuntime?.()
          ?.hasActiveReadProjection(getCaps(), getHookMask(), (t) =>
            parentEditor.getPort(t)
          )
      ),
    isProposeOnly: () => isProposeOnly,
    isReadOnly: (ignoreHost?: unknown) => isReadOnly(true, ignoreHost),
    isReadOnlyGuarded: () => Boolean(rootCtl?.isReadOnlyGuarded()),
    isView: true,
    isViewing: () =>
      localViewing ?? Boolean(getSurfaceRuntime(parentEditor)?.isViewing()),
    isWriteBlocked: () => isBlocked(),
    notifyViewState,
    parentEditor: rootEd,
    projectRawReadView: (skip) => {
      if (!skip?.size) return getProjectedRead();
      const raw = rawSess();
      return !raw || isDead()
        ? DESTROYED_READ_VIEW
        : projectRaw(raw.valueRef, raw.selection, raw.storedMarks, raw, skip);
    },
    registerAdmissionCheck: (c) => {
      if (isBlocked() || hasActiveProj()) return NOOP;
      checks.add(c);
      return track(() => checks.delete(c));
    },
    retireView,
    rootName: () => scopedRoot,
    runReadOnlyGuarded: (fn) => withEditorReadOnlyGuard(rootEd, fn),
    runReadTransaction: (src, fn) =>
      (
        rootCtl ?? U.failErr('Cannot read a detached editor view')
      ).runReadTransaction(src, (tx) =>
        fn(scopedRoot ? wrapRootScopedTransaction(tx, scopedRoot) : tx)
      ),
    runWithAdmissionCheck: (c, fn) =>
      rootCtl ? rootCtl.runWithAdmissionCheck(c, fn) : fn(),
    runWithTxProjector: (p, fn) =>
      rootCtl ? rootCtl.runWithTxProjector(p, fn) : fn(),
    scopedRoot,
    setFocused: (f) => {
      localFocused = f;
    },
    setView: (next) => {
      if (isProposeOnly && next?.intent !== 'propose') {
        U.failErr('Cannot change authored mode on a propose-only view.');
      }
      const norm: OptAuth = !next
        ? undefined
        : next.preview !== undefined
          ? { preview: next.preview }
          : { intent: next.intent ?? 'edit' };
      if (
        localAuth?.intent === norm?.intent &&
        localAuth?.preview === norm?.preview
      ) {
        return;
      }
      localAuth = norm;
      const init = parsedAuth.initial;
      if (norm && localRo !== true && init !== undefined) {
        const slots = U.getOrInit(LAST_AUTHORED, rootEd, () => new Map());
        if (norm.intent === init.intent && norm.preview === init.preview) {
          slots.delete(authSlotKey);
        } else slots.set(authSlotKey, norm);
      }
      notifyViewAuthoredChanged();
    },
    setViewFlags: (p) => {
      const nextRo = 'readOnly' in p ? anyRoLens || p.readOnly : localRo;
      const nextF = p.focused ?? localFocused;
      const nextV = 'viewing' in p ? p.viewing : localViewing;
      if (
        nextF === localFocused &&
        nextRo === localRo &&
        nextV === localViewing
      ) {
        return;
      }
      localFocused = nextF;
      localRo = nextRo;
      localViewing = nextV;
      notifyViewAuthoredChanged();
    },
    subscribeChange: (ev, l) =>
      subscribeCommit((n) => rootCtl?.subscribeChange(ev, n) ?? NOOP, l),
    subscribeViewState: (l) => {
      if (retired) return NOOP;
      stateSubs.add(l);
      const unsubP = parentCtl?.subscribeViewState(l);
      return track(() => {
        stateSubs.delete(l);
        unsubP?.();
      });
    },
    tx: scopedTx,
    withoutMerging: histMeta({ merge: false }),
    withoutSaving: histMeta({ save: false }),
  };

  const viewBase = Object.defineProperty(
    {
      anchor: <T = any>(t: any, o?: OptRec) => {
        if (isDead()) return { release: () => null, resolve: () => null };
        const a = parentEditor.anchor<T>(
          t,
          scopedRoot && !o?.root ? { ...o, root: scopedRoot } : o
        );
        const untrack = track(() => {
          a.release();
        });
        return {
          ...a,
          release: () => {
            const finalValue = isDead() ? null : a.resolve();
            untrack();
            return finalValue;
          },
          resolve: (ed?: any) => (isDead() ? null : a.resolve(ed)),
        };
      },
      applySteps: (steps, meta) =>
        isBlocked()
          ? null
          : withActor(() =>
              runInWriteGate(() => rootEd.applySteps(steps, meta))
            ),
      attach: (lazy) => {
        if (!isBlocked() && !hasActiveProj()) parentEditor.attach(lazy);
      },
      can: (fn) =>
        isBlocked() ? false : runInWriteGate(() => rootEd.can(wrapTxFn(fn))),
      createAnchor: (p, r) =>
        trackAnchor(() => rootEd.createAnchor(p, normScopedRoot(r))),
      createRangeAnchor: (a, f, r) =>
        trackAnchor(() => rootEd.createRangeAnchor(a, f, normScopedRoot(r))),
      destroy: destroyView,
      get editor() {
        return lenses.length ? view : parentEditor;
      },
      getPort: getGuardedPort,
      getSession: () => viewSession,
      id: parentEditor.id,
      install: (...plugins) => parentEditor.install(...plugins),
      key: Object.assign(
        (n?: Descendant | Path) => {
          const raw = !n || destroyed ? undefined : rawSess();
          if (!raw) return parentEditor.key.id;
          const target = Array.isArray(n)
            ? getNodeAtDoc(ctl.getDocValue(), n, scopedRoot)
            : n;
          return target
            ? String(raw.getNodeKey(target))
            : (null as unknown as string);
        },
        { id: parentEditor.key.id }
      ),
      lastCommit: getLastCommit,
      options: rawOpts,
      subscribe: (l) => subscribeCommit(rootEd.subscribe, l),
      subscribeCommit: (l) =>
        subscribeCommit((n) => rootEd.subscribeCommit(n), l),
      swapSession: (next) =>
        isBlocked() || hasActiveProj()
          ? viewSession
          : parentEditor.swapSession(next),
      tx: scopedTx,
      update: createEditorUpdate(
        scopedTx,
        () => isBlocked() || rootCtl?.getLastRefusal?.() !== undefined,
        () => {
          if (isBlocked(false)) {
            U.failErr('Cannot update a read-only editor view.');
          }
          return true;
        },
        true
      ),
    } satisfies Omit<EditorView, 'state' | '~state' | 'userId'>,
    'userId',
    {
      configurable: false,
      enumerable: true,
      value: scopedUid,
      writable: false,
    }
  ) as unknown as Omit<EditorView, 'state' | '~state'>;

  const view: EditorView = attachSurfaceReaderProps(
    viewBase,
    ctl,
    rawSess,
    getSchema,
    getPlugins,
    (next) => {
      if (isDead()) return;
      if (hasActiveProj() || isBlocked()) {
        throw makeLensError(
          'Cannot setPlugins() on a lensed or read-only view.',
          'LENS_RECONFIGURE_FORBIDDEN',
          lensErrFactory()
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
      const sel = ctl.getProjectedRead().selection;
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
    cache = null;
    return true;
  });
  SURFACE_RUNTIMES.set(view, ctl);
  EDITOR_INTERNALS.set(view, ctl);
  VIEW_AUTHORED_CONTROLLERS.set(view, ctl);
  if (!staticDoc) {
    const pres = EDITOR_PRESENTATIONS.get(parentEditor);
    if (pres) EDITOR_PRESENTATIONS.set(view, pres);
  }
  return view;
}

/** Returns the underlying runtime editor, throwing `LENS_OWNER_ESCAPE` if called on a lensed view. */
export const getEditorRuntimeOwner = (editor: Editor): Editor =>
  resolveRootEditor(editor);
