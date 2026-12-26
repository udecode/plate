import type { Editor } from '../core';
import { getOrInit } from '../core/plugin-utils';
import { elOf } from './dom-tree';
import { isInsideNonEditableDescendant } from './editing-host';
import { isInsideNestedEditorRoot } from './input-helpers';
import { historyKey } from './input/android';
import { inputFeatures } from './input/features';
import {
  type Binding,
  compileIntents,
  type Intent,
  type IntentBinding,
} from './intents';
import { getActiveElement } from './platform';
import type { ForeignSurfaceRegistry } from './types';

export type InputStage<T extends Binding['intent'] = Intent> =
  | { readonly event: string; readonly handle: Intent }
  | { readonly event: string; readonly observe: EventListener }
  | IntentBinding<T>;

export type Listener = readonly [EventTarget, string, EventListener, boolean?];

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
  const doc = editable.ownerDocument;
  const bind = () => {
    release?.();
    const all = [...stages, ...inputFeatures(editor).stages];
    const tables = new Map<
      EventTarget,
      Map<string, readonly [EventListener[], Intent[], EventListener[]]>
    >();
    const bucket = (target: EventTarget, event: string, cap = false) =>
      getOrInit(
        getOrInit(tables, target, () => new Map()),
        cap ? `+${event}` : event,
        () => [[], [], []] as const
      );
    for (const [t, ev, fn, cap] of native) bucket(t, ev, cap)[0].push(fn);
    const resolve = compileIntents(all.filter((s) => 'intent' in s));
    for (const s of all) {
      if ('intent' in s) continue;
      const g = bucket(editable, s.event);
      if ('handle' in s) g[1].push(resolve(s.handle));
      else g[2].push(s.observe);
    }
    const remove: Array<() => void> = [];
    for (const [target, table] of tables) {
      for (const [k, [defaults, handlers, observers]] of table) {
        const capture = k.startsWith('+');
        const event = capture ? k.slice(1) : k;
        const keydown = event === 'keydown';
        const input = keydown || event.startsWith('composition');
        const run = (ev: Event) => {
          if (target === editable && ev.target !== editable) {
            if (isInsideNestedEditorRoot(editable, ev.target)) return;
            if (input) {
              const el = elOf(ev.target);
              const foreign = surfaces.contains(ev.target);
              const src = el === doc.activeElement ? getActiveElement(doc) : el;
              if (
                (foreign && foreign.kind !== 'foreign-widget') ||
                src?.closest('input,textarea,select') ||
                ((foreign ||
                  src?.closest('button') ||
                  (keydown &&
                    el &&
                    isInsideNonEditableDescendant(editable, el))) &&
                  (!keydown ||
                    historyKey(ev as KeyboardEvent) === undefined ||
                    (src as HTMLElement | null)?.isContentEditable))
              ) {
                return;
              }
            }
          }
          for (const fn of observers) fn(ev);
          for (const fn of handlers) {
            if (fn(ev)) {
              // native-override: a stage handled the intent, so the browser must not repeat it.
              if (ev.cancelable) ev.preventDefault();
              return;
            }
          }
          for (const fn of defaults) fn(ev);
        };
        target.addEventListener(event, run, {
          capture,
          passive: !handlers.length && !defaults.length,
        });
        remove.push(() => target.removeEventListener(event, run, capture));
      }
    }
    release = () => remove.forEach((fn) => fn());
  };
  bind();
  const unsub = editor.subscribe((c) => {
    if (c.kitChanged) {
      native = listeners();
      bind();
    }
  });
  return {
    destroy() {
      unsub();
      release?.();
    },
    update(next: readonly InputStage[] = []) {
      if (
        stages.length !== next.length ||
        stages.some((s, i) => s !== next[i])
      ) {
        stages = next;
        bind();
      }
    },
  };
}
