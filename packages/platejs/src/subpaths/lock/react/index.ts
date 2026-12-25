import {
  BaseLockPlugin,
  isLocked,
  isOwnLocked,
  type LockLocation,
} from '../../../features/lock';
import { useEditor, useEditorSelector } from '../../../react/primitives';

/** React plugin for read-only block and range locking. */
// oxlint-disable-next-line plate/no-second-name -- v54 compatibility React plugin alias kept under v54 scope freeze; expires 2027-02-28; approved zbeyens
export const LockPlugin = BaseLockPlugin;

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
