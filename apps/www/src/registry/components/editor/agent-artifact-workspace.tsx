'use client';

import { cn } from 'cn';
import {
  TriangleAlertIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  Columns2Icon,
  CopyIcon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  FileUpIcon,
  GitBranchIcon,
  GitForkIcon,
  LayoutGridIcon,
  LockIcon,
  Maximize2Icon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  PanelRightIcon,
  PencilIcon,
  PictureInPicture2Icon,
  PrinterIcon,
  QuoteIcon,
  RotateCcwIcon,
  Share2Icon,
  ShieldCheckIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import {
  createEditorView,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  ElementApi,
  type PluginReference,
  type Value,
} from 'platejs';
import { decideChange, writeProposal } from 'platejs/ai';
import {
  type AgentArtifactDescriptor,
  type AgentArtifactKind,
  type AgentPermissionTier,
  type ArtifactCheckpoint,
  type ArtifactDesignTokenValues,
  type ArtifactReviewComment,
  type ArtifactTurnChunk,
  type ArtifactTurnHandler,
  type ArtifactTurnResult,
  type ArtifactTurnStatus,
  type ArtifactTurnStopReason,
  appendArtifactCheckpoint,
  buildArtifactTargetLabelMap,
  buildLocalArtifactFork,
  canonicalizeWorkspaceJson,
  computeStreamedWordDiff,
  countArtifactWords,
  describeDocumentTarget,
  describeTarget,
  diffArtifactDesignRecords,
  diffWords,
  formatArtifactTurnStopMessage,
  formatReviewCommentChip,
  humanizeArtifactBlockIds,
  listTargets,
  permissionTierRank,
  permissionTierToAgentAccess,
  resolveArtifactTurnFinalStatus,
  resolvePermissionTier,
  resolveRewindCheckpoint,
  selectArtifactTarget,
  targetAtPath,
  toggleCheckpointBookmark,
  type WordDiffSpan,
} from 'platejs/ai/artifacts';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { isComposingKeyEvent } from 'platejs/dom';
import { parseHtml } from 'platejs/html';
import {
  type MarkdownStream,
  MarkdownPlugin,
  parseMarkdown,
  serializeMarkdown,
} from 'platejs/markdown';
import {
  type Editor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { AgentArtifactWorkspaceStatic } from '@/registry/components/editor/agent-artifact-workspace-static';
import {
  AgentChatComposerCard,
  AgentChatMessageList,
  AgentChatMessageRow,
} from '@/registry/components/editor/agent-chat-thread';
import {
  applyArtifactDesignRecordUpdate,
  ArtifactDesignInspector,
  ArtifactDesignPlugin,
  ArtifactVersionPicker,
  ArtifactVersionPills,
  getArtifactDesignClasses,
  projectArtifactShareSnapshot,
  readArtifactDesignRecord,
  readArtifactDesignState,
} from '@/registry/components/editor/artifact-ux';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { EditorContainer } from '@/registry/components/editor/editor';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from '@/registry/components/editor/export-document-shell';
import { InertRemoteMediaPlugin } from '@/registry/components/editor/inert-remote-media';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import {
  formatPromptTitle,
  splitStreamingMarkdownBlocks,
} from '@/registry/components/editor/prompt-message';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  UserDirectoryProvider,
  type UserProfile,
  useUser,
} from '@/registry/components/editor/user-directory';

/** One artifact in the workspace: its descriptor plus its Plate document. */
export type AgentWorkspaceArtifact = AgentArtifactDescriptor &
  Readonly<{
    document: EditorDocumentValue;
    /** Version history to seed, oldest first; defaults to one `Turn 0`. */
    initialCheckpoints?: ReadonlyArray<
      Readonly<{
        bookmarked?: boolean;
        createdAt?: number;
        document: EditorDocumentValue;
        label: string;
        version: number;
      }>
    >;
  }>;

/** A host-owned tab beside the artifact tabs, such as a sandbox preview. */
export type AgentWorkspaceExtraTab = Readonly<{
  /** Menu section in the artifact switcher (defaults to `'modality'`). */
  group?: 'artifact' | 'modality';
  icon?: React.ReactNode;
  id: string;
  /** Short label shown instead of `title` on narrow screens. */
  kindLabel?: string;
  render: (
    helpers: Readonly<{
      appendPrompt: (text: string) => void;
      headerTarget?: HTMLElement | null;
      moreMenuTarget?: HTMLElement | null;
    }>
  ) => React.ReactNode;
  /** Optional starter prompts tailored to this tab when the chat thread is empty. */
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  title: string;
}>;

/** A one-click prompt shown above the composer. */
export type AgentWorkspaceStarterPrompt = Readonly<{
  label: string;
  prompt: string;
}>;

type AgentWorkspaceLayout = 'inline' | 'split';

/** Where the split layout docks the chat: beside, over, or instead of the stage. */
export type AgentPanelMode = 'floating' | 'fullscreen' | 'sidebar';

/** The page or artifact the chat header names as the agent's context. */
export type AgentWorkspaceActiveContext = Readonly<{
  kind?: 'artifact' | 'page';
  label: string;
}>;

type AgentWorkspaceTurn = Readonly<{
  artifactId: string;
  blockId: string;
  changeId: string;
  /** Why a `failed` turn failed, as the turn handler reported it. */
  error?: string;
  status: ArtifactTurnStatus;
  tier: AgentPermissionTier;
  totalWords: number;
  words: number;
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
export type AgentTurnHandler = ArtifactTurnHandler;

/** Workspace actions handed to host slots and render props. */
export type AgentWorkspaceApi = Readonly<{
  editor: Editor;
  selectTab: (tabId: string) => void;
  /** Starts a turn with `prompt` plus the review comments quoted in chat. */
  sendPrompt: (prompt: string) => void;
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
  document?: EditorDocumentValue;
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
  activeShare: AgentWorkspaceShare | null;
  copied: boolean;
  copyShareLink: () => Promise<void>;
  liveDoc: EditorDocumentValue;
  managedPolicyCap: AgentPermissionTier;
  open: boolean;
  remix: () => Promise<void>;
  requestTier: (next: AgentPermissionTier) => void;
  revokeShare: () => Promise<void>;
  setOpen: (open: boolean) => void;
  shareBusy: boolean;
  snapshotDocument: EditorDocumentValue;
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
      document: EditorDocumentValue;
      expectedVersion: number;
      label: string;
      mutationId: string;
      tier: AgentPermissionTier;
    }>
  ) => Promise<AgentWorkspaceSaved | null>;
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
    document: EditorDocumentValue;
    kind: AgentArtifactKind;
    shareId: string;
    title: string;
  }> | null>;
  onShareRevoke?: (share: AgentWorkspaceShare) => Promise<boolean>;
}>;

type TurnHandle = {
  controller: AbortController;
  reason: ArtifactTurnStopReason | null;
};

type CheckpointHistory = Readonly<{
  checkpoints: readonly ArtifactCheckpoint[];
  snapshots: Readonly<Record<string, EditorDocumentValue>>;
}>;

const TIERS: readonly AgentPermissionTier[] = [
  'propose-only',
  'supervised',
  'auto',
];

const TIER_LABEL: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Auto',
  'propose-only': 'Propose-only',
  supervised: 'Supervised',
};

const TIER_HINT: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Applies directly · rewind anytime',
  'propose-only': 'Tracked diffs · review hunks',
  supervised: 'Tracked diffs · approve in chat',
};

const EMPTY_THREAD_HINT: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Edits apply directly and can be rewound anytime.',
  'propose-only': 'Edits appear as tracked diffs for hunk-by-hunk review.',
  supervised: 'Every edit is proposed for your review before applying.',
};

const MODALITY_STARTER_PROMPTS: Readonly<
  Record<string, readonly AgentWorkspaceStarterPrompt[]>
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
  design: [
    {
      label: 'Refine palette',
      prompt:
        'Tighten contrast and token harmony across light and dark surfaces.',
    },
    {
      label: 'Adjust typography',
      prompt:
        'Improve heading hierarchy and body rhythm in these design tokens.',
    },
    {
      label: 'Audit contrast',
      prompt: 'Check color contrast and focus states across all surfaces.',
    },
  ],
  'html/svg': [
    {
      label: 'Restyle preview',
      prompt: 'Polish the layout, typography, and spacing of this preview.',
    },
    {
      label: 'Add a metric',
      prompt: 'Add another status bar or KPI row to this preview.',
    },
    {
      label: 'Simplify markup',
      prompt: 'Clean up the markup while keeping the exact visual design.',
    },
  ],
  'mcp app': [
    {
      label: 'Explain pricing',
      prompt: 'Walk through the calculation rules and assumptions in this app.',
    },
    {
      label: 'Add a tier',
      prompt: 'Add a custom enterprise tier with volume pricing controls.',
    },
    {
      label: 'Check edge cases',
      prompt:
        'Test minimum values, toggles, and rounding edge cases in this app.',
    },
  ],
  sheets: [
    {
      label: 'Check formulas',
      prompt: 'Verify totals, margins, and formulas across all rows.',
    },
    {
      label: 'Add scenario',
      prompt: 'Add a conservative vs. upside comparison column to this sheet.',
    },
    {
      label: 'Summarize sheet',
      prompt: 'Highlight the top drivers and anomalies in this sheet.',
    },
  ],
  slides: [
    {
      label: 'Tighten narrative',
      prompt: 'Make each slide headline sharper with one clear takeaway.',
    },
    {
      label: 'Add KPI slide',
      prompt: 'Add a concise metrics and milestones slide to this deck.',
    },
    {
      label: 'Speaker notes',
      prompt: 'Draft short speaker notes for each slide in this deck.',
    },
  ],
  whiteboard: [
    {
      label: 'Add flow nodes',
      prompt: 'Add a step-by-step flow with labeled sticky clusters.',
    },
    {
      label: 'Cluster notes',
      prompt: 'Group related sticky notes into clear themes on this board.',
    },
    {
      label: 'Summarize board',
      prompt: 'Summarize the decisions and open questions on this whiteboard.',
    },
  ],
};

function resolveEmptyThreadStarterPrompts({
  active,
  activeContext,
  activeExtraTab,
  starterPrompts,
}: {
  active: AgentWorkspaceArtifact;
  activeContext?: AgentWorkspaceActiveContext;
  activeExtraTab: AgentWorkspaceExtraTab | null;
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
}): readonly AgentWorkspaceStarterPrompt[] | undefined {
  if (activeContext?.kind === 'page') return starterPrompts;
  if (activeExtraTab) {
    if (activeExtraTab.starterPrompts) return activeExtraTab.starterPrompts;
    const rawKind = (activeExtraTab.kindLabel ?? activeExtraTab.id)
      .trim()
      .toLowerCase();
    if (rawKind === 'mcp-svg') return MODALITY_STARTER_PROMPTS['html/svg'];
    if (rawKind === 'mcp-pricing') return MODALITY_STARTER_PROMPTS['mcp app'];
    return MODALITY_STARTER_PROMPTS[rawKind] ?? starterPrompts;
  }
  if (active.kind === 'code') {
    return MODALITY_STARTER_PROMPTS.code;
  }
  return starterPrompts;
}

function formatEmptyThreadHeading({
  active,
  activeContext,
  activeExtraTab,
  agentName,
}: {
  active: AgentWorkspaceArtifact;
  activeContext?: AgentWorkspaceActiveContext;
  activeExtraTab: AgentWorkspaceExtraTab | null;
  agentName: string;
}): string {
  if (activeContext?.kind === 'page') {
    return `Ask ${agentName} about ${activeContext.label}`;
  }
  if (activeExtraTab) {
    const rawKind = (activeExtraTab.kindLabel ?? activeExtraTab.id)
      .trim()
      .toLowerCase();
    if (rawKind === 'slides') return `Ask ${agentName} about these slides`;
    if (rawKind === 'sheets') return `Ask ${agentName} about this sheet`;
    if (rawKind === 'design') return `Ask ${agentName} about this design`;
    if (rawKind === 'whiteboard') {
      return `Ask ${agentName} about this whiteboard`;
    }
    if (rawKind === 'html/svg' || rawKind === 'mcp-svg') {
      return `Ask ${agentName} about this preview`;
    }
    if (rawKind === 'mcp app' || rawKind === 'mcp-pricing') {
      return `Ask ${agentName} about this app`;
    }
    if (rawKind) return `Ask ${agentName} about this ${rawKind}`;
    return `Ask ${agentName} about this artifact`;
  }
  if (active.kind === 'code') return `Ask ${agentName} about this code`;
  if (active.kind === 'plan') return `Ask ${agentName} about this plan`;
  return `Ask ${agentName} about this doc`;
}

function renderTierIcon(tier: AgentPermissionTier, className: string) {
  if (tier === 'auto') return <ZapIcon className={className} />;
  if (tier === 'supervised') return <ShieldCheckIcon className={className} />;
  return <EyeIcon className={className} />;
}

function renderKindIcon(kind: AgentArtifactKind, className: string) {
  if (kind === 'code') return <Code2Icon className={className} />;
  return <FileTextIcon className={className} />;
}

const parseCheckpointDocument = (json: string): EditorDocumentValue | null => {
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { children?: unknown }).children)
    ) {
      return parsed as EditorDocumentValue;
    }
  } catch {
    // Ignore malformed checkpoint payloads from storage.
  }
  return null;
};

const isBlankWorkspaceDocument = (doc?: EditorDocumentValue): boolean => {
  const children = doc?.children;
  if (!children || children.length === 0) return true;
  if (children.length !== 1) return false;
  const first = children[0] as {
    children?: ReadonlyArray<{ text?: unknown }>;
    type?: unknown;
  };
  return (
    first?.type === 'paragraph' &&
    Array.isArray(first.children) &&
    first.children.length === 1 &&
    first.children[0]?.text === ''
  );
};

const WORKSPACE_SNAPSHOT_CACHE_PREFIX = 'artifact-workspace-snapshot:v1:';
const WORKSPACE_SNAPSHOT_CACHE_INDEX_KEY =
  'artifact-workspace-snapshot:v1:index';
const MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES = 20;
const MAX_WORKSPACE_SNAPSHOT_CACHE_BYTES = 524_288;
const workspaceSnapshotMemoryCache = new Map<string, EditorDocumentValue>();

const resolveWorkspaceSnapshotKey = (
  cacheScope: string,
  artifactId: string,
  schema?: EditorApplicationSchema
) =>
  `${schema?.id ?? 'default'}:${schema?.version ?? 0}:${cacheScope}:${artifactId}`;

const cloneWorkspaceSnapshot = (
  value: EditorDocumentValue
): EditorDocumentValue | null => {
  if (isBlankWorkspaceDocument(value)) return null;
  return {
    children: value.children,
    ...(value.records && Object.keys(value.records).length > 0
      ? { records: value.records }
      : {}),
    ...(value.roots && Object.keys(value.roots).length > 0
      ? { roots: value.roots }
      : {}),
  };
};

const storeWorkspaceSnapshotInMemory = (
  key: string,
  doc: EditorDocumentValue
) => {
  if (workspaceSnapshotMemoryCache.has(key)) {
    workspaceSnapshotMemoryCache.delete(key);
  } else if (
    workspaceSnapshotMemoryCache.size >= MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES
  ) {
    const oldest = workspaceSnapshotMemoryCache.keys().next().value;
    if (oldest !== undefined) workspaceSnapshotMemoryCache.delete(oldest);
  }
  workspaceSnapshotMemoryCache.set(key, doc);
};

/** Reads a previously synced workspace artifact snapshot from the bounded local LRU cache. */
export const readCachedWorkspaceArtifact = (
  cacheScope: string | undefined,
  artifactId: string,
  schema?: EditorApplicationSchema
): EditorDocumentValue | undefined => {
  if (!cacheScope) return undefined;
  const fullKey = resolveWorkspaceSnapshotKey(cacheScope, artifactId, schema);
  const memory = workspaceSnapshotMemoryCache.get(fullKey);
  if (memory && !isBlankWorkspaceDocument(memory)) {
    return structuredClone(memory);
  }
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(
      `${WORKSPACE_SNAPSHOT_CACHE_PREFIX}${fullKey}`
    );
    if (!raw) return undefined;
    const parsed = parseCheckpointDocument(raw);
    const snapshot = parsed ? cloneWorkspaceSnapshot(parsed) : null;
    if (!snapshot) return undefined;
    storeWorkspaceSnapshotInMemory(fullKey, snapshot);
    return structuredClone(snapshot);
  } catch {
    return undefined;
  }
};

