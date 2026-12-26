import type { PluginNode, Precedence } from './facet';
import {
  BUILTIN_CMD_RUNNER,
  CMD_OVERRIDE_RUNNER,
  PLUGIN_NODE,
} from './plugin-core';
import * as U from './plugin-utils';
import { getTxDraft } from './tx-internal';
import type { Transaction } from './tx-types';
import { optRoot } from './tx-utils';

const { freeze } = Object;
type Tx = Transaction;

/** Maximum nested `tx.run` command invocation depth before aborting with an error naming the command. */
export const MAX_CMD_DEPTH = 32;
export const COMMAND_NORMALIZE = Symbol('commandNormalize');
/** Overridable command token identified by reference (`name` is for diagnostics only). */
export interface Command<In = void, Out = boolean> {
  readonly name: string;
  readonly run: (tx: Tx, input: In) => Out;
}
/** Context supplied to a `Command` override handler. */
export interface CommandOverrideContext<In, Out> {
  readonly input: In;
  readonly next: (input?: In) => Out;
  readonly tx: Tx;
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

const runDef = <I, O>(
  tx: Tx,
  _d: unknown,
  c: Command<I, O>,
  raw: I,
  ov?: CommandOverrideMap
): O => runCommand(tx, c, raw, ov);
const stateOf = (tx: Tx) => {
  const d = getTxDraft(tx);
  return d ? (d.cmdState ??= { active: new Map(), depth: 0 }) : undefined;
};

/** Defines an overridable command token executed via `tx.run(command, ...input)`. */
export function defineCommand<In = void, Out = boolean>(
  name: string,
  run: (tx: Tx, input: In) => Out
): Command<In, Out> {
  if (!name) U.failErr('Command name cannot be empty.');
  return freeze({ [BUILTIN_CMD_RUNNER]: runDef, name, run });
}

/** Registers an override handler for `command` at the given precedence (`default` when omitted). */
export function override<In, Out>(
  command: Command<In, Out>,
  handler: CommandOverrideHandler<In, Out>,
  o?: { readonly precedence?: Precedence }
): PluginNode {
  if (!U.isFunction(handler)) {
    U.failType('override() requires a handler function.');
  }
  return freeze({
    [CMD_OVERRIDE_RUNNER]: runCommandWithBase,
    [PLUGIN_NODE]: 'command' as const,
    command,
    handler,
    precedence: o?.precedence ?? 'default',
  } as CommandPluginNode<In, Out>);
}

export const hasCommandOverrides = (
  ov: CommandOverrideMap | undefined,
  c: Command<any, any>
) => Boolean(ov?.get(c)?.length);

export function runCommandWithBase<In, Out>(
  tx: Tx,
  cmd: Command<In, Out>,
  input: In,
  ov: CommandOverrideMap | undefined,
  baseRun: (tx: Tx, input: In) => Out
): Out {
  const draft = getTxDraft(tx);
  const st = stateOf(tx);
  if (st && st.depth >= MAX_CMD_DEPTH) {
    U.failErr(
      `Command "${cmd.name}" exceeded maximum command depth (${MAX_CMD_DEPTH}).`
    );
  }
  if (st) st.depth += 1;
  const hs = ov?.get(cmd);
  const wasSealed = draft?.sealed ?? false;
  try {
    if (!hs?.length) return baseRun(tx, input);
    const norm = (
      cmd as { readonly [COMMAND_NORMALIZE]?: (n: In, p: In) => In }
    )[COMMAND_NORMALIZE];
    const actOf = (s: typeof st) =>
      s ? U.getOrInit(s.active, cmd, () => new Set()) : undefined;
    const go = (t: Tx, idx: number, cur: In, act?: Set<unknown>): Out => {
      let i = idx;
      while (i < hs.length && act?.has(hs[i])) i += 1;
      if (i >= hs.length) {
        if (!act) return baseRun(t, cur);
        const add = hs.filter((h) => !act.has(h));
        add.forEach((h) => act.add(h));
        try {
          return baseRun(t, cur);
        } finally {
          add.forEach((h) => act.delete(h));
        }
      }
      const h = hs[i];
      act?.add(h);
      try {
        return h({
          input: cur,
          next: (...a: [input?: In]) => {
            const nxt = a.length
              ? norm
                ? norm(a[0] as In, cur)
                : (a[0] as In)
              : cur;
            const cd = getTxDraft(t);
            const ed =
              cd?.sealed && !wasSealed
                ? (cd.params.editor as
                    | { tx: (f: (x: Tx) => void) => unknown }
                    | undefined)
                : undefined;
            if (ed) {
              let out = false as Out;
              ed.tx((ft) => {
                out = go(ft, i + 1, nxt, actOf(stateOf(ft)));
              });
              return out;
            }
            act?.delete(h);
            try {
              return go(t, i + 1, nxt, act);
            } finally {
              act?.add(h);
            }
          },
          tx: t,
        });
      } finally {
        act?.delete(h);
      }
    };
    return go(tx, 0, input, actOf(st));
  } finally {
    if (st) {
      st.depth -= 1;
      if (!st.active.get(cmd)?.size) st.active.delete(cmd);
    }
  }
}

export const runCommand = <In, Out>(
  tx: Tx,
  c: Command<In, Out>,
  input: In,
  ov?: CommandOverrideMap
): Out => runCommandWithBase(tx, c, input, ov, c.run);

const EMPTY_DATA =
  /*#__PURE__*/
  Object.freeze({ files: [], getData: () => '', types: [] });

/** Normalizes a rewritten `InsertDataInput` (`getData` or plain `{ text }`) into a `DataTransfer`-like object. */
export function normalizeInsertData<T>(res: unknown, prev: T): T {
  if (res === prev) return prev;
  if (!U.isObj(res)) return EMPTY_DATA as unknown as T;
  const pObj = U.isObj(prev);
  const hasGet = U.isFunction(res.getData);
  const hasTxt = 'text' in res;
  if (
    hasGet &&
    res.getData !== (pObj ? prev.getData : undefined) &&
    (!hasTxt || (pObj && 'text' in prev && res.text === prev.text))
  ) {
    if (!hasTxt) return res as T;
    const { text: _t, ...rest } = res;
    return rest as T;
  }
  if (hasTxt) {
    const txt = res.text;
    return (U.isString(txt)
      ? {
          files: [],
          getData: (t: string) => (t === 'text/plain' ? txt : ''),
          ...optRoot(U.isString(res.root) ? res.root : undefined),
          text: txt,
          types: txt ? ['text/plain'] : [],
        }
      : EMPTY_DATA) as unknown as T;
  }
  return (hasGet ? res : EMPTY_DATA) as T;
}
