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
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs';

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

const INTERNAL_NOTE_STYLE = [
  '[&_blockquote]:my-6 [&_blockquote]:rounded-s-none [&_blockquote]:rounded-e-md [&_blockquote]:border-s-2 [&_blockquote]:border-amber-500/70 [&_blockquote]:bg-amber-500/8 [&_blockquote]:py-2.5 [&_blockquote]:ps-4 [&_blockquote]:pe-3 [&_blockquote]:text-sm [&_blockquote]:leading-6 [&_blockquote]:not-italic [&_blockquote]:text-amber-900 dark:[&_blockquote]:text-amber-200',
  "[&_blockquote]:before:mb-0.5 [&_blockquote]:before:block [&_blockquote]:before:text-[10px] [&_blockquote]:before:font-semibold [&_blockquote]:before:tracking-wider [&_blockquote]:before:text-amber-700 [&_blockquote]:before:uppercase [&_blockquote]:before:content-['Internal_·_author_only'] dark:[&_blockquote]:before:text-amber-300",
  '[&_blockquote_p]:mb-0!',
].join(' ');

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

/** Writes a base → target revision diff into the editor as one tracked proposal. */
const proposeDiff = (editor: Editor, diff: RevisionDiff) => {
  createEditorView(editor, { authorId: ARTIFACT_AUTHOR_ID }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'revision-diff',
      data: { reason: 'Revision diff' },
    });

    let previousId: string | null = null;

    diff.blocks.forEach((item, index) => {
      const entry = tx.nodes.byId(item.block.id);

      if (item.status === 'added') {
        const previous = previousId ? tx.nodes.byId(previousId) : null;

        tx.nodes.insert(toNode(item.block, index), {
          at: [previous ? (previous.path[0] ?? -1) + 1 : 0],
        });
      } else if (item.status === 'removed' && entry) {
        tx.nodes.remove({ at: entry.path });
      } else if (entry && ElementApi.isElement(entry.node)) {
        // End to start, so earlier offsets stay valid.
        for (const hunk of item.hunks.toReversed()) {
          const current = tx.nodes.byId(item.block.id);

          if (!current) break;

          const anchor = pointIn(current.node, current.path, hunk.start);
          const focus = pointIn(current.node, current.path, hunk.end);

          if (!anchor || !focus) continue;
          if (hunk.deleteText) tx.text.delete({ at: { anchor, focus } });
          if (hunk.insertText) tx.text.insert(hunk.insertText, { at: anchor });
        }
      }
      previousId = item.block.id;
    });
  });
};

