import {
  type ReactNode,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { EditorCommit, NodeKey, Path } from '../..';
import { NodeApi } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { subscribeCommit } from '../../core/listener-state';
import {
  getActiveCaretRoot,
  subscribeActiveCaretRoot,
  subscribeCaretTarget,
} from '../../core/public-state';
import { readRootEntries } from '../../core/root-entries';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import { getCaretOwner } from '../../core/view-carets';
import { getOwnViewPresentation } from '../../editor-runtime-view';
import { useEditorContext } from '../hooks/use-editor-context';
import { useInternalEditorSelector } from '../hooks/use-editor-selector';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { toPublicRootOption } from '../root-key';
import { toInternalRoot } from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

const isSelectionChangeForRoot = (root: string, change: EditorCommit) =>
  change.selectionChanged &&
  ((change.selectionBefore !== null &&
    toInternalRoot(change.selectionBeforeRoot) === root) ||
    (change.selectionAfter !== null &&
      toInternalRoot(change.selectionAfterRoot) === root));

const getSelectionPathKey = (
  selection: EditorCommit['selectionAfter'],
  root: string | undefined
) => {
  if (!selection) return 'null';

  const prefix = toInternalRoot(root);

  switch (selection.kind) {
    case 'node': {
      return `${prefix}:n:${selection.paths.map((path) => path.join('.')).join(';')}`;
    }

    case 'grid': {
      return `${prefix}:g:${selection.anchorCellPath.join('.')}:${selection.focusCellPath.join('.')}`;
    }

    case 'multi-range': {
      return `${prefix}:m:${selection.primaryIndex}:${selection.ranges
        .map((r) => `${r.anchor.path.join('.')}:${r.focus.path.join('.')}`)
        .join(';')}`;
    }

    case 'record': {
      return `${prefix}:rec:${selection.recordSet}:${selection.anchorId}:${selection.focusId}:${selection.ids.join(',')}`;
    }

    case 'text': {
      return `${prefix}:${selection.anchor.path.join('.')}:${selection.focus.path.join('.')}`;
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const isSelectionPathChangeForRoot = (root: string, change: EditorCommit) =>
  isSelectionChangeForRoot(root, change) &&
  getSelectionPathKey(change.selectionBefore, change.selectionBeforeRoot) !==
    getSelectionPathKey(change.selectionAfter, change.selectionAfterRoot);

const topLevelRangesIncludeIndex = (
  ranges: ReadonlyArray<readonly [number, number]>,
  index: number
) => ranges.some(([start, end]) => start <= index && end >= index);

const shouldUpdateRootNodeKeys = (root: string, change?: EditorCommit) =>
  !change || change.changed.has('root-order', toPublicRootOption(root));

const shouldUpdateSelectedTopLevelIndex = (
  root: string,
  change?: EditorCommit
) =>
  !change ||
  isSelectionPathChangeForRoot(root, change) ||
  change.changed.has('root-order', toPublicRootOption(root));

const shouldUpdatePlaceholderValue = (root: string, change?: EditorCommit) => {
  const publicRoot = toPublicRootOption(root);
  const firstTopLevelChanged = change
    ? topLevelRangesIncludeIndex(change.changed.topLevelRanges(publicRoot), 0)
    : false;

  return (
    !change ||
    change.changed.has('root-order', publicRoot) ||
    (change.changed.has('document', publicRoot) && firstTopLevelChanged)
  );
};

const shouldUpdateEditableRootCommit = (root: string, change?: EditorCommit) =>
  !change ||
  change.changed.has('structure', toPublicRootOption(root)) ||
  change.changed.hasAny('state') ||
  change.changed.hasAny('configuration');

const sameNodeKeys = (left: readonly NodeKey[], right: readonly NodeKey[]) =>
  left === right ||
  (left.length === right.length &&
    left.every((nodeKey, index) => nodeKey === right[index]));

const sameRootNodeKeys = (
  left: readonly NodeKey[] | null,
  right: readonly NodeKey[]
) => left != null && sameNodeKeys(left, right);

const selectRootNodeKeys = (editor: ReactRuntimeEditor): readonly NodeKey[] =>
  editor.read((state) => {
    const fastKeys = readSnapshotRootNodeKeys(state.runtime.snapshot().index);

    if (fastKeys !== null) return fastKeys;

    return state.nodes
      .children()
      .map((_node: unknown, index: number) => {
        const path = [index] as Path;

        return state.key(path);
      })
      .filter(Boolean) as NodeKey[];
  });

const EMPTY_ROOT_NODE_KEYS: readonly NodeKey[] = Object.freeze([]);
const NEVER_UPDATE_ROOT_NODE_KEYS = () => false;

export const useRootNodeKeys = (enabled = true) => {
  const editor = useEditorContext();
  const root = toInternalRoot(editor.read((state) => state.view.root()));
  const selector = useCallback(
    (innerEditor: ReactRuntimeEditor) =>
      enabled ? selectRootNodeKeys(innerEditor) : EMPTY_ROOT_NODE_KEYS,
    [enabled]
  );
  const shouldUpdate = useCallback(
    (change?: EditorCommit) =>
      enabled ? shouldUpdateRootNodeKeys(root, change) : false,
    [enabled, root]
  );

  return useInternalEditorSelector(selector, {
    equalityFn: sameRootNodeKeys,
    profileId: 'root-node-keys',
    shouldUpdate: enabled ? shouldUpdate : NEVER_UPDATE_ROOT_NODE_KEYS,
  });
};

const sameSelectionPaths = (
  left: readonly Path[] | null,
  right: readonly Path[] | null
) =>
  left === right ||
  (left != null &&
    right != null &&
    left.length === right.length &&
    left.every(
      (leftPath, pathIndex) =>
        leftPath.length === right[pathIndex].length &&
        leftPath.every(
          (segment, segmentIndex) => segment === right[pathIndex][segmentIndex]
        )
    ));

export const useSelectionPaths = (enabled: boolean) => {
  const editor = useEditorContext();
  const root = toInternalRoot(editor.read((state) => state.view.root()));
  const selector = useCallback(
    (innerEditor4: ReactRuntimeEditor) => {
      if (!enabled) {
        return null;
      }

      const selection = readRuntimeSelection(innerEditor4);

      if (!selection) {
        return null;
      }

      switch (selection.kind) {
        case 'node': {
          return selection.paths;
        }
        case 'grid': {
          return [selection.anchorCellPath, selection.focusCellPath] as const;
        }
        case 'multi-range': {
          return selection.ranges.flatMap((range) => [
            range.anchor.path,
            range.focus.path,
          ]);
        }
        case 'record': {
          return [] as const;
        }
        case 'text': {
          return [selection.anchor.path, selection.focus.path] as const;
        }
        default: {
          const _exhaustive: never = selection;

          return _exhaustive;
        }
      }
    },
    [enabled]
  );
  const shouldUpdate = useCallback(
    (change?: EditorCommit) =>
      enabled && shouldUpdateSelectedTopLevelIndex(root, change),
    [enabled, root]
  );

  return useInternalEditorSelector(selector, {
    equalityFn: sameSelectionPaths,
    profileId: 'selection-paths',
    shouldUpdate,
  });
};

const EMPTY_PATHS: readonly Path[] = Object.freeze([]);

const readDescendantCaretOwnerPaths = (
  editor: ReactRuntimeEditor,
  viewRoot: string
): readonly Path[] => {
  const owner = getEditorRuntimeOwner(editor);
  const caretOwner = getCaretOwner(owner);
  const presentation = getOwnViewPresentation(editor);
  let caretRoot: string | null = null;

  if (caretOwner) {
    if (presentation && caretOwner.presentation !== presentation) {
      return EMPTY_PATHS;
    }
    caretRoot = toInternalRoot(caretOwner.root);
  } else {
    caretRoot = getActiveCaretRoot(owner);
  }

  if (!caretRoot || caretRoot === viewRoot) return EMPTY_PATHS;

  const entryByRoot = new Map(
    readRootEntries(owner).map((entry) => [entry.root, entry] as const)
  );
  const visited = new Set<string>([caretRoot]);
  const queue: string[] = [caretRoot];
  const seenKeys = new Set<string>();
  const ownerPaths: Path[] = [];

  for (const currentRoot of queue) {
    const entry = entryByRoot.get(currentRoot);

    if (!entry) continue;

    for (const edge of entry.owners) {
      const edgeRoot = toInternalRoot(edge.root);

      if (edgeRoot === viewRoot) {
        const key = edge.path.join('.');

        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          ownerPaths.push(edge.path);
        }
      } else if (!visited.has(edgeRoot)) {
        visited.add(edgeRoot);
        queue.push(edgeRoot);
      }
    }
  }

  return ownerPaths.length > 0 ? ownerPaths : EMPTY_PATHS;
};

export const useDescendantCaretOwnerPaths = (
  enabled: boolean
): readonly Path[] => {
  const editor = useEditorContext();
  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
  const cachedRef = useRef<readonly Path[]>(EMPTY_PATHS);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled) return () => {};

      const owner = getEditorRuntimeOwner(editor);
      const publicRoot = toPublicRootOption(viewRoot);
      const stopTarget = subscribeCaretTarget(owner, listener);
      const stopActiveRoot = subscribeActiveCaretRoot(owner, listener);
      const stopCommit = subscribeCommit(owner, (commit) => {
        if (
          commit.changed.rootPlacements().length > 0 ||
          commit.changed.has('root-order', publicRoot)
        ) {
          listener();
        }
      });

      return () => {
        stopTarget();
        stopActiveRoot();
        stopCommit();
      };
    },
    [editor, enabled, viewRoot]
  );
  const getSnapshot = useCallback(() => {
    const next = enabled
      ? readDescendantCaretOwnerPaths(editor, viewRoot)
      : EMPTY_PATHS;

    if (!sameSelectionPaths(cachedRef.current, next)) {
      cachedRef.current = next;
    }

    return cachedRef.current;
  }, [editor, enabled, viewRoot]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

export const usePlaceholderValue = (placeholder?: ReactNode) => {
  const editor = useEditorContext();
  const root = toInternalRoot(editor.read((state) => state.view.root()));
  const selector = useCallback(
    (innerEditor5: ReactRuntimeEditor) =>
      innerEditor5.read(
        (state) =>
          placeholder &&
          state.nodes.children().length === 1 &&
          Array.from(NodeApi.texts(innerEditor5)).length === 1 &&
          NodeApi.string(innerEditor5) === ''
      )
        ? placeholder
        : undefined,
    [placeholder]
  );

  const shouldUpdate = useCallback(
    (change?: EditorCommit) => shouldUpdatePlaceholderValue(root, change),
    [root]
  );

  return useInternalEditorSelector(selector, {
    equalityFn: Object.is,
    profileId: 'placeholder',
    shouldUpdate,
  });
};

export const useEditableRootCommitWakeup = () => {
  const editor = useEditorContext();
  const root = toInternalRoot(editor.read((state) => state.view.root()));
  const shouldUpdate = useCallback(
    (change?: EditorCommit) => shouldUpdateEditableRootCommit(root, change),
    [root]
  );

  useInternalEditorSelector(
    (innerEditor6) =>
      innerEditor6.read((state) => state.lastCommit()?.version ?? 0),
    {
      equalityFn: Object.is,
      profileId: 'editable-root-commit',
      shouldUpdate,
    }
  );
};
