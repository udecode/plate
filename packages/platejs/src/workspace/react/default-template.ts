import { useCallback, useMemo, useSyncExternalStore } from 'react';

import {
  isWorkspaceDefaultTemplate,
  parseWorkspaceDefaultTemplate,
  type WorkspaceDefaultTemplateSelection,
  type WorkspaceTemplateKind,
} from '../app/default-template';
import { createBrowserStorageBinding } from './storage-sync';

/** Storage key configuration for `useWorkspaceDefaultTemplate`. */
export type UseWorkspaceDefaultTemplateOptions = {
  storageKey?: string;
};

/** Reactive default-template selection and mutation actions returned by `useWorkspaceDefaultTemplate`. */
export type UseWorkspaceDefaultTemplateResult = {
  clearDefault: () => void;
  defaultTemplate: WorkspaceDefaultTemplateSelection | null;
  isDefault: (kind: WorkspaceTemplateKind, id: string) => boolean;
  setDefault: (selection: WorkspaceDefaultTemplateSelection) => void;
  toggleDefault: (selection: WorkspaceDefaultTemplateSelection) => boolean;
};

const DEFAULT_TEMPLATE_STORAGE_KEY = 'workspace:default-template';

/**
 * Persists a workspace's default template selection in `localStorage` with
 * synchronous same-tab notifications, cross-tab `storage` sync, and SSR safety.
 */
export const useWorkspaceDefaultTemplate = (
  options: UseWorkspaceDefaultTemplateOptions = {}
): UseWorkspaceDefaultTemplateResult => {
  const storageKey = options.storageKey ?? DEFAULT_TEMPLATE_STORAGE_KEY;
  const binding = useMemo(
    () =>
      createBrowserStorageBinding<WorkspaceDefaultTemplateSelection | null>(
        storageKey,
        null,
        parseWorkspaceDefaultTemplate
      ),
    [storageKey]
  );

  const defaultTemplate = useSyncExternalStore(
    binding.subscribe,
    binding.getSnapshot,
    () => null
  );

  const setDefault = useCallback(
    (selection: WorkspaceDefaultTemplateSelection) => {
      binding.write(selection);
    },
    [binding]
  );

  const clearDefault = useCallback(() => {
    binding.write(null);
  }, [binding]);

  const isDefault = useCallback(
    (kind: WorkspaceTemplateKind, id: string) =>
      isWorkspaceDefaultTemplate(defaultTemplate, kind, id),
    [defaultTemplate]
  );

  const toggleDefault = useCallback(
    (selection: WorkspaceDefaultTemplateSelection): boolean => {
      if (
        isWorkspaceDefaultTemplate(
          defaultTemplate,
          selection.kind,
          selection.id
        )
      ) {
        binding.write(null);

        return false;
      }

      binding.write(selection);

      return true;
    },
    [binding, defaultTemplate]
  );

  return {
    clearDefault,
    defaultTemplate,
    isDefault,
    setDefault,
    toggleDefault,
  };
};
