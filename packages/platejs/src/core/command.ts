import type { Transaction } from '../kernel/model';
import { defineFacet, facet } from './facet';

/** How deep commands may call each other. */
const MAX_DEPTH = 32;

/** An edit that plugins can change. Call it in an update, or pass it to `tx.run`. */
export interface Command<In = void, Out = boolean> {
  (tx: Transaction, input: In): Out;
  readonly commandName: string;
}
/** Middleware handler intercepting a command invocation with access to `next`. */
export type OverrideHandler<In, Out> = (
  context: Readonly<{
    tx: Transaction;
    input: In;
    /** Runs the overrides after this one, and then the command. Without input it passes on what came in. */
    next(input?: In): Out;
  }>
) => Out;
interface CommandEntry {
  readonly command: Command<never, unknown>;
  readonly handler: OverrideHandler<never, unknown>;
}
type Handlers = ReadonlyArray<OverrideHandler<never, unknown>>;
/** What changes a command. */
export const commandFacet =
  /*#__PURE__*/
  defineFacet<CommandEntry, ReadonlyMap<CommandEntry['command'], Handlers>>(
    'command',
    (entries) => {
      const map = new Map<CommandEntry['command'], Handlers>();
      for (const { command, handler } of entries) {
        map.set(command, [...(map.get(command) ?? []), handler]);
      }
      return map;
    }
  );

let depth = 0;

/** Makes a command. `run` is what it does when no plugin overrides it. */
export function defineCommand<In = void, Out = boolean>(
  name: string,
  run: (tx: Transaction, input: In) => Out
): Command<In, Out> {
  const command = (tx: Transaction, input: In): Out => {
    const handlers = facet(tx, commandFacet).get(command) as
      | ReadonlyArray<OverrideHandler<In, Out>>
      | undefined;
    const from = (index: number, value: In): Out => {
      const handler = handlers?.[index];
      if (!handler) return run(tx, value);
      return handler({
        tx,
        input: value,
        next: (...args) =>
          from(index + 1, args.length ? (args[0] as In) : value),
      });
    };
    if (depth >= MAX_DEPTH) {
      throw new Error(`Command "${name}" calls itself without an end`);
    }
    depth += 1;
    try {
      return from(0, input);
    } finally {
      depth -= 1;
    }
  };
  command.commandName = name;
  return command;
}
