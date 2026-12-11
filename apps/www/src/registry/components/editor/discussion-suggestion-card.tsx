'use client';

import { cn } from 'cn';
import { CheckIcon, XIcon } from 'lucide-react';
import {
  type Descendant,
  type Element as EditorElementNode,
  ElementApi,
  PLUGINS,
  TextApi,
} from 'platejs';
import type {
  AuthoredChangeGroup,
  AuthoredGroupDetails,
  AuthoredGroupPart,
  AuthoredResult,
} from 'platejs/authored';
import { AuthoredPlugin } from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { isLockRefusal } from 'platejs/lock';
import { useEditor, useEditorSelector } from 'platejs/react';
import { isSyncRefusal } from 'platejs/sync';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  CommentComposer,
  CommentThreadCard,
  formatCommentDate,
} from '@/registry/components/editor/comment';
import {
  DISCUSSION_DOCUMENT_DEPENDENCIES,
  DISCUSSION_PAGE_SIZE,
} from '@/registry/components/editor/discussion-store';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  getUserInitials,
  isAIAuthorId,
  useUser,
} from '@/registry/components/editor/user-directory';
import { watchSuggestionThreads } from '@/registry/lib/suggestion-threads';

type RuntimeEditor = ReturnType<typeof useEditor>;

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

// Voids hold their readable text in a property, not in their empty children.
const voidText = (node: EditorElementNode) => {
  switch (node.type) {
    case PLUGINS.date: {
      return nonEmptyString(node.value);
    }
    case PLUGINS.equation:
    case PLUGINS.inlineEquation: {
      return nonEmptyString(node.latex);
    }
    case PLUGINS.mention: {
      const name = nonEmptyString(node.label) ?? nonEmptyString(node.ref);

      return name ? `@${name}` : null;
    }
    default: {
      return null;
    }
  }
};

const readContentText = (node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;

  return voidText(node) ?? node.children.map(readContentText).join('');
};

const contentText = (
  content: Extract<AuthoredGroupPart, { kind: 'content' }>['after']
) => {
  if (!content) return '';

  // Only a line break between two blocks; inline content runs on.
  return content.content
    .map((node, index) =>
      index > 0 &&
      ElementApi.isElement(node) &&
      ElementApi.isElement(content.content[index - 1])
        ? `\n${readContentText(node)}`
        : readContentText(node)
    )
    .join('');
};

const textPreview = (text: string) => {
  const preview = text.trim();

  return preview.length > 80 ? `${preview.slice(0, 77)}…` : preview;
};

const contentPreview = (
  content: Extract<AuthoredGroupPart, { kind: 'content' }>['after']
) => textPreview(contentText(content));

const formatPropertyName = (key: string) =>
  `${key[0]?.toUpperCase() ?? ''}${key.slice(1)}`
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2');

const formatPropertyValue = (value: unknown) => {
  if (value === undefined) return 'none';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }

  return JSON.stringify(value);
};

