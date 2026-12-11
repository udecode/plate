'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  DiffIcon,
  EyeIcon,
  FileTextIcon,
  GitBranchIcon,
  LinkIcon,
  LockIcon,
  PencilLineIcon,
  StarIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  NodeApi,
  type Path,
  type Point,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type Editor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
  ARTIFACT_AUTHOR_ID,
  ARTIFACT_TITLE,
  cloneBlocks,
  createFollowUpRevision,
  decodeForkHash,
  DEFAULT_ACTIVE_REVISION_ID,
  DEFAULT_BOOKMARKS,
  defaultDiffBase,
  diffRevisions,
  encodeForkHash,
  findRevision,
  FOLLOW_UP_PROMPTS,
  type ForkBlock,
  type ForkRevision,
  nextRevisionLabel,
  projectShared,
  type RevisionDiff,
  SEED_REVISIONS,
  stepRevision,
  toggleBookmark,
} from '@/previews/artifact-fork-remix/artifact-fork-remix-engine';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

type ChatEntry = Readonly<{
  id: string;
  revisionId?: string;
  role: 'assistant' | 'author' | 'event' | 'viewer';
  text: string;
}>;

type ForkSession = Readonly<{
  dirty: boolean;
  key: number;
  sourceId: string;
  value: EditorDocumentValue;
}>;

const DRAFT_ID = 'draft';
const LINK_ID = 'link';
const VIEWER_ID = 'you';

const USERS: Readonly<Record<string, UserProfile>> = {
  [ARTIFACT_AUTHOR_ID]: { id: ARTIFACT_AUTHOR_ID, name: 'Maya Chen' },
  [VIEWER_ID]: { id: VIEWER_ID, name: 'You' },
};

const PLUGINS = [...BasicNodesKit, AuthoredPlugin, ...SuggestionKit];

const SEED_CHAT: readonly ChatEntry[] = [
  {
    id: 'm1',
    role: 'author',
    text: 'Draft a Q3 launch brief for Realtime Sync: rollout, SLA and pricing.',
  },
  {
    id: 'm2',
    revisionId: 'v1',
    role: 'assistant',
    text: 'First pass is up with a staged rollout and pricing. I kept your margin note and flagged it internal.',
  },
  {
    id: 'm3',
    role: 'author',
    text: 'Tighten the SLA and drop the polling fallback. Four weeks max.',
  },
  {
    id: 'm4',
    revisionId: 'v2',
    role: 'assistant',
    text: 'SLA is 99.95% on Durable Objects, polling is gone, and the rollout fits in 4 weeks.',
  },
  {
    id: 'm5',
    role: 'author',
    text: 'Final pass: add the self-hosted guarantee and clean up pricing.',
  },
  {
    id: 'm6',
    revisionId: 'v3',
    role: 'assistant',
    text: 'Final brief is ready. Self-hosted gets a zero-PII guarantee and pricing reads tier by tier.',
  },
];

const SEGMENT =
  'inline-flex h-full shrink-0 items-center gap-1 rounded-md border border-transparent px-1.5 sm:px-2 text-xs font-medium text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:border-zinc-500 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:border-zinc-400';

// Insertions read green and deletions red regardless of the author color.
const TRACKED_COLORS = [
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_16%,transparent)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:whitespace-normal!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/12!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-700/75!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]:hover]:bg-rose-500/20!',
  'dark:[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-300)]!',
  'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300!',
  'dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-300/75!',
].join(' ');

const INTERNAL_NOTE_BASE =
  '[&_blockquote]:my-6 [&_blockquote]:rounded-s-none [&_blockquote]:rounded-e-md [&_blockquote]:border-s-2 [&_blockquote]:py-2.5 [&_blockquote]:ps-4 [&_blockquote]:pe-3 [&_blockquote]:text-sm [&_blockquote]:leading-6 [&_blockquote]:not-italic [&_blockquote]:transition-[opacity,border-color,background-color,color] [&_blockquote]:duration-200 [&_blockquote]:before:mb-0.5 [&_blockquote]:before:block [&_blockquote]:before:text-[10px] [&_blockquote]:before:font-semibold [&_blockquote]:before:tracking-wider [&_blockquote]:before:uppercase [&_blockquote_p]:mb-0!';

const INTERNAL_NOTE_ACTIVE =
  "[&_blockquote]:border-amber-500/70 [&_blockquote]:bg-amber-500/8 [&_blockquote]:text-amber-900 [&_blockquote]:before:text-amber-700 [&_blockquote]:before:content-['Internal_·_workspace_only'] dark:[&_blockquote]:text-amber-200 dark:[&_blockquote]:before:text-amber-300";

