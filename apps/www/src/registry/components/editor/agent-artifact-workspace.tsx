'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  Columns2Icon,
  CopyIcon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  GitBranchIcon,
  GitForkIcon,
  ListTodoIcon,
  LockIcon,
  MessageSquareTextIcon,
  PaletteIcon,
  PencilIcon,
  QuoteIcon,
  RotateCcwIcon,
  Share2Icon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  NodeApi,
  type Path,
  type PluginReference,
  type Point,
} from 'platejs';
import {
  type AgentArtifactDescriptor,
  type AgentArtifactKind,
  type AgentPermissionTier,
  type ArtifactCheckpoint,
  type ArtifactDesignTokenValues,
  type ArtifactReviewComment,
  appendArtifactCheckpoint,
  buildLocalArtifactFork,
  canonicalizeWorkspaceJson,
  computeStreamedWordDiff,
  diffArtifactDesignRecords,
  diffWords,
  formatReviewCommentChip,
  permissionTierRank,
  permissionTierToAgentAccess,
  type ReviewCommentChip,
  resolvePermissionTier,
  resolveRewindCheckpoint,
  toggleCheckpointBookmark,
  type WordDiffSpan,
} from 'platejs/ai/artifacts';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type Editor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { AgentArtifactWorkspaceStatic } from '@/registry/components/editor/agent-artifact-workspace-static';
import {
  applyArtifactDesignRecordUpdate,
  ArtifactDesignInspector,
  ArtifactDesignPlugin,
  ArtifactVersionPills,
  getArtifactDesignClasses,
  projectArtifactShareSnapshot,
  readArtifactDesignRecord,
  readArtifactDesignState,
} from '@/registry/components/editor/artifact-ux';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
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
  icon?: React.ReactNode;
  id: string;
  /** Short label shown instead of `title` on narrow screens. */
  kindLabel?: string;
  render: (
    helpers: Readonly<{ appendPrompt: (text: string) => void }>
  ) => React.ReactNode;
  title: string;
}>;

/** A one-click prompt shown above the composer. */
export type AgentWorkspaceStarterPrompt = Readonly<{
  label: string;
  prompt: string;
}>;

type AgentWorkspaceLayout = 'inline' | 'split';

type AgentWorkspaceTurnStatus =
  | 'applied'
  | 'approval'
  | 'approved'
  | 'rejected'
  | 'review'
  | 'rewound'
  | 'stopped'
  | 'streaming';

type AgentWorkspaceTurn = Readonly<{
  artifactId: string;
  blockId: string;
  changeId: string;
  status: AgentWorkspaceTurnStatus;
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

/** What the agent receives for one turn on one block of the active artifact. */
type AgentTurnRequest = Readonly<{
  artifact: AgentArtifactDescriptor;
  /** The target block's text when the turn started. */
  before: string;
  blockId: string;
  /** Chip-safe review comment references from `formatReviewCommentChip`. */
  chips: readonly ReviewCommentChip[];
  prompt: string;
  /** Aborts when the user edits, switches artifacts, rewinds, or stops. */
  signal: AbortSignal;
  /** The chips' safe text and the prompt joined for a model prompt. */
  text: string;
  tier: AgentPermissionTier;
  turnIndex: number;
}>;

/**
 * A streamed agent chunk: `delta` appends words to the rewrite, `snapshot`
 * replaces the rewrite so far, and `reply` appends chat text.
 */
type AgentTurnChunk = Readonly<{
  text: string;
  type: 'delta' | 'reply' | 'snapshot';
}>;

type AgentTurnResult = Readonly<{ reply?: string; rewrite: string }>;

/**
 * Returns the rewrite of the target block, either at once (streamed word by
 * word by the workspace) or as an async iterable of chunks.
 */
export type AgentTurnHandler = (
  request: AgentTurnRequest
) => AgentTurnResult | AsyncIterable<AgentTurnChunk> | Promise<AgentTurnResult>;

type StopReason =
  | 'edited'
  | 'failed'
  | 'replaced'
  | 'rewound'
  | 'stopped'
  | 'switched';

type TurnHandle = { controller: AbortController; reason: StopReason | null };

type BlockTarget = Readonly<{
  id: string;
  line?: number;
  text: string;
  type: string;
}>;

type Hunk = {
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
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

const TIER_SHORT_LABEL: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Auto',
  'propose-only': 'Propose',
  supervised: 'Supervise',
};

const TIER_HINT: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Applies directly · rewind anytime',
  'propose-only': 'Tracked diffs · review hunks',
  supervised: 'Tracked diffs · approve in chat',
};

const FINAL_STATUS: Readonly<
  Record<AgentPermissionTier, AgentWorkspaceTurnStatus>
> = {
  auto: 'applied',
  'propose-only': 'review',
  supervised: 'approval',
};

const STOP_TEXT: Readonly<Record<StopReason, string>> = {
  edited: 'Stopped because you edited the artifact mid-stream.',
  failed: 'Stopped because the agent turn failed.',
  replaced: 'Stopped because a newer turn replaced this one.',
  rewound: 'Stopped because you rewound the artifact.',
  stopped: 'Stopped at your request.',
  switched: 'Stopped because you switched artifacts.',
};

