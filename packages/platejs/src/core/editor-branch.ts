import { chunkedFromArray, createChunkedDocValue } from './chunk-list';
import { cloneDocument, cloneRecords, cloneValue } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  clearBranchSourceMeta,
  EDITOR_INTERNALS,
  setBranchSourceMeta,
  SPECULATIVE_TX_HOOKS,
} from './commit-pipeline';
import { createEditor, setEditorReadOnly } from './editor';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import type { Plugin } from './facet';
import { capabilityFacet } from './facets';
import { compilePlugins } from './plugin';
import { copyPluginStores } from './plugin-stores';
import {
  asObject,
  isFunction,
  isObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import { HOOK_BEFORE_COMMIT, HOOK_PROJECT_READ } from './ports';
import type {
  Decoration,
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
import type { DocumentValue, Point } from './types';

const { freeze } = Object;
let branchCounter = 0;

const makeBranchSession = (val: DocumentValue, id: string): InternalSession => {
  const s = createDocumentSession(val, {
    id: `${id}_session`,
  }) as InternalSession;
  if (!val.children?.length) {
    s.valueRef = createChunkedDocValue(
      chunkedFromArray([]),
      val.roots ? cloneValue(val.roots) : undefined,
      val.records ? cloneRecords(val.records) : undefined,
      val.meta ? cloneValue(val.meta) : undefined
    );
  }
  return s;
};

/** Creates an isolated, independent branch editor preserving state/guards without double-projection or activate() side effects. */
export function createCoreBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  branchCounter += 1;
  let destroyed = false;
  let id: string;
  let branchEditor: Editor;

  if (isString(editorOrId)) {
    id = editorOrId;
    const raw = valueOrOptions as DocumentValue | undefined;
    const val: DocumentValue = raw?.children
      ? cloneDocument(raw)
      : { children: [] };
    branchEditor = createEditor({
      id,
      plugins: [],
      session: makeBranchSession(val, id),
    });
  } else {
    const opts = asObject(valueOrOptions);
    id = nonEmptyString(opts?.id) ?? `branch_${editorOrId.id}_${branchCounter}`;
    const userId = isString(opts?.userId) ? opts.userId : editorOrId.userId;
    const src = EDITOR_INTERNALS.get(editorOrId);
    const scope = src?.getViewScopeChain?.() ?? [];
    const lenses = scope
      .map((s) => s.lens)
      .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
    const isProj = Boolean(
      src?.isView && scope.some((s) => Boolean(s.lens || s.projectionMode))
    );
    const rawSession = src?.getRawSession();
    const explicit =
      opts && Array.isArray(opts.children)
        ? (opts as unknown as DocumentValue)
        : undefined;
    if (explicit) {
      validateRecordSets(
        explicit.records,
        editorOrId.state.schema.validateRecord
      );
    }
    const val = cloneDocument(
      explicit ??
        (isProj || !rawSession ? valueGet(editorOrId) : rawSession.valueRef)
    );
    const root = EDITOR_INTERNALS.get(src?.parentEditor ?? editorOrId);
    const { rawPlugins } =
      src?.getPlugins?.() ?? root?.getPlugins?.() ?? editorOrId.state.plugins;
    const branchPlugins: Plugin[] = [];
    const guards: EditorAdmissionCheck[] = [];
    for (const p of rawPlugins) {
      if (isObj(p) && p.key === 'sync') continue;
      if (isProj) {
        const caps = compilePlugins([p]).getFacet(capabilityFacet);
        if (caps.some((c) => (c.hookMask & HOOK_PROJECT_READ) !== 0)) {
          if (
            rawSession &&
            !caps.some((c) => c.id === AUTHORED_CAPABILITY_ID)
          ) {
            for (const c of caps) {
              const g =
                (c.hookMask & HOOK_BEFORE_COMMIT) !== 0
                  ? rawSession.capabilityInstances.get(c.id)?.beforeCommit
                  : undefined;
              if (g) guards.push(g);
            }
          }
          continue;
        }
      }
      branchPlugins.push(p);
    }
    const branchSession = makeBranchSession(val, id);
    if (rawSession) {
      branchSession.docVersion = rawSession.docVersion;
      branchSession.version = rawSession.version;
      branchSession.selection = cloneValue(
        isProj ? selectionGet(editorOrId) : rawSession.selection
      );
      branchSession.storedMarks = cloneValue(rawSession.storedMarks);
      for (const [f, v] of rawSession.stateFields) {
        branchSession.stateFields.set(f, cloneValue(v));
      }
    }
    branchEditor = createEditor({
      elementIdServices: src?.idService ?? root?.idService,
      id,
      plugins: branchPlugins,
      session: branchSession,
      skipPluginActivation: true,
      userId,
    });
    copyPluginStores(editorOrId, branchEditor);
    if (!explicit && rawSession) {
      setBranchSourceMeta(branchEditor, {
        isProjectedView: isProj,
        sourceSessionId: rawSession.id,
      });
    }
    const dst = EDITOR_INTERNALS.get(branchEditor);
    if (dst) {
      for (const c of [
        ...(root?.admissionChecks ?? []),
        ...(src && src !== root ? src.admissionChecks : []),
        ...guards,
        ...lenses.map(
          (l): EditorAdmissionCheck =>
            (d) =>
              l.checkWrite(d)
        ),
      ]) {
        dst.admissionChecks.add(c);
      }
    }
    if (
      editorOrId.state.readOnly ||
      lenses.some((l) => l.readOnly) ||
      opts?.readOnly === true
    ) {
      setEditorReadOnly(branchEditor, true);
    }
  }

  const baseDestroy = branchEditor.destroy;
  return Object.defineProperties(
    branchEditor as unknown as Record<string, unknown>,
    {
      destroy: {
        configurable: true,
        enumerable: true,
        value: () => {
          if (destroyed) return;
          destroyed = true;
          clearBranchSourceMeta(branchEditor);
          baseDestroy();
        },
        writable: true,
      },
      id: { configurable: true, enumerable: true, value: id, writable: false },
      value: {
        configurable: true,
        enumerable: true,
        get: (): DocumentValue =>
          destroyed
            ? { children: [] }
            : (valueGet(branchEditor) as DocumentValue),
      },
    }
  ) as unknown as EditorBranch;
}

/** Forks an isolated EditorBranch from an editor or document value. */
export const createBranch = (
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch => createCoreBranch(editorOrId, valueOrOptions);

type Snap<T = any, M = any> = SpeculativeLaneSnapshot<T, M>;
type Notifier = () => void;
type PendingTx = {
  captured: boolean;
  readonly drafts: Map<object, Snap>;
  readonly ops: Array<() => Notifier | null>;
  readonly token: number;
};
type LaneEntry = {
  readonly lane: SpeculativeLane<any, any>;
  readonly retire: () => Notifier | null;
};
type LaneReg = {
  activeToken: number | null;
  cached: readonly Snap[] | null;
  readonly lanes: Map<string, LaneEntry>;
  readonly owners: Set<Editor>;
  readonly pending: Map<number, PendingTx>;
};

const SESSION_REGS =
  /*#__PURE__*/
  new WeakMap<object, LaneReg>();
const EDITOR_SUBS =
  /*#__PURE__*/
  new WeakMap<Editor, Set<Notifier>>();
const EMPTY_LANES: readonly Snap[] =
  /*#__PURE__*/
  freeze([]);
const LANE_TX_FIELD =
  /*#__PURE__*/
  freeze({
    initial: () => 0,
    name: 'speculative.tx',
  });
let laneSeq = 0;
let laneTxSeq = 0;

const laneOwner = (editor: Editor): Editor => {
  let cur = editor;
  for (let i = 0; i < 16; i += 1) {
    const p = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!p || p === cur) break;
    cur = p;
  }
  return cur;
};

const sessionOf = (owner: Editor): object =>
  EDITOR_INTERNALS.get(owner)?.getRawSession() ?? owner.getSession();

const ownerSubs = (reg: LaneReg): Notifier[] => {
  const out: Notifier[] = [];
  for (const o of reg.owners) {
    const s = EDITOR_SUBS.get(o);
    if (s) out.push(...s);
  }
  return out;
};

const getLaneReg = (editor: Editor): LaneReg => {
  const owner = laneOwner(editor);
  const raw = sessionOf(owner) as {
    readonly stateFields?: { get: (f: object) => number };
  };
  const existing = SESSION_REGS.get(raw);
  if (existing) {
    existing.owners.add(owner);
    return existing;
  }
  const reg: LaneReg = {
    activeToken: null,
    cached: EMPTY_LANES,
    lanes: new Map(),
    owners: new Set([owner]),
    pending: new Map(),
  };
  SESSION_REGS.set(raw, reg);
  SPECULATIVE_TX_HOOKS.set(raw, {
    captureCommitToken: () => {
      const t = raw.stateFields?.get(LANE_TX_FIELD) ?? 0;
      const p = t ? reg.pending.get(t) : undefined;
      if (!p || p.captured) return 0;
      p.captured = true;
      if (reg.activeToken === t) reg.activeToken = null;
      return t;
    },
    onAbort: () => {
      if (reg.activeToken === null) return;
      reg.pending.delete(reg.activeToken);
      reg.activeToken = null;
    },
    onCommit: (token) => {
      const p = token ? reg.pending.get(token) : undefined;
      if (!p) return undefined;
      reg.pending.delete(token);
      if (reg.activeToken === token) reg.activeToken = null;
      const ns: Notifier[] = [];
      for (const op of p.ops) {
        const n = op();
        if (n) ns.push(n);
      }
      if (!ns.length) return undefined;
      reg.cached = null;
      return [...ownerSubs(reg), ...ns];
    },
    onSwap: (swapped) => {
      reg.owners.add(laneOwner(swapped));
      reg.pending.clear();
      reg.activeToken = null;
      const ns: Notifier[] = [];
      for (const { retire } of [...reg.lanes.values()]) {
        const n = retire();
        if (n) ns.push(n);
      }
      reg.lanes.clear();
      reg.cached = EMPTY_LANES;
      try {
        runCollectingFirstError([...ownerSubs(reg), ...ns], (fn) => fn());
      } catch {
        // isolate swap errors
      }
    },
  });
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
    | Readonly<{
        readonly anchor?: SpeculativeLaneAnchor;
        readonly hypothesisTail?: TTail;
        readonly id?: string;
        readonly meta?: TMeta;
        readonly onConflict?: string;
        readonly stablePrefix?: TTail;
        readonly tx?: object;
        readonly [key: string]: unknown;
      }> = 'speculative'
): SpeculativeLane<TTail, TMeta> {
  const reg = getLaneReg(editor);
  const opts = asObject(idOrOptions);
  const id = isString(idOrOptions)
    ? idOrOptions
    : isString(opts?.id)
      ? opts.id
      : `speculative-${(laneSeq += 1)}`;
  const rawAnchor = opts?.anchor as SpeculativeLaneAnchor | undefined;
  let anchor: SpeculativeLaneAnchor | undefined = rawAnchor
    ? freeze({ ...rawAnchor })
    : undefined;
  if (rawAnchor?.kind === 'point') {
    const root = rawAnchor.root ?? editor.state.root ?? 'main';
    const nr = root === 'main' ? undefined : root;
    const blk = nodeGet(editor, rawAnchor.at.path.slice(0, 1), nr);
    anchor = freeze({
      ...rawAnchor,
      nodeKey: rawAnchor.nodeKey ?? (blk ? nodeKey(editor, blk, nr) : null),
      root,
    });
  }
  let cur: Snap<TTail, TMeta> = freeze({
    active: true,
    ...(anchor ? { anchor } : {}),
    hypothesisTail: (opts?.hypothesisTail ?? '') as TTail,
    id,
    meta: freeze({ ...(asObject(opts?.meta) as TMeta) }),
    ...(opts?.stablePrefix !== undefined
      ? { stablePrefix: opts.stablePrefix as TTail }
      : {}),
    status: 'active' as const,
  });
  const subs = new Set<(s: Snap<TTail, TMeta>) => void>();
  const read = (tx?: object): Snap<TTail, TMeta> => {
    const t = tx
      ? ((tx as { getField?: (f: object) => number }).getField?.(
          LANE_TX_FIELD
        ) ?? 0)
      : 0;
    return (t ? reg.pending.get(t)?.drafts.get(lane) : undefined) ?? cur;
  };
  const notify = (): Notifier => () => {
    const s = cur;
    runCollectingFirstError([...subs], (cb) => cb(s));
  };
  const stage = (
    tx: object | undefined,
    snap: Snap<TTail, TMeta>,
    apply: () => Notifier | null
  ) => {
    if (!tx) {
      const n = apply();
      if (n) {
        reg.cached = null;
        runCollectingFirstError([...ownerSubs(reg), n], (fn) => fn());
      }
      return;
    }
    const tf = tx as {
      getField?: (f: object) => number;
      setField?: (f: object, v: number) => void;
    };
    let t = tf.getField?.(LANE_TX_FIELD) ?? 0;
    let p = t ? reg.pending.get(t) : undefined;
    if (!p || p.captured) {
      laneTxSeq += 1;
      t = laneTxSeq;
      tf.setField?.(LANE_TX_FIELD, t);
      p = { captured: false, drafts: new Map(), ops: [], token: t };
      reg.pending.set(t, p);
    }
    reg.activeToken = t;
    p.drafts.set(lane, snap);
    p.ops.push(apply);
  };
  const finish = (
    status: 'aborted' | 'committed',
    o?: { readonly meta?: Partial<TMeta>; readonly tx?: object }
  ) => {
    const b = read(o?.tx);
    const next: Snap<TTail, TMeta> = freeze({
      ...b,
      active: false,
      meta: o?.meta ? freeze({ ...b.meta, ...o.meta }) : b.meta,
      status,
    });
    stage(o?.tx, next, () => {
      if (cur.status !== 'active') return null;
      cur = next;
      if (reg.lanes.get(id)?.lane === lane) reg.lanes.delete(id);
      return notify();
    });
    return next;
  };
  const lane: SpeculativeLane<TTail, TMeta> = {
    abort: (o) => finish('aborted', o),
    commit: (o) => finish('committed', o),
    promote: (o) => {
      const b = read(o.tx);
      if (b.status !== 'active') return { status: 'aborted' as const };
      if (o.history === 'new-batch') {
        const txA = o.tx as {
          history?: { isolate?: () => void };
          tags?: { add: (t: string) => void };
        };
        txA.tags?.add('history-push');
        txA.tags?.add('history-isolate');
        txA.history?.isolate?.();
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
        ...(p.anchor ? { anchor: freeze({ ...p.anchor }) } : {}),
        ...(p.hypothesisTail !== undefined
          ? { hypothesisTail: p.hypothesisTail }
          : {}),
        ...(p.meta ? { meta: freeze({ ...b.meta, ...p.meta }) } : {}),
        ...(p.stablePrefix !== undefined
          ? { stablePrefix: p.stablePrefix }
          : {}),
      });
      stage(o?.tx, next, () => {
        if (cur.status !== 'active') return null;
        cur = next;
        return notify();
      });
      return next;
    },
    snapshot: read,
    subscribe: (cb) => {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
  };
  const retire = (): Notifier | null => {
    if (cur.status !== 'active') return null;
    cur = freeze({ ...cur, active: false, status: 'aborted' as const });
    return notify();
  };
  stage(opts?.tx as object | undefined, cur, () => {
    reg.lanes.set(id, { lane, retire });
    return notify();
  });
  return lane;
}

/** Creates a decoration source rendering previews from speculative editing lanes. */
export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  arg:
    | SpeculativeLane<TTail>
    | {
        readonly filter?: (s: Snap<TTail>) => boolean;
        readonly id?: string;
        readonly lane?: SpeculativeLane<TTail>;
        readonly render?: (s: Snap<TTail>) => TWidget;
        readonly [k: string]: unknown;
      }
): DecorationSource {
  const isLane = 'snapshot' in arg && isFunction(arg.snapshot);
  const fixed = isLane
    ? (arg as SpeculativeLane<TTail>)
    : (arg.lane as SpeculativeLane<TTail> | undefined);
  const filter = !isLane && isFunction(arg.filter) ? arg.filter : undefined;
  const render = !isLane && isFunction(arg.render) ? arg.render : undefined;
  const read = (ctx?: { readonly editor?: Editor }): readonly Decoration[] => {
    const snaps = fixed
      ? [fixed.snapshot()]
      : ctx?.editor
        ? getSpeculativeLanes(ctx.editor)
        : EMPTY_LANES;
    const out: Decoration[] = [];
    for (const s of snaps) {
      if (!s.active || (filter && !filter(s))) continue;
      const a = s.anchor;
      const pt: Point =
        a?.kind === 'point'
          ? a.at
          : { offset: 0, path: a?.kind === 'block' ? [...a.at, 0] : [0, 0] };
      out.push({
        anchor: pt,
        attributes: {
          'data-speculative-id': s.id,
          ...(isString(s.hypothesisTail)
            ? { 'data-speculative-tail': s.hypothesisTail }
            : {}),
        },
        focus: pt,
        key: `speculative:${s.id}`,
        kind: render ? 'widget' : 'mark',
        range: { anchor: pt, focus: pt },
        ...(render ? { widget: render(s) } : {}),
      });
    }
    return out;
  };
  return Object.assign((ctx?: { readonly editor?: Editor }) => read(ctx), {
    getDecorations: read,
    id: !isLane && isString(arg.id) ? arg.id : fixed?.snapshot().id,
    observe: (ctx: {
      readonly editor?: Editor;
      readonly refresh: () => void;
    }) =>
      fixed
        ? fixed.subscribe(() => ctx.refresh())
        : ctx.editor
          ? subscribeSpeculativeLanes(ctx.editor, () => ctx.refresh())
          : () => {},
    read,
    subscribe: (fn: Notifier) => (fixed ? fixed.subscribe(fn) : () => {}),
  });
}

