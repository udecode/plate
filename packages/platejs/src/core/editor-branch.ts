import { chunkedFromArray, createChunkedDocValue } from './chunk-list';
import { cloneDocument, cloneRecords, cloneValue } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  clearBranchSourceMeta,
  EDITOR_INTERNALS,
  EMPTY_CHILDREN,
  getRawSession,
  setBranchSourceMeta,
  SPECULATIVE_TX_HOOKS,
  unwrapParentEditor,
} from './commit-pipeline';
import { createEditor, setEditorReadOnly } from './editor';
import type { Editor, EditorAdmissionCheck } from './editor-types';
import type { Plugin } from './facet';
import { capabilityFacet } from './facets';
import { compilePlugins } from './plugin';
import { copyPluginStores } from './plugin-stores';
import { asObject, getOrInit, isFunction, isString } from './plugin-utils';
import { HOOK_BEFORE_COMMIT, HOOK_PROJECT_READ } from './ports';
import type {
  DecorationSource,
  EditorBranch,
  SpeculativeLane,
  SpeculativeLaneAnchor,
  SpeculativeLaneSnapshot,
} from './public-types';
import { nodeGet, nodeKey, valueGet } from './queries/roots';
import { selectionGet } from './queries/selection';
import { validateRecordSets } from './schema';
import {
  createDocumentSession,
  type InternalSession,
  runCollectingFirstError,
} from './session';
import { mapPath, mapPoint, normalizeMappedRoot } from './step-mapping';
import { getTxDraft } from './tx-internal';
import type { Transaction } from './tx-types';
import type { DocumentValue, Point, Step } from './types';

const { freeze } = Object;
const NOOP = () => {};
let branchCounter = 0;