function ArtifactEditor({
  blocks,
  diff,
  editable,
  label,
  onValueChange,
}: {
  blocks: readonly ForkBlock[];
  diff?: RevisionDiff;
  editable: boolean;
  label: string;
  onValueChange?: (value: EditorDocumentValue) => void;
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
          INTERNAL_NOTE_STYLE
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
  onScrub,
  onToggleBookmark,
  revision,
}: {
  active: boolean;
  bookmarked: boolean;
  onScrub: () => void;
  onToggleBookmark: () => void;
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
          <FileTextIcon className="size-3.5" />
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
      <BookmarkStar
        bookmarked={bookmarked}
        label={revision.label}
        onToggle={onToggleBookmark}
      />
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
  const [diffOn, setDiffOn] = React.useState(false);
  const [diffBaseId, setDiffBaseId] = React.useState<string | null>(null);
  const [stripInternal, setStripInternal] = React.useState(true);
  const [previewShared, setPreviewShared] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [flash, setFlash] = React.useState(false);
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
    if (!flash) return undefined;

    const timer = window.setTimeout(() => setFlash(false), 900);

    return () => window.clearTimeout(timer);
  }, [flash]);

  React.useEffect(() => {
    if (!copied) return undefined;

    const timer = window.setTimeout(() => setCopied(false), 1600);

    return () => window.clearTimeout(timer);
  }, [copied]);

  React.useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'end' });
  }, [chat.length]);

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
    setFlash(true);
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
          <div className="inline-flex w-full rounded-lg border bg-muted/40 p-1">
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
          <header className="flex items-center gap-2.5 border-b px-3.5 py-2.5">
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
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <PlateAiIcon className="size-3" />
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
            className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 sm:px-4"
            data-slot="artifact-fork-toolbar"
          >
            <FileTextIcon className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
            <span className="hidden truncate text-sm font-medium lg:inline">
              {ARTIFACT_TITLE}
            </span>
            <div
              aria-label="Revisions"
              className="inline-flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg border bg-muted/40 p-1"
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
                label={revision.label}
                onToggle={() =>
                  setBookmarks((list) => toggleBookmark(list, revision.id))
                }
              />
            )}

            <div className="ms-auto flex items-center gap-1.5">
              <Button
                aria-pressed={diffOn}
                data-state={diffOn ? 'on' : 'off'}
                disabled={!base}
                onClick={() => {
                  setDiffOn((on) => !on);
                  setPreviewShared(false);
                }}
                size="sm"
                variant={diffOn ? 'secondary' : 'ghost'}
              >
                <DiffIcon />
                Diff
              </Button>

              <Popover>
                <PopoverTrigger asChild>
                  <Button size="sm" variant="ghost">
                    <LinkIcon />
                    Share
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-80 space-y-3 p-3"
                  data-slot="artifact-fork-share"
                >
                  <div>
                    <div className="text-sm font-medium">Share {viewLabel}</div>
                    <p className="text-xs text-muted-foreground">
                      Anyone with the link opens a read-only copy they can
                      remix.
                    </p>
                  </div>
                  <label
                    className="flex items-center justify-between gap-3 text-sm"
                    htmlFor={`${ids}-strip`}
                  >
                    Strip internal note
                    <Switch
                      checked={stripInternal}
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
                        ? `Zero-oracle · ${shared.strippedCount} internal ${shared.strippedCount === 1 ? 'note' : 'notes'} stripped`
                        : internalCount > 0
                          ? 'Includes internal note'
                          : 'No internal notes in this revision'}
                    </span>
                    <span className="font-mono tabular-nums">
                      {shared.internalBytes} internal bytes
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs text-muted-foreground">
                      {hash}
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
                      id={`${ids}-preview`}
                      onCheckedChange={(checked) => {
                        setPreviewShared(checked);
                        if (checked) setDiffOn(false);
                      }}
                    />
                  </label>
                </PopoverContent>
              </Popover>

              <Button disabled={onDraft} onClick={remix} size="sm">
                {onDraft ? <CheckIcon /> : <GitBranchIcon />}
                {onDraft ? 'Remixed' : 'Remix'}
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30 px-3 py-4 sm:px-6 sm:py-8">
            <article
              className={cn(
                'mx-auto flex max-w-3xl flex-col rounded-xl border bg-background shadow-sm ring-0 ring-emerald-500/50 transition-[box-shadow] duration-700',
                flash && 'ring-4 duration-150'
              )}
              data-slot="artifact-fork-card"
              data-state={status.state}
            >
              <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5 text-xs sm:px-6">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium',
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
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-muted-foreground"
                    data-slot="artifact-fork-lineage"
                  >
                    <GitBranchIcon className="size-3" />
                    Forked from {star(source.id, source.label)}
                  </span>
                ) : null}
                {onDraft && fork?.dirty && !previewShared ? (
                  <button
                    className="inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-0.5 font-medium text-primary-foreground transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50"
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

              {diff && base && !previewShared ? (
                <div
                  className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2 text-xs sm:px-6"
                  data-slot="artifact-fork-diff-ribbon"
                >
                  <span className="font-medium">
                    Comparing {star(base.id, base.label)} →{' '}
                    {onDraft ? 'your remix' : star(revision.id, revision.label)}
                  </span>
                  <span className="tabular-nums">
                    <span className="text-emerald-700 dark:text-emerald-300">
                      +{diff.added}
                    </span>
                    {' / '}
                    <span className="text-rose-700 dark:text-rose-300">
                      −{diff.removed}
                    </span>{' '}
                    words
                  </span>
                  <div className="ms-auto flex flex-wrap gap-1">
                    {bases.map((item) => (
                      <button
                        key={item.id}
                        className="rounded-full border px-2 py-0.5 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:border-foreground/30 data-[state=on]:bg-background data-[state=on]:text-foreground"
                        data-state={item.id === base.id ? 'on' : 'off'}
                        onClick={() => setDiffBaseId(item.id)}
                        type="button"
                      >
                        vs {star(item.id, item.label)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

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
              />
            </article>
          </div>
        </main>
      </div>
    </UserDirectoryProvider>
  );
}
