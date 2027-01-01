'use client';

import { MessageSquareTextIcon, PencilLineIcon } from 'lucide-react';
import {
  type AnnotationHit,
  contributionFacet,
  decoration,
  definePlugin,
  type DOMPart,
  type Editor,
  ends,
  getPluginStore,
  hasPlugin,
  isElementNode,
  isTextNode,
  keymap,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
  span,
  type Span,
  textOf,
  type ViewScope,
} from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  authoredChanges,
  authoredRanges,
  authoredReviewOf,
  authoredSetView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  commentsActiveIds,
  commentsGetSnapshot,
  commentsGetThread,
  commentsSetActive,
  commentsSubscribeSnapshot,
  getCommentBodyText,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  annotationsAt,
  listAnnotations,
  type Mounted,
  mountedOf,
  mountsOf,
} from 'platejs/dom';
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
  hasSameEditorAncestor,
  NO_IDS,
  useCommentsPanelState,
  useRegisterCommentsPanel,
  useRegisteredDiscussionStore,
} from '@/registry/components/editor/discussion-store';
import {
  DiscussionPanelSuggestion,
  SuggestionDiscussionCard,
} from '@/registry/components/editor/discussion-suggestion-card';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

export const ANNOTATION_CHANNELS = [
  'comment',
  'comment-2',
  'comment-hover',
  'comment-active',
  'review',
  'lint-info',
  'lint-warning',
  'lint-error',
] as const;

const FOCUSABLE_PANEL_CONTROL_SELECTOR =
  'textarea:not([disabled]), input:not([disabled]), [contenteditable="true"], button:not([disabled]), [href], select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const mountedForEvent = (editor: Editor, event?: unknown): Mounted | null => {
  const all = [...mountsOf(editor)];
  const target =
    event &&
    typeof event === 'object' &&
    'target' in event &&
    event.target instanceof Element
      ? event.target.closest('[data-editor="true"]')
      : null;
  if (target) {
    const match = all.find((m) => m.host === target);
    if (match) return match;
  }
  const focused = all.find((m) =>
    m.host.contains(m.host.ownerDocument.activeElement)
  );
  return focused ?? mountedOf(editor);
};

const focusPanelContainer = (container: HTMLElement | null): boolean => {
  if (!container) return false;
  const control = container.querySelector<HTMLElement>(
    FOCUSABLE_PANEL_CONTROL_SELECTOR
  );
  if (control) {
    control.focus({ preventScroll: true });
    return true;
  }
  container.focus({ preventScroll: true });
  return true;
};

const schedulePanelFocus = (
  doc: Document,
  selectors: readonly string[]
): void => {
  const attempt = () => {
    for (const selector of selectors) {
      const container = doc.querySelector<HTMLElement>(selector);
      if (focusPanelContainer(container)) return true;
    }
    return false;
  };
  if (attempt()) return;
  const win = doc.defaultView;
  if (win?.requestAnimationFrame) {
    win.requestAnimationFrame(() => {
      if (!attempt()) {
        win.requestAnimationFrame(() => {
          attempt();
        });
      }
    });
  }
};

const normRoot = (root: string | undefined): string | undefined =>
  root === 'main' ? undefined : root;

const lastVisitedAnnotation = new WeakMap<Mounted, string>();

const revealTargetInMounted = (mounted: Mounted, range: Span): void => {
  const { editor, scope } = mounted;
  let revealed = false;
  for (const { id, value } of editor.plugins.getFacet(contributionFacet)) {
    if (id === 'dom.revealTarget' && typeof value === 'function') {
      const changed = (
        value as (
          targetEditor: Editor,
          targetRange: Span,
          targetView?: ViewScope
        ) => unknown
      )(editor, range, scope);
      if (changed) revealed = true;
    }
  }
  if (revealed) mounted.view.decorate();
};

type StepTarget = Readonly<{
  channel: string;
  from: number;
  id: string;
  key: string;
  kind: 'comment' | 'diagnostic' | 'suggestion';
  range: Span;
  to: number;
}>;

