import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
  useCallback,
  useSyncExternalStore,
} from 'react';

import type { EditorStateView } from '../..';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../../core/editor-runtime';
import { toPublicRoot } from '../../core/public-root';
import {
  getActiveCaretRoot,
  subscribeActiveCaretRoot,
} from '../../core/public-state';
import type { ViewLockScope } from '../../editor-runtime-view';
import { PliteEditingAreaContext } from '../context';
import { useOptionalEditorContext } from './use-editor-context';
import { useOptionalEditorViewState } from './use-editor-view-state';
import { useOptionalPliteRuntimeContext } from './use-plite-runtime';

export type ReadOnlyScope = Readonly<{
  explicitOverride: boolean | undefined;
  hasViewSelection?: boolean;
  readOnly: boolean | undefined;
  viewLockScope: ViewLockScope | undefined;
}>;

const DEFAULT_READ_ONLY_SCOPE: ReadOnlyScope = {
  explicitOverride: undefined,
  readOnly: undefined,
  viewLockScope: undefined,
};

export const ReadOnlyScopeContext = createContext<ReadOnlyScope>(
  DEFAULT_READ_ONLY_SCOPE
);

export const useViewLockScope = () =>
  useContext(ReadOnlyScopeContext).viewLockScope;

export const useExplicitReadOnlyOverride = () =>
  useContext(ReadOnlyScopeContext).explicitOverride;

const readViewReadOnly = (view: EditorStateView['view']) => view.isReadOnly();

export const useInheritedReadOnly = (): boolean =>
  useContext(ReadOnlyScopeContext).readOnly ?? false;

/**
 * Props for `EditorReadOnlyProvider`.
 */
export type EditorReadOnlyProviderProps = {
  children: ReactNode;
  readOnly?: boolean;
};

/**
 * Share editor read-only state with shell components that render outside a
 * concrete `<Plite>` root.
 */
export const EditorReadOnlyProvider = ({
  children,
  readOnly,
}: EditorReadOnlyProviderProps) => {
  const inheritedScope = useContext(ReadOnlyScopeContext);
  const nextScope = useMemo<ReadOnlyScope>(
    () => ({
      explicitOverride: readOnly,
      hasViewSelection: inheritedScope.hasViewSelection,
      readOnly,
      viewLockScope:
        readOnly === undefined ? inheritedScope.viewLockScope : undefined,
    }),
    [inheritedScope.hasViewSelection, inheritedScope.viewLockScope, readOnly]
  );

  return createElement(
    ReadOnlyScopeContext.Provider,
    { value: nextScope },
    children
  );
};

/**
 * Get the current `readOnly` state of the active editor.
 */
const NOOP_READ_ONLY_SUBSCRIBE = () => () => {};
const RETURN_NULL_ACTIVE_ROOT = (): string | null => null;

export const useEditorReadOnly = (): boolean => {
  const { explicitOverride, readOnly: inheritedReadOnly } =
    useContext(ReadOnlyScopeContext);
  const insideEditingArea = useContext(PliteEditingAreaContext);
  const contextEditor = useOptionalEditorContext();
  const runtimeContext = useOptionalPliteRuntimeContext();
  const needsLiveView =
    explicitOverride === undefined &&
    !insideEditingArea &&
    contextEditor !== null;
  const owner =
    needsLiveView && runtimeContext !== null
      ? getEditorRuntimeOwner(runtimeContext.runtime)
      : null;
  const subscribe = useCallback(
    (listener: () => void) =>
      owner ? subscribeActiveCaretRoot(owner, listener) : () => {},
    [owner]
  );
  const readActiveRoot = useCallback(
    () => (owner ? getActiveCaretRoot(owner) : null),
    [owner]
  );
  const activeRoot = useSyncExternalStore(
    owner ? subscribe : NOOP_READ_ONLY_SUBSCRIBE,
    owner ? readActiveRoot : RETURN_NULL_ACTIVE_ROOT,
    owner ? readActiveRoot : RETURN_NULL_ACTIVE_ROOT
  );
  const target = !needsLiveView
    ? null
    : runtimeContext !== null &&
        activeRoot !== null &&
        activeRoot !== getEditorRuntimeRoot(contextEditor)
      ? runtimeContext.rootEditor(toPublicRoot(activeRoot))
      : contextEditor;
  const viewReadOnly = useOptionalEditorViewState(
    target,
    'readOnly',
    readViewReadOnly,
    false,
    true
  );

  if (explicitOverride !== undefined) return explicitOverride;
  if (insideEditingArea) return inheritedReadOnly ?? false;
  if (target !== null) return viewReadOnly;

  return inheritedReadOnly ?? false;
};
