'use client';

import { MessageSquareTextIcon, PencilLineIcon } from 'lucide-react';
import {
  decorationFacet,
  definePlugin,
  ends,
  getPluginStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  provide,
  span,
  widthOf,
} from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  authoredRanges,
  authoredReviewOf,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  commentsGetSnapshot,
  commentsSubscribeSnapshot,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  type SlotProps,
  slotView,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  type WidgetProps,
  widgetView,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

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
  useCommentsPanelState,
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

const primarySuggestionCardsOf = (
  editor: ReturnType<typeof useEditor>,
  blockKey: NodeKey
): readonly AuthoredChange[] => {
  if (!hasPlugin(editor, AuthoredPlugin)) return [];
  const cards = authoredReviewOf(editor, blockKey);
  if (cards.length === 0) return cards;
  const blockAt = editor.doc.node(blockKey)?.at;
  if (!blockAt) return cards;
  const { root } = blockAt;
  return cards.filter((card) => {
    let earliestPos = Number.POSITIVE_INFINITY;
    let earliestKey: NodeKey | null = null;
    for (const range of authoredRanges(editor, card.id)) {
      const { from, root: rangeRoot } = ends(range);
      if (rangeRoot !== root) continue;
      const top = editor.doc.resolve(point(from, root))[0];
      if (top && from < earliestPos) {
        earliestPos = from;
        earliestKey = top.key;
      }
    }
    return earliestKey === null || earliestKey === blockKey;
  });
};

