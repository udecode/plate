import type {
  AgentGrantorPolicy,
  PageAgentAccessSettings,
  PageAgentGrant,
  PageDefaultAgentAccess,
  WorkspaceAgentAccessLevel,
  WorkspaceAiApprovalMode,
  WorkspaceMemberRole,
} from './workspace-01';

/** Valid approval postures for Workspace AI preference persistence. */
export const WORKSPACE_AI_APPROVAL_MODES: readonly WorkspaceAiApprovalMode[] = [
  'always-ask',
  'review-for-me',
  'auto',
];

/** Layout modes supported by the Workspace AI drawer/panel shell. */
export const WORKSPACE_AI_LAYOUT_MODES = [
  'sidebar',
  'floating',
  'fullscreen',
] as const;

/** Layout mode union for the Workspace AI drawer/panel shell. */
export type WorkspaceAiLayoutMode = (typeof WORKSPACE_AI_LAYOUT_MODES)[number];

/** Minimal Web Storage subset used by `createWorkspaceAiPreferencesStorage`. */
export type WorkspaceAiStorageLike = Readonly<{
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}>;

/** Storage keys persisted by `createWorkspaceAiPreferencesStorage`. */
export type WorkspaceAiPreferenceKeys = Readonly<{
  approvalMode: string;
  copilotEnabled: string;
  layoutMode: string;
  model: string;
}>;

/** Configuration options for `createWorkspaceAiPreferencesStorage`. */
export type WorkspaceAiPreferencesStorageOptions<TModelOptions = undefined> =
  Readonly<{
    defaultModel: string;
    isAllowedModel?: (modelId: string, options?: TModelOptions) => boolean;
    keys: WorkspaceAiPreferenceKeys;
    resolveModel?: (stored: string) => string | null | undefined;
    storage?: () => WorkspaceAiStorageLike | null;
  }>;

/** Hydrated device-local Workspace AI preferences snapshot. */
export type HydratedWorkspaceAiPreferences = Readonly<{
  approvalMode: WorkspaceAiApprovalMode | undefined;
  copilotEnabled: boolean;
  layoutMode: WorkspaceAiLayoutMode | undefined;
  model: string;
}>;

const defaultBrowserStorage = (): WorkspaceAiStorageLike | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

/**
 * Creates SSR-safe, private-browsing-safe preference storage helpers for
 * Workspace AI approval mode, layout mode, autocomplete toggle, and model
 * selection (including legacy model ID migration and tier clamping).
 */
