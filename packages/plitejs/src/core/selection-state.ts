import type { AnyEditor as Editor } from '../interfaces/editor';
import { getOwnerStore, peekOwnerStore } from './owner-store';
import { NO_CARET, type SettledCaret, storedCaret } from './set-root';

export const getSelectionStateCaret = (editor: Editor): SettledCaret =>
  (peekOwnerStore(editor)?.currentCaret as SettledCaret | undefined) ??
  NO_CARET;

export const setSelectionStateCaret = (
  editor: Editor,
  caret: SettledCaret
): SettledCaret => {
  const store = getOwnerStore(editor);
  const previous = (store.currentCaret as SettledCaret | undefined) ?? NO_CARET;
  const stored = storedCaret(caret, previous);

  store.currentCaret = stored;

  return stored;
};
