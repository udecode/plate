import type { PluginNode, Precedence } from './facet';
import { BUILTIN_CMD_RUNNER, PLUGIN_NODE } from './plugin-core';
import { failErr, failType, getOrInit, isObj, isString } from './plugin-utils';
import { getTxDraft } from './tx-internal';
import type { Transaction } from './tx-types';
import { optRoot } from './tx-utils';

/** Maximum nested `tx.run` command invocation depth before aborting with an error naming the command. */
export const MAX_CMD_DEPTH = 32;

/** Internal symbol attaching an optional per-hop input normalizer to a `Command`. */
export const COMMAND_NORMALIZE = Symbol('commandNormalize');

/** Overridable command token identified by reference (`name` is for diagnostics only). */
export interface Command<In = void, Out = boolean> {
  readonly name: string;
  readonly run: (tx: Transaction, input: In) => Out;
}

/** Context supplied to a `Command` override handler. */
export interface CommandOverrideContext<In, Out> {
  readonly input: In;
  readonly next: (input?: In) => Out;
  readonly tx: Transaction;
}

/** Handler that wraps a `Command` execution in the precedence-ordered override chain. */
export type CommandOverrideHandler<In, Out> = (
  ctx: CommandOverrideContext<In, Out>
) => Out;

export interface CommandPluginNode<In = any, Out = any> extends PluginNode {
  readonly [PLUGIN_NODE]: 'command';
  readonly command: Command<In, Out>;
  readonly handler: CommandOverrideHandler<In, Out>;
  readonly precedence: Precedence;
}

export type CommandOverrideMap = ReadonlyMap<
  Command<any, any>,
  ReadonlyArray<CommandOverrideHandler<any, any>>
>;

const runDefinedCommand = <In, Out>(
  tx: Transaction,
  _draft: unknown,
  command: Command<In, Out>,
  raw: In,
  ov: CommandOverrideMap | undefined
): Out => runCommand(tx, command, raw, ov);

/** Defines an overridable command token executed via `tx.run(command, ...input)`. */
export function defineCommand<In = void, Out = boolean>(
  name: string,
  run: (tx: Transaction, input: In) => Out
): Command<In, Out> {
  if (!name) failErr('Command name cannot be empty.');
  return Object.freeze({
    [BUILTIN_CMD_RUNNER]: runDefinedCommand,
    name,
    run,
  });
}

/** Registers an override handler for `command` at the given precedence (`default` when omitted). */
export function override<In, Out>(
  command: Command<In, Out>,
  handler: CommandOverrideHandler<In, Out>,
  options?: { readonly precedence?: Precedence }
): PluginNode {
  if (typeof handler !== 'function') {
    failType('override() requires a handler function.');
  }
  return Object.freeze({
    [PLUGIN_NODE]: 'command' as const,
    command,
    handler,
    precedence: options?.precedence ?? 'default',
  } satisfies CommandPluginNode<In, Out>);
}

/** Returns true when `overrides` has at least one registered handler for `command`. */
export const hasCommandOverrides = (
  overrides: CommandOverrideMap | undefined,
  command: Command<any, any>
): boolean => Boolean(overrides?.get(command)?.length);

/**
 * Runs `command` through its precedence-ordered override chain using `baseRun` as the terminal
 * implementation. Enforces `MAX_CMD_DEPTH` and non-reentrant override dispatch.
 */
