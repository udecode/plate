import { BaseLockPlugin, type LockLocation } from '../../../features/lock';
import { toReactPlugin, useEditorSelector } from '../../react';

export const LockPlugin = toReactPlugin(BaseLockPlugin);

export function useIsLocked(at?: LockLocation | null): boolean {
  return useEditorSelector((editor) => {
    if (at === null) return false;
    try {
      return editor.use(BaseLockPlugin).api.isLocked(at);
    } catch {
      return false;
    }
  });
}

export function useIsOwnLocked(at?: LockLocation | null): boolean {
  return useEditorSelector((editor) => {
    if (at === null) return false;
    try {
      return editor.use(BaseLockPlugin).api.isOwnLocked(at);
    } catch {
      return false;
    }
  });
}
