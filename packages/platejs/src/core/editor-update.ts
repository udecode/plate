import { cloneValue, getOwn } from './clone';
import type { Command } from './command';
import {
  commandBuilder,
  commandCancelled,
  runCommandBuild,
} from './command-middleware';
import {
  Delete,
  type DeleteInput,
  DeleteSlice,
  InsertBreak,
  InsertNodes,
  InsertText,
  MoveSelection,
  RemoveNodes,
  ReplaceSlice,
  SetNodes,
  ToggleMark,
} from './commands';
import {
  collectChangedNodeKeys,
  type EditorSurfaceRuntime,
  refreshPluginProperties,
  resultSessions,
  withPluginProperties,
} from './commit-pipeline';
import { mergeCommitMeta, resolveCommandName } from './editor-plugins';
import type {
  Editor,
  EditorRead,
  EditorUpdateHelper,
  EditorUpdateResult,
  UpdateContext,
} from './editor-types';
import { isFunction, isObj, isString } from './plugin-utils';
import { reconfigurePlugins, runHistoryMeta } from './queries/editor';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import type { Transaction } from './tx';
import { optRoot } from './tx-utils';
import type {
  Commit,
  CommitChangedSet,
  CommitMeta,
  Descendant,
  DocumentValue,
  Path,
  Step,
} from './types';

const rootOfAt = (v: unknown) =>
  explicitRootOf(v) ?? trySelectionRoot(v as any);

export function runTextDelete(
  rt: EditorSurfaceRuntime,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrOpts?: Path | Record<string, unknown>,
  offset = 0,
  length = 0,
  root = rt.scopedRoot
): Commit | null {
  const cmdInput = (
    Array.isArray(pathOrOpts)
      ? { at: pathOrOpts, length, offset, root }
      : isObj(pathOrOpts)
        ? {
            ...pathOrOpts,
            root:
              (pathOrOpts.root as string | undefined) ??
              rootOfAt(pathOrOpts.at) ??
              root,
          }
        : optRoot(root)
  ) as DeleteInput | undefined;
  return exec((t) => {
    t.run(Delete, cmdInput);
  });
}

export function runTextInsert(
  rt: EditorSurfaceRuntime,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrText: Path | string,
  offsetOrOpts?: number | Record<string, unknown>,
  text = '',
  root = rt.scopedRoot
): Commit | null {
  if (!isString(pathOrText)) {
    const ro = optRoot(root);
    return exec((t) => {
      t.run(InsertText, {
        at: { offset: (offsetOrOpts as number) ?? 0, path: pathOrText, ...ro },
        ...ro,
        text,
      });
    });
  }
  const eff = isObj(offsetOrOpts)
    ? (explicitRootOf(offsetOrOpts) ?? rootOfAt(offsetOrOpts.at) ?? root)
    : root;
  return exec((t) => {
    t.run(InsertText, {
      ...(isObj(offsetOrOpts) ? offsetOrOpts : {}),
      ...optRoot(eff),
      text: pathOrText,
    });
  });
}

export const SEMANTIC_COMMAND_META: CommitMeta =
  /*#__PURE__*/
  Object.freeze({
    tags:
      /*#__PURE__*/
      Object.freeze(['semantic-command']),
  });

