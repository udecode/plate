'use client';

import { cn } from 'cn';
import { CheckIcon, XIcon } from 'lucide-react';
import {
  type Descendant,
  type ElementNode,
  PLUGINS,
  isElementNode,
  isTextNode,
  scrollEditorIntoView,
  hasPlugin,
} from 'platejs';
import type {
  AuthoredChangeGroup,
  AuthoredGroupDetails,
  AuthoredGroupPart,
} from 'platejs/authored';
import {
  authoredGroupDetails,
  authoredGroupMembers,
  authoredGroupOf,
  suggestionColorOf,
} from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import {
  commentsActiveIds,
  commentsCreateThread,
  commentsSetActive,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  CommentCardHeader,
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
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  areRelatedSuggestionsOwnedByEditor,
  decideSuggestionGroup,
  firstSuggestionGroupRange,
  formatConflictAuthorsLabel,
  formatSuggestionOutcomeMessage,
  readGroupConflictAuthors,
  sameStringArray,
  type SuggestionDecisionAction,
  type SuggestionDecisionOutcome,
} from '@/registry/lib/suggestion-review';

type RuntimeEditor = ReturnType<typeof useEditor>;

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

// Voids hold their readable text in a property, not in their empty children.
const voidText = (node: ElementNode) => {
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
  if (isTextNode(node)) return node.text;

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
      isElementNode(node) &&
      isElementNode(content.content[index - 1])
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

      return keys.map((key) => {
        const before = part.before[key];
        const after = part.after[key];
        const label = formatPropertyName(key);

        if ((before === undefined || before === false) && after === true) {
          return `Format: ${label.toLowerCase()}`;
        }
        if (before === true && (after === undefined || after === false)) {
          return `Remove ${label.toLowerCase()}`;
        }

        return `${label}: ${formatPropertyValue(before)} → ${formatPropertyValue(after)}`;
      });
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
  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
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
    result: SuggestionDecisionOutcome;
  } | null>(null);
  const outcome =
    outcomeState?.groupKey === groupKey ? outcomeState.result : null;
  const [shownState, setShownState] = React.useState({
    count: DISCUSSION_PAGE_SIZE,
    groupId: group.id,
  });
  const shown =
    shownState.groupId === group.id ? shownState.count : DISCUSSION_PAGE_SIZE;
  const readText = React.useCallback(
    (current: RuntimeEditor) => {
      const details = authoredGroupDetails(current, group.id, { limit: shown });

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
  const setOutcome = (result: SuggestionDecisionOutcome) =>
    setOutcomeState({ groupKey, result });

  const decide = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    const result = decideSuggestionGroup({
      action,
      editor,
      group,
      related,
      syncDecideDenied,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      onDecisionApplied();
      return;
    }

    setOutcome(result);
  };
  const userDirectory = useUserDirectory();
  const conflictAuthors = useEditorSelector(
    (current) => readGroupConflictAuthors(current, group.id),
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameStringArray,
    }
  );
  const conflictLabel = formatConflictAuthorsLabel(
    conflictAuthors,
    (id) => userDirectory.getUser(id)?.name
  );
  const relatedIds = outcome?.status === 'blocked' ? outcome.with : [];
  const allRelatedOwned = useEditorSelector(
    (current) =>
      !syncDecideDenied ||
      areRelatedSuggestionsOwnedByEditor(current, relatedIds),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);
  const outcomeMessage = formatSuggestionOutcomeMessage(outcome, {
    relatedDenied: syncDecideDenied && !canRejectRelated,
  });

  const avatarColorToken =
    group.authorId === 'ai'
      ? 'var(--editor-suggestion-7)'
      : group.authorId.startsWith('agent:')
        ? 'var(--editor-suggestion-1)'
        : `var(--editor-suggestion-${suggestionColorOf(group.authorId, { userId: editor.userId }) + 1})`;

  return (
    <article className="relative" data-suggestion-review={group.id}>
      <CommentCardHeader
        as="header"
        authorAs="span"
        authorName={user?.name ?? group.authorId}
        avatar={
          isAIAuthorId(group.authorId) && !user?.avatarUrl ? (
            <PlateAiIcon
              blink
              className="size-5 shrink-0 text-foreground"
              state="idle"
            />
          ) : (
            <Avatar className="size-5 shrink-0">
              <AvatarImage alt={user?.name} src={user?.avatarUrl} />
              <AvatarFallback
                className="text-xs font-medium"
                style={{
                  backgroundColor: `color-mix(in oklab, ${avatarColorToken} 18%, transparent)`,
                  color: avatarColorToken,
                }}
              >
                {getUserInitials(user?.name).slice(0, 1)}
              </AvatarFallback>
            </Avatar>
          )
        }
        timestamp={formatCommentDate(createdAt)}
      />

      <div className="relative mt-1 mb-1 flex flex-col gap-1.5 ps-7 text-sm">
        {threadIds.length > 0 && (
          <div className="absolute start-[9px] top-0 h-full w-0.5 shrink-0 bg-muted" />
        )}
        {descriptions.map((description, index) => (
          <p className="text-foreground" key={`${index}:${description}`}>
            {description}
          </p>
        ))}
        {conflictLabel && (
          <p
            className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-400/30 dark:text-amber-300"
            data-slot="suggestion-conflict"
            role="status"
          >
            {conflictLabel}. Accepting replaces competing edits.
          </p>
        )}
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
              <div className="flex flex-wrap gap-2.5 md:gap-2 pointer-coarse:gap-2.5">
                <Button
                  className="h-10 px-3.5 text-sm md:h-7 md:px-2.5 md:text-xs pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
                  data-ink-passthrough=""
                  disabled={!canAccept}
                  onClick={() => decide('accept', relatedIds)}
                  size="sm"
                  variant="outline"
                >
                  Accept related
                </Button>
                <Button
                  className="h-10 px-3.5 text-sm md:h-7 md:px-2.5 md:text-xs pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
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
        <div className="editor-suggestion-actions flex flex-wrap items-center gap-2.5 pt-1.5 md:gap-1.5 md:pt-1 pointer-coarse:gap-2.5 pointer-coarse:pt-1.5">
          <Button
            aria-label="Accept suggestion"
            className="extend-touch-target h-10 px-3.5 text-sm font-medium hover:border-emerald-500/35 hover:bg-emerald-500/10 hover:text-emerald-700 md:h-6 md:px-2 md:text-xs dark:hover:border-emerald-400/35 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300 pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
            data-ink-passthrough=""
            disabled={!canAccept}
            onClick={() => decide('accept')}
            size="xs"
            title="Accept suggestion"
            type="button"
            variant="outline"
          >
            <CheckIcon className="size-3.5" />
            <span>Accept</span>
          </Button>
          <Button
            aria-label="Reject suggestion"
            className="extend-touch-target h-10 px-3.5 text-sm font-medium hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive md:h-6 md:px-2 md:text-xs dark:hover:border-destructive/35 dark:hover:bg-destructive/15 pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-sm"
            data-ink-passthrough=""
            disabled={!canReject}
            onClick={() => decide('reject')}
            size="xs"
            title="Reject suggestion"
            type="button"
            variant="outline"
          >
            <XIcon className="size-3.5" />
            <span>Reject</span>
          </Button>
        </div>
      </div>

      {threadIds.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-2.5">
          {threadIds.map((id) => (
            <CommentThreadCard
              id={id}
              key={id}
              onInteractionChange={(blocked) =>
                setChildInteraction(`thread:${id}`, blocked)
              }
              showReply={false}
              showResolve={false}
            />
          ))}
        </div>
      )}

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
            authoredGroupMembers(editor, group.id)?.map((member) => ({
              id: member.id,
              incarnations: [...member.incarnations],
            })) ?? [];

          return commentsCreateThread(editor, {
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
  const resolvedActiveGroupId = useEditorSelector(
    (current) =>
      activeId ? (authoredGroupOf(current, activeId)?.id ?? activeId) : null,
    { dependsOn: 'authored' }
  );
  const active = activeId === group.id || resolvedActiveGroupId === group.id;
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!active) return;

    containerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const handleActivate = () => {
    setActiveId(group.id);
    if (
      hasPlugin(editor, CommentsPlugin) &&
      commentsActiveIds(editor).length > 0
    ) {
      commentsSetActive(editor, []);
    }
    const range = firstSuggestionGroupRange(editor, group.id);
    if (range) {
      scrollEditorIntoView(editor, range, {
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