const INTERNAL_NOTE_REDACTED =
  "[&_blockquote]:border-dashed [&_blockquote]:border-emerald-600/50 [&_blockquote]:bg-muted/50 [&_blockquote]:text-muted-foreground [&_blockquote]:before:text-emerald-700 [&_blockquote]:before:content-['Internal_·_hidden_from_shared_link'] [&_blockquote_p]:line-through [&_blockquote_p]:decoration-muted-foreground/60 dark:[&_blockquote]:border-emerald-400/40 dark:[&_blockquote]:before:text-emerald-300";

const subscribeToHash = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);

  return () => window.removeEventListener('hashchange', onChange);
};

const toNode = (block: ForkBlock, index: number) => {
  if (block.kind === 'note') {
    return {
      children: [
        {
          children: [{ text: block.text }],
          id: `${block.id}-text`,
          type: 'paragraph',
        },
      ],
      id: block.id,
      type: 'blockquote',
    };
  }
  if (block.kind === 'heading') {
    return {
      children: [{ text: block.text }],
      id: block.id,
      level: index === 0 ? 2 : 3,
      type: 'heading',
    };
  }

  return { children: [{ text: block.text }], id: block.id, type: 'paragraph' };
};

const toDocument = (blocks: readonly ForkBlock[]): EditorDocumentValue => ({
  children: blocks.map(toNode),
});

const toBlock = (node: Descendant, index: number): ForkBlock => {
  const element = ElementApi.isElement(node) ? node : null;
  const id = typeof element?.id === 'string' ? element.id : `block-${index}`;
  const text = NodeApi.string(node);

  if (element?.type === 'blockquote') {
    return { id, internal: true, kind: 'note', text };
  }
  if (element?.type === 'heading') return { id, kind: 'heading', text };

  return { id, kind: 'paragraph', text };
};

const toBlocks = (value: EditorDocumentValue) => value.children.map(toBlock);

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

const splitEdgeSpace = (text: string) => {
  const lead = /^\s*/u.exec(text)?.[0] ?? '';
  const rest = text.slice(lead.length);
  const trail = /\s*$/u.exec(rest)?.[0] ?? '';
  const core = rest.slice(0, rest.length - trail.length);

  return { core, lead, trail };
};

/** Writes a base → target revision diff into the editor as one tracked proposal. */
const proposeDiff = (editor: Editor, diff: RevisionDiff) => {
  const view = createEditorView(editor, { authorId: ARTIFACT_AUTHOR_ID });
  const insertAt = (
    blockId: string,
    offset: number,
    text: string,
    proposed: boolean
  ) => {
    view.update((tx) => {
      tx.history.skip();
      if (proposed) {
        tx.plugin(AuthoredPlugin).propose({
          changeId: 'revision-diff',
          data: { reason: 'Revision diff' },
        });
      }
      const current = tx.nodes.byId(blockId);
      const at = current ? pointIn(current.node, current.path, offset) : null;

      if (at) tx.text.insert(text, { at });
    });
  };
  const deleteRange = (
    blockId: string,
    start: number,
    end: number,
    proposed: boolean
  ) => {
    view.update((tx) => {
      tx.history.skip();
      if (proposed) {
        tx.plugin(AuthoredPlugin).propose({
          changeId: 'revision-diff',
          data: { reason: 'Revision diff' },
        });
      }
      const current = tx.nodes.byId(blockId);
      const anchor = current
        ? pointIn(current.node, current.path, start)
        : null;
      const focus = current ? pointIn(current.node, current.path, end) : null;

      if (anchor && focus) tx.text.delete({ at: { anchor, focus } });
    });
  };

  let previousId: string | null = null;

  diff.blocks.forEach((item, index) => {
    if (item.status === 'added') {
      view.update((tx) => {
        tx.history.skip();
        tx.plugin(AuthoredPlugin).propose({
          changeId: 'revision-diff',
          data: { reason: 'Revision diff' },
        });
        const previous = previousId ? tx.nodes.byId(previousId) : null;

        tx.nodes.insert(toNode(item.block, index), {
          at: [previous ? (previous.path[0] ?? -1) + 1 : 0],
        });
      });
    } else if (item.status === 'removed') {
      view.update((tx) => {
        tx.history.skip();
        tx.plugin(AuthoredPlugin).propose({
          changeId: 'revision-diff',
          data: { reason: 'Revision diff' },
        });
        const entry = tx.nodes.byId(item.block.id);

        if (entry) tx.nodes.remove({ at: entry.path });
      });
    } else if (item.status === 'changed') {
      // End to start, so earlier offsets stay valid.
      for (const hunk of item.hunks.toReversed()) {
        if (!hunk.deleteText && hunk.insertText) {
          const { core, lead, trail } = splitEdgeSpace(hunk.insertText);

          if (trail) insertAt(item.block.id, hunk.start, trail, false);
          if (core) insertAt(item.block.id, hunk.start, core, true);
          if (lead) insertAt(item.block.id, hunk.start, lead, false);
        } else if (hunk.deleteText && !hunk.insertText) {
          const { core, lead, trail } = splitEdgeSpace(hunk.deleteText);
          const coreStart = hunk.start + lead.length;
          const coreEnd = hunk.end - trail.length;

          if (trail) deleteRange(item.block.id, coreEnd, hunk.end, false);
          if (core) deleteRange(item.block.id, coreStart, coreEnd, true);
        } else {
          view.update((tx) => {
            tx.history.skip();
            tx.plugin(AuthoredPlugin).propose({
              changeId: 'revision-diff',
              data: { reason: 'Revision diff' },
            });
            const current = tx.nodes.byId(item.block.id);

            if (!current || !ElementApi.isElement(current.node)) return;

            const anchor = pointIn(current.node, current.path, hunk.start);
            const focus = pointIn(current.node, current.path, hunk.end);

            if (!anchor || !focus) return;
            if (hunk.deleteText) tx.text.delete({ at: { anchor, focus } });
            if (hunk.insertText) {
              tx.text.insert(hunk.insertText, { at: anchor });
            }
          });
        }
      }
    }
    previousId = item.block.id;
  });
};

