import type { Editor, Receipt, Selection } from '../core';
import { sameJson } from '../core/json';
import { createSignal } from '../core/signal';
import type { AIActivity, AIActivityStore } from './types';

/** Follows a selection through an edit. Null when what it was in is gone. */
function follow(selection: Selection, receipt: Receipt): Selection | null {
  if (selection.kind === 'text') {
    const { anchor, focus } = selection.range;
    const target = anchor.pos === focus.pos ? anchor : selection.range;
    const [range] = receipt.map(target).pieces;
    return range ? { kind: 'text', range } : null;
  }
  const keys = selection.kind === 'node' ? selection.keys : [];
  return keys.every((key) => receipt.after.doc.node(key)) ? selection : null;
}

/** What an agent does now. Its place moves with the edits of everybody. */
export function createActivity(editor: Editor): AIActivityStore {
  const signal = createSignal();
  let now: AIActivity | null = null;
  let stop: (() => void) | null = null;
  const put = (next: AIActivity | null): void => {
    if (sameJson(now, next)) return;
    now = next;
    if (!now) {
      stop?.();
      stop = null;
    }
    signal.tell();
  };
  return {
    get: () => now,
    set(next) {
      put(next);
      if (now && !stop) {
        stop = editor.subscribe((receipt) => {
          if (now?.selection) {
            put({ ...now, selection: follow(now.selection, receipt) });
          }
        });
      }
    },
    subscribe: signal.subscribe,
  };
}
