import type { Descendant, Editor, NodeKey, Point } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';

export type CopilotLaneAnchor = Readonly<{
  association?: 'backward' | 'forward';
  at: Point;
  deletion?: 'drop' | 'keep';
  kind: 'point';
  nodeKey?: NodeKey | null;
  root?: string;
  side?: number;
}>;

export type CopilotLaneSnapshot<
  TTail = readonly Descendant[],
  TMeta = Record<string, unknown>,
> = Readonly<{
  active: boolean;
  anchor: CopilotLaneAnchor;
  hypothesisTail: TTail;
  id: string;
  meta: TMeta;
  status: 'aborted' | 'active' | 'committed' | 'stale';
}>;

export interface CopilotSpeculativeLane<
  TTail = readonly Descendant[],
  TMeta = Record<string, unknown>,
> {
  readonly abort: (opts?: {
    readonly meta?: Partial<TMeta>;
    readonly tx?: object;
  }) => CopilotLaneSnapshot<TTail, TMeta>;
  readonly commit: (opts?: {
    readonly meta?: Partial<TMeta>;
    readonly tx?: object;
  }) => CopilotLaneSnapshot<TTail, TMeta>;
  readonly flush: () => void;
  readonly promote: (opts: {
    readonly apply: (targetTx: any, ctx: Readonly<{ payload: TTail }>) => void;
    readonly history?: string;
    readonly selection?: string;
    readonly tx: object;
  }) => Readonly<{ status: 'aborted' | 'staged' }>;
  readonly revise: (
    patch: {
      readonly anchor?: CopilotLaneAnchor;
      readonly hypothesisTail?: TTail;
      readonly meta?: Partial<TMeta>;
    },
    opts?: { readonly tx?: object }
  ) => CopilotLaneSnapshot<TTail, TMeta>;
  readonly snapshot: () => CopilotLaneSnapshot<TTail, TMeta>;
  readonly subscribe: (
    listener: (snap: CopilotLaneSnapshot<TTail, TMeta>) => void
  ) => () => void;
}

interface EditorLaneRegistry {
  readonly activeTokens: Set<number>;
  readonly draftCleanups: Array<() => void>;
  readonly lanes: Map<string, CopilotSpeculativeLane<any, any>>;
  readonly pendingTxOps: Map<number, Array<() => void>>;
}

const REGISTRIES = new WeakMap<Editor, EditorLaneRegistry>();

export function resolveCopilotOwnerEditor(editor: Editor): Editor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

const COPILOT_LANE_TX_FIELD = Object.freeze({
  initial: () => 0,
  name: 'copilot.lane.tx',
});
let copilotLaneTxSeq = 0;

function readRawTxToken(tx: object): number {
  const { getField } = tx as {
    readonly getField?: (f: typeof COPILOT_LANE_TX_FIELD) => number;
  };
  return typeof getField === 'function' ? getField(COPILOT_LANE_TX_FIELD) : 0;
}

export function readCopilotTxToken(editor: Editor, tx: object): number | null {
  const reg = REGISTRIES.get(resolveCopilotOwnerEditor(editor));
  if (!reg) return null;
  const tok = readRawTxToken(tx);
  return tok > 0 && reg.activeTokens.has(tok) ? tok : null;
}

export function ensureCopilotTxToken(editor: Editor, tx: object): number {
  const reg = getRegistry(editor);
  const existing = readRawTxToken(tx);
  if (existing > 0 && reg.activeTokens.has(existing)) {
    return existing;
  }
  copilotLaneTxSeq += 1;
  const next = copilotLaneTxSeq;
  const { setField } = tx as {
    readonly setField?: (f: typeof COPILOT_LANE_TX_FIELD, v: number) => void;
  };
  if (typeof setField === 'function') {
    setField(COPILOT_LANE_TX_FIELD, next);
  }
  reg.activeTokens.add(next);
  return next;
}

function getRegistry(editor: Editor): EditorLaneRegistry {
  const owner = resolveCopilotOwnerEditor(editor);
  let reg = REGISTRIES.get(owner);
  if (!reg) {
    reg = {
      activeTokens: new Set(),
      draftCleanups: [],
      lanes: new Map(),
      pendingTxOps: new Map(),
    };
    REGISTRIES.set(owner, reg);
  }
  return reg;
}

