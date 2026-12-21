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
  findRootOwner,
  resultSessions,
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
import {
  armRevert,
  dispatchInput,
  hasInputRuleVeto,
  inputContext,
  isVetoedInputAncestor,
  revertInput,
} from './input-rules';
import {
  refreshPluginProperties,
  withPluginProperties,
} from './plugin-properties';
import { asObject, isFunction, isObj, isString } from './plugin-utils';
import type { CompiledKit } from './plugins';
import { type CompiledSchema, EditorSchemaValidationError } from './schema';
import { resolveSelectionRoot } from './selection-root';
import { getNodeAtDoc } from './steps';
import type { Transaction } from './tx';
import { isPointLike, isRangeLike } from './tx-delete';
import type {
  Commit,
  CommitChangedSet,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
  Selection,
  Step,
} from './types';
import { isTextNode } from './types';

const BLOCKED_AT =
  /*#__PURE__*/
  Symbol('blocked');
const ACTIVE_INPUT_RULE_EDITORS =
  /*#__PURE__*/
  new WeakSet<object>();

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

export function runKitInputRules(
  editor: Editor,
  read: EditorRead,
  trigger: 'insert' | 'paste',
  point: Point,
  root?: string,
  overrideText?: string,
  tx?: Transaction
): boolean {
  const rules = editor.kit.inputRules;
  if (!rules.length || ACTIVE_INPUT_RULE_EDITORS.has(editor)) return false;
  const doc = tx ? tx.getValue() : read.value();
  if (isVetoedInputAncestor(editor, doc, point.path, root, true)) {
    return false;
  }
  const isPaste = trigger === 'paste';
  let textToMatch: string;
  if (isPaste) {
    if (!isString(overrideText) || !overrideText) return false;
    textToMatch = overrideText;
  } else {
    const leaf = getNodeAtDoc(doc, point.path, root);
    if (!leaf || !isTextNode(leaf) || hasInputRuleVeto(editor, leaf)) {
      return false;
    }
    textToMatch = leaf.text.slice(0, point.offset);
  }
  ACTIVE_INPUT_RULE_EDITORS.add(editor);
  try {
    let inlineContext: ReturnType<typeof inputContext> | undefined;
    for (const rule of rules) {
      if (!rule || !(rule.match instanceof RegExp) || !isFunction(rule.run)) {
        continue;
      }
      const on = (rule as { readonly on?: string }).on ?? 'insert';
      if (isPaste ? on !== 'paste' : on !== 'insert' && on !== 'type') {
        continue;
      }
      const ctx =
        tx && rule.inline
          ? (inlineContext ??= inputContext(editor, tx, ''))
          : undefined;
      const match = (ctx?.getBlockStartText() ?? textToMatch).match(rule.match);
      if (match) {
        const n = tx?.steps.length;
        if (
          rule.run(editor, match, root ? { ...point, root } : point, ctx) ||
          (tx && tx.steps.length !== n)
        ) {
          return true;
        }
      }
    }
    return false;
  } finally {
    ACTIVE_INPUT_RULE_EDITORS.delete(editor);
  }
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
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  return exec(() =>
    runNormalizedCommandMiddleware(
      rt.runWithCommandMiddleware,
      'delete',
      pathOrOpts,
      (resolved) =>
        exec((t) => {
          const arg = Array.isArray(resolved)
            ? resolved
            : resolveAtOpts(rt, read, resolved, targetRoot);
          if (arg !== BLOCKED_AT) {
            t.text.delete(arg, offset, length, targetRoot);
          }
        })
    )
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
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  const isStringForm = isString(pathOrText);
  return exec(() =>
    runNormalizedCommandMiddleware(
      rt.runWithCommandMiddleware,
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
      (resolved) =>
        exec((t) => {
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
          if (!ed.kit.inputRules.length || ACTIVE_INPUT_RULE_EDITORS.has(ed)) {
            t.text.insert(input, nextOpts, text, targetRoot);
            return;
          }
          const at = isObj(nextOpts) ? nextOpts.at : undefined;
          const first = t.steps.length === 0;
          dispatchInput(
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
              if (
                sel?.kind !== 'text' ||
                at !== undefined ||
                rep !== undefined
              ) {
                return;
              }
              const start = t.steps.length;
              if (
                runKitInputRules(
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
                armRevert(rt, t, start);
              }
            },
            undefined,
            at
          );
        })
    )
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
    let callbacks: Array<(commit: Commit) => void> | undefined;
    const commit = (
      rt.isWriteBlocked() && rt.canAnnotate?.() ? rt.tx : runScoped
    )((t) => {
      result = fn(t, {
        afterCommit: (cb) => {
          (callbacks ??= []).push(cb);
        },
      });
    }, extra);
    if (commit && callbacks) for (const cb of callbacks) cb(commit);
    if (commit === null) {
      return rt.isWriteBlocked() || rt.getLastRefusal?.() !== undefined
        ? result !== undefined
          ? undefined
          : null
        : (result ?? null);
    }
    return result !== undefined ? result : commit;
  };
  const runMwSemantic = (
    cmd: string,
    input: unknown,
    fn: (t: Transaction, resolved: unknown) => void
  ) =>
    rt.isWriteBlocked()
      ? null
      : runSemantic(() =>
          rt.runWithCommandMiddleware(cmd, input, (resolved) =>
            runSemantic((t) => fn(t, resolved))
          )
        );
  const forwardGroup = (
    runner: (fn: (t: Transaction) => unknown) => unknown,
    group: string,
    methods: string
  ) =>
    Object.fromEntries(
      methods
        .split(' ')
        .map((m) => [
          m,
          (...args: unknown[]) => runner((t) => (t as any)[group][m](...args)),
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
      ...(scopedRoot && !opts?.root ? { root: scopedRoot } : {}),
      ...(opts?.type !== undefined ? { type: resolveType(opts.type) } : {}),
      ...(isObj(split) && 'type' in split
        ? { split: { ...split, type: resolveType(split.type) } }
        : {}),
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
    runSemantic((t) =>
      rt.runWithCommandMiddleware(command, input, (resolved) => {
        const next = resolved as typeof input;
        if (next.nodes) t.nodes.insert(next.nodes, next.options);
        else if (next.props) t.nodes.set(next.props, next.options);
        else t.nodes.remove(next.options);
      })
    );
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
          runMwSemantic('insertBreak', opts, (t, resolved) =>
            dispatchInput(rt, t, 'insertBreak', '', () =>
              t.break.insert(resolved)
            )
          ),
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
        ...Object.fromEntries(
          'merge move split unset'.split(' ').map((m) => [
            m,
            (...args: unknown[]) =>
              runSemantic((t) => {
                const i = m === 'unset' ? 1 : 0;
                const opts = args[i] as { root?: string } | undefined;
                if ((opts?.root ?? scopedRoot) !== undefined) {
                  args[i] = { ...opts, root: opts?.root ?? scopedRoot };
                }
                (t.nodes as any)[m](...args);
              }),
          ])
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
          runScoped((t) =>
            rt.runWithCommandMiddleware('moveSelection', opts, (resolved) =>
              t.selection.move(resolved)
            )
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
                if (revertInput(rt, t)) return;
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
  create_root: 'structure root-order',
  delete_root: 'structure root-order',
  delete_text: 'text',
  format_text: 'marks properties',
  insert_text: 'text',
  patch_record: 'records',
  recordOp: 'records',
  rootOp: 'structure root-order',
  setLeafMarks: 'marks properties',
  setMeta: 'properties',
  setProps: 'properties',
  setSelection: '',
  set_props: 'properties',
  spliceText: 'text',
};
const EXTRA_SCHEMA_ALIASES: Readonly<Record<string, string>> = {
  a: 'link',
  codeLine: 'code_line codeBlock',
  code_line: 'codeLine codeBlock',
  footnoteReference: 'footnote',
  hr: 'horizontalRule',
  image: 'img',
  img: 'image',
  p: 'paragraph',
  tableCell: 'td th',
  tableHeaderCell: 'th td',
  tableRow: 'tr',
  td: 'tableCell',
  th: 'tableHeaderCell tableCell td',
  tr: 'tableRow',
};
const BUILTIN_RECORD_SETS =
  /*#__PURE__*/
  'authored:suggestions:authored-|ink:ink-copies ink-digitized ink-marks ink-rounds ink-stroke-text:ink:|comments:comments commentAnchors comment-anchors comment-messages comment-threads:|board::board:|database::db:|pagination:shared-state:|pageSettings:shared-state:'.split(
    '|'
  );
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
    const mapped =
      getOwn(STEP_CHANGE_KINDS, (s.kind ?? s.op) as string) ?? 'structure';
    if (mapped) for (const k of mapped.split(' ')) kinds.add(k);
    if (s.kind === 'rootOp' || s.kind === undefined) {
      if (s.op === (s.kind ? 'create' : 'create_root')) {
        if (!deleteRoots.delete(s.root)) createRoots.add(s.root);
      } else if (
        s.op === (s.kind ? 'delete' : 'delete_root') &&
        !createRoots.delete(s.root)
      ) {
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
          } else if (k === 'moveNode') {
            const f = s.from[0] ?? 0;
            const t = s.to[0] ?? 0;
            visit(normCommitRoot(s.fromRoot), f, f + 1, f, f);
            visit(normCommitRoot(s.toRoot), t, t, t, t + 1);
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
  const { records } = doc;
  const keys = isObj(records) ? Object.keys(records) : [];
  if (!keys.length) return doc;
  const exact = new Set<string>(['shared-state', 'record-meta']);
  const prefixes: string[] = [];
  for (const raw of [kit.schemaConfig, explicitSchemaConfig]) {
    const recs = asObject(raw)?.records;
    if (isObj(recs) && !Array.isArray(recs)) {
      for (const k of Object.keys(recs)) exact.add(k);
    }
  }
  for (const row of BUILTIN_RECORD_SETS) {
    const [plugin, sets, prefix] = row.split(':');
    if (!kit.pluginsByKey.has(plugin)) continue;
    if (sets) for (const k of sets.split(' ')) exact.add(k);
    if (prefix) prefixes.push(prefix);
  }
  if (!unknownRecords && exact.size <= 2 && !prefixes.length) return doc;
  const invalid = keys.filter(
    (n) => !exact.has(n) && !prefixes.some((p) => n.startsWith(p))
  );
  if (!invalid.length) return doc;
  if (unknownRecords !== 'omit') {
    throw new Error(`Undeclared record set "${invalid[0]}" in editor schema.`);
  }
  if (invalid.length === keys.length) {
    const { records: _dropped, ...rest } = doc;
    return rest;
  }
  const kept = { ...(records as Record<string, unknown>) };
  for (const n of invalid) delete kept[n];
  return { ...doc, records: kept as DocumentValue['records'] };
}

function hasNamedSchemaAlias(schema: CompiledSchema, type: string): boolean {
  if (/^h[1-6]$/.test(type)) return Boolean(schema.element('heading'));
  if (
    getOwn(EXTRA_SCHEMA_ALIASES, type)
      ?.split(' ')
      .some((a) => schema.element(a))
  ) {
    return true;
  }
  const alt = type.includes('_')
    ? type.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : type.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return alt !== type && Boolean(schema.element(alt));
}

export function validateCommitSchemaSteps(
  kit: CompiledKit,
  afterValue: DocumentValue,
  steps: readonly Step[],
  origin: string | undefined,
  isHistoryReplay: boolean,
  isTrustedRemote = false
): Error | null {
  const schemaIdentity = kit.schema.identity();
  const checkNamed =
    schemaIdentity.kind === 'named' &&
    !isTrustedRemote &&
    origin !== 'migrations:load' &&
    !isHistoryReplay;
  const findForbidden = kit.schema.findForbiddenContentRootType;
  const roots = kit.schemaConfig?.roots;
  const undeclaredType = ({ type }: ElementNode) =>
    type === 'paragraph' ||
    type === 'p' ||
    kit.schema.element(type) ||
    hasNamedSchemaAlias(kit.schema, type)
      ? null
      : type;
  for (const step of steps) {
    if (
      findForbidden &&
      roots &&
      step.kind === 'rootOp' &&
      step.op === 'create' &&
      !Object.hasOwn(roots, step.root) &&
      !findRootOwner(afterValue, step.root)
    ) {
      return new Error(`Unowned content root ${step.root}`);
    }
    if (step.kind === 'spliceChildren' && step.insert.length) {
      if (checkNamed) {
        const undeclared = findElement(step.insert, undeclaredType);
        if (undeclared !== null) {
          return new Error(
            `Undeclared element type "${undeclared}" is not permitted in named schema "${schemaIdentity.id}".`
          );
        }
      }
      if (findForbidden && isString(step.root)) {
        const owner = findRootOwner(afterValue, step.root);
        const badType =
          owner &&
          findForbidden(
            owner.ownerType,
            owner.slot,
            step.insert,
            step.path.length
          );
        if (badType) {
          return new EditorSchemaValidationError(
            `Content root "${owner.slot}" of "${owner.ownerType}" cannot contain "${badType}"`
          );
        }
      }
    }
  }
  return null;
}