export function createEditorUpdate(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  boundMeta?: CommitMeta
): EditorUpdateHelper {
  const { scopedRoot } = rt;
  const runScoped = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    rt.isWriteBlocked() && !rt.allowReadOnlyLensTx
      ? null
      : rt.tx(fn, mergeCommitMeta(boundMeta, extra));
  const runSemantic = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    runScoped(fn, mergeCommitMeta(extra, SEMANTIC_COMMAND_META));
  const runUpdate = (
    fn: (t: Transaction, context: UpdateContext) => unknown,
    extra?: CommitMeta
  ): unknown => {
    let result: unknown;
    let cbs: Array<(commit: Commit) => void> | undefined;
    const commit = (
      rt.isWriteBlocked() && rt.canAnnotate?.() ? rt.tx : runScoped
    )((t) => {
      result = fn(t, { afterCommit: (cb) => (cbs ??= []).push(cb) });
    }, extra);
    if (commit && cbs) for (const cb of cbs) cb(commit);
    return commit === null
      ? rt.isWriteBlocked() || rt.getLastRefusal?.() !== undefined
        ? result !== undefined
          ? undefined
          : null
        : (result ?? null)
      : result !== undefined
        ? result
        : commit;
  };
  const forwardGroup = (
    runner: (fn: (t: Transaction) => unknown) => unknown,
    group: string,
    methods: string,
    withOptsRoot?: boolean
  ) =>
    Object.fromEntries(
      methods.split(' ').map((m) => [
        m,
        (...args: unknown[]) =>
          runner((t) => {
            if (withOptsRoot && scopedRoot !== undefined) {
              const idx = m === 'unset' ? 1 : 0;
              const opts = args[idx] as
                | { at?: unknown; root?: string }
                | undefined;
              const r = opts?.root ?? rootOfAt(opts?.at) ?? scopedRoot;
              args[idx] = { ...opts, ...(r !== undefined && { root: r }) };
            }
            return (t as any)[group][m](...args);
          }),
      ])
    );

  const executeCommand = (cmd: unknown, input?: unknown): unknown => {
    if (rt.isWriteBlocked()) return false;
    const editor = rt.getEditor();
    if (cmd === 'insertData') {
      return editor.api.dom.clipboard.insertData(input as any);
    }
    if (isFunction(cmd)) {
      return (cmd as (editor: Editor, input?: unknown) => unknown)(
        editor,
        input
      );
    }
    const build = commandBuilder(cmd);
    if (!build) {
      if (!isString(cmd) && !resolveCommandName(cmd)) return false;
      let handled = false;
      editor.tx((tx) => {
        handled = tx.command(cmd, input);
      }, SEMANTIC_COMMAND_META);
      return rt.getLastRefusal?.() === undefined ? handled : undefined;
    }
    try {
      let applied = false;
      const commit = runSemantic((t) => {
        if (!runCommandBuild(build, editor, read, t, input)) {
          throw commandCancelled;
        }
        applied = true;
      });
      return applied && commit !== null;
    } catch (error) {
      if (error === commandCancelled) return false;
      throw error;
    }
  };

  type NodeOptions = {
    readonly at?: unknown;
    readonly root?: string;
    readonly split?: unknown;
    readonly type?: unknown;
  };
  const runCmd = (cmd: Command<any, any>, input?: unknown) =>
    rt.isWriteBlocked() ? null : runScoped((t) => t.run(cmd, input));
  const ed = () => rt.getEditor();
  const hm = (m: { merge?: boolean; save?: boolean }, fn?: () => void) =>
    runHistoryMeta(ed(), m, fn);
  const noMerge = hm.bind(null, { merge: false });
  const noSave = hm.bind(null, { save: false });

  const updateHelper = Object.assign(
    ((
      fnOrOptions:
        | ((tx: Transaction, context: UpdateContext) => unknown)
        | CommitMeta,
      maybeFn?: (tx: Transaction, context: UpdateContext) => unknown
    ): unknown =>
      isFunction(fnOrOptions)
        ? runUpdate(fnOrOptions)
        : isFunction(maybeFn)
          ? runUpdate(maybeFn, fnOrOptions)
          : refreshPluginProperties(
              createEditorUpdate(
                rt,
                read,
                mergeCommitMeta(boundMeta, fnOrOptions)
              ),
              rt.getEditor().kit
            )) as EditorUpdateHelper,
    {
      blocks: forwardGroup(runUpdate, 'blocks', 'duplicate insert reset set'),
      break: { insert: runCmd.bind(null, InsertBreak) },
      command: executeCommand,
      dom: {
        autoScroll: (fn: (tx: Transaction) => unknown) => {
          const r = runUpdate(fn);
          ed().api.dom.scrollIntoView();
          return r;
        },
      },
      history: {
        newBatch: noMerge,
        skip: noSave,
        withoutMerging: noMerge,
        withoutSaving: noSave,
      },
      marks: Object.assign(
        forwardGroup(runSemantic, 'marks', 'add remove setStored'),
        {
          set: (
            path: Path,
            marks: Readonly<Record<string, unknown>>,
            root = scopedRoot
          ) =>
            runSemantic((t) => {
              const p = Array.isArray(path)
                ? path
                : path
                  ? read.nodes.path(path, root)
                  : null;
              if (p) t.setLeafMarks(p, marks, root);
            }),
          toggle: (key: string, value?: unknown) =>
            runCmd(ToggleMark, value !== undefined ? { key, value } : { key }),
        }
      ),
      nodes: Object.assign(
        forwardGroup(runSemantic, 'nodes', 'merge move split unset', true),
        {
          insert: (
            nodes: Descendant | readonly Descendant[],
            options?: NodeOptions
          ) => runCmd(InsertNodes, { nodes, options }),
          remove: (options?: NodeOptions) => runCmd(RemoveNodes, { options }),
          set: (
            props: Readonly<Record<string, unknown>>,
            options?: NodeOptions
          ) => runCmd(SetNodes, { options, props }),
        }
      ),
      plugins: {
        install: (...plugins: any[]) => ed().install?.(...plugins),
        reconfigure: (slotOrPlugin: any, next?: any) =>
          reconfigurePlugins(ed(), slotOrPlugin, next),
      },
      result: <T>(
        fnOrOptions: ((tx: Transaction) => T) | CommitMeta,
        maybeFn?: (tx: Transaction) => T
      ): EditorUpdateResult<T> => {
        if (rt.isWriteBlocked()) {
          return {
            commit: null,
            reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
            status: 'refused',
          };
        }
        let out!: T;
        const fn = isFunction(fnOrOptions) ? fnOrOptions : maybeFn;
        const extra = isFunction(fnOrOptions) ? undefined : fnOrOptions;
        const session = rt.getSession();
        const nested = resultSessions.has(session);
        resultSessions.add(session);
        let commit: Commit | null = null;
        try {
          if (fn) {
            commit = runScoped((t) => {
              out = fn(t);
            }, extra);
          }
        } finally {
          if (!nested) resultSessions.delete(session);
        }
        if (commit) return { status: 'committed', value: out };
        const refusal = rt.getLastRefusal?.();
        return {
          ...(refusal !== undefined ? { refusal } : {}),
          status: refusal !== undefined ? 'refused' : 'unchanged',
          value: out,
        };
      },
      selection: Object.assign(
        forwardGroup(runScoped, 'selection', 'collapse set setNodes'),
        { move: runCmd.bind(null, MoveSelection) }
      ),
      slice: {
        delete: runCmd.bind(null, DeleteSlice),
        replace: (slice: any, opts?: Record<string, unknown>) =>
          runCmd(ReplaceSlice, { ...opts, slice }),
      },
      text: {
        delete: runTextDelete.bind(null, rt, runSemantic),
        deleteBackward: (o?: Record<string, unknown>) =>
          runCmd(Delete, { ...o, direction: 'backward' }),
        deleteForward: (o?: Record<string, unknown>) =>
          runCmd(Delete, { ...o, direction: 'forward' }),
        insert: runTextInsert.bind(null, rt, runSemantic),
      },
      value: forwardGroup(runScoped, 'value', 'repair replace'),
    }
  );

  return withPluginProperties(updateHelper, (key) => {
    const editor = rt.getEditor();
    const entry = editor.kit.pluginsByKey.get(key);
    const instance = entry && editor.plugin(entry.handle);
    return instance?.installed
      ? { ...instance.commands, ...instance.update }
      : undefined;
  });
}

