import { compileExtensions } from './extension';
import { EXTENSION_COMPILER, EXTENSION_NODE } from './extension-core';
import type { ExtensionNode, Precedence } from './facet';
import { isObj, isString } from './plugin-utils';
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

export interface CommandExtensionNode<
  In = any,
  Out = any,
> extends ExtensionNode {
  readonly [EXTENSION_COMPILER]: typeof compileExtensions;
  readonly [EXTENSION_NODE]: 'command';
  readonly command: Command<In, Out>;
  readonly handler: CommandOverrideHandler<In, Out>;
  readonly precedence: Precedence;
}

export type CommandOverrideMap = ReadonlyMap<
  Command<any, any>,
  ReadonlyArray<CommandOverrideHandler<any, any>>
>;

/** Defines an overridable command token executed via `tx.run(command, ...input)`. */
export function defineCommand<In = void, Out = boolean>(
  name: string,
  run: (tx: Transaction, input: In) => Out
): Command<In, Out> {
  if (!name) throw new Error('Command name cannot be empty.');
  return Object.freeze({ name, run });
}

/** Registers an override handler for `command` at the given precedence (`default` when omitted). */
export function override<In, Out>(
  command: Command<In, Out>,
  handler: CommandOverrideHandler<In, Out>,
  options?: { readonly precedence?: Precedence }
): ExtensionNode {
  return Object.freeze({
    [EXTENSION_COMPILER]: compileExtensions,
    [EXTENSION_NODE]: 'command' as const,
    command,
    handler,
    precedence: options?.precedence ?? 'default',
  } satisfies CommandExtensionNode<In, Out>);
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
    ? (draft.cmdState ??= { cursors: new Map(), depth: 0 })
    : undefined;
  if (state && state.depth >= MAX_CMD_DEPTH) {
    throw new Error(
      `Command "${command.name}" exceeded maximum command depth (${MAX_CMD_DEPTH}).`
    );
  }
  if (state) state.depth += 1;
  const handlers = overrides?.get(command);
  const start = state?.cursors.get(command)?.at(-1) ?? 0;
  try {
    if (!handlers?.length || start >= handlers.length) {
      return baseRun(tx, input);
    }
    const norm = (
      command as { readonly [COMMAND_NORMALIZE]?: (n: In, p: In) => In }
    )[COMMAND_NORMALIZE];
    let stack = state?.cursors.get(command);
    if (state && !stack) state.cursors.set(command, (stack = []));
    const dispatch = (idx: number, cur: In): Out => {
      if (idx >= handlers.length) return baseRun(tx, cur);
      stack?.push(idx + 1);
      try {
        return handlers[idx]({
          input: cur,
          next: (...a: [input?: In]) =>
            dispatch(
              idx + 1,
              a.length ? (norm ? norm(a[0] as In, cur) : (a[0] as In)) : cur
            ),
          tx,
        });
      } finally {
        stack?.pop();
      }
    };
    return dispatch(start, input);
  } finally {
    if (state) {
      state.depth -= 1;
      if (state.cursors.get(command)?.length === 0) {
        state.cursors.delete(command);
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

const EMPTY_INSERT_DATA = Object.freeze({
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
