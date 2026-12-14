'use client';

import { MessageSquareTextIcon, PencilLineIcon } from 'lucide-react';
import type { NodeKey } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin, useAuthoredGroups } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  type RenderNodeWrapperDescriptor,
  type RenderNodeWrapperProps,
  useEditor,
  useEditorSelector,
  usePath,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { CommentKit } from '@/registry/components/editor/comment';
import {
  announceCommentThreadAction,
  commentAttachmentStart,
  compareDiscussionOrder,
  type DiscussionOrderKey,
  type DiscussionPanelEntry,
  DiscussionPanelPendingComposer,
  DiscussionPanelThread,
  type DiscussionSortOrder,
  type DiscussionStatusFilter,
  PendingCommentComposer,
  useDiscussionPanelEntries,
  useDiscussionPanelFilter,
} from '@/registry/components/editor/discussion-panel-model';
import { Discussion } from '@/registry/components/editor/discussion-popover';
import {
  DiscussionContext,
  DiscussionRoot,
  type DiscussionStore,
  NO_IDS,
  SuggestionsInstalledContext,
  useCommentsPanelState,
  useDiscussionStore,
  useRegisterCommentsPanel,
  useRegisteredDiscussionStore,
} from '@/registry/components/editor/discussion-store';
import {
  DiscussionPanelSuggestion,
  SuggestionDiscussionCard,
} from '@/registry/components/editor/discussion-suggestion-card';

export {
  announceCommentThreadAction,
  commentAttachmentStart,
  compareDiscussionOrder,
  type DiscussionOrderKey,
  type DiscussionPanelEntry,
  DiscussionPanelPendingComposer,
  DiscussionPanelSuggestion,
  DiscussionPanelThread,
  type DiscussionSortOrder,
  type DiscussionStatusFilter,
  PendingCommentComposer,
  SuggestionDiscussionCard,
  useCommentsPanelState,
  useDiscussionPanelEntries,
  useDiscussionPanelFilter,
  useRegisterCommentsPanel,
};

function DiscussionBlock({
  children,
  editor,
}: RenderNodeWrapperProps<typeof CommentsPlugin>) {
  const path = usePath();
  const blockKey = editor.key(path);
  const suggestions = React.useContext(SuggestionsInstalledContext);

  if (!blockKey) return children;

  return suggestions ? (
    <SuggestionDiscussionBlock blockKey={blockKey}>
      {children}
    </SuggestionDiscussionBlock>
  ) : (
    <DiscussionBlockContent blockKey={blockKey} cards={0} threads={0}>
      {children}
    </DiscussionBlockContent>
  );
}

function SuggestionDiscussionBlock({
  blockKey,
  children,
}: React.PropsWithChildren<{ blockKey: NodeKey }>) {
  const store = useDiscussionStore();
  const cards = useAuthoredGroups({ anchored: true, at: blockKey });
  const threads = React.useSyncExternalStore(
    store.subscribeThreads,
    store.getThreads,
    store.getThreads
  );

  let threadCount = 0;

  if (cards.length > 0 && threads.size > 0) {
    const seen = new Set<string>();

    for (const card of cards) {
      for (const id of threads.get(card.id) ?? NO_IDS) {
        seen.add(id);
      }
    }

    threadCount = seen.size;
  }

  return (
    <DiscussionBlockContent
      blockKey={blockKey}
      cards={cards.length}
      threads={threadCount}
    >
      {children}
    </DiscussionBlockContent>
  );
}

function SuggestionDiscussionBlockTrigger({
  blockKey,
  store,
}: {
  blockKey: NodeKey;
  store: DiscussionStore;
}) {
  const cards = useAuthoredGroups({ anchored: true, at: blockKey });
  const threads = React.useSyncExternalStore(
    store.subscribeThreads,
    store.getThreads,
    store.getThreads
  );

  let threadCount = 0;

  if (cards.length > 0 && threads.size > 0) {
    const seen = new Set<string>();

    for (const card of cards) {
      for (const id of threads.get(card.id) ?? NO_IDS) {
        seen.add(id);
      }
    }

    threadCount = seen.size;
  }

  return (
    <DiscussionBlockTriggerButton
      blockKey={blockKey}
      cards={cards.length}
      store={store}
      threads={threadCount}
    />
  );
}

