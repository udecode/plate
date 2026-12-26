import type { Binding, Intent, IntentBinding } from './intents';

export type InputStage<T extends Binding['intent'] = Intent> =
  | { readonly event: string; readonly handle: Intent }
  | { readonly event: string; readonly observe: EventListener }
  | IntentBinding<T>;

export type Listener = readonly [EventTarget, string, EventListener, boolean?];