const collectStepTargets = (mounted: Mounted): readonly StepTarget[] => {
  const { editor } = mounted;
  const targetRoot = normRoot(mounted.root);
  const targets: StepTarget[] = [];
  const seen = new Set<string>();
  const seenSuggestions = new Set<string>();

  for (const entry of listAnnotations(mounted, ANNOTATION_CHANNELS)) {
    const id = `${entry.source}:${entry.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (entry.channel === 'review') seenSuggestions.add(entry.key);
    const { from, to } = ends(entry.range);
    const kind = entry.channel.startsWith('comment')
      ? 'comment'
      : entry.channel === 'review'
        ? 'suggestion'
        : 'diagnostic';
    targets.push({
      channel: entry.channel,
      from,
      id,
      key: entry.key,
      kind,
      range: entry.range,
      to,
    });
  }

  if (hasPlugin(editor, AuthoredPlugin)) {
    for (const change of authoredChanges(editor)) {
      if (change.state !== 'pending' || seenSuggestions.has(change.id)) {
        continue;
      }
      const inRoot = authoredRanges(editor, change.id)
        .filter((r) => normRoot(ends(r).root) === targetRoot)
        .sort((a, b) => {
          const ae = ends(a);
          const be = ends(b);
          return ae.from - be.from || ae.to - be.to;
        });
      const earliest = inRoot[0];
      if (!earliest) continue;
      const { from, to } = ends(earliest);
      seenSuggestions.add(change.id);
      targets.push({
        channel: 'review',
        from,
        id: `authored:${change.id}`,
        key: change.id,
        kind: 'suggestion',
        range: earliest,
        to,
      });
    }
  }

  targets.sort(
    (a, b) => a.from - b.from || a.to - b.to || a.id.localeCompare(b.id)
  );
  return targets;
};

const stepAnnotation = (
  editor: Editor,
  event: unknown,
  delta: -1 | 1
): boolean => {
  const mounted = mountedForEvent(editor, event);
  if (!mounted) return false;

  mounted.view.flush();
  const targets = collectStepTargets(mounted);
  if (targets.length === 0) return false;

  const caret = rangeOf(selectionOf(editor))?.focus;
  const pos =
    caret && normRoot(caret.root) === normRoot(mounted.root)
      ? caret.pos
      : Number.NaN;
  const ordered = delta > 0 ? targets : [...targets].reverse();
  const last = lastVisitedAnnotation.get(mounted);
  const here = ordered.findIndex(
    (item) => item.from === pos && item.id === last
  );
  const target =
    here === -1
      ? (ordered.find((item) => (item.from - pos) * delta > 0) ?? ordered[0])
      : ordered[(here + 1) % ordered.length];
  if (!target) return false;

  lastVisitedAnnotation.set(mounted, target.id);
  revealTargetInMounted(mounted, target.range);
  const targetPoint = point(target.from, mounted.root);
  editor.update((tx) => select(tx, targetPoint), { save: false });
  void mounted.view.reveal(targetPoint);

  if (
    target.kind === 'comment' &&
    hasPlugin(editor, CommentsPlugin) &&
    commentsGetThread(editor, target.key)
  ) {
    commentsSetActive(editor, [target.key]);
    if (hasPlugin(editor, AuthoredPlugin)) {
      authoredSetView(editor, { activeId: null });
    }
  } else if (
    target.kind === 'suggestion' &&
    hasPlugin(editor, AuthoredPlugin)
  ) {
    if (
      hasPlugin(editor, CommentsPlugin) &&
      commentsActiveIds(editor).length > 0
    ) {
      commentsSetActive(editor, []);
    }
    authoredSetView(editor, { activeId: target.key });
  } else {
    if (
      hasPlugin(editor, CommentsPlugin) &&
      commentsActiveIds(editor).length > 0
    ) {
      commentsSetActive(editor, []);
    }
    if (hasPlugin(editor, AuthoredPlugin)) {
      authoredSetView(editor, { activeId: null });
    }
  }

  return true;
};

const openAnnotationAtCaret = (editor: Editor, event: unknown): boolean => {
  const mounted = mountedForEvent(editor, event);
  if (!mounted) return false;
  mounted.view.flush();

  const caret = rangeOf(selectionOf(editor))?.focus;
  if (!caret) return false;

  const doc = mounted.host.ownerDocument;
  const hits = annotationsAt(mounted, caret, ANNOTATION_CHANNELS);
  const commentIds = hasPlugin(editor, CommentsPlugin)
    ? [
        ...new Set(
          hits
            .filter((hit) => hit.channel.startsWith('comment'))
            .map((hit) => hit.key)
            .filter((id) => Boolean(commentsGetThread(editor, id)))
        ),
      ]
    : [];

  if (commentIds.length > 0) {
    commentsSetActive(editor, commentIds);
    if (hasPlugin(editor, AuthoredPlugin)) {
      authoredSetView(editor, { activeId: null });
    }
    const escaped = CSS.escape(commentIds[0]);
    schedulePanelFocus(doc, [
      `[data-discussion-popover] [data-comment-thread="${escaped}"]`,
      `[data-floating-discussion-card="${escaped}"]`,
      `[data-comment-thread="${escaped}"]`,
    ]);
    return true;
  }

  const reviewHit = hits.find((hit) => hit.channel === 'review');
  const inlineSuggestion =
    !reviewHit && hasPlugin(editor, AuthoredPlugin)
      ? authoredChanges(editor).find(
          (change) =>
            change.state === 'pending' &&
            authoredRanges(editor, change.id).some((r) => {
              const e = ends(r);
              return (
                normRoot(e.root) === normRoot(caret.root) &&
                e.from <= caret.pos &&
                caret.pos <= e.to
              );
            })
        )
      : undefined;
  const suggestionId = reviewHit?.key ?? inlineSuggestion?.id;
  if (suggestionId && hasPlugin(editor, AuthoredPlugin)) {
    if (
      hasPlugin(editor, CommentsPlugin) &&
      commentsActiveIds(editor).length > 0
    ) {
      commentsSetActive(editor, []);
    }
    authoredSetView(editor, { activeId: suggestionId });
    const escaped = CSS.escape(suggestionId);
    schedulePanelFocus(doc, [
      `[data-discussion-popover] [data-suggestion-review="${escaped}"]`,
      `[data-floating-discussion-card="${escaped}"]`,
      `[data-suggestion-review="${escaped}"]`,
    ]);
    return true;
  }

  if (hits.some((hit) => hit.channel.startsWith('lint-'))) {
    schedulePanelFocus(doc, [
      '[data-slot="lint-popover"]',
      '[data-slot="guardrails-popover"]',
    ]);
    return true;
  }

  return false;
};

type PendingSuggestionHit = Readonly<{
  change: AuthoredChange;
  range: Span;
}>;

const describeAnnotationHits = (
  editor: Editor,
  hits: readonly AnnotationHit[],
  suggestions: readonly PendingSuggestionHit[],
  getUserName: (id: string) => string | undefined
): string => {
  const parts: string[] = [];
  const seen = new Set<string>();

  for (const hit of hits) {
    const idKey = `${hit.source}:${hit.key}`;
    if (seen.has(idKey)) continue;
    seen.add(idKey);

    if (
      hit.channel.startsWith('comment') &&
      hasPlugin(editor, CommentsPlugin)
    ) {
      const thread = commentsGetThread(editor, hit.key);
      if (thread) {
        const author = getUserName(thread.userId) ?? thread.userId;
        const firstMessage = thread.messages[0];
        const preview = firstMessage
          ? getCommentBodyText(firstMessage.body).trim().slice(0, 80)
          : '';
        parts.push(
          preview ? `Comment by ${author}: ${preview}` : `Comment by ${author}`
        );
        continue;
      }
      parts.push('Comment');
      continue;
    }

    if (hit.channel === 'review') {
      parts.push('Suggestion');
      continue;
    }

    if (hit.channel.startsWith('lint-')) {
      const level =
        hit.channel === 'lint-error'
          ? 'Lint error'
          : hit.channel === 'lint-warning'
            ? 'Lint warning'
            : 'Lint note';
      const snippet = textOf(editor, hit.range).trim().slice(0, 80);
      parts.push(snippet ? `${level}: ${snippet}` : level);
    }
  }

  for (const { change, range } of suggestions) {
    const author = getUserName(change.author) ?? change.author;
    const snippet = textOf(editor, range).trim().slice(0, 80);
    if (author) {
      parts.push(
        snippet
          ? `Suggestion by ${author}: ${snippet}`
          : `Suggestion by ${author}`
      );
    } else {
      parts.push(snippet ? `Suggestion: ${snippet}` : 'Suggestion');
    }
  }

  return parts.join('. ');
};

const ANNOUNCE_WAIT_MS = 200;

const startAnnotationAnnouncer = (
  editor: Editor,
  mounted: Mounted,
  describe: (
    hits: readonly AnnotationHit[],
    suggestions: readonly PendingSuggestionHit[]
  ) => string
): (() => void) | undefined => {
  const { host, root, scope } = mounted;
  const targetRoot = normRoot(root);
  const first = [...mountsOf(editor)].find(
    (m) => m.scope === scope && normRoot(m.root) === targetRoot
  );
  if (first && first !== mounted) return undefined;

  const page = host.ownerDocument;
  const live = page.createElement('div');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');
  live.style.cssText =
    'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  host.after(live);

  let told: readonly string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const look = () => {
    const active = (host.getRootNode() as Document | ShadowRoot).activeElement;
    const isHeard =
      page.visibilityState === 'visible' &&
      active instanceof Element &&
      active.closest('[data-editor="true"]') === host;
    if (!isHeard) return;

    const caret = rangeOf(selectionOf(editor))?.focus;
    const inRoot = Boolean(caret && normRoot(caret.root) === targetRoot);
    const hits =
      caret && inRoot ? annotationsAt(mounted, caret, ANNOTATION_CHANNELS) : [];
    const reviewKeys = new Set(
      hits.filter((h) => h.channel === 'review').map((h) => h.key)
    );
    const suggestions: PendingSuggestionHit[] =
      caret && inRoot && hasPlugin(editor, AuthoredPlugin)
        ? authoredChanges(editor).flatMap((change) => {
            if (change.state !== 'pending' || reviewKeys.has(change.id)) {
              return [];
            }
            const matched = authoredRanges(editor, change.id).find((r) => {
              const e = ends(r);
              return (
                normRoot(e.root) === targetRoot &&
                e.from <= caret.pos &&
                caret.pos <= e.to
              );
            });
            return matched ? [{ change, range: matched }] : [];
          })
        : [];

    const names = [
      ...hits.map((h) => JSON.stringify([h.source, h.key])),
      ...suggestions.map(({ change }) =>
        JSON.stringify(['authored', change.id])
      ),
    ].sort();
    if (names.join(',') === told.join(',')) return;
    const isNew = names.some((name) => !told.includes(name));
    told = names;
    const text = isNew ? describe(hits, suggestions) : '';
    if (live.textContent === text) live.textContent = '';
    live.textContent = text;
  };

  const stop = editor.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(look, ANNOUNCE_WAIT_MS);
  });

  return () => {
    clearTimeout(timer);
    stop();
    live.remove();
  };
};

function AnnotationAnnouncer({ mounted }: { mounted: SlotProps['mounted'] }) {
  const editor = useEditor();
  const userDirectory = useUserDirectory();
  const describe = React.useEffectEvent(
    (
      hits: readonly AnnotationHit[],
      suggestions: readonly PendingSuggestionHit[]
    ) =>
      describeAnnotationHits(
        editor,
        hits,
        suggestions,
        (id) => userDirectory.getUser(id)?.name
      )
  );

  React.useEffect(() => {
    if (!mounted) return undefined;
    return startAnnotationAnnouncer(editor, mounted, describe);
  }, [editor, mounted]);

  return null;
}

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
    if (!host || hasSameEditorAncestor(editor, host)) {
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
      <AnnotationAnnouncer mounted={props.mounted} />
    </DiscussionRoot>
  );
}

export const DiscussionBlockPlugin = definePlugin({
  key: 'discussionBlock',
  build: () => [
    keymap('discussionBlock', {
      nextAnnotation: {
        handler: ({ editor, event }) => stepAnnotation(editor, event, 1),
        keys: 'alt+f8',
        readOnly: true,
      },
      openAnnotation: {
        handler: ({ editor, event }) => openAnnotationAtCaret(editor, event),
        keys: 'alt+c',
        readOnly: true,
      },
      prevAnnotation: {
        handler: ({ editor, event }) => stepAnnotation(editor, event, -1),
        keys: 'shift+alt+f8',
        readOnly: true,
      },
    }),
    decoration({
      pluginKey: 'discussionBlock',
      nodes: (state, { editor, visible }) => {
        const hasComments =
          hasPlugin(editor, CommentsPlugin) &&
          (() => {
            const snap = commentsGetSnapshot(editor);
            return snap.threadIds.length > 0 || snap.pending !== null;
          })();
        const hasAuthored = hasPlugin(editor, AuthoredPlugin);
        if (!hasComments && !hasAuthored) return [];

        const seen = new Set<NodeKey>();
        const out: Array<readonly [NodeKey, DOMPart]> = [];
        for (const range of visible) {
          const { from, to, root } = ends(range);
          const size = state.doc.size(root);
          if (size <= 0) continue;
          const start = Math.max(0, Math.min(from, size));
          const end = Math.max(start, Math.min(to, size));
          if (start >= end) continue;
          for (const { key, node, size: width } of state.doc.blocks(
            span(start, end, root)
          )) {
            if (seen.has(key) || !isElementNode(node)) continue;
            seen.add(key);
            if (!usesInlineTriggerWidget(state.schema, node)) continue;
            if (
              !hasComments &&
              !(hasAuthored && primarySuggestionCardsOf(editor, key).length > 0)
            ) {
              continue;
            }
            out.push([
              key,
              {
                at: Math.max(0, width - 2),
                key: `${DISCUSSION_BLOCK_WIDGET_PREFIX}${key}`,
                kind: 'widget',
              },
            ]);
          }
        }
        return out;
      },
      observe: ({ editor, refresh }) => {
        const unsubs: Array<() => void> = [];
        if (hasPlugin(editor, CommentsPlugin)) {
          unsubs.push(commentsSubscribeSnapshot(editor, () => refresh([])));
        }
        if (hasPlugin(editor, AuthoredPlugin)) {
          unsubs.push(
            getPluginStore(editor, AuthoredPlugin.key).subscribe(() =>
              refresh([])
            )
          );
        }
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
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