const STEP_CHANGE_KINDS: Readonly<Record<string, string>> = {
  recordOp: 'records',
  rootOp: 'structure root-order',
  setLeafMarks: 'marks properties',
  setMeta: 'properties',
  setProps: 'properties',
  setSelection: '',
  spliceText: 'text',
};
const EMPTY_ROOT_SET: ReadonlySet<string> =
  /*#__PURE__*/
  Object.freeze(new Set<string>());
const normCommitRoot = (root?: string): string | null =>
  !root || root === 'main' ? null : root;
const EMPTY_STRING_LIST: readonly string[] =
  /*#__PURE__*/
  Object.freeze([]);
const HISTORY_POLICY_TAGS: Readonly<Record<string, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  'new-batch': 'history-push',
  skip: 'history-skip',
};

export function collectDirtyStateKeys(
  steps: readonly Step[],
  meta?: CommitMeta
): readonly string[] {
  const keys = new Set<string>();
  for (const s of steps) {
    if (
      s.kind === 'recordOp' &&
      (s.collection === 'shared-state' || s.collection === 'v4.registers')
    ) {
      keys.add(s.id);
    }
  }
  const extra = (meta as { readonly __dirtyStateKeys?: unknown } | undefined)
    ?.__dirtyStateKeys;
  if (Array.isArray(extra)) {
    for (const k of extra) if (isString(k) && k.length) keys.add(k);
  }
  return keys.size ? Object.freeze([...keys]) : EMPTY_STRING_LIST;
}

export function resolveCommitTags(
  meta: CommitMeta,
  tags: readonly string[],
  isHistoryReplay: boolean
): readonly string[] {
  const rawHistory = (meta as { readonly history?: unknown }).history;
  const historyPolicyTag = isString(rawHistory)
    ? getOwn(HISTORY_POLICY_TAGS, rawHistory)
    : undefined;
  if (!historyPolicyTag) return tags;
  const next = new Set(tags);
  if (!isHistoryReplay) {
    for (const p of Object.values(HISTORY_POLICY_TAGS)) next.delete(p);
  }
  next.add(historyPolicyTag);
  return [...next];
}

