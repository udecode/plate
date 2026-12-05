import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';

import type { EditorStateView } from '../..';
import type { ViewLockScope } from '../../editor-runtime-view';
import { PliteEditingAreaContext } from '../context';
import { useOptionalEditorViewState } from './use-editor-view-state';
import { useOptionalEditor } from './use-plite-runtime';

export const ReadOnlyContext = createContext<boolean | undefined>(undefined);

export type ReadOnlyScope = Readonly<{
  explicitOverride: boolean | undefined;
  viewLockScope: ViewLockScope | undefined;
}>;

const DEFAULT_READ_ONLY_SCOPE: ReadOnlyScope = {
  explicitOverride: undefined,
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
  useContext(ReadOnlyContext) ?? false;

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
      viewLockScope:
        readOnly === undefined ? inheritedScope.viewLockScope : undefined,
    }),
    [inheritedScope.viewLockScope, readOnly]
  );

  return createElement(
    ReadOnlyScopeContext.Provider,
    { value: nextScope },
    createElement(ReadOnlyContext.Provider, { value: readOnly }, children)
  );
};

/**
 * Get the current `readOnly` state of the active editor.
 */
export const useEditorReadOnly = (): boolean => {
  const { explicitOverride } = useContext(ReadOnlyScopeContext);
  const insideEditingArea = useContext(PliteEditingAreaContext);
  const inheritedReadOnly = useContext(ReadOnlyContext);
  const target = useOptionalEditor();
  const viewReadOnly = useOptionalEditorViewState(
    explicitOverride === undefined && !insideEditingArea ? target : null,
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