/** Creates an isolated, independent branch editor preserving state/guards without double-projection or activate() side effects. */
export function createCoreBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  branchCounter += 1;
  let destroyed = false;
  const srcEd = isString(editorOrId) ? undefined : editorOrId;
  const opts = asObject(valueOrOptions);
  const optId = isString(opts?.id) && opts.id ? opts.id : undefined;
  const id = isString(editorOrId)
    ? editorOrId
    : (optId ?? `branch_${editorOrId.id}_${branchCounter}`);
  const src = srcEd ? EDITOR_INTERNALS.get(srcEd) : undefined;
  const root = srcEd
    ? EDITOR_INTERNALS.get(src?.parentEditor ?? srcEd)
    : undefined;
  const scope = src?.getViewScopeChain?.() ?? [];
  const lenses = scope.flatMap((s) => (s.lens ? [s.lens] : []));
  const isProj = Boolean(
    src?.isView && scope.some((s) => s.lens || s.projectionMode)
  );
  const rawS = src?.getRawSession();
  const explicit =
    opts && Array.isArray(opts.children)
      ? (opts as unknown as DocumentValue)
      : undefined;
  if (srcEd && explicit) {
    validateRecordSets(explicit.records, srcEd.state.schema.validateRecord);
  }
  const srcVal = !srcEd
    ? { children: [] }
    : isProj || !rawS
      ? valueGet(srcEd)
      : rawS.valueRef;
  const val = cloneDocument(explicit ?? srcVal);
  const branchPlugins: Plugin[] = [];
  const guards: EditorAdmissionCheck[] = [];
  const rawPlugins = srcEd
    ? (src?.getPlugins?.() ?? root?.getPlugins?.() ?? srcEd.state.plugins)
        .rawPlugins
    : [];
  for (const p of rawPlugins) {
    if (asObject(p)?.key === 'sync') continue;
    const caps = isProj ? compilePlugins([p]).getFacet(capabilityFacet) : [];
    if (!caps.some((c) => (c.hookMask & HOOK_PROJECT_READ) !== 0)) {
      branchPlugins.push(p);
      continue;
    }
    if (!rawS || caps.some((c) => c.id === AUTHORED_CAPABILITY_ID)) continue;
    for (const c of caps) {
      const g =
        (c.hookMask & HOOK_BEFORE_COMMIT) !== 0
          ? rawS.capabilityInstances.get(c.id)?.beforeCommit
          : undefined;
      if (g) guards.push(g);
    }
  }
  const branchS = createDocumentSession(val, {
    id: `${id}_session`,
  }) as InternalSession;
  if (!val.children?.length) {
    branchS.valueRef = createChunkedDocValue(
      chunkedFromArray([]),
      val.roots && cloneValue(val.roots),
      val.records && cloneRecords(val.records),
      val.meta && cloneValue(val.meta)
    );
  }
  if (srcEd && rawS) {
    Object.assign(branchS, {
      docVersion: rawS.docVersion,
      selection: cloneValue(isProj ? selectionGet(srcEd) : rawS.selection),
      storedMarks: cloneValue(rawS.storedMarks),
      version: rawS.version,
    });
    for (const [f, v] of rawS.stateFields) {
      branchS.stateFields.set(f, cloneValue(v));
    }
  }
  const branchEd = createEditor({
    elementIdServices: src?.idService ?? root?.idService,
    id,
    plugins: branchPlugins,
    session: branchS,
    skipPluginActivation: Boolean(srcEd),
    userId: isString(opts?.userId) ? opts.userId : srcEd?.userId,
  });
  if (srcEd) {
    copyPluginStores(srcEd, branchEd);
    if (!explicit && rawS) {
      setBranchSourceMeta(branchEd, {
        baseValue: val,
        isProjectedView: isProj,
        sourceSessionId: rawS.id,
      });
    }
    const dst = EDITOR_INTERNALS.get(branchEd);
    if (dst) {
      for (const c of root?.admissionChecks ?? []) dst.admissionChecks.add(c);
      if (src && src !== root) {
        for (const c of src.admissionChecks) dst.admissionChecks.add(c);
      }
      for (const g of guards) dst.admissionChecks.add(g);
      for (const l of lenses) dst.admissionChecks.add((d) => l.checkWrite(d));
    }
    if (
      srcEd.state.readOnly ||
      lenses.some((l) => l.readOnly) ||
      opts?.readOnly === true
    ) {
      setEditorReadOnly(branchEd, true);
    }
  }
  const baseDestroy = branchEd.destroy;
  Object.assign(branchEd, {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clearBranchSourceMeta(branchEd);
      baseDestroy.call(branchEd);
    },
  });
  return Object.defineProperty(branchEd, 'value', {
    configurable: true,
    enumerable: true,
    get: () => (destroyed ? { children: [] } : valueGet(branchEd)),
  }) as unknown as EditorBranch;
}