export const createWorkspaceAiPreferencesStorage = <TModelOptions = undefined>(
  options: WorkspaceAiPreferencesStorageOptions<TModelOptions>
) => {
  const getStorage = options.storage ?? defaultBrowserStorage;

  const readItem = (key: string): string | null => {
    try {
      return getStorage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  const writeItem = (key: string, value: string): void => {
    try {
      getStorage()?.setItem(key, value);
    } catch {
      // Private mode or storage quotas can reject writes; in-memory state still applies.
    }
  };

  const readApprovalMode = (): WorkspaceAiApprovalMode | undefined =>
    WORKSPACE_AI_APPROVAL_MODES.find(
      (mode) => mode === readItem(options.keys.approvalMode)
    );

  const readLayoutMode = (): WorkspaceAiLayoutMode | undefined =>
    WORKSPACE_AI_LAYOUT_MODES.find(
      (mode) => mode === readItem(options.keys.layoutMode)
    );

  const readCopilotEnabled = (): boolean =>
    readItem(options.keys.copilotEnabled) !== 'false';

  const readModel = (modelOptions?: TModelOptions): string => {
    const stored = readItem(options.keys.model);

    if (!stored || stored === options.defaultModel) {
      return options.defaultModel;
    }

    const resolved = options.resolveModel
      ? options.resolveModel(stored)
      : stored;

    if (!resolved) return options.defaultModel;

    if (
      options.isAllowedModel &&
      !options.isAllowedModel(resolved, modelOptions)
    ) {
      return options.defaultModel;
    }

    return resolved;
  };

  return {
    hydrate: (
      modelOptions?: TModelOptions
    ): HydratedWorkspaceAiPreferences => ({
      approvalMode: readApprovalMode(),
      copilotEnabled: readCopilotEnabled(),
      layoutMode: readLayoutMode(),
      model: readModel(modelOptions),
    }),
    readApprovalMode,
    readCopilotEnabled,
    readLayoutMode,
    readModel,
    writeApprovalMode: (mode: WorkspaceAiApprovalMode) =>
      writeItem(options.keys.approvalMode, mode),
    writeCopilotEnabled: (enabled: boolean) =>
      writeItem(options.keys.copilotEnabled, String(enabled)),
    writeLayoutMode: (mode: WorkspaceAiLayoutMode) =>
      writeItem(options.keys.layoutMode, mode),
    writeModel: (model: string) => writeItem(options.keys.model, model),
  };
};

/** Citation jump request handed off from Workspace AI to a page editor on mount. */
export type WorkspaceAiPendingCitationJump = Readonly<{
  blockId?: string;
  pageId: string;
  quote?: string;
}>;

/** Framework-agnostic Workspace AI panel and preference state shared across app surfaces. */
export type WorkspaceAiState<TView extends string = string> = {
  activeThreadId: string | null;
  approvalMode: WorkspaceAiApprovalMode;
  copilotEnabled: boolean;
  draftThreadId: string | null;
  incognito: boolean;
  layoutMode: WorkspaceAiLayoutMode;
  model: string;
  openPanelNonce: number;
  pendingCitationJump: WorkspaceAiPendingCitationJump | null;
  requestedView: TView | null;
};

/** Builds the initial SSR-safe Workspace AI state snapshot. */
export const createInitialWorkspaceAiState = <TView extends string = string>(
  overrides?: Partial<WorkspaceAiState<TView>>
): WorkspaceAiState<TView> => ({
  activeThreadId: null,
  approvalMode: 'review-for-me',
  copilotEnabled: true,
  draftThreadId: null,
  incognito: false,
  layoutMode: 'sidebar',
  model: 'auto',
  openPanelNonce: 0,
  pendingCitationJump: null,
  requestedView: null,
  ...overrides,
});

/** Preference subset forwarded to editor-level AI/Copilot configuration sinks. */
export type WorkspaceAiConfigSyncPatch = Readonly<{
  copilotEnabled?: boolean;
  model?: string;
}>;

/**
 * Builds framework-agnostic Workspace AI store actions (`hydratePreferences`,
 * `requestOpenPanel`, `setApprovalMode`, `setCopilotEnabled`, `setLayoutMode`,
 * `setModel`, `startNewChat`) for Zustand, Jotai, or any get/set state store.
 */
export const createWorkspaceAiStateActions = <
  TView extends string = string,
  TState extends WorkspaceAiState<TView> = WorkspaceAiState<TView>,
>({
  createThreadId = () => crypto.randomUUID().replaceAll('-', ''),
  get,
  onConfigSync,
  preferences,
  set,
}: Readonly<{
  createThreadId?: () => string;
  get: <K extends keyof TState>(key: K) => TState[K];
  onConfigSync?: (patch: WorkspaceAiConfigSyncPatch) => void;
  preferences: Readonly<{
    hydrate: () => HydratedWorkspaceAiPreferences;
    writeApprovalMode: (mode: WorkspaceAiApprovalMode) => void;
    writeCopilotEnabled: (enabled: boolean) => void;
    writeLayoutMode: (mode: WorkspaceAiLayoutMode) => void;
    writeModel: (model: string) => void;
  }>;
  set: <K extends keyof TState>(key: K, value: TState[K]) => void;
}>) => ({
  /** Reads this device's AI preferences and syncs them to editor surfaces. */
  hydratePreferences: () => {
    const next = preferences.hydrate();

    if (next.approvalMode) {
      set('approvalMode', next.approvalMode as TState['approvalMode']);
    }
    if (next.layoutMode) {
      set('layoutMode', next.layoutMode as TState['layoutMode']);
    }

    set('copilotEnabled', next.copilotEnabled as TState['copilotEnabled']);
    set('model', next.model as TState['model']);
    onConfigSync?.({
      copilotEnabled: next.copilotEnabled,
      model: next.model,
    });
  },
  /** Opens Workspace AI from outside the panel host, optionally selecting `view`. */
  requestOpenPanel: (view?: TView) => {
    if (view) set('requestedView', view as TState['requestedView']);

    set(
      'openPanelNonce',
      (get('openPanelNonce') + 1) as TState['openPanelNonce']
    );
  },
  setApprovalMode: (mode: WorkspaceAiApprovalMode) => {
    set('approvalMode', mode as TState['approvalMode']);
    preferences.writeApprovalMode(mode);
  },
  setCopilotEnabled: (enabled: boolean) => {
    set('copilotEnabled', enabled as TState['copilotEnabled']);
    preferences.writeCopilotEnabled(enabled);
    onConfigSync?.({ copilotEnabled: enabled });
  },
  setLayoutMode: (mode: WorkspaceAiLayoutMode) => {
    set('layoutMode', mode as TState['layoutMode']);
    preferences.writeLayoutMode(mode);
  },
  setModel: (model: string) => {
    set('model', model as TState['model']);
    preferences.writeModel(model);
    onConfigSync?.({ model });
  },
  startNewChat: () => {
    const id = createThreadId();

    set('draftThreadId', id as TState['draftThreadId']);
    set('activeThreadId', id as TState['activeThreadId']);
  },
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** Builds neutral default `PageAgentAccessSettings` before a page owner customizes agent access. */
export const createDefaultPageAgentAccessSettings = (
  options: Readonly<{
    allowScheduledRuns?: boolean;
    defaultAccess?: PageDefaultAgentAccess;
    grantorPolicy?: AgentGrantorPolicy;
    maxAccess?: WorkspaceAgentAccessLevel;
    pageId: string;
    revision?: number;
    spaceId: string;
    updatedAtMs?: number;
    updatedBy: string;
  }>
): PageAgentAccessSettings => ({
  allowScheduledRuns: options.allowScheduledRuns ?? false,
  defaultAccess: options.defaultAccess ?? 'read',
  grantorPolicy: options.grantorPolicy ?? 'editors-and-owners',
  maxAccess: options.maxAccess ?? 'edit',
  pageId: options.pageId,
  revision: options.revision ?? 1,
  spaceId: options.spaceId,
  updatedAtMs: options.updatedAtMs ?? 0,
  updatedBy: options.updatedBy,
});

/** Builds a default or optimistic `PageAgentGrant` for a page actor. */
export const createDefaultPageAgentGrant = (
  options: Readonly<{
    access: WorkspaceAgentAccessLevel;
    agentId: string;
    allowScheduledRuns?: boolean;
    createdAtMs?: number;
    expiresAtMs?: number;
    grantedBy: string;
    grantId: string;
    grantorRole: WorkspaceMemberRole;
    nowMs: number;
    pageId: string;
    spaceId: string;
    ttlMs?: number;
  }>
): PageAgentGrant => ({
  access: options.access,
  agentId: options.agentId,
  allowScheduledRuns: options.allowScheduledRuns ?? false,
  createdAtMs: options.createdAtMs ?? options.nowMs,
  expiresAtMs:
    options.expiresAtMs ?? options.nowMs + (options.ttlMs ?? 365 * DAY_MS),
  grantedBy: options.grantedBy,
  grantId: options.grantId,
  grantorRole: options.grantorRole,
  pageId: options.pageId,
  spaceId: options.spaceId,
});

/**
 * Creates page-level agent access and optimistic owner/demo grant builders
 * bound to one Workspace AI `agentId`.
 */
export const createWorkspaceAiPageGrants = (agentId: string) => ({
  defaultAgentAccessSettings: (
    spaceId: string,
    pageId: string,
    updatedBy: string
  ): PageAgentAccessSettings =>
    createDefaultPageAgentAccessSettings({ pageId, spaceId, updatedBy }),

  defaultOwnerGrant: (
    spaceId: string,
    pageId: string,
    actor: Readonly<{ id: string }>,
    nowMs: number
  ): PageAgentGrant =>
    createDefaultPageAgentGrant({
      access: 'edit',
      agentId,
      grantedBy: actor.id,
      grantId: `owner-default:${pageId}`,
      grantorRole: 'owner',
      nowMs,
      pageId,
      spaceId,
    }),

  demoAgentGrant: (
    spaceId: string,
    pageId: string,
    actor: Readonly<{ id: string; role: WorkspaceMemberRole }>,
    nowMs: number
  ): PageAgentGrant =>
    createDefaultPageAgentGrant({
      access: 'suggest',
      agentId,
      createdAtMs: nowMs - DAY_MS,
      expiresAtMs: nowMs + 14 * DAY_MS,
      grantedBy: actor.id,
      grantId: `${pageId}:demo-grant`,
      grantorRole: actor.role === 'guest' ? 'owner' : actor.role,
      nowMs,
      pageId,
      spaceId,
    }),
});
