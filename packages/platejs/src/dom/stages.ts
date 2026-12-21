import type { Editor } from '../core';
import { inputStages as collectStages } from '../core/input-stages';
import { getOrInit } from '../core/plugin-utils';
import { isInsideNestedEditorRoot } from './input-helpers';
import { historyKey } from './input/android';
import { inputFeatures } from './input/features';
import {
  compileIntents,
  type Intent,
  type Binding,
  type IntentBinding,
} from './intents';
import { getActiveElement } from './platform';
import type { ForeignSurfaceRegistry } from './types';

const eventTargetEl = (t: EventTarget | null) =>
  t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
const inNonEditableChild = (el: HTMLElement, a: Element) => {
  const ce = a.closest('[contenteditable]');
  return Boolean(
    ce && ce !== el && ce.getAttribute('contenteditable') === 'false'
  );
};

/** A native event handler, passive observer, or override for a shared intent. */
export type InputStage<T extends Binding['intent'] = Intent> =
  | { readonly event: string; readonly handle: Intent }
  | { readonly event: string; readonly observe: EventListener }
  | IntentBinding<T>;

export type Listener = readonly [EventTarget, string, EventListener, boolean?];

/** Contribute synchronous input handlers or intent overrides through a plugin's slots. */
export function inputStages<T extends Array<Binding['intent']>>(
  ...entries: { [K in keyof T]: InputStage<T[K]> }
) {
  return collectStages<InputStage<T[number]>>(...entries);
}

export function bindEditorStages(
  editor: Editor,
  editable: HTMLElement,
  listeners: () => readonly Listener[],
  surfaces: ForeignSurfaceRegistry,
  initial: readonly InputStage[] = []
) {
  let stages = initial;
  let native = listeners();
  let release: (() => void) | undefined;
  const bind = () => {
    release?.();
    release = bindStages(
      native,
      [...stages, ...inputFeatures(editor).stages],
      editable,
      surfaces
    );
  };
  bind();
  const unsubscribe = editor.subscribe((commit) => {
    if (commit.kitChanged) {
      native = listeners();
      bind();
    }
  });
  return {
    update(next: readonly InputStage[] = []) {
      if (
        stages.length === next.length &&
        stages.every((s, i) => s === next[i])
      ) {
        return;
      }
      stages = next;
      bind();
    },
    destroy() {
      unsubscribe();
      release?.();
    },
  };
}

/** Group by native target, phase and type. Observers alone cannot cancel a browser action. */
function bindStages(
  listeners: readonly Listener[],
  stages: readonly InputStage[],
  editable: HTMLElement,
  surfaces: ForeignSurfaceRegistry
) {
  type Group = {
    capture: boolean;
    event: string;
    handlers: Intent[];
    observers: EventListener[];
    defaults: EventListener[];
  };
  const tables = new Map<EventTarget, Map<string, Group>>();
  function bucket(target: EventTarget, event: string, capture = false) {
    const table = getOrInit(tables, target, () => new Map());
    return getOrInit(table, capture ? `+${event}` : event, () => ({
      capture,
      event,
      handlers: [],
      observers: [],
      defaults: [],
    }));
  }
  for (const [target, event, fn, capture] of listeners) {
    bucket(target, event, capture).defaults.push(fn);
  }
  const resolve = compileIntents(stages.filter((stage) => 'intent' in stage));
  for (const stage of stages) {
    if ('intent' in stage) continue;
    const entry = bucket(editable, stage.event);
    if ('handle' in stage) entry.handlers.push(resolve(stage.handle));
    else entry.observers.push(stage.observe);
  }
  const remove: Array<() => void> = [];
  for (const [target, table] of tables) {
    for (const group of table.values()) {
      const { event, capture, handlers, observers, defaults } = group;
      const passive = !handlers.length && !defaults.length;
      const keydown = event === 'keydown';
      const input = keydown || event.startsWith('composition');
      const run = (ev: Event) => {
        if (target === editable && ev.target !== editable) {
          if (isInsideNestedEditorRoot(editable, ev.target)) return;
          if (input) {
            const el = eventTargetEl(ev.target);
            const foreign = surfaces.contains(ev.target);
            const doc = editable.ownerDocument;
            // A closed shadow tree retargets key events and activeElement to its host.
            const source =
              el === doc.activeElement ? getActiveElement(doc) : el;
            if (
              (foreign && foreign.kind !== 'foreign-widget') ||
              source?.closest('input,textarea,select') ||
              ((foreign ||
                source?.closest('button') ||
                (keydown && el && inNonEditableChild(editable, el))) &&
                (!keydown ||
                  historyKey(ev as KeyboardEvent) === undefined ||
                  (source as HTMLElement | null)?.isContentEditable))
            ) {
              return;
            }
          }
        }
        for (const observe of observers) observe(ev);
        for (const handle of handlers) {
          if (handle(ev)) {
            // native-override: a stage handled the intent, so the browser must not repeat it.
            if (ev.cancelable) ev.preventDefault();
            return;
          }
        }
        for (const fn of defaults) fn(ev);
      };
      target.addEventListener(event, run, { capture, passive });
      remove.push(() => target.removeEventListener(event, run, capture));
    }
  }
  return () => {
    for (const dispose of remove) dispose();
  };
}
