import { cloneValue, getOwn } from './clone';
import {
  commandBuilder,
  commandCancelled,
  runCommandBuild,
  runNormalizedCommandMiddleware,
} from './command-middleware';
import {
  collectChangedNodeKeys,
  type EditorSurfaceRuntime,
  findElement,
  refreshPluginProperties,
  resultSessions,
  withPluginProperties,
} from './commit-pipeline';
import { reconfigureEditorPlugins } from './editor';
import { mergeCommitMeta } from './editor-plugins';
import type {
  Editor,
  EditorRead,
  EditorUpdateHelper,
  EditorUpdateResult,
  UpdateContext,
} from './editor-types';
import { isFunction, isObj, isString } from './plugin-utils';
import type { CompiledKit } from './plugins';
import { resolveSelectionRoot } from './selection-root';
import {
  getInputRulesService,
  getRichRuntimeHelpers,
} from './service-registry';
import type { Transaction } from './tx';
import { isPointLike, isRangeLike } from './tx-delete';
import type {
  Commit,
  CommitChangedSet,
  CommitMeta,
  Descendant,
  DocumentValue,
  Path,
  Selection,
  Step,
} from './types';

const BLOCKED_AT =
  /*#__PURE__*/
  Symbol('blocked');

function resolveAtOpts(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  opts: unknown,
  targetRoot?: string
): unknown {
  if (isObj(opts) && opts.at !== undefined) {
    const { at } = opts;
    const eff =
      Array.isArray(at) || isRangeLike(at) || isPointLike(at)
        ? at
        : isObj(at)
          ? read.nodes.path(at as Descendant, targetRoot)
          : null;
    return eff ? { ...opts, at: eff } : BLOCKED_AT;
  }
  return rt.isProjected() && !read.selection() ? BLOCKED_AT : opts;
}

function runMwCommand(
  rt: EditorSurfaceRuntime,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  cmd: string,
  input: unknown,
  fn: (t: Transaction, resolved: unknown) => void,
  normalized = false
): Commit | null {
  if (rt.isWriteBlocked()) return null;
  const run = (resolved: unknown) => exec((t) => fn(t, resolved));
  return exec(() =>
    normalized
      ? runNormalizedCommandMiddleware(
          rt.runWithCommandMiddleware,
          cmd,
          input,
          run
        )
      : rt.runWithCommandMiddleware(cmd, input, run)
  );
}

export function runTextDelete(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
): Commit | null {
  const targetRoot = root ?? rt.scopedRoot;
  return runMwCommand(
    rt,
    exec,
    'delete',
    pathOrOpts,
    (t, resolved) => {
      const arg = Array.isArray(resolved)
        ? resolved
        : resolveAtOpts(rt, read, resolved, targetRoot);
      if (arg !== BLOCKED_AT) {
        t.text.delete(arg, offset, length, targetRoot);
      }
    },
    true
  );
}

