import type { Editor } from '../core';
import { isComposingKeyEvent } from './composing-key';
import { runShortcut } from './input/shortcuts';

type KeyDownHandler = (event: KeyboardEvent, composing: boolean) => void;

const handlers =
  /*#__PURE__*/
  new WeakMap<HTMLElement, KeyDownHandler>();

export function registerEditableKeyDownHandler(
  editable: HTMLElement,
  handler: KeyDownHandler
): () => void {
  handlers.set(editable, handler);
  return () => {
    if (handlers.get(editable) === handler) handlers.delete(editable);
  };
}

export function runEditableKeyDownHandler(
  editable: HTMLElement,
  event: KeyboardEvent,
  editor: Editor,
  readOnly: boolean,
  leaseActive: boolean
): boolean {
  if (editable.getAttribute('aria-disabled') === 'true') return true;
  const composing = isComposingKeyEvent(event, leaseActive);
  if (
    !composing &&
    !event.defaultPrevented &&
    runShortcut(editor, editable, event, readOnly)
  ) {
    // native-override: shortcuts precede React and browser defaults.
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  handlers.get(editable)?.(event, composing);
  return composing || event.defaultPrevented;
}
