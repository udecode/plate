/** The function is both the identity of an input action and its default behavior. */
export type Intent = (event: Event) => boolean;

/** Run an override before the default action for this exact intent function. */
export interface IntentBinding {
  readonly intent: Intent;
  readonly run: Intent;
}

/** Compiles overrides once, with the first handler accepting an event owning it. */
export function compileIntents(bindings: readonly IntentBinding[]) {
  const handlers = new Map<Intent, Intent[]>();
  for (const { intent, run } of bindings) {
    const list = handlers.get(intent);
    if (list) list.push(run);
    else handlers.set(intent, [run]);
  }
  return (intent: Intent, event: Event) =>
    handlers.get(intent)?.some((run) => run(event)) || intent(event);
}
