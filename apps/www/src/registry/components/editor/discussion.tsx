'use client';

import { MessageSquareTextIcon, PencilLineIcon } from 'lucide-react';
import { hasPlugin, type NodeKey, provide, slotFacet } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin, useAuthoredGroups } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  nodeViews,
  provideViewFeature,
  type RenderNodeWrapperDescriptor,
  type RenderNodeWrapperProps,
  useEditor,
  useEditorSelector,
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
  attachDiscussionBlockTriggerOffset,
  DISCUSSION_BLOCK_CLASS,
  DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS,
  resolveDiscussionBlockBadge,
} from '@/registry/components/editor/discussion-shared';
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
  element,
}: RenderNodeWrapperProps<typeof CommentsPlugin>) {
  const blockKey = editor.key(element);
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
      !hasPlugin(current, AuthoredReactPlugin) &&
      hasPlugin(current, AuthoredPlugin) &&
      current.state.readOnly,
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
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const setTriggerRef = React.useCallback(
    (trigger: HTMLButtonElement | null) => {
      triggerRef.current = trigger;
      store.setBlockTrigger(blockKey, trigger);
    },
    [blockKey, store]
  );

  const isActive = block.active;
  const visibleComments = commentsPanel.open ? 0 : block.comments;
  const visibleCards =
    commentsPanel.open && commentsPanel.suggestions ? 0 : cards;
  const badge = resolveDiscussionBlockBadge({
    cards: visibleCards,
    diffCommentsOnly,
    hasCardThreads: !commentsPanel.open && visibleCards > 0 && threads > 0,
    isActive,
    visibleComments,
  });
  const hasBadge = badge !== null;

  React.useLayoutEffect(() => {
    const trigger = triggerRef.current;

    if (!hasBadge || !trigger) return undefined;

    return attachDiscussionBlockTriggerOffset(trigger);
  }, [hasBadge]);

  if (!badge) return null;

  const icon =
    badge.icon === 'comment' ? (
      <MessageSquareTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
    ) : (
      <PencilLineIcon aria-hidden="true" className="size-3.5 shrink-0" />
    );

  return (
    <Button
      aria-expanded={isActive}
      aria-label={badge.ariaLabel}
      className="extend-touch-target mt-1 inline-flex h-9 min-h-9 items-center gap-1.5 rounded-md bg-muted/60 px-2.5! py-0 text-xs font-medium text-foreground/75 tabular-nums transition-colors hover:bg-accent hover:text-foreground in-data-[editor-paged=true]:ms-1! in-data-[editor-paged=true]:mt-0.5! in-data-[editor-paged=true]:h-6! in-data-[editor-paged=true]:min-h-6! in-data-[editor-paged=true]:gap-1! in-data-[editor-paged=true]:bg-transparent! in-data-[editor-paged=true]:px-1.5! in-data-[editor-paged=true]:text-muted-foreground! data-[active=true]:bg-accent data-[active=true]:text-foreground sm:ms-1 sm:mt-0.5 sm:h-6 sm:min-h-6 sm:gap-1 sm:bg-transparent sm:px-1.5! sm:text-muted-foreground sm:@max-[36rem]:ms-0 sm:@max-[36rem]:-mt-0.5 sm:@max-[36rem]:h-5 sm:@max-[36rem]:min-h-5 sm:@max-[36rem]:gap-1 sm:@max-[36rem]:bg-muted/60 sm:@max-[36rem]:px-1.5! sm:@max-[36rem]:text-foreground/75 pointer-coarse:h-9 pointer-coarse:min-h-9 pointer-coarse:gap-1.5 pointer-coarse:px-2.5! sm:@max-[36rem]:pointer-coarse:mt-1 sm:@max-[36rem]:pointer-coarse:h-9 sm:@max-[36rem]:pointer-coarse:min-h-9 sm:@max-[36rem]:pointer-coarse:gap-1.5 sm:@max-[36rem]:pointer-coarse:px-2.5!"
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
      title={badge.title}
      type="button"
      variant="ghost"
    >
      {icon}
      <span
        aria-hidden="true"
        className="leading-none after:content-[attr(data-count)]"
        data-count={badge.totalCount}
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
    (current) => hasPlugin(current, AuthoredReactPlugin),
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
    <div className={DISCUSSION_BLOCK_CLASS} data-slot="discussion-block">
      <div className="w-full min-w-0">{children}</div>
      <div
        className={DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS}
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
} satisfies Record<string, unknown>;

export const DiscussionKit = [
  ...CommentKit,
  CommentsPlugin,
  provideViewFeature(nodeViews()),
  ...Object.entries(DiscussionSlots).map(([name, component]) =>
    provide(slotFacet, { component, name, pluginKey: CommentsPlugin.key })
  ),
];