export function flushCopilotLaneTxOps(editor: Editor): void {
  const owner = resolveCopilotOwnerEditor(editor);
  const reg = REGISTRIES.get(owner);
  if (!reg) return;
  const readField = (
    owner.read as {
      readonly getField?: (f: typeof COPILOT_LANE_TX_FIELD) => number;
    }
  ).getField;
  const committedToken =
    typeof readField === 'function' ? readField(COPILOT_LANE_TX_FIELD) : null;
  const ops =
    committedToken !== null && committedToken > 0
      ? reg.pendingTxOps.get(committedToken)
      : undefined;
  const cleanups = reg.draftCleanups.splice(0);
  reg.pendingTxOps.clear();
  reg.activeTokens.clear();
  for (const cleanup of cleanups) cleanup();
  if (ops) {
    for (const op of ops) op();
  }
}

export function scheduleCopilotAfterCommit(
  editor: Editor,
  tx: object,
  fn: () => void
): void {
  const reg = getRegistry(editor);
  const token = ensureCopilotTxToken(editor, tx);
  let list = reg.pendingTxOps.get(token);
  if (!list) {
    list = [];
    reg.pendingTxOps.set(token, list);
  }
  list.push(fn);
}

export function getCopilotSpeculativeLane<
  TTail = readonly Descendant[],
  TMeta = Record<string, unknown>,
>(editor: Editor, id: string): CopilotLaneSnapshot<TTail, TMeta> | null {
  const lane = REGISTRIES.get(resolveCopilotOwnerEditor(editor))?.lanes.get(id);
  if (!lane) return null;
  const snap = lane.snapshot() as CopilotLaneSnapshot<TTail, TMeta>;
  return snap.status === 'active' ? snap : null;
}

export function readCopilotLaneRoot(
  snap: Readonly<{ readonly anchor?: CopilotLaneAnchor }> | null | undefined
): string | undefined {
  const laneAnchor = snap?.anchor;
  return laneAnchor?.root;
}

export function openCopilotSpeculativeLane<
  TTail = readonly Descendant[],
  TMeta extends Record<string, unknown> = Record<string, unknown>,
