import type { Location, NodeKey, NodeSelection } from '../../core';
import type { Editor } from '../../lib/editor';
import { getCompiledPlatePlugin } from '../plugin/compilePlateModel';

export type OptionalLockRead = Readonly<{
  containsLocked: (
    at?: Location | NodeKey | NodeSelection | readonly NodeKey[]
  ) => boolean;
  isLocked: (at?: Location | NodeKey | NodeSelection) => boolean;
}>;

/**
 * Probe an installed `lock` plugin without statically importing
 * `BaseLockPlugin`, keeping lock enforcement tree-shakable for editors that
 * do not install it.
 */
export const getOptionalLockRead = (
  editor: Editor
): OptionalLockRead | null => {
  const compiled = getCompiledPlatePlugin(editor, 'lock');

  if (!compiled) return null;

  const { installed, read } = editor.plugin(compiled) as Readonly<{
    installed?: boolean;
    read?: Partial<OptionalLockRead>;
  }>;

  if (
    !installed ||
    !read ||
    typeof read.isLocked !== 'function' ||
    typeof read.containsLocked !== 'function'
  ) {
    return null;
  }

  return read as OptionalLockRead;
};
