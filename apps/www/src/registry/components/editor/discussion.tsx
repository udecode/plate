'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PencilLineIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type Element as EditorElementNode,
  ElementApi,
  getEditorRuntimeOwner,
  type NamedRootKey,
  type NodeKey,
  PLUGINS,
  type Range,
  RangeApi,
  TextApi,
} from 'platejs';
import type {
  AuthoredChangeGroup,
  AuthoredGroupDetails,
  AuthoredGroupPart,
  AuthoredResult,
} from 'platejs/authored';
import { AuthoredPlugin } from 'platejs/authored';
import {
  AuthoredReactPlugin,
  useActiveAuthored,
  useAuthoredGroups,
} from 'platejs/authored/react';
import type { PendingComment } from 'platejs/comments';
import {
  CommentsPlugin,
  type CommentThreadIndex,
  useActiveCommentIds,
  useCommentThreadIndex,
  usePendingComment,
} from 'platejs/comments/react';
import { isLockRefusal } from 'platejs/lock';
import {
  type EditableSiblingProps,
  type RenderNodeWrapperDescriptor,
  type RenderNodeWrapperProps,
  type WrapRootProps,
  useEditor,
  useEditorRootAreas,
  useEditorRootElement,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useModelEditor,
  usePath,
} from 'platejs/react';
import { isSyncRefusal } from 'platejs/sync';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  CommentComposer,
  CommentKit,
  type CommentThreadActionHandler,
  CommentThreadCard,
  formatCommentDate,
  getPendingCommentDraft,
  isFocusLostOrOnAncestor,
  setPendingCommentDraft,
} from '@/registry/components/editor/comment';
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
  useDiscussionPanelEntries,
  useDiscussionPanelFilter,
} from '@/registry/components/editor/discussion-panel-model';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';
import {
  getUserInitials,
  isAIAuthorId,
  useUser,
} from '@/registry/components/editor/user-directory';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';
import { watchSuggestionThreads } from '@/registry/lib/suggestion-threads';

type RuntimeEditor = ReturnType<typeof useEditor>;

type DiscussionItem =
  | Readonly<{
      blockKeys: readonly NodeKey[];
      createdAt: Date;
      id: string;
      kind: 'comment';
    }>
  | Readonly<{
      createdAt: Date;
      group: AuthoredChangeGroup;
      id: string;
      kind: 'suggestion';
      threadIds: readonly string[];
    }>;

type CommentItem = Extract<DiscussionItem, { kind: 'comment' }>;

type SuggestionItem = Extract<DiscussionItem, { kind: 'suggestion' }>;

type CommentAnchor = Readonly<{ changeId: string | null; range: Range | null }>;

type DiscussionBlockSnapshot = Readonly<{
  active: boolean;
  comments: number;
}>;

type DiscussionTarget = Readonly<{
  anchor: HTMLElement;
  blockKey: NodeKey;
}>;