>(
  editor: Editor,
  options: Readonly<{
    anchor: CopilotLaneAnchor;
    deferDuringComposition?: boolean;
    hypothesisTail: TTail;
    id: string;
    meta: TMeta;
    onConflict?: string;
    scheduler?: 'microtask' | 'sync';
    tx?: object;
  }>
): CopilotSpeculativeLane<TTail, TMeta> {
  const reg = getRegistry(editor);
  const laneAnchor = options.anchor;
  const root = laneAnchor.root ?? editor.read.view.root() ?? 'main';
  const blockPath = options.anchor.at.path.slice(0, 1);
  const blockNode = editor.read.node(
    blockPath,
    root === 'main' ? undefined : root
  );
  const resolvedNodeKey =
    options.anchor.nodeKey ??
    (blockNode
      ? editor.read.key(blockNode, root === 'main' ? undefined : root)
      : null);

  let currentSnap: CopilotLaneSnapshot<TTail, TMeta> = Object.freeze({
    active: true,
    anchor: Object.freeze({
      ...options.anchor,
      nodeKey: resolvedNodeKey ?? null,
      root,
    }),
    hypothesisTail: options.hypothesisTail,
    id: options.id,
    meta: Object.freeze({ ...options.meta }),
    status: 'active' as const,
  });

  const laneListeners = new Set<
    (snap: CopilotLaneSnapshot<TTail, TMeta>) => void
  >();
  const txDraftSnaps = new Map<number, CopilotLaneSnapshot<TTail, TMeta>>();

  const readSnapForTx = (tx?: object): CopilotLaneSnapshot<TTail, TMeta> => {
    if (!tx) return currentSnap;
    const tok = readCopilotTxToken(editor, tx);
    return (tok !== null ? txDraftSnaps.get(tok) : undefined) ?? currentSnap;
  };

  const setSnapForTx = (
    tx: object,
    snap: CopilotLaneSnapshot<TTail, TMeta>
  ) => {
    const tok = ensureCopilotTxToken(editor, tx);
    txDraftSnaps.set(tok, snap);
    reg.draftCleanups.push(() => {
      txDraftSnaps.delete(tok);
    });
  };

  const emit = () => {
    for (const cb of [...laneListeners]) {
      cb(currentSnap);
    }
  };

  const enqueueOrRun = (tx: object | undefined, op: () => void) => {
    if (tx) {
      const tok = ensureCopilotTxToken(editor, tx);
      let list = reg.pendingTxOps.get(tok);
      if (!list) {
        list = [];
        reg.pendingTxOps.set(tok, list);
      }
      list.push(op);
      return;
    }
    op();
  };

  const lane: CopilotSpeculativeLane<TTail, TMeta> = {
    abort: (opts) => {
      const base = readSnapForTx(opts?.tx);
      const nextSnap: CopilotLaneSnapshot<TTail, TMeta> = Object.freeze({
        ...base,
        active: false,
        meta: Object.freeze({ ...base.meta, ...opts?.meta }),
        status: 'aborted' as const,
      });
      if (opts?.tx) setSnapForTx(opts.tx, nextSnap);
      enqueueOrRun(opts?.tx, () => {
        if (currentSnap.status !== 'active') return;
        currentSnap = nextSnap;
        if (reg.lanes.get(options.id) === lane) {
          reg.lanes.delete(options.id);
        }
        emit();
      });
      return nextSnap;
    },
    commit: (opts) => {
      const base = readSnapForTx(opts?.tx);
      const nextSnap: CopilotLaneSnapshot<TTail, TMeta> = Object.freeze({
        ...base,
        active: false,
        meta: Object.freeze({ ...base.meta, ...opts?.meta }),
        status: 'committed' as const,
      });
      if (opts?.tx) setSnapForTx(opts.tx, nextSnap);
      enqueueOrRun(opts?.tx, () => {
        if (currentSnap.status !== 'active') return;
        currentSnap = nextSnap;
        if (reg.lanes.get(options.id) === lane) {
          reg.lanes.delete(options.id);
        }
        emit();
      });
      return nextSnap;
    },
    flush: () => {
      // Synchronous in this lane implementation
    },
    promote: (opts) => {
      const base = readSnapForTx(opts.tx);
      if (base.status !== 'active') {
        return { status: 'aborted' as const };
      }
      if (opts.history === 'new-batch') {
        const txAny = opts.tx as {
          readonly history?: { readonly isolate?: () => void };
          readonly tags?: { add: (tag: string) => void };
        };
        txAny.tags?.add('history-push');
        txAny.tags?.add('history-isolate');
        txAny.history?.isolate?.();
      }
      opts.apply(opts.tx, { payload: base.hypothesisTail });
      const nextSnap: CopilotLaneSnapshot<TTail, TMeta> = Object.freeze({
        ...base,
        active: false,
        status: 'committed' as const,
      });
      setSnapForTx(opts.tx, nextSnap);
      enqueueOrRun(opts.tx, () => {
        if (currentSnap.status !== 'active') return;
        currentSnap = nextSnap;
        if (reg.lanes.get(options.id) === lane) {
          reg.lanes.delete(options.id);
        }
        emit();
      });
      return { status: 'staged' as const };
    },
    revise: (patch, opts) => {
      const base = readSnapForTx(opts?.tx);
      const nextSnap: CopilotLaneSnapshot<TTail, TMeta> = Object.freeze({
        ...base,
        ...(patch.anchor ? { anchor: Object.freeze({ ...patch.anchor }) } : {}),
        ...(patch.hypothesisTail !== undefined
          ? { hypothesisTail: patch.hypothesisTail }
          : {}),
        ...(patch.meta
          ? { meta: Object.freeze({ ...base.meta, ...patch.meta }) }
          : {}),
      });
      if (opts?.tx) setSnapForTx(opts.tx, nextSnap);
      enqueueOrRun(opts?.tx, () => {
        if (currentSnap.status !== 'active') return;
        currentSnap = nextSnap;
        emit();
      });
      return nextSnap;
    },
    snapshot: () => currentSnap,
    subscribe: (listener) => {
      laneListeners.add(listener);
      return () => {
        laneListeners.delete(listener);
      };
    },
  };

  enqueueOrRun(options.tx, () => {
    reg.lanes.set(options.id, lane);
    emit();
  });

  return lane;
}
