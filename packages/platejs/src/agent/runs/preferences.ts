import {
  APPROVAL_MODES,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  type WorkspaceAiApprovalMode,
  type WorkspaceMemberRole,
} from '../policy/access';

const LAYOUT_MODES = ['sidebar', 'floating', 'fullscreen'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

type LayoutMode = (typeof LAYOUT_MODES)[number];

type Preferences = Readonly<{
  approvalMode: WorkspaceAiApprovalMode | undefined;
  copilotEnabled: boolean;
  layoutMode: LayoutMode | undefined;
  model: string;
}>;

type StorageLike = Readonly<{
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}>;

/**
 * Keeps the choices of a person on this device: approval mode, layout,
 * autocomplete and model. It stays quiet on a server and in a private window,
 * where a browser has no storage.
 */
export function createWorkspaceAiPreferencesStorage<TModelOptions = undefined>({
  defaultModel,
  isAllowedModel = () => true,
  keys,
  resolveModel = (stored) => stored,
  storage = () => (typeof window === 'undefined' ? null : window.localStorage),
}: Readonly<{
  defaultModel: string;
  isAllowedModel?: (modelId: string, options?: TModelOptions) => boolean;
  keys: Readonly<Record<keyof Preferences, string>>;
  resolveModel?: (stored: string) => string | null | undefined;
  storage?: () => StorageLike | null;
}>) {
  const read = (key: keyof Preferences): string | null => {
    try {
      return storage()?.getItem(keys[key]) ?? null;
    } catch {
      return null;
    }
  };
  const write = (key: keyof Preferences, value: string): void => {
    try {
      storage()?.setItem(keys[key], value);
    } catch {
      // A private window or a full storage can refuse, and the page keeps its state.
    }
  };
  const readApprovalMode = () => {
    const stored = read('approvalMode');

    return APPROVAL_MODES.find((mode) => mode === stored);
  };
  const readModel = (options?: TModelOptions): string => {
    const stored = read('model');
    if (!stored || stored === defaultModel) return defaultModel;
    const model = resolveModel(stored);

    return model && isAllowedModel(model, options) ? model : defaultModel;
  };

  return {
    hydrate: (options?: TModelOptions): Preferences => {
      const layoutMode = read('layoutMode');

      return {
        approvalMode: readApprovalMode(),
        copilotEnabled: read('copilotEnabled') !== 'false',
        layoutMode: LAYOUT_MODES.find((mode) => mode === layoutMode),
        model: readModel(options),
      };
    },
    readApprovalMode,
    readModel,
    writeApprovalMode: (mode: WorkspaceAiApprovalMode) =>
      write('approvalMode', mode),
    writeCopilotEnabled: (enabled: boolean) =>
      write('copilotEnabled', String(enabled)),
    writeLayoutMode: (mode: LayoutMode) => write('layoutMode', mode),
    writeModel: (model: string) => write('model', model),
  };
}

/** The place in a page that a citation points to. */
export type WorkspaceAiPendingCitationJump = Readonly<{
  blockId?: string;
  pageId: string;
  quote?: string;
}>;

type WorkspaceAiState<TView extends string> = {
  activeThreadId: string | null;
  approvalMode: WorkspaceAiApprovalMode;
  copilotEnabled: boolean;
  draftThreadId: string | null;
  incognito: boolean;
  layoutMode: LayoutMode;
  model: string;
  openPanelNonce: number;
  pendingCitationJump: WorkspaceAiPendingCitationJump | null;
  requestedView: TView | null;
};

/** The first state of a panel. It reads no storage, so a server can render it. */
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

/** The actions of a panel, for any store that can get and set one field. */
export const createWorkspaceAiStateActions = <TView extends string = string>({
  get,
  onConfigSync,
  preferences,
  set,
}: Readonly<{
  get: <K extends keyof WorkspaceAiState<TView>>(
    key: K
  ) => WorkspaceAiState<TView>[K];
  /** Gives the editor the choices that its own AI features follow. */
  onConfigSync?: (
    patch: Readonly<{ copilotEnabled?: boolean; model?: string }>
  ) => void;
  preferences: Pick<
    ReturnType<typeof createWorkspaceAiPreferencesStorage>,
    | 'writeApprovalMode'
    | 'writeCopilotEnabled'
    | 'writeLayoutMode'
    | 'writeModel'
  > &
    Readonly<{ hydrate: () => Preferences }>;
  set: <K extends keyof WorkspaceAiState<TView>>(
    key: K,
    value: WorkspaceAiState<TView>[K]
  ) => void;
}>) => ({
  /** Takes over the choices that this device remembers. */
  hydratePreferences: () => {
    const { approvalMode, copilotEnabled, layoutMode, model } =
      preferences.hydrate();
    if (approvalMode) set('approvalMode', approvalMode);
    if (layoutMode) set('layoutMode', layoutMode);
    set('copilotEnabled', copilotEnabled);
    set('model', model);
    onConfigSync?.({ copilotEnabled, model });
  },
  /** Opens the panel from anywhere, on a view if you name one. */
  requestOpenPanel: (view?: TView) => {
    if (view) set('requestedView', view);
    set('openPanelNonce', get('openPanelNonce') + 1);
  },
  setApprovalMode: (mode: WorkspaceAiApprovalMode) => {
    set('approvalMode', mode);
    preferences.writeApprovalMode(mode);
  },
  setCopilotEnabled: (copilotEnabled: boolean) => {
    set('copilotEnabled', copilotEnabled);
    preferences.writeCopilotEnabled(copilotEnabled);
    onConfigSync?.({ copilotEnabled });
  },
  setLayoutMode: (mode: LayoutMode) => {
    set('layoutMode', mode);
    preferences.writeLayoutMode(mode);
  },
  setModel: (model: string) => {
    set('model', model);
    preferences.writeModel(model);
    onConfigSync?.({ model });
  },
  startNewChat: () => {
    const id = crypto.randomUUID().replaceAll('-', '');
    set('draftThreadId', id);
    set('activeThreadId', id);
  },
});

/** The access that an agent has to a page before its owner changes anything. */
export const createWorkspaceAiPageGrants = (agentId: string) => ({
  defaultAgentAccessSettings: (
    spaceId: string,
    pageId: string,
    updatedBy: string
  ): PageAgentAccessSettings => ({
    allowScheduledRuns: false,
    defaultAccess: 'read',
    grantorPolicy: 'editors-and-owners',
    maxAccess: 'edit',
    pageId,
    revision: 1,
    spaceId,
    updatedAtMs: 0,
    updatedBy,
  }),

  defaultOwnerGrant: (
    spaceId: string,
    pageId: string,
    actor: Readonly<{ id: string }>,
    nowMs: number
  ): PageAgentGrant => ({
    access: 'edit',
    agentId,
    allowScheduledRuns: false,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + 365 * DAY_MS,
    grantedBy: actor.id,
    grantId: `owner-default:${pageId}`,
    grantorRole: 'owner',
    pageId,
    spaceId,
  }),

  demoAgentGrant: (
    spaceId: string,
    pageId: string,
    actor: Readonly<{ id: string; role: WorkspaceMemberRole }>,
    nowMs: number
  ): PageAgentGrant => ({
    access: 'suggest',
    agentId,
    allowScheduledRuns: false,
    createdAtMs: nowMs - DAY_MS,
    expiresAtMs: nowMs + 14 * DAY_MS,
    grantedBy: actor.id,
    grantId: `${pageId}:demo-grant`,
    grantorRole: actor.role === 'guest' ? 'owner' : actor.role,
    pageId,
    spaceId,
  }),
});
