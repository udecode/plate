import {
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorInternalControls,
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  isMeaningfulDocStep,
  SURFACE_RUNTIMES,
  unwrapParentEditor,
  VIEW_CARET_HOOKS,
  viewToDocumentValue,
  withActiveViewActor,
} from './commit-pipeline';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import { type CompiledPlugins, SET_PLUGINS_SYMBOL } from './plugin-core';
import { failErr, isObj, isString } from './plugin-utils';
import {
  DOMHostPort,
  HistoryReplayPort,
  LockPolicyPort,
  type PortToken,
} from './ports';
import { EDITOR_PRESENTATIONS } from './presentation-bindings';
import { buildCommit, createEditorUpdate } from './publish';
import {
  attachSurfaceReaderProps,
  type EditorView,
  readStateOf,
} from './reader';
import { wrapRootScopedTransaction } from './scope-root';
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
import type { Commit, Descendant, Path } from './types';
import { setEditorViewComposing } from './view-composition';
import {
  reviveEditorView,
  VIEW_LOCAL_PORTS,
  VIEW_REVIVERS,
} from './view-local-ports';

const NOOP = () => {};
const INERT_ANCHOR =
  /*#__PURE__*/
  Object.freeze({ destroy: NOOP, id: -1, read: () => null });

/** Lightweight zero-Proxy view for plain `<EditorRoot>` without lenses or authored projection. */
export function createLiteView(
  parentEditor: Editor,
  scope: CoreEditorViewScope = {}
): EditorView {
  const parentCtl = EDITOR_INTERNALS.get(parentEditor);
  const rootEd = unwrapParentEditor(parentCtl?.parentEditor ?? parentEditor);
  const rootCtl = EDITOR_INTERNALS.get(rootEd) ?? parentCtl;
  const rawSess = () => rootCtl?.getRawSession();
  const scopedRoot =
    isString(scope.root) && scope.root
      ? normalizeRoot(scope.root)
      : parentCtl?.scopedRoot;
  const rawOpts = scope.rawOptions ?? (scope as Record<string, unknown>);
  let destroyed = false;
  let retired = false;
  let localRo = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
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
  const isReadOnly = (checkHost = true, ignoreHost?: unknown): boolean => {
    if (destroyed || retired || localRo === true || localViewing === true) {
      return true;
    }
    const host = (
      checkHost ? VIEW_LOCAL_PORTS.get(view)?.get(DOMHostPort) : undefined
    ) as { readonly isReadOnly: () => boolean } | undefined;
    return Boolean(
      (host && host !== ignoreHost && host.isReadOnly()) ||
      (parentCtl?.isReadOnly
        ? parentCtl.isReadOnly(ignoreHost)
        : readStateOf(parentEditor).readOnly)
    );
  };
  const isBlocked = (checkHost = true) =>
    isDead() || isReadOnly(checkHost) || Boolean(rootCtl?.isReadOnlyGuarded());
  const getPlugins = (): CompiledPlugins =>
    rootCtl?.getPlugins() ?? parentEditor.state.plugins;
  const getSchema = () => rootCtl?.getSchema() ?? parentEditor.state.schema;
  const normScopedRoot = (r?: string) => normalizeRoot(r) ?? scopedRoot;
  const notifyViewState = () => {
    for (const l of [...stateSubs]) l();
  };
  const runChecks = <T>(fn: () => T): T => {
    if (!checks.size || !rootCtl) return fn();
    return rootCtl.runWithAdmissionCheck((draft) => {
      for (const c of [...checks]) {
        const res = c(draft);
        if (
          res === false ||
          (isObj(res) && (!res.allow || (res as { ok?: unknown }).ok === false))
        ) {
          return res;
        }
      }
      return { allow: true };
    }, fn);
  };
  const wrapTxFn = (
    fn: Parameters<Editor['tx']>[0]
  ): Parameters<Editor['tx']>[0] =>
    scopedRoot !== undefined
      ? (rawTx) => fn(wrapRootScopedTransaction(rawTx, scopedRoot, view))
      : (rawTx) => fn(wrapSurfaceTransaction(rawTx, view));
  const withActor = <T>(fn: () => T): T =>
    VIEW_CARET_HOOKS.withActor
      ? VIEW_CARET_HOOKS.withActor(view, fn)
      : withActiveViewActor(rootEd, view, fn);
  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isDead()) return null;
    const txFn = wrapTxFn(fn);
    const run = (gate?: EditorAdmissionCheck) =>
      withActor(() =>
        runChecks(() =>
          gate && rootCtl
            ? rootCtl.runWithAdmissionCheck(gate, () => rootEd.tx(txFn, meta))
            : rootEd.tx(txFn, meta)
        )
      );
    if (!isBlocked()) return run();
    if (!rootCtl || rootCtl.isReadOnlyGuarded()) return null;
    return run((draft) => {
      const m = draft.meta as Record<string, unknown>;
      return draft.steps.some(isMeaningfulDocStep) ||
        m.__hasStoredMarksChange ||
        m.__hasFieldChanges ||
        (Array.isArray(m.effects) && m.effects.length)
        ? { allow: false, reason: 'readOnly' }
        : { allow: true };
    });
  };
  const getPort = <T>(token: PortToken<T>): T | undefined => {
    if (destroyed) return undefined;
    const lpLocal = VIEW_LOCAL_PORTS.get(view);
    if (lpLocal?.has(token)) return lpLocal.get(token) as T;
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      const raw = isDead() ? undefined : rawSess()?.getPort(HistoryReplayPort);
      if (!raw) return undefined;
      const g =
        <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
        (...args: A): R =>
          isBlocked() || !fn ? fb : runChecks(() => fn.apply(raw, args));
      return {
        ...raw,
        canRedo: (o?: any) => !isBlocked() && raw.canRedo(o),
        canUndo: (o?: any) => !isBlocked() && raw.canUndo(o),
        clear: g(raw.clear, undefined),
        recordEffect: g(raw.recordEffect, undefined),
        redo: g(raw.redo, false),
        undo: g(raw.undo, false),
        ...(raw.restore && { restore: g(raw.restore, false) }),
        ...(raw.subscribe && {
          subscribe: (l: () => void) =>
            isDead()
              ? NOOP
              : track(raw.subscribe?.(() => !isDead() && l()) ?? NOOP),
        }),
      } as unknown as T;
    }
    if (token === (LockPolicyPort as unknown as PortToken<T>) && scopedRoot) {
      const lp = rootEd.getPort(LockPolicyPort);
      return lp
        ? ({
            isPathLocked: (p: Path, r?: string, o?: any) =>
              lp.isPathLocked(p, r ?? scopedRoot, o),
            isRootLocked: (r?: string) => lp.isRootLocked(r ?? scopedRoot),
          } as unknown as T)
        : undefined;
    }
    if (
      token === (DOMHostPort as unknown as PortToken<T>) &&
      scopedRoot === undefined &&
      readStateOf(parentEditor).root !== undefined
    ) {
      return rootEd.getPort(token);
    }
    return parentEditor.getPort(token);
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
  const pSess = () => parentEditor.getSession();
  const sessionOrParent = () => rawSess() ?? (pSess() as InternalSession);
  const retireView = (): void => {
    if (retired) return;
    retired = true;
    setEditorViewComposing(view, false);
    VIEW_LOCAL_PORTS.delete(view);
    for (const fn of [...cleanups]) bestEffort(fn);
    cleanups.clear();
    checks.clear();
    stateSubs.clear();
    commitSubs.clear();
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
  const subCommit = (
    sub: Editor['subscribe'],
    listener: (c: Commit) => void
  ) => {
    if (retired || parentDead()) return NOOP;
    commitSubs.add(listener);
    const unsub = sub((c) => {
      if (!isDead()) listener(c);
    });
    return track(() => {
      commitSubs.delete(listener);
      unsub();
    });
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
  const getProjectedRead = () =>
    isDead()
      ? DESTROYED_READ_VIEW
      : (parentCtl?.getProjectedRead?.() ?? DESTROYED_READ_VIEW);
  const ctl: EditorSurfaceRuntime & EditorInternalControls = {
    admissionChecks: checks,
    getCapabilities: () => rootCtl?.getCapabilities?.() ?? [],
    getDocValue: () =>
      isDead() ? DESTROYED_DOC_VALUE : readStateOf(parentEditor).doc,
    getEditor: () => view,
    getHistoryPort: () => getPort(HistoryReplayPort),
    getHookMask: () => rootCtl?.getHookMask?.() ?? 0,
    getLastCommit: () => (isDead() ? null : rootEd.lastCommit()),
    getLastRefusal: () => rootCtl?.getLastRefusal?.(),
    getPlugins,
    getProjectedRead,
    getRawSession: sessionOrParent,
    getSchema,
    getSchemaConfig: () => rootCtl?.getSchemaConfig?.(),
    getSession: sessionOrParent,
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: retired ? true : localRo,
      root: scopedRoot,
      viewing: localViewing,
    }),
    getViewScopeChain: () => [
      ...(parentCtl?.getViewScopeChain?.() ?? []),
      scope,
    ],
    isDestroyed: isDead,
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
    isProjected: () => Boolean(scopedRoot || rootCtl?.isProjected?.()),
    isReadOnly: (ignoreHost?: unknown) => isReadOnly(true, ignoreHost),
    isReadOnlyGuarded: () => Boolean(rootCtl?.isReadOnlyGuarded()),
    isView: true,
    isViewing: () =>
      localViewing ?? Boolean(getSurfaceRuntime(parentEditor)?.isViewing()),
    isWriteBlocked: () => isBlocked(),
    notifyViewState,
    parentEditor: rootEd,
    projectRawReadView: (skip) =>
      rootCtl ? rootCtl.projectRawReadView(skip) : getProjectedRead(),
    registerAdmissionCheck: (c) => {
      if (isBlocked()) return NOOP;
      checks.add(c);
      return track(() => checks.delete(c));
    },
    retireView,
    rootName: () => scopedRoot,
    runReadOnlyGuarded: (fn) =>
      rootCtl ? rootCtl.runReadOnlyGuarded(fn) : fn(),
    runReadTransaction: (src, fn) =>
      (
        rootCtl ?? failErr('Cannot read a detached editor view')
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
    setViewFlags: (p) => {
      const nextRo = 'readOnly' in p ? p.readOnly : localRo;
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
    },
    subscribeChange: (ev, l) =>
      subCommit((n) => rootCtl?.subscribeChange(ev, n) ?? NOOP, l),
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
      anchor: <T = any>(t: any, o?: Record<string, unknown>) => {
        if (isDead()) return { release: NOOP, resolve: () => null };
        const a = parentEditor.anchor<T>(
          t,
          scopedRoot && !o?.root ? { ...o, root: scopedRoot } : o
        );
        return {
          ...a,
          release: track(() => a.release()),
          resolve: (ed?: any) => (isDead() ? null : a.resolve(ed)),
        };
      },
      applySteps: (steps, meta) =>
        isBlocked()
          ? null
          : withActor(() => runChecks(() => rootEd.applySteps(steps, meta))),
      attach: (lazy) => {
        if (!isBlocked()) parentEditor.attach(lazy);
      },
      can: (fn) =>
        isBlocked() ? false : runChecks(() => rootEd.can(wrapTxFn(fn))),
      createAnchor: (p, r) =>
        trackAnchor(() => rootEd.createAnchor(p, normScopedRoot(r))),
      createRangeAnchor: (a, f, r) =>
        trackAnchor(() => rootEd.createRangeAnchor(a, f, normScopedRoot(r))),
      destroy: destroyView,
      get editor() {
        return parentEditor;
      },
      getPort,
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
      lastCommit: () => (isDead() ? null : rootEd.lastCommit()),
      options: rawOpts,
      subscribe: (l) => subCommit(rootEd.subscribe, l),
      subscribeCommit: (l) => subCommit((n) => rootEd.subscribeCommit(n), l),
      swapSession: (next) =>
        isBlocked() ? viewSession : parentEditor.swapSession(next),
      tx: scopedTx,
      update: createEditorUpdate(
        scopedTx,
        () => isBlocked() || rootCtl?.getLastRefusal?.() !== undefined,
        () => {
          if (isBlocked(false)) {
            failErr('Cannot update a read-only editor view.');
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
      value: parentEditor.userId,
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
      if (isBlocked()) failErr('Cannot setPlugins() on a read-only view.');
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
    return true;
  });
  SURFACE_RUNTIMES.set(view, ctl);
  EDITOR_INTERNALS.set(view, ctl);
  const pres = EDITOR_PRESENTATIONS.get(parentEditor);
  if (pres) EDITOR_PRESENTATIONS.set(view, pres);
  return view;
}