function renderKindIcon(kind: AgentArtifactKind, className: string) {
  if (kind === 'code') return <FileCodeIcon className={className} />;
  if (kind === 'plan') return <ListTodoIcon className={className} />;
  return <FileTextIcon className={className} />;
}

const KIND_LABEL: Readonly<Record<AgentArtifactKind, string>> = {
  code: 'Code',
  doc: 'Doc',
  plan: 'Plan',
};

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
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs';

const SEGMENT_GROUP =
  'inline-flex min-w-0 shrink-0 items-center gap-0.5 rounded-lg border bg-muted/40 p-1';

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

const countWords = (text: string) => text.match(/\S+/g)?.length ?? 0;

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
    | AgentTurnResult
    | AsyncIterable<AgentTurnChunk>
    | Promise<AgentTurnResult>
): value is AsyncIterable<AgentTurnChunk> => Symbol.asyncIterator in value;

const toTarget = (node: unknown, line?: number): BlockTarget | null =>
  ElementApi.isElement(node) && typeof node.id === 'string'
    ? { id: node.id, line, text: NodeApi.string(node), type: node.type }
    : null;

const listTargets = (value: EditorDocumentValue): readonly BlockTarget[] =>
  value.children.flatMap((node) => toTarget(node) ?? []);

const targetAtPath = (
  value: EditorDocumentValue,
  path: Path
): BlockTarget | null => {
  const top = value.children[path[0] ?? -1];

  if (!ElementApi.isElement(top)) return null;

  return toTarget(top);
};

const describeTarget = (target: BlockTarget) =>
  target.line === undefined
    ? `“${truncate(target.text.trim(), 40)}”`
    : `line ${target.line}`;

// Groups adjacent deletions and insertions into hunks in `before` offsets,
// coalescing lone whitespace-only equal bridges between adjacent changes so
// rewrites read as clean red/green phrases instead of interleaved word pairs.
const toHunks = (spans: readonly WordDiffSpan[]): readonly Hunk[] => {
  const hunks: Hunk[] = [];
  let offset = 0;

  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    const last = hunks.at(-1);
    const open = last && last.end === offset ? last : null;

    if (span.kind === 'equal') {
      const next = spans[index + 1];
      if (open && next && next.kind !== 'equal' && /^\s+$/.test(span.text)) {
        open.deleteText += span.text;
        open.insertText += span.text;
        open.end += span.text.length;
      }
      offset += span.text.length;
      continue;
    }

    if (span.kind === 'delete') {
      if (open) {
        open.deleteText += span.text;
        open.end += span.text.length;
      } else {
        hunks.push({
          deleteText: span.text,
          end: offset + span.text.length,
          insertText: '',
          start: offset,
        });
      }
      offset += span.text.length;
    } else if (open) {
      open.insertText += span.text;
    } else {
      hunks.push({
        deleteText: '',
        end: offset,
        insertText: span.text,
        start: offset,
      });
    }
  }

  return hunks;
};

const pointIn = (
  node: Descendant,
  path: Path,
  offset: number
): Point | null => {
  let remaining = Math.max(0, offset);
  let last: Point | null = null;

  for (const [leaf, relativePath] of NodeApi.texts(node)) {
    const fullPath = [...path, ...relativePath];

    if (remaining <= leaf.text.length) {
      return { offset: remaining, path: fullPath };
    }

    remaining -= leaf.text.length;
    last = { offset: leaf.text.length, path: fullPath };
  }

  return last;
};

/**
 * Replaces the turn's pending change with the tracked diff `spans` describe.
 * Each tick withdraws the previous partial proposal, so the block always
 * starts from its `before` text and offsets stay exact.
 */
const writeProposal = (
  editor: Editor,
  options: Readonly<{
    agentId: string;
    blockId: string;
    changeId: string;
    reason: string;
    spans: readonly WordDiffSpan[];
  }>
) => {
  const hunks = toHunks(options.spans);
  const existing = editor.plugin(AuthoredPlugin).read.change(options.changeId);

  if (hunks.length === 0 && !existing) return;

  createEditorView(editor, { authorId: options.agentId }).update((tx) => {
    tx.history.skip();

    if (existing) tx.plugin(AuthoredPlugin).withdraw([existing]);
    if (hunks.length === 0) return;

    tx.plugin(AuthoredPlugin).propose({
      changeId: options.changeId,
      data: { reason: options.reason },
    });

    // End to start, so earlier offsets stay valid.
    for (const hunk of [...hunks].reverse()) {
      const entry = tx.nodes.byId(options.blockId);

      if (!entry || !ElementApi.isElement(entry.node)) return;

      const anchor = pointIn(entry.node, entry.path, hunk.start);
      const focus = pointIn(entry.node, entry.path, hunk.end);

      if (!anchor || !focus) continue;
      if (hunk.deleteText) tx.text.delete({ at: { anchor, focus } });
      if (hunk.insertText) tx.text.insert(hunk.insertText, { at: anchor });
    }
  });
};

const decideChange = (
  editor: Editor,
  changeId: string,
  action: 'accept' | 'reject'
) => {
  const change = editor.plugin(AuthoredPlugin).read.change(changeId);

  if (!change) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }]);
  });

  return true;
};

