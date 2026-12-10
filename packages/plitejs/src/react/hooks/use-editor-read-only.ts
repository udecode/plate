import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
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
import { useSurfaceBoolean } from '../context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { PliteViewContext } from '../view-context';
import { useOptionalEditorContext } from './use-editor-context';
import { useOptionalEditorViewState } from './use-editor-view-state';
import { useOptionalPliteRuntimeContext } from './use-plite-runtime';

export type ReadOnlyScope = Readonly<{
  explicitOverride: boolean | undefined;
  readOnly: boolean | undefined;
  viewLockScope: ViewLockScope | undefined;
}>;

const DEFAULT_READ_ONLY_SCOPE: ReadOnlyScope = {
  explicitOverride: undefined,
  readOnly: undefined,
  viewLockScope: undefined,
};
const NOOP_SUBSCRIBE = () => () => {};
const RETURN_NULL = (): string | null => null;
const readSurfaceReadOnly = (runtime: EditableDOMRuntime) =>
  runtime.surfaceReadOnly;
const readViewReadOnly = (view: EditorStateView['view']) => view.isReadOnly();

export const ReadOnlyScopeContext = createContext<ReadOnlyScope | null>(null);

const useReadOnlyScope = (): ReadOnlyScope => {
  const direct = useContext(ReadOnlyScopeContext);
  const view = useContext(PliteViewContext);

  return direct ?? view?.readOnlyScope ?? DEFAULT_READ_ONLY_SCOPE;
};

export const useViewLockScope = () => useReadOnlyScope().viewLockScope;

export const useInheritedReadOnly = (): boolean => {
  const scopeReadOnly = useReadOnlyScope().readOnly ?? false;
  const [, surfaceReadOnly] = useSurfaceBoolean(readSurfaceReadOnly, true);

  return scopeReadOnly || surfaceReadOnly;
};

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
  const directScope = useContext(ReadOnlyScopeContext);
  const inheritedScope = useReadOnlyScope();
  const nextScope = useMemo<ReadOnlyScope>(
    () => ({
      explicitOverride: readOnly,
      readOnly,
      viewLockScope:
        readOnly === undefined ? inheritedScope.viewLockScope : undefined,
    }),
    [inheritedScope.viewLockScope, readOnly]
  );

  if (readOnly === undefined && directScope === null) return children;

  return createElement(
    ReadOnlyScopeContext.Provider,
    { value: nextScope },
    children
  );
};

/**
 * Get the current `readOnly` state of the active editor.
 */
export const useEditorReadOnly = (): boolean => {
  const { explicitOverride, readOnly: inheritedReadOnly } = useReadOnlyScope();
  const [insideEditingArea, surfaceReadOnly] = useSurfaceBoolean(
    readSurfaceReadOnly,
    true
  );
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
    owner ? subscribe : NOOP_SUBSCRIBE,
    owner ? readActiveRoot : RETURN_NULL,
    owner ? readActiveRoot : RETURN_NULL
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
  if (insideEditingArea) return surfaceReadOnly || (inheritedReadOnly ?? false);
  if (target !== null) return viewReadOnly;

  return inheritedReadOnly ?? false;
};
