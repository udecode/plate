import { getOrInit } from '../core/plugin-utils';

/** Input event handler returning whether the intent consumed the event. */
export type Intent = (event: Event) => boolean;
type Action = (...args: never[]) => unknown;
/** Overrides a shared input intent handler with custom behavior. */
export interface IntentBinding<T extends Action = Intent> {
  readonly intent: T;
  readonly run: NoInfer<T>;
}
export type Binding = IntentBinding<Action>;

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
        const res = run(...args);
        if (res) return res;
      }
      return intent(...args);
    }) as T;
  };
}
