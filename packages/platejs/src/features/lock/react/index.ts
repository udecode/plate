import {
  isLocked,
  isOwnLocked,
  type LockLocation,
  LockPlugin,
} from '../../../features/lock';
import { useEditorSelector } from '../../../react/selectors';

export { LockPlugin };

/** Returns whether a document location is currently locked. */
export function useIsLocked(at?: LockLocation | null): boolean {
  return useEditorSelector((editor): boolean => {
    if (at === null) return false;
    try {
      return isLocked(editor, at);
    } catch {
      return false;
    }
  });
}

/** Returns whether a document location is locked directly. */
export function useIsOwnLocked(at?: LockLocation | null): boolean {
  return useEditorSelector((editor): boolean => {
    if (at === null) return false;
    try {
      return isOwnLocked(editor, at);
    } catch {
      return false;
    }
  });
}
