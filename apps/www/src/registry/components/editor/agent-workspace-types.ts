import type { DocumentJSON, Plugin } from 'platejs';
import type {
  AgentArtifactDescriptor,
  AgentArtifactKind,
  AgentPermissionTier,
  ArtifactCheckpoint,
  ArtifactReviewComment,
  ArtifactTurnHandler,
  ArtifactTurnStatus,
} from 'platejs/agent/artifacts';
import type { PromptStashAttachment } from 'platejs/agent/prompt';
import type { Editor } from 'platejs/react';
import type * as React from 'react';

import type { ArtifactWorkspaceStore } from './artifact-workspace-store';
import type { UserProfile } from './user-directory';

export type EditorApplicationSchema = Readonly<{
  readonly id: string;
  readonly version: number;
}>;

export type ArtifactFileFormat = 'docx' | 'html' | 'markdown' | 'pdf';

/** One artifact in the workspace: its descriptor plus its Plate document. */
export type AgentWorkspaceArtifact = AgentArtifactDescriptor &
  Readonly<{
    document: DocumentJSON;
    /** Version history to seed, oldest first; defaults to one `Turn 0`. */
    initialCheckpoints?: ReadonlyArray<
      Readonly<{
        bookmarked?: boolean;
        createdAt?: number;
        document: DocumentJSON;
        label: string;
        version: number;
      }>
    >;
  }>;

/** A one-click prompt shown above the composer. */
export type AgentWorkspaceStarterPrompt = Readonly<{
  /** Preferred artifact tab ID to switch to before submitting. */
  artifactId?: string;
  /** Preferred block ID in the active artifact; falls back when absent. */
  blockId?: string;
  label: string;
  prompt: string;
}>;

/** Context passed to a custom modality descriptor's `render` function. */
export type AgentWorkspaceModalityRenderContext = Readonly<{
  appendPrompt: (text: string) => void;
  store: ArtifactWorkspaceStore;
}>;

/** Declarative non-document modality rendered inside the unified workspace artifact list. */
export type AgentWorkspaceModalityDescriptor = Readonly<{
  /** Optional empty-thread heading tailored to this modality. */
  emptyHeading?: string;
  /** Menu section in the artifact switcher (defaults to `'modality'`). */
  group?: 'artifact' | 'modality';
  icon?: React.ReactNode;
  id: string;
  /** Short label shown instead of `title` on narrow screens. */
  kindLabel?: string;
  modality: 'custom';
  render: (ctx: AgentWorkspaceModalityRenderContext) => React.ReactNode;
  /** Optional starter prompts tailored to this modality when the chat thread is empty. */
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  title: string;
}>;

/** Unified workspace item: either a Plate document artifact or a declarative modality descriptor. */
export type AgentWorkspaceItem =
  | AgentWorkspaceArtifact
  | AgentWorkspaceModalityDescriptor;

export const isWorkspaceModalityItem = (
  item: AgentWorkspaceItem
): item is AgentWorkspaceModalityDescriptor =>
  'modality' in item && item.modality === 'custom';

export type AgentWorkspaceLayout = 'inline' | 'split';

/** Where the split layout docks the chat: beside, over, or instead of the stage. */
export type AgentPanelMode = 'floating' | 'fullscreen' | 'sidebar';

/** The page or artifact the chat header names as the agent's context. */
export type AgentWorkspaceActiveContext = Readonly<{
  kind?: 'artifact' | 'page';
  label: string;
}>;

export type AgentWorkspaceTurn = Readonly<{
  artifactId: string;
  blockId: string;
  changeId: string;
  changeIds?: readonly string[];
  /** Version number of the checkpoint produced by this turn, used to rebind checkpoints across hydration. */
  checkpointVersion?: number;
  /** Why a `failed` turn failed, as the turn handler reported it. */
  error?: string;
  status: ArtifactTurnStatus;
  tier: AgentPermissionTier;
  totalWords: number;
  words: number;
}>;

export type AgentWorkspaceTurnChangeEvent = Readonly<{
  artifactId: string;
  blockId: string;
  changeIds: readonly string[];
  checkpointId?: string;
  checkpointVersion?: number;
  messageId: string;
  reply: string;
  status: ArtifactTurnStatus;
  tier: AgentPermissionTier;
}>;

export type AgentWorkspaceMessage = Readonly<{
  /** The checkpoint this agent turn produced, shown as an inline version pill. */
  checkpointId?: string;
  comments?: readonly ArtifactReviewComment[];
  id: string;
  role: 'agent' | 'event' | 'user';
  text: string;
  turn?: AgentWorkspaceTurn;
}>;

