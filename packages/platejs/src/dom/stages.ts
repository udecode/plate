import type { Editor } from '../core';
import { isInsideNestedEditorRoot } from './input-helpers';
import { compileIntents, type Intent, type IntentBinding } from './intents';
import type { ForeignSurfaceRegistry } from './types';

/** A native event handler, passive observer, or override for a shared intent. */
export type InputStage =
  | { readonly event: string; readonly handle: Intent }
  | { readonly event: string; readonly observe: EventListener }
  | IntentBinding;

export type Listener = readonly [EventTarget, string, EventListener, boolean?];

/** Contribute synchronous input handlers or intent overrides through a plugin's slots. */
export function inputStages(...entries: InputStage[]) {
  return { inputStages: entries };
}

export function bindEditorStages(
  editor: Editor,
  editable: HTMLElement,
  listeners: readonly Listener[],
  surfaces: ForeignSurfaceRegistry,
  stages: readonly InputStage[] = []
) {
  const bind = () => {
    const installed = [...stages];
    for (const { component } of editor.kit.slots.get('inputStages') ?? []) {
      if (Array.isArray(component)) installed.push(...component);
    }
    return bindStages(listeners, installed, editable, surfaces);
  };
  let release = bind();
  const unsubscribe = editor.subscribe((commit) => {
    if (commit.kitChanged) {
      release();
      release = bind();
    }
  });
  return () => {
    unsubscribe();
    release();
  };
}

/** Group by native target, phase and type. Observers alone cannot cancel a browser action. */
function bindStages(
  listeners: readonly Listener[],
  stages: readonly InputStage[],
  editable: HTMLElement,
  surfaces: ForeignSurfaceRegistry
) {
  const tables = new Map<
    EventTarget,
    Map<
      string,
      {
        capture: boolean;
        event: string;
        handlers: Intent[];
        observers: EventListener[];
        defaults: EventListener[];
      }
    >
  >();
  function bucket(target: EventTarget, event: string, capture = false) {
    let table = tables.get(target);
    if (!table) tables.set(target, (table = new Map()));
    const key = capture ? `+${event}` : event;
    let entry = table.get(key);
    if (!entry) {
      table.set(
        key,
        (entry = { capture, event, handlers: [], observers: [], defaults: [] })
      );
    }
    return entry;
  }
  for (const [target, event, fn, capture] of listeners) {
    bucket(target, event, capture).defaults.push(fn);
  }
  const bindings: IntentBinding[] = [];
  for (const stage of stages) {
    if ('intent' in stage) bindings.push(stage);
    else {
      const entry = bucket(editable, stage.event);
      if ('handle' in stage) entry.handlers.push(stage.handle);
      else entry.observers.push(stage.observe);
    }
  }
  const dispatch = compileIntents(bindings);
  const remove: Array<() => void> = [];
  for (const [target, table] of tables) {
    for (const {
      event,
      capture,
      handlers,
      observers,
      defaults,
    } of table.values()) {
      const hasHandlers = handlers.length > 0 || defaults.length > 0;
      const composition =
        target === editable && event.startsWith('composition');
      const run = (ev: Event) => {
        if (
          (composition && surfaces.contains(ev.target)) ||
          (target === editable && isInsideNestedEditorRoot(editable, ev.target))
        ) {
          return;
        }
        for (const observe of observers) observe(ev);
        for (const handle of handlers) {
          if (dispatch(handle, ev)) {
            // native-override: a stage handled the intent, so the browser must not repeat it.
            if (ev.cancelable) ev.preventDefault();
            return;
          }
        }
        for (const fn of defaults) fn(ev);
      };
      target.addEventListener(event, run, { capture, passive: !hasHandlers });
      remove.push(() => target.removeEventListener(event, run, capture));
    }
  }
  return () => {
    for (const dispose of remove) dispose();
  };
}