function ArtifactEditor({
  blocks,
  diff,
  editable,
  label,
  onValueChange,
  redacting,
}: {
  blocks: readonly ForkBlock[];
  diff?: RevisionDiff;
  editable: boolean;
  label: string;
  onValueChange?: (value: EditorDocumentValue) => void;
  redacting?: boolean;
}) {
  const editor = useCreateEditor({
    initialValue: toDocument(blocks),
    plugins: PLUGINS,
    userId: VIEWER_ID,
  });
  const proposed = React.useRef(false);

  React.useEffect(() => {
    if (!diff || proposed.current) return;
    proposed.current = true;
    proposeDiff(editor, diff);
  }, [diff, editor]);

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => onValueChange?.(value)}
    >
      <EditorContent
        aria-label={label}
        autoFocus={editable}
        className={cn(
          'min-h-full px-6 py-6 text-[15px] leading-7 outline-none sm:px-12 sm:py-10',
          '[&_h2]:mb-4 [&_h2]:text-[28px] [&_h2]:leading-tight [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-7 [&_h3]:mb-1.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:tracking-wide [&_h3]:text-muted-foreground [&_h3]:uppercase [&_p]:mb-2.5',
          TRACKED_COLORS,
          INTERNAL_NOTE_BASE,
          redacting ? INTERNAL_NOTE_REDACTED : INTERNAL_NOTE_ACTIVE
        )}
        readOnly={!editable}
      />
    </EditorRoot>
  );
}

function BookmarkStar({
  bookmarked,
  className,
  label,
  onToggle,
}: {
  bookmarked: boolean;
  className?: string;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      aria-label={
        bookmarked ? `Remove bookmark from ${label}` : `Bookmark ${label}`
      }
      aria-pressed={bookmarked}
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:text-amber-500',
        className
      )}
      data-slot="artifact-fork-bookmark"
      data-state={bookmarked ? 'on' : 'off'}
      onClick={onToggle}
      type="button"
    >
      <StarIcon className={cn('size-3.5', bookmarked && 'fill-current')} />
    </button>
  );
}

function VersionCard({
  active,
  bookmarked,
  icon,
  onScrub,
  onToggleBookmark,
  revision,
}: {
  active: boolean;
  bookmarked: boolean;
  icon?: React.ReactNode;
  onScrub: () => void;
  onToggleBookmark?: () => void;
  revision: ForkRevision;
}) {
  return (
    <div
      className="group/version flex w-full max-w-72 items-center gap-1 rounded-lg border bg-background p-1 shadow-xs transition-[border-color,box-shadow] hover:border-foreground/20 data-[state=active]:border-primary/50 data-[state=active]:ring-2 data-[state=active]:ring-primary/15"
      data-slot="artifact-fork-version-card"
      data-state={active ? 'active' : 'idle'}
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={onScrub}
        type="button"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground group-data-[state=active]/version:bg-primary group-data-[state=active]/version:text-primary-foreground">
          {icon ?? <FileTextIcon className="size-3.5" />}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium text-foreground">
            {revision.label} · {revision.summary}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {active ? 'Showing in the brief' : 'Open in the brief'}
          </span>
        </span>
      </button>
      {onToggleBookmark ? (
        <BookmarkStar
          bookmarked={bookmarked}
          label={revision.label}
          onToggle={onToggleBookmark}
        />
      ) : null}
    </div>
  );
}