type DiscussionSnapshot = Readonly<{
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
const DISCUSSION_PAGE_SIZE = 20;
const DISCUSSION_DOCUMENT_DEPENDENCIES = ['document', 'authored'] as const;

export {
  announceCommentThreadAction,
  commentAttachmentStart,
  compareDiscussionOrder,
  type DiscussionOrderKey,
  type DiscussionPanelEntry,
  DiscussionPanelPendingComposer,
  DiscussionPanelThread,
  type DiscussionSortOrder,
  type DiscussionStatusFilter,
  useDiscussionPanelEntries,
  useDiscussionPanelFilter,
};

type CommentsPanelState = Readonly<{ composer: boolean; open: boolean }>;
type CommentsPanelClaim = { composer: boolean };
type CommentsPanelRegistry = {
  claims: Set<CommentsPanelClaim>;
  listeners: Set<() => void>;
  snapshot: CommentsPanelState;
};

const EMPTY_COMMENTS_PANEL_STATE: CommentsPanelState = Object.freeze({
  composer: false,
  open: false,
});

const commentsPanelByOwner = new WeakMap<object, CommentsPanelRegistry>();

const getCommentsPanelOwner = (editor: RuntimeEditor): object => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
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
  for (const claim of registry.claims) {
    if (claim.composer) {
      composer = true;
      break;
    }
  }
  const changed =
    registry.snapshot.open !== open || registry.snapshot.composer !== composer;
  if (changed) {
    registry.snapshot = open
      ? Object.freeze({ composer, open })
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
 * cards, comment-only block triggers, and duplicate comment popovers strictly
 * for that editor.
 */
export const useRegisterCommentsPanel = (
  options?: Readonly<{ composer?: boolean }>
) => {
  const editor = useEditor();
  const owner = getCommentsPanelOwner(editor);
  const composer = Boolean(options?.composer);
  const claimRef = React.useRef<CommentsPanelClaim | null>(null);

  useIsomorphicLayoutEffect(() => {
    const claim: CommentsPanelClaim = { composer };
    claimRef.current = claim;
    const registry = getOrCreateCommentsPanelRegistry(owner);
    registry.claims.add(claim);
    syncCommentsPanelSnapshot(owner, registry);

    return () => {
      if (claimRef.current === claim) {
        claimRef.current = null;
      }
      registry.claims.delete(claim);
      syncCommentsPanelSnapshot(owner, registry);
    };
  }, [owner]);

  useIsomorphicLayoutEffect(() => {
    const claim = claimRef.current;
    if (!claim || claim.composer === composer) return;
    claim.composer = composer;
    const registry = commentsPanelByOwner.get(owner);
    if (registry) {
      syncCommentsPanelSnapshot(owner, registry);
    }
  }, [composer, owner]);
};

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

const NO_GROUPS: readonly AuthoredChangeGroup[] = Object.freeze([]);
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_THREADS: ReadonlyMap<string, readonly string[]> = new Map();

const sameGroups = (
  left: readonly AuthoredChangeGroup[],
  right: readonly AuthoredChangeGroup[]
) =>
  left.length === right.length &&
  left.every(
    (group, index) =>
      group.id === right[index]?.id && group.revision === right[index].revision
  );

const sameCommentAnchor = (
  left: CommentAnchor | null,
  right: CommentAnchor | null
) =>
  left?.changeId === right?.changeId &&
  RangeApi.equals(left?.range ?? null, right?.range ?? null);

const suggestionItemOf = (
  threads: ReadonlyMap<string, readonly string[]>,
  group: AuthoredChangeGroup
): SuggestionItem => ({
  createdAt: new Date(group.createdAt),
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
  let prepareSelection: (() => boolean | void) | null = null;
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

      if (prepareSelection() === false) return;

      snapshot = { ...snapshot, lastTrigger: blockKey };
      publishTarget(
        snapshot.target?.blockKey === blockKey ? null : { anchor, blockKey }
      );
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
      }
    },
    syncIndex(index: CommentThreadIndex) {
      const previousKeys = new Set(blockCounts.keys());
      const nextCounts = new Map<NodeKey, number>();

      index.blockThreads.forEach((ids, blockKey) => {
        if (ids.length > 0) nextCounts.set(blockKey, ids.length);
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

type DiscussionStore = ReturnType<typeof createDiscussionStore>;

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

const useRegisteredDiscussionStore = (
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

const DiscussionContext = React.createContext<DiscussionStore | null>(null);
const CommentThreadIndexContext =
  React.createContext<CommentThreadIndex | null>(null);

const SuggestionsInstalledContext = React.createContext(false);

const useDiscussionStore = () => {
  const store = React.useContext(DiscussionContext);

  if (!store) throw new Error('Discussion requires DiscussionSlots.');

  return store;
};

const useDiscussionThreadIndex = () => {
  const index = React.useContext(CommentThreadIndexContext);

  if (!index) throw new Error('Discussion requires DiscussionSlots.');

  return index;
};

const readAuthoredViewMode = (editor: RuntimeEditor) => {
  const authored = editor.plugin(AuthoredPlugin);
  const current = authored.installed ? authored.read.view() : null;

  if (!current) return null;

  return current.intent !== undefined
    ? current.intent
    : `preview:${current.preview}`;
};

const useDiscussionController = () => {
  const editor = useEditor();
  const owner = getCommentsPanelOwner(editor);
  const threadIndex = useCommentThreadIndex();
  const [store] = React.useState(createDiscussionStore);

  useIsomorphicLayoutEffect(() => {
    store.syncIndex(threadIndex);
  }, [store, threadIndex]);

  useIsomorphicLayoutEffect(() => {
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
  }, [owner, store]);

  return { store, threadIndex };
};

function DiscussionRoot({ children }: WrapRootProps) {
  const { store, threadIndex } = useDiscussionController();
  const suggestions = useEditorSelector(
    (current) => current.plugin(AuthoredReactPlugin).installed,
    { dependsOn: 'configuration' }
  );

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

function DiscussionCard({
  autoFocusReply = false,
  item,
  onDecisionApplied,
  onInteractionChange,
  onThreadAction,
}: {
  autoFocusReply?: boolean;
  item: DiscussionItem;
  onDecisionApplied: () => void;
  onInteractionChange?: (blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
}) {
  return item.kind === 'comment' ? (
    <CommentThreadCard
      autoFocusReply={autoFocusReply}
      id={item.id}
      onInteractionChange={onInteractionChange}
      onThreadAction={onThreadAction}
    />
  ) : (
    <SuggestionDiscussionCard
      createdAt={item.createdAt}
      group={item.group}
      onDecisionApplied={onDecisionApplied}
      onInteractionChange={onInteractionChange}
      threadIds={item.threadIds}
    />
  );
}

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

function NewComment({
  autoFocus,
  focusEditor,
  onCreated,
  onInteractionChange,
  onSubmitFailed,
  onSubmitStart,
  pending,
  pendingRoot,
}: {
  autoFocus: boolean;
  focusEditor: () => void;
  onCreated?: (threadId: string, token: number) => void;
  onInteractionChange?: (blocked: boolean) => void;
  onSubmitFailed?: (token: number) => void;
  onSubmitStart?: () => number;
  pending: PendingComment;
  pendingRoot: NamedRootKey | undefined;
}) {
  const editor = useEditor();
  const viewRoot = useEditorSelector((current) => current.read.view.root(), {
    dependsOn: 'readOnly',
  });
  const submitEditor = React.useMemo(
    () =>
      pendingRoot === viewRoot
        ? editor
        : createEditorView(editor, { root: pendingRoot }),
    [editor, pendingRoot, viewRoot]
  );
  const { api: comments } = submitEditor.plugin(CommentsPlugin);

  return (
    <CommentComposer
      ariaLabel="New comment"
      autoFocus={autoFocus}
      initialBody={getPendingCommentDraft(editor, pending.id)}
      onCancel={() => {
        setPendingCommentDraft(editor, pending.id, null);
        onSubmitFailed?.(-1);
        comments.cancel();
        focusEditor();
      }}
      className="px-3 py-2"
      onDraftChange={(draft) =>
        setPendingCommentDraft(editor, pending.id, draft)
      }
      onInteractionChange={onInteractionChange}
      onSubmit={async (body) => {
        const token = onSubmitStart?.() ?? 0;
        try {
          const result = await comments.create(body);

          if (result.status === 'applied') {
            setPendingCommentDraft(editor, pending.id, null);
            onCreated?.(result.value, token);
          } else {
            onSubmitFailed?.(token);
          }
          return result;
        } catch (error) {
          onSubmitFailed?.(token);
          throw error;
        }
      }}
      placeholder="Write a comment..."
      variant="inline"
    />
  );
}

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

  const icon =
    hasComments && cards > 0 ? (
      <MessagesSquareIcon aria-hidden="true" className="size-3.5 shrink-0" />
    ) : cards > 0 ? (
      <PencilLineIcon aria-hidden="true" className="size-3.5 shrink-0" />
    ) : (
      <MessageSquareTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
    );
  const itemLabel = totalCount === 1 ? 'item' : 'items';

  return (
    <Button
      aria-expanded={isActive}
      aria-label={`${isActive ? 'Close' : 'Open'} ${
        totalCount
      } discussion ${itemLabel} for this block`}
      className="ms-1 mt-0.5 inline-flex h-6 items-center gap-1 rounded-md px-1.5! py-0 text-xs font-medium text-muted-foreground/75 tabular-nums transition-colors hover:bg-accent hover:text-foreground data-[active=true]:bg-accent data-[active=true]:text-foreground"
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
    <div className="flex w-full justify-between">
      <div className="w-full min-w-0">{children}</div>
      <div
        className="shrink-0 select-none md:relative md:start-0 md:size-0"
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

const DISCUSSION_MARGIN_STYLE = `
[data-document-surface]:not([data-editor-paged]):has([data-discussion-root][data-discussion-margin-reserve="true"]) > [data-node-selection-start],
[data-document-surface]:not([data-editor-paged]):has([data-discussion-root][data-discussion-margin-reserve="true"]) [data-document-column-align],
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) [data-editor="true"][data-variant="default"]:not([data-discussion-popover] *):not([data-editor-paged] *),
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) [data-editor="true"][data-variant="demo"]:not([data-discussion-popover] *):not([data-editor-paged] *),
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) > [contenteditable="true"]:not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-variant="select"]):not([data-variant="ai"]):not([data-variant="aiChat"]):not([data-variant="none"]):not([data-editor-paged] *) {
  padding-inline-start: max(64px, calc(100% - 700px - max(284px, calc(50% - 350px)))) !important;
  padding-inline-end: max(284px, calc(50% - 350px)) !important;
}`;

const DISCUSSION_PENDING_STYLE = `
*:has(> [data-discussion-root][data-discussion-pending="true"]) [data-editor="true"]:not([data-variant="comment"]):not([data-discussion-popover] *) [data-editor-inactive-selection] {
  border-bottom: 2px solid color-mix(in oklab, var(--color-highlight) 85%, transparent);
  background-color: color-mix(in oklab, var(--color-highlight) 35%, transparent);
}`;

/**
 * Whether an inline comment composer (and its immediately posted thread card)
 * opens in the right margin beside its text on wide desktop pages, instead of
 * in a popover below the text. Uses existing right padding with zero layout
 * shift when available, reserving margin only on wide default or demo editors.
 */
const useMarginAnchor = (
  editableRef: EditableSiblingProps['editableRef'],
  enabled: boolean
) => {
  const [state, setState] = React.useState<{
    margin: boolean;
    reserve: boolean;
  }>({ margin: false, reserve: false });
  const reservingRef = React.useRef(false);

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!enabled || !editable || !view) {
      reservingRef.current = false;
      setState((previous) =>
        previous.margin || previous.reserve
          ? { margin: false, reserve: false }
          : previous
      );
      return undefined;
    }

    const measure = () => {
      const { variant } = editable.dataset;
      const blockedVariant =
        variant !== undefined && variant !== 'default' && variant !== 'demo';
      const isPaged = Boolean(editable.closest('[data-editor-paged]'));
      if (view.innerWidth < 1200 || blockedVariant || isPaged) {
        reservingRef.current = false;
        setState((previous) =>
          previous.margin || previous.reserve
            ? { margin: false, reserve: false }
            : previous
        );
        return;
      }

      const isReservingDom = Boolean(
        editable.parentElement?.querySelector(
          ':scope > [data-discussion-margin-reserve="true"]'
        )
      );
      const naturalPadding =
        !reservingRef.current &&
        !isReservingDom &&
        Number.parseFloat(view.getComputedStyle(editable).paddingRight) >= 268;
      const canReserve = !naturalPadding && editable.clientWidth >= 900;
      const nextMargin = naturalPadding || canReserve;
      const nextReserve = canReserve;

      reservingRef.current = nextReserve;
      setState((previous) =>
        previous.margin === nextMargin && previous.reserve === nextReserve
          ? previous
          : { margin: nextMargin, reserve: nextReserve }
      );
    };
    const observer = new view.ResizeObserver(measure);

    observer.observe(editable);
    view.addEventListener('resize', measure);
    measure();

    return () => {
      observer.disconnect();
      view.removeEventListener('resize', measure);
    };
  }, [editableRef, enabled]);

  return enabled ? state : { margin: false, reserve: false };
};

const NARROW_VIEWPORT_QUERY = '(max-width: 639px)';

const matchNarrowViewport = (view: Window | null) =>
  view && 'matchMedia' in view ? view.matchMedia(NARROW_VIEWPORT_QUERY) : null;

/** Phone-width windows show discussions in a bottom sheet, not a popover. */
const useNarrowViewport = (view: Window | null) => {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const query = matchNarrowViewport(view);

      query?.addEventListener('change', onChange);

      return () => query?.removeEventListener('change', onChange);
    },
    [view]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => matchNarrowViewport(view)?.matches ?? false,
    () => false
  );
};

const CHILD_LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="alertdialog"]';

/**
 * A modal bottom sheet for phone-width windows. The native dialog traps focus,
 * keeps the page inert behind its backdrop and gives focus back on close.
 */
function DiscussionSheet({
  children,
  container,
  onDismiss,
  onFocus,
  onOpen,
  ref,
  title,
}: {
  children: React.ReactNode;
  container: Element | DocumentFragment;
  onDismiss: () => void;
  onFocus: React.FocusEventHandler<HTMLDivElement>;
  onOpen: () => void;
  ref: React.RefObject<HTMLDivElement | null>;
  title: string;
}) {
  const titleId = React.useId();
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const dismissRef = React.useRef(onDismiss);
  const openRef = React.useRef(onOpen);

  useIsomorphicLayoutEffect(() => {
    dismissRef.current = onDismiss;
    openRef.current = onOpen;
  });

  // Closing before React removes the node lets the browser restore focus.
  useIsomorphicLayoutEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) return undefined;

    try {
      if (!dialog.open) dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
    ref.current?.focus({ preventScroll: true });
    openRef.current();

    // The panel fills the dialog, so only a backdrop tap targets the dialog.
    // Escape is the keyboard path, through `cancel`.
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target === dialog) dismissRef.current();
    };

    dialog.addEventListener('click', onBackdropClick);

    return () => {
      dialog.removeEventListener('click', onBackdropClick);
      if (dialog.open) dialog.close();
    };
  }, [ref]);

  return createPortal(
    <dialog
      aria-labelledby={titleId}
      className="fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[min(72dvh,calc(100dvh-4.5rem))] w-full max-w-none animate-in flex-col overflow-hidden overscroll-contain rounded-t-2xl border-0 bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-xl ring-1 ring-border fade-in-0 outline-none [animation-duration:200ms] [animation-timing-function:cubic-bezier(0.32,0.72,0,1)] slide-in-from-bottom-4 backdrop:bg-black/25 open:flex motion-reduce:animate-none"
      data-discussion-popover=""
      data-discussion-sheet=""
      data-editor-keep-selection-visible
      onCancel={(event) => {
        // Escape closes an open menu first, and the sheet decides itself.
        event.preventDefault();
        if (
          !event.currentTarget.ownerDocument.querySelector(CHILD_LAYER_SELECTOR)
        ) {
          onDismiss();
        }
      }}
      ref={dialogRef}
    >
      <div
        className="flex min-h-0 flex-1 flex-col outline-none"
        onFocus={onFocus}
        ref={ref}
        tabIndex={-1}
      >
        <div
          aria-hidden
          className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/25"
        />
        <div className="flex shrink-0 touch-none items-center justify-between border-b border-border/60 px-4 py-2.5">
          <h2 className="text-sm font-semibold" id={titleId}>
            {title}
          </h2>
          <Button
            aria-label="Close discussion"
            className="extend-touch-target -me-2 text-muted-foreground"
            onClick={onDismiss}
            size="icon-sm"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </dialog>,
    container
  );
}