export type AgentWorkspaceComposer = Readonly<{
  comments: readonly ArtifactReviewComment[];
  prompt: string;
}>;

/**
 * Returns the rewrite of the target block, either at once (streamed word by
 * word by the workspace) or as an async iterable of chunks. A thrown error
 * fails the turn and shows its message with a Retry action.
 */
export type AgentTurnModalityContext = Readonly<{
  id: string;
  title: string;
}>;

export type AgentTurnRoomEdit = Readonly<{
  artifactId?: string;
  changeId: string;
}>;

export type AgentTurnHandler = (
  request: Parameters<ArtifactTurnHandler>[0] &
    Readonly<{
      activeModality?: AgentTurnModalityContext;
      attachments?: readonly PromptStashAttachment[];
      /** Canonical assistant message ID assigned by the workspace store for this turn. */
      messageId?: string;
      /** Reports a server-authored room change ID directly to the active turn without global DOM events. */
      onRoomEdit?: (edit: AgentTurnRoomEdit) => void;
      /** Canonical user message ID assigned by the workspace store for this turn. */
      userMessageId?: string;
    }>
) => ReturnType<ArtifactTurnHandler>;

/** Workspace actions handed to host slots, render props, and imperative refs. */
export type AgentWorkspaceApi = Readonly<{
  /** Active live Doc editor, or `null` when a non-Doc modality or page is active. */
  editor: Editor | null;
  /** Exports the active Doc artifact; returns `false` when no Doc editor is mounted. */
  exportActiveArtifact: (format?: ArtifactFileFormat) => Promise<boolean>;
  selectTab: (tabId: string) => void;
  /** Starts a turn with `prompt` plus the review comments quoted in chat. */
  sendPrompt: (
    prompt: string,
    options?: Readonly<{ attachments?: readonly PromptStashAttachment[] }>
  ) => void;
  stop: () => void;
  streaming: boolean;
}>;

/** Host content for a workspace slot, static or built from the workspace API. */
export type AgentWorkspaceSlot =
  | React.ReactNode
  | ((api: AgentWorkspaceApi) => React.ReactNode);

/** A durable save acknowledged by the host, at its server version. */
export type AgentWorkspaceSaved = Readonly<{
  checkpoints?: readonly ArtifactCheckpoint[];
  document?: DocumentJSON;
  version: number;
}>;

/** A durable read-only share link the host minted. */
export type AgentWorkspaceShare = Readonly<{
  artifactId: string;
  shareId: string;
  token: string;
}>;

/** Context handed to `renderShare` to replace the default snapshot Share popover. */
export type AgentWorkspaceShareRenderContext = Readonly<{
  active: AgentWorkspaceArtifact;
  activeModality: AgentWorkspaceModalityDescriptor | null;
  activeShare: AgentWorkspaceShare | null;
  copied: boolean;
  copyShareLink: () => Promise<void>;
  liveDoc: DocumentJSON;
  managedPolicyCap: AgentPermissionTier;
  open: boolean;
  remix: () => Promise<void>;
  requestTier: (next: AgentPermissionTier) => void;
  revokeShare: () => Promise<void>;
  setOpen: (open: boolean) => void;
  shareBusy: boolean;
  snapshotDocument: DocumentJSON;
  tier: AgentPermissionTier;
  version: number;
}>;

/**
 * Optional host persistence. Every callback is fire-and-forget: the workspace
 * stays fully local when one is missing or resolves `null`. `expectedVersion`
 * is the last saved version the workspace saw, for optimistic concurrency, and
 * `mutationId` is an idempotency key.
 */
