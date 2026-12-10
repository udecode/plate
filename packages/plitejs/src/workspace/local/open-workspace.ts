import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import type { MultiTabCoordinator } from '../../sync/wire/multi-tab-types';
import type { StorageAdapter } from '../../sync/wire/storage-adapter';
import { assertClosedWorkspaceOptions, WorkspaceError } from '../errors';
import type { CreateWorkspaceOptions, Workspace } from '../types';
import { createWorkspaceInternal } from '../workspace';
import { OPEN_WORKSPACE_ALLOWED_KEYS } from '../workspace-helpers';
import { getWorkspaceHost } from '../workspace-host';
import { attachWorkspaceCohortCoordinator } from './coordinated-cohort';
import {
  createWorkspacePersistenceRuntime,
  loadCommittedWorkspaceCohort,
} from './storage-cohort';

/** Options passed to `openWorkspace` for durable lock-free local persistence. */
export type OpenWorkspaceOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = CreateWorkspaceOptions<TEditor> &
  Readonly<{
    /** Optional multi-tab coordinator enabling leader-ordered offline cross-tab cohort convergence. */
    coordinator?: MultiTabCoordinator;
    /** Optional storage key namespace prefix (default `'workspace'`). */
    namespace?: string;
    /** Lock-free `StorageAdapter` persisting committed cohorts and document snapshots. */
    storage: StorageAdapter;
  }>;

/** Options passed to `attachWorkspaceCoordinator`. */
export type AttachWorkspaceCoordinatorOptions = Readonly<{
  /** Optional cohort namespace discriminator (defaults to the workspace storage namespace or `'workspace'`). */
  namespace?: string;
}>;

/** Handle returned by `attachWorkspaceCoordinator` for managing an attached multi-tab cohort bridge. */
export type WorkspaceCoordinatorHandle = Readonly<{
  /**
   * Detaches the multi-tab cohort bridge from the workspace and coordinator.
   * Any uncommitted local writes queued in the coordinator outbox are discarded
   * and surfaced as a rejection from `flush()`.
   */
  destroy: () => void;
  /** Awaits durability of all pending cross-tab cohort commits (rejects if commits were dropped on close or detach). */
  flush: () => Promise<void>;
  /** Returns `true` when this handle is attached and holds the cohort authority leader role. */
  isLeader: () => boolean;
}>;

const assertCoordinatorOpen = (coordinator: MultiTabCoordinator): void => {
  if (coordinator.status().role === 'closed') {
    throw new WorkspaceError(
      'invalid-argument',
      'Cannot attach a closed MultiTabCoordinator to a workspace.'
    );
  }
};

const mountCoordinatorOnHost = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  coordinator: MultiTabCoordinator,
  namespaceOverride?: string
) => {
  const host = getWorkspaceHost<TEditor>(workspace);

  if (!host) {
    throw new WorkspaceError(
      'invalid-argument',
      'attachWorkspaceCoordinator requires a Workspace created by createWorkspace() or openWorkspace().'
    );
  }
  assertCoordinatorOpen(coordinator);
  const callbacks = host.local.getCoordinatorCallbacks();
  const effectiveNamespace = namespaceOverride ?? callbacks.namespace;
  const bridge = attachWorkspaceCohortCoordinator({
    applyAuthoritativeOps: callbacks.applyAuthoritativeOps,
    computeSummary: callbacks.computeSummary,
    coordinator,
    createScratchEditor: callbacks.createScratchEditor,
    flushLocalPersistence: callbacks.flushLocalPersistence,
    getAuthoritativeDoc: callbacks.getAuthoritativeDoc,
    listLocalDocIds: callbacks.listLocalDocIds,
    listLocalDocs: callbacks.listLocalDocs,
    loadPersistedBaseline: callbacks.loadPersistedBaseline,
    namespace: `${coordinator.scope}\0${effectiveNamespace}`,
    readLocalDoc: callbacks.readLocalDoc,
  });

  host.local.mountCoordinator(bridge);

  return { bridge, host };
};

/**
 * Opens a durable local-first `Workspace` backed by a lock-free `StorageAdapter`.
 * Hydrates the latest committed cohort manifest, `DocSummary` graph, and `DocId` sequence
 * BEFORE resolving so synchronous `list()`, `graph`, `readIndex()`, and `create()` APIs
 * never race with background loading.
 */
export const openWorkspace = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: OpenWorkspaceOptions<TEditor>
): Promise<Workspace<TEditor>> => {
  assertClosedWorkspaceOptions(
    options,
    OPEN_WORKSPACE_ALLOWED_KEYS,
    'openWorkspace'
  );
  const namespace = options.namespace ?? 'workspace';
  const loadedCohort = await loadCommittedWorkspaceCohort(
    options.storage,
    namespace
  );
  const persistence = createWorkspacePersistenceRuntime(
    options.storage,
    namespace,
    loadedCohort
  );
  const { coordinator, namespace: _ns, storage: _st, ...baseOptions } = options;

  if (coordinator && !baseOptions.transport) {
    assertCoordinatorOpen(coordinator);
  }

  const workspace = createWorkspaceInternal(baseOptions, {
    loadedCohort,
    namespace,
    persistence,
  });

  if (coordinator && !baseOptions.transport) {
    try {
      mountCoordinatorOnHost(workspace, coordinator, namespace);
    } catch (error) {
      workspace.destroy();
      throw error;
    }
  }

  return workspace;
};

/**
 * Attaches a `MultiTabCoordinator` to a freshly created in-memory `Workspace`
 * for leader-ordered offline cross-tab cohort convergence.
 *
 * Must be called immediately after `createWorkspace()` before any documents or
 * commits exist on the workspace (for durable workspaces, pass `coordinator`
 * directly to `openWorkspace()`).
 */
export const attachWorkspaceCoordinator = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  coordinator: MultiTabCoordinator,
  options?: AttachWorkspaceCoordinatorOptions
): WorkspaceCoordinatorHandle => {
  const host = getWorkspaceHost<TEditor>(workspace);

  if (!host) {
    throw new WorkspaceError(
      'invalid-argument',
      'attachWorkspaceCoordinator requires a Workspace created by createWorkspace() or openWorkspace().'
    );
  }
  assertCoordinatorOpen(coordinator);
  if (!host.isAlive()) {
    throw new WorkspaceError('destroyed', 'Workspace has been destroyed.');
  }
  if (host.bridge.hasTransport()) {
    throw new WorkspaceError(
      'invalid-argument',
      'Cannot attach a multi-tab cohort coordinator to a transport-backed workspace; use coordinatedWorkspaceTransport instead.'
    );
  }
  if (host.local.hasCoordinator()) {
    throw new WorkspaceError(
      'invalid-argument',
      'A multi-tab coordinator is already attached to this workspace.'
    );
  }
  if (workspace.revision() > 0 || workspace.list().length > 0) {
    throw new WorkspaceError(
      'invalid-argument',
      'Cannot attach a multi-tab coordinator after documents or commits already exist; attach immediately after createWorkspace() or pass coordinator to openWorkspace().'
    );
  }

  const { bridge } = mountCoordinatorOnHost(
    workspace,
    coordinator,
    options?.namespace
  );
  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    unsubDestroy();
    host.local.unmountCoordinator(bridge);
    bridge.destroy();
  };
  const unsubDestroy = host.subscribeDestroy(detach);

  return Object.freeze({
    destroy: detach,
    flush: () => bridge.flush(),
    isLeader: () => !detached && bridge.isLeader(),
  });
};
