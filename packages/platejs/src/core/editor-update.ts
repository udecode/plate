import { runNormalizedCommandMiddleware } from './command-middleware';
import { type EditorSurfaceRuntime, resultSessions } from './commit-pipeline';
import { reconfigureEditorPlugins } from './editor';
import type {
  Editor,
  EditorRead,
  EditorUpdateHelper,
  UpdateContext,
  EditorUpdateResult,
} from './editor-types';
import {
  armRevert,
  dispatchInput,
  revertInput,
  inputContext,
} from './input-rules';
import {
  refreshPluginProperties,
  withPluginProperties,
} from './plugin-properties';
import { isString, isFunction, isObj } from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
import { getNodeAtDoc } from './steps';
import type { Transaction } from './tx';
import { isPointLike, isRangeLike } from './tx-delete';
import type {
  Commit,
  CommitMeta,
  Descendant,
  DocumentValue,
  Path,
  Point,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

const toMetaTags = (tags?: string | readonly string[]): readonly string[] =>
  tags === undefined ? [] : isString(tags) ? [tags] : tags;

function resolvePathTarget(
  read: EditorRead,
  at: Path | Descendant | undefined,
  targetRoot?: string,
  fallback: Path | null = null
): Path | null {
  if (!at) return fallback;
  return Array.isArray(at)
    ? (at as Path)
    : (read.nodes.path(at, targetRoot) ?? fallback);
}

function resolveLocationTarget(
  read: EditorRead,
  at: unknown,
  targetRoot?: string
): unknown {
  if (at === undefined || at === null) return null;
  if (Array.isArray(at) || isRangeLike(at) || isPointLike(at)) return at;
  return typeof at === 'object'
    ? read.nodes.path(at as Descendant, targetRoot)
    : null;
}

const BLOCKED_AT = Symbol('blocked');

function resolveAtOpts(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  opts: unknown,
  targetRoot?: string
): unknown {
  if (
    isObj(opts) &&
    'at' in opts &&
    (opts as { at?: unknown }).at !== undefined
  ) {
    const rec = opts;
    const eff = resolveLocationTarget(read, rec.at, targetRoot);
    return eff ? { ...rec, at: eff } : BLOCKED_AT;
  }
  return rt.isProjected() && !read.selection() ? BLOCKED_AT : opts;
}

const ACTIVE_INPUT_RULE_EDITORS = new WeakSet<object>();

function isPointInsidePlainTextBlock(
  editor: Editor,
  read: EditorRead,
  point: Point,
  root?: string
): boolean {
  const { schema } = editor.kit;
  for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
    const anc = read.node(point.path.slice(0, depth), root);
    if (!anc || !isElementNode(anc)) continue;
    if (
      anc.type === 'codeBlock' ||
      anc.type === 'code_block' ||
      anc.type === 'codeLine' ||
      anc.type === 'code_line' ||
      schema.getElementSlicePolicy?.(anc.type)?.plainText === true
    ) {
      return true;
    }
  }
  return false;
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
  if (rules.length === 0 || ACTIVE_INPUT_RULE_EDITORS.has(editor)) return false;
  if (isPointInsidePlainTextBlock(editor, read, point, root)) return false;
  let textToMatch: string;
  if (trigger === 'paste') {
    if (!isString(overrideText) || overrideText.length === 0) {
      return false;
    }
    textToMatch = overrideText;
  } else {
    const leaf = tx
      ? getNodeAtDoc(tx.getValue(), point.path, root)
      : read.node(point.path, root);
    if (!leaf || !isTextNode(leaf) || leaf.code || leaf.kbd) return false;
    textToMatch = leaf.text.slice(0, point.offset);
  }
  ACTIVE_INPUT_RULE_EDITORS.add(editor);
  try {
    let inlineContext: ReturnType<typeof inputContext> | undefined;
    for (const rule of rules) {
      if (!rule || !(rule.match instanceof RegExp) || !isFunction(rule.run)) {
        continue;
      }
      const ruleTrigger = (rule as { readonly on?: string }).on ?? 'insert';
      const matchesTrigger =
        trigger === 'paste'
          ? ruleTrigger === 'paste'
          : ruleTrigger === 'insert' || ruleTrigger === 'type';
      if (!matchesTrigger) continue;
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
      (resolvedInput) =>
        exec((t) => {
          if (Array.isArray(resolvedInput)) {
            t.text.delete(resolvedInput as Path, offset, length, targetRoot);
            return;
          }
          const nextOpts = resolveAtOpts(rt, read, resolvedInput, targetRoot);
          if (nextOpts !== BLOCKED_AT) {
            t.text.delete(nextOpts, offset, length, targetRoot);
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
  const commit = exec(() =>
    runNormalizedCommandMiddleware(
      rt.runWithCommandMiddleware,
      'insertText',
      isStringForm
        ? typeof offsetOrOpts === 'object' && offsetOrOpts?.at !== undefined
          ? { options: offsetOrOpts, text: pathOrText }
          : pathOrText
        : {
            options: {
              at: { offset: offsetOrOpts, path: pathOrText, root: targetRoot },
            },
            text,
          },
      (resolvedInput) =>
        exec((t) => {
          const resolvedText =
            typeof resolvedInput === 'object' &&
            resolvedInput &&
            'text' in resolvedInput
              ? resolvedInput.text
              : resolvedInput;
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
          const at =
            isObj(nextOpts) && 'at' in nextOpts ? nextOpts.at : undefined;
          const first = t.steps.length === 0;
          dispatchInput(
            rt,
            t,
            'insertText',
            input,
            (replacement) => {
              t.text.insert(
                isString(replacement) ? replacement : input,
                replacement !== undefined ? undefined : nextOpts,
                text,
                targetRoot
              );
              const sel = t.selection();
              if (
                sel?.kind !== 'text' ||
                at !== undefined ||
                replacement !== undefined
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
  return commit;
}

export const SEMANTIC_COMMAND_META: CommitMeta = Object.freeze({
  tags: Object.freeze(['semantic-command']),
});

export function createEditorUpdate(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  boundMeta?: CommitMeta
): EditorUpdateHelper {
  const { scopedRoot } = rt;
  const mergeMeta = (extra?: CommitMeta): CommitMeta | undefined => {
    if (!boundMeta && !extra) return undefined;
    if (!boundMeta) return extra;
    if (!extra) return boundMeta;
    const mergedTags =
      boundMeta.tags || extra.tags
        ? [...toMetaTags(boundMeta.tags), ...toMetaTags(extra.tags)]
        : undefined;
    return {
      ...boundMeta,
      ...extra,
      ...(mergedTags ? { tags: mergedTags } : {}),
    };
  };
  const runScoped = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    rt.isWriteBlocked() && !rt.allowReadOnlyLensTx
      ? null
      : rt.tx(fn, mergeMeta(extra));
  const runSemantic = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    runScoped(
      fn,
      extra
        ? {
            ...extra,
            tags: [...toMetaTags(extra.tags), 'semantic-command'],
          }
        : SEMANTIC_COMMAND_META
    );
  const runAtPath = (
    at: Path | Descendant | undefined,
    root: string | undefined,
    fn: (t: Transaction, path: Path, targetRoot: string | undefined) => void,
    fallback: Path | null = null
  ) =>
    runSemantic((t) => {
      const targetRoot = root ?? scopedRoot;
      const resolved = resolvePathTarget(read, at, targetRoot, fallback);
      if (resolved) fn(t, resolved, targetRoot);
    });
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
    const run = rt.isWriteBlocked() && rt.canAnnotate?.() ? rt.tx : runScoped;
    const commit = run((t) => {
      result = fn(t, {
        afterCommit: (callback) => {
          (callbacks ??= []).push(callback);
        },
      });
    }, extra);
    if (commit && callbacks) for (const callback of callbacks) callback(commit);
    if (commit === null) {
      if (rt.isWriteBlocked() || rt.getLastRefusal?.() !== undefined) {
        return result !== undefined ? undefined : null;
      }
      if (result !== undefined) return result;
      return null;
    }
    return result !== undefined ? result : commit;
  };

  const COMMAND_CANCELLED = new Error('command-cancelled');
  const executeCommand = (cmd: unknown, input?: unknown): unknown => {
    if (rt.isWriteBlocked()) return false;
    if (cmd === 'insertData') {
      return rt.getEditor().api.dom.clipboard.insertData(input as any);
    }
    if (isString(cmd)) {
      let handled = false;
      rt.getEditor().tx((tx) => {
        handled = tx.command(cmd, input);
      }, SEMANTIC_COMMAND_META);
      return rt.getLastRefusal?.() === undefined ? handled : undefined;
    }
    if (isFunction(cmd)) {
      return (cmd as (editor: Editor, input?: unknown) => unknown)(
        rt.getEditor(),
        input
      );
    }
    const spec = isObj(cmd)
      ? (cmd as { readonly spec?: { readonly build?: unknown } }).spec
      : undefined;
    if (!isFunction(spec?.build)) return false;
    const build = spec.build as (ctx: {
      readonly editor: Editor;
      readonly input: unknown;
      readonly state: unknown;
    }) => unknown;
    const editor = rt.getEditor();
    try {
      let applied = false;
      const commit = runSemantic((t) => {
        const txState = Object.setPrototypeOf(
          <T>(fn: (state: EditorRead) => T) => read(fn),
          read
        );
        Object.defineProperty(txState, 'transaction', {
          value(fn: (tx: Transaction) => void) {
            fn(t);
            return { __txSpec: true };
          },
        });
        const built = build({ editor, input, state: txState });
        if (built === false || built === null || built === undefined) {
          throw COMMAND_CANCELLED;
        }
        applied = true;
      });
      if (!applied) return false;
      return commit !== null;
    } catch (error) {
      if (error === COMMAND_CANCELLED) return false;
      throw error;
    }
  };

  type NodeOptions = {
    readonly at?: unknown;
    readonly root?: string;
    readonly type?: unknown;
    readonly split?: unknown;
  };
  const resolveType = (type: unknown) => {
    if (!isObj(type) || !('key' in type) || !isString(type.key)) {
      return type;
    }
    return (
      rt.getEditor().kit.pluginsByKey.get(type.key)?.elementType ?? type.key
    );
  };
  const rootOptions = <T extends { readonly root?: string } | undefined>(
    opts: T
  ) => {
    const root = opts?.root ?? scopedRoot;
    return root === undefined ? opts : { ...opts, root };
  };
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
      props?: Readonly<Record<string, unknown>>;
      options: NodeOptions;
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
  const updateHelper = Object.assign(
    ((
      fnOrOptions:
        | ((tx: Transaction, context: UpdateContext) => unknown)
        | CommitMeta,
      maybeFn?: (tx: Transaction, context: UpdateContext) => unknown
    ): unknown => {
      if (isFunction(fnOrOptions)) return runUpdate(fnOrOptions);
      if (isFunction(maybeFn)) return runUpdate(maybeFn, fnOrOptions);
      return refreshPluginProperties(
        createEditorUpdate(rt, read, mergeMeta(fnOrOptions)),
        rt.getEditor().kit
      );
    }) as EditorUpdateHelper,
    {
      blocks: {
        duplicate: (...args: Parameters<Transaction['blocks']['duplicate']>) =>
          runUpdate((t) => t.blocks.duplicate(...args)),
        insert: (...args: Parameters<Transaction['blocks']['insert']>) =>
          runUpdate((t) => t.blocks.insert(...args)),
        reset: (...args: Parameters<Transaction['blocks']['reset']>) =>
          runUpdate((t) => t.blocks.reset(...args)),
        set: (...args: Parameters<Transaction['blocks']['set']>) =>
          runUpdate((t) => t.blocks.set(...args)),
      },
      break: {
        insert: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic((t) => {
                rt.runWithCommandMiddleware('insertBreak', opts, (resolved) =>
                  dispatchInput(rt, t, 'insertBreak', '', () =>
                    t.break.insert(resolved)
                  )
                );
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
        newBatch: () => {
          if (!rt.isWriteBlocked()) rt.historyMetaStack?.push({ merge: false });
        },
        skip: () => {
          if (!rt.isWriteBlocked()) rt.historyMetaStack?.push({ save: false });
        },
        withoutMerging: (fn: () => void) =>
          runHistoryScope(rt.withoutMerging, { merge: false }, fn),
        withoutSaving: (fn: () => void) =>
          runHistoryScope(rt.withoutSaving, { save: false }, fn),
      },
      marks: {
        add: (
          keyOrMap: string | Readonly<Record<string, unknown>>,
          value: unknown = true
        ) =>
          runSemantic((t) => {
            t.marks.add(keyOrMap, value);
          }),
        remove: (key: string) =>
          runSemantic((t) => {
            t.marks.remove(key);
          }),
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          runAtPath(path, root, (t, resolved, targetRoot) =>
            t.setLeafMarks(resolved, marks, targetRoot)
          ),
        setStored: (marks: Readonly<Record<string, unknown>> | null) =>
          runSemantic((t) => {
            t.marks.setStored(marks);
          }),
        toggle: (key: string, value: unknown = true) =>
          runSemantic((t) => {
            t.marks.toggle(key, value);
          }),
      },
      nodes: {
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: NodeOptions
        ) =>
          runNodeCommand('insertNodes', { nodes, options: lowerOptions(opts) }),
        merge: (opts?: { readonly at?: any; readonly root?: string }) =>
          runSemantic((t) => {
            t.nodes.merge(rootOptions(opts));
          }),
        move: (opts: {
          readonly at?: any;
          readonly root?: string;
          readonly to: any;
        }) =>
          runSemantic((t) => {
            t.nodes.move(rootOptions(opts));
          }),
        remove: (opts?: NodeOptions) =>
          runNodeCommand('removeNodes', { options: lowerOptions(opts) }),
        set: (props: Readonly<Record<string, unknown>>, opts?: NodeOptions) =>
          runNodeCommand('setNodes', { props, options: lowerOptions(opts) }),
        split: (opts?: {
          readonly always?: boolean;
          readonly at?: any;
          readonly position?: number;
          readonly root?: string;
        }) =>
          runSemantic((t) => {
            t.nodes.split(rootOptions(opts));
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: any; readonly root?: string }
        ) =>
          runSemantic((t) => {
            t.nodes.unset(keys, rootOptions(opts));
          }),
      },
      plugins: {
        install: (...plugins: any[]) => rt.getEditor().install?.(...plugins),
        reconfigure: (slotOrPlugin: any, next?: any) => {
          if (rt.isWriteBlocked() || next === undefined) {
            return;
          }
          reconfigureEditorPlugins(rt.getEditor(), slotOrPlugin, next);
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
        if (commit) {
          return { status: 'committed', value: out };
        }
        const refusal = rt.getLastRefusal?.();
        return {
          ...(refusal !== undefined ? { refusal } : {}),
          status: refusal !== undefined ? 'refused' : 'unchanged',
          value: out,
        };
      },
      selection: {
        collapse: (opts?: {
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
        }) =>
          runScoped((t) => {
            t.selection.collapse(opts);
          }),
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
          readonly reverse?: boolean;
          readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
        }) =>
          runScoped((t) => {
            rt.runWithCommandMiddleware('moveSelection', opts, (resolved) =>
              t.selection.move(resolved)
            );
          }),
        set: (selection: Selection | null) =>
          runScoped((t) => t.setSelection(selection)),
        setNodes: (
          targets: readonly any[],
          opts?: Readonly<Record<string, unknown>>
        ) =>
          runScoped((t) => {
            t.selection.setNodes(targets, opts);
          }),
      },
      slice: {
        delete: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware('deleteSlice', opts, () =>
                  runSemantic((t) => {
                    t.slice.delete(opts);
                  })
                )
              ),
        replace: (slice: any, opts?: Record<string, unknown>) => {
          if (rt.isWriteBlocked()) return null;
          return runSemantic(() =>
            rt.runWithCommandMiddleware(
              'replaceSlice',
              { ...opts, slice },
              (resolved) => {
                const rec = resolved as { readonly slice?: any } & Record<
                  string,
                  unknown
                >;
                const nextSlice = rec && 'slice' in rec ? rec.slice : slice;
                return runSemantic((t) => {
                  t.slice.replace(nextSlice, rec ?? opts);
                });
              }
            )
          );
        },
      },
      text: {
        delete: (...args: [any?, any?, any?, any?]) =>
          runTextDelete(rt, read, runSemantic, ...args),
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
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware(
                  'delete',
                  { ...opts, direction: 'forward' },
                  () =>
                    runSemantic((t) => {
                      t.text.deleteForward(opts);
                    })
                )
              ),
        insert: (...args: [any, any?, any?, any?]) =>
          runTextInsert(rt, read, runSemantic, ...args),
      },
      value: {
        repair: () => runScoped((t) => t.value.repair()),
        replace: (next: DocumentValue | readonly Descendant[]) =>
          runScoped((t) => t.value.replace(next)),
      },
    }
  );

  return withPluginProperties(updateHelper, (key) => {
    const editor = rt.getEditor();
    const entry = editor.kit.pluginsByKey.get(key);
    if (!entry) return undefined;
    const instance = editor.plugin(entry.handle);
    if (!instance.installed) return undefined;
    return {
      ...instance.commands,
      ...instance.update,
    };
  });
}