/** Persists a synced workspace artifact snapshot (blocks, authored records, design tokens) in a bounded LRU cache. */
export const writeCachedWorkspaceArtifact = (
  cacheScope: string | undefined,
  artifactId: string,
  schema: EditorApplicationSchema | undefined,
  value: EditorDocumentValue
) => {
  if (!cacheScope) return;
  const snapshot = cloneWorkspaceSnapshot(value);
  if (!snapshot) return;
  const fullKey = resolveWorkspaceSnapshotKey(cacheScope, artifactId, schema);
  const cloned = structuredClone(snapshot);
  storeWorkspaceSnapshotInMemory(fullKey, cloned);
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(cloned);
    if (serialized.length > MAX_WORKSPACE_SNAPSHOT_CACHE_BYTES) return;
    const storage = window.localStorage;
    const rawIndex = storage.getItem(WORKSPACE_SNAPSHOT_CACHE_INDEX_KEY);
    const parsedIndex: unknown = rawIndex ? JSON.parse(rawIndex) : [];
    const nextIndex = (
      Array.isArray(parsedIndex)
        ? parsedIndex.filter(
            (entry): entry is string => typeof entry === 'string'
          )
        : []
    ).filter((entry) => entry !== fullKey);
    nextIndex.push(fullKey);
    while (nextIndex.length > MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES) {
      const evicted = nextIndex.shift();
      if (evicted) {
        storage.removeItem(`${WORKSPACE_SNAPSHOT_CACHE_PREFIX}${evicted}`);
      }
    }
    storage.setItem(`${WORKSPACE_SNAPSHOT_CACHE_PREFIX}${fullKey}`, serialized);
    storage.setItem(
      WORKSPACE_SNAPSHOT_CACHE_INDEX_KEY,
      JSON.stringify(nextIndex)
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
};

const WORKSPACE_VERSION_CACHE_PREFIX = 'artifact-workspace-version:v1:';
const WORKSPACE_VERSION_CACHE_INDEX_KEY = 'artifact-workspace-version:v1:index';
const MAX_WORKSPACE_VERSION_CACHE_BYTES = 131_072;
const MAX_WORKSPACE_VERSION_INLINE_DOC_BYTES = 65_536;

type CachedWorkspaceVersion = Readonly<{
  checkpoints?: readonly ArtifactCheckpoint[];
  version: number;
}>;

const workspaceVersionMemoryCache = new Map<string, CachedWorkspaceVersion>();

const resolveWorkspaceVersionKey = (cacheScope: string, artifactId: string) =>
  `${cacheScope}:${artifactId}`;

const isValidCachedCheckpoint = (
  value: unknown
): value is ArtifactCheckpoint => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.artifactId === 'string' &&
    typeof item.id === 'string' &&
    typeof item.label === 'string' &&
    typeof item.version === 'number' &&
    Number.isInteger(item.version) &&
    item.version > 0
  );
};

const parseCachedWorkspaceVersion = (
  raw: unknown
): CachedWorkspaceVersion | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.version !== 'number' ||
    !Number.isInteger(obj.version) ||
    obj.version <= 0
  ) {
    return null;
  }
  const checkpoints = Array.isArray(obj.checkpoints)
    ? obj.checkpoints.filter(isValidCachedCheckpoint)
    : undefined;
  return {
    ...(checkpoints && checkpoints.length > 0 ? { checkpoints } : {}),
    version: obj.version,
  };
};

const storeWorkspaceVersionInMemory = (
  key: string,
  entry: CachedWorkspaceVersion
) => {
  if (workspaceVersionMemoryCache.has(key)) {
    workspaceVersionMemoryCache.delete(key);
  } else if (
    workspaceVersionMemoryCache.size >= MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES
  ) {
    const oldest = workspaceVersionMemoryCache.keys().next().value;
    if (oldest !== undefined) workspaceVersionMemoryCache.delete(oldest);
  }
  workspaceVersionMemoryCache.set(key, entry);
};

/** Reads the last server-confirmed version/checkpoints for an artifact from the bounded local LRU cache. */
export const readCachedWorkspaceVersion = (
  cacheScope: string | undefined,
  artifactId: string
): CachedWorkspaceVersion | undefined => {
  if (!cacheScope) return undefined;
  const fullKey = resolveWorkspaceVersionKey(cacheScope, artifactId);
  const memory = workspaceVersionMemoryCache.get(fullKey);
  if (memory) return memory;
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(
      `${WORKSPACE_VERSION_CACHE_PREFIX}${fullKey}`
    );
    if (!raw) return undefined;
    const parsed = parseCachedWorkspaceVersion(JSON.parse(raw));
    if (!parsed) return undefined;
    storeWorkspaceVersionInMemory(fullKey, parsed);
    return parsed;
  } catch {
    return undefined;
  }
};

/** Persists the last server-confirmed version/checkpoints in a bounded LRU cache to avoid version flicker across reloads. */
export const writeCachedWorkspaceVersion = (
  cacheScope: string | undefined,
  artifactId: string,
  value: CachedWorkspaceVersion
) => {
  if (!cacheScope || !Number.isInteger(value.version) || value.version <= 0) {
    return;
  }
  const fullKey = resolveWorkspaceVersionKey(cacheScope, artifactId);
  const normalized: CachedWorkspaceVersion = {
    ...(value.checkpoints?.length ? { checkpoints: value.checkpoints } : {}),
    version: value.version,
  };
  storeWorkspaceVersionInMemory(fullKey, normalized);
  if (typeof window === 'undefined') return;
  try {
    let serialized = JSON.stringify(normalized);
    if (
      serialized.length > MAX_WORKSPACE_VERSION_INLINE_DOC_BYTES &&
      normalized.checkpoints?.length
    ) {
      serialized = JSON.stringify({
        checkpoints: normalized.checkpoints.map((cp) => ({
          ...cp,
          documentJson: '',
        })),
        version: normalized.version,
      });
    }
    if (serialized.length > MAX_WORKSPACE_VERSION_CACHE_BYTES) return;
    const storage = window.localStorage;
    const rawIndex = storage.getItem(WORKSPACE_VERSION_CACHE_INDEX_KEY);
    const parsedIndex: unknown = rawIndex ? JSON.parse(rawIndex) : [];
    const nextIndex = (
      Array.isArray(parsedIndex)
        ? parsedIndex.filter(
            (entry): entry is string => typeof entry === 'string'
          )
        : []
    ).filter((entry) => entry !== fullKey);
    nextIndex.push(fullKey);
    while (nextIndex.length > MAX_WORKSPACE_SNAPSHOT_CACHE_ENTRIES) {
      const evicted = nextIndex.shift();
      if (evicted) {
        storage.removeItem(`${WORKSPACE_VERSION_CACHE_PREFIX}${evicted}`);
      }
    }
    storage.setItem(`${WORKSPACE_VERSION_CACHE_PREFIX}${fullKey}`, serialized);
    storage.setItem(
      WORKSPACE_VERSION_CACHE_INDEX_KEY,
      JSON.stringify(nextIndex)
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
};

const renderSlot = (slot: AgentWorkspaceSlot, api: AgentWorkspaceApi) =>
  typeof slot === 'function' ? slot(api) : slot;

const ARTIFACT_PLUGINS = [
  ...BasicNodesKit,
  ...CodeBlockKit,
  AuthoredPlugin,
  ...SuggestionKit,
  ArtifactDesignPlugin,
];

const DIFF_PLUGINS = [
  ...BasicNodesKit,
  ...CodeBlockKit,
  AuthoredPlugin,
  ArtifactDesignPlugin,
];

const isLiveSyncPlugin = (plugin: PluginReference) =>
  plugin.name === 'sync' || plugin.name === 'localSync';

// Disable single-dollar inline math so currency values ($18, $432) never parse as LaTeX.
const CHAT_MARKDOWN_PLUGINS = [
  ...BaseEditorKit,
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        [remarkMath, { singleDollarTextMath: false }],
        remarkGfm,
        remarkCjkFriendly,
        remarkCjkFriendlyGfmStrikethrough,
      ],
    },
  }),
  InertRemoteMediaPlugin,
];

const WORKSPACE_PANE_SELECTOR =
  '[data-slot="agent-artifact-chat"], [data-slot="agent-artifact-pane"], [data-slot="agent-artifact-extra-pane"], [data-slot="agent-workspace-stage-override"]';

const WORKSPACE_FOCUSABLE_SELECTOR =
  'button, a[href], input, textarea, select, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const WORKSPACE_LIST_SELECTOR =
  '[data-slot="agent-starter-prompts"], [data-slot="prompt-attachment-strip"], [data-slot="agent-workspace-messages"]';