export type AgentWorkspacePersistence = Readonly<{
  /** Optional tenant/workspace scope enabling instant snapshot-first reload hydration before room sync opens. */
  cacheScope?: string;
  /** `false` skips every save and load, as in an incognito session. */
  enabled?: boolean;
  loadArtifact?: (artifactId: string) => Promise<AgentWorkspaceSaved | null>;
  onBookmark?: (
    input: Readonly<{
      artifactId: string;
      bookmarked: boolean;
      checkpointId: string;
      expectedVersion: number;
      mutationId: string;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
  onCheckpoint?: (
    input: Readonly<{
      artifact: AgentArtifactDescriptor;
      document: DocumentJSON;
      expectedVersion: number;
      label: string;
      mutationId: string;
      tier: AgentPermissionTier;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
  /** Updates an existing checkpoint snapshot (for example, replacing a proposed suggestion with the accepted document). */
  onCheckpointUpdate?: (
    input: Readonly<{
      artifactId: string;
      checkpointId: string;
      document: DocumentJSON;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
  onRemix?: (
    input: Readonly<{
      document: DocumentJSON;
      kind: AgentArtifactKind;
      language?: string;
      sourceArtifactId: string;
      title: string;
    }>
  ) => Promise<Readonly<{
    document?: DocumentJSON;
    id: string;
    title?: string;
    version?: number;
  }> | null>;
  onRewind?: (
    input: Readonly<{
      artifactId: string;
      expectedVersion: number;
      mutationId: string;
      targetCheckpointId: string;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
  onShareCreate?: (
    input: Readonly<{ artifactId: string }>
  ) => Promise<AgentWorkspaceShare | null>;
  onShareFork?: (
    input: Readonly<{
      mutationId: string;
      newArtifactId: string;
      share: AgentWorkspaceShare;
      title: string;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
  /** Resolves the `?share=` token of the current URL into a snapshot. */
  onShareResolve?: (token: string) => Promise<Readonly<{
    document: DocumentJSON;
    kind: AgentArtifactKind;
    shareId: string;
    title: string;
  }> | null>;
  onShareRevoke?: (share: AgentWorkspaceShare) => Promise<boolean>;
}>;

export type CheckpointHistory = Readonly<{
  checkpoints: readonly ArtifactCheckpoint[];
  snapshots: Readonly<Record<string, DocumentJSON>>;
}>;

export type VersionPreview = Readonly<{
  againstId: string | null;
  artifactId: string;
  checkpointId: string;
  compare: boolean;
}>;

export type DesignStep = string;

export const ARTIFACT_FRAME_ID = 'artifact-frame';

export const TIERS: readonly AgentPermissionTier[] = [
  'propose-only',
  'supervised',
  'auto',
];

export const TIER_LABEL: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Auto',
  'propose-only': 'Propose-only',
  supervised: 'Supervised',
};

export const TIER_HINT: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Applies directly · rewind anytime',
  'propose-only': 'Tracked diffs · review hunks',
  supervised: 'Tracked diffs · approve in chat',
};

export const EMPTY_THREAD_HINT: Readonly<Record<AgentPermissionTier, string>> =
  {
    auto: 'Edits apply directly and can be rewound anytime.',
    'propose-only': 'Edits appear as tracked diffs for hunk-by-hunk review.',
    supervised: 'Every edit is proposed for your review before applying.',
  };

export const DEFAULT_KIND_STARTER_PROMPTS: Readonly<
  Record<AgentArtifactKind, readonly AgentWorkspaceStarterPrompt[]>
> = {
  code: [
    {
      label: 'Review logic',
      prompt: 'Review this code for edge cases, bugs, and clearer structure.',
    },
    {
      label: 'Add edge tests',
      prompt: 'Outline the key boundary cases and tests this code needs.',
    },
    {
      label: 'Simplify code',
      prompt: 'Simplify this implementation without changing its behavior.',
    },
  ],
  doc: [
    {
      label: 'Tighten draft',
      prompt: 'Make this section concise with clear owners and target dates.',
    },
    {
      label: 'Add risks',
      prompt: 'List the top risks with owners and concrete mitigations.',
    },
    {
      label: 'Exec summary',
      prompt: 'Add a short executive summary at the top.',
    },
  ],
  plan: [
    {
      label: 'Sharpen milestones',
      prompt: 'Turn this plan into dated milestones with clear owners.',
    },
    {
      label: 'Flag risks',
      prompt: 'Call out the highest-risk steps and add concrete fallbacks.',
    },
    {
      label: 'Cut scope',
      prompt: 'Trim this plan down to the smallest shippable v1.',
    },
  ],
};

export const renderSlot = (slot: AgentWorkspaceSlot, api: AgentWorkspaceApi) =>
  typeof slot === 'function' ? slot(api) : slot;

export const truncateText = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

export const formatCheckpointLabel = (text: string, max = 32): string => {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const slice = trimmed.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const head = (
    lastSpace >= Math.floor(max / 2) ? slice.slice(0, lastSpace) : slice
  ).trimEnd();
  return `${head}…`;
};

export type AgentArtifactWorkspaceProps = Readonly<{
  /** Chat header context chip; defaults to the active artifact or tab. */
  activeContext?: AgentWorkspaceActiveContext;
  /** Author id of the agent's tracked suggestions. */
  agentId?: string;
  /** Compact status in the Docs header cluster before the artifact actions, such as a sync indicator. */
  artifactStatus?: React.ReactNode;
  /** Unified list of Plate document artifacts and declarative modality descriptors. */
  artifacts: readonly AgentWorkspaceItem[];
  /** With `renderComposerInput`, whether the host draft is sendable. */
  canSubmit?: boolean;
  /** Rendered after the messages, such as questionnaires or a trace drawer. */
  chatExtras?: AgentWorkspaceSlot;
  /** When true, mounts only the chat rail (no Doc editor or artifact stage). */
  chatOnly?: boolean;
  className?: string;
  /** Rendered beside the permission tier, such as model and effort pickers. */
  composerControls?: AgentWorkspaceSlot;
  /** Composer footer tools; moves Send to its own row with them. */
  composerTools?: AgentWorkspaceSlot;
  /** Rendered above the composer input, such as a queue or attachments. */
  composerTop?: AgentWorkspaceSlot;
  defaultArtifactId?: string;
  defaultLayout?: AgentWorkspaceLayout;
  defaultPanelMode?: AgentPanelMode;
  /** Initial artifact or modality id; wins over `defaultArtifactId`. */
  defaultTabId?: string;
  defaultTier?: AgentPermissionTier;
  /** Plugins added to the artifact editor, turn diff and version compare. */
  extraPlugins?: readonly Plugin[];
  /** Plugins added to one artifact's live editor only; memoize it. */
  extraPluginsForArtifact?: (artifactId: string) => readonly Plugin[];
  /** Prompt and quoted block chips prefilled in the composer. */
  initialComposer?: AgentWorkspaceComposer;
  initialMessages?: readonly AgentWorkspaceMessage[];
  /** Highest tier a workspace policy allows; higher tiers show a lock. */
  managedPolicyCap?: AgentPermissionTier;
  messagesContainerRef?: React.RefObject<HTMLDivElement | null>;
  /** Extra items at the end of the artifact More menu. */
  moreActions?: AgentWorkspaceSlot;
  onActiveArtifactChange?: (artifactId: string) => void;
  /** Adds a Hide AI panel item to the chat header menu. */
  onClosePanel?: () => void;
  /** With `renderComposerInput`, sends the host draft through `api.sendPrompt`. */
  onComposerSubmit?: (api: AgentWorkspaceApi) => void;
  onDocumentChange?: (artifactId: string, document: DocumentJSON) => void;
  onPanelModeChange?: (mode: AgentPanelMode) => void;
  /** Built-in textarea draft changes, for hosts that persist drafts. */
  onPromptChange?: (prompt: string) => void;
  onSubmitTurn: AgentTurnHandler;
  onTierChange?: (tier: AgentPermissionTier) => void;
  /** Fired when a turn settles, binds a checkpoint, or changes review status (`approved`, `rejected`, `rewound`). */
  onTurnChange?: (event: AgentWorkspaceTurnChangeEvent) => void;
  /** Controlled chat panel mode for the split layout. */
  panelMode?: AgentPanelMode;
  persistence?: AgentWorkspacePersistence;
  /** Imperative handle exposing `AgentWorkspaceApi` without a hidden editor wrapper. */
  ref?: React.Ref<AgentWorkspaceApi>;
  /** Replaces the built-in textarea with a host-owned input. */
  renderComposerInput?: (api: AgentWorkspaceApi) => React.ReactNode;
  renderMessageActions?: (message: AgentWorkspaceMessage) => React.ReactNode;
  /** Replaces the plain text of user and agent messages. */
  renderMessageBody?: (message: AgentWorkspaceMessage) => React.ReactNode;
  /** Replaces the Share popover body while keeping the header Share trigger anchored `align="end"`. */
  renderShare?: (ctx: AgentWorkspaceShareRenderContext) => React.ReactNode;
  reviewComments?: readonly ArtifactReviewComment[];
  /** Optional named schema passed to the live artifact editor. */
  schema?: EditorApplicationSchema;
  /** Shows the thread title beside the context chip in the chat header. */
  showThreadTitle?: boolean;
  /** One-click prompts shown above the composer; each sends a turn. */
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  /** Delay between streamed words when a turn returns its rewrite at once. */
  streamIntervalMs?: number;
  submitLabel?: string;
  title?: string;
  userId?: string;
  users?: Readonly<Record<string, UserProfile>>;
}>;
