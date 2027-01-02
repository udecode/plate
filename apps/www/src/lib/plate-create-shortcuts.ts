import { isEditableEventTarget } from '@/lib/is-editable-target';

export type CreateShortcutAction =
  | 'open-preset'
  | 'randomize'
  | 'redo'
  | 'reset'
  | 'toggle-theme'
  | 'undo';

/**
 * Reads the `/create` shortcut a key press asks for. The page and its preview
 * frame share it, because a key press only reaches the frame that has focus.
 */
export function getCreateShortcut(
  event: KeyboardEvent
): CreateShortcutAction | null {
  if (
    isEditableEventTarget(event) ||
    typeof event.key !== 'string' ||
    event.altKey
  ) {
    return null;
  }

  const key = event.key.toLowerCase();

  if (event.metaKey || event.ctrlKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';

    return key === 'y' && event.ctrlKey ? 'redo' : null;
  }
  if (key === 'r') return event.shiftKey ? 'reset' : 'randomize';
  if (event.shiftKey) return null;
  if (key === 'o') return 'open-preset';

  return key === 'd' ? 'toggle-theme' : null;
}