function isVisibleWithin(element: HTMLElement, boundary: HTMLElement): boolean {
  if (!element.isConnected) return false;
  const win = element.ownerDocument.defaultView;
  let current: HTMLElement | null = element;

  while (current) {
    if (
      current.hasAttribute('hidden') ||
      current.hasAttribute('inert') ||
      current.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    const style = win?.getComputedStyle?.(current);
    if (style?.display === 'none' || style?.visibility === 'hidden') {
      return false;
    }
    if (current === boundary) break;
    current = current.parentElement;
  }

  return true;
}

function isFocusableWithin(
  element: HTMLElement,
  boundary: HTMLElement
): boolean {
  if (
    !element.isConnected ||
    element.hasAttribute('disabled') ||
    element.getAttribute('aria-disabled') === 'true'
  ) {
    return false;
  }
  return isVisibleWithin(element, boundary);
}

function findPanePrimaryTarget(pane: HTMLElement): HTMLElement | null {
  const samePane = (el: HTMLElement) =>
    el.closest(WORKSPACE_PANE_SELECTOR) === pane && isFocusableWithin(el, pane);
  const selectors =
    pane.dataset.slot === 'agent-artifact-chat'
      ? [
          '[data-slot="agent-prompt-composer"] textarea, [data-slot="agent-prompt-composer"] [contenteditable="true"]',
          'textarea, [contenteditable="true"]',
          WORKSPACE_FOCUSABLE_SELECTOR,
        ]
      : [
          '[data-editor="true"][contenteditable="true"], textarea, [contenteditable="true"]',
          WORKSPACE_FOCUSABLE_SELECTOR,
        ];

  for (const selector of selectors) {
    for (const candidate of pane.querySelectorAll<HTMLElement>(selector)) {
      if (samePane(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Scopes `focusout` recovery to the originating workspace pane so disabling or
 * unmounting a control inside the side-chat pane keeps focus in the chat pane
 * instead of dropping to `document.body` or stealing focus to the artifact editor.
 */
export function installWorkspacePaneFocusRecovery(
  workspace: HTMLElement
): () => void {
  const doc = workspace.ownerDocument;
  const win = doc.defaultView;
  let pendingCancel: (() => void) | null = null;

  const schedule = (fn: () => void) => {
    pendingCancel?.();
    if (win && typeof win.requestAnimationFrame === 'function') {
      const id = win.requestAnimationFrame(() => {
        pendingCancel = null;
        fn();
      });
      pendingCancel = () => win.cancelAnimationFrame(id);
      return;
    }
    const id = setTimeout(() => {
      pendingCancel = null;
      fn();
    }, 0);
    pendingCancel = () => clearTimeout(id);
  };

  const onFocusOut = (event: FocusEvent) => {
    const lost = event.target;
    if (
      !lost ||
      !(lost instanceof (win?.HTMLElement ?? HTMLElement)) ||
      event.relatedTarget
    ) {
      return;
    }
    const pane = lost.closest<HTMLElement>(WORKSPACE_PANE_SELECTOR);
    if (!pane || !workspace.contains(pane)) return;

    const { tagName } = lost;
    const lostId = lost.id;
    const lostLabel = lost.getAttribute('aria-label');
    const lostTop = lost.getBoundingClientRect().top;
    const list = lost.closest<HTMLElement>(WORKSPACE_LIST_SELECTOR);
    const inMessages = Boolean(
      lost.closest('[data-slot="agent-workspace-messages"]')
    );

    schedule(() => {
      if (
        !workspace.isConnected ||
        !pane.isConnected ||
        !isVisibleWithin(pane, workspace)
      ) {
        return;
      }
      if (
        doc.activeElement &&
        doc.activeElement !== doc.body &&
        doc.activeElement !== doc.documentElement
      ) {
        return;
      }
      if (isFocusableWithin(lost, pane)) return;

      const samePane = (el: HTMLElement) =>
        el !== lost &&
        el.closest(WORKSPACE_PANE_SELECTOR) === pane &&
        isFocusableWithin(el, pane);

      const remounted = Array.from(
        pane.querySelectorAll<HTMLElement>(WORKSPACE_FOCUSABLE_SELECTOR)
      ).find(
        (el) =>
          samePane(el) &&
          el.tagName === tagName &&
          ((lostId && el.id === lostId) ||
            (lostLabel && el.getAttribute('aria-label') === lostLabel))
      );
      if (remounted) {
        remounted.focus({ preventScroll: true });
        return;
      }

      if (
        !lost.isConnected &&
        !inMessages &&
        list?.isConnected &&
        pane.contains(list)
      ) {
        let best: HTMLElement | undefined;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const el of list.querySelectorAll<HTMLElement>(
          WORKSPACE_FOCUSABLE_SELECTOR
        )) {
          if (!samePane(el) || el.tabIndex < 0) continue;
          const dist = Math.abs(el.getBoundingClientRect().top - lostTop);
          if (dist < bestDistance) {
            bestDistance = dist;
            best = el;
          }
        }
        if (best) {
          best.focus({ preventScroll: true });
          return;
        }
      }

      findPanePrimaryTarget(pane)?.focus({ preventScroll: true });
    });
  };

  workspace.addEventListener('focusout', onFocusOut);
  return () => {
    pendingCancel?.();
    workspace.removeEventListener('focusout', onFocusOut);
  };
}

/**
 * React 19 ref cleanup: removing an `<img>` leaves its network request running,
 * while React may also detach refs mid-commit without unmounting the node.
 * Defer to a microtask and clear `src` only if the image stays disconnected.
 */
export function cancelDetachedImage(image: HTMLImageElement | null) {
  if (!image) return undefined;
  return () => {
    if (image.complete) return;
    queueMicrotask(() => {
      if (!image.isConnected && !image.complete) image.removeAttribute('src');
    });
  };
}

/**
 * React 19 ref cleanup: removing a `<video>` leaves its media download open.
 * Defer to a microtask so same-commit ref reattachments are ignored, then clear
 * `src` and call `load()` to abort the pending download.
 */
export function cancelDetachedVideo(video: HTMLVideoElement | null) {
  if (!video) return undefined;
  return () => {
    queueMicrotask(() => {
      if (video.isConnected) return;
      video.removeAttribute('src');
      video.load();
    });
  };
}

/**
 * React 19 ref cleanup for an artifact preview container: aborts unfinished
 * `<img>` and `<video>` downloads inside the container once unmounted.
 */
export function cancelDetachedPreviewMedia(container: HTMLElement | null) {
  if (!container) return undefined;
  return () => {
    const images = Array.from(container.querySelectorAll('img')).filter(
      (image) => !image.complete
    );
    const videos = Array.from(container.querySelectorAll('video'));
    if (images.length === 0 && videos.length === 0) return;
    queueMicrotask(() => {
      for (const image of images) {
        if (!image.isConnected && !image.complete) image.removeAttribute('src');
      }
      for (const video of videos) {
        if (!video.isConnected) {
          video.removeAttribute('src');
          video.load();
        }
      }
    });
  };
}

// The design inspector styles one frame around the artifact content.
const FRAME_ID = 'artifact-frame';

type VersionPreview = Readonly<{
  againstId: string | null;
  artifactId: string;
  checkpointId: string;
  compare: boolean;
}>;

type DesignStep = ReturnType<Editor['read']['history']>['undos'][number];

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  );

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

const SEGMENT =
  'extend-touch-target inline-flex size-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-0 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs md:h-6.5 md:w-auto md:px-1.5 @[520px]:w-auto @[520px]:px-2 md:@[520px]:px-2';

const SEGMENT_GROUP =
  'inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5';

const HEADER_BUTTON = 'extend-touch-target h-9 gap-1.5 px-2 text-xs md:h-7.5';

const MENU_ITEM =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50';

const MENU_LABEL = 'px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground';

const MENU_ICON = 'size-4 shrink-0 text-muted-foreground';

type ArtifactFileFormat = 'docx' | 'html' | 'markdown' | 'pdf';

type FormatDiagnostics = ReadonlyArray<
  Readonly<{ message?: string; severity: string }>
>;

const fileSlug = (title: string) =>
  title
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 80) || 'artifact';

const downloadFile = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const firstError = (diagnostics: FormatDiagnostics, fallback: string) =>
  diagnostics.find(({ severity }) => severity === 'error')?.message ?? fallback;

const toastOutcome = (
  success: string | null,
  diagnostics: FormatDiagnostics
) => {
  const warnings = diagnostics.filter(
    ({ severity }) => severity === 'warning'
  ).length;

  if (warnings > 0) {
    toast.warning(
      `${success ?? 'Done'} with ${warnings} warning${warnings === 1 ? '' : 's'}.`
    );
  } else if (success) {
    toast.success(`${success}.`);
  }
};

// Print always uses white paper; HTML matches the app theme.
const buildArtifactPage = async (
  editor: Editor,
  title: string,
  print: boolean
) => {
  const { renderStaticHtml } = await import('platejs/static');
  const result = await renderStaticHtml(editor, {
    component: EditorStatic,
    presentation: BaseEditorKit,
    projection: 'proposed',
    props: print ? { style: { padding: '0' } } : { variant: 'export' },
  });
  const isDark = !print && document.documentElement.classList.contains('dark');
  const bodyClass = isDark
    ? document.body.className
    : stripDarkClass(document.body.className);
  const styles = readAppStyles(document, {
    bodyClass,
    html: result.data,
    isDark,
  });
  const printStyles = print
    ? '<style>@page { size: letter; margin: 16mm; } html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }</style>'
    : '';
  const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${styles}
    ${printStyles}
  </head>
  <body class="${escapeHtml(bodyClass)}">
    ${result.data}
  </body>
</html>`;

  return { diagnostics: result.diagnostics, html };
};

const exportArtifact = async (
  editor: Editor,
  format: ArtifactFileFormat,
  {
    plugins,
    title,
    users,
  }: Readonly<{
    plugins: readonly PluginReference[];
    title: string;
    users?: Readonly<Record<string, UserProfile>>;
  }>
) => {
  const slug = fileSlug(title);

  try {
    if (format === 'markdown') {
      const result = serializeMarkdown(editor.read.value(), {
        lossPolicy: 'allow',
        plugins,
        projection: 'proposed',
      });

      if (!result.ok) {
        toast.error(firstError(result.diagnostics, 'Markdown export failed.'));
        return;
      }
      downloadFile(
        new Blob([result.data], { type: 'text/markdown' }),
        `${slug}.md`
      );
      toastOutcome(`Exported ${slug}.md`, result.diagnostics);
      return;
    }
    if (format === 'docx') {
      const { exportDocx, toDocxComments } =
        await import('platejs/docx/export');
      const getAuthor = (userId: string) => users?.[userId];
      const comments = editor.plugin(CommentsPlugin).installed
        ? toDocxComments(editor, { getAuthor, projection: 'review' })
        : null;
      const result = await exportDocx(editor, {
        ...(comments ? { comments: comments.comments } : {}),
        getAuthor,
        lossPolicy: 'allow',
        projection: 'review',
      });

      if (!result.ok) {
        toast.error(firstError(result.diagnostics, 'Word export failed.'));
        return;
      }
      downloadFile(result.blob, `${slug}.docx`);
      toastOutcome(`Exported ${slug}.docx`, result.diagnostics);
      return;
    }

    const page = await buildArtifactPage(editor, title, format === 'pdf');

    if (format === 'html') {
      downloadFile(
        new Blob([page.html], { type: 'text/html' }),
        `${slug}.html`
      );
      toastOutcome(`Exported ${slug}.html`, page.diagnostics);
      return;
    }
    if (await printHtmlDocument(page.html, { strictLoad: true })) {
      toastOutcome(null, page.diagnostics);
    }
  } catch (error) {
    console.error(`Could not export ${format}.`, error);
    toast.error(`${title} could not be exported.`);
  }
};

const importArtifactFile = async (
  editor: Editor,
  file: File,
  plugins: readonly PluginReference[]
) => {
  const name = file.name.toLowerCase();

  try {
    const docx = name.endsWith('.docx')
      ? await import('platejs/docx/import')
      : null;
    const result = docx
      ? await docx.importDocx(file, { lossPolicy: 'allow', plugins })
      : /\.html?$/.test(name)
        ? parseHtml(await file.text(), { lossPolicy: 'allow', plugins })
        : parseMarkdown(await file.text(), { lossPolicy: 'allow', plugins });

    if (!result.ok) {
      toast.error(
        firstError(result.diagnostics, `${file.name} could not be imported.`)
      );
      return;
    }
    editor.update((tx) => {
      tx.history.newBatch();
      tx.value.replace(result.document);
    });
    toastOutcome(`Imported ${file.name}`, result.diagnostics);
  } catch (error) {
    console.error('Could not import.', error);
    toast.error(`${file.name} could not be imported.`);
  }
};

// Insertions read green and deletions red regardless of the author color.
const TRACKED_COLORS = [
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_16%,transparent)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-700)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-500)_12%,transparent)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-500)_20%,transparent)]!',
  'dark:[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-300)]!',
  'dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-300)]!',
].join(' ');

const NO_MESSAGES: readonly AgentWorkspaceMessage[] = [];

const NO_COMMENTS: readonly ArtifactReviewComment[] = [];

// Event-time stamp for checkpoints and comments, read only in handlers.
const timestamp = () => Date.now();

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);

    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });

const isAsyncIterable = (
  value:
    | ArtifactTurnResult
    | AsyncIterable<ArtifactTurnChunk>
    | Promise<ArtifactTurnResult>
): value is AsyncIterable<ArtifactTurnChunk> => Symbol.asyncIterator in value;

function ArtifactEditorHost({
  cacheArtifactId,
  cacheScope,
  children,
  initialValue,
  onValueChange,
  plugins,
  schema,
  shortcutsEnabled = true,
  shortcutsScope,
  userId,
  wrapEditor,
}: {
  cacheArtifactId?: string;
  cacheScope?: string;
  children: (editor: Editor) => React.ReactNode;
  initialValue: EditorDocumentValue;
  onValueChange: (value: EditorDocumentValue) => void;
  plugins: readonly PluginReference[];
  schema?: EditorApplicationSchema;
  shortcutsEnabled?: boolean;
  shortcutsScope?: React.RefObject<HTMLElement | null>;
  userId: string;
  wrapEditor?: (children: React.ReactNode) => React.ReactNode;
}) {
  const editor = useCreateEditor({
    initialValue,
    plugins,
    ...(schema ? { schema } : {}),
    userId,
  });
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const isSyncConnected = !syncApi || syncStatus.connection === 'connected';
  const pendingWriteRef = React.useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    value: EditorDocumentValue | null;
  }>({ timer: null, value: null });

  const flushPendingWrite = React.useCallback(() => {
    const pending = pendingWriteRef.current;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (pending.value && cacheScope && cacheArtifactId) {
      const next = pending.value;
      pending.value = null;
      writeCachedWorkspaceArtifact(cacheScope, cacheArtifactId, schema, next);
    }
  }, [cacheArtifactId, cacheScope, schema]);

  React.useEffect(() => {
    if (!isSyncConnected || !cacheScope || !cacheArtifactId) return undefined;
    writeCachedWorkspaceArtifact(
      cacheScope,
      cacheArtifactId,
      schema,
      editor.read.value()
    );
    window.addEventListener('pagehide', flushPendingWrite);
    return () => {
      window.removeEventListener('pagehide', flushPendingWrite);
      flushPendingWrite();
    };
  }, [
    cacheArtifactId,
    cacheScope,
    editor,
    flushPendingWrite,
    isSyncConnected,
    schema,
  ]);

  useGlobalHistoryShortcuts({
    editor,
    enabled: shortcutsEnabled,
    scope: shortcutsScope,
  });

  const content = children(editor);

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => {
        onValueChange(value);
        if (isSyncConnected && cacheScope && cacheArtifactId) {
          const pending = pendingWriteRef.current;
          pending.value = value;
          if (pending.timer) clearTimeout(pending.timer);
          pending.timer = setTimeout(flushPendingWrite, 200);
        }
      }}
    >
      {wrapEditor ? wrapEditor(content) : content}
    </EditorRoot>
  );
}

/**
 * Chat beside live Plate artifacts. Agent turns stream word-level tracked
 * suggestions into the quoted block, gated by a permission tier, with a
 * review bar, a turn diff, review comment chips, and per-turn rewind.
 */
export function AgentArtifactWorkspace({
  activeContext,
  agentId = 'agent',
  artifactStatus,
  artifacts,
  canSubmit = false,
  chatExtras,
  className,
  composerControls,
  composerTools,
  composerTop,
  defaultArtifactId,
  defaultLayout = 'split',
  defaultPanelMode = 'sidebar',
  defaultTabId,
  defaultTier = 'supervised',
  extraPlugins,
  extraPluginsForArtifact,
  extraTabs,
  initialComposer,
  initialMessages = NO_MESSAGES,
  managedPolicyCap,
  messagesContainerRef,
  moreActions,
  onActiveArtifactChange,
  onClosePanel,
  onComposerSubmit,
  onPanelModeChange,
  onPromptChange,
  onSubmitTurn,
  onTierChange,
  panelMode,
  persistence,
  renderComposerInput,
  renderMessageActions,
  renderMessageBody,
  renderShare,
  reviewComments = NO_COMMENTS,
  schema,
  stageOverride,
  starterPrompts,
  streamIntervalMs = 55,
  submitLabel = 'Send',
  title,
  userId = 'you',
  users,
  wrapEditor,
}: {
  /** Chat header context chip; defaults to the active artifact or tab. */
  activeContext?: AgentWorkspaceActiveContext;
  /** Author id of the agent's tracked suggestions. */
  agentId?: string;
  /** Compact status in the right header cluster before the artifact actions, such as a sync indicator. */
  artifactStatus?: React.ReactNode;
  artifacts: readonly AgentWorkspaceArtifact[];
  /** With `renderComposerInput`, whether the host draft is sendable. */
  canSubmit?: boolean;
  /** Rendered after the messages, such as questionnaires or a trace drawer. */
  chatExtras?: AgentWorkspaceSlot;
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
  /** Initial artifact or extra tab id; wins over `defaultArtifactId`. */
  defaultTabId?: string;
  defaultTier?: AgentPermissionTier;
  /** Plugins added to the artifact editor, turn diff and version compare. */
  extraPlugins?: readonly PluginReference[];
  /** Plugins added to one artifact's live editor only; memoize it. */
  extraPluginsForArtifact?: (artifactId: string) => readonly PluginReference[];
  /** Host-owned tabs listed after the artifacts in the switcher. */
  extraTabs?: readonly AgentWorkspaceExtraTab[];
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
  onPanelModeChange?: (mode: AgentPanelMode) => void;
  /** Built-in textarea draft changes, for hosts that persist drafts. */
  onPromptChange?: (prompt: string) => void;
  onSubmitTurn: AgentTurnHandler;
  onTierChange?: (tier: AgentPermissionTier) => void;
  /** Controlled chat panel mode for the split layout. */
  panelMode?: AgentPanelMode;
  persistence?: AgentWorkspacePersistence;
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
  /** Replaces the artifact stage in the split layout while the chat stays mounted. */
  stageOverride?: React.ReactNode;
  /** One-click prompts shown above the composer; each sends a turn. */
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  /** Delay between streamed words when a turn returns its rewrite at once. */
  streamIntervalMs?: number;
  submitLabel?: string;
  title?: string;
  userId?: string;
  users?: Readonly<Record<string, UserProfile>>;
  /** Wraps workspace content inside the active artifact's `<EditorRoot>`, for editor-scoped providers. */
  wrapEditor?: (children: React.ReactNode) => React.ReactNode;
}) {
  const cap = managedPolicyCap ?? 'auto';
  const persist = persistence?.enabled === false ? undefined : persistence;
  const workspaceRef = React.useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = React.useState(
    () =>
      artifacts.find((item) => item.id === defaultTabId)?.id ??
      defaultArtifactId ??
      artifacts[0]?.id ??
      ''
  );
  const [activeExtraTabId, setActiveExtraTabId] = React.useState<string | null>(
    () => extraTabs?.find((item) => item.id === defaultTabId)?.id ?? null
  );
  const markdownEditor = useCreateEditor({ plugins: CHAT_MARKDOWN_PLUGINS });
  const [extraHeaderTarget, setExtraHeaderTarget] =
    React.useState<HTMLDivElement | null>(null);
  const [extraMoreTarget, setExtraMoreTarget] =
    React.useState<HTMLDivElement | null>(null);
  const [layout, setLayout] = React.useState(defaultLayout);
  const [ownPanelMode, setOwnPanelMode] = React.useState(defaultPanelMode);
  const resolvedPanelMode = panelMode ?? ownPanelMode;
  const changePanelMode = (mode: AgentPanelMode) => {
    setOwnPanelMode(mode);
    onPanelModeChange?.(mode);
  };
  const [paneMode, setPaneMode] = React.useState<'diff' | 'edit'>('edit');
  const artifactPaneRef = React.useRef<HTMLElement>(null);
  const paneScrollTopRef = React.useRef<Record<string, number>>({});
  const [diffInitialScrollTop, setDiffInitialScrollTop] = React.useState(0);
  const [docs, setDocs] = React.useState<
    Readonly<Record<string, EditorDocumentValue>>
  >(() =>
    Object.fromEntries(
      artifacts.map((item) => [
        item.id,
        readCachedWorkspaceArtifact(persist?.cacheScope, item.id, schema) ??
          item.document,
      ])
    )
  );
  const [baselines, setBaselines] = React.useState<
    Readonly<Record<string, EditorDocumentValue>>
  >(() =>
    Object.fromEntries(artifacts.map((item) => [item.id, item.document]))
  );
  const [messages, setMessages] =
    React.useState<readonly AgentWorkspaceMessage[]>(initialMessages);
  const [composer, setComposer] = React.useState<AgentWorkspaceComposer>(
    initialComposer ?? { comments: [], prompt: '' }
  );
  const promptChangeRef = React.useRef(onPromptChange);
  React.useEffect(() => {
    promptChangeRef.current = onPromptChange;
  });
  React.useEffect(() => {
    promptChangeRef.current?.(composer.prompt);
  }, [composer.prompt]);
  const [comments, setComments] = React.useState(reviewComments);
  const [requestedTier, setRequestedTier] = React.useState(defaultTier);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<CheckpointHistory>(() => {
    const permissionTier = resolvePermissionTier(defaultTier, cap).effective;
    const seeded = artifacts.flatMap((item) => {
      const cachedVersion = persist?.loadArtifact
        ? readCachedWorkspaceVersion(persist.cacheScope, item.id)
        : undefined;
      const itemDoc = docs[item.id] ?? item.document;
      if (cachedVersion?.checkpoints?.length) {
        const lastIdx = cachedVersion.checkpoints.length - 1;
        return cachedVersion.checkpoints.map((cp, idx) => ({
          checkpoint: cp,
          document:
            parseCheckpointDocument(cp.documentJson) ??
            (idx === lastIdx ? itemDoc : item.document),
        }));
      }
      if (cachedVersion) {
        return [
          {
            checkpoint: {
              artifactId: item.id,
              authorId: userId,
              createdAt: item.updatedAt,
              documentJson: canonicalizeWorkspaceJson(itemDoc),
              id: `${item.id}:turn-0`,
              label: 'Turn 0',
              permissionTier,
              turnIndex: 0,
              version: cachedVersion.version,
            },
            document: itemDoc,
          },
        ];
      }
      return item.initialCheckpoints?.length
        ? item.initialCheckpoints.map((seed, index) => ({
            checkpoint: {
              artifactId: item.id,
              authorId: userId,
              bookmarked: seed.bookmarked,
              createdAt: seed.createdAt ?? item.updatedAt,
              documentJson: canonicalizeWorkspaceJson(seed.document),
              id: `${item.id}:turn-${index}`,
              label: seed.label,
              parentCheckpointId:
                index > 0 ? `${item.id}:turn-${index - 1}` : undefined,
              permissionTier,
              turnIndex: index,
              version: seed.version,
            },
            document: seed.document,
          }))
        : [
            {
              checkpoint: {
                artifactId: item.id,
                authorId: userId,
                createdAt: item.updatedAt,
                documentJson: canonicalizeWorkspaceJson(item.document),
                id: `${item.id}:turn-0`,
                label: 'Turn 0',
                permissionTier,
                turnIndex: 0,
                version: item.version,
              },
              document: item.document,
            },
          ];
    });

    return {
      checkpoints: seeded.map((entry) => entry.checkpoint),
      snapshots: Object.fromEntries(
        seeded.map((entry) => [entry.checkpoint.id, entry.document])
      ),
    };
  });
  const [forks, setForks] = React.useState<readonly AgentWorkspaceArtifact[]>(
    []
  );
  const [savedVersions, setSavedVersions] = React.useState<
    Readonly<Record<string, number>>
  >(() => {
    if (!persist?.loadArtifact) return {};
    const initial: Record<string, number> = {};
    for (const item of artifacts) {
      const cached = readCachedWorkspaceVersion(persist.cacheScope, item.id);
      if (cached) initial[item.id] = cached.version;
    }
    return initial;
  });
  const [versionConfirmed, setVersionConfirmed] = React.useState<
    Readonly<Record<string, boolean>>
  >(() => {
    if (!persist?.loadArtifact) return {};
    const initial: Record<string, boolean> = {};
    for (const item of artifacts) {
      if (readCachedWorkspaceVersion(persist.cacheScope, item.id)) {
        initial[item.id] = true;
      }
    }
    return initial;
  });
  const [hydratedRevisions, setHydratedRevisions] = React.useState<
    Readonly<Record<string, number>>
  >({});
  const savedVersionsRef = React.useRef<Record<string, number>>({
    ...savedVersions,
  });
  const docsRef = React.useRef(docs);
  const initialDocsRef = React.useRef(docs);
  const dirtyArtifactsRef = React.useRef(new Set<string>());
  const persistQueueRef = React.useRef<Record<string, Promise<unknown>>>({});
  React.useEffect(() => {
    docsRef.current = docs;
  }, [docs]);
  const [preview, setPreview] = React.useState<VersionPreview | null>(null);
  const [designOpen, setDesignOpen] = React.useState(false);
  const [designSteps, setDesignSteps] = React.useState<readonly DesignStep[]>(
    []
  );
  const [shareOpen, setShareOpen] = React.useState(false);
  const [activeShare, setActiveShare] =
    React.useState<AgentWorkspaceShare | null>(null);
  const [shareBusy, setShareBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  React.useEffect(() => {
    if (!extraMoreTarget) return undefined;
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('button')) {
        setMoreOpen(false);
      }
    };
    extraMoreTarget.addEventListener('click', onClick);
    return () => extraMoreTarget.removeEventListener('click', onClick);
  }, [extraMoreTarget]);
  const editorPlugins = React.useMemo(
    () => [
      ...ARTIFACT_PLUGINS,
      ...(extraPlugins ?? []),
      ...(extraPluginsForArtifact?.(activeId) ?? []),
    ],
    [activeId, extraPlugins, extraPluginsForArtifact]
  );
  const diffPlugins = React.useMemo(
    () => [
      ...DIFF_PLUGINS,
      ...(extraPlugins ?? []),
      ...(extraPluginsForArtifact?.(activeId) ?? []).filter(
        (plugin) => !isLiveSyncPlugin(plugin)
      ),
    ],
    [activeId, extraPlugins, extraPluginsForArtifact]
  );
  const turnRef = React.useRef<TurnHandle | null>(null);
  const seqRef = React.useRef(0);
  const composerRef = React.useRef<HTMLDivElement>(null);
  const importInputRef = React.useRef<HTMLInputElement>(null);
  const loadArtifact = persist?.loadArtifact;
  const resolveShare = persistence?.onShareResolve;

  const rememberSaved =
    (artifactId: string, options?: Readonly<{ allowDowngrade?: boolean }>) =>
    (saved: AgentWorkspaceSaved | null) => {
      if (!saved) return;
      const previous = savedVersionsRef.current[artifactId];
      if (
        !options?.allowDowngrade &&
        previous !== undefined &&
        saved.version < previous
      ) {
        return;
      }
      savedVersionsRef.current[artifactId] = saved.version;
      setSavedVersions((prev) =>
        prev[artifactId] === saved.version
          ? prev
          : { ...prev, [artifactId]: saved.version }
      );
      setVersionConfirmed((prev) =>
        prev[artifactId] ? prev : { ...prev, [artifactId]: true }
      );
      writeCachedWorkspaceVersion(persist?.cacheScope, artifactId, {
        checkpoints: saved.checkpoints,
        version: saved.version,
      });
    };

  const enqueuePersist = (
    artifactId: string,
    task: (expectedVersion: number) => Promise<AgentWorkspaceSaved | null>,
    options?: Readonly<{ allowDowngrade?: boolean }>
  ) => {
    const previous = persistQueueRef.current[artifactId] ?? Promise.resolve();
    const next = previous
      .catch(() => null)
      .then(() => task(savedVersionsRef.current[artifactId] ?? 0))
      .then((saved) => {
        rememberSaved(artifactId, options)(saved);
        return saved;
      });
    persistQueueRef.current[artifactId] = next;
    return next;
  };

  const stopTurn = (reason: ArtifactTurnStopReason) => {
    const { current } = turnRef;

    if (!current) return;
    current.reason = reason;
    current.controller.abort();
    turnRef.current = null;
  };

  React.useEffect(() => {
    const workspace = workspaceRef.current;

    if (!workspace) return undefined;
    return installWorkspacePaneFocusRecovery(workspace);
  }, []);

  React.useEffect(
    () => () => {
      const { current } = turnRef;

      if (!current) return;
      current.reason = 'switched';
      current.controller.abort();
    },
    []
  );

  React.useEffect(() => {
    if (!loadArtifact || !activeId) return undefined;
    let cancelled = false;
    const markConfirmed = () =>
      setVersionConfirmed((prev) =>
        prev[activeId] ? prev : { ...prev, [activeId]: true }
      );

    void loadArtifact(activeId)
      .then((saved) => {
        if (cancelled) return;
        if (!saved) {
          markConfirmed();
          return;
        }
        const previous = savedVersionsRef.current[activeId];
        const staleVersion = previous !== undefined && saved.version < previous;
        if (!staleVersion) {
          savedVersionsRef.current[activeId] = saved.version;
          setSavedVersions((prev) =>
            prev[activeId] === saved.version
              ? prev
              : { ...prev, [activeId]: saved.version }
          );
          writeCachedWorkspaceVersion(persist?.cacheScope, activeId, {
            checkpoints: saved.checkpoints,
            version: saved.version,
          });
          const savedCheckpoints = saved.checkpoints;
          if (savedCheckpoints && savedCheckpoints.length > 0) {
            const nextSnapshots: Record<string, EditorDocumentValue> = {};
            for (const entry of savedCheckpoints) {
              const parsed = parseCheckpointDocument(entry.documentJson);
              if (parsed) nextSnapshots[entry.id] = parsed;
            }
            setHistory((prev) => ({
              checkpoints: [
                ...prev.checkpoints.filter(
                  (item) => item.artifactId !== activeId
                ),
                ...savedCheckpoints,
              ],
              snapshots: { ...prev.snapshots, ...nextSnapshots },
            }));
          } else if (saved.version > 0) {
            setHistory((prev) => {
              const latest = prev.checkpoints.findLast(
                (item) => item.artifactId === activeId
              );
              if (!latest || latest.version === saved.version) return prev;
              return {
                ...prev,
                checkpoints: prev.checkpoints.map((item) =>
                  item.id === latest.id
                    ? { ...item, version: saved.version }
                    : item
                ),
              };
            });
          }
        }
        markConfirmed();
        if (
          saved.document &&
          !isBlankWorkspaceDocument(saved.document) &&
          !dirtyArtifactsRef.current.has(activeId)
        ) {
          const currentDoc = docsRef.current[activeId];
          const initialDoc = initialDocsRef.current[activeId];
          const currentCanon = currentDoc
            ? canonicalizeWorkspaceJson(currentDoc)
            : '';
          const initialCanon = initialDoc
            ? canonicalizeWorkspaceJson(initialDoc)
            : '';
          const savedCanon = canonicalizeWorkspaceJson(saved.document);
          const unchangedFromStarter =
            isBlankWorkspaceDocument(currentDoc) ||
            currentCanon === initialCanon;
          if (unchangedFromStarter && savedCanon !== currentCanon) {
            const hydratedDoc = structuredClone(saved.document);
            setDocs((prev) => ({ ...prev, [activeId]: hydratedDoc }));
            setBaselines((prev) => ({ ...prev, [activeId]: hydratedDoc }));
            setHydratedRevisions((prev) => ({
              ...prev,
              [activeId]: (prev[activeId] ?? 0) + 1,
            }));
          }
        }
      })
      .catch(() => {
        if (!cancelled) markConfirmed();
      });

    return () => {
      cancelled = true;
    };
  }, [activeId, loadArtifact, persist?.cacheScope]);

  React.useEffect(() => {
    if (!resolveShare) return undefined;
    const token = new URLSearchParams(window.location.search).get('share');

    if (!token) return undefined;
    let cancelled = false;

    void resolveShare(token).then((resolved) => {
      if (cancelled) return;
      if (!resolved) {
        setNotice(
          'That share link is invalid, expired, or belongs to another workspace.'
        );
        return;
      }

      const id = `shared-${resolved.shareId.slice(0, 8)}`;

      setForks((prev) =>
        prev.some((item) => item.id === id)
          ? prev
          : [
              ...prev,
              {
                document: resolved.document,
                id,
                kind: resolved.kind,
                title: `${resolved.title} (Shared)`,
                updatedAt: timestamp(),
                version: 1,
              },
            ]
      );
      setDocs((prev) => ({ ...prev, [id]: resolved.document }));
      setBaselines((prev) => ({ ...prev, [id]: resolved.document }));
      setActiveId(id);
      setActiveExtraTabId(null);
      setNotice(`Loaded shared snapshot “${resolved.title}”.`);
    });

    return () => {
      cancelled = true;
    };
  }, [resolveShare]);

  const allArtifacts = React.useMemo(
    () => (forks.length > 0 ? [...artifacts, ...forks] : artifacts),
    [artifacts, forks]
  );
  const targetLabels = React.useMemo(() => {
    const merged: Record<string, string> = {};

    for (const item of allArtifacts) {
      Object.assign(
        merged,
        buildArtifactTargetLabelMap(docs[item.id] ?? item.document, {
          artifactTitle: item.title,
        })
      );
    }

    return merged;
  }, [allArtifacts, docs]);
  const active =
    allArtifacts.find((item) => item.id === activeId) ?? allArtifacts[0];
  const changePaneMode = (next: 'diff' | 'edit') => {
    if (next === paneMode) return;
    const scroller =
      paneMode === 'edit'
        ? artifactPaneRef.current?.querySelector<HTMLElement>(
            ':scope > [data-slot="editor-container"]'
          )
        : artifactPaneRef.current?.querySelector<HTMLElement>(
            '[data-slot="document-diff-body"]'
          );
    const scrollTop =
      scroller?.scrollTop ?? paneScrollTopRef.current[active.id] ?? 0;

    paneScrollTopRef.current[active.id] = scrollTop;
    if (next === 'diff') {
      setDiffInitialScrollTop(scrollTop);
    }
    setPaneMode(next);
  };

  React.useLayoutEffect(() => {
    if (paneMode !== 'edit') return;
    const saved = paneScrollTopRef.current[active.id];

    if (saved === undefined) return;
    const container = artifactPaneRef.current?.querySelector<HTMLElement>(
      ':scope > [data-slot="editor-container"]'
    );

    if (container) {
      container.scrollTop = saved;
    }
  }, [active.id, paneMode]);

  if (!active) return null;

  const fallbackTargetLabel = active.title
    ? `${active.title} paragraph`
    : 'target paragraph';

  const activeExtraTab =
    extraTabs?.find((item) => item.id === activeExtraTabId) ?? null;
  const tier = resolvePermissionTier(requestedTier, cap).effective;
  const streaming = messages.some((item) => item.turn?.status === 'streaming');
  const titles = Object.fromEntries(
    allArtifacts.map((item) => [item.id, item.title])
  );
  const activeCheckpoints = history.checkpoints.filter(
    (item) => item.artifactId === active.id
  );
  const liveCheckpoint = activeCheckpoints.at(-1);
  const liveDoc = docs[active.id] ?? active.document;
  const designRecord = readArtifactDesignRecord(liveDoc, FRAME_ID);
  const designDiffs = diffArtifactDesignRecords(
    readArtifactDesignState(
      liveCheckpoint ? history.snapshots[liveCheckpoint.id] : undefined
    ),
    readArtifactDesignState(liveDoc)
  );
  const activePreview =
    preview?.artifactId === active.id && history.snapshots[preview.checkpointId]
      ? preview
      : null;
  const openComments = comments.filter(
    (item) => item.artifactId === active.id && !item.resolved
  );
  const savedVersion = savedVersions[active.id];
  const canSend =
    (renderComposerInput ? canSubmit : composer.prompt.trim().length > 0) ||
    composer.comments.length > 0;

  const nextId = (prefix: string) => {
    seqRef.current += 1;

    return `${prefix}-${seqRef.current}`;
  };

  const nextTurnIndex = (artifactId: string) =>
    Math.max(
      0,
      ...history.checkpoints
        .filter((item) => item.artifactId === artifactId)
        .map((item) => item.turnIndex)
    ) + 1;

  const focusComposer = () =>
    composerRef.current
      ?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
      ?.focus();

  const patchTurn = (
    messageId: string,
    patch: Partial<AgentWorkspaceTurn>,
    text?: string
  ) =>
    setMessages((list) =>
      list.map((item) =>
        item.id === messageId && item.turn
          ? {
              ...item,
              text: text ?? item.text,
              turn: { ...item.turn, ...patch },
            }
          : item
      )
    );

  const attachCheckpoint = (messageId: string, checkpointId: string) =>
    setMessages((list) =>
      list.map((item) =>
        item.id === messageId ? { ...item, checkpointId } : item
      )
    );

  const recordCheckpoint = (
    editor: Editor,
    artifact: AgentWorkspaceArtifact,
    options: Readonly<{
      label: string;
      targetCheckpointId?: string;
      tier: AgentPermissionTier;
      turnIndex: number;
    }>
  ) => {
    const document = structuredClone(editor.read.value());
    const id = nextId(`${artifact.id}:checkpoint`);
    const createdAt = timestamp();

    setHistory((prev) => {
      const parent = prev.checkpoints.findLast(
        (item) => item.artifactId === artifact.id
      );

      return {
        checkpoints: appendArtifactCheckpoint(prev.checkpoints, {
          artifactId: artifact.id,
          authorId: userId,
          createdAt,
          documentJson: canonicalizeWorkspaceJson(document),
          id,
          label: options.label,
          parentCheckpointId: parent?.id,
          permissionTier: options.tier,
          targetCheckpointId: options.targetCheckpointId,
          turnIndex: options.turnIndex,
          version: (parent?.version ?? artifact.version) + 1,
        }),
        snapshots: { ...prev.snapshots, [id]: document },
      };
    });

    // A rewind saves through `onRewind`, so only turns save a checkpoint.
    if (!options.targetCheckpointId && persist?.onCheckpoint) {
      const saveCheckpoint = persist.onCheckpoint;
      void enqueuePersist(artifact.id, (expectedVersion) =>
        saveCheckpoint({
          artifact,
          document,
          expectedVersion,
          label: options.label,
          mutationId: `checkpoint-${id}-${createdAt}`,
          tier: options.tier,
        })
      );
    }

    return id;
  };

  const activateArtifact = (artifactId: string) => {
    stopTurn('switched');
    setActiveId(artifactId);
    setPreview(null);
    setDesignSteps([]);
    setActiveShare(null);
    setNotice(null);
    onActiveArtifactChange?.(artifactId);
  };

  const selectArtifact = (artifactId: string) => {
    setActiveExtraTabId(null);
    if (artifactId !== active.id) activateArtifact(artifactId);
  };

  const selectExtraTab = (tabId: string) => {
    stopTurn('switched');
    setActiveExtraTabId(tabId);
    setPreview(null);
    setNotice(null);
  };

  const selectTab = (tabId: string) => {
    if (extraTabs?.some((item) => item.id === tabId)) {
      selectExtraTab(tabId);
    } else if (allArtifacts.some((item) => item.id === tabId)) {
      selectArtifact(tabId);
    }
  };

  const appendPrompt = (text: string) => {
    const addition = text.trim();

    if (!addition) return;
    setComposer((prev) => {
      const current = prev.prompt.trimEnd();

      return {
        ...prev,
        prompt: current ? `${current} ${addition}` : addition,
      };
    });
    focusComposer();
  };

  const previewVersion = (checkpointId: string) => {
    const checkpoint = history.checkpoints.find(
      (item) => item.id === checkpointId
    );

    if (!checkpoint) return;
    setActiveExtraTabId(null);

    // Compare mode keeps the previewed side and picks the other side.
    if (
      activePreview?.compare &&
      checkpoint.artifactId === activePreview.artifactId
    ) {
      setPreview({
        ...activePreview,
        againstId: checkpointId === liveCheckpoint?.id ? null : checkpointId,
      });
      return;
    }
    if (checkpoint.artifactId !== active.id) {
      selectArtifact(checkpoint.artifactId);
    }
    setLayout('split');
    setPreview(
      checkpointId ===
        history.checkpoints.findLast(
          (item) => item.artifactId === checkpoint.artifactId
        )?.id
        ? null
        : {
            againstId: null,
            artifactId: checkpoint.artifactId,
            checkpointId,
            compare: false,
          }
    );
  };

  const toggleCompare = () => {
    if (!activePreview) return;
    setPreview({
      ...activePreview,
      againstId: null,
      compare: !activePreview.compare,
    });
  };

  const toggleBookmark = (checkpointId: string) => {
    const checkpoint = history.checkpoints.find(
      (item) => item.id === checkpointId
    );

    setHistory((prev) => ({
      ...prev,
      checkpoints: toggleCheckpointBookmark(prev.checkpoints, checkpointId),
    }));
    if (!checkpoint || !persist?.onBookmark) return;
    void persist
      .onBookmark({
        artifactId: checkpoint.artifactId,
        bookmarked: !checkpoint.bookmarked,
        checkpointId,
        expectedVersion: savedVersions[checkpoint.artifactId] ?? 0,
        mutationId: `bookmark-${checkpointId}-${timestamp()}`,
      })
      .then(rememberSaved(checkpoint.artifactId));
  };

  const updateDesign = (editor: Editor, patch: ArtifactDesignTokenValues) => {
    if (!applyArtifactDesignRecordUpdate(editor, FRAME_ID, patch)) return;

    const step = editor.read.history().undos.at(-1);

    if (step) setDesignSteps((prev) => [...prev, step]);
  };

  const undoDesign = (editor: Editor) => {
    if (editor.read.history().undos.at(-1) !== designSteps.at(-1)) return;
    editor.api.history.undo();
    setDesignSteps((prev) => prev.slice(0, -1));
  };

  const shareId = `share-${active.id}-v${liveCheckpoint?.version ?? active.version}`;

  const copyShareLink = async () => {
    setShareBusy(true);
    setNotice(null);

    try {
      let url = `${window.location.origin}${window.location.pathname}#${shareId}`;

      if (persist?.onShareCreate) {
        // A durable share points at a saved version, so save one first.
        if (!savedVersion && persist.onCheckpoint) {
          rememberSaved(active.id)(
            await persist.onCheckpoint({
              artifact: active,
              document: liveDoc,
              expectedVersion: 0,
              label: liveCheckpoint?.label ?? 'Current snapshot',
              mutationId: `share-seed-${active.id}-${timestamp()}`,
              tier,
            })
          );
        }

        const created = await persist.onShareCreate({ artifactId: active.id });

        if (!created) {
          setNotice('Could not create a share link.');
          return;
        }
        setActiveShare(created);
        url = `${window.location.origin}${window.location.pathname}?share=${encodeURIComponent(created.token)}`;
      }

      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        setNotice(
          persist?.onShareCreate
            ? `Share link ready: ${url}`
            : 'Copy failed. Your browser blocked clipboard access.'
        );
      }
    } finally {
      setShareBusy(false);
    }
  };

  const revokeShare = async () => {
    if (!activeShare || !persist?.onShareRevoke) return;
    setShareBusy(true);

    try {
      if (await persist.onShareRevoke(activeShare)) {
        setActiveShare(null);
        setNotice('Revoked the share link.');
      }
    } finally {
      setShareBusy(false);
    }
  };

  const remix = async () => {
    const document = projectArtifactShareSnapshot(liveDoc);
    const newArtifactId = nextId(`${active.id}-remix`);
    const remixTitle = `${active.title} remix`;

    if (activeShare && persist?.onShareFork) {
      void persist
        .onShareFork({
          mutationId: `fork-${newArtifactId}-${timestamp()}`,
          newArtifactId,
          share: activeShare,
          title: remixTitle,
        })
        .then(rememberSaved(newArtifactId));
    }

    const snapshotSha256 = await sha256Hex(canonicalizeWorkspaceJson(document));
    const fork = buildLocalArtifactFork({
      document,
      forkedAt: timestamp(),
      forkedBy: userId,
      kind: active.kind,
      language: active.language,
      newArtifactId,
      shareId: activeShare?.shareId ?? shareId,
      snapshotSha256,
      title: remixTitle,
    });
    const { id } = fork.artifact;

    setForks((prev) => [...prev, { ...fork.artifact, document }]);
    setDocs((prev) => ({ ...prev, [id]: document }));
    setBaselines((prev) => ({ ...prev, [id]: document }));
    setHistory((prev) => ({
      checkpoints: appendArtifactCheckpoint(prev.checkpoints, fork.checkpoint),
      snapshots: { ...prev.snapshots, [fork.checkpoint.id]: document },
    }));
    setShareOpen(false);
    setActiveExtraTabId(null);
    activateArtifact(id);
  };

  const requestTier = (next: AgentPermissionTier) => {
    const resolution = resolvePermissionTier(next, cap);

    if (resolution.escalated) {
      setNotice(
        `Workspace policy caps agents at ${TIER_LABEL[resolution.cap]}.`
      );
      return;
    }
    setRequestedTier(resolution.effective);
    setNotice(null);
    onTierChange?.(resolution.effective);
  };

  const attachComment = (comment: ArtifactReviewComment) => {
    setComposer((prev) => ({
      ...prev,
      comments: [
        comment,
        ...prev.comments.filter((item) => item.blockId !== comment.blockId),
      ],
    }));
    setNotice(null);
    focusComposer();
  };

  const commentOnCaret = (editor: Editor) => {
    const selection = editor.read.selection();
    const docValue = editor.read.value();
    const target = selection
      ? targetAtPath(docValue, selection.anchor.path)
      : null;

    if (!target) {
      setNotice('Click into a block, then comment on it.');
      return;
    }
    const targetLabel =
      describeDocumentTarget(docValue, target.id, {
        artifactTitle: active.title,
      }) ?? undefined;
    attachComment({
      artifactId: active.id,
      authorId: userId,
      blockId: target.id,
      body: '',
      createdAt: timestamp(),
      id: nextId('comment'),
      lineEnd: target.line,
      lineStart: target.line,
      quote: target.text,
      ...(targetLabel ? { targetLabel } : {}),
    });
  };

  const submitTurn = async (
    editor: Editor,
    promptOverride?: string,
    commentsOverride?: readonly ArtifactReviewComment[]
  ) => {
    const prompt = (promptOverride ?? composer.prompt).trim();
    const attached = (commentsOverride ?? composer.comments).filter(
      (item) => item.artifactId === active.id
    );

    if (!prompt && attached.length === 0) return;

    const target = selectArtifactTarget(
      listTargets(editor.read.value()),
      attached[0]?.blockId
    );

    if (!target) {
      setNotice('Quote a block so the agent knows what to rewrite.');
      return;
    }

    stopTurn('replaced');
    const turn: TurnHandle = {
      controller: new AbortController(),
      reason: null,
    };
    turnRef.current = turn;

    const artifact = active;
    const turnTier = tier;
    const baseline = structuredClone(editor.read.value());
    const superseded = messages.flatMap((item) =>
      item.turn?.artifactId === artifact.id && item.turn.blockId === target.id
        ? (editor.plugin(AuthoredPlugin).read.change(item.turn.changeId) ?? [])
        : []
    );

    if (superseded.length > 0) {
      createEditorView(editor, { authorId: agentId }).update((tx) => {
        tx.history.skip();
        tx.plugin(AuthoredPlugin).withdraw(superseded);
      });
    }

    const currentDoc = editor.read.value();
    const before =
      listTargets(currentDoc).find((item) => item.id === target.id)?.text ??
      target.text;
    const turnIndex = nextTurnIndex(artifact.id);
    const humanTargetLabel =
      describeDocumentTarget(currentDoc, target.id, {
        artifactTitle: artifact.title,
      }) ?? undefined;
    const sent = attached.map((item) => ({
      ...item,
      body: item.body || prompt || 'Rewrite this block.',
      ...(item.targetLabel || humanTargetLabel
        ? { targetLabel: item.targetLabel ?? humanTargetLabel }
        : {}),
    }));
    const chips = sent.map((item) => formatReviewCommentChip(item));
    const changeId = nextId(`agent-${artifact.id}`);
    const userMessageId = nextId('message');
    const messageId = nextId('message');
    const label = humanTargetLabel
      ? `the ${humanTargetLabel}`
      : describeTarget(target, { style: 'quote' });

    setMessages((list) => [
      ...(list.length > 0 ? list : initialMessages),
      { comments: attached, id: userMessageId, role: 'user', text: prompt },
      {
        id: messageId,
        role: 'agent',
        text: `Rewriting ${label} in ${artifact.title}…`,
        turn: {
          artifactId: artifact.id,
          blockId: target.id,
          changeId,
          status: 'streaming',
          tier: turnTier,
          totalWords: 0,
          words: 0,
        },
      },
    ]);
    // A resent or starter prompt leaves the draft the user is typing alone.
    setComposer((prev) => ({
      comments: commentsOverride ? prev.comments : [],
      prompt: promptOverride === undefined ? '' : prev.prompt,
    }));
    setComments((list) =>
      list.map((item) =>
        attached.some((sentItem) => sentItem.id === item.id)
          ? { ...item, resolved: true }
          : item
      )
    );
    setBaselines((prev) => ({ ...prev, [artifact.id]: baseline }));
    setNotice(null);
    setActiveExtraTabId(null);

    const cleanReason = formatPromptTitle(prompt) || 'Rewrite';
    const reason = truncate(`Turn ${turnIndex}: ${cleanReason}`, 80);
    let fingerprint = canonicalizeWorkspaceJson(editor.read.value());
    let editedDocument = false;

    const apply = (
      spans: readonly WordDiffSpan[],
      words: number,
      totalWords: number
    ) => {
      if (turn.controller.signal.aborted) return false;
      const hasChange = spans.some((span) => span.kind !== 'equal');
      if (!hasChange && !editedDocument) return true;
      if (hasChange) editedDocument = true;
      if (canonicalizeWorkspaceJson(editor.read.value()) !== fingerprint) {
        stopTurn('edited');
        return false;
      }
      writeProposal(editor, {
        agentId,
        blockId: target.id,
        changeId,
        reason,
        spans,
      });
      fingerprint = canonicalizeWorkspaceJson(editor.read.value());
      patchTurn(messageId, { totalWords, words });

      return true;
    };

    let reply = '';
    let failure: string | undefined;

    try {
      const output = onSubmitTurn({
        artifact,
        before,
        blockId: target.id,
        chips,
        prompt,
        signal: turn.controller.signal,
        ...(humanTargetLabel ? { targetLabel: humanTargetLabel } : {}),
        text: [...chips.map((chip) => chip.safeText), prompt]
          .filter(Boolean)
          .join('\n'),
        tier: turnTier,
        turnIndex,
      });

      if (isAsyncIterable(output)) {
        let text = '';

        for await (const chunk of output) {
          if (chunk.type === 'reply') {
            reply += chunk.text;
            continue;
          }
          text = chunk.type === 'delta' ? text + chunk.text : chunk.text;

          const words = countArtifactWords(text);

          if (!apply(diffWords(before, text), words, words)) break;
        }
      } else {
        const result = await output;
        const { totalWords } = computeStreamedWordDiff(
          before,
          result.rewrite,
          0
        );

        reply = result.reply ?? '';
        if (totalWords === 0) apply(diffWords(before, result.rewrite), 0, 0);

        for (let words = 1; words <= totalWords; words += 1) {
          await wait(streamIntervalMs, turn.controller.signal);

          const step = computeStreamedWordDiff(before, result.rewrite, words);

          if (!apply(step.spans, step.visibleWordCount, step.totalWords)) break;
        }
      }
    } catch (error) {
      // A stop aborts the handler, so only an unrequested throw is a failure.
      if (!turn.reason) {
        turn.reason = 'failed';
        failure = error instanceof Error && error.message ? error.message : '';
      }
    }

    if (turnRef.current === turn) turnRef.current = null;

    const stopped = turn.reason;

    if (stopped === 'failed') {
      // A failed turn leaves no partial proposal and no version behind.
      writeProposal(editor, {
        agentId,
        blockId: target.id,
        changeId,
        spans: [],
      });
      patchTurn(
        messageId,
        { error: failure || undefined, status: 'failed' },
        failure || reply || formatArtifactTurnStopMessage('failed')
      );
      return;
    }

    if (stopped) {
      patchTurn(
        messageId,
        { status: 'stopped' },
        formatArtifactTurnStopMessage(stopped)
      );
      if (stopped === 'edited' || stopped === 'stopped') {
        attachCheckpoint(
          messageId,
          recordCheckpoint(editor, artifact, {
            label: `Turn ${turnIndex} · stopped`,
            tier: turnTier,
            turnIndex,
          })
        );
      }
      return;
    }

    if (!editedDocument) {
      setMessages((list) =>
        list.map((item) =>
          item.id === messageId
            ? { id: item.id, role: item.role, text: reply || item.text }
            : item
        )
      );
      return;
    }

    let status: ArtifactTurnStatus = resolveArtifactTurnFinalStatus(turnTier);

    if (turnTier === 'auto' && !decideChange(editor, changeId, 'accept')) {
      status = 'review';
    }
    patchTurn(
      messageId,
      { status },
      reply || `Rewrote ${label} in ${artifact.title}.`
    );
    attachCheckpoint(
      messageId,
      recordCheckpoint(editor, artifact, {
        label: `Turn ${turnIndex}`,
        tier: turnTier,
        turnIndex,
      })
    );
  };

  const decideTurn = (
    editor: Editor,
    message: AgentWorkspaceMessage,
    action: 'accept' | 'reject'
  ) => {
    if (!message.turn) return;

    if (decideChange(editor, message.turn.changeId, action)) {
      const targetArtifact =
        allArtifacts.find((item) => item.id === message.turn?.artifactId) ??
        active;
      dirtyArtifactsRef.current.add(targetArtifact.id);
      const nextDoc = structuredClone(editor.read.value());
      setDocs((prev) => ({ ...prev, [targetArtifact.id]: nextDoc }));
      patchTurn(message.id, {
        status: action === 'accept' ? 'approved' : 'rejected',
      });
      attachCheckpoint(
        message.id,
        recordCheckpoint(editor, targetArtifact, {
          label: action === 'accept' ? 'Approved edit' : 'Rejected edit',
          tier,
          turnIndex: nextTurnIndex(targetArtifact.id),
        })
      );
      return;
    }
    patchTurn(message.id, { status: 'review' });
    setNotice('That turn was already reviewed in the artifact.');
  };

  const retryTurn = (editor: Editor, message: AgentWorkspaceMessage) => {
    if (message.turn?.status !== 'failed') return undefined;

    const index = messages.findIndex((item) => item.id === message.id);
    const sent = index > 0 ? messages[index - 1] : undefined;

    if (sent?.role !== 'user') return undefined;
    if (!sent.text.trim() && !sent.comments?.length) return undefined;

    return () => void submitTurn(editor, sent.text, sent.comments ?? []);
  };

  const rewind = (editor: Editor, checkpointId: string) => {
    const found = resolveRewindCheckpoint(activeCheckpoints, checkpointId);
    const snapshot = found ? history.snapshots[found.checkpoint.id] : undefined;

    if (!found || !snapshot) return;

    stopTurn('rewound');
    setPreview(null);
    setDesignSteps([]);
    editor.update((tx) => {
      tx.history.newBatch();
      tx.value.replace(structuredClone(snapshot));
    });

    const turnIndex = nextTurnIndex(active.id);

    setBaselines((prev) => ({ ...prev, [active.id]: snapshot }));
    recordCheckpoint(editor, active, {
      label: `Turn ${turnIndex} · rewind to ${found.checkpoint.label}`,
      targetCheckpointId: found.checkpoint.id,
      tier,
      turnIndex,
    });
    if (persist?.onRewind) {
      const saveRewind = persist.onRewind;
      void enqueuePersist(
        active.id,
        (expectedVersion) =>
          saveRewind({
            artifactId: active.id,
            expectedVersion,
            mutationId: `rewind-${checkpointId}-${timestamp()}`,
            targetCheckpointId: found.checkpoint.id,
          }),
        { allowDowngrade: true }
      );
    }
    setMessages((list) => [
      ...list.map((message) =>
        message.turn?.artifactId === active.id &&
        (message.turn.status === 'approval' || message.turn.status === 'review')
          ? {
              ...message,
              turn: { ...message.turn, status: 'rewound' as const },
            }
          : message
      ),
      {
        id: nextId('event'),
        role: 'event',
        text: `Rewound ${active.title} to ${found.checkpoint.label}. Other artifacts kept their edits.`,
      },
    ]);
  };

  return (
    <UserDirectoryProvider initialUsers={users}>
      <ArtifactEditorHost
        key={`${active.id}:${hydratedRevisions[active.id] ?? 0}`}
        cacheArtifactId={active.id}
        cacheScope={persist?.cacheScope}
        initialValue={docs[active.id] ?? active.document}
        onValueChange={(value) => {
          const prevDoc = docsRef.current[active.id];
          if (
            prevDoc &&
            canonicalizeWorkspaceJson(value) !==
              canonicalizeWorkspaceJson(prevDoc)
          ) {
            dirtyArtifactsRef.current.add(active.id);
          }
          setDocs((prev) => ({ ...prev, [active.id]: value }));
        }}
        plugins={editorPlugins}
        schema={schema}
        shortcutsEnabled={
          !activeExtraTab && activePreview === null && paneMode === 'edit'
        }
        shortcutsScope={workspaceRef}
        userId={userId}
        wrapEditor={wrapEditor}
      >
        {(editor) => {
          const api: AgentWorkspaceApi = {
            editor,
            selectTab,
            sendPrompt: (prompt) => void submitTurn(editor, prompt),
            stop: () => stopTurn('stopped'),
            streaming,
          };
          const send = () => {
            if (onComposerSubmit) onComposerSubmit(api);
            else void submitTurn(editor);
          };
          const content = (
            <div
              className={cn(
                'transition-[margin,padding,background-color,border-color,border-radius,box-shadow] duration-300',
                getArtifactDesignClasses(designRecord)
              )}
              data-artifact-node={FRAME_ID}
            >
              <ArtifactContent
                className={
                  layout === 'inline'
                    ? 'px-4 py-3 ps-9'
                    : ARTIFACT_CANVAS_PADDING
                }
                title={active.title}
              />
            </div>
          );
          const previewSnapshot = activePreview
            ? history.snapshots[activePreview.checkpointId]
            : undefined;
          const previewCheckpoint = activePreview
            ? activeCheckpoints.find(
                (item) => item.id === activePreview.checkpointId
              )
            : undefined;
          const isDocPane = !activeExtraTab;
          const inlineComments = editor.plugin(CommentsPlugin);
          // Inline comments anchor in the document, so the legacy chip list
          // only shows for hosts that still pass review comments.
          const showReviewComments =
            isDocPane &&
            openComments.length > 0 &&
            (!inlineComments.installed || reviewComments.length > 0);
          const runExport = (format: ArtifactFileFormat) => {
            setMoreOpen(false);
            void exportArtifact(editor, format, {
              plugins: editorPlugins,
              title: active.title,
              users,
            });
          };
          const switcher = (
            <ArtifactSwitcher
              activeExtraTabId={activeExtraTab?.id ?? null}
              activeId={active.id}
              artifacts={allArtifacts}
              extraTabs={extraTabs}
              forkIds={forks.map((item) => item.id)}
              onSelectArtifact={selectArtifact}
              onSelectExtraTab={selectExtraTab}
            />
          );
          const hydratingVersion = Boolean(
            loadArtifact && !versionConfirmed[active.id]
          );
          const versionPicker =
            isDocPane && (activeCheckpoints.length > 0 || hydratingVersion) ? (
              <ArtifactVersionPicker
                artifactKey={active.id}
                className="extend-touch-target h-9 gap-0.5 px-0.5 md:h-7 md:gap-1 md:px-1.5 @[520px]:px-2"
                compareActive={activePreview?.compare ?? false}
                hydrating={hydratingVersion}
                liveId={liveCheckpoint?.id}
                onCompare={activePreview ? toggleCompare : undefined}
                onExitPreview={() => setPreview(null)}
                onRestore={(checkpointId) => rewind(editor, checkpointId)}
                onSelect={previewVersion}
                onToggleBookmark={toggleBookmark}
                previewId={activePreview?.checkpointId ?? null}
                savedLabel={savedVersion ? `Saved v${savedVersion}` : undefined}
                versions={activeCheckpoints}
              />
            ) : null;
          const moreMenu = (
            <>
              <Popover onOpenChange={setMoreOpen} open={moreOpen}>
                <PopoverTrigger asChild>
                  <Button
                    aria-label={
                      showReviewComments
                        ? `More, ${openComments.length} open review comments`
                        : 'More'
                    }
                    className="extend-touch-target relative size-9 md:size-7 md:@[520px]:size-7.5"
                    data-slot="artifact-more-trigger"
                    size="icon-sm"
                    title="More"
                    type="button"
                    variant="ghost"
                  >
                    <MoreHorizontalIcon className="size-4" />
                    {showReviewComments ? (
                      <span
                        className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-amber-500 ring-2 ring-background md:end-1 md:top-1"
                        data-slot="artifact-more-badge"
                      >
                        <span className="sr-only">{openComments.length}</span>
                      </span>
                    ) : null}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-72 gap-0 p-1.5"
                  data-slot="artifact-more-menu"
                >
                  {!isDocPane ? (
                    <div
                      className="empty:hidden"
                      data-slot="artifact-extra-more-actions"
                      ref={setExtraMoreTarget}
                    />
                  ) : null}
                  {isDocPane ? (
                    <button
                      className={MENU_ITEM}
                      data-slot="artifact-comment-caret"
                      disabled={paneMode !== 'edit' || activePreview !== null}
                      onClick={() => {
                        setMoreOpen(false);
                        if (!inlineComments.installed) {
                          commentOnCaret(editor);
                        } else if (!inlineComments.api.begin()) {
                          setNotice('Click into a block, then comment on it.');
                        }
                      }}
                      type="button"
                    >
                      {inlineComments.installed ? (
                        <MessageSquareTextIcon className={MENU_ICON} />
                      ) : (
                        <QuoteIcon className={MENU_ICON} />
                      )}
                      {inlineComments.installed
                        ? 'Add comment'
                        : 'Comment on cursor block'}
                    </button>
                  ) : null}
                  {showReviewComments && !activePreview ? (
                    <div data-slot="agent-review-comments">
                      <p className={MENU_LABEL}>
                        Review comments · {openComments.length}
                      </p>
                      {openComments.map((comment) => (
                        <ReviewCommentButton
                          key={comment.id}
                          comment={comment}
                          onAttach={() => {
                            attachComment(comment);
                            setMoreOpen(false);
                          }}
                        />
                      ))}
                      <div className="my-1 h-px bg-border" />
                    </div>
                  ) : null}
                  {isDocPane && !activePreview ? (
                    <div data-slot="artifact-file-actions">
                      <div className="my-1 h-px bg-border" />
                      <p className={MENU_LABEL}>Export</p>
                      {(
                        [
                          {
                            format: 'markdown',
                            icon: <FileTextIcon className={MENU_ICON} />,
                            label: 'Export Markdown (.md)',
                          },
                          {
                            format: 'html',
                            icon: <FileCodeIcon className={MENU_ICON} />,
                            label: 'Export HTML (.html)',
                          },
                          {
                            format: 'docx',
                            icon: <FileTextIcon className={MENU_ICON} />,
                            label: 'Export Word (.docx)',
                          },
                          {
                            format: 'pdf',
                            icon: <PrinterIcon className={MENU_ICON} />,
                            label: 'Export PDF',
                          },
                        ] as const
                      ).map(({ format, icon, label }) => (
                        <button
                          key={format}
                          className={MENU_ITEM}
                          data-format={format}
                          data-slot="artifact-export"
                          onClick={() => runExport(format)}
                          type="button"
                        >
                          {icon}
                          {label}
                        </button>
                      ))}
                      <div className="my-1 h-px bg-border" />
                      <p className={MENU_LABEL}>Import</p>
                      <button
                        className={MENU_ITEM}
                        data-slot="artifact-import"
                        disabled={streaming}
                        onClick={() => {
                          setMoreOpen(false);
                          importInputRef.current?.click();
                        }}
                        title="Import Markdown, HTML, or Word (.docx)"
                        type="button"
                      >
                        <FileUpIcon className={MENU_ICON} />
                        Import file…
                      </button>
                      <div className="my-1 h-px bg-border" />
                    </div>
                  ) : null}
                  <button
                    className={MENU_ITEM}
                    data-slot="artifact-layout-toggle"
                    onClick={() => {
                      setLayout(layout === 'split' ? 'inline' : 'split');
                      setMoreOpen(false);
                    }}
                    type="button"
                  >
                    {layout === 'split' ? (
                      <MessageSquareTextIcon className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <Columns2Icon className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    {layout === 'split'
                      ? 'Switch to inline view'
                      : 'Switch to split view'}
                  </button>
                  {renderSlot(moreActions, api)}
                </PopoverContent>
              </Popover>
              {/* Outside the popover so closing it before the click keeps the input mounted. */}
              {isDocPane ? (
                <input
                  ref={importInputRef}
                  accept=".md,.markdown,.mdx,.html,.htm,.docx"
                  className="hidden"
                  data-slot="artifact-import-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0];

                    event.target.value = '';
                    if (file) {
                      void importArtifactFile(editor, file, editorPlugins);
                    }
                  }}
                  tabIndex={-1}
                  type="file"
                />
              ) : null}
            </>
          );
          const header = (
            <div
              className="flex h-13 shrink-0 items-center gap-0.5 border-b px-1 md:h-11 md:gap-1 md:px-1.5 @[520px]:gap-2 @[520px]:px-3"
              data-slot="artifact-header"
            >
              <div className="flex min-w-0 flex-1 items-center gap-0.5 md:min-w-[140px] md:gap-1 @[520px]:gap-1.5">
                {switcher}
                {versionPicker}
              </div>
              <div className="ms-auto flex shrink-0 items-center gap-0 md:gap-1">
                {isDocPane && artifactStatus ? (
                  <div
                    className="me-0.5 flex shrink-0 items-center md:me-0"
                    data-slot="artifact-header-status"
                  >
                    {artifactStatus}
                  </div>
                ) : null}
                {layout === 'inline' ? (
                  <Button
                    className={HEADER_BUTTON}
                    onClick={() => setLayout('split')}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Columns2Icon className="size-3.5" />
                    <span className="hidden @[520px]:inline">
                      Open beside chat
                    </span>
                  </Button>
                ) : null}
                {layout === 'split' && !isDocPane ? (
                  <div
                    className="flex shrink-0 items-center gap-1"
                    data-slot="artifact-extra-header-actions"
                    ref={setExtraHeaderTarget}
                  />
                ) : null}
                {layout === 'split' && isDocPane ? (
                  <>
                    <div
                      aria-label="Artifact view"
                      className={SEGMENT_GROUP}
                      role="group"
                    >
                      <button
                        aria-label="Edit"
                        aria-pressed={paneMode === 'edit'}
                        className={SEGMENT}
                        data-state={paneMode === 'edit' ? 'on' : 'off'}
                        onClick={() => changePaneMode('edit')}
                        title="Edit"
                        type="button"
                      >
                        <PencilIcon className="size-4 md:size-3.5" />
                        <span className="hidden @[520px]:inline">Edit</span>
                      </button>
                      <button
                        aria-label="Diff"
                        aria-pressed={paneMode === 'diff'}
                        className={SEGMENT}
                        data-state={paneMode === 'diff' ? 'on' : 'off'}
                        onClick={() => changePaneMode('diff')}
                        title="Diff"
                        type="button"
                      >
                        <GitBranchIcon className="size-4 md:size-3.5" />
                        <span className="hidden @[520px]:inline">Diff</span>
                      </button>
                    </div>
                    <Popover onOpenChange={setDesignOpen} open={designOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          aria-label="Design"
                          aria-pressed={designOpen}
                          className="extend-touch-target size-9 gap-1.5 px-0 text-xs md:size-7 @[700px]:h-9 @[700px]:w-auto @[700px]:px-2 md:@[700px]:h-7.5 md:@[700px]:w-auto md:@[700px]:px-2"
                          data-slot="artifact-design-toggle"
                          data-state={designOpen ? 'on' : 'off'}
                          size="sm"
                          title="Restyle the artifact without a model turn"
                          type="button"
                          variant="ghost"
                        >
                          <PaletteIcon className="size-4 md:size-3.5" />
                          <span className="hidden @[700px]:inline">Design</span>
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
                      >
                        <ArtifactDesignInspector
                          canUndo={
                            designSteps.length > 0 &&
                            editor.read.history().undos.at(-1) ===
                              designSteps.at(-1)
                          }
                          diffs={designDiffs}
                          locked={activePreview !== null}
                          lockedReason="Previewing"
                          onChange={(patch) => updateDesign(editor, patch)}
                          onUndo={() => undoDesign(editor)}
                          target="Artifact frame"
                          value={designRecord ?? {}}
                        />
                      </PopoverContent>
                    </Popover>
                  </>
                ) : null}
                {layout === 'split' ? (
                  <Popover onOpenChange={setShareOpen} open={shareOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        aria-label="Share"
                        className="extend-touch-target size-9 gap-1.5 px-0 text-xs md:size-7 @[600px]:h-9 @[600px]:w-auto @[600px]:px-2 md:@[600px]:h-7.5 md:@[600px]:w-auto md:@[600px]:px-2"
                        data-slot="artifact-share-trigger"
                        size="sm"
                        title="Share"
                        type="button"
                        variant="ghost"
                      >
                        <Share2Icon className="size-4 md:size-3.5" />
                        <span className="hidden @[600px]:inline">Share</span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      className={
                        renderShare
                          ? 'w-[min(26rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0'
                          : 'flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 p-3'
                      }
                      data-slot="artifact-share-popover"
                    >
                      {renderShare ? (
                        shareOpen ? (
                          renderShare({
                            active,
                            activeShare,
                            copied,
                            copyShareLink,
                            liveDoc,
                            managedPolicyCap: cap,
                            open: shareOpen,
                            remix,
                            requestTier,
                            revokeShare,
                            setOpen: setShareOpen,
                            shareBusy,
                            snapshotDocument:
                              projectArtifactShareSnapshot(liveDoc),
                            tier,
                            version: liveCheckpoint?.version ?? active.version,
                          })
                        ) : null
                      ) : (
                        <>
                          <div className="space-y-0.5">
                            <p className="text-sm font-medium">
                              Share a read-only snapshot
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {persist?.onShareCreate
                                ? 'Creates a read-only link. Pending suggestions and review comments stay private.'
                                : 'Pending suggestions, locks and review comments stay private.'}
                            </p>
                          </div>
                          {shareOpen ? (
                            <AgentArtifactWorkspaceStatic
                              artifact={{
                                ...active,
                                document: projectArtifactShareSnapshot(liveDoc),
                                version:
                                  liveCheckpoint?.version ?? active.version,
                              }}
                              className={cn(
                                'max-h-56 overflow-y-auto text-xs',
                                getArtifactDesignClasses(designRecord),
                                'm-0 sm:m-0'
                              )}
                            />
                          ) : null}
                          <div className="flex items-center gap-2">
                            <Button
                              className="h-8 flex-1 gap-1.5 text-xs"
                              data-slot="artifact-share-copy"
                              disabled={shareBusy}
                              onClick={() => void copyShareLink()}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              {copied ? (
                                <CheckIcon className="size-3.5" />
                              ) : (
                                <CopyIcon className="size-3.5" />
                              )}
                              {copied
                                ? 'Copied'
                                : persist?.onShareCreate
                                  ? 'Create & copy link'
                                  : 'Copy link'}
                            </Button>
                            <Button
                              className="h-8 flex-1 gap-1.5 text-xs"
                              data-slot="artifact-remix-trigger"
                              disabled={shareBusy}
                              onClick={() => void remix()}
                              size="sm"
                              type="button"
                            >
                              <GitForkIcon className="size-3.5" />
                              Remix
                            </Button>
                          </div>
                          {activeShare && persist?.onShareRevoke ? (
                            <div
                              className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs"
                              data-slot="artifact-share-active"
                            >
                              <span className="truncate font-mono text-xs text-muted-foreground">
                                {activeShare.shareId}
                              </span>
                              <Button
                                className="h-6 gap-1 px-2 text-xs text-destructive"
                                disabled={shareBusy}
                                onClick={() => void revokeShare()}
                                size="sm"
                                type="button"
                                variant="ghost"
                              >
                                <Trash2Icon className="size-3" />
                                Revoke
                              </Button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </PopoverContent>
                  </Popover>
                ) : null}
                {moreMenu}
              </div>
            </div>
          );
          const tierPicker = (
            <TierPicker cap={cap} onRequest={requestTier} tier={tier} />
          );
          const tools = renderSlot(composerTools, api);
          const sendButton = !streaming ? (
            <Button
              aria-label={submitLabel}
              className="size-7 shrink-0 rounded-full"
              data-slot="agent-composer-submit"
              disabled={!canSend}
              size="icon-sm"
              title={submitLabel}
              type="submit"
            >
              <ArrowUpIcon className="size-4" />
            </Button>
          ) : canSend ? (
            <>
              <Button
                aria-label="Stop response"
                className="size-7 shrink-0 rounded-full"
                data-slot="agent-composer-stop"
                onClick={() => stopTurn('stopped')}
                size="icon-sm"
                title="Stop response"
                type="button"
                variant="outline"
              >
                <SquareIcon className="size-3 fill-current" />
              </Button>
              <Button
                aria-label="Queue follow-up"
                className="size-7 shrink-0 rounded-full"
                data-slot="agent-composer-queue"
                size="icon-sm"
                title="Enter to queue · Cmd+Enter to steer"
                type="submit"
              >
                <ArrowUpIcon className="size-4" />
              </Button>
            </>
          ) : (
            <Button
              aria-label="Stop response"
              className="h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs"
              data-slot="agent-composer-stop"
              onClick={() => stopTurn('stopped')}
              size="sm"
              type="button"
              variant="outline"
            >
              <SquareIcon className="size-3 fill-current" />
              Stop
            </Button>
          );

          const hasStageOverride = layout === 'split' && Boolean(stageOverride);
          const centered =
            layout === 'inline' || resolvedPanelMode === 'fullscreen';
          const visibleMessages =
            messages.length > 0 ? messages : initialMessages;
          const isEmptyThread =
            visibleMessages.length === 0 && !streaming && layout !== 'inline';
          const resolvedContext: AgentWorkspaceActiveContext =
            activeContext ?? {
              kind: 'artifact',
              label: activeExtraTab?.title ?? active.title,
            };
          const resolvedContextIcon =
            resolvedContext.kind === 'page' ? (
              <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : !activeContext && activeExtraTab?.icon ? (
              activeExtraTab.icon
            ) : (
              renderKindIcon(
                active.kind,
                'size-3.5 shrink-0 text-muted-foreground'
              )
            );
          const agentName = users?.[agentId]?.name ?? 'Plate Agent';
          const stagePaneClass = cn(
            'flex min-w-0 flex-1 flex-col',
            resolvedPanelMode === 'floating'
              ? 'min-h-0 w-full'
              : 'min-h-[460px] border-t md:min-h-0 md:border-s md:border-t-0',
            resolvedPanelMode === 'fullscreen' && 'hidden'
          );

          return (
            <div
              ref={workspaceRef}
              aria-label={title}
              className={cn(
                'flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background text-foreground',
                className
              )}
              data-access={permissionTierToAgentAccess(tier)}
              data-layout={layout}
              data-panel-mode={resolvedPanelMode}
              data-slot="agent-artifact-workspace"
              data-stage-override={hasStageOverride || undefined}
              data-state={streaming ? 'streaming' : 'idle'}
              data-tier={tier}
            >
              {layout === 'inline' ? header : null}
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
                <section
                  aria-label="Agent chat"
                  className={cn(
                    'flex min-w-0 flex-col overflow-hidden bg-muted/25',
                    layout === 'split'
                      ? CHAT_PANE_CLASS[resolvedPanelMode]
                      : 'min-h-0 flex-1'
                  )}
                  data-slot="agent-artifact-chat"
                >
                  {layout === 'split' ? (
                    <AgentChatHeader
                      context={resolvedContext}
                      icon={resolvedContextIcon}
                      mode={resolvedPanelMode}
                      onClose={onClosePanel}
                      onModeChange={changePanelMode}
                      showThreadTitle={hasStageOverride}
                      threadTitle={title}
                    />
                  ) : null}
                  <AgentChatMessageList
                    ref={messagesContainerRef}
                    centered={centered}
                    className={
                      layout === 'split' && resolvedPanelMode === 'sidebar'
                        ? 'max-h-72 md:max-h-none'
                        : undefined
                    }
                    contentClassName={isEmptyThread ? 'mt-auto' : undefined}
                    streaming={streaming}
                  >
                    {isEmptyThread ? (
                      <AgentChatEmptyState
                        contextIcon={resolvedContextIcon}
                        contextLabel={resolvedContext.label}
                        disabled={streaming}
                        heading={formatEmptyThreadHeading({
                          active,
                          activeContext,
                          activeExtraTab,
                          agentName,
                        })}
                        hideContextChipOnMobile={
                          resolvedPanelMode === 'sidebar'
                        }
                        hint={EMPTY_THREAD_HINT[tier]}
                        onSelectStarter={(prompt) => {
                          if (!streaming) {
                            void submitTurn(editor, prompt);
                          }
                        }}
                        starterPrompts={resolveEmptyThreadStarterPrompts({
                          active,
                          activeContext,
                          activeExtraTab,
                          starterPrompts,
                        })}
                      />
                    ) : (
                      visibleMessages.map((message) => {
                        const displayMessage =
                          message.role === 'agent'
                            ? {
                                ...message,
                                text: humanizeArtifactBlockIds(
                                  message.text,
                                  targetLabels,
                                  fallbackTargetLabel
                                ),
                              }
                            : message;

                        return (
                          <WorkspaceMessage
                            key={message.id}
                            actions={renderMessageActions?.(displayMessage)}
                            activeArtifactId={active.id}
                            body={renderMessageBody?.(displayMessage)}
                            checkpoint={
                              message.checkpointId
                                ? history.checkpoints.find(
                                    (item) => item.id === message.checkpointId
                                  )
                                : undefined
                            }
                            liveCheckpointId={
                              message.turn
                                ? history.checkpoints.findLast(
                                    (item) =>
                                      item.artifactId ===
                                      message.turn?.artifactId
                                  )?.id
                                : undefined
                            }
                            markdownEditor={markdownEditor}
                            message={displayMessage}
                            onDecide={(action) =>
                              decideTurn(editor, message, action)
                            }
                            onOpen={(artifactId) => selectArtifact(artifactId)}
                            onPreview={previewVersion}
                            onRetry={retryTurn(editor, message)}
                            onToggleBookmark={toggleBookmark}
                            previewId={activePreview?.checkpointId ?? null}
                            titles={titles}
                          />
                        );
                      })
                    )}
                    {renderSlot(chatExtras, api)}
                    {layout === 'inline' ? (
                      <div
                        className="overflow-hidden rounded-xl border bg-background shadow-xs"
                        data-slot="agent-artifact-card"
                      >
                        {activeExtraTab ? (
                          <div
                            className="max-h-80 overflow-y-auto"
                            data-slot="agent-artifact-extra-pane"
                          >
                            {activeExtraTab.render({ appendPrompt })}
                          </div>
                        ) : (
                          <>
                            <SuggestionReviewBar showViewToggle={false} />
                            <div className="max-h-80 overflow-y-auto">
                              {content}
                            </div>
                          </>
                        )}
                      </div>
                    ) : null}
                  </AgentChatMessageList>

                  <form
                    className={cn(
                      'flex shrink-0 flex-col gap-1.5 border-t bg-background p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:p-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
                      centered && 'md:px-[max(0.75rem,calc((100%-48rem)/2))]'
                    )}
                    onSubmit={(event) => {
                      event.preventDefault();
                      send();
                    }}
                  >
                    {notice ? (
                      <p
                        className="px-1 text-xs text-amber-700 dark:text-amber-300"
                        role="status"
                      >
                        {notice}
                      </p>
                    ) : null}
                    {!isEmptyThread &&
                    starterPrompts &&
                    starterPrompts.length > 0 ? (
                      <div
                        className="flex min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none]"
                        data-slot="agent-starter-prompts"
                      >
                        {starterPrompts.map((item) => (
                          <Button
                            key={item.label}
                            className="h-7 shrink-0 rounded-full px-3 text-xs"
                            disabled={streaming}
                            onClick={() => {
                              if (!streaming) {
                                void submitTurn(editor, item.prompt);
                              }
                            }}
                            size="sm"
                            title={item.prompt}
                            type="button"
                            variant="outline"
                          >
                            {item.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    <AgentChatComposerCard
                      ref={composerRef}
                      footerLeft={
                        <>
                          {tools}
                          {tierPicker}
                        </>
                      }
                      footerRight={
                        <>
                          {renderSlot(composerControls, api)}
                          {sendButton}
                        </>
                      }
                      top={
                        <>
                          {renderSlot(composerTop, api)}
                          {composer.comments.length > 0 ? (
                            <div className="flex min-w-0 flex-wrap gap-1.5">
                              {composer.comments.map((comment) => (
                                <CommentChip
                                  key={comment.id}
                                  comment={comment}
                                  onRemove={() =>
                                    setComposer((prev) => ({
                                      ...prev,
                                      comments: prev.comments.filter(
                                        (item) => item.id !== comment.id
                                      ),
                                    }))
                                  }
                                />
                              ))}
                            </div>
                          ) : null}
                        </>
                      }
                    >
                      {renderComposerInput ? (
                        renderComposerInput(api)
                      ) : (
                        <textarea
                          aria-label="Message the agent"
                          className="min-h-12 w-full resize-none bg-transparent px-0.5 py-0.5 text-sm leading-6 outline-none placeholder:text-muted-foreground"
                          onChange={(event) =>
                            setComposer((prev) => ({
                              ...prev,
                              prompt: event.target.value,
                            }))
                          }
                          onKeyDown={(event) => {
                            if (
                              event.key === 'Enter' &&
                              !event.shiftKey &&
                              !isComposingKeyEvent(event)
                            ) {
                              event.preventDefault();
                              if (!streaming) send();
                            }
                          }}
                          placeholder="Ask for a rewrite, or quote a block to steer it"
                          rows={2}
                          value={composer.prompt}
                        />
                      )}
                    </AgentChatComposerCard>
                  </form>
                </section>

                {hasStageOverride ? (
                  <section
                    aria-label={activeContext?.label ?? title}
                    className={cn(stagePaneClass, 'overflow-hidden')}
                    data-slot="agent-workspace-stage-override"
                  >
                    {stageOverride}
                  </section>
                ) : null}

                {layout === 'split' && activeExtraTab ? (
                  <section
                    aria-label={activeExtraTab.title}
                    className={cn(
                      stagePaneClass,
                      '@container',
                      hasStageOverride && 'hidden'
                    )}
                    data-slot="agent-artifact-extra-pane"
                  >
                    {header}
                    <div
                      key={activeExtraTab.id}
                      ref={cancelDetachedPreviewMedia}
                      className="flex min-h-0 flex-1 flex-col"
                    >
                      {activeExtraTab.render({
                        appendPrompt,
                        headerTarget: extraHeaderTarget,
                        moreMenuTarget: extraMoreTarget,
                      })}
                    </div>
                  </section>
                ) : layout === 'split' ? (
                  <section
                    ref={artifactPaneRef}
                    aria-label={active.title}
                    className={cn(
                      stagePaneClass,
                      '@container',
                      hasStageOverride && 'hidden'
                    )}
                    data-slot="agent-artifact-pane"
                    data-state={paneMode}
                  >
                    {header}
                    {activePreview && previewSnapshot && previewCheckpoint ? (
                      <VersionPreviewPane
                        againstLabel={
                          activePreview.againstId
                            ? `v${activeCheckpoints.find((item) => item.id === activePreview.againstId)?.version ?? '?'}`
                            : `v${liveCheckpoint?.version ?? active.version} live`
                        }
                        againstSnapshot={
                          (activePreview.againstId
                            ? history.snapshots[activePreview.againstId]
                            : undefined) ?? liveDoc
                        }
                        artifact={active}
                        checkpoint={previewCheckpoint}
                        compare={activePreview.compare}
                        onExit={() => setPreview(null)}
                        onRestore={() =>
                          rewind(editor, activePreview.checkpointId)
                        }
                        onToggleCompare={toggleCompare}
                        plugins={diffPlugins}
                        snapshot={previewSnapshot}
                      />
                    ) : paneMode === 'edit' ? (
                      <>
                        <SuggestionReviewBar />
                        <EditorContainer className="overflow-x-hidden">
                          {content}
                        </EditorContainer>
                      </>
                    ) : (
                      <div
                        ref={cancelDetachedPreviewMedia}
                        className="flex min-h-0 flex-1 flex-col"
                      >
                        <TurnDiff
                          after={docs[active.id] ?? active.document}
                          before={baselines[active.id] ?? active.document}
                          designClassName={getArtifactDesignClasses(
                            designRecord
                          )}
                          initialScrollTop={diffInitialScrollTop}
                          onBackToEdit={() => changePaneMode('edit')}
                          plugins={diffPlugins}
                        />
                      </div>
                    )}
                  </section>
                ) : null}
              </div>
            </div>
          );
        }}
      </ArtifactEditorHost>
    </UserDirectoryProvider>
  );
}

const PANEL_MODES: ReadonlyArray<
  Readonly<{ icon: React.ReactNode; label: string; mode: AgentPanelMode }>
> = [
  {
    icon: (
      <PanelRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
    ),
    label: 'Sidebar',
    mode: 'sidebar',
  },
  {
    icon: (
      <PictureInPicture2Icon className="size-3.5 shrink-0 text-muted-foreground" />
    ),
    label: 'Floating',
    mode: 'floating',
  },
  {
    icon: <Maximize2Icon className="size-3.5 shrink-0 text-muted-foreground" />,
    label: 'Full screen',
    mode: 'fullscreen',
  },
];

const CHAT_PANE_CLASS: Readonly<Record<AgentPanelMode, string>> = {
  floating:
    'fixed end-2 bottom-2 z-40 h-[min(600px,calc(100dvh-5rem))] w-[min(420px,calc(100vw-1rem))] rounded-2xl border bg-background shadow-xl sm:end-4 sm:bottom-4 sm:w-[min(420px,calc(100vw-2rem))]',
  fullscreen: 'min-h-0 w-full flex-1',
  sidebar: 'md:w-[38%] md:max-w-[440px] md:min-w-[340px] md:shrink-0',
};

function AgentChatEmptyState({
  contextIcon,
  contextLabel,
  disabled,
  heading,
  hideContextChipOnMobile = false,
  hint,
  onSelectStarter,
  starterPrompts,
}: {
  contextIcon: React.ReactNode;
  contextLabel: string;
  disabled: boolean;
  heading: string;
  hideContextChipOnMobile?: boolean;
  hint: string;
  onSelectStarter: (prompt: string) => void;
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
}) {
  return (
    <div
      className="mx-auto flex w-full max-w-sm flex-col items-center gap-3 px-2 py-6 text-center"
      data-slot="agent-empty-thread"
    >
      <PlateAiIcon blink className="size-7 text-foreground" />
      {contextLabel ? (
        <span
          className={cn(
            'inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-xs font-medium text-foreground shadow-2xs',
            hideContextChipOnMobile && 'hidden md:inline-flex'
          )}
          data-slot="agent-empty-context-chip"
          title={contextLabel}
        >
          <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
            {contextIcon}
          </span>
          <span className="truncate">{contextLabel}</span>
        </span>
      ) : null}
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm font-medium tracking-tight text-balance text-foreground">
          {heading}
        </p>
        <p className="max-w-xs text-xs leading-relaxed text-pretty text-muted-foreground">
          {hint}
        </p>
      </div>
      {starterPrompts && starterPrompts.length > 0 ? (
        <div
          className="flex flex-wrap items-center justify-center gap-1.5 pt-1"
          data-slot="agent-starter-prompts"
        >
          {starterPrompts.map((item) => (
            <Button
              key={item.label}
              className="h-8 rounded-full bg-background px-3 text-xs shadow-2xs hover:bg-accent sm:h-7"
              disabled={disabled}
              onClick={() => onSelectStarter(item.prompt)}
              size="sm"
              title={item.prompt}
              type="button"
              variant="outline"
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AgentChatHeader({
  context,
  icon,
  mode,
  onClose,
  onModeChange,
  showThreadTitle = false,
  threadTitle,
}: {
  context: AgentWorkspaceActiveContext;
  icon?: React.ReactNode;
  mode: AgentPanelMode;
  onClose?: () => void;
  onModeChange: (mode: AgentPanelMode) => void;
  showThreadTitle?: boolean;
  threadTitle?: string;
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <header
      className="flex h-11 shrink-0 items-center border-b bg-background/90 px-3"
      data-slot="agent-chat-header"
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center justify-between gap-2',
          mode === 'fullscreen' && 'mx-auto max-w-3xl'
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {showThreadTitle && threadTitle ? (
            <span
              className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground"
              data-slot="agent-chat-thread-title"
              title={threadTitle}
            >
              <MessageSquareTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{threadTitle}</span>
            </span>
          ) : null}
          <span
            className={cn(
              'inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground',
              mode === 'sidebar' && 'md:hidden'
            )}
            data-kind={context.kind ?? 'artifact'}
            data-slot="agent-context-chip"
            title={context.label}
          >
            {icon ? (
              <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
                {icon}
              </span>
            ) : context.kind === 'page' ? (
              <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="max-w-[200px] truncate">{context.label}</span>
          </span>
        </div>
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger asChild>
            <Button
              aria-label="AI panel options"
              className="extend-touch-target ms-auto shrink-0"
              data-slot="agent-chat-menu-trigger"
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <MoreHorizontalIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-44 p-1"
            data-slot="agent-chat-menu"
          >
            <div aria-label="AI panel" role="menu">
              <p className={MENU_LABEL}>Layout</p>
              {PANEL_MODES.map((item) => (
                <button
                  key={item.mode}
                  aria-checked={mode === item.mode}
                  className={MENU_ITEM}
                  data-slot="agent-chat-menu-item"
                  onClick={() => {
                    onModeChange(item.mode);
                    setOpen(false);
                  }}
                  role="menuitemradio"
                  type="button"
                >
                  {item.icon}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {mode === item.mode ? (
                    <CheckIcon className="size-3.5 shrink-0" />
                  ) : null}
                </button>
              ))}
              {onClose ? (
                <>
                  <div aria-hidden className="-mx-1 my-1 h-px bg-border" />
                  <button
                    className={MENU_ITEM}
                    data-slot="agent-chat-menu-close"
                    onClick={() => {
                      setOpen(false);
                      onClose();
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <XIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      Hide AI panel
                    </span>
                  </button>
                </>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}

function ArtifactSwitcher({
  activeExtraTabId,
  activeId,
  artifacts,
  extraTabs,
  forkIds,
  onSelectArtifact,
  onSelectExtraTab,
}: {
  activeExtraTabId: string | null;
  activeId: string;
  artifacts: readonly AgentWorkspaceArtifact[];
  extraTabs?: readonly AgentWorkspaceExtraTab[];
  forkIds: readonly string[];
  onSelectArtifact: (artifactId: string) => void;
  onSelectExtraTab: (tabId: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const activeTab = extraTabs?.find((item) => item.id === activeExtraTabId);
  const activeArtifact = artifacts.find((item) => item.id === activeId);
  const activeTitle = activeTab?.title ?? activeArtifact?.title ?? '';
  const item = (
    key: string,
    icon: React.ReactNode,
    label: string,
    selected: boolean,
    onSelect: () => void,
    remix?: boolean
  ) => (
    <button
      key={key}
      aria-current={selected || undefined}
      className={MENU_ITEM}
      data-remix={remix || undefined}
      data-slot="artifact-switcher-item"
      data-state={selected ? 'on' : 'off'}
      onClick={() => {
        onSelect();
        setOpen(false);
      }}
      type="button"
    >
      <span className="grid size-4 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
    </button>
  );

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Switch artifact: ${activeTitle}`}
          className="extend-touch-target h-9 max-w-[260px] min-w-0 shrink justify-start gap-1 px-0.5 text-xs font-medium md:h-7.5 md:min-w-[min(140px,100%)] md:gap-1.5 md:px-1.5 @[520px]:px-2"
          data-slot="artifact-switcher"
          size="sm"
          title={activeTitle}
          type="button"
          variant="ghost"
        >
          <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground md:size-4 [&_svg]:size-3.5">
            {activeTab
              ? activeTab.icon
              : activeArtifact
                ? renderKindIcon(activeArtifact.kind, 'size-3.5')
                : null}
          </span>
          <span className="min-w-0 truncate">{activeTitle}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(28rem,70dvh)] w-64 gap-0 overflow-y-auto p-1.5"
        data-slot="artifact-switcher-content"
      >
        {(() => {
          const artifactExtraTabs =
            extraTabs?.filter((tab) => tab.group === 'artifact') ?? [];
          const modalityExtraTabs =
            extraTabs?.filter((tab) => tab.group !== 'artifact') ?? [];

          return (
            <>
              <p className={MENU_LABEL}>Artifacts</p>
              {artifacts.map((artifact) =>
                item(
                  artifact.id,
                  renderKindIcon(artifact.kind, 'size-3.5'),
                  artifact.title,
                  !activeTab && artifact.id === activeId,
                  () => onSelectArtifact(artifact.id),
                  forkIds.includes(artifact.id)
                )
              )}
              {artifactExtraTabs.map((tab) =>
                item(
                  tab.id,
                  tab.icon,
                  tab.title,
                  tab.id === activeTab?.id,
                  () => onSelectExtraTab(tab.id)
                )
              )}
              {modalityExtraTabs.length > 0 ? (
                <>
                  <p className={cn(MENU_LABEL, 'mt-1 border-t pt-2')}>
                    Modalities
                  </p>
                  {modalityExtraTabs.map((tab) =>
                    item(
                      tab.id,
                      tab.icon,
                      tab.title,
                      tab.id === activeTab?.id,
                      () => onSelectExtraTab(tab.id)
                    )
                  )}
                </>
              ) : null}
            </>
          );
        })()}
      </PopoverContent>
    </Popover>
  );
}

function TierPicker({
  cap,
  onRequest,
  tier,
}: {
  cap: AgentPermissionTier;
  onRequest: (tier: AgentPermissionTier) => void;
  tier: AgentPermissionTier;
}) {
  const [open, setOpen] = React.useState(false);
  const capped = permissionTierRank(cap) < permissionTierRank('auto');

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Agent permission: ${TIER_LABEL[tier]}`}
          className="h-7 min-w-0 gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
          data-capped={capped || undefined}
          data-slot="artifact-tier-trigger"
          data-tier={tier}
          size="sm"
          type="button"
          variant="ghost"
        >
          {renderTierIcon(tier, 'size-3.5 shrink-0')}
          <span className="truncate">{TIER_LABEL[tier]}</span>
          {capped ? (
            <LockIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 gap-0 p-1.5" side="top">
        <div
          aria-label="Agent permission"
          className="flex flex-col gap-0.5"
          data-slot="agent-permission-tier"
          role="radiogroup"
        >
          {TIERS.map((option) => {
            const locked = permissionTierRank(option) > permissionTierRank(cap);
            const checked = option === tier;

            return (
              <button
                key={option}
                aria-checked={checked}
                aria-disabled={locked || undefined}
                aria-label={TIER_LABEL[option]}
                className={cn(MENU_ITEM, 'items-start', checked && 'bg-muted')}
                data-locked={locked || undefined}
                onClick={() => {
                  onRequest(option);
                  setOpen(false);
                }}
                role="radio"
                type="button"
              >
                {renderTierIcon(
                  option,
                  cn(
                    'mt-0.5 size-4 shrink-0',
                    locked
                      ? 'text-muted-foreground/60'
                      : 'text-muted-foreground'
                  )
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn(locked && 'text-muted-foreground')}>
                    {TIER_LABEL[option]}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {locked ? 'Locked by workspace policy' : TIER_HINT[option]}
                  </span>
                </span>
                {checked ? (
                  <CheckIcon className="mt-0.5 size-3.5 shrink-0" />
                ) : locked ? (
                  <LockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Reserve 52px desktop horizontal gutters so left block handles (40px) and
// right-margin discussion triggers (~44px) stay unobstructed in every pane mode.
const ARTIFACT_CANVAS_PADDING = 'px-4 py-5 sm:px-13 sm:py-7';

const ARTIFACT_TYPOGRAPHY =
  'text-[15px] leading-7 [&>*:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-6 [&_h3]:mb-1 [&_h3]:text-[15px] [&_h3]:font-semibold [&_p]:mb-2.5';

function ArtifactContent({
  className,
  title,
}: {
  className?: string;
  title: string;
}) {
  return (
    <EditorContent
      aria-label={title}
      className={cn(
        'min-h-full outline-none **:data-editor-inactive-selection:bg-editor-primary/20 dark:**:data-editor-inactive-selection:bg-editor-primary/25',
        ARTIFACT_TYPOGRAPHY,
        TRACKED_COLORS,
        className
      )}
    />
  );
}

function TurnDiff({
  after,
  before,
  designClassName,
  initialScrollTop,
  onBackToEdit,
  plugins,
}: {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  designClassName?: string;
  initialScrollTop?: number;
  onBackToEdit?: () => void;
  plugins: readonly PluginReference[];
}) {
  // Pending suggestions count as part of the turn, so diff their proposed state.
  const proposed = React.useMemo(
    () => projectAuthoredDocument(after, { projection: 'proposed' }).document,
    [after]
  );

  return (
    <DocumentDiff
      after={proposed}
      afterLabel="After this turn"
      before={before}
      beforeLabel="Before this turn"
      contentClassName={ARTIFACT_TYPOGRAPHY}
      defaultView="unified"
      identity="reconcile"
      initialScrollTop={initialScrollTop}
      onBackToEdit={onBackToEdit}
      plugins={plugins}
      scrollOnMount={false}
      unifiedContentClassName={cn(ARTIFACT_CANVAS_PADDING, designClassName)}
      variant="frameless"
    />
  );
}

function VersionPreviewPane({
  againstLabel,
  againstSnapshot,
  artifact,
  checkpoint,
  compare,
  onExit,
  onRestore,
  onToggleCompare,
  plugins,
  snapshot,
}: {
  againstLabel: string;
  againstSnapshot: EditorDocumentValue;
  artifact: AgentArtifactDescriptor;
  checkpoint: ArtifactCheckpoint;
  compare: boolean;
  onExit: () => void;
  onRestore: () => void;
  onToggleCompare: () => void;
  plugins: readonly PluginReference[];
  snapshot: EditorDocumentValue;
}) {
  const designDiffs = diffArtifactDesignRecords(
    readArtifactDesignState(snapshot),
    readArtifactDesignState(againstSnapshot)
  );

  return (
    <div
      ref={cancelDetachedPreviewMedia}
      className="flex min-h-0 flex-1 flex-col"
      data-slot="artifact-version-preview"
      data-state={compare ? 'compare' : 'preview'}
    >
      <div
        className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/40 px-3 py-1.5"
        data-slot="artifact-preview-banner"
        role="status"
      >
        <EyeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {compare
            ? `v${checkpoint.version} → ${againstLabel}`
            : `Previewing v${checkpoint.version} · read-only`}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className="h-7 px-2 text-xs"
            data-slot="artifact-preview-exit"
            onClick={onExit}
            size="sm"
            type="button"
            variant="ghost"
          >
            Return to live
          </Button>
          <Button
            aria-pressed={compare}
            className="h-7 px-2 text-xs aria-pressed:bg-background aria-pressed:shadow-xs"
            data-slot="artifact-preview-compare"
            onClick={onToggleCompare}
            size="sm"
            type="button"
            variant="ghost"
          >
            Compare
          </Button>
          <Button
            className="h-7 gap-1 px-2 text-xs"
            data-slot="artifact-preview-restore"
            onClick={onRestore}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3" />
            Restore
          </Button>
        </div>
      </div>
      {compare ? (
        <div
          ref={cancelDetachedPreviewMedia}
          className="flex min-h-0 flex-1 flex-col"
        >
          {designDiffs.length > 0 ? (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-b px-3 py-1.5">
              {designDiffs.map((diff) => (
                <span
                  key={`${diff.targetId}:${diff.token}`}
                  className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground"
                  data-slot="artifact-design-diff-badge"
                >
                  {diff.token}
                  <span className="line-through">{diff.before}</span>→
                  <span className="font-medium text-emerald-700 dark:text-emerald-300">
                    {diff.after}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
          <DocumentDiff
            after={
              projectAuthoredDocument(againstSnapshot, {
                projection: 'proposed',
              }).document
            }
            afterLabel={againstLabel}
            before={
              projectAuthoredDocument(snapshot, { projection: 'proposed' })
                .document
            }
            beforeLabel={`v${checkpoint.version}`}
            contentClassName={ARTIFACT_TYPOGRAPHY}
            defaultView="unified"
            identity="reconcile"
            onBackToEdit={onExit}
            plugins={plugins}
            scrollOnMount={false}
            unifiedContentClassName={cn(
              ARTIFACT_CANVAS_PADDING,
              getArtifactDesignClasses(
                readArtifactDesignRecord(againstSnapshot, FRAME_ID)
              )
            )}
            variant="frameless"
          />
        </div>
      ) : (
        <div
          ref={cancelDetachedPreviewMedia}
          className="min-h-0 flex-1 overflow-y-auto p-3"
        >
          <AgentArtifactWorkspaceStatic
            artifact={{
              ...artifact,
              document: snapshot,
              version: checkpoint.version,
            }}
            className={cn(
              getArtifactDesignClasses(
                readArtifactDesignRecord(snapshot, FRAME_ID)
              ),
              'm-0 sm:m-0'
            )}
            permissionTier={checkpoint.permissionTier}
            projection="proposed"
          />
        </div>
      )}
    </div>
  );
}

function CommentChip({
  comment,
  onRemove,
}: {
  comment: ArtifactReviewComment;
  onRemove?: () => void;
}) {
  const chip = formatReviewCommentChip(comment);

  return (
    <span
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-muted/40 py-1 ps-2 pe-1 text-xs"
      data-ref={chip.ref}
      data-slot="agent-comment-chip"
      title={comment.quote}
    >
      <QuoteIcon className="size-3 shrink-0 text-muted-foreground" />
      {comment.lineStart === undefined ? null : (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          L{comment.lineStart}
        </span>
      )}
      <span className="min-w-0 truncate">
        {truncate(comment.body || comment.quote.trim(), 24)}
      </span>
      {onRemove ? (
        <button
          aria-label="Remove quote"
          className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

function ReviewCommentButton({
  comment,
  onAttach,
}: {
  comment: ArtifactReviewComment;
  onAttach: () => void;
}) {
  const author = useUser(comment.authorId);

  return (
    <button
      className={cn(MENU_ITEM, 'items-start')}
      data-slot="agent-review-comment"
      onClick={onAttach}
      title={`Quote in chat: ${comment.quote}`}
      type="button"
    >
      <MessageSquareTextIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="truncate font-medium">
            {author?.name ?? comment.authorId}
          </span>
          {comment.lineStart === undefined ? null : (
            <span className="shrink-0 font-mono text-muted-foreground">
              L{comment.lineStart}
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {comment.body}
        </span>
      </span>
    </button>
  );
}

const WORKSPACE_MARKDOWN_CLASSNAME =
  'text-sm leading-6 [&_[data-editor-node=element]:first-child]:mt-0 [&_[data-editor-node=element]:first-child]:pt-0 [&_[data-editor-node=element]:last-child]:mb-0 [&_[data-editor-node=element]:last-child]:pb-0 [&_[data-slot=editor-content]]:p-0 [&_code]:mx-0 [&_code]:box-decoration-clone [&_code]:px-[0.3em] [&_code]:py-[0.05em] [&_code]:text-[0.85em] [&_h1]:mt-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-2 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mt-1.5 [&_h3]:text-sm [&_h3]:font-semibold [&_strong]:font-semibold';

function WorkspaceMarkdownStaticBlock({
  block,
  editor,
}: {
  block: string;
  editor: ReturnType<typeof useCreateEditor>;
}) {
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const fragment = React.useMemo<Value | undefined>(() => {
    const parsed = markdownApi.parseSlice(block, { lossPolicy: 'allow' });

    if (!parsed.ok || !ElementApi.isElementList(parsed.slice.content)) {
      return undefined;
    }

    return parsed.slice.content;
  }, [block, markdownApi]);

  return fragment ? (
    <EditorStatic
      className={WORKSPACE_MARKDOWN_CLASSNAME}
      editor={editor}
      fragment={fragment}
      variant="none"
    />
  ) : (
    <p className="whitespace-pre-wrap">{block}</p>
  );
}

function WorkspaceMarkdownTailBlock({
  editor,
  markdown,
  streaming,
}: {
  editor: ReturnType<typeof useCreateEditor>;
  markdown: string;
  streaming: boolean;
}) {
  const markdownApi = React.useMemo(
    () => editor.plugin(MarkdownPlugin).api,
    [editor]
  );
  const [stream, setStream] = React.useState<MarkdownStream | null>(() =>
    streaming ? markdownApi.stream({ lossPolicy: 'allow' }) : null
  );

  if (streaming && !stream) {
    setStream(markdownApi.stream({ lossPolicy: 'allow' }));
  }

  React.useEffect(() => () => stream?.reset(), [stream]);

  const fragment = React.useMemo<Value | undefined>(() => {
    if (!stream) {
      if (streaming) return undefined;

      const parsed = markdownApi.parseSlice(markdown, { lossPolicy: 'allow' });

      if (!parsed.ok || !ElementApi.isElementList(parsed.slice.content)) {
        return undefined;
      }

      return parsed.slice.content;
    }

    const preview = stream.set(markdown);

    if (streaming) {
      if (!preview.ok || !ElementApi.isElementList(preview.nodes)) {
        return undefined;
      }

      return preview.nodes;
    }

    const final = stream.finish();

    if (!final.ok || !ElementApi.isElementList(final.slice.content)) {
      return undefined;
    }

    return final.slice.content;
  }, [markdown, markdownApi, stream, streaming]);

  return fragment ? (
    <EditorStatic
      className={WORKSPACE_MARKDOWN_CLASSNAME}
      editor={editor}
      fragment={fragment}
      variant="none"
    />
  ) : (
    <p className="whitespace-pre-wrap">{markdown}</p>
  );
}

/**
 * Renders assistant Markdown through Plate's static editor with inert remote
 * media and block-level reuse so bold, inline code, lists, and blockquotes
 * format cleanly in chat without re-parsing completed blocks while streaming.
 */
function WorkspaceMarkdown({
  editor,
  markdown,
  messageId,
  streaming = false,
}: {
  editor: ReturnType<typeof useCreateEditor>;
  markdown: string;
  messageId: string;
  streaming?: boolean;
}) {
  const deferred = React.useDeferredValue(markdown);
  const source = streaming ? deferred : markdown;
  const blocks = React.useMemo(
    () => splitStreamingMarkdownBlocks(source),
    [source]
  );

  return (
    <div
      className="min-w-0 space-y-2"
      data-cite-kind="assistant"
      data-cite-source={messageId}
      data-slot="agent-workspace-markdown"
    >
      {blocks && blocks.length > 1 ? (
        <>
          {blocks.slice(0, -1).map((block, index) => (
            <WorkspaceMarkdownStaticBlock
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Completed prefix blocks stay in append-only order.
              key={index}
              block={block}
              editor={editor}
            />
          ))}
          <WorkspaceMarkdownTailBlock
            editor={editor}
            markdown={blocks.at(-1) ?? ''}
            streaming={streaming}
          />
        </>
      ) : (
        <WorkspaceMarkdownTailBlock
          editor={editor}
          markdown={source}
          streaming={streaming}
        />
      )}
    </div>
  );
}

function WorkspaceMessage({
  actions,
  activeArtifactId,
  body,
  checkpoint,
  liveCheckpointId,
  markdownEditor,
  message,
  onDecide,
  onOpen,
  onPreview,
  onRetry,
  onToggleBookmark,
  previewId,
  titles,
}: {
  actions?: React.ReactNode;
  activeArtifactId: string;
  body?: React.ReactNode;
  checkpoint?: ArtifactCheckpoint;
  liveCheckpointId?: string;
  markdownEditor: ReturnType<typeof useCreateEditor>;
  message: AgentWorkspaceMessage;
  onDecide: (action: 'accept' | 'reject') => void;
  onOpen: (artifactId: string) => void;
  onPreview: (checkpointId: string) => void;
  onRetry?: () => void;
  onToggleBookmark: (checkpointId: string) => void;
  previewId: string | null;
  titles: Readonly<Record<string, string>>;
}) {
  if (message.role === 'event') {
    return <AgentChatMessageRow kind="event" text={message.text} />;
  }

  if (message.role === 'user') {
    return (
      <AgentChatMessageRow
        beforeBody={message.comments?.map((comment) => (
          <CommentChip key={comment.id} comment={comment} />
        ))}
        body={message.text ? body : undefined}
        kind="user"
        text={message.text}
      />
    );
  }

  const { turn } = message;

  return (
    <AgentChatMessageRow
      actions={actions}
      body={
        body ?? (
          <WorkspaceMarkdown
            editor={markdownEditor}
            markdown={message.text}
            messageId={message.id}
            streaming={turn?.status === 'streaming'}
          />
        )
      }
      footer={
        turn || checkpoint ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {turn ? (
              <TurnStatus
                active={turn.artifactId === activeArtifactId}
                onDecide={onDecide}
                onOpen={() => onOpen(turn.artifactId)}
                onRetry={onRetry}
                title={titles[turn.artifactId] ?? 'the artifact'}
                turn={turn}
              />
            ) : null}
            {checkpoint ? (
              <ArtifactVersionPills
                liveId={liveCheckpointId}
                onSelect={onPreview}
                onToggleBookmark={onToggleBookmark}
                previewId={previewId}
                versions={[checkpoint]}
              />
            ) : null}
          </div>
        ) : null
      }
      kind="agent"
      state={turn?.status}
    />
  );
}

function TurnStatus({
  active,
  onDecide,
  onOpen,
  onRetry,
  title,
  turn,
}: {
  active: boolean;
  onDecide: (action: 'accept' | 'reject') => void;
  onOpen: () => void;
  onRetry?: () => void;
  title: string;
  turn: AgentWorkspaceTurn;
}) {
  const row =
    'flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground';

  if (turn.status === 'streaming') {
    return (
      <div className={row} role="status">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
        Streaming into {title}
        <span className="tabular-nums">
          {turn.words}/{turn.totalWords || '…'} words
        </span>
      </div>
    );
  }

  if (turn.status === 'failed') {
    return (
      <div className={row} data-slot="agent-turn-failed" role="status">
        <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />
        Turn failed
        {onRetry ? (
          <Button
            className="h-7 gap-1 px-2 text-xs"
            onClick={onRetry}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon className="size-3.5" />
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (turn.status === 'approval') {
    return active ? (
      <div className={row}>
        <Button
          className="h-7 gap-1 px-2.5 text-xs"
          onClick={() => onDecide('accept')}
          size="sm"
          type="button"
        >
          <CheckIcon className="size-3.5" />
          Approve turn
        </Button>
        <Button
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onDecide('reject')}
          size="sm"
          type="button"
          variant="ghost"
        >
          <XIcon className="size-3.5" />
          Reject
        </Button>
      </div>
    ) : (
      <div className={row}>
        <Button
          className="h-7 px-2.5 text-xs"
          onClick={onOpen}
          size="sm"
          type="button"
          variant="outline"
        >
          Open {title} to approve
        </Button>
      </div>
    );
  }

  if (turn.status === 'review') {
    return (
      <div className={row}>
        <GitBranchIcon className="size-3.5 shrink-0" />
        Tracked changes in {title}. Accept or reject each hunk there.
      </div>
    );
  }

  if (turn.status === 'stopped') {
    return (
      <div className={row}>
        <SquareIcon className="size-3 shrink-0" />
        Partial suggestions stay in {title} for review.
      </div>
    );
  }

  if (turn.status === 'rewound') {
    return (
      <div className={row}>
        <RotateCcwIcon className="size-3.5 shrink-0" />
        Rewound.
      </div>
    );
  }

  return (
    <div className={row}>
      {turn.status === 'rejected' ? (
        <XIcon className="size-3.5 shrink-0" />
      ) : (
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      )}
      {turn.status === 'applied' ? `Applied directly to ${title}.` : null}
      {turn.status === 'approved' ? 'Approved.' : null}
      {turn.status === 'rejected' ? 'Rejected.' : null}
    </div>
  );
}