/**
 * Chat beside a shared Plate artifact with a version scrubber, bookmarks,
 * tracked word diffs between any two revisions, a redacted `#fork=` share
 * link, and one-click remix into a viewer-local editable copy.
 */
export function ArtifactForkRemixWorkspace({
  className,
}: {
  className?: string;
}) {
  const [ownRevisions, setRevisions] = React.useState(SEED_REVISIONS);
  const [chosenViewId, setViewId] = React.useState<string | null>(null);
  const [bookmarks, setBookmarks] = React.useState(DEFAULT_BOOKMARKS);
  const [ownChat, setChat] = React.useState(SEED_CHAT);
  const [fork, setFork] = React.useState<ForkSession | null>(null);
  const [diffOn, setDiffOn] = React.useState(true);
  const [diffBaseId, setDiffBaseId] = React.useState<string | null>(null);
  const [stripInternal, setStripInternal] = React.useState(true);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [previewShared, setPreviewShared] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [prompt, setPrompt] = React.useState('');
  const [pane, setPane] = React.useState<'artifact' | 'chat'>('artifact');
  const ids = React.useId();
  const seq = React.useRef(0);
  const chatEnd = React.useRef<HTMLDivElement>(null);

  const pageHash = React.useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash,
    () => ''
  );
  const linked = React.useMemo(() => {
    const snapshot = decodeForkHash(pageHash);

    if (!snapshot) return null;

    const revision: ForkRevision = {
      authorId: ARTIFACT_AUTHOR_ID,
      blocks: snapshot.blocks,
      id: LINK_ID,
      label: 'Link',
      parentId: null,
      summary: `Shared ${snapshot.label}`,
    };
    const entry: ChatEntry = {
      id: 'link-opened',
      revisionId: LINK_ID,
      role: 'event',
      text: `Opened a shared link to ${snapshot.title} · ${snapshot.label}`,
    };

    return { entry, revision };
  }, [pageHash]);
  const revisions = linked ? [...ownRevisions, linked.revision] : ownRevisions;
  const viewId =
    chosenViewId ?? (linked ? LINK_ID : DEFAULT_ACTIVE_REVISION_ID);
  const chat = linked
    ? [
        ...ownChat.slice(0, SEED_CHAT.length),
        linked.entry,
        ...ownChat.slice(SEED_CHAT.length),
      ]
    : ownChat;

  React.useEffect(() => {
    if (!copied) return undefined;

    const timer = window.setTimeout(() => setCopied(false), 1600);

    return () => window.clearTimeout(timer);
  }, [copied]);

  const hasFork = fork !== null;

  React.useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'end' });
  }, [chat.length, hasFork]);

  const onDraft = viewId === DRAFT_ID && fork !== null;
  const revision =
    findRevision(revisions, viewId) ?? revisions.at(-1) ?? SEED_REVISIONS[0];
  const source = fork ? findRevision(revisions, fork.sourceId) : undefined;
  const viewBlocks = onDraft && fork ? toBlocks(fork.value) : revision.blocks;
  const viewLabel = onDraft ? 'Your remix' : revision.label;
  const target =
    onDraft && fork ? { id: DRAFT_ID, parentId: fork.sourceId } : revision;
  const bases = revisions.filter((item) => item.id !== target.id);
  const base =
    (diffBaseId ? findRevision(bases, diffBaseId) : undefined) ??
    defaultDiffBase(revisions, target);
  const diff =
    diffOn && base ? diffRevisions(base.blocks, viewBlocks) : undefined;
  const shared = projectShared(viewBlocks, { stripInternal });
  const hash = encodeForkHash({
    blocks: shared.blocks,
    label: viewLabel,
    title: ARTIFACT_TITLE,
    v: 1,
  });
  const internalCount = viewBlocks.filter((block) => block.internal).length;
  const isBookmarked = (id: string) => bookmarks.includes(id);
  const star = (id: string, label: string) =>
    isBookmarked(id) ? `${label} ★` : label;

  const nextId = (prefix: string) => {
    seq.current += 1;

    return `${prefix}-${seq.current}`;
  };

  const scrub = (id: string) => {
    setViewId(id);
    setDiffBaseId(null);
    setPreviewShared(false);
    setPane('artifact');
  };

  const startFork = (blocks: readonly ForkBlock[], sourceId: string) => {
    setFork((current) => ({
      dirty: false,
      key: (current?.key ?? 0) + 1,
      sourceId,
      value: toDocument(cloneBlocks(blocks)),
    }));
    setViewId(DRAFT_ID);
    setDiffOn(false);
    setPreviewShared(false);
  };

  const remix = () => {
    startFork(revision.blocks, revision.id);
    setPane('artifact');
  };

  const saveSnapshot = () => {
    if (!fork) return;

    const label = nextRevisionLabel(revisions);
    const saved: ForkRevision = {
      authorId: VIEWER_ID,
      blocks: toBlocks(fork.value),
      id: label,
      label,
      parentId: fork.sourceId,
      summary: 'Your edits',
    };

    setRevisions((list) => [...list, saved]);
    setFork({ ...fork, dirty: false, sourceId: saved.id });
    setChat((list) => [
      ...list,
      {
        id: nextId('saved'),
        revisionId: saved.id,
        role: 'event',
        text: `You saved ${label} from your remix.`,
      },
    ]);
  };

  const sendFollowUp = (text: string) => {
    const trimmed = text.trim();

    if (!trimmed) return;

    const next = createFollowUpRevision(revisions, {
      authorId: VIEWER_ID,
      blocks: viewBlocks,
      parentId: onDraft && fork ? fork.sourceId : revision.id,
      prompt: trimmed,
    });

    setRevisions((list) => [...list, next]);
    setChat((list) => [
      ...list,
      { id: nextId('ask'), role: 'viewer', text: trimmed },
      {
        id: nextId('reply'),
        revisionId: next.id,
        role: 'assistant',
        text: `Done. ${next.label} has the change; every earlier revision stays as it was.`,
      },
    ]);
    setPrompt('');
    setDiffBaseId(null);
    if (onDraft) {
      startFork(next.blocks, next.id);
    } else {
      setViewId(next.id);
      setPreviewShared(false);
    }
  };

  const copyLink = async () => {
    const url = `${window.location.origin}${window.location.pathname}${hash}`;

    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const editorKey = previewShared
    ? `shared:${viewId}:${stripInternal}:${fork?.key ?? 0}`
    : diff && base
      ? `diff:${base.id}:${viewId}:${fork?.key ?? 0}:${revisions.length}`
      : onDraft && fork
        ? `draft:${fork.key}`
        : `view:${viewId}`;

  const status = previewShared
    ? {
        icon: <EyeIcon className="size-3" />,
        state: 'shared',
        text: `Shared view · ${star(viewId, viewLabel)}`,
      }
    : onDraft
      ? {
          icon: <PencilLineIcon className="size-3" />,
          state: 'remixed',
          text: 'Remixed · Editable',
        }
      : {
          icon: <LockIcon className="size-3" />,
          state: 'read-only',
          text: `Read-only · ${star(revision.id, revision.label)}`,
        };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <div
        className={cn(
          'flex h-full min-h-0 w-full flex-col bg-background md:flex-row',
          className
        )}
        data-slot="artifact-fork-remix"
      >
        <div className="flex shrink-0 items-center gap-1 border-b p-2 md:hidden">
          <div className="inline-flex h-8 w-full rounded-lg border bg-muted p-0.5">
            {(['chat', 'artifact'] as const).map((item) => (
              <button
                key={item}
                className={cn(SEGMENT, 'flex-1 justify-center')}
                data-state={pane === item ? 'on' : 'off'}
                onClick={() => setPane(item)}
                type="button"
              >
                {item === 'chat' ? 'Chat' : 'Brief'}
              </button>
            ))}
          </div>
        </div>

        <aside
          className={cn(
            'min-h-0 flex-1 flex-col border-e bg-muted/20 md:flex md:w-[34%] md:max-w-[420px] md:flex-none',
            pane === 'chat' ? 'flex' : 'hidden'
          )}
          data-slot="artifact-fork-chat"
        >
          <header className="flex min-h-14 items-center gap-2.5 border-b px-3.5 py-2">
            <span className="flex size-8 items-center justify-center rounded-full bg-violet-500/15 text-xs font-semibold text-violet-700 dark:text-violet-300">
              MC
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">Maya Chen</div>
              <div className="truncate text-xs text-muted-foreground">
                Shared {ARTIFACT_TITLE} · {revisions.length} revisions
              </div>
            </div>
          </header>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
            {chat.map((entry) => {
              const pill = entry.revisionId
                ? findRevision(revisions, entry.revisionId)
                : undefined;
              const card = pill ? (
                <VersionCard
                  active={!onDraft && viewId === pill.id}
                  bookmarked={isBookmarked(pill.id)}
                  onScrub={() => scrub(pill.id)}
                  onToggleBookmark={() =>
                    setBookmarks((list) => toggleBookmark(list, pill.id))
                  }
                  revision={pill}
                />
              ) : null;

              if (entry.role === 'event') {
                return (
                  <div
                    key={entry.id}
                    className="flex flex-col items-center gap-2"
                    data-slot="artifact-fork-event"
                  >
                    <span className="text-center text-xs text-muted-foreground">
                      {entry.text}
                    </span>
                    {card}
                  </div>
                );
              }

              if (entry.role === 'assistant') {
                return (
                  <Message key={entry.id}>
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center text-foreground">
                      <PlateAiIcon className="size-6" />
                    </span>
                    <MessageContent className="gap-2">
                      <p className="text-sm leading-relaxed text-foreground">
                        {entry.text}
                      </p>
                      {card}
                    </MessageContent>
                  </Message>
                );
              }

              return (
                <Message key={entry.id} align="end">
                  <MessageContent className="items-end gap-1">
                    <span className="px-1 text-xs text-muted-foreground">
                      {entry.role === 'author' ? 'Maya' : 'You'}
                    </span>
                    <Bubble align="end" variant="secondary">
                      <BubbleContent>{entry.text}</BubbleContent>
                    </Bubble>
                  </MessageContent>
                </Message>
              );
            })}
            {fork ? (
              <div
                className="flex flex-col items-start gap-1.5 ps-8"
                data-slot="artifact-fork-remix-entry"
              >
                <VersionCard
                  active={onDraft}
                  bookmarked={false}
                  icon={<GitBranchIcon className="size-3.5" />}
                  onScrub={() => scrub(DRAFT_ID)}
                  revision={{
                    authorId: VIEWER_ID,
                    blocks: toBlocks(fork.value),
                    id: DRAFT_ID,
                    label: 'Your remix',
                    parentId: fork.sourceId,
                    summary: source
                      ? `Forked from ${source.label}`
                      : 'Editable copy',
                  }}
                />
              </div>
            ) : null}
            <div ref={chatEnd} />
          </div>

          <form
            className="space-y-1.5 border-t bg-background/60 p-2.5"
            data-slot="artifact-fork-composer"
            onSubmit={(event) => {
              event.preventDefault();
              sendFollowUp(prompt);
            }}
          >
            <div className="flex flex-wrap gap-1.5">
              {FOLLOW_UP_PROMPTS.map((item) => (
                <button
                  key={item}
                  className="rounded-full border bg-background px-2.5 py-1 text-xs text-muted-foreground transition-colors outline-none hover:border-foreground/20 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => sendFollowUp(item)}
                  type="button"
                >
                  {item}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Ask for a follow-up"
                className="h-9"
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={`Ask for a change to ${onDraft ? 'your remix' : revision.label}`}
                value={prompt}
              />
              <Button
                aria-label="Send"
                className="size-9 shrink-0"
                disabled={!prompt.trim()}
                size="icon"
                type="submit"
              >
                <ArrowUpIcon />
              </Button>
            </div>
          </form>
        </aside>

        <main
          className={cn(
            'min-h-0 min-w-0 flex-1 flex-col',
            pane === 'artifact' ? 'flex' : 'hidden md:flex'
          )}
          data-slot="artifact-fork-canvas"
        >
          <div
            className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2.5 py-2 sm:gap-2 sm:px-4 md:min-h-14"
            data-slot="artifact-fork-toolbar"
          >
            <FileTextIcon className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
            <span className="hidden truncate text-sm font-medium lg:inline">
              {ARTIFACT_TITLE}
            </span>
            <div
              aria-label="Revisions"
              className="inline-flex h-8 min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg border bg-muted p-0.5"
              data-slot="artifact-fork-scrubber"
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                  return;
                }
                event.preventDefault();

                const delta = event.key === 'ArrowLeft' ? -1 : 1;
                const next = onDraft
                  ? delta < 0
                    ? revisions.at(-1)
                    : undefined
                  : stepRevision(revisions, viewId, delta);

                if (next) scrub(next.id);
              }}
              role="toolbar"
              tabIndex={-1}
            >
              {revisions.map((item) => (
                <button
                  key={item.id}
                  aria-pressed={!onDraft && viewId === item.id}
                  className={SEGMENT}
                  data-state={!onDraft && viewId === item.id ? 'on' : 'off'}
                  onClick={() => scrub(item.id)}
                  title={`${item.label} · ${item.summary}`}
                  type="button"
                >
                  {item.label}
                  {isBookmarked(item.id) ? (
                    <StarIcon className="size-3 fill-amber-500 text-amber-500" />
                  ) : null}
                </button>
              ))}
              {fork ? (
                <button
                  aria-pressed={onDraft}
                  className={cn(
                    SEGMENT,
                    'text-emerald-700 dark:text-emerald-300'
                  )}
                  data-state={onDraft ? 'on' : 'off'}
                  onClick={() => scrub(DRAFT_ID)}
                  type="button"
                >
                  <GitBranchIcon className="size-3" />
                  Remix
                </button>
              ) : null}
            </div>
            {onDraft ? null : (
              <BookmarkStar
                bookmarked={isBookmarked(revision.id)}
                className="size-8"
                label={revision.label}
                onToggle={() =>
                  setBookmarks((list) => toggleBookmark(list, revision.id))
                }
              />
            )}

            <Popover onOpenChange={setShareOpen} open={shareOpen}>
              <PopoverAnchor asChild>
                <div className="ms-auto flex items-center gap-1 sm:gap-1.5">
                  <Button
                    aria-pressed={diffOn}
                    className={cn(
                      'max-sm:px-2',
                      diffOn &&
                        'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-xs hover:bg-emerald-100/80 hover:text-emerald-950 dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-200 dark:hover:bg-emerald-500/25'
                    )}
                    data-state={diffOn ? 'on' : 'off'}
                    disabled={!base}
                    onClick={() => {
                      setDiffOn((on) => !on);
                      setPreviewShared(false);
                    }}
                    size="sm"
                    variant={diffOn ? 'outline' : 'ghost'}
                  >
                    <DiffIcon />
                    Diff
                  </Button>

                  <PopoverTrigger asChild>
                    <Button
                      aria-label="Share"
                      className={cn(
                        'max-sm:size-8 max-sm:px-0',
                        shareOpen &&
                          'border-zinc-500 bg-background text-foreground shadow-xs hover:bg-muted/50 dark:border-zinc-400'
                      )}
                      size="sm"
                      variant={shareOpen ? 'outline' : 'ghost'}
                    >
                      <LinkIcon />
                      <span className="hidden sm:inline">Share</span>
                    </Button>
                  </PopoverTrigger>

                  {onDraft ? (
                    <span
                      className="inline-flex h-8 min-w-26 items-center justify-center gap-1.5 rounded-md bg-emerald-700 px-3 text-sm font-medium text-white dark:bg-emerald-600"
                      data-slot="artifact-fork-remixed"
                      role="status"
                    >
                      <CheckIcon className="size-4" />
                      Remixed
                    </span>
                  ) : (
                    <Button
                      className="min-w-26 justify-center"
                      onClick={remix}
                      size="sm"
                      variant="default"
                    >
                      <GitBranchIcon />
                      Remix
                    </Button>
                  )}
                </div>
              </PopoverAnchor>
              <PopoverContent
                align="end"
                className="w-80 space-y-3 p-3"
                data-slot="artifact-fork-share"
              >
                <div>
                  <div className="text-sm font-medium">
                    Share {onDraft ? 'your remix' : revision.label}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Anyone with the link opens a read-only copy they can remix.
                  </p>
                </div>
                <label
                  className="flex items-center justify-between gap-3 text-sm"
                  htmlFor={`${ids}-strip`}
                >
                  Strip internal note
                  <Switch
                    checked={stripInternal}
                    className="border-zinc-500 data-[state=unchecked]:bg-zinc-500 dark:border-zinc-400 dark:data-[state=unchecked]:bg-zinc-500"
                    id={`${ids}-strip`}
                    onCheckedChange={setStripInternal}
                  />
                </label>
                <div
                  className={cn(
                    'flex items-center gap-2 rounded-md px-2.5 py-2 text-xs',
                    stripInternal
                      ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                      : 'bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  )}
                  data-slot="artifact-fork-redaction"
                  data-state={stripInternal ? 'stripped' : 'included'}
                >
                  {stripInternal ? (
                    <LockIcon className="size-3.5 shrink-0" />
                  ) : (
                    <TriangleAlertIcon className="size-3.5 shrink-0" />
                  )}
                  <span className="flex-1">
                    {stripInternal
                      ? shared.strippedCount > 0
                        ? `${shared.strippedCount === 1 ? 'Internal note' : `${shared.strippedCount} internal notes`} removed from shared link`
                        : 'No internal notes in this revision'
                      : internalCount > 0
                        ? `${internalCount === 1 ? 'Includes internal note' : `Includes ${internalCount} internal notes`} in shared link`
                        : 'No internal notes in this revision'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs text-muted-foreground">
                    {`plate.app/s/q3-${hash.slice(6, 10).toLowerCase()}`}
                  </code>
                  <Button onClick={copyLink} size="sm" variant="outline">
                    {copied ? <CheckIcon /> : <CopyIcon />}
                    {copied ? 'Copied' : 'Copy link'}
                  </Button>
                </div>
                <label
                  className="flex items-center justify-between gap-3 border-t pt-3 text-sm"
                  htmlFor={`${ids}-preview`}
                >
                  Preview shared view
                  <Switch
                    checked={previewShared}
                    className="border-zinc-500 data-[state=unchecked]:bg-zinc-500 dark:border-zinc-400 dark:data-[state=unchecked]:bg-zinc-500"
                    id={`${ids}-preview`}
                    onCheckedChange={(checked) => {
                      setPreviewShared(checked);
                      if (checked) setDiffOn(false);
                    }}
                  />
                </label>
              </PopoverContent>
            </Popover>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30 px-3 py-4 sm:px-6 sm:py-8">
            <article
              className="mx-auto flex max-w-3xl flex-col rounded-xl border bg-background shadow-sm transition-colors duration-200 data-[state=remixed]:border-emerald-500/40"
              data-slot="artifact-fork-card"
              data-state={status.state}
            >
              <div className="flex min-h-11 flex-wrap items-center gap-2 border-b px-4 py-2 text-xs sm:px-6">
                <span
                  className={cn(
                    'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 font-medium',
                    status.state === 'remixed'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'bg-muted text-muted-foreground'
                  )}
                  data-slot="artifact-fork-status"
                >
                  {status.icon}
                  {status.text}
                </span>
                {onDraft && source ? (
                  <span
                    className="inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-muted-foreground"
                    data-slot="artifact-fork-lineage"
                  >
                    <GitBranchIcon className="size-3" />
                    Forked from {star(source.id, source.label)}
                  </span>
                ) : null}
                {onDraft && fork?.dirty && !previewShared ? (
                  <button
                    className="inline-flex h-6 items-center gap-1 rounded-full bg-primary px-2.5 font-medium text-primary-foreground transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50"
                    data-slot="artifact-fork-save"
                    onClick={saveSnapshot}
                    type="button"
                  >
                    Save {nextRevisionLabel(revisions)}
                  </button>
                ) : null}
                <span className="ms-auto truncate text-muted-foreground">
                  {onDraft
                    ? 'Only you see this copy'
                    : `Maya Chen · ${revision.summary}`}
                </span>
              </div>

              <div
                className="flex min-h-10 flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-1.5 text-xs sm:px-6"
                data-slot="artifact-fork-diff-ribbon"
              >
                {previewShared ? (
                  <>
                    <span className="text-muted-foreground">
                      Shared link preview ·{' '}
                      {stripInternal && shared.strippedCount > 0
                        ? 'Internal note stripped'
                        : 'Matches link output'}
                    </span>
                    <button
                      className="ms-auto rounded-full border bg-background px-2 py-0.5 text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
                      onClick={() => setPreviewShared(false)}
                      type="button"
                    >
                      Exit preview
                    </button>
                  </>
                ) : diff && base ? (
                  <>
                    <span className="font-medium">
                      <span className="hidden sm:inline">Comparing </span>
                      {star(base.id, base.label)} →{' '}
                      {onDraft
                        ? 'your remix'
                        : star(revision.id, revision.label)}
                    </span>
                    <span className="tabular-nums">
                      <span className="text-emerald-700 dark:text-emerald-300">
                        +{diff.added}
                      </span>
                      {' / '}
                      <span className="text-rose-700 dark:text-rose-300">
                        −{diff.removed}
                      </span>
                      <span className="hidden sm:inline"> words</span>
                    </span>
                    <div className="ms-auto flex flex-wrap gap-1">
                      {bases.map((item) => (
                        <button
                          key={item.id}
                          className="rounded-full border px-2 py-0.5 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:border-zinc-500 data-[state=on]:bg-background data-[state=on]:text-foreground dark:data-[state=on]:border-zinc-400"
                          data-state={item.id === base.id ? 'on' : 'off'}
                          onClick={() => setDiffBaseId(item.id)}
                          type="button"
                        >
                          vs {star(item.id, item.label)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-muted-foreground">
                      {onDraft
                        ? fork?.dirty
                          ? 'Editing your remix · Unsaved edits'
                          : 'Editing your remix · Click anywhere to edit'
                        : `Showing ${star(revision.id, revision.label)} · Diff off`}
                    </span>
                    {base ? (
                      <button
                        className="ms-auto rounded-full border px-2 py-0.5 text-muted-foreground transition-colors outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                        onClick={() => setDiffOn(true)}
                        type="button"
                      >
                        Compare vs {star(base.id, base.label)}
                      </button>
                    ) : null}
                  </>
                )}
              </div>

              <ArtifactEditor
                key={editorKey}
                blocks={
                  previewShared
                    ? shared.blocks
                    : diff && base
                      ? base.blocks
                      : viewBlocks
                }
                diff={previewShared ? undefined : diff}
                editable={onDraft && !previewShared && !diff}
                label={`${ARTIFACT_TITLE} ${viewLabel}`}
                onValueChange={
                  onDraft && !previewShared && !diff
                    ? (value) =>
                        setFork((current) =>
                          current ? { ...current, dirty: true, value } : current
                        )
                    : undefined
                }
                redacting={shareOpen && stripInternal && !previewShared}
              />
            </article>
          </div>
        </main>
      </div>
    </UserDirectoryProvider>
  );
}