export function runTextInsert(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrText: Path | string,
  offsetOrOpts?: number | Record<string, unknown>,
  text?: string,
  root?: string
): Commit | null {
  const targetRoot = root ?? rt.scopedRoot;
  const isStringForm = isString(pathOrText);
  return runMwCommand(
    rt,
    exec,
    'insertText',
    isStringForm
      ? isObj(offsetOrOpts) && offsetOrOpts.at !== undefined
        ? { options: offsetOrOpts, text: pathOrText }
        : pathOrText
      : {
          options: {
            at: { offset: offsetOrOpts, path: pathOrText, root: targetRoot },
          },
          text,
        },
    (t, resolved) => {
      const resolvedText =
        isObj(resolved) && 'text' in resolved ? resolved.text : resolved;
      if (!isStringForm) {
        t.text.insert(
          pathOrText,
          offsetOrOpts,
          isString(resolvedText) ? resolvedText : text,
          targetRoot
        );
        return;
      }
      const nextOpts = resolveAtOpts(rt, read, offsetOrOpts, targetRoot);
      if (nextOpts === BLOCKED_AT) return;
      const input = isString(resolvedText) ? resolvedText : pathOrText;
      const ed = rt.getEditor();
      const ir = ed.kit.inputRules.length ? getInputRulesService() : undefined;
      if (!ir || ir.isActive(ed)) {
        t.text.insert(input, nextOpts, text, targetRoot);
        return;
      }
      const at = isObj(nextOpts) ? nextOpts.at : undefined;
      const first = t.steps.length === 0;
      ir.dispatchInput(
        rt,
        t,
        'insertText',
        input,
        (rep) => {
          t.text.insert(
            isString(rep) ? rep : input,
            rep !== undefined ? undefined : nextOpts,
            text,
            targetRoot
          );
          const sel = t.selection();
          if (sel?.kind !== 'text' || at !== undefined || rep !== undefined) {
            return;
          }
          const start = t.steps.length;
          if (
            ir.runKitInputRules(
              ed,
              read,
              'insert',
              sel.focus,
              sel.root ?? resolveSelectionRoot(sel) ?? targetRoot,
              undefined,
              t
            ) &&
            first
          ) {
            ir.armRevert(rt, t, start);
          }
        },
        undefined,
        at
      );
    },
    true
  );
}