function ArtifactEditorHost({
  children,
  initialValue,
  onValueChange,
  plugins,
  userId,
}: {
  children: (editor: Editor) => React.ReactNode;
  initialValue: EditorDocumentValue;
  onValueChange: (value: EditorDocumentValue) => void;
  plugins: readonly PluginReference[];
  userId: string;
}) {
  const editor = useCreateEditor({
    initialValue,
    plugins,
    userId,
  });

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => onValueChange(value)}
    >
      {children(editor)}
    </EditorRoot>
  );
}

/**
 * Chat beside live Plate artifacts. Agent turns stream word-level tracked
 * suggestions into the quoted block, gated by a permission tier, with a
 * review bar, a turn diff, review comment chips, and per-turn rewind.
 */
export function AgentArtifactWorkspace({
  agentId = 'agent',
  artifacts,
  className,
  defaultArtifactId,
  defaultLayout = 'split',
  defaultTier = 'supervised',
  extraPlugins,
  extraTabs,
  initialComposer,
  initialMessages = NO_MESSAGES,
  managedPolicyCap,
  onSubmitTurn,
  reviewComments = NO_COMMENTS,
  starterPrompts,
  streamIntervalMs = 55,
  submitLabel = 'Send',
  title,
  userId = 'you',
  users,
}: {
  /** Author id of the agent's tracked suggestions. */
  agentId?: string;
  artifacts: readonly AgentWorkspaceArtifact[];
  className?: string;
  defaultArtifactId?: string;
  defaultLayout?: AgentWorkspaceLayout;
  defaultTier?: AgentPermissionTier;
  /** Plugins added to the artifact editor, turn diff and version compare. */
  extraPlugins?: readonly PluginReference[];
  /** Host-owned tabs rendered after the artifact tabs. */
  extraTabs?: readonly AgentWorkspaceExtraTab[];
  /** Prompt and quoted block chips prefilled in the composer. */
  initialComposer?: AgentWorkspaceComposer;
  initialMessages?: readonly AgentWorkspaceMessage[];
  /** Highest tier a workspace policy allows; higher tiers show a lock. */
  managedPolicyCap?: AgentPermissionTier;
  onSubmitTurn: AgentTurnHandler;
  reviewComments?: readonly ArtifactReviewComment[];
  /** One-click prompts shown above the composer; each sends a turn. */
  starterPrompts?: readonly AgentWorkspaceStarterPrompt[];
  /** Delay between streamed words when a turn returns its rewrite at once. */
  streamIntervalMs?: number;
  submitLabel?: string;
  title?: string;
  userId?: string;
  users?: Readonly<Record<string, UserProfile>>;
}) {
  const cap = managedPolicyCap ?? 'auto';
  const [activeId, setActiveId] = React.useState(
    () => defaultArtifactId ?? artifacts[0]?.id ?? ''
  );
  const [layout, setLayout] = React.useState(defaultLayout);
  const [paneMode, setPaneMode] = React.useState<'diff' | 'edit'>('edit');
  const [docs, setDocs] = React.useState<
    Readonly<Record<string, EditorDocumentValue>>
  >(() =>
    Object.fromEntries(artifacts.map((item) => [item.id, item.document]))
  );
  const [baselines, setBaselines] = React.useState(docs);
  const [messages, setMessages] =
    React.useState<readonly AgentWorkspaceMessage[]>(initialMessages);
  const [composer, setComposer] = React.useState<AgentWorkspaceComposer>(
    initialComposer ?? { comments: [], prompt: '' }
  );
  const [comments, setComments] = React.useState(reviewComments);
  const [requestedTier, setRequestedTier] = React.useState(defaultTier);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<CheckpointHistory>(() => {
    const permissionTier = resolvePermissionTier(defaultTier, cap).effective;
    const seeded = artifacts.flatMap((item) =>
      item.initialCheckpoints?.length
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
          ]
    );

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
  const [preview, setPreview] = React.useState<VersionPreview | null>(null);
  const [designOpen, setDesignOpen] = React.useState(false);
  const [designSteps, setDesignSteps] = React.useState<readonly DesignStep[]>(
    []
  );
  const [shareOpen, setShareOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [activeExtraTabId, setActiveExtraTabId] = React.useState<string | null>(
    null
  );
  const editorPlugins = React.useMemo(
    () =>
      extraPlugins ? [...ARTIFACT_PLUGINS, ...extraPlugins] : ARTIFACT_PLUGINS,
    [extraPlugins]
  );
  const diffPlugins = React.useMemo(
    () => (extraPlugins ? [...DIFF_PLUGINS, ...extraPlugins] : DIFF_PLUGINS),
    [extraPlugins]
  );
  const turnRef = React.useRef<TurnHandle | null>(null);
  const seqRef = React.useRef(0);
  const composerRef = React.useRef<HTMLTextAreaElement>(null);

  const stopTurn = (reason: StopReason) => {
    const { current } = turnRef;

    if (!current) return;
    current.reason = reason;
    current.controller.abort();
    turnRef.current = null;
  };

  React.useEffect(
    () => () => {
      const { current } = turnRef;

      if (!current) return;
      current.reason = 'switched';
      current.controller.abort();
    },
    []
  );

  const allArtifacts = forks.length > 0 ? [...artifacts, ...forks] : artifacts;
  const active =
    allArtifacts.find((item) => item.id === activeId) ?? allArtifacts[0];

  if (!active) return null;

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
  const canSend =
    composer.prompt.trim().length > 0 || composer.comments.length > 0;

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

    return id;
  };

  const selectArtifact = (artifactId: string) => {
    setActiveExtraTabId(null);
    if (artifactId === active.id) return;
    stopTurn('switched');
    setActiveId(artifactId);
    setPreview(null);
    setDesignSteps([]);
    setNotice(null);
  };

  const selectExtraTab = (tabId: string) => {
    stopTurn('switched');
    setActiveExtraTabId(tabId);
    setPreview(null);
    setNotice(null);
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
    composerRef.current?.focus();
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

  const toggleBookmark = (checkpointId: string) =>
    setHistory((prev) => ({
      ...prev,
      checkpoints: toggleCheckpointBookmark(prev.checkpoints, checkpointId),
    }));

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
    const url = `${window.location.origin}${window.location.pathname}#${shareId}`;

    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setNotice('Copy failed. Your browser blocked clipboard access.');
    }
  };

  const remix = async () => {
    const document = projectArtifactShareSnapshot(liveDoc);
    const snapshotSha256 = await sha256Hex(canonicalizeWorkspaceJson(document));
    const fork = buildLocalArtifactFork({
      document,
      forkedAt: timestamp(),
      forkedBy: userId,
      kind: active.kind,
      language: active.language,
      newArtifactId: nextId(`${active.id}-remix`),
      shareId,
      snapshotSha256,
      title: `${active.title} remix`,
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
    stopTurn('switched');
    setActiveId(id);
    setPreview(null);
    setDesignSteps([]);
    setNotice(null);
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
    composerRef.current?.focus();
  };

  const commentOnCaret = (editor: Editor) => {
    const selection = editor.read.selection();
    const target = selection
      ? targetAtPath(editor.read.value(), selection.anchor.path)
      : null;

    if (!target) {
      setNotice('Click into a block, then comment on it.');
      return;
    }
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
    });
  };

  const submitTurn = async (editor: Editor, promptOverride?: string) => {
    const prompt = (promptOverride ?? composer.prompt).trim();
    const attached = composer.comments.filter(
      (item) => item.artifactId === active.id
    );

    if (!prompt && attached.length === 0) return;

    const targets = listTargets(editor.read.value());
    const target =
      targets.find((item) => item.id === attached[0]?.blockId) ??
      targets.find((item) => item.type !== 'heading' && item.text.trim());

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

    const before =
      listTargets(editor.read.value()).find((item) => item.id === target.id)
        ?.text ?? target.text;
    const turnIndex = nextTurnIndex(artifact.id);
    const sent = attached.map((item) => ({
      ...item,
      body: item.body || prompt || 'Rewrite this block.',
    }));
    const chips = sent.map((item) => formatReviewCommentChip(item));
    const changeId = nextId(`agent-${artifact.id}`);
    const userMessageId = nextId('message');
    const messageId = nextId('message');

    setMessages((list) => [
      ...list,
      { comments: attached, id: userMessageId, role: 'user', text: prompt },
      {
        id: messageId,
        role: 'agent',
        text: `Rewriting ${describeTarget(target)} in ${artifact.title}…`,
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
    setComposer({ comments: [], prompt: '' });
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

    const reason = truncate(`Turn ${turnIndex}: ${prompt || 'Rewrite'}`, 80);
    let fingerprint = canonicalizeWorkspaceJson(editor.read.value());

    const apply = (
      spans: readonly WordDiffSpan[],
      words: number,
      totalWords: number
    ) => {
      if (turn.controller.signal.aborted) return false;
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

    try {
      const output = onSubmitTurn({
        artifact,
        before,
        blockId: target.id,
        chips,
        prompt,
        signal: turn.controller.signal,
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

          const words = countWords(text);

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
    } catch {
      turn.reason ??= 'failed';
    }

    if (turnRef.current === turn) turnRef.current = null;

    const stopped = turn.reason;

    if (stopped) {
      patchTurn(messageId, { status: 'stopped' }, STOP_TEXT[stopped]);
      if (
        stopped === 'edited' ||
        stopped === 'failed' ||
        stopped === 'stopped'
      ) {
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

    let status = FINAL_STATUS[turnTier];

    if (turnTier === 'auto' && !decideChange(editor, changeId, 'accept')) {
      status = 'review';
    }
    patchTurn(
      messageId,
      { status },
      reply || `Rewrote ${describeTarget(target)} in ${artifact.title}.`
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
      patchTurn(message.id, {
        status: action === 'accept' ? 'approved' : 'rejected',
      });
      return;
    }
    patchTurn(message.id, { status: 'review' });
    setNotice('That turn was already reviewed in the artifact.');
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
        key={active.id}
        initialValue={docs[active.id] ?? active.document}
        onValueChange={(value) =>
          setDocs((prev) => ({ ...prev, [active.id]: value }))
        }
        plugins={editorPlugins}
        userId={userId}
      >
        {(editor) => {
          const content = (
            <div
              className={cn(
                'transition-[margin,padding,background-color,border-color,border-radius,box-shadow] duration-300',
                getArtifactDesignClasses(designRecord)
              )}
              data-artifact-node={FRAME_ID}
            >
              <ArtifactContent
                className={layout === 'inline' ? 'px-4 py-3 ps-9' : undefined}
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

          return (
            <div
              className={cn(
                'flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background text-foreground',
                className
              )}
              data-access={permissionTierToAgentAccess(tier)}
              data-layout={layout}
              data-slot="agent-artifact-workspace"
              data-state={streaming ? 'streaming' : 'idle'}
              data-tier={tier}
            >
              <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-2.5 py-2 sm:px-3">
                {title ? (
                  <span className="hidden truncate text-sm font-semibold lg:inline">
                    {title}
                  </span>
                ) : null}
                <div
                  aria-label="Artifacts"
                  className={cn(SEGMENT_GROUP, 'max-w-full overflow-x-auto')}
                  role="tablist"
                >
                  {allArtifacts.map((item) => {
                    const selected = item.id === active.id && !activeExtraTab;

                    return (
                      <button
                        key={item.id}
                        aria-selected={selected}
                        className={SEGMENT}
                        data-remix={
                          forks.some((fork) => fork.id === item.id) || undefined
                        }
                        data-state={selected ? 'on' : 'off'}
                        onClick={() => selectArtifact(item.id)}
                        role="tab"
                        title={item.title}
                        type="button"
                      >
                        {renderKindIcon(item.kind, 'size-3.5')}
                        <span className="sm:hidden">
                          {KIND_LABEL[item.kind]}
                        </span>
                        <span className="hidden max-w-36 truncate sm:inline">
                          {item.title}
                        </span>
                      </button>
                    );
                  })}
                  {extraTabs?.map((item) => {
                    const selected = item.id === activeExtraTab?.id;

                    return (
                      <button
                        key={item.id}
                        aria-selected={selected}
                        className={SEGMENT}
                        data-extra-tab={item.id}
                        data-state={selected ? 'on' : 'off'}
                        onClick={() => selectExtraTab(item.id)}
                        role="tab"
                        title={item.title}
                        type="button"
                      >
                        {item.icon}
                        <span className="sm:hidden">
                          {item.kindLabel ?? item.title}
                        </span>
                        <span className="hidden max-w-36 truncate sm:inline">
                          {item.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                  <TierSelector cap={cap} onRequest={requestTier} tier={tier} />
                  <div
                    aria-label="Layout"
                    className={SEGMENT_GROUP}
                    role="group"
                  >
                    <button
                      aria-label="Split view"
                      aria-pressed={layout === 'split'}
                      className={SEGMENT}
                      data-state={layout === 'split' ? 'on' : 'off'}
                      onClick={() => setLayout('split')}
                      title="Artifact beside chat"
                      type="button"
                    >
                      <Columns2Icon className="size-3.5" />
                    </button>
                    <button
                      aria-label="Inline view"
                      aria-pressed={layout === 'inline'}
                      className={SEGMENT}
                      data-state={layout === 'inline' ? 'on' : 'off'}
                      onClick={() => setLayout('inline')}
                      title="Artifact inside chat"
                      type="button"
                    >
                      <MessageSquareTextIcon className="size-3.5" />
                    </button>
                  </div>
                  <CheckpointMenu
                    checkpoints={activeCheckpoints}
                    onRewind={(checkpointId) => rewind(editor, checkpointId)}
                    title={active.title}
                  />
                </div>
              </header>

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
                <section
                  aria-label="Agent chat"
                  className={cn(
                    'flex min-w-0 flex-col bg-muted/25',
                    layout === 'split'
                      ? 'md:w-[36%] md:shrink-0'
                      : 'min-h-0 flex-1'
                  )}
                  data-slot="agent-artifact-chat"
                >
                  <div
                    className={cn(
                      'flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-3 py-3.5 sm:px-4',
                      layout === 'split' && 'max-h-72 md:max-h-none'
                    )}
                  >
                    <div
                      className={cn(
                        'mb-auto flex w-full flex-col gap-3.5',
                        layout === 'inline' && 'mx-auto max-w-3xl'
                      )}
                    >
                      {messages.map((message) => (
                        <WorkspaceMessage
                          key={message.id}
                          activeArtifactId={active.id}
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
                                    item.artifactId === message.turn?.artifactId
                                )?.id
                              : undefined
                          }
                          message={message}
                          onPreview={previewVersion}
                          onToggleBookmark={toggleBookmark}
                          previewId={activePreview?.checkpointId ?? null}
                          onDecide={(action) =>
                            decideTurn(editor, message, action)
                          }
                          onOpen={(artifactId) => selectArtifact(artifactId)}
                          titles={titles}
                        />
                      ))}
                      {layout === 'inline' ? (
                        <div
                          className="overflow-hidden rounded-xl border bg-background shadow-xs"
                          data-slot="agent-artifact-card"
                        >
                          <div className="flex h-10 items-center gap-2 border-b bg-muted/30 px-3">
                            {activeExtraTab
                              ? activeExtraTab.icon
                              : renderKindIcon(
                                  active.kind,
                                  'size-4 shrink-0 text-muted-foreground'
                                )}
                            <span className="min-w-0 truncate text-sm font-medium">
                              {activeExtraTab?.title ?? active.title}
                            </span>
                            <Button
                              className="ms-auto h-7 gap-1.5 px-2 text-xs"
                              onClick={() => setLayout('split')}
                              size="sm"
                              variant="ghost"
                            >
                              <Columns2Icon className="size-3.5" />
                              <span className="hidden sm:inline">
                                Open beside chat
                              </span>
                            </Button>
                          </div>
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
                    </div>
                  </div>

                  <form
                    className={cn(
                      'flex shrink-0 flex-col gap-1.5 border-t bg-background p-2.5 sm:p-3',
                      layout === 'inline' &&
                        'md:px-[max(0.75rem,calc((100%-48rem)/2))]'
                    )}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitTurn(editor);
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
                    {starterPrompts && starterPrompts.length > 0 ? (
                      <div
                        className="flex min-w-0 flex-wrap gap-1.5"
                        data-slot="agent-starter-prompts"
                      >
                        {starterPrompts.map((item) => (
                          <Button
                            key={item.label}
                            className="h-7 rounded-full px-3 text-xs"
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
                    <div className="flex flex-col gap-1.5 rounded-xl border bg-background p-2.5 shadow-xs transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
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
                      <textarea
                        ref={composerRef}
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
                            if (!streaming) void submitTurn(editor);
                          }
                        }}
                        placeholder="Ask for a rewrite, or quote a block to steer it"
                        rows={2}
                        value={composer.prompt}
                      />
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 truncate ps-1 text-xs text-muted-foreground">
                          {TIER_HINT[tier]}
                        </span>
                        {streaming ? (
                          <Button
                            className="ms-auto h-8 shrink-0 gap-1.5 rounded-full px-3"
                            onClick={() => stopTurn('stopped')}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            <SquareIcon className="size-3 fill-current" />
                            Stop
                          </Button>
                        ) : (
                          <Button
                            className="ms-auto h-8 shrink-0 gap-1.5 rounded-full ps-3 pe-2.5"
                            disabled={!canSend}
                            onClick={() => void submitTurn(editor)}
                            size="sm"
                            type="button"
                          >
                            {submitLabel}
                            <ArrowUpIcon className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </form>
                </section>

                {layout === 'split' && activeExtraTab ? (
                  <section
                    aria-label={activeExtraTab.title}
                    className="flex min-h-[460px] min-w-0 flex-1 flex-col border-t md:min-h-0 md:border-s md:border-t-0"
                    data-slot="agent-artifact-extra-pane"
                  >
                    {activeExtraTab.render({ appendPrompt })}
                  </section>
                ) : layout === 'split' ? (
                  <section
                    aria-label={active.title}
                    className="flex min-h-[460px] min-w-0 flex-1 flex-col border-t md:min-h-0 md:border-s md:border-t-0"
                    data-slot="agent-artifact-pane"
                    data-state={paneMode}
                  >
                    <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
                      {renderKindIcon(
                        active.kind,
                        'size-4 shrink-0 text-muted-foreground'
                      )}
                      <span className="min-w-0 truncate text-sm font-medium">
                        {active.title}
                      </span>
                      <div className="ms-auto flex shrink-0 items-center gap-1">
                        <Popover onOpenChange={setDesignOpen} open={designOpen}>
                          <PopoverTrigger asChild>
                            <Button
                              aria-label="Design"
                              aria-pressed={designOpen}
                              className="h-8 gap-1.5 px-2 text-xs"
                              data-slot="artifact-design-toggle"
                              data-state={designOpen ? 'on' : 'off'}
                              size="sm"
                              title="Restyle the artifact without a model turn"
                              variant="ghost"
                            >
                              <PaletteIcon className="size-3.5" />
                              <span className="hidden lg:inline">Design</span>
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="end"
                            className="w-auto border-0 bg-transparent p-0 shadow-none"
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
                        <Popover onOpenChange={setShareOpen} open={shareOpen}>
                          <PopoverTrigger asChild>
                            <Button
                              aria-label="Share"
                              className="h-8 gap-1.5 px-2 text-xs"
                              data-slot="artifact-share-trigger"
                              size="sm"
                              variant="ghost"
                            >
                              <Share2Icon className="size-3.5" />
                              <span className="hidden lg:inline">Share</span>
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="end"
                            className="flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 p-3"
                            data-slot="artifact-share-popover"
                          >
                            <div className="space-y-0.5">
                              <p className="text-sm font-medium">
                                Share a read-only snapshot
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Pending suggestions, locks and review comments
                                stay private.
                              </p>
                            </div>
                            {shareOpen ? (
                              <AgentArtifactWorkspaceStatic
                                artifact={{
                                  ...active,
                                  document:
                                    projectArtifactShareSnapshot(liveDoc),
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
                                onClick={() => void copyShareLink()}
                                size="sm"
                                variant="outline"
                              >
                                {copied ? (
                                  <CheckIcon className="size-3.5" />
                                ) : (
                                  <CopyIcon className="size-3.5" />
                                )}
                                {copied ? 'Copied' : 'Copy link'}
                              </Button>
                              <Button
                                className="h-8 flex-1 gap-1.5 text-xs"
                                data-slot="artifact-remix-trigger"
                                onClick={() => void remix()}
                                size="sm"
                              >
                                <GitForkIcon className="size-3.5" />
                                Remix
                              </Button>
                            </div>
                          </PopoverContent>
                        </Popover>
                        <div
                          aria-label="Artifact view"
                          className={SEGMENT_GROUP}
                          role="group"
                        >
                          <button
                            aria-pressed={paneMode === 'edit'}
                            className={SEGMENT}
                            data-state={paneMode === 'edit' ? 'on' : 'off'}
                            onClick={() => setPaneMode('edit')}
                            type="button"
                          >
                            <PencilIcon className="size-3.5" />
                            Edit
                          </button>
                          <button
                            aria-pressed={paneMode === 'diff'}
                            className={SEGMENT}
                            data-state={paneMode === 'diff' ? 'on' : 'off'}
                            onClick={() => setPaneMode('diff')}
                            type="button"
                          >
                            <GitBranchIcon className="size-3.5" />
                            <span className="hidden sm:inline">Turn diff</span>
                            <span className="sm:hidden">Diff</span>
                          </button>
                        </div>
                        <Button
                          aria-label="Comment on the block at the cursor"
                          className="h-8 gap-1.5 px-2 text-xs"
                          disabled={paneMode !== 'edit'}
                          onClick={() => commentOnCaret(editor)}
                          onMouseDown={(event) => event.preventDefault()}
                          size="sm"
                          title="Quote the block at the cursor in chat"
                          variant="ghost"
                        >
                          <MessageSquareTextIcon className="size-3.5" />
                          <span className="hidden lg:inline">Comment</span>
                        </Button>
                      </div>
                    </div>
                    <div className="flex h-9 shrink-0 items-center border-b px-2.5">
                      <ArtifactVersionPills
                        comparedId={
                          activePreview?.compare
                            ? activePreview.againstId
                            : null
                        }
                        compareLabel={
                          activePreview?.compare ? 'Comparing' : 'Compare'
                        }
                        liveId={liveCheckpoint?.id}
                        onCompare={
                          activePreview
                            ? () =>
                                setPreview({
                                  ...activePreview,
                                  againstId: null,
                                  compare: !activePreview.compare,
                                })
                            : undefined
                        }
                        onSelect={previewVersion}
                        onToggleBookmark={toggleBookmark}
                        previewId={activePreview?.checkpointId ?? null}
                        versions={activeCheckpoints}
                      />
                    </div>
                    {openComments.length > 0 && !activePreview ? (
                      <div
                        className="flex shrink-0 gap-1.5 overflow-x-auto border-b px-3 py-1.5 [scrollbar-width:none]"
                        data-slot="agent-review-comments"
                      >
                        {openComments.map((comment) => (
                          <ReviewCommentButton
                            key={comment.id}
                            comment={comment}
                            onAttach={() => attachComment(comment)}
                          />
                        ))}
                      </div>
                    ) : null}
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
                        onToggleCompare={() =>
                          setPreview({
                            ...activePreview,
                            againstId: null,
                            compare: !activePreview.compare,
                          })
                        }
                        plugins={diffPlugins}
                        snapshot={previewSnapshot}
                      />
                    ) : paneMode === 'edit' ? (
                      <>
                        <SuggestionReviewBar />
                        <div className="min-h-0 flex-1 overflow-y-auto">
                          {content}
                        </div>
                      </>
                    ) : (
                      <div className="min-h-0 flex-1 overflow-y-auto p-3">
                        <TurnDiff
                          after={docs[active.id] ?? active.document}
                          before={baselines[active.id] ?? active.document}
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
        'min-h-full px-5 py-5 ps-10 text-[15px] leading-7 outline-none sm:px-10 sm:py-8 sm:ps-12',
        '[&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-6 [&_h3]:mb-1 [&_h3]:text-[15px] [&_h3]:font-semibold [&_p]:mb-2.5',
        TRACKED_COLORS,
        className
      )}
    />
  );
}

function TurnDiff({
  after,
  before,
  plugins,
}: {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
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
      defaultView="unified"
      identity="authoritative"
      plugins={plugins}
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
            variant="ghost"
          >
            Compare
          </Button>
          <Button
            className="h-7 gap-1 px-2 text-xs"
            data-slot="artifact-preview-restore"
            onClick={onRestore}
            size="sm"
            variant="outline"
          >
            <RotateCcwIcon className="size-3" />
            Restore
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {compare ? (
          <div className="flex flex-col gap-2">
            {designDiffs.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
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
              defaultView="unified"
              identity="authoritative"
              plugins={plugins}
            />
          </div>
        ) : (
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
        )}
      </div>
    </div>
  );
}

function TierSelector({
  cap,
  onRequest,
  tier,
}: {
  cap: AgentPermissionTier;
  onRequest: (tier: AgentPermissionTier) => void;
  tier: AgentPermissionTier;
}) {
  return (
    <div
      aria-label="Agent permission"
      className={SEGMENT_GROUP}
      data-slot="agent-permission-tier"
      role="radiogroup"
    >
      {TIERS.map((option) => {
        const locked = permissionTierRank(option) > permissionTierRank(cap);

        return (
          <button
            key={option}
            aria-checked={option === tier}
            aria-disabled={locked || undefined}
            className={cn(SEGMENT, locked && 'text-muted-foreground/60')}
            data-locked={locked || undefined}
            data-state={option === tier ? 'on' : 'off'}
            onClick={() => onRequest(option)}
            role="radio"
            title={locked ? 'Locked by workspace policy' : TIER_HINT[option]}
            type="button"
          >
            {locked ? <LockIcon className="size-3" /> : null}
            <span className="sm:hidden">{TIER_SHORT_LABEL[option]}</span>
            <span className="hidden sm:inline">{TIER_LABEL[option]}</span>
          </button>
        );
      })}
    </div>
  );
}

function CheckpointMenu({
  checkpoints,
  onRewind,
  title,
}: {
  checkpoints: readonly ArtifactCheckpoint[];
  onRewind: (checkpointId: string) => void;
  title: string;
}) {
  const [open, setOpen] = React.useState(false);
  const latest = checkpoints.at(-1)?.id;

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Turn checkpoints"
          className="h-8 gap-1.5 px-2 text-xs"
          size="sm"
          variant="outline"
        >
          <RotateCcwIcon className="size-3.5" />
          <span className="hidden sm:inline">Turns</span>
          <span className="text-muted-foreground tabular-nums">
            {checkpoints.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 p-1.5"
        data-slot="agent-checkpoint-list"
      >
        <p className="truncate px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
          Checkpoints · {title}
        </p>
        <ol className="flex max-h-72 flex-col overflow-y-auto">
          {[...checkpoints].reverse().map((checkpoint) => (
            <li
              key={checkpoint.id}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60"
              data-state={checkpoint.id === latest ? 'latest' : 'past'}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">
                  {checkpoint.label}
                </span>
                <span className="text-xs text-muted-foreground">
                  {TIER_LABEL[checkpoint.permissionTier]} · v
                  {checkpoint.version}
                  {checkpoint.id === latest ? ' · latest' : ''}
                </span>
              </span>
              <Button
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => {
                  onRewind(checkpoint.id);
                  setOpen(false);
                }}
                size="sm"
                variant="ghost"
              >
                <RotateCcwIcon className="size-3" />
                Rewind
              </Button>
            </li>
          ))}
        </ol>
      </PopoverContent>
    </Popover>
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
      className="inline-flex max-w-72 shrink-0 items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-xs transition-colors hover:bg-muted"
      data-slot="agent-review-comment"
      onClick={onAttach}
      title={`Quote in chat: ${comment.quote}`}
      type="button"
    >
      <MessageSquareTextIcon className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
      <span className="shrink-0 font-medium">
        {author?.name ?? comment.authorId}
      </span>
      {comment.lineStart === undefined ? null : (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          L{comment.lineStart}
        </span>
      )}
      <span className="min-w-0 truncate text-muted-foreground">
        {truncate(comment.body, 32)}
      </span>
    </button>
  );
}

function WorkspaceMessage({
  activeArtifactId,
  checkpoint,
  liveCheckpointId,
  message,
  onDecide,
  onOpen,
  onPreview,
  onToggleBookmark,
  previewId,
  titles,
}: {
  activeArtifactId: string;
  checkpoint?: ArtifactCheckpoint;
  liveCheckpointId?: string;
  message: AgentWorkspaceMessage;
  onDecide: (action: 'accept' | 'reject') => void;
  onOpen: (artifactId: string) => void;
  onPreview: (checkpointId: string) => void;
  onToggleBookmark: (checkpointId: string) => void;
  previewId: string | null;
  titles: Readonly<Record<string, string>>;
}) {
  if (message.role === 'event') {
    return (
      <div
        className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground"
        data-role="event"
        data-slot="agent-workspace-message"
        role="note"
      >
        <RotateCcwIcon className="size-3 shrink-0" />
        {message.text}
      </div>
    );
  }

  if (message.role === 'user') {
    return (
      <div
        className="flex max-w-[88%] min-w-0 flex-col items-end gap-1.5 self-end"
        data-role="user"
        data-slot="agent-workspace-message"
      >
        {message.comments?.map((comment) => (
          <CommentChip key={comment.id} comment={comment} />
        ))}
        {message.text ? (
          <div className="rounded-2xl rounded-ee-sm bg-primary px-3.5 py-2 text-sm leading-6 text-primary-foreground">
            {message.text}
          </div>
        ) : null}
      </div>
    );
  }

  const { turn } = message;

  return (
    <div
      className="flex gap-2.5"
      data-role="agent"
      data-slot="agent-workspace-message"
      data-state={turn?.status}
    >
      <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
        <PlateAiIcon className="size-3.5" />
      </div>
      <div className="min-w-0 flex-1 pt-0.5 text-sm leading-6">
        <p>{message.text}</p>
        {turn ? (
          <TurnStatus
            active={turn.artifactId === activeArtifactId}
            onDecide={onDecide}
            onOpen={() => onOpen(turn.artifactId)}
            title={titles[turn.artifactId] ?? 'the artifact'}
            turn={turn}
          />
        ) : null}
        {checkpoint ? (
          <ArtifactVersionPills
            className="mt-1.5"
            liveId={liveCheckpointId}
            onSelect={onPreview}
            onToggleBookmark={onToggleBookmark}
            previewId={previewId}
            versions={[checkpoint]}
          />
        ) : null}
      </div>
    </div>
  );
}

function TurnStatus({
  active,
  onDecide,
  onOpen,
  title,
  turn,
}: {
  active: boolean;
  onDecide: (action: 'accept' | 'reject') => void;
  onOpen: () => void;
  title: string;
  turn: AgentWorkspaceTurn;
}) {
  const row =
    'mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground';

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

  if (turn.status === 'approval') {
    return active ? (
      <div className={row}>
        <Button
          className="h-7 gap-1 px-2.5 text-xs"
          onClick={() => onDecide('accept')}
          size="sm"
        >
          <CheckIcon className="size-3.5" />
          Approve turn
        </Button>
        <Button
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onDecide('reject')}
          size="sm"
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