const describeSuggestionPart = (part: AuthoredGroupPart): readonly string[] => {
  const { kind } = part;

  switch (kind) {
    case 'boundary': {
      return [
        part.action === 'split'
          ? 'Add paragraph break'
          : 'Delete paragraph break',
      ];
    }
    case 'content': {
      const before = contentPreview(part.before);
      const after = contentPreview(part.after);
      const { action } = part;

      switch (action) {
        case 'delete': {
          return [before ? `Delete “${before}”` : 'Delete content'];
        }
        case 'insert': {
          return [after ? `Add “${after}”` : 'Add content'];
        }
        case 'replace': {
          return [
            before || after
              ? `Replace ${before ? `“${before}”` : 'content'} with ${
                  after ? `“${after}”` : 'content'
                }`
              : 'Replace content',
          ];
        }
        default: {
          const unsupportedAction: never = action;

          throw new Error(
            `Unsupported content action: ${String(unsupportedAction)}`
          );
        }
      }
    }
    case 'properties': {
      const keys = [
        ...new Set([...Object.keys(part.before), ...Object.keys(part.after)]),
      ].sort();

      return keys.map(
        (key) =>
          `${formatPropertyName(key)}: ${formatPropertyValue(
            part.before[key]
          )} → ${formatPropertyValue(part.after[key])}`
      );
    }
    case 'enclosure': {
      return [
        `${part.action === 'wrap' ? 'Wrap in' : 'Unwrap'} ${formatPropertyName(
          part.type
        )}`,
      ];
    }
    case 'grid': {
      const noun =
        part.unit === 'grid'
          ? part.type === 'table' || !part.type
            ? 'table'
            : formatPropertyName(part.type).toLowerCase()
          : part.unit;
      const verb =
        part.action === 'insert'
          ? 'Add'
          : part.action === 'move'
            ? 'Move'
            : part.action === 'merge'
              ? 'Merge'
              : part.action === 'split'
                ? 'Split'
                : 'Delete';

      return [`${verb} ${part.count === 1 ? noun : `${part.count} ${noun}s`}`];
    }
    case 'move': {
      const preview = contentPreview(part.content);

      return [preview ? `Move “${preview}”` : 'Move content'];
    }
    default: {
      const unsupportedKind: never = kind;

      throw new Error(
        `Unsupported suggestion part: ${String(unsupportedKind)}`
      );
    }
  }
};

const describeSuggestion = (details: AuthoredGroupDetails | null) => {
  const descriptions = (details?.parts ?? []).flatMap(describeSuggestionPart);

  if (descriptions.length > 0) return descriptions;

  return [
    {
      delete: 'Delete content',
      format: 'Change formatting',
      insert: 'Add content',
      mixed: 'Edit content',
      move: 'Move content',
      structure: 'Change structure',
    }[details?.changes[0]?.kind ?? 'mixed'],
  ];
};

const suggestionReasons = (details: AuthoredGroupDetails | null) => [
  ...new Set(
    (details?.changes ?? []).flatMap(({ data }) => {
      const reason = typeof data?.reason === 'string' ? data.reason.trim() : '';

      return reason ? [reason] : [];
    })
  ),
];

const sameLines = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((line, index) => line === right[index]);

const sameSuggestionText = (
  left: Readonly<{ descriptions: readonly string[]; reasons: string[] }>,
  right: Readonly<{ descriptions: readonly string[]; reasons: string[] }>
) =>
  sameLines(left.descriptions, right.descriptions) &&
  sameLines(left.reasons, right.reasons);