export const SEMANTIC_COMMAND_META: CommitMeta =
  /*#__PURE__*/
  (() =>
    Object.freeze({
      tags: Object.freeze(['semantic-command']),
    }))();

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
  const runHistoryScope = (
    override: ((fn: () => void) => void) | undefined,
    flag: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
    if (rt.isWriteBlocked()) return;
    if (override) {
      override(fn);
      return;
    }
    rt.historyMetaStack?.push(flag);
    try {
      fn();
    } finally {
      rt.historyMetaStack?.pop();
    }
  };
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
  const runMwSemantic = (
    cmd: string,
    input: unknown,
    fn: (t: Transaction, resolved: unknown) => void
  ) => runMwCommand(rt, runSemantic, cmd, input, fn);
  const forwardGroup = (
    runner: (fn: (t: Transaction) => unknown) => unknown,
    group: string,
    methods: string,
    withOptsRoot?: (method: string) => number | undefined
  ) =>
    Object.fromEntries(
      methods.split(' ').map((m) => [
        m,
        (...args: unknown[]) =>
          runner((t) => {
            const idx = withOptsRoot?.(m);
            if (idx !== undefined && scopedRoot !== undefined) {
              const opts = args[idx] as { root?: string } | undefined;
              args[idx] = { ...opts, root: opts?.root ?? scopedRoot };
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
    if (isString(cmd)) {
      let handled = false;
      editor.tx((tx) => {
        handled = tx.command(cmd, input);
      }, SEMANTIC_COMMAND_META);
      return rt.getLastRefusal?.() === undefined ? handled : undefined;
    }
    if (isFunction(cmd)) {
      return (cmd as (editor: Editor, input?: unknown) => unknown)(
        editor,
        input
      );
    }
    const build = commandBuilder(cmd);
    if (!build) return false;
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
  const resolveType = (type: unknown) =>
    isObj(type) && isString(type.key)
      ? (rt.getEditor().kit.pluginsByKey.get(type.key)?.elementType ?? type.key)
      : type;
  const lowerOptions = (opts?: NodeOptions) => {
    const split = opts?.split;
    return {
      ...opts,
      ...(scopedRoot && !opts?.root && { root: scopedRoot }),
      ...(opts?.type !== undefined && { type: resolveType(opts.type) }),
      ...(isObj(split) &&
        'type' in split && {
          split: { ...split, type: resolveType(split.type) },
        }),
    };
  };
  const runNodeCommand = (
    command: string,
    input: {
      nodes?: Descendant | readonly Descendant[];
      options: NodeOptions;
      props?: Readonly<Record<string, unknown>>;
    }
  ) =>
    runMwSemantic(command, input, (t, resolved) => {
      const next = resolved as typeof input;
      if (next.nodes) t.nodes.insert(next.nodes, next.options);
      else if (next.props) t.nodes.set(next.props, next.options);
      else t.nodes.remove(next.options);
    });
  const pushHistoryFlag = (flag: { merge?: boolean; save?: boolean }) => () => {
    if (!rt.isWriteBlocked()) rt.historyMetaStack?.push(flag);
  };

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
      break: {
        insert: (opts?: Record<string, unknown>) =>
          runMwSemantic('insertBreak', opts, (t, resolved) => {
            const ir = getInputRulesService();
            if (ir) {
              ir.dispatchInput(rt, t, 'insertBreak', '', () =>
                t.break.insert(resolved)
              );
            } else t.break.insert(resolved);
          }),
      },
      command: executeCommand,
      dom: {
        autoScroll: (fn: (tx: Transaction) => unknown) => {
          const result = runUpdate(fn);
          rt.getEditor().api.dom.scrollIntoView();
          return result;
        },
      },
      history: {
        newBatch: pushHistoryFlag({ merge: false }),
        skip: pushHistoryFlag({ save: false }),
        withoutMerging: (fn: () => void) =>
          runHistoryScope(rt.withoutMerging, { merge: false }, fn),
        withoutSaving: (fn: () => void) =>
          runHistoryScope(rt.withoutSaving, { save: false }, fn),
      },
      marks: {
        ...forwardGroup(runSemantic, 'marks', 'add remove setStored toggle'),
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          runSemantic((t) => {
            const targetRoot = root ?? scopedRoot;
            const resolved = path
              ? Array.isArray(path)
                ? path
                : read.nodes.path(path, targetRoot)
              : null;
            if (resolved) t.setLeafMarks(resolved, marks, targetRoot);
          }),
      },
      nodes: {
        ...forwardGroup(runSemantic, 'nodes', 'merge move split unset', (m) =>
          m === 'unset' ? 1 : 0
        ),
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: NodeOptions
        ) =>
          runNodeCommand('insertNodes', { nodes, options: lowerOptions(opts) }),
        remove: (opts?: NodeOptions) =>
          runNodeCommand('removeNodes', { options: lowerOptions(opts) }),
        set: (props: Readonly<Record<string, unknown>>, opts?: NodeOptions) =>
          runNodeCommand('setNodes', { options: lowerOptions(opts), props }),
      },
      plugins: {
        install: (...plugins: any[]) => rt.getEditor().install?.(...plugins),
        reconfigure: (slotOrPlugin: any, next?: any) => {
          if (!rt.isWriteBlocked() && next !== undefined) {
            reconfigureEditorPlugins(rt.getEditor(), slotOrPlugin, next);
          }
        },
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
      selection: {
        ...forwardGroup(runScoped, 'selection', 'collapse setNodes'),
        move: (opts?: Record<string, unknown>) =>
          runMwCommand(rt, runScoped, 'moveSelection', opts, (t, resolved) =>
            t.selection.move(resolved)
          ),
        set: (selection: Selection | null) =>
          runScoped((t) => t.setSelection(selection)),
      },
      slice: {
        delete: (opts?: Record<string, unknown>) =>
          runMwSemantic('deleteSlice', opts, (t) => t.slice.delete(opts)),
        replace: (slice: any, opts?: Record<string, unknown>) =>
          runMwSemantic('replaceSlice', { ...opts, slice }, (t, resolved) => {
            const rec = resolved as
              | ({ readonly slice?: any } & Record<string, unknown>)
              | undefined;
            t.slice.replace(
              rec && 'slice' in rec ? rec.slice : slice,
              rec ?? opts
            );
          }),
      },
      text: {
        delete: runTextDelete.bind(null, rt, read, runSemantic),
        deleteBackward: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic((t) => {
                if (getInputRulesService()?.revertInput(rt, t)) return;
                rt.runWithCommandMiddleware(
                  'delete',
                  { ...opts, direction: 'backward' },
                  () => t.text.deleteBackward(opts)
                );
              }),
        deleteForward: (opts?: Record<string, unknown>) =>
          runMwSemantic('delete', { ...opts, direction: 'forward' }, (t) =>
            t.text.deleteForward(opts)
          ),
        insert: runTextInsert.bind(null, rt, read, runSemantic),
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
  (() => Object.freeze(new Set<string>()))();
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
  for (const [on, label] of [
    [docChanged, 'document'],
    [selectionChanged, 'selection'],
    [flags?.storedMarksChanged, 'marks'],
    [hasState, 'state'],
    [kitChanged, 'configuration'],
    [sessionSwapped || flags?.replaced, 'replace'],
    [
      docChanged ||
        selectionChanged ||
        flags?.storedMarksChanged ||
        hasState ||
        flags?.replaced,
      'snapshot',
    ],
  ] as const) {
    if (on) kinds.add(label);
  }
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
          if (k === 'spliceText' || k === 'spliceChildren') {
            const i = k === 'spliceText' ? s.offset : s.index;
            visit(
              normCommitRoot(s.root),
              i,
              i + s.removed.length,
              i,
              i + s.insert.length
            );
          } else if (k === 'moveNode') {
            const [f, t] = [s.from[0] ?? 0, s.to[0] ?? 0];
            visit(normCommitRoot(s.fromRoot), f, f + 1, f, f);
            visit(normCommitRoot(s.toRoot), t, t, t, t + 1);
          } else if (
            k === 'setProps' ||
            k === 'setLeafMarks' ||
            k === 'splitNode' ||
            k === 'joinNodes'
          ) {
            const j = k === 'joinNodes';
            const i = j ? Math.max(0, (s.path[0] ?? 1) - 1) : (s.path[0] ?? 0);
            visit(
              normCommitRoot(s.root),
              i,
              i + (j ? 2 : 1),
              i,
              i + (k === 'splitNode' ? 2 : 1)
            );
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

export function normalizeInitialRecords(
  doc: DocumentValue,
  kit: CompiledKit,
  explicitSchemaConfig?: unknown,
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const rich = getRichRuntimeHelpers()?.normalizeInitialRecords;
  if (rich) return rich(doc, kit, explicitSchemaConfig, unknownRecords);
  const { records } = doc;
  const keys = isObj(records) ? Object.keys(records) : [];
  if (!keys.length || !unknownRecords) return doc;
  const invalid = keys.filter(
    (n) => n !== 'shared-state' && n !== 'record-meta'
  );
  if (!invalid.length) return doc;
  if (unknownRecords !== 'omit') {
    throw new Error(`Undeclared record set "${invalid[0]}" in editor schema.`);
  }
  const kept = { ...(records as Record<string, unknown>) };
  for (const n of invalid) delete kept[n];
  return invalid.length === keys.length
    ? (({ records: _d, ...rest }) => rest)(doc)
    : { ...doc, records: kept as DocumentValue['records'] };
}

export function validateCommitSchemaSteps(
  kit: CompiledKit,
  afterValue: DocumentValue,
  steps: readonly Step[],
  origin: string | undefined,
  isHistoryReplay: boolean,
  isTrustedRemote = false
): Error | null {
  const rich = getRichRuntimeHelpers()?.validateCommitSchemaSteps;
  if (rich) {
    return rich(
      kit,
      afterValue,
      steps,
      origin,
      isHistoryReplay,
      isTrustedRemote
    );
  }
  const schemaIdentity = kit.schema.identity();
  if (
    schemaIdentity.kind !== 'named' ||
    isTrustedRemote ||
    origin === 'migrations:load' ||
    isHistoryReplay
  ) {
    return null;
  }
  for (const step of steps) {
    if (step.kind === 'spliceChildren' && step.insert.length) {
      const undeclared = findElement(step.insert, ({ type }) =>
        type === 'paragraph' || type === 'p' || kit.schema.element(type)
          ? null
          : type
      );
      if (undeclared !== null) {
        return new Error(
          `Undeclared element type "${undeclared}" is not permitted in named schema "${schemaIdentity.id}".`
        );
      }
    }
  }
  return null;
}