/** Forks an isolated EditorBranch from an editor or document value. */
export const createBranch = (
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch => createCoreBranch(editorOrId, valueOrOptions);

type Snap<T = any, M = any> = SpeculativeLaneSnapshot<T, M>;
type Notifier = () => void;
type LaneEntry = {
  readonly lane: SpeculativeLane<any, any>;
  readonly onDocSteps: ((steps: readonly Step[]) => Notifier | null) | null;
  readonly retire: (remove?: boolean) => Notifier | null;
};
type PendingTx = {
  readonly drafts: Map<object, Snap>;
  readonly opening: Map<string, LaneEntry>;
  readonly ops: Array<() => Notifier | null>;
};
type LaneReg = {
  cached: readonly Snap[] | null;
  readonly captured: Map<number, PendingTx>;
  draftPending: WeakMap<object, PendingTx>;
  readonly lanes: Map<string, LaneEntry>;
  readonly owners: Set<Editor>;
};
const SESSION_REGS =
  /*#__PURE__*/
  new WeakMap<object, LaneReg>();
const EDITOR_SUBS =
  /*#__PURE__*/
  new WeakMap<Editor, Set<Notifier>>();
const EMPTY_LANES = EMPTY_CHILDREN as unknown as readonly Snap[];
let laneSeq = 0;
let laneTxSeq = 0;

const isDocStep = (s: Step) =>
  s.kind !== 'setSelection' && s.kind !== 'setMeta' && s.kind !== 'recordOp';
const retireAll = (entries: Iterable<LaneEntry>) =>
  [...entries].map((e) => e.retire()).filter(Boolean) as Notifier[];
const remapAnchor = (
  a: SpeculativeLaneAnchor,
  steps: readonly Step[]
): SpeculativeLaneAnchor | null => {
  const r = normalizeMappedRoot(a.root);
  const mp = (p: readonly number[]) =>
    steps.reduce<readonly number[] | null>(
      (c, s) => (c ? mapPath(c, s, r) : null),
      p
    );
  if (a.kind === 'point') {
    const g = a.association === 'backward' ? -1 : 1;
    const at = steps.reduce<Point | null>(
      (c, s) => (c ? mapPoint(c, s, r, g) : null),
      a.at
    );
    return !at ? null : at === a.at ? a : freeze({ ...a, at });
  }
  if (a.kind === 'block') {
    const at = mp(a.at);
    return !at ? null : at === a.at ? a : freeze({ ...a, at });
  }
  const from = mp(a.from);
  const to = from && mp(a.to);
  if (!from || !to) return null;
  return from === a.from && to === a.to ? a : freeze({ ...a, from, to });
};
const ownerSubs = (reg: LaneReg) => {
  const out: Notifier[] = [];
  for (const o of reg.owners) {
    if (EDITOR_INTERNALS.get(o)?.isDestroyed()) reg.owners.delete(o);
    else out.push(...(EDITOR_SUBS.get(o) ?? []));
  }
  return out;
};
const getLaneReg = (editor: Editor): LaneReg => {
  const owner = unwrapParentEditor(editor);
  const raw = getRawSession(owner) as InternalSession;
  const reg = getOrInit(SESSION_REGS, raw, () => {
    const c: LaneReg = {
      cached: EMPTY_LANES,
      captured: new Map(),
      draftPending: new WeakMap(),
      lanes: new Map(),
      owners: new Set([owner]),
    };
    SPECULATIVE_TX_HOOKS.set(raw, {
      captureCommitToken: (draft) => {
        if (!draft) return 0;
        const p = c.draftPending.get(draft);
        if (!p) return 0;
        c.draftPending.delete(draft);
        laneTxSeq += 1;
        c.captured.set(laneTxSeq, p);
        return laneTxSeq;
      },
      commitStandalone: (draft) => {
        if (!draft) return false;
        const p = c.draftPending.get(draft);
        if (!p) return false;
        c.draftPending.delete(draft);
        const ns = p.ops.map((f) => f()).filter(Boolean) as Notifier[];
        if (!ns.length) return true;
        c.cached = null;
        runCollectingFirstError([...ownerSubs(c), ...ns], (fn) => fn());
        return true;
      },
      hasPending: (draft) => Boolean(draft && c.draftPending.has(draft)),
      onAbort: (draft) => {
        if (!draft) return;
        const p = c.draftPending.get(draft);
        if (!p) return;
        c.draftPending.delete(draft);
        const ns = retireAll(p.opening.values());
        if (ns.length) runCollectingFirstError(ns, (fn) => fn());
      },
      onCommit: (token, commit) => {
        const p = token ? c.captured.get(token) : undefined;
        if (token) c.captured.delete(token);
        const ns = p
          ? (p.ops.map((f) => f()).filter(Boolean) as Notifier[])
          : [];
        const ds = commit?.steps.filter(isDocStep);
        if (ds?.length && c.lanes.size) {
          for (const e of [...c.lanes.values()]) {
            const n =
              !p?.drafts.has(e.lane) && e.onDocSteps ? e.onDocSteps(ds) : null;
            if (n) ns.push(n);
          }
        }
        if (!ns.length) return undefined;
        c.cached = null;
        return [...ownerSubs(c), ...ns];
      },
      onDestroy: (ed) => void c.owners.delete(unwrapParentEditor(ed)),
      onSwap: (swapped) => {
        const dep = unwrapParentEditor(swapped);
        c.owners.add(dep);
        c.captured.clear();
        c.draftPending = new WeakMap();
        const ns = retireAll(c.lanes.values());
        c.lanes.clear();
        c.cached = EMPTY_LANES;
        const subs = ownerSubs(c);
        c.owners.delete(dep);
        try {
          runCollectingFirstError([...subs, ...ns], (fn) => fn());
        } catch {
          // isolate swap errors
        }
      },
    });
    return c;
  });
  reg.owners.add(owner);
  return reg;
};

/** Opens a speculative editing lane for staging and reviewing provisional edits. */
export function openSpeculativeLane<
  TTail = any,
  TMeta extends Record<string, unknown> = Record<string, unknown>,
>(
  editor: Editor,
  idOrOptions:
    | string
    | (Partial<SpeculativeLaneSnapshot<TTail, TMeta>> & {
        readonly onConflict?: string;
        readonly tx?: Transaction;
        readonly [key: string]: unknown;
      }) = 'speculative'
): SpeculativeLane<TTail, TMeta> {
  const owner = unwrapParentEditor(editor);
  const raw = getRawSession(owner);
  const reg = getLaneReg(owner);
  const opts = asObject(idOrOptions);
  const id = isString(idOrOptions)
    ? idOrOptions
    : isString(opts?.id)
      ? opts.id
      : `speculative-${(laneSeq += 1)}`;
  const rawA = opts?.anchor as SpeculativeLaneAnchor | undefined;
  let anchor = rawA && freeze({ ...rawA });
  if (rawA?.kind === 'point') {
    const root = rawA.root ?? editor.state.root ?? 'main';
    const nr = root === 'main' ? undefined : root;
    const blk = nodeGet(editor, rawA.at.path.slice(0, 1), nr);
    const nk = rawA.nodeKey ?? (blk ? nodeKey(editor, blk, nr) : null);
    anchor = freeze({ ...rawA, nodeKey: nk, root });
  }
  let cur: Snap<TTail, TMeta> = freeze({
    active: true,
    ...(anchor && { anchor }),
    hypothesisTail: (opts?.hypothesisTail ?? '') as TTail,
    id,
    meta: freeze({ ...(asObject(opts?.meta) as TMeta) }),
    ...(opts?.stablePrefix !== undefined && {
      stablePrefix: opts.stablePrefix as TTail,
    }),
    status: 'active' as const,
  });
  const subs = new Set<(s: Snap<TTail, TMeta>) => void>();
  const checkTx = (tx?: Transaction): object => {
    const draft = tx ? getTxDraft(tx) : undefined;
    if (!draft || draft.params.session !== raw) {
      throw new Error('SpeculativeLane tx belongs to a different session.');
    }
    return draft;
  };
  const pend = (tx?: Transaction) => {
    const draft = tx ? getTxDraft(tx) : undefined;
    return draft ? reg.draftPending.get(draft) : undefined;
  };
  const read = (tx?: Transaction): Snap<TTail, TMeta> =>
    (pend(tx)?.drafts.get(lane) as Snap<TTail, TMeta> | undefined) ?? cur;
  const notify: Notifier = () =>
    runCollectingFirstError([...subs], (cb) => cb(cur));
  const drop = () => {
    if (reg.lanes.get(id)?.lane === lane) reg.lanes.delete(id);
  };
  const retire = (remove = false): Notifier | null => {
    if (remove) drop();
    if (cur.status !== 'active') return null;
    cur = freeze({ ...cur, active: false, status: 'aborted' as const });
    return notify;
  };
  const stage = (
    tx: Transaction | undefined,
    snap: Snap<TTail, TMeta>,
    apply: () => Notifier | null,
    entry?: LaneEntry
  ) => {
    if (!tx) {
      const n = apply();
      if (!n) return;
      reg.cached = null;
      runCollectingFirstError([...ownerSubs(reg), n], (fn) => fn());
      return;
    }
    const draft = checkTx(tx);
    let p = reg.draftPending.get(draft);
    if (!p) {
      p = { drafts: new Map(), opening: new Map(), ops: [] };
      reg.draftPending.set(draft, p);
    }
    if (entry) {
      p.opening.get(id)?.retire();
      p.opening.set(id, entry);
    }
    p.drafts.set(lane, snap);
    p.ops.push(apply);
  };
  const transition = (
    tx: Transaction | undefined,
    next: Snap<TTail, TMeta>,
    done?: () => void
  ) => {
    stage(tx, next, () => {
      if (cur.status !== 'active') return null;
      cur = next;
      done?.();
      return notify;
    });
    return next;
  };
  const finish = (
    status: 'aborted' | 'committed',
    o?: { readonly meta?: Partial<TMeta>; readonly tx?: Transaction }
  ) => {
    const b = read(o?.tx);
    const meta = o?.meta ? freeze({ ...b.meta, ...o.meta }) : b.meta;
    return transition(
      o?.tx,
      freeze({ ...b, active: false, meta, status }),
      drop
    );
  };
  const conflict = isString(opts?.onConflict) ? opts.onConflict : undefined;
  const onDocSteps: LaneEntry['onDocSteps'] =
    conflict === 'abort'
      ? () => retire(true)
      : conflict === 'remap'
        ? (steps) => {
            if (cur.status !== 'active' || !cur.anchor) return null;
            const nextA = remapAnchor(cur.anchor, steps);
            if (nextA === cur.anchor) return null;
            if (!nextA) return retire(true);
            cur = freeze({ ...cur, anchor: nextA });
            return notify;
          }
        : null;
  const lane: SpeculativeLane<TTail, TMeta> = {
    abort: (o) => finish('aborted', o),
    commit: (o) => finish('committed', o),
    promote: (o) => {
      checkTx(o.tx);
      const b = read(o.tx);
      const inTx = pend(o.tx)?.opening.get(id)?.lane;
      const alive =
        b.status === 'active' &&
        (inTx ? inTx === lane : reg.lanes.get(id)?.lane === lane);
      if (!alive) return { status: 'aborted' as const };
      if (o.history === 'new-batch') {
        o.tx.tags.add('history-push');
        o.tx.tags.add('history-isolate');
        (o.tx as { history?: { isolate?: () => void } }).history?.isolate?.();
      }
      o.apply(o.tx, { payload: b.hypothesisTail });
      finish('committed', { tx: o.tx });
      return { status: 'staged' as const };
    },
    revise: (patch, o) => {
      const b = read(o?.tx);
      const p = isString(patch) ? { hypothesisTail: patch as TTail } : patch;
      const next: Snap<TTail, TMeta> = freeze({
        ...b,
        ...(p.anchor && { anchor: freeze({ ...p.anchor }) }),
        ...(p.hypothesisTail !== undefined && {
          hypothesisTail: p.hypothesisTail,
        }),
        ...(p.meta && { meta: freeze({ ...b.meta, ...p.meta }) }),
        ...(p.stablePrefix !== undefined && { stablePrefix: p.stablePrefix }),
      });
      return transition(o?.tx, next);
    },
    snapshot: read,
    subscribe: (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
  const entry: LaneEntry = { lane, onDocSteps, retire };
  const open = () => {
    const prev = reg.lanes.get(id);
    const prevN = prev && prev.lane !== lane ? prev.retire() : null;
    reg.lanes.set(id, entry);
    if (!prevN) return notify;
    return () => {
      prevN();
      notify();
    };
  };
  stage(opts?.tx as Transaction | undefined, cur, open, entry);
  return lane;
}

type SpecDecoCfg<W, T> = {
  readonly filter?: (s: Snap<T>) => boolean;
  readonly id?: string;
  readonly lane?: SpeculativeLane<T>;
  readonly render?: (s: Snap<T>) => W;
  readonly [k: string]: unknown;
};
const regOf = (editor?: Editor) =>
  editor && SESSION_REGS.get(getRawSession(unwrapParentEditor(editor)));

/** Creates a decoration source rendering previews from speculative editing lanes. */
export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  arg: SpeculativeLane<TTail> | SpecDecoCfg<TWidget, TTail>
): DecorationSource {
  const isLane = 'snapshot' in arg && isFunction(arg.snapshot);
  const cfg = isLane ? undefined : (arg as SpecDecoCfg<TWidget, TTail>);
  const fixed = isLane ? (arg as SpeculativeLane<TTail>) : cfg?.lane;
  const filter = cfg && isFunction(cfg.filter) ? cfg.filter : undefined;
  const render = cfg && isFunction(cfg.render) ? cfg.render : undefined;
  const read = (ctx?: { readonly editor?: Editor }) =>
    (fixed ? [fixed.snapshot()] : getSpeculativeLanes(ctx?.editor))
      .filter((s) => s.active && (!filter || filter(s)))
      .map((s) => {
        const a = s.anchor;
        const pt: Point =
          a?.kind === 'point'
            ? a.at
            : { offset: 0, path: a?.kind === 'block' ? [...a.at, 0] : [0, 0] };
        const attrs: Record<string, string> = { 'data-speculative-id': s.id };
        if (isString(s.hypothesisTail)) {
          attrs['data-speculative-tail'] = s.hypothesisTail;
        }
        return {
          anchor: pt,
          attributes: attrs,
          focus: pt,
          key: `speculative:${s.id}`,
          kind: render ? ('widget' as const) : ('mark' as const),
          range: { anchor: pt, focus: pt },
          ...(render && { widget: render(s) }),
        };
      });
  return Object.assign(read, {
    getDecorations: read,
    id: cfg && isString(cfg.id) ? cfg.id : fixed?.snapshot().id,
    observe: (ctx: {
      readonly editor?: Editor;
      readonly refresh: () => void;
    }) =>
      fixed
        ? fixed.subscribe(ctx.refresh)
        : ctx.editor
          ? subscribeSpeculativeLanes(ctx.editor, ctx.refresh)
          : NOOP,
    read,
    subscribe: (fn: Notifier) => (fixed ? fixed.subscribe(fn) : NOOP),
  });
}

/** Returns active speculative lane snapshots registered on an editor. */
export const getSpeculativeLanes = (editor?: Editor): readonly Snap[] => {
  const reg = regOf(editor);
  if (!reg?.lanes.size) return EMPTY_LANES;
  if (!reg.cached) {
    const out = [...reg.lanes.values()]
      .map((e) => e.lane.snapshot())
      .filter((s) => s.status === 'active');
    reg.cached = out.length ? freeze(out) : EMPTY_LANES;
  }
  return reg.cached;
};
/** Looks up an active speculative lane snapshot by ID. */
export const getSpeculativeLane = <T = any, M = Record<string, unknown>>(
  editor: Editor,
  id: string,
  tx?: Transaction
): Snap<T, M> | null => {
  const s = regOf(editor)?.lanes.get(id)?.lane.snapshot(tx) as Snap<T, M>;
  return s?.status === 'active' ? s : null;
};
/** Subscribes to speculative lane changes on an editor. */
export const subscribeSpeculativeLanes = (
  editor: Editor,
  listener: Notifier
): Notifier => {
  const owner = unwrapParentEditor(editor);
  const set = getOrInit(EDITOR_SUBS, owner, () => new Set());
  set.add(listener);
  getLaneReg(owner);
  return () => void set.delete(listener);
};
/** Creates a transaction marker promoting a speculative lane into the document. */
export const speculativePromotion = (
  laneId: string
): Readonly<{ kind: 'speculative-promotion'; laneId: string }> =>
  freeze({ kind: 'speculative-promotion' as const, laneId });
