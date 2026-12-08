import type { Editor } from '../interfaces/editor';
import type { DocId, Workspace } from './types';

export type WorkspaceHandleLifecycleEvent = Readonly<{
  docId: DocId;
  editor: Editor;
  kind: 'beforeEvict' | 'hydrated';
}>;

export type WorkspaceDiagnosticsHost = Readonly<{
  grantGeneration: () => number;
  listHydrated: () => ReadonlyArray<Readonly<{ docId: DocId; editor: Editor }>>;
  subscribeDestroy: (listener: () => void) => () => void;
  subscribeHandleLifecycle: (
    listener: (event: WorkspaceHandleLifecycleEvent) => void
  ) => () => void;
}>;

const WORKSPACE_DIAGNOSTICS_HOSTS = new WeakMap<
  object,
  WorkspaceDiagnosticsHost
>();

const MULTIBUFFER_WORKSPACES = new WeakMap<object, Workspace<any>>();

export const registerWorkspaceDiagnosticsHost = (
  workspace: object,
  host: WorkspaceDiagnosticsHost
): void => {
  WORKSPACE_DIAGNOSTICS_HOSTS.set(workspace, host);
};

export const getWorkspaceDiagnosticsHost = (
  workspace: object
): WorkspaceDiagnosticsHost | undefined =>
  WORKSPACE_DIAGNOSTICS_HOSTS.get(workspace);

export const registerMultiBufferWorkspace = (
  multiBuffer: object,
  workspace: object
): void => {
  MULTIBUFFER_WORKSPACES.set(multiBuffer, workspace as Workspace<any>);
};

export const getMultiBufferWorkspace = (
  multiBuffer: object
): Workspace<any> | undefined => MULTIBUFFER_WORKSPACES.get(multiBuffer);