/** Returns all active speculative editing lane snapshots registered on an editor. */
export const getSpeculativeLanes = (editor?: Editor): readonly Snap[] => {
  if (!editor) return EMPTY_LANES;
  const reg = SESSION_REGS.get(sessionOf(laneOwner(editor)));
  if (!reg || reg.lanes.size === 0) return EMPTY_LANES;
  if (!reg.cached) {
    const out: Snap[] = [];
    for (const { lane } of reg.lanes.values()) {
      const s = lane.snapshot();
      if (s.status === 'active') out.push(s);
    }
    reg.cached = out.length > 0 ? freeze(out) : EMPTY_LANES;
  }
  return reg.cached;
};

/** Looks up an active speculative editing lane snapshot by ID. */
export const getSpeculativeLane = <
  TTail = any,
  TMeta = Record<string, unknown>,
>(
  editor: Editor,
  id: string,
  tx?: object
): Snap<TTail, TMeta> | null => {
  const entry = SESSION_REGS.get(sessionOf(laneOwner(editor)))?.lanes.get(id);
  const s = entry?.lane.snapshot(tx) as Snap<TTail, TMeta> | undefined;
  return s?.status === 'active' ? s : null;
};

/** Subscribes to changes in the set or state of speculative lanes on an editor. */
export const subscribeSpeculativeLanes = (
  editor: Editor,
  listener: Notifier
): Notifier => {
  const owner = laneOwner(editor);
  let set = EDITOR_SUBS.get(owner);
  if (!set) {
    set = new Set();
    EDITOR_SUBS.set(owner, set);
  }
  set.add(listener);
  getLaneReg(owner);
  return () => {
    set.delete(listener);
  };
};

/** Creates a transaction marker promoting a speculative lane into the document. */
export const speculativePromotion = (
  laneId: string
): Readonly<{ kind: 'speculative-promotion'; laneId: string }> =>
  freeze({ kind: 'speculative-promotion' as const, laneId });