function SuggestionDiscussionBlockTrigger({
  blockKey,
  store,
}: {
  blockKey: NodeKey;
  store: DiscussionStore;
}) {
  const cards = useEditorSelector((current) =>
    primarySuggestionCardsOf(current, blockKey)
  );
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
  const readOnly = useEditorReadOnly();
  const commentsPanel = useCommentsPanelState(editor);
  const diffCommentsOnly = useEditorSelector(
    (current) =>
      !hasPlugin(current, AuthoredReactPlugin) &&
      hasPlugin(current, AuthoredPlugin) &&
      (readOnly || current.readOnly),
    { dependsOn: ['configuration', 'configuration'] }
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

const DISCUSSION_BLOCK_WIDGET_NAME = 'discussion-block';
const DISCUSSION_BLOCK_WIDGET_PREFIX = `${DISCUSSION_BLOCK_WIDGET_NAME}:`;

const isSchemaTextblock = (
  schema: {
    readonly nodes: Readonly<
      Record<
        string,
        {
          readonly content?: string;
          readonly inline?: boolean;
          readonly void?: boolean;
        }
      >
    >;
  },
  type: string
): boolean => {
  const spec = schema.nodes[type];
  return (
    !!spec &&
    !spec.inline &&
    !spec.void &&
    /\b(?:text|inline)\b/.test(spec.content ?? 'text')
  );
};

function DiscussionBlockWidget({ widget }: WidgetProps) {
  const blockKey = widget.slice(
    DISCUSSION_BLOCK_WIDGET_PREFIX.length
  ) as NodeKey;

  return <DiscussionBlockTrigger blockKey={blockKey} />;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

interface BlockPortalEntry {
  readonly blockKey: NodeKey;
  readonly container: HTMLElement;
}

const usesInlineTriggerWidget = (
  schema: ReturnType<typeof useEditor>['state']['schema'],
  node: NodeJSON
): boolean => {
  if (!isElementNode(node) || !isSchemaTextblock(schema, node.type)) {
    return false;
  }
  const lastChild = node.children.at(-1);
  if (!lastChild || !isTextNode(lastChild)) return false;
  return lastChild.text.length > 0 || node.children.length === 1;
};

function DiscussionBlockPortals({
  mounted,
}: {
  mounted: SlotProps['mounted'];
}) {
  const editor = useEditor();
  const [entries, setEntries] = React.useState<readonly BlockPortalEntry[]>([]);
  const containersRef = React.useRef<
    Map<HTMLElement, { container: HTMLElement; unregister?: () => void }>
  >(new Map());

  useIsomorphicLayoutEffect(() => {
    const host = mounted?.host;
    if (!host || host.parentElement?.closest('[data-editor="true"]')) {
      for (const entry of containersRef.current.values()) {
        entry.unregister?.();
        entry.container.remove();
      }
      containersRef.current.clear();
      setEntries([]);
      return undefined;
    }

    const sync = () => {
      const nextEntries: BlockPortalEntry[] = [];
      const seen = new Set<HTMLElement>();

      for (const child of Array.from(host.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const blockKey = child.getAttribute('data-editor-node-key');
        if (!blockKey) continue;
        const node = editor.state.doc.node(blockKey as NodeKey)?.value;
        if (node && usesInlineTriggerWidget(editor.state.schema, node)) {
          continue;
        }
        seen.add(child);
        let record = containersRef.current.get(child);
        if (!record) {
          const container = child.ownerDocument.createElement('span');
          container.className = DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS;
          container.setAttribute('data-slot', 'discussion-block');
          container.setAttribute('data-editor-foreign-surface', 'true');
          container.setAttribute('contenteditable', 'false');
          for (const cls of DISCUSSION_BLOCK_CLASS.split(' ')) {
            if (cls) child.classList.add(cls);
          }
          const unregister = mounted.foreign.register(
            container,
            blockKey as NodeKey
          );
          record = { container, unregister };
          containersRef.current.set(child, record);
        }
        if (child.lastElementChild !== record.container) {
          child.appendChild(record.container);
        }
        nextEntries.push({
          blockKey: blockKey as NodeKey,
          container: record.container,
        });
      }

      for (const [blockEl, record] of [...containersRef.current.entries()]) {
        if (!seen.has(blockEl)) {
          record.unregister?.();
          record.container.remove();
          containersRef.current.delete(blockEl);
        }
      }

      setEntries((prev) =>
        prev.length === nextEntries.length &&
        prev.every(
          (entry, index) =>
            entry.blockKey === nextEntries[index]?.blockKey &&
            entry.container === nextEntries[index]?.container
        )
          ? prev
          : nextEntries
      );
    };

    sync();

    const stopDoc = editor.subscribe(() => {
      sync();
    });
    const stopView = mounted.view.subscribe(() => {
      sync();
    });
    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            sync();
          })
        : null;
    observer?.observe(host, { childList: true });

    return () => {
      stopDoc();
      stopView();
      observer?.disconnect();
      for (const entry of containersRef.current.values()) {
        entry.unregister?.();
        entry.container.remove();
      }
      containersRef.current.clear();
    };
  }, [editor, mounted]);

  return (
    <>
      {entries.map(({ blockKey, container }) =>
        createPortal(
          <DiscussionBlockTrigger blockKey={blockKey} />,
          container,
          blockKey
        )
      )}
    </>
  );
}

function DiscussionRootWithPortals(props: SlotProps) {
  return (
    <DiscussionRoot {...props}>
      {props.children}
      <DiscussionBlockPortals mounted={props.mounted} />
    </DiscussionRoot>
  );
}

export const DiscussionBlockPlugin = definePlugin({
  key: 'discussionBlock',
  build: () => [
    provide(decorationFacet, {
      decorate: ({ editor, state, visible }) => {
        const hasComments =
          hasPlugin(editor, CommentsPlugin) &&
          (() => {
            const snap = commentsGetSnapshot(editor);
            return snap.threadIds.length > 0 || snap.pending !== null;
          })();
        const hasAuthored = hasPlugin(editor, AuthoredPlugin);
        if (!hasComments && !hasAuthored) return [];

        const visibleRoots = new Set<string | undefined>(
          visible.map((range) => ends(range).root)
        );
        const roots =
          visibleRoots.size > 0
            ? [...visibleRoots]
            : [undefined, ...state.doc.roots()];

        const out: Array<{
          readonly at: ReturnType<typeof point>;
          readonly block: false;
          readonly key: string;
          readonly kind: 'widget';
        }> = [];
        for (const root of roots) {
          const size = state.doc.size(root);
          if (size <= 0) continue;
          for (const [key, at, node] of state.doc.nodes(span(0, size, root))) {
            if (!isElementNode(node)) continue;
            const loc = state.doc.path(at);
            if (!loc || loc.path.length !== 1) continue;
            if (!usesInlineTriggerWidget(state.schema, node)) continue;
            if (
              !hasComments &&
              !(hasAuthored && primarySuggestionCardsOf(editor, key).length > 0)
            ) {
              continue;
            }
            const width = widthOf(state, node);
            const endInside = at.pos + Math.max(2, width) - 1;
            out.push({
              at: point(endInside, at.root),
              block: false,
              key: `${DISCUSSION_BLOCK_WIDGET_PREFIX}${key}`,
              kind: 'widget',
            });
          }
        }
        return out;
      },
      observe: ({ editor, refresh }) => {
        const unsubs: Array<() => void> = [];
        if (hasPlugin(editor, CommentsPlugin)) {
          unsubs.push(commentsSubscribeSnapshot(editor, refresh));
        }
        if (hasPlugin(editor, AuthoredPlugin)) {
          unsubs.push(
            getPluginStore(editor, AuthoredPlugin.key).subscribe(refresh)
          );
        }
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
      pluginKey: 'discussionBlock',
    }),
    widgetView({
      component: DiscussionBlockWidget,
      name: DISCUSSION_BLOCK_WIDGET_NAME,
    }),
  ],
});

export const DiscussionSlots = {
  afterEditable: Discussion,
  wrapRoot: DiscussionRootWithPortals,
} satisfies Record<string, unknown>;

export const DiscussionKit = [
  ...CommentKit,
  CommentsPlugin,
  DiscussionBlockPlugin,
  slotView('afterEditable', Discussion),
  slotView('wrapRoot', DiscussionRootWithPortals),
];