export function SuggestionDiscussionCard({
  createdAt,
  group,
  onDecisionApplied,
  onInteractionChange,
  threadIds,
}: {
  createdAt: Date;
  group: AuthoredChangeGroup;
  onDecisionApplied: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  threadIds: readonly string[];
}) {
  const interactionsRef = React.useRef<Set<string>>(new Set());
  const unmountedRef = React.useRef(false);
  const [composerVersion, setComposerVersion] = React.useState(0);
  const [composerDirty, setComposerDirty] = React.useState(false);
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(() => {
    unmountedRef.current = false;
    const interactions = interactionsRef.current;
    return () => {
      unmountedRef.current = true;
      interactions.clear();
      interactionChangeRef.current?.(false);
    };
  }, []);
  const setChildInteraction = React.useCallback(
    (key: string, blocked: boolean) => {
      if (unmountedRef.current) return;
      const next = interactionsRef.current;
      const had = next.has(key);
      if (blocked === had) return;
      if (blocked) next.add(key);
      else next.delete(key);
      interactionChangeRef.current?.(next.size > 0);
    },
    []
  );
  const editor = useEditor();
  const commentsPlugin = editor.plugin(CommentsPlugin);
  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const syncOpening = syncApi !== null && syncStatus.connection === 'opening';
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const canAccept = !readOnly && !syncOpening && !syncDecideDenied;
  const canReject =
    !readOnly && !syncOpening && (!syncDecideDenied || isOwnGroup);
  const user = useUser(group.authorId);
  const groupKey = `${group.id}:${group.revision}`;
  const [outcomeState, setOutcomeState] = React.useState<{
    groupKey: string;
    result:
      | AuthoredResult
      | { status: 'locked' }
      | { status: 'refused' }
      | { status: 'sync-decide-denied' };
  } | null>(null);
  const outcome =
    outcomeState?.groupKey === groupKey ? outcomeState.result : null;
  const [shownState, setShownState] = React.useState({
    count: DISCUSSION_PAGE_SIZE,
    groupId: group.id,
  });
  const shown =
    shownState.groupId === group.id ? shownState.count : DISCUSSION_PAGE_SIZE;
  const authored = editor.plugin(AuthoredPlugin);
  const readText = React.useCallback(
    (current: RuntimeEditor) => {
      const { read } = current.plugin(AuthoredPlugin);
      const details = read.groupDetails(group.id, { limit: shown });

      return {
        descriptions: describeSuggestion(details),
        reasons: suggestionReasons(details),
      };
    },
    [group.id, shown]
  );
  const { descriptions, reasons } = useEditorSelector(readText, {
    equalityFn: sameSuggestionText,
    dependsOn: 'document',
  });
  const setOutcome = (
    result:
      | AuthoredResult
      | { status: 'locked' }
      | { status: 'refused' }
      | { status: 'sync-decide-denied' }
  ) => setOutcomeState({ groupKey, result });

  const decide = (
    action: 'accept' | 'reject',
    related: readonly string[] = []
  ) => {
    const relatedChanges = related.flatMap((id) => {
      const change = authored.read.change(id);
      return change ? [change] : [];
    });
    const resolveSettledThreads = watchSuggestionThreads(editor);
    const groupChanges =
      action === 'reject' && syncDecideDenied && isOwnGroup
        ? (authored.read.groupMembers(group.id)?.flatMap((member) => {
            const change = authored.read.change(member.id);

            return change ? [change] : [];
          }) ?? [])
        : [];
    const withdrawChanges = [...groupChanges, ...relatedChanges];
    const shouldWithdrawOwn =
      action === 'reject' &&
      syncDecideDenied &&
      isOwnGroup &&
      groupChanges.length > 0 &&
      withdrawChanges.every((change) => change.authorId === editor.userId);

    const outcomeResult = editor.update.result((tx) =>
      shouldWithdrawOwn
        ? tx.plugin(AuthoredPlugin).withdraw(withdrawChanges)
        : tx
            .plugin(AuthoredPlugin)
            .decide([
              { action, groups: [group] },
              ...(relatedChanges.length > 0
                ? [{ action, changes: relatedChanges }]
                : []),
            ])
    );

    if (outcomeResult.status === 'refused') {
      if (
        isSyncRefusal(outcomeResult.refusal) &&
        outcomeResult.refusal.reason === 'sync-decide-denied'
      ) {
        setOutcome({ status: 'sync-decide-denied' });
      } else if (isLockRefusal(outcomeResult.refusal)) {
        setOutcome({ status: 'locked' });
      } else {
        setOutcome({ status: 'refused' });
      }

      return;
    }

    const result = outcomeResult.value;

    if (result.status === 'applied' || result.status === 'unchanged') {
      resolveSettledThreads();
      onDecisionApplied();
      return;
    }
    setOutcome(result);
  };
  const relatedIds = outcome?.status === 'blocked' ? outcome.with : [];
  const allRelatedOwned = useEditorSelector(
    (current) => {
      if (!syncDecideDenied || relatedIds.length === 0) return true;
      const { read } = current.plugin(AuthoredPlugin);

      return relatedIds.every((id) => {
        const change = read.change(id);

        return (
          change !== null &&
          current.userId !== undefined &&
          change.authorId === current.userId
        );
      });
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);
  const outcomeMessage = (() => {
    if (!outcome) return null;
    const { status } = outcome;

    switch (status) {
      case 'applied': {
        return null;
      }
      case 'unchanged': {
        return null;
      }
      case 'blocked': {
        const base = `This decision also affects ${
          relatedIds.length
        } related suggestion${relatedIds.length === 1 ? '' : 's'}.`;

        return syncDecideDenied && relatedIds.length > 0 && !canRejectRelated
          ? `${base} Your room permission does not allow rejecting related suggestions by other authors.`
          : base;
      }
      case 'invalid': {
        return 'This decision would leave the document invalid.';
      }
      case 'locked': {
        return 'This suggestion is inside a locked block. Unlock the block to accept or reject it.';
      }
      case 'refused': {
        return 'This suggestion could not be decided right now.';
      }
      case 'sync-decide-denied': {
        return 'Your room permission does not allow accepting or rejecting other authors’ suggestions.';
      }
      case 'stale': {
        return 'This suggestion changed. Review it again before deciding.';
      }
      default: {
        const unsupportedStatus: never = status;

        throw new Error(
          `Unsupported authored result: ${String(unsupportedStatus)}`
        );
      }
    }
  })();

  return (
    <article
      className="relative flex flex-col"
      data-suggestion-review={group.id}
    >
      <header className="flex min-h-6 items-center gap-2">
        {isAIAuthorId(group.authorId) && !user?.avatarUrl ? (
          <PlateAiIcon
            blink
            className="size-5 shrink-0 text-foreground"
            state="idle"
          />
        ) : (
          <Avatar className="size-5 shrink-0">
            <AvatarImage alt={user?.name} src={user?.avatarUrl} />
            <AvatarFallback className="text-xs font-medium">
              {getUserInitials(user?.name)}
            </AvatarFallback>
          </Avatar>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate text-sm leading-none font-semibold">
            {user?.name ?? group.authorId}
          </span>
          <span className="shrink-0 text-xs leading-none text-muted-foreground/80 tabular-nums">
            {formatCommentDate(createdAt)}
          </span>
        </div>
        <div className="editor-suggestion-actions ms-auto -me-1 flex shrink-0 items-center gap-0.5">
          <Button
            aria-label="Accept suggestion"
            className="extend-touch-target size-6 p-1 text-muted-foreground hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400"
            data-ink-passthrough=""
            disabled={!canAccept}
            onClick={() => decide('accept')}
            title="Accept suggestion"
            variant="ghost"
          >
            <CheckIcon className="size-4" />
          </Button>
          <Button
            aria-label="Reject suggestion"
            className="extend-touch-target size-6 p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            data-ink-passthrough=""
            disabled={!canReject}
            onClick={() => decide('reject')}
            title="Reject suggestion"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      </header>

      <div className="relative mt-1 mb-1 flex flex-col gap-1.5 ps-7 text-sm">
        {descriptions.map((description, index) => (
          <p className="text-muted-foreground" key={`${index}:${description}`}>
            {description}
          </p>
        ))}
        {reasons.length > 0 && (
          <div
            className="flex flex-col gap-1 rounded-s-none rounded-e-md border-s-2 border-amber-500/50 bg-muted/50 px-3 py-2 text-foreground dark:border-amber-400/50"
            data-slot="suggestion-reason"
          >
            {reasons.map((reason) => (
              <p className="leading-snug wrap-break-word" key={reason}>
                {reason}
              </p>
            ))}
          </div>
        )}
        {group.changeCount > shown && (
          <Button
            className="self-start"
            onClick={() =>
              setShownState({
                count: shown + DISCUSSION_PAGE_SIZE,
                groupId: group.id,
              })
            }
            size="sm"
            variant="ghost"
          >
            Show {Math.min(DISCUSSION_PAGE_SIZE, group.changeCount - shown)}{' '}
            more changes
          </Button>
        )}
        {outcomeMessage && (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p>{outcomeMessage}</p>
            {outcome?.status === 'blocked' && relatedIds.length > 0 && (
              <div className="flex gap-2">
                <Button
                  data-ink-passthrough=""
                  disabled={!canAccept}
                  onClick={() => decide('accept', relatedIds)}
                  size="sm"
                  variant="outline"
                >
                  Accept related
                </Button>
                <Button
                  data-ink-passthrough=""
                  disabled={!canRejectRelated}
                  onClick={() => decide('reject', relatedIds)}
                  size="sm"
                  variant="outline"
                >
                  Reject related
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {threadIds.map((id) => (
        <CommentThreadCard
          id={id}
          key={id}
          onInteractionChange={(blocked) =>
            setChildInteraction(`thread:${id}`, blocked)
          }
          showReply={false}
        />
      ))}

      <CommentComposer
        ariaLabel="Comment on suggestion"
        autoFocus={composerVersion > 0}
        className="mt-2 border-t border-border/60 pt-2"
        key={composerVersion}
        onCancel={
          composerDirty
            ? () => {
                setComposerDirty(false);
                setChildInteraction('composer', false);
                setComposerVersion((version) => version + 1);
              }
            : undefined
        }
        onInteractionChange={(blocked) => {
          setComposerDirty(blocked);
          setChildInteraction('composer', blocked);
        }}
        onSubmit={(body) => {
          const members =
            authored.read.groupMembers(group.id)?.map((member) => ({
              id: member.id,
              incarnations: [...member.incarnations],
            })) ?? [];

          return commentsPlugin.api.createThread({
            body,
            excerpt: descriptions[0] ?? 'Suggestion',
            target: {
              id: group.id,
              ...(members.length > 0 ? { members } : {}),
              type: 'change',
            },
          });
        }}
        placeholder="Write a reply..."
        variant="inline"
      />
    </article>
  );
}

export function DiscussionPanelSuggestion({
  className,
  createdAt,
  group,
  threadIds,
}: {
  className?: string;
  createdAt: Date;
  group: AuthoredChangeGroup;
  threadIds: readonly string[];
}) {
  const editor = useEditor();
  const { activeId, setActiveId } = useActiveAuthored();
  const active = activeId === group.id;
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!active) return;

    containerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const handleActivate = () => {
    setActiveId(group.id);
    const comments = editor.plugin(CommentsPlugin);
    if (comments.installed && comments.api.activeIds().length > 0) {
      comments.api.setActive([]);
    }
    const authored = editor.plugin(AuthoredPlugin);
    if (!authored.installed) return;

    const members = authored.read.groupMembers(group.id);
    let range = authored.read.change(group.id)?.ranges[0] ?? null;
    if (!range && members) {
      for (const member of members) {
        const candidate = authored.read.change(member.id)?.ranges[0];
        if (candidate) {
          range = candidate;
          break;
        }
      }
    }
    if (range) {
      editor.api.dom.scrollIntoView(range, {
        block: 'nearest',
        scrollMargin: 72,
        scrollMode: 'if-needed',
      });
    }
  };

  return (
    <div className={cn('px-2 py-1.5', className)} ref={containerRef}>
      <div
        className={cn(
          'rounded-lg px-2.5 py-2.5 transition-colors hover:bg-accent/40',
          active &&
            'bg-accent/55 ring-1 ring-foreground/25 ring-inset hover:bg-accent/55 dark:ring-foreground/30'
        )}
        data-active={active ? 'true' : undefined}
        onFocusCapture={handleActivate}
        onPointerDownCapture={handleActivate}
      >
        <SuggestionDiscussionCard
          createdAt={createdAt}
          group={group}
          onDecisionApplied={() => {
            if (active) setActiveId(null);
          }}
          threadIds={threadIds}
        />
      </div>
    </div>
  );
}
