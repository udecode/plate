import {
  isLocked,
  isOwnLocked,
  type LockLocation,
  LockPlugin,
} from '../../../features/lock';
import { useEditor, useEditorSelector } from '../../../react/primitives';

export { LockPlugin };

/** Returns whether a document location is currently locked. */
export function useIsLocked(at?: LockLocation | null): boolean {
  return useEditorSelector(useEditor(), (editor) => {
    if (at === null) return false;
    try {
      return isLocked(editor, at);
    } catch {
      return false;
    }
  });
}

/** Returns whether a document location is locked by the current user. */
export function useIsOwnLocked(at?: LockLocation | null): boolean {
  return useEditorSelector(useEditor(), (editor) => {
    if (at === null) return false;
    try {
      return isOwnLocked(editor, at);
    } catch {
      return false;
    }
  });
}