export function runCommandWithBase<In, Out>(
  tx: Transaction,
  command: Command<In, Out>,
  input: In,
  overrides: CommandOverrideMap | undefined,
  baseRun: (tx: Transaction, input: In) => Out
): Out {
  const draft = getTxDraft(tx);
  const state = draft
    ? (draft.cmdState ??= { active: new Map(), depth: 0 })
    : undefined;
  if (state && state.depth >= MAX_CMD_DEPTH) {
    failErr(
      `Command "${command.name}" exceeded maximum command depth (${MAX_CMD_DEPTH}).`
    );
  }
  if (state) state.depth += 1;
  const handlers = overrides?.get(command);
  const wasSealed = draft?.sealed ?? false;
  try {
    if (!handlers?.length) {
      return baseRun(tx, input);
    }
    const norm = (
      command as { readonly [COMMAND_NORMALIZE]?: (n: In, p: In) => In }
    )[COMMAND_NORMALIZE];
    const getActive = (s: typeof state) =>
      s ? getOrInit(s.active, command, () => new Set()) : undefined;
    const dispatch = (
      curTx: Transaction,
      idx: number,
      cur: In,
      activeSet: Set<unknown> | undefined
    ): Out => {
      let nextIdx = idx;
      while (nextIdx < handlers.length && activeSet?.has(handlers[nextIdx])) {
        nextIdx += 1;
      }
      if (nextIdx >= handlers.length) {
        if (!activeSet) return baseRun(curTx, cur);
        const added: unknown[] = [];
        for (const h of handlers) {
          if (!activeSet.has(h)) {
            activeSet.add(h);
            added.push(h);
          }
        }
        try {
          return baseRun(curTx, cur);
        } finally {
          for (const h of added) activeSet.delete(h);
        }
      }
      const handler = handlers[nextIdx];
      activeSet?.add(handler);
      try {
        return handler({
          input: cur,
          next: (...a: [input?: In]) => {
            const nextInput = a.length
              ? norm
                ? norm(a[0] as In, cur)
                : (a[0] as In)
              : cur;
            const curDraft = getTxDraft(curTx);
            if (curDraft?.sealed && !wasSealed) {
              const ed = curDraft.params.editor as
                | { tx: (fn: (t: Transaction) => void) => unknown }
                | undefined;
              if (ed) {
                let out = false as Out;
                ed.tx((freshTx) => {
                  const fd = getTxDraft(freshTx);
                  const fs = fd
                    ? (fd.cmdState ??= { active: new Map(), depth: 0 })
                    : undefined;
                  out = dispatch(
                    freshTx,
                    nextIdx + 1,
                    nextInput,
                    getActive(fs)
                  );
                });
                return out;
              }
            }
            activeSet?.delete(handler);
            try {
              return dispatch(curTx, nextIdx + 1, nextInput, activeSet);
            } finally {
              activeSet?.add(handler);
            }
          },
          tx: curTx,
        });
      } finally {
        activeSet?.delete(handler);
      }
    };
    return dispatch(tx, 0, input, getActive(state));
  } finally {
    if (state) {
      state.depth -= 1;
      if (state.active.get(command)?.size === 0) {
        state.active.delete(command);
      }
    }
  }
}

/** Runs `command` through its override chain with `command.run` as the terminal implementation. */
export const runCommand = <In, Out>(
  tx: Transaction,
  command: Command<In, Out>,
  input: In,
  overrides?: CommandOverrideMap
): Out => runCommandWithBase(tx, command, input, overrides, command.run);

const EMPTY_INSERT_DATA =
  /*#__PURE__*/
  Object.freeze({
    files: [],
    getData: () => '',
    types: [],
  });

/** Normalizes a rewritten `InsertDataInput` (`getData` or plain `{ text }`) into a `DataTransfer`-like object. */
export function normalizeInsertData<T>(resolved: unknown, prev: T): T {
  if (resolved === prev) return prev;
  if (isObj(resolved)) {
    const prevObj = isObj(prev);
    const hasGetData = typeof resolved.getData === 'function';
    const hasText = 'text' in resolved;
    if (
      hasGetData &&
      resolved.getData !== (prevObj ? prev.getData : undefined) &&
      (!hasText || (prevObj && 'text' in prev && resolved.text === prev.text))
    ) {
      if (!hasText) return resolved as T;
      const copy = { ...resolved };
      delete copy.text;
      return copy as T;
    }
    if (hasText) {
      const txt = resolved.text;
      return (isString(txt)
        ? {
            files: [],
            getData: (t: string) => (t === 'text/plain' ? txt : ''),
            ...optRoot(isString(resolved.root) ? resolved.root : undefined),
            text: txt,
            types: txt ? ['text/plain'] : [],
          }
        : EMPTY_INSERT_DATA) as unknown as T;
    }
    if (hasGetData) return resolved as T;
  }
  return EMPTY_INSERT_DATA as unknown as T;
}
