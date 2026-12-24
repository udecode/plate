import {
  BaseLockPlugin,
  isLocked,
  isOwnLocked,
  type LockLocation,
} from '../../../features/lock';
import { toReactPlugin, useEditor, useEditorSelector } from '../../react';

/** React plugin for read-only block and range locking. */
export const LockPlugin = toReactPlugin(BaseLockPlugin);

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
