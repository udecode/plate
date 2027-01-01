'use client';

import {
  allBlocks,
  contributionFacet,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type NodeKey,
  span,
  type Span,
  type ViewScope,
} from 'platejs';
import type { AuthoredChange } from 'platejs/authored';
import {
  AuthoredPlugin,
  authoredReviewOf,
  authoredView,
} from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  commentsCancel,
  commentsActiveIds,
  commentsGetSnapshot,
  commentsSubscribeActive,
  commentsSubscribeSnapshot,
} from 'platejs/comments';
import {
  CommentsPlugin,
  type CommentThreadIndex,
  useCommentThreadIndex,
  usePendingComment,
} from 'platejs/comments/react';
import {
  isComposingKeyEvent,
  type Mounted,
  mountedOf,
  mountsOf,
} from 'platejs/dom';
import { type SlotProps, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import {
  registerAnnotationPanel,
  registerAnnotationPanelHost,
} from '@/registry/components/editor/floating-popover';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

type RuntimeEditor = ReturnType<typeof useEditor>;

export type DiscussionItem =
  | Readonly<{
      blockKeys: readonly NodeKey[];
      createdAt: Date;
      id: string;
      kind: 'comment';
    }>
  | Readonly<{
      createdAt: Date;
      group: AuthoredChange;
      id: string;
      kind: 'suggestion';
      threadIds: readonly string[];
    }>;

export type CommentItem = Extract<DiscussionItem, { kind: 'comment' }>;

export type SuggestionItem = Extract<DiscussionItem, { kind: 'suggestion' }>;

export type CommentAnchor = Readonly<{
  changeId: string | null;
  range: Span | null;
}>;

export type DiscussionBlockSnapshot = Readonly<{
  active: boolean;
  comments: number;
}>;

export type DiscussionTarget = Readonly<{
  anchor: HTMLElement;
  blockKey: NodeKey;
}>;

export type DiscussionSnapshot = Readonly<{
  lastTrigger: NodeKey | null;
  target: DiscussionTarget | null;
}>;

const EMPTY_BLOCK_SNAPSHOT: DiscussionBlockSnapshot = Object.freeze({
  active: false,
  comments: 0,
});
const EMPTY_DISCUSSION_SNAPSHOT: DiscussionSnapshot = Object.freeze({
  lastTrigger: null,
  target: null,
});

export const DISCUSSION_PAGE_SIZE = 20;
export const DISCUSSION_DOCUMENT_DEPENDENCIES = ['document'] as const;

type CommentsPanelState = Readonly<{
  composer: boolean;
  open: boolean;
  suggestions: boolean;
}>;
type CommentsPanelClaim = { composer: boolean; suggestions: boolean };
type CommentsPanelRegistry = {
  claims: Set<CommentsPanelClaim>;
  listeners: Set<() => void>;
  snapshot: CommentsPanelState;
};

const EMPTY_COMMENTS_PANEL_STATE: CommentsPanelState = Object.freeze({
  composer: false,
  open: false,
  suggestions: false,
});

const commentsPanelByOwner = new WeakMap<object, CommentsPanelRegistry>();

const getCommentsPanelOwner = (editor: RuntimeEditor): object => {
  if (hasPlugin(editor, CommentsPlugin)) {
    return getPluginStore(editor, CommentsPlugin.key);
  }
  return editor;
};

const getOrCreateCommentsPanelRegistry = (
  owner: object
): CommentsPanelRegistry => {
  let registry = commentsPanelByOwner.get(owner);
  if (!registry) {
    registry = {
      claims: new Set(),
      listeners: new Set(),
      snapshot: EMPTY_COMMENTS_PANEL_STATE,
    };
    commentsPanelByOwner.set(owner, registry);
  }
  return registry;
};

const syncCommentsPanelSnapshot = (
  owner: object,
  registry: CommentsPanelRegistry
) => {
  const open = registry.claims.size > 0;
  let composer = false;
  let suggestions = false;
  for (const claim of registry.claims) {
    if (claim.composer) composer = true;
    if (claim.suggestions) suggestions = true;
    if (composer && suggestions) break;
  }
  const changed =
    registry.snapshot.open !== open ||
    registry.snapshot.composer !== composer ||
    registry.snapshot.suggestions !== suggestions;
  if (changed) {
    registry.snapshot = open
      ? Object.freeze({ composer, open, suggestions })
      : EMPTY_COMMENTS_PANEL_STATE;
    for (const listener of [...registry.listeners]) {
      listener();
    }
  }
  if (registry.claims.size === 0 && registry.listeners.size === 0) {
    commentsPanelByOwner.delete(owner);
  }
};

/**
 * Registers an application Comments sidebar panel for the current editor's
 * runtime owner so `DiscussionKit` and `FloatingDiscussionKit` yield margin
 * cards, panel-owned block triggers, and duplicate popovers strictly for that
 * editor. Pass `suggestions: true` when the panel also renders authored
 * suggestion cards.
 */
export const useRegisterCommentsPanel = (
  options?: Readonly<{
    composer?: boolean;
    container?: React.RefObject<HTMLElement | null> | HTMLElement | null;
    suggestions?: boolean;
  }>
) => {
  const editor = useEditor();
  const owner = getCommentsPanelOwner(editor);
  const composer = Boolean(options?.composer);
  const container = options?.container ?? null;
  const suggestions = Boolean(options?.suggestions);
  const claimRef = React.useRef<CommentsPanelClaim | null>(null);

  useIsomorphicLayoutEffect(() => {
    const claim: CommentsPanelClaim = { composer, suggestions };
    claimRef.current = claim;
    const registry = getOrCreateCommentsPanelRegistry(owner);
    registry.claims.add(claim);
    syncCommentsPanelSnapshot(owner, registry);
    const unregisterHost = registerAnnotationPanelHost(editor, 'sidebar');

    return () => {
      unregisterHost();
      if (claimRef.current === claim) {
        claimRef.current = null;
      }
      registry.claims.delete(claim);
      syncCommentsPanelSnapshot(owner, registry);
    };
  }, [editor, owner]);

  useIsomorphicLayoutEffect(() => {
    const element =
      container instanceof HTMLElement ? container : container?.current;
    if (!element) return undefined;
    return registerAnnotationPanel(editor, { element, kind: 'sidebar' });
  }, [container, editor]);

  useIsomorphicLayoutEffect(() => {
    const claim = claimRef.current;
    if (
      !claim ||
      (claim.composer === composer && claim.suggestions === suggestions)
    ) {
      return;
    }
    claim.composer = composer;
    claim.suggestions = suggestions;
    const registry = commentsPanelByOwner.get(owner);
    if (registry) {
      syncCommentsPanelSnapshot(owner, registry);
    }
  }, [composer, owner, suggestions]);
};

/** Whether an application Comments panel is currently registered for this editor. */
export const hasOpenCommentsPanel = (editor: RuntimeEditor): boolean =>
  Boolean(
    commentsPanelByOwner.get(getCommentsPanelOwner(editor))?.snapshot.open
  );

/** Whether an application Comments panel is registered for this editor's runtime owner. */
export const useCommentsPanelState = (
  editor: RuntimeEditor
): CommentsPanelState => {
  const owner = getCommentsPanelOwner(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const registry = getOrCreateCommentsPanelRegistry(owner);
      registry.listeners.add(listener);
      return () => {
        registry.listeners.delete(listener);
        if (registry.claims.size === 0 && registry.listeners.size === 0) {
          commentsPanelByOwner.delete(owner);
        }
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(
    () =>
      commentsPanelByOwner.get(owner)?.snapshot ?? EMPTY_COMMENTS_PANEL_STATE,
    [owner]
  );

  return React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_COMMENTS_PANEL_STATE
  );
};

export const NO_GROUPS: readonly AuthoredChange[] = Object.freeze([]);
export const NO_IDS: readonly string[] = Object.freeze([]);
const NO_THREADS: ReadonlyMap<string, readonly string[]> = new Map();

const sameSpan = (a: Span | null, b: Span | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.anchor.pos === b.anchor.pos &&
    a.anchor.root === b.anchor.root &&
    a.focus.pos === b.focus.pos &&
    a.focus.root === b.focus.root);

export const sameGroups = (
  left: readonly AuthoredChange[],
  right: readonly AuthoredChange[]
) =>
  left.length === right.length &&
  left.every(
    (group, index) =>
      group.id === right[index]?.id &&
      group.edits.length === right[index].edits.length &&
      group.edits.every((e, i) => e === right[index].edits[i])
  );

export const sameCommentAnchor = (
  left: CommentAnchor | null,
  right: CommentAnchor | null
) =>
  left?.changeId === right?.changeId &&
  sameSpan(left?.range ?? null, right?.range ?? null);

export const suggestionItemOf = (
  threads: ReadonlyMap<string, readonly string[]>,
  group: AuthoredChange
): SuggestionItem => ({
  createdAt: new Date(group.createdAt ?? 0),
  group,
  id: group.id,
  kind: 'suggestion',
  threadIds: threads.get(group.id) ?? NO_IDS,
});

const sameBlockSnapshot = (
  left: DiscussionBlockSnapshot | undefined,
  right: DiscussionBlockSnapshot
) => left?.active === right.active && left.comments === right.comments;

const createDiscussionStore = () => {
  const listeners = new Set<() => void>();
  const blockListeners = new Map<NodeKey, Set<() => void>>();
  const blockTriggers = new Map<NodeKey, HTMLElement>();
  const blockTriggerElements = new Set<HTMLElement>();
  const blockSnapshots = new Map<NodeKey, DiscussionBlockSnapshot>();
  const threadListeners = new Set<() => void>();
  let blockCounts = new Map<NodeKey, number>();
  let prepareSelection:
    | ((
        blockKey: NodeKey,
        anchor: HTMLElement
      ) => boolean | 'open' | 'toggle' | void)
    | null = null;
  let suggestionThreads = NO_THREADS;
  let snapshot = EMPTY_DISCUSSION_SNAPSHOT;

  const notifyBlocks = (keys: ReadonlySet<NodeKey>) => {
    keys.forEach((key) => {
      blockListeners.get(key)?.forEach((listener) => {
        listener();
      });
    });
  };
  const readBlockSnapshot = (blockKey: NodeKey): DiscussionBlockSnapshot => {
    const active = snapshot.target?.blockKey === blockKey;
    const comments = blockCounts.get(blockKey) ?? 0;

    return active || comments > 0 ? { active, comments } : EMPTY_BLOCK_SNAPSHOT;
  };
  const publishBlockSnapshots = (keys: ReadonlySet<NodeKey>) => {
    const changedKeys = new Set<NodeKey>();

    keys.forEach((key) => {
      const previous = blockSnapshots.get(key);
      const next = readBlockSnapshot(key);

      if (next === EMPTY_BLOCK_SNAPSHOT) blockSnapshots.delete(key);
      else if (previous && sameBlockSnapshot(previous, next)) return;
      else blockSnapshots.set(key, next);
      if (previous !== next) changedKeys.add(key);
    });
    notifyBlocks(changedKeys);
  };
  const publishTarget = (target: DiscussionTarget | null) => {
    if (snapshot.target === target) return;

    const keys = new Set<NodeKey>();

    if (snapshot.target) keys.add(snapshot.target.blockKey);
    if (target) keys.add(target.blockKey);
    snapshot = { ...snapshot, target };
    listeners.forEach((listener) => {
      listener();
    });
    publishBlockSnapshots(keys);
  };

  return {
    clearTarget() {
      publishTarget(null);
    },
    forgetTrigger() {
      if (!snapshot.lastTrigger) return;

      snapshot = { ...snapshot, lastTrigger: null };
      listeners.forEach((listener) => {
        listener();
      });
    },
    getBlockSnapshot(key: NodeKey) {
      return blockSnapshots.get(key) ?? EMPTY_BLOCK_SNAPSHOT;
    },
    getBlockTrigger(key: NodeKey) {
      return blockTriggers.get(key) ?? null;
    },
    isBlockTrigger(target: Element) {
      const trigger = target.closest<HTMLElement>(
        '[data-discussion-block-trigger]'
      );

      return Boolean(trigger && blockTriggerElements.has(trigger));
    },
    getSnapshot: () => snapshot,
    getThreads: () => suggestionThreads,
    selectBlock(blockKey: NodeKey, anchor: HTMLElement) {
      if (!prepareSelection) return;

      const decision = prepareSelection(blockKey, anchor);
      if (decision === false) return;

      snapshot = { ...snapshot, lastTrigger: blockKey };
      const shouldClose =
        decision !== 'open' &&
        snapshot.target?.blockKey === blockKey &&
        snapshot.target.anchor === anchor &&
        anchor.isConnected;
      publishTarget(shouldClose ? null : { anchor, blockKey });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    subscribeBlock(key: NodeKey, listener: () => void) {
      const keyListeners = blockListeners.get(key) ?? new Set<() => void>();

      keyListeners.add(listener);
      blockListeners.set(key, keyListeners);

      return () => {
        keyListeners.delete(listener);
        if (keyListeners.size === 0) blockListeners.delete(key);
      };
    },
    subscribeThreads: (listener: () => void) => {
      threadListeners.add(listener);

      return () => threadListeners.delete(listener);
    },
    setPrepareSelection(next: typeof prepareSelection) {
      prepareSelection = next;
    },
    setBlockTrigger(key: NodeKey, element: HTMLElement | null) {
      const previous = blockTriggers.get(key);
      if (previous) blockTriggerElements.delete(previous);
      if (element) {
        blockTriggers.set(key, element);
        blockTriggerElements.add(element);
      } else {
        blockTriggers.delete(key);
        if (
          previous &&
          snapshot.target?.blockKey === key &&
          snapshot.target.anchor === previous
        ) {
          publishTarget(null);
        }
      }
    },
    syncIndex(index: CommentThreadIndex) {
      const previousKeys = new Set(blockCounts.keys());
      const nextCounts = new Map<NodeKey, number>();

      index.blockThreads.forEach((ids, blockKey) => {
        if (ids.length > 0) {
          nextCounts.set(blockKey as NodeKey, ids.length);
        }
      });
      blockCounts = nextCounts;
      if (suggestionThreads !== index.groupThreads) {
        suggestionThreads = index.groupThreads;
        threadListeners.forEach((listener) => {
          listener();
        });
      }
      publishBlockSnapshots(new Set([...previousKeys, ...blockCounts.keys()]));
    },
  };
};

export type DiscussionStore = ReturnType<typeof createDiscussionStore>;

type DiscussionStoreRegistry = {
  listeners: Set<() => void>;
  store: DiscussionStore | null;
};

const discussionStoreByOwner = new WeakMap<object, DiscussionStoreRegistry>();

const getOrCreateDiscussionStoreRegistry = (
  owner: object
): DiscussionStoreRegistry => {
  let registry = discussionStoreByOwner.get(owner);
  if (!registry) {
    registry = { listeners: new Set(), store: null };
    discussionStoreByOwner.set(owner, registry);
  }
  return registry;
};

export const useRegisteredDiscussionStore = (
  editor: RuntimeEditor
): DiscussionStore | null => {
  const owner = getCommentsPanelOwner(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const registry = getOrCreateDiscussionStoreRegistry(owner);
      registry.listeners.add(listener);
      return () => {
        registry.listeners.delete(listener);
        if (registry.store === null && registry.listeners.size === 0) {
          discussionStoreByOwner.delete(owner);
        }
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(
    () => discussionStoreByOwner.get(owner)?.store ?? null,
    [owner]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
};

export const DiscussionContext = React.createContext<DiscussionStore | null>(
  null
);
const CommentThreadIndexContext =
  React.createContext<CommentThreadIndex | null>(null);

export const SuggestionsInstalledContext = React.createContext(false);

export const useDiscussionStore = () => {
  const store = React.useContext(DiscussionContext);

  if (!store) throw new Error('Discussion requires DiscussionSlots.');

  return store;
};

export const useDiscussionThreadIndex = () => {
  const index = React.useContext(CommentThreadIndexContext);

  if (!index) throw new Error('Discussion requires DiscussionSlots.');

  return index;
};

export const readAuthoredViewMode = (editor: RuntimeEditor) => {
  const current = hasPlugin(editor, AuthoredPlugin)
    ? authoredView(editor)
    : null;

  if (!current) return null;

  return current.mode === 'accepted' || current.mode === 'original'
    ? `preview:${current.mode}`
    : current.intent;
};

export const resolveBlockPath = (
  editor: RuntimeEditor,
  blockKey: NodeKey,
  root?: string
): readonly [number] | null => {
  const roots =
    root !== undefined ? [root] : [undefined, ...editor.state.doc.roots()];
  for (const currentRoot of roots) {
    const size = editor.state.doc.size(currentRoot);
    if (size <= 0) continue;
    for (const [key, at, node] of editor.state.doc.nodes(
      span(0, size, currentRoot)
    )) {
      if (!isElementNode(node)) continue;
      const loc = editor.state.doc.path(at);
      if (!loc || loc.path.length !== 1) continue;
      if (key === blockKey) {
        return [loc.path[0] ?? 0];
      }
    }
  }

  const blocks = allBlocks(editor);

  for (let index = 0; index < blocks.length; index += 1) {
    if (blocks[index]?.key === blockKey) {
      return [index];
    }
  }

  return null;
};

export const normEditorRoot = (root?: string): string | undefined =>
  root === 'main' ? undefined : root;

export const mountedForEditorEvent = (
  editor: RuntimeEditor,
  event?: unknown
): Mounted | null => {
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
  return (
    all.find((m) => m.host.contains(m.host.ownerDocument.activeElement)) ??
    mountedOf(editor)
  );
};

export const revealRangeInMount = (
  editor: RuntimeEditor,
  mounted: Mounted | null,
  range: Span
): void => {
  let revealed = false;
  for (const { id, value } of editor.plugins.getFacet(contributionFacet)) {
    if (
      id === 'dom.revealTarget' &&
      typeof value === 'function' &&
      (value as (e: RuntimeEditor, r: Span, v?: ViewScope) => unknown)(
        editor,
        range,
        mounted?.scope
      )
    ) {
      revealed = true;
    }
  }
  if (revealed) mounted?.view.decorate();
};

export const hasSameEditorAncestor = (
  editor: RuntimeEditor,
  host: HTMLElement
): boolean => {
  const ownHosts = new Set([...mountsOf(editor)].map((m) => m.host));
  for (
    let ancestor = host.parentElement?.closest<HTMLElement>(
      '[data-editor="true"]'
    );
    ancestor;
    ancestor = ancestor.parentElement?.closest<HTMLElement>(
      '[data-editor="true"]'
    )
  ) {
    if (ownHosts.has(ancestor)) return true;
  }
  return false;
};

const useDiscussionController = (mounted: SlotProps['mounted']) => {
  const editor = useEditor();
  const owner = getCommentsPanelOwner(editor);
  const isNested = Boolean(
    mounted && hasSameEditorAncestor(editor, mounted.host)
  );
  const areaRoot = mounted ? (mounted.root ?? 'main') : undefined;
  const threadIndex = useCommentThreadIndex(
    mounted && !isNested ? { areaRoot, scope: mounted.scope } : undefined
  );
  const [store] = React.useState(createDiscussionStore);

  useIsomorphicLayoutEffect(() => {
    store.syncIndex(threadIndex);
  }, [store, threadIndex]);

  useIsomorphicLayoutEffect(
    () =>
      editor.subscribe((receipt) => {
        if (receipt.before.doc === receipt.after.doc) return;

        const currentTarget = store.getSnapshot().target;
        if (!currentTarget) return;

        const targetPath = resolveBlockPath(
          editor,
          currentTarget.blockKey,
          mounted?.root
        );
        if (!currentTarget.anchor.isConnected || !targetPath) {
          store.clearTarget();
          return;
        }
        const hasGroups =
          hasPlugin(editor, AuthoredPlugin) &&
          authoredReviewOf(editor, currentTarget.blockKey).length > 0;
        const hasComments =
          store.getBlockSnapshot(currentTarget.blockKey).comments > 0;

        if (!hasGroups && !hasComments) {
          store.clearTarget();
        }
      }),
    [editor, mounted?.root, store]
  );

  useIsomorphicLayoutEffect(() => {
    if (isNested) return undefined;
    const registry = getOrCreateDiscussionStoreRegistry(owner);
    const previous = registry.store;
    registry.store = store;
    for (const listener of [...registry.listeners]) listener();

    return () => {
      if (registry.store === store) {
        registry.store = previous;
        for (const listener of [...registry.listeners]) listener();
      }
      if (registry.store === null && registry.listeners.size === 0) {
        discussionStoreByOwner.delete(owner);
      }
    };
  }, [isNested, owner, store]);

  return { isNested, store, threadIndex };
};

export function DiscussionRoot({ children, mounted }: SlotProps) {
  const { isNested, store, threadIndex } = useDiscussionController(mounted);
  const suggestions = useEditorSelector(
    (current) => hasPlugin(current, AuthoredReactPlugin),
    { dependsOn: 'configuration' }
  );

  if (isNested) return <>{children}</>;

  return (
    <DiscussionContext value={store}>
      <CommentThreadIndexContext value={threadIndex}>
        <SuggestionsInstalledContext value={suggestions}>
          {children}
        </SuggestionsInstalledContext>
      </CommentThreadIndexContext>
    </DiscussionContext>
  );
}

export type PendingCommentInputBuffer = Readonly<{
  id: string;
  submit: boolean;
  text: string;
}>;

type PendingCommentFocusRegistry = {
  buffer: PendingCommentInputBuffer | null;
  claimedId: string | null;
  listeners: Set<() => void>;
};

const pendingCommentFocusByOwner = new WeakMap<
  object,
  PendingCommentFocusRegistry
>();

const getOrCreatePendingCommentFocusRegistry = (
  owner: object
): PendingCommentFocusRegistry => {
  let registry = pendingCommentFocusByOwner.get(owner);
  if (!registry) {
    registry = { buffer: null, claimedId: null, listeners: new Set() };
    pendingCommentFocusByOwner.set(owner, registry);
  }
  return registry;
};

const prunePendingCommentFocusRegistry = (
  owner: object,
  registry: PendingCommentFocusRegistry
) => {
  if (
    registry.buffer === null &&
    registry.claimedId === null &&
    registry.listeners.size === 0
  ) {
    pendingCommentFocusByOwner.delete(owner);
  }
};

const notifyPendingCommentFocus = (registry: PendingCommentFocusRegistry) => {
  for (const listener of [...registry.listeners]) {
    listener();
  }
};

const writePendingCommentBuffer = (
  editor: RuntimeEditor,
  buffer: PendingCommentInputBuffer
) => {
  const owner = getCommentsPanelOwner(editor);
  const registry = getOrCreatePendingCommentFocusRegistry(owner);
  registry.buffer = buffer;
};

const clearPendingCommentBuffer = (
  editor: RuntimeEditor,
  pendingId: string
) => {
  const owner = getCommentsPanelOwner(editor);
  const registry = pendingCommentFocusByOwner.get(owner);
  if (!registry || registry.buffer?.id !== pendingId) return;
  registry.buffer = null;
  prunePendingCommentFocusRegistry(owner, registry);
};

const isPendingCommentFocusClaimed = (
  editor: RuntimeEditor,
  pendingId: string
) =>
  pendingCommentFocusByOwner.get(getCommentsPanelOwner(editor))?.claimedId ===
  pendingId;

/**
 * Claims focus ownership for `pendingId` when a real `PendingCommentComposer`
 * is ready to focus, returning any input typed before it mounted.
 */
export const claimPendingCommentFocus = (
  editor: RuntimeEditor,
  pendingId: string
): PendingCommentInputBuffer | null => {
  const owner = getCommentsPanelOwner(editor);
  const registry = getOrCreatePendingCommentFocusRegistry(owner);
  const buffer = registry.buffer?.id === pendingId ? registry.buffer : null;
  const changed = registry.claimedId !== pendingId;

  registry.buffer = null;
  registry.claimedId = pendingId;
  if (changed) notifyPendingCommentFocus(registry);

  return buffer;
};

/** Releases focus ownership when a `PendingCommentComposer` unmounts. */
export const releasePendingCommentFocus = (
  editor: RuntimeEditor,
  pendingId: string
) => {
  const owner = getCommentsPanelOwner(editor);
  const registry = pendingCommentFocusByOwner.get(owner);
  if (!registry || registry.claimedId !== pendingId) return;

  registry.claimedId = null;
  notifyPendingCommentFocus(registry);
  prunePendingCommentFocusRegistry(owner, registry);
};

const useClaimedPendingCommentId = (editor: RuntimeEditor): string | null => {
  const owner = getCommentsPanelOwner(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const registry = getOrCreatePendingCommentFocusRegistry(owner);
      registry.listeners.add(listener);
      return () => {
        registry.listeners.delete(listener);
        prunePendingCommentFocusRegistry(owner, registry);
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(
    () => pendingCommentFocusByOwner.get(owner)?.claimedId ?? null,
    [owner]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
};

const shouldCapturePendingFocus = (
  editable: HTMLElement | null,
  active: Element | null,
  doc: Document
) =>
  !active ||
  active === doc.body ||
  active === doc.documentElement ||
  Boolean(editable?.contains(active)) ||
  Boolean(
    active.closest(
      '[role="toolbar"], [role="menu"], [data-slot="floating-toolbar"]'
    )
  );

function PendingCommentFocusCapture({
  editableRef,
  pendingId,
}: {
  editableRef: React.RefObject<HTMLElement | null>;
  pendingId: string;
}) {
  const editor = useEditor();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const [text, setText] = React.useState('');
  const [submitted, setSubmitted] = React.useState(false);

  useIsomorphicLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || isPendingCommentFocusClaimed(editor, pendingId)) {
      return undefined;
    }

    const doc = textarea.ownerDocument;
    if (
      shouldCapturePendingFocus(editableRef.current, doc.activeElement, doc)
    ) {
      textarea.focus({ preventScroll: true });
    }

    return () => {
      if (isPendingCommentFocusClaimed(editor, pendingId)) return;
      if (
        hasPlugin(editor, CommentsPlugin) &&
        commentsGetSnapshot(editor).pending?.id === pendingId
      ) {
        return;
      }
      clearPendingCommentBuffer(editor, pendingId);
      if (doc.activeElement === textarea) {
        editableRef.current?.focus({ preventScroll: true });
      }
    };
  }, [editableRef, editor, pendingId]);

  return (
    <textarea
      aria-label="Preparing comment"
      autoComplete="off"
      className="pointer-events-none fixed top-0 left-0 size-px overflow-hidden opacity-0"
      data-editor-keep-selection-visible=""
      data-slot="pending-comment-focus-guard"
      onChange={(event) => {
        if (submitted) return;
        const next = event.target.value;
        setText(next);
        writePendingCommentBuffer(editor, {
          id: pendingId,
          submit: false,
          text: next,
        });
      }}
      onKeyDown={(event) => {
        if (isComposingKeyEvent(event)) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          clearPendingCommentBuffer(editor, pendingId);
          commentsCancel(editor);
          editableRef.current?.focus({ preventScroll: true });
          return;
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          if (text.trim().length > 0) {
            setSubmitted(true);
            writePendingCommentBuffer(editor, {
              id: pendingId,
              submit: true,
              text,
            });
          }
        }
      }}
      readOnly={submitted}
      ref={textareaRef}
      tabIndex={-1}
      value={text}
    />
  );
}

const PendingCommentFocusGuardContext = React.createContext(false);

function PendingCommentFocusGuard({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();
  const pending = usePendingComment();
  const claimedId = useClaimedPendingCommentId(editor);

  if (!pending || claimedId === pending.id) return null;

  return (
    <PendingCommentFocusCapture
      editableRef={editableRef}
      key={pending.id}
      pendingId={pending.id}
    />
  );
}

/**
 * Keeps focus off the host editor and buffers immediate keystrokes while a
 * pending comment composer chunk or layout measurement is still settling.
 */
export function PendingCommentFocusGuardProvider({
  children,
  editableRef,
}: React.PropsWithChildren<{
  editableRef: React.RefObject<HTMLElement | null>;
}>) {
  const hasOuterGuard = React.useContext(PendingCommentFocusGuardContext);

  if (hasOuterGuard) return <>{children}</>;

  return (
    <PendingCommentFocusGuardContext value>
      <PendingCommentFocusGuard editableRef={editableRef} />
      {children}
    </PendingCommentFocusGuardContext>
  );
}

type PendingCommentValue = NonNullable<ReturnType<typeof usePendingComment>>;

export type PendingCommentHandoff = Readonly<{
  focusPending: boolean;
  keepMargin: boolean;
  knownThreadIds: ReadonlySet<string>;
  pending: PendingCommentValue;
  threadId: string | null;
  token: number;
}>;

/**
 * Coordinates pending-comment submission, remote-first upsert reconciliation,
 * and post-create thread focus handoff across popover and margin columns.
 */
export function usePendingCommentHandoff({
  activeCommentIds,
  pending,
}: Readonly<{
  activeCommentIds: readonly string[];
  pending: PendingCommentValue | null;
}>) {
  const editor = useEditor();
  const submitTokenRef = React.useRef(0);
  const submittingTokenRef = React.useRef<number | null>(null);
  const [handoff, setHandoff] = React.useState<PendingCommentHandoff | null>(
    null
  );

  const activeThreadId =
    !pending && handoff
      ? handoff.threadId !== null
        ? activeCommentIds.includes(handoff.threadId)
          ? handoff.threadId
          : null
        : (activeCommentIds.find((id) => !handoff.knownThreadIds.has(id)) ??
          null)
      : null;

  React.useEffect(() => {
    const clearIfEnded = () => {
      setHandoff((current) => {
        if (!current) return null;

        const livePending = commentsGetSnapshot(editor).pending;
        if (livePending) {
          if (livePending === current.pending) return current;
          if (submittingTokenRef.current === current.token) {
            submittingTokenRef.current = null;
          }
          return null;
        }

        const liveActiveIds = commentsActiveIds(editor);
        if (current.threadId !== null) {
          return liveActiveIds.includes(current.threadId) ? current : null;
        }

        const createdId =
          liveActiveIds.find((id) => !current.knownThreadIds.has(id)) ?? null;

        return createdId !== null ? { ...current, threadId: createdId } : null;
      });
    };
    const unsubActive = commentsSubscribeActive(editor, clearIfEnded);
    const unsubSnapshot = commentsSubscribeSnapshot(editor, clearIfEnded);

    return () => {
      unsubActive();
      unsubSnapshot();
    };
  }, [editor]);

  const onSubmitStart = React.useCallback(
    (
      submittedPending: PendingCommentValue,
      options?: Readonly<{ keepMargin?: boolean }>
    ) => {
      submitTokenRef.current += 1;
      const token = submitTokenRef.current;
      submittingTokenRef.current = token;
      setHandoff({
        focusPending: true,
        keepMargin: Boolean(options?.keepMargin),
        knownThreadIds: new Set(commentsGetSnapshot(editor).threadIds),
        pending: submittedPending,
        threadId: null,
        token,
      });
      return token;
    },
    [editor]
  );

  const onCreated = React.useCallback(
    (threadId: string, token: number) => {
      if (submittingTokenRef.current === token) {
        submittingTokenRef.current = null;
      }
      setHandoff((previous) => {
        if (!previous || previous.token !== token) return previous;
        if (!commentsActiveIds(editor).includes(threadId)) return null;
        return {
          ...previous,
          threadId,
        };
      });
    },
    [editor]
  );

  const onSubmitFailed = React.useCallback(
    (token: number) => {
      if (token === -1 || submittingTokenRef.current === token) {
        submittingTokenRef.current = null;
      }
      setHandoff((previous) => {
        if (!previous) return null;
        if (token === -1) return null;
        if (previous.token !== token) return previous;
        // Keep handoff alive if a remote-first upsert already opened and locked the new thread.
        if (
          previous.threadId !== null &&
          commentsActiveIds(editor).includes(previous.threadId)
        ) {
          return previous;
        }
        return null;
      });
    },
    [editor]
  );

  const clearHandoff = React.useCallback(() => {
    submittingTokenRef.current = null;
    setHandoff(null);
  }, []);

  const markFocusHandled = React.useCallback(() => {
    setHandoff((previous) =>
      previous ? { ...previous, focusPending: false } : null
    );
  }, []);

  const isSubmitting = React.useCallback(
    () => submittingTokenRef.current !== null,
    []
  );

  return {
    activeThreadId,
    clearHandoff,
    handoff,
    isSubmitting,
    markFocusHandled,
    onCreated,
    onSubmitFailed,
    onSubmitStart,
  };
}
