import { useCallback, useContext } from 'react';

import type { EditorCommit, Path } from '../..';
import { keyMovedAt } from '../../core/commit';
import { sameResult } from '../../core/same-result';
import { ElementContext } from '../context';
import { readPathByNodeKey } from '../editable/runtime-live-state';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { useEditorContext } from './use-editor-context';
import { useInternalEditorSelector } from './use-editor-selector';

const samePath = (left: Path | null, right: Path | null) => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;

  return left.every((segment, index) => segment === right[index]);
};

type PathSelection<T> =
  | Readonly<{ found: false }>
  | Readonly<{ found: true; value: T }>;

/** Subscribe to the live path for the current rendered element. */
export function useElementPath(): Path | null;
/** Subscribe to a derived path value for the current rendered element. */
export function useElementPath<T>(
  selector: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T | null;
export function useElementPath<T>(
  selector?: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T | Path | null {
  const element = useContext(ElementContext);
  const renderedPath = element?.path ?? null;
  const nodeKey = element?.nodeKey ?? null;
  const root = useEditorContext().read.view.root();
  const customEqualityFn = options?.equalityFn;

  const selectPath = useCallback(
    (editor: ReactRuntimeEditor): PathSelection<T | Path> => {
      const path = readPathByNodeKey(editor, nodeKey) ?? renderedPath;

      if (!path) return { found: false };

      const copy = [...path] as Path;

      return {
        found: true,
        value: selector ? selector(copy) : copy,
      };
    },
    [nodeKey, renderedPath, selector]
  );

  const equalityFn = useCallback(
    (left: PathSelection<T | Path>, right: PathSelection<T | Path>) => {
      if (left.found !== right.found) return false;
      if (!left.found || !right.found) return true;
      if (selector) {
        return customEqualityFn
          ? customEqualityFn(left.value as T, right.value as T)
          : sameResult(left.value, right.value);
      }

      return samePath(left.value as Path, right.value as Path);
    },
    [customEqualityFn, selector]
  );

  const shouldUpdate = useCallback(
    (change?: EditorCommit) => {
      if (!nodeKey) return false;
      if (!change) return true;

      return keyMovedAt(change.changed, nodeKey, root);
    },
    [nodeKey, root]
  );

  const selected = useInternalEditorSelector(selectPath, {
    equalityFn,
    profileId: 'element-path',
    runtimeEventSource: 'path',
    nodeKey,
    shouldUpdate,
  });

  return selected.found ? selected.value : null;
}