export function buildCommitSummary(
  steps: readonly Step[],
  dirtyStateKeys: readonly string[],
  overrides: Partial<Commit>,
  flags?: {
    readonly afterValue?: DocumentValue;
    readonly hasFieldUpdates?: boolean;
    readonly replaced?: boolean;
    readonly session?: import('./session').InternalSession;
    readonly storedMarksChanged?: boolean;
  }
): { readonly changed: CommitChangedSet; readonly changes: Commit['changes'] } {
  const {
    docChanged = false,
    kitChanged,
    selectionChanged = false,
    sessionSwapped,
  } = overrides;
  const nodeKeys = Object.freeze(
    docChanged && flags?.session && flags?.afterValue
      ? collectChangedNodeKeys(flags.session, steps, flags.afterValue)
      : []
  );
  const kinds = new Set<string>();
  const hasState = Boolean(dirtyStateKeys.length || flags?.hasFieldUpdates);
  const addKind = (ok: unknown, kind: string) => {
    if (ok) kinds.add(kind);
  };
  addKind(docChanged, 'document');
  addKind(selectionChanged, 'selection');
  addKind(flags?.storedMarksChanged, 'marks');
  addKind(hasState, 'state');
  addKind(kitChanged, 'configuration');
  addKind(sessionSwapped || flags?.replaced, 'replace');
  addKind(
    docChanged ||
      selectionChanged ||
      flags?.storedMarksChanged ||
      hasState ||
      flags?.replaced,
    'snapshot'
  );
  const createRoots = new Set<string>();
  const deleteRoots = new Set<string>();
  for (const s of steps) {
    const mapped = getOwn(STEP_CHANGE_KINDS, s.kind ?? '') ?? 'structure';
    if (mapped) for (const k of mapped.split(' ')) kinds.add(k);
    if (s.kind === 'rootOp' && s.root) {
      if (s.op === 'create') {
        if (!deleteRoots.delete(s.root)) createRoots.add(s.root);
      } else if (s.op === 'delete' && !createRoots.delete(s.root)) {
        deleteRoots.add(s.root);
      }
    }
  }
  return {
    changed: {
      anchors: () => [],
      document: docChanged,
      has: (kind: string, root?: string) => {
        if (!kinds.has(kind)) return false;
        if (root === undefined) return true;
        const target = normCommitRoot(root);
        return steps.some((s) =>
          s.kind === 'moveNode'
            ? normCommitRoot(s.fromRoot) === target ||
              normCommitRoot(s.toRoot) === target
            : s.kind !== undefined &&
              ('path' in s || s.kind === 'rootOp') &&
              normCommitRoot(s.root) === target
        );
      },
      hasAny: (...ks: string[]) => ks.some((k) => kinds.has(k)),
      nodeKeys: () => nodeKeys,
      selection: selectionChanged,
    },
    changes: {
      createRoots: createRoots.size ? createRoots : EMPTY_ROOT_SET,
      deleteRoots: deleteRoots.size ? deleteRoots : EMPTY_ROOT_SET,
      empty: !docChanged && !createRoots.size && !deleteRoots.size,
      iterChangedRanges: (
        visit: (
          root: string | null,
          fromA: number,
          toA: number,
          fromB: number,
          toB: number
        ) => void
      ) => {
        for (const s of steps) {
          const k = s.kind;
          if (k === 'moveNode') {
            const f = s.from[0] ?? 0;
            const t = s.to[0] ?? 0;
            visit(normCommitRoot(s.fromRoot), f, f + 1, f, f);
            visit(normCommitRoot(s.toRoot), t, t, t, t + 1);
            continue;
          }
          const r = normCommitRoot('root' in s ? s.root : undefined);
          if (k === 'spliceText' || k === 'spliceChildren') {
            const i = k === 'spliceText' ? s.offset : s.index;
            visit(r, i, i + s.removed.length, i, i + s.insert.length);
          } else if (
            k === 'setProps' ||
            k === 'setLeafMarks' ||
            k === 'splitNode' ||
            k === 'joinNodes'
          ) {
            const j = k === 'joinNodes';
            const i = j ? Math.max(0, (s.path[0] ?? 1) - 1) : (s.path[0] ?? 0);
            visit(r, i, i + (j ? 2 : 1), i, i + (k === 'splitNode' ? 2 : 1));
          }
        }
      },
      steps,
      toJSON: () =>
        Object.freeze({
          empty: !docChanged,
          steps: cloneValue(steps),
          version: 4,
        }),
    } as Commit['changes'],
  };
}

export {
  normalizeInitialRecordsRich as normalizeInitialRecords,
  validateCommitSchemaStepsRich as validateCommitSchemaSteps,
} from './plugins-rich';