const sheetTitleOf = (items: readonly DiscussionItem[]) => {
  const plural = items.length > 1;

  if (items.every((item) => item.kind === 'suggestion')) {
    return plural ? 'Suggestions' : 'Suggestion';
  }
  if (items.every((item) => item.kind === 'comment')) {
    return plural ? 'Comments' : 'Comment';
  }

  return 'Comments & suggestions';
};

function DiscussionPopover({
  activeSuggestionId,
  editableRef,
  setActiveSuggestionId,
  snapshot,
}: EditableSiblingProps & {
  activeSuggestionId: string | null;
  setActiveSuggestionId?: (id: string | null) => void;
  snapshot: DiscussionSnapshot;
}) {
  const editor = useEditor();
  const model = useModelEditor();
  const { isPrimaryForRoot, nestedView } = useEditorRootAreas(editor);
  const viewRoot = useEditorSelector((current) => current.read.view.root(), {
    dependsOn: 'readOnly',
  });
  const presentationView = React.useMemo(
    () =>
      viewRoot === undefined
        ? editor
        : createEditorView(editor, { readOnly: true }),
    [editor, viewRoot]
  );
  const rootElement = useEditorRootElement(editor);
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);
  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;
    if (current !== editableElement) setEditableElement(current);
  });
  const store = useDiscussionStore();
  const threadIndex = useDiscussionThreadIndex();
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const { api: comments } = presentationView.plugin(CommentsPlugin);
  const rawPending = usePendingComment();
  // React focus events bubble out of portals, so a menu opened from the
  // popover counts as a control inside it.
  const focusedControlRef = React.useRef<EventTarget | null>(null);
  // Safari focuses the popover itself, not a pressed button, so a press holds
  // the popover until the pointer is released.
  const pressingRef = React.useRef(false);
  const releasedPendingRef = React.useRef<typeof rawPending>(null);
  const commentsPanel = useCommentsPanelState(editor);
  const rawActiveCommentIds = useActiveCommentIds();
  const activeCommentIds = isPrimaryForRoot ? rawActiveCommentIds : NO_IDS;
  const suggestions = React.useContext(SuggestionsInstalledContext);
  const targetKey = snapshot.target?.blockKey ?? null;
  const threads = threadIndex.groupThreads;
  // An edit before a change can move its range and keep its revision, so the
  // anchor reads each range through its own selector.
  const commentAnchor = useEditorSelector(
    (current) => {
      if (!isPrimaryForRoot || commentsPanel.open) return null;

      const authored = current.plugin(AuthoredPlugin);

      for (const id of activeCommentIds) {
        const attachment = comments.attachment(id);
        if (attachment?.type === 'range' && attachment.status === 'attached') {
          if (
            threadIndex.areaBlockIndexOf(RangeApi.start(attachment.range)) !==
            undefined
          ) {
            return { changeId: null, range: attachment.range };
          }
          continue;
        }
        if (
          attachment?.type === 'change' &&
          authored.installed &&
          attachment.status === 'pending'
        ) {
          for (const location of attachment.locations) {
            if (
              threadIndex.areaBlockIndexOf(RangeApi.start(location.range)) !==
              undefined
            ) {
              return {
                changeId: location.changeId,
                range: location.range,
              };
            }
          }
          if (
            attachment.locations.length === 0 &&
            attachment.activeChangeId !== null
          ) {
            const activeChange = authored.read.change(
              attachment.activeChangeId
            );
            if (
              activeChange?.ranges.some(
                (range) =>
                  threadIndex.areaBlockIndexOf(RangeApi.start(range)) !==
                  undefined
              )
            ) {
              return {
                changeId: attachment.activeChangeId,
                range: null,
              };
            }
          }
        }
      }
      return null;
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameCommentAnchor,
    }
  );
  const changeId = commentsPanel.open
    ? null
    : (commentAnchor?.changeId ?? null);
  // Open cards read their summaries after each commit, so the revision a
  // decision sends stays current when another block changes the card. A
  // thread opened alone, such as from a list, opens its change's card.
  const activeGroups = useEditorSelector(
    (current) => {
      if (!isPrimaryForRoot || !suggestions) return NO_GROUPS;

      const { read } = current.plugin(AuthoredPlugin);
      const activeGroup = activeSuggestionId
        ? read.groupOf(activeSuggestionId)
        : null;

      if (activeGroup) {
        const range = read.changes({
          group: activeGroup.id,
          limit: 1,
        }).items[0]?.ranges[0];

        if (
          !range ||
          threadIndex.areaBlockIndexOf(RangeApi.start(range)) !== undefined
        ) {
          return [activeGroup];
        }
      }

      const commentGroup = changeId ? read.groupOf(changeId) : null;

      return commentGroup ? [commentGroup] : NO_GROUPS;
    },
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameGroups,
    }
  );
  const activeGroupId = activeGroups[0]?.id;
  const activeSuggestionRange = useEditorSelector(
    (current) =>
      activeGroupId
        ? (current.plugin(AuthoredPlugin).read.changes({
            group: activeGroupId,
            limit: 1,
          }).items[0]?.ranges[0] ?? null)
        : null,
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: RangeApi.equals,
    }
  );
  const targetGroups = useEditorSelector(
    (current) =>
      suggestions && targetKey
        ? current
            .plugin(AuthoredPlugin)
            .read.groups({ anchored: true, at: targetKey })
        : NO_GROUPS,
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: sameGroups,
    }
  );
  const activeThreadCreatedAt = useEditorSelector(
    () =>
      new Map(
        activeCommentIds.flatMap((id) => {
          const createdAt = threadIndex.threadBlocks.has(id)
            ? comments.getThread(id)?.createdAt
            : undefined;

          return createdAt ? [[id, createdAt] as const] : [];
        })
      ),
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: (left, right) =>
        left.size === right.size &&
        [...left].every(([id, createdAt]) => right.get(id) === createdAt),
    }
  );
  const activeItems: DiscussionItem[] = React.useMemo(() => {
    const activeOrder = new Map(
      activeCommentIds.map((id, index) => [id, index])
    );

    return [
      ...activeCommentIds.flatMap((id): readonly CommentItem[] => {
        const blockKeys = threadIndex.threadBlocks.get(id);
        const createdAt = activeThreadCreatedAt.get(id);
        if (!blockKeys || !createdAt) return [];

        return [
          {
            blockKeys,
            createdAt: new Date(createdAt),
            id,
            kind: 'comment' as const,
          },
        ];
      }),
      ...activeGroups.map((group) => suggestionItemOf(threads, group)),
    ].toSorted(
      (left, right) =>
        (activeOrder.get(left.id) ?? activeCommentIds.length) -
        (activeOrder.get(right.id) ?? activeCommentIds.length)
    );
  }, [
    activeCommentIds,
    activeGroups,
    activeThreadCreatedAt,
    threadIndex.threadBlocks,
    threads,
  ]);
  const targetOrderRevision = useEditorSelector(
    (current) => (targetKey ? current.read.revision() : null),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const blockThreadIds = targetKey
    ? (threadIndex.blockThreads.get(targetKey) ?? NO_IDS)
    : NO_IDS;
  const targetThreadCreatedAt = useEditorSelector(
    () =>
      new Map(
        blockThreadIds.flatMap((id) => {
          const createdAt = comments.getThread(id)?.createdAt;

          return createdAt ? [[id, createdAt] as const] : [];
        })
      ),
    {
      dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES,
      equalityFn: (left, right) =>
        left.size === right.size &&
        [...left].every(([id, createdAt]) => right.get(id) === createdAt),
    }
  );
  const targetItems = React.useMemo(() => {
    void targetOrderRevision;
    if (!targetKey) return [];

    const authored = presentationView.plugin(AuthoredPlugin);
    const startOf = (item: DiscussionItem) => {
      if (item.kind === 'comment') {
        return commentAttachmentStart(comments.attachment(item.id));
      }

      const range = authored.installed
        ? authored.read.changes({ group: item.id, limit: 1 }).items[0]
            ?.ranges[0]
        : undefined;

      return range ? RangeApi.start(range) : null;
    };

    const blockComments = blockThreadIds.flatMap(
      (id): readonly CommentItem[] => {
        const createdAt = targetThreadCreatedAt.get(id);
        if (!createdAt) return [];

        return [
          {
            blockKeys: threadIndex.threadBlocks.get(id) ?? [],
            createdAt: new Date(createdAt),
            id,
            kind: 'comment' as const,
          },
        ];
      }
    );

    return [
      ...blockComments,
      ...targetGroups.map((group) => suggestionItemOf(threads, group)),
    ]
      .map((item) => ({
        createdAt: item.createdAt,
        item,
        start: startOf(item),
      }))
      .toSorted(compareDiscussionOrder)
      .map(({ item }) => item);
  }, [
    blockThreadIds,
    comments,
    presentationView,
    targetGroups,
    targetKey,
    targetOrderRevision,
    targetThreadCreatedAt,
    threadIndex.threadBlocks,
    threads,
  ]);
  const pendingRange = useEditorSelector(
    () => {
      if (!rawPending || !isPrimaryForRoot) return null;

      const range = comments.pendingRange();

      return range &&
        threadIndex.areaBlockIndexOf(RangeApi.start(range)) !== undefined
        ? range
        : null;
    },
    {
      dependsOn: 'document',
      equalityFn: RangeApi.equals,
    }
  );
  const pending = pendingRange ? rawPending : null;
  const effectivePending =
    commentsPanel.open && commentsPanel.composer ? null : pending;
  const effectivePendingRange = effectivePending ? pendingRange : null;
  const visibleActiveItems = React.useMemo(
    () =>
      commentsPanel.open
        ? activeItems.filter((item) => item.kind !== 'comment')
        : activeItems,
    [activeItems, commentsPanel.open]
  );
  const visibleTargetItems = React.useMemo(
    () =>
      commentsPanel.open
        ? targetItems.filter((item) => item.kind !== 'comment')
        : targetItems,
    [commentsPanel.open, targetItems]
  );
  const pendingId = effectivePending?.id ?? null;
  const submitTokenRef = React.useRef(0);
  const [submitHandoff, setSubmitHandoff] = React.useState<{
    focusPending: boolean;
    keepMargin: boolean;
    knownThreadIds: ReadonlySet<string>;
    pending: NonNullable<typeof pending>;
    threadId: string | null;
    token: number;
  } | null>(null);
  const activeHandoffThreadId =
    !effectivePending && submitHandoff
      ? submitHandoff.threadId !== null
        ? activeCommentIds.includes(submitHandoff.threadId)
          ? submitHandoff.threadId
          : null
        : (activeCommentIds.find(
            (id) => !submitHandoff.knownThreadIds.has(id)
          ) ?? null)
      : null;
  const target =
    !effectivePending && visibleActiveItems.length === 0
      ? snapshot.target
      : null;
  const [pagination, setPagination] = React.useState<{
    count: number;
    targetKey: NodeKey | null;
  }>({ count: DISCUSSION_PAGE_SIZE, targetKey });
  const visibleCount =
    pagination.targetKey === targetKey
      ? pagination.count
      : DISCUSSION_PAGE_SIZE;
  const shownItems =
    visibleActiveItems.length > 0
      ? visibleActiveItems
      : visibleTargetItems.slice(0, visibleCount);
  const view = useEditorSelector(readAuthoredViewMode, {
    dependsOn: 'authored',
  });
  const preview = view?.startsWith('preview:') ?? false;
  // A suggestion's ranges are places of the stored document, so a preview
  // anchors on the block whose trigger was pressed last, and only while that
  // block still maps to the open card in the active view.
  const previewHidesRange =
    preview &&
    !effectivePendingRange &&
    (!commentsPanel.open && commentAnchor
      ? commentAnchor.changeId !== null
      : Boolean(activeSuggestionRange));
  const shownTrigger = useEditorSelector(
    (current) => {
      const key = snapshot.lastTrigger;

      if (!previewHidesRange || !key) return null;

      const authored = current.plugin(AuthoredPlugin);

      if (!authored.installed) return null;

      const openId = changeId
        ? authored.read.groupOf(changeId)?.id
        : activeGroupId;

      if (!openId) return null;

      return authored.read
        .viewBlocks({ groupId: openId })
        .some((block) => block.key === key)
        ? key
        : null;
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );

  // Editing and Proposed can give a block one key, and a pressed block
  // belongs to the view it was pressed in.
  useIsomorphicLayoutEffect(() => {
    store.forgetTrigger();
  }, [store, view]);

  const anchorRange = previewHidesRange
    ? null
    : (effectivePendingRange ??
      (commentsPanel.open ? null : commentAnchor?.range) ??
      activeSuggestionRange ??
      null);
  const wantsMargin =
    !commentsPanel.open &&
    anchorRange !== null &&
    RangeApi.start(anchorRange).root === viewRoot &&
    (Boolean(effectivePending) ||
      (Boolean(submitHandoff?.keepMargin) && activeHandoffThreadId !== null));
  const { margin: marginAnchor, reserve: reserveMargin } = useMarginAnchor(
    editableRef,
    wantsMargin
  );
  const focusEditor = React.useCallback(() => {
    const selection = model.read.selection();
    const root = selection ? RangeApi.start(selection).root : undefined;

    if (!selection || root === editor.read.view.root()) {
      editableRef.current?.focus();
    } else {
      (
        (root ? nestedView(root) : null) ?? createEditorView(editor, { root })
      ).api.dom.focus();
    }
  }, [editableRef, editor, model, nestedView]);
  // Resolving or removing a thread unmounts the control that held focus.
  const restoreFocusAfterThreadAction = React.useCallback(() => {
    requestAnimationFrame(() => {
      const editable = editableRef.current;

      if (
        editable &&
        isFocusLostOrOnAncestor(editable, editable.ownerDocument.activeElement)
      ) {
        editable.focus({ preventScroll: true });
      }
    });
  }, [editableRef]);
  const anchorRangeKey = useEditorSelector(
    (current) => {
      if (!anchorRange) return null;

      const index = threadIndex.areaBlockIndexOf(RangeApi.start(anchorRange));

      return index === undefined ? null : current.key([index]);
    },
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
  );
  const anchorBlockKey = previewHidesRange ? shownTrigger : anchorRangeKey;
  const targetElement = target?.anchor ?? null;
  const measureAnchor = React.useMemo(() => {
    if (targetElement) return () => [targetElement.getBoundingClientRect()];

    const range = anchorRange;

    if (!range) {
      if (!anchorBlockKey) return null;

      return () => {
        const block = editor.api.dom.resolveDOMNode(anchorBlockKey);

        return block ? [block.getBoundingClientRect()] : [];
      };
    }

    const { root } = RangeApi.start(range);
    const fallbackView =
      root === viewRoot
        ? editor
        : createEditorView(editor, { readOnly: true, root });

    const measureRange = () => {
      const rangeView =
        root === viewRoot
          ? editor
          : ((root ? nestedView(root) : null) ?? fallbackView);
      const domRange = rangeView.api.dom.resolveDOMRange(range);
      const lines = domRange
        ? Array.from(domRange.getClientRects()).filter(
            ({ height, width }) => height > 0 || width > 0
          )
        : [];

      if (lines.length > 0) return lines.reverse();

      const rangeRect = domRange?.getBoundingClientRect();

      if (rangeRect && (rangeRect.height > 0 || rangeRect.width > 0)) {
        return [rangeRect];
      }

      const trigger = anchorBlockKey
        ? store.getBlockTrigger(anchorBlockKey)
        : null;

      if (trigger) return [trigger.getBoundingClientRect()];

      return rangeRect ? [rangeRect] : [];
    };

    if (!marginAnchor) return measureRange;

    // Project every text line to the margin's left edge without pre-clip
    // shifting or clamping, so `useVisibleAnchor` clips scrolled ranges
    // accurately before Floating UI applies `alignOffset`.
    return () => {
      const editable = editableRef.current;
      const rects = measureRange();

      if (!editable || rects.length === 0) return rects;

      const editableRect = editable.getBoundingClientRect();
      const contentRight =
        editableRect.right -
        Number.parseFloat(getComputedStyle(editable).paddingRight);

      return rects
        .toSorted((left, right) => left.top - right.top)
        .map((rect) =>
          DOMRectReadOnly.fromRect({
            height: rect.height,
            width: 0,
            x: contentRight + 16,
            y: rect.top,
          })
        );
    };
  }, [
    anchorBlockKey,
    anchorRange,
    editableRef,
    editor,
    marginAnchor,
    nestedView,
    store,
    targetElement,
    viewRoot,
  ]);
  const { anchor: anchorElement, hidden } = useVisibleAnchor({
    editableRef,
    keepShown: () => {
      const focusedControl = focusedControlRef.current;

      if (pressingRef.current) return true;
      if (
        Boolean(effectivePending) &&
        releasedPendingRef.current !== effectivePending
      ) {
        return true;
      }
      if (!focusedControl) return false;

      let active = editableRef.current?.ownerDocument.activeElement ?? null;

      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
      }

      return focusedControl === active;
    },
    measure: measureAnchor,
    union: !marginAnchor && !targetElement,
  });
  const open = Boolean(
    anchorElement &&
    (effectivePending ||
      visibleActiveItems.length > 0 ||
      visibleTargetItems.length > 0)
  );
  const openRef = React.useRef(open);
  const blockedInteractionsRef = React.useRef<Set<string>>(new Set());
  const [placedAnchor, setPlacedAnchor] = React.useState<object | null>(null);
  const handledFocusThreadRef = React.useRef<string | null>(null);
  const autoFocusThreadId =
    !effectivePending &&
    submitHandoff?.focusPending &&
    activeHandoffThreadId !== null &&
    visibleActiveItems.some(
      (item) => item.kind === 'comment' && item.id === activeHandoffThreadId
    )
      ? activeHandoffThreadId
      : null;

  React.useEffect(() => {
    const targetThreadId = submitHandoff?.focusPending
      ? submitHandoff.threadId
      : null;

    if (
      !targetThreadId ||
      effectivePending ||
      visibleActiveItems.some(
        (item) => item.kind === 'comment' && item.id === targetThreadId
      ) ||
      handledFocusThreadRef.current === targetThreadId
    ) {
      return;
    }

    handledFocusThreadRef.current = targetThreadId;
    const doc = editableRef.current?.ownerDocument ?? document;
    const active = doc.activeElement;
    if (isFocusLostOrOnAncestor(popoverRef.current, active)) {
      focusEditor();
    }
  }, [
    editableRef,
    effectivePending,
    focusEditor,
    submitHandoff,
    visibleActiveItems,
  ]);

  React.useEffect(() => {
    const clearIfEnded = () => {
      setSubmitHandoff((current) => {
        if (!current) return null;

        const livePending = comments.getSnapshot().pending;
        if (livePending) {
          return livePending === current.pending ? current : null;
        }

        const liveActiveIds = comments.activeIds();
        if (current.threadId !== null) {
          return liveActiveIds.includes(current.threadId) ? current : null;
        }

        const createdId =
          liveActiveIds.find((id) => !current.knownThreadIds.has(id)) ?? null;

        return createdId !== null ? { ...current, threadId: createdId } : null;
      });
    };
    const unsubActive = comments.subscribeActive(clearIfEnded);
    const unsubSnapshot = comments.subscribeSnapshot(clearIfEnded);

    return () => {
      unsubActive();
      unsubSnapshot();
    };
  }, [comments]);

  const pendingIdRef = React.useRef(pendingId);
  useIsomorphicLayoutEffect(() => {
    pendingIdRef.current = pendingId;
    for (const key of [...blockedInteractionsRef.current]) {
      if (key.startsWith('pending:') && key !== `pending:${pendingId}`) {
        blockedInteractionsRef.current.delete(key);
      }
    }
  }, [pendingId]);

  const setInteractionBlocked = React.useCallback(
    (key: string, blocked: boolean) => {
      if (blocked) blockedInteractionsRef.current.add(key);
      else blockedInteractionsRef.current.delete(key);
    },
    []
  );

  useIsomorphicLayoutEffect(() => {
    openRef.current = open;
  }, [open]);

  React.useEffect(() => {
    if (
      snapshot.target &&
      (effectivePending ||
        visibleActiveItems.length > 0 ||
        visibleTargetItems.length === 0)
    ) {
      store.clearTarget();
    }
  }, [
    effectivePending,
    snapshot.target,
    store,
    visibleActiveItems.length,
    visibleTargetItems.length,
  ]);

  React.useEffect(() => {
    store.setPrepareSelection(() => {
      if (blockedInteractionsRef.current.size > 0) return false;
      setSubmitHandoff(null);
      setPlacedAnchor(null);
      if (effectivePending) comments.cancel();
      if (!commentsPanel.open && activeItems.length > 0) comments.setActive([]);
      setActiveSuggestionId?.(null);
      return true;
    });

    return () => store.setPrepareSelection(null);
  }, [
    activeItems.length,
    comments,
    commentsPanel.open,
    effectivePending,
    setActiveSuggestionId,
    store,
  ]);

  const editorDecidesOpen = !effectivePending && visibleActiveItems.length > 0;
  const isBlockTrigger = React.useCallback(
    (element: Element) => store.isBlockTrigger(element),
    [store]
  );
  const narrow = useNarrowViewport(
    editableElement?.ownerDocument.defaultView ?? null
  );
  const sheetContainer = useOverlayPortalContainer(editableElement);
  const dismiss = () => {
    if (blockedInteractionsRef.current.size > 0) return;

    setSubmitHandoff(null);
    setPlacedAnchor(null);
    store.clearTarget();
    if (effectivePending) comments.cancel();
    if (!commentsPanel.open && activeItems.length > 0) {
      comments.setActive([]);
    }
    setActiveSuggestionId?.(null);
  };
  const handleFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const onControl = event.target !== event.currentTarget;

    focusedControlRef.current = onControl ? event.target : null;
    if (onControl && effectivePending) {
      releasedPendingRef.current = effectivePending;
    }
    if (onControl && !effectivePending && submitHandoff?.focusPending) {
      setSubmitHandoff((previous) =>
        previous ? { ...previous, focusPending: false } : null
      );
    }
  };
  const content =
    effectivePending && pendingId !== null ? (
      <NewComment
        autoFocus={placedAnchor === anchorElement}
        focusEditor={focusEditor}
        key={pendingId}
        onCreated={(threadId, token) => {
          setSubmitHandoff((previous) => {
            if (!previous || previous.token !== token) return previous;
            if (!comments.activeIds().includes(threadId)) return null;
            return {
              ...previous,
              threadId,
            };
          });
        }}
        onInteractionChange={(blocked) => {
          const key = `pending:${pendingId}`;
          setInteractionBlocked(
            key,
            blocked && pendingIdRef.current === pendingId
          );
        }}
        onSubmitFailed={(token) => {
          setSubmitHandoff((previous) => {
            if (!previous) return null;
            if (token === -1) return null;
            if (previous.token !== token) return previous;
            // Keep handoff alive if a remote-first upsert already opened and locked the new thread.
            if (
              previous.threadId !== null &&
              comments.activeIds().includes(previous.threadId)
            ) {
              return previous;
            }
            return null;
          });
        }}
        onSubmitStart={() => {
          submitTokenRef.current += 1;
          const token = submitTokenRef.current;
          setSubmitHandoff({
            focusPending: true,
            keepMargin: marginAnchor,
            knownThreadIds: new Set(comments.getSnapshot().threadIds),
            pending: effectivePending,
            threadId: null,
            token,
          });
          return token;
        }}
        pending={effectivePending}
        pendingRoot={
          effectivePendingRange
            ? RangeApi.start(effectivePendingRange).root
            : undefined
        }
      />
    ) : (
      <>
        {shownItems.map((item, index) => (
          <React.Fragment key={`${item.kind}-${item.id}`}>
            <div className="p-4">
              <DiscussionCard
                autoFocusReply={
                  item.kind === 'comment' && item.id === autoFocusThreadId
                }
                item={item}
                onInteractionChange={(blocked) =>
                  setInteractionBlocked(`${item.kind}-${item.id}`, blocked)
                }
                onDecisionApplied={() => {
                  if (item.kind === 'suggestion') {
                    const remainingActiveIds = comments
                      .activeIds()
                      .filter((id) => {
                        const attachment = comments.attachment(id);

                        if (attachment?.type === 'range') {
                          return attachment.status === 'attached';
                        }
                        if (attachment?.type === 'change' && suggestions) {
                          return attachment.status === 'pending';
                        }

                        return false;
                      });

                    comments.setActive(remainingActiveIds);

                    const activeGroupStillPending =
                      activeSuggestionId !== null &&
                      Boolean(
                        editor
                          .plugin(AuthoredPlugin)
                          .read.groupOf(activeSuggestionId)
                      );

                    if (!activeGroupStillPending) {
                      setActiveSuggestionId?.(null);
                    }

                    if (
                      !snapshot.target &&
                      remainingActiveIds.length === 0 &&
                      !activeGroupStillPending
                    ) {
                      focusEditor();
                      return;
                    }

                    requestAnimationFrame(() => {
                      popoverRef.current?.focus();
                    });
                    return;
                  }
                  popoverRef.current?.focus();
                }}
                onThreadAction={restoreFocusAfterThreadAction}
              />
            </div>
            {(index < shownItems.length - 1 ||
              (visibleActiveItems.length === 0 &&
                shownItems.length < visibleTargetItems.length)) && (
              <Separator data-discussion-separator="" />
            )}
          </React.Fragment>
        ))}
        {visibleActiveItems.length === 0 &&
          shownItems.length < visibleTargetItems.length && (
            <div className="p-3">
              <Button
                className="w-full"
                onClick={() =>
                  setPagination({
                    count: Math.min(
                      visibleCount + DISCUSSION_PAGE_SIZE,
                      visibleTargetItems.length
                    ),
                    targetKey,
                  })
                }
                size="sm"
                variant="ghost"
              >
                Show more discussion items
              </Button>
            </div>
          )}
      </>
    );

  if (narrow) {
    return (
      <div data-discussion-root="">
        {open && sheetContainer && (
          <DiscussionSheet
            container={sheetContainer}
            onDismiss={dismiss}
            onFocus={handleFocus}
            onOpen={() => setPlacedAnchor(anchorElement)}
            ref={popoverRef}
            title={effectivePending ? 'New comment' : sheetTitleOf(shownItems)}
          >
            {effectivePending ? <div className="p-2">{content}</div> : content}
          </DiscussionSheet>
        )}
      </div>
    );
  }

  return (
    <div
      data-discussion-margin={marginAnchor || undefined}
      data-discussion-margin-reserve={reserveMargin || undefined}
      data-discussion-pending={Boolean(effectivePending) || undefined}
      data-discussion-root=""
    >
      {reserveMargin && (
        <style href="discussion-margin" precedence="default">
          {DISCUSSION_MARGIN_STYLE}
        </style>
      )}
      {Boolean(effectivePending) && (
        <style href="discussion-pending" precedence="default">
          {DISCUSSION_PENDING_STYLE}
        </style>
      )}
      <FloatingPopover
        insideElement={editorDecidesOpen ? rootElement : null}
        isInside={isBlockTrigger}
        modal={false}
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) dismiss();
        }}
      >
        {anchorElement && <FloatingPopoverAnchor element={anchorElement} />}
        <FloatingPopoverContent
          align={marginAnchor ? 'start' : 'center'}
          alignOffset={marginAnchor ? -12 : undefined}
          anchorHidden={hidden}
          aria-label={effectivePending ? 'New comment' : 'Discussion items'}
          boundary={marginAnchor ? undefined : editableElement}
          className={cn(
            'max-h-[min(50dvh,calc(-24px+var(--floating-popover-available-height)))] gap-0 overflow-y-auto overscroll-contain rounded-xl p-0 data-[state=closed]:opacity-0',
            marginAnchor
              ? 'w-[264px] max-w-[288px] min-w-[248px] border-border bg-popover shadow-md ring-1 ring-ring/15'
              : 'w-[380px] max-w-[calc(100vw-24px)] min-w-[130px]'
          )}
          data-discussion-popover=""
          data-editor-keep-selection-visible
          ref={popoverRef}
          tabIndex={-1}
          onFinalFocus={(event) => {
            event.preventDefault();
            const doc = editableRef.current?.ownerDocument;
            const active = doc?.activeElement;
            if (
              !openRef.current &&
              (!active ||
                active === doc?.body ||
                popoverRef.current?.contains(active))
            ) {
              focusEditor();
            }
          }}
          onFocus={handleFocus}
          onInitialFocus={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            const release = new AbortController();
            const end = () => {
              pressingRef.current = false;
              release.abort();
            };

            pressingRef.current = true;
            for (const type of ['pointerup', 'pointercancel']) {
              event.currentTarget.ownerDocument.addEventListener(type, end, {
                capture: true,
                signal: release.signal,
              });
            }
          }}
          onPlaced={() => {
            setPlacedAnchor(anchorElement);
          }}
          side={marginAnchor ? 'right' : 'bottom'}
          sideOffset={marginAnchor ? 0 : 8}
        >
          {content}
        </FloatingPopoverContent>
      </FloatingPopover>
    </div>
  );
}

