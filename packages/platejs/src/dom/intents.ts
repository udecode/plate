import { getOrInit } from '../core/plugin-utils';

/** The function is both the identity of an input action and its default behavior. */
export type Intent = (event: Event) => boolean;

type Action = (...args: never[]) => unknown;

/** Run an override before the default action for this exact intent function. */
export interface IntentBinding<T extends Action = Intent> {
  readonly intent: T;
  readonly run: NoInfer<T>;
}

export type Binding = IntentBinding<Action>;

/** Resolve once per kit. The first override to return a result owns the action. */
export function compileIntents(bindings: readonly Binding[]) {
  const handlers = new Map<Action, Action[]>();
  for (const { intent, run } of bindings) {
    getOrInit(handlers, intent, () => []).push(run);
  }
  return <T extends Action>(intent: T): T => {
    const list = handlers.get(intent);
    if (!list) return intent;
    return ((...args: never[]) => {
      for (const run of list) {
        const result = run(...args);
        if (result) return result;
      }
      return intent(...args);
    }) as T;
  };
}