function DiscussionBlockTriggerButton({
  blockKey,
  cards,
  store,
  threads,
}: {
  blockKey: NodeKey;
  cards: number;
  store: DiscussionStore;
  threads: number;
}) {
  const editor = useEditor();
  const commentsPanel = useCommentsPanelState(editor);
  const diffCommentsOnly = useEditorSelector(
    (current) =>
      !current.plugin(AuthoredReactPlugin).installed &&
      current.plugin(AuthoredPlugin).installed &&
      current.read.view.isReadOnly(),
    { dependsOn: ['configuration', 'readOnly'] }
  );
  const subscribe = React.useCallback(
    (listener: () => void) => store.subscribeBlock(blockKey, listener),
    [blockKey, store]
  );
  const block = React.useSyncExternalStore(
    subscribe,
    () => store.getBlockSnapshot(blockKey),
    () => store.getBlockSnapshot(blockKey)
  );
  const setTriggerRef = React.useCallback(
    (trigger: HTMLButtonElement | null) => {
      store.setBlockTrigger(blockKey, trigger);
    },
    [blockKey, store]
  );

  const isActive = block.active;
  const visibleComments = commentsPanel.open ? 0 : block.comments + threads;
  const hasComments = visibleComments > 0;
  const totalCount = visibleComments + cards;

  if (totalCount === 0) return null;

  const icon = hasComments ? (
    <MessageSquareTextIcon
      aria-hidden="true"
      className="size-3 shrink-0 sm:size-3.5"
    />
  ) : (
    <PencilLineIcon
      aria-hidden="true"
      className="size-3 shrink-0 sm:size-3.5"
    />
  );
  const itemLabel = totalCount === 1 ? 'item' : 'items';
  const commentLabel = visibleComments === 1 ? 'comment' : 'comments';
  const suggestionLabel = cards === 1 ? 'suggestion' : 'suggestions';
  const title =
    hasComments && cards > 0
      ? `${visibleComments} ${commentLabel}, ${cards} ${suggestionLabel}`
      : hasComments && diffCommentsOnly
        ? `${visibleComments} ${commentLabel} (changes shown inline)`
        : hasComments
          ? `${visibleComments} ${commentLabel}`
          : `${cards} ${suggestionLabel}`;

  return (
    <Button
      aria-expanded={isActive}
      aria-label={`${isActive ? 'Close' : 'Open'} ${
        totalCount
      } discussion ${itemLabel} for this block`}
      className="extend-touch-target -mt-0.5 inline-flex h-5 items-center gap-1 rounded-md bg-muted/60 px-1.5! py-0 text-xs font-medium text-muted-foreground tabular-nums transition-colors hover:bg-accent hover:text-foreground data-[active=true]:bg-accent data-[active=true]:text-foreground sm:ms-1 sm:mt-0.5 sm:h-6 sm:bg-transparent sm:text-muted-foreground/75 sm:@max-[36rem]:ms-0 sm:@max-[36rem]:-mt-0.5 sm:@max-[36rem]:h-5 sm:@max-[36rem]:bg-muted/60 sm:@max-[36rem]:text-muted-foreground"
      contentEditable={false}
      data-active={isActive}
      data-discussion-block-trigger
      data-editor-keep-selection-visible
      data-ink-passthrough=""
      onClick={(event) => {
        event.stopPropagation();
        store.selectBlock(blockKey, event.currentTarget);
      }}
      onMouseDown={(event) => event.preventDefault()}
      ref={setTriggerRef}
      title={title}
      type="button"
      variant="ghost"
    >
      {icon}
      <span
        aria-hidden="true"
        className="leading-none after:content-[attr(data-count)]"
        data-count={totalCount}
      />
    </Button>
  );
}

/**
 * Renders the block discussion trigger against either the enclosing
 * `DiscussionRoot` context or the editor-owner store registered lazily by
 * `DiscussionRoot` in `afterEditable`.
 */
export function DiscussionBlockTrigger({ blockKey }: { blockKey: NodeKey }) {
  const editor = useEditor();
  const contextStore = React.useContext(DiscussionContext);
  const registeredStore = useRegisteredDiscussionStore(editor);
  const store = contextStore ?? registeredStore;
  const suggestions = useEditorSelector(
    (current) => current.plugin(AuthoredReactPlugin).installed,
    { dependsOn: 'configuration' }
  );

  if (!store) return null;

  return suggestions ? (
    <SuggestionDiscussionBlockTrigger blockKey={blockKey} store={store} />
  ) : (
    <DiscussionBlockTriggerButton
      blockKey={blockKey}
      cards={0}
      store={store}
      threads={0}
    />
  );
}

function DiscussionBlockContent({
  blockKey,
  cards,
  children,
  threads,
}: React.PropsWithChildren<{
  blockKey: NodeKey;
  cards: number;
  threads: number;
}>) {
  const store = useDiscussionStore();

  return (
    <div
      className="block w-full sm:flex sm:flex-row sm:justify-between sm:@max-[36rem]:block"
      data-slot="discussion-block"
    >
      <div className="w-full min-w-0">{children}</div>
      <div
        className="relative mb-6 flex h-px shrink-0 justify-start select-none empty:hidden sm:start-0 sm:mb-0 sm:block sm:size-0 sm:@max-[36rem]:mb-6 sm:@max-[36rem]:flex sm:@max-[36rem]:size-auto sm:@max-[36rem]:h-px"
        contentEditable={false}
      >
        <DiscussionBlockTriggerButton
          blockKey={blockKey}
          cards={cards}
          store={store}
          threads={threads}
        />
      </div>
    </div>
  );
}

const DiscussionBlockSlot: RenderNodeWrapperDescriptor<typeof CommentsPlugin> =
  {
    component: DiscussionBlock,
    match: ({ renderPath }) => renderPath.length === 1,
  };

export const DiscussionSlots = {
  afterEditable: Discussion,
  wrapNode: DiscussionBlockSlot,
  wrapRoot: DiscussionRoot,
} satisfies typeof CommentsPlugin.slots;

export const DiscussionKit = [
  ...CommentKit,
  CommentsPlugin.configure({ slots: DiscussionSlots }),
];