function SuggestionDiscussion({
  editableRef,
  snapshot,
}: EditableSiblingProps & { snapshot: DiscussionSnapshot }) {
  const { activeId, setActiveId } = useActiveAuthored();

  return (
    <DiscussionPopover
      activeSuggestionId={activeId}
      editableRef={editableRef}
      setActiveSuggestionId={setActiveId}
      snapshot={snapshot}
    />
  );
}

function CommentDiscussion({
  editableRef,
  snapshot,
}: EditableSiblingProps & { snapshot: DiscussionSnapshot }) {
  return (
    <DiscussionPopover
      activeSuggestionId={null}
      editableRef={editableRef}
      snapshot={snapshot}
    />
  );
}

function Discussion({ editableRef }: EditableSiblingProps) {
  const store = useDiscussionStore();
  const snapshot = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const suggestionsInstalled = React.useContext(SuggestionsInstalledContext);

  return suggestionsInstalled ? (
    <SuggestionDiscussion editableRef={editableRef} snapshot={snapshot} />
  ) : (
    <CommentDiscussion editableRef={editableRef} snapshot={snapshot} />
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

export const DiscussionSlots = {
  afterEditable: Discussion,
  wrapNode: DiscussionBlockSlot,
  wrapRoot: DiscussionRoot,
} satisfies typeof CommentsPlugin.slots;

export const DiscussionKit = [
  ...CommentKit,
  CommentsPlugin.configure({ slots: DiscussionSlots }),
];
