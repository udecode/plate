'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PencilLineIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type Element as EditorElementNode,
  ElementApi,
  type NamedRootKey,
  type NodeKey,
  type Path,
  PathApi,
  PLUGINS,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from 'platejs';
import type {
  AuthoredChange,
  AuthoredChangeGroup,
  AuthoredChangePart,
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
import type { CommentAttachment } from 'platejs/comments';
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
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  CommentComposer,
  CommentKit,
  CommentThreadCard,
  formatCommentDate,
  isFocusLostOrOnAncestor,
} from '@/registry/components/editor/comment';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  isAIAuthorId,
  useUser,
} from '@/registry/components/editor/user-directory';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

type RuntimeEditor = ReturnType<typeof useEditor>;

const tablePartPaths = (part: AuthoredChangePart): readonly Path[] =>
  part.kind === 'boundary'
    ? [part.at.path]
    : part.kind === 'content'
      ? [part.range.anchor.path, part.range.focus.path]
      : [part.path];

const formatTableChangeName = (
  kind: 'delete' | 'insert',
  noun: 'column' | 'row' | 'table',
  count: number
) =>
  `${kind === 'insert' ? 'Add' : 'Delete'} ${
    count === 1 ? noun : `${count} ${noun}s`
  }`;

const describeTableSuggestion = (
  editor: RuntimeEditor,
  { id: changeId, ranges }: AuthoredChange
): string | null => {
  const table = editor.plugin(BaseTablePlugin);
  const viewRoot = editor.read.view.root();
  const inView = ({ root }: Point) => root === viewRoot;
  const authored = editor.plugin(AuthoredPlugin);

  if (
    !table.installed ||
    !authored.installed ||
    !ranges.every(({ anchor, focus }) => inView(anchor) && inView(focus))
  ) {
    return null;
  }

  const path = ranges[0]?.anchor.path ?? [];
  const tables = path.flatMap((_, index) => {
    const tablePath = path.slice(0, index + 1);
    const node = editor.read.nodes.get(tablePath)?.[0];

    return ElementApi.isElement(node) && node.type === table.schema.type
      ? [{ node, tablePath }]
      : [];
  });
  const { read } = authored;
  const details = tables.length > 0 ? read.details(changeId) : null;

  if (!details) return null;

  const rowType = editor.plugin(BaseTableRowPlugin).schema.type;
  const cellType = editor.plugin(BaseTableCellPlugin).schema.type;
  const kindOf = (node: unknown) =>
    read
      .reviewOf(node)
      .marks.flatMap((mark) =>
        mark.change === changeId &&
        (mark.kind === 'delete' || mark.kind === 'insert')
          ? [mark.kind]
          : []
      )[0] ?? null;
  const markedAt = (depth: number) => {
    const node =
      path.length >= depth
        ? editor.read.nodes.get(path.slice(0, depth))?.[0]
        : undefined;

    return node ? kindOf(node) : null;
  };
  const covers = (tablePath: Path, members: readonly Path[], column = false) =>
    details.parts.every((part) =>
      part.kind === 'properties' && PathApi.equals(part.path, tablePath)
        ? column &&
          Object.keys({ ...part.before, ...part.after }).every(
            (key) => key === 'columnWidths'
          )
        : tablePartPaths(part).every((partPath) =>
            members.some((member) => PathApi.isCommon(member, partPath))
          )
    );

  for (const { node, tablePath } of tables) {
    const tableKind = kindOf(node);

    if (
      !read.reviewOf(node).marks.some((mark) => mark.change === changeId) &&
      !markedAt(tablePath.length + 1) &&
      !markedAt(tablePath.length + 2)
    ) {
      continue;
    }
    if (tableKind) {
      return covers(tablePath, [tablePath])
        ? formatTableChangeName(tableKind, 'table', 1)
        : null;
    }

    const rows = node.children.flatMap((row, index) =>
      ElementApi.isElement(row) && row.type === rowType
        ? [{ path: [...tablePath, index], row }]
        : []
    );

    if (
      rows.some(({ row }) =>
        row.children.some(
          (cell) =>
            ElementApi.isElement(cell) &&
            [cell.colSpan, cell.rowSpan].some(
              (span) => typeof span === 'number' && span > 1
            )
        )
      )
    ) {
      return null;
    }

    const markedRows = rows.flatMap((entry) => {
      const kind = kindOf(entry.row);

      return kind ? [{ kind, path: entry.path }] : [];
    });

    if (markedRows.length > 0) {
      const { kind } = markedRows[0];

      return markedRows.every((row) => row.kind === kind) &&
        covers(
          tablePath,
          markedRows.map((row) => row.path)
        )
        ? formatTableChangeName(kind, 'row', markedRows.length)
        : null;
    }

    const markedCells = rows.map((entry) =>
      entry.row.children.flatMap((cell, index) => {
        const kind =
          ElementApi.isElement(cell) && cell.type === cellType
            ? kindOf(cell)
            : null;

        return kind ? [{ index, kind, path: [...entry.path, index] }] : [];
      })
    );
    const cells = markedCells.flat();

    if (cells.length === 0) continue;

    const { kind } = cells[0];
    const columns = markedCells[0].map((cell) => cell.index);
    const wholeColumns = markedCells.every(
      (rowCells) =>
        rowCells.length === columns.length &&
        rowCells.every((cell, index) => cell.index === columns[index])
    );

    return wholeColumns &&
      cells.every((cell) => cell.kind === kind) &&
      covers(
        tablePath,
        cells.map((cell) => cell.path),
        true
      )
      ? formatTableChangeName(kind, 'column', columns.length)
      : null;
  }

  return null;
};

const describeTableSuggestionGroup = (
  editor: RuntimeEditor,
  groupId: string,
  options?: Readonly<{ limit?: number }>
): readonly string[] | null => {
  const table = editor.plugin(BaseTablePlugin);
  const authored = editor.plugin(AuthoredPlugin);

  if (!table.installed || !authored.installed) return null;

  const limit = options?.limit;
  const first = authored.read.changes({ group: groupId, limit: 1 }).items[0];

  if (!first || describeTableSuggestion(editor, first) === null) return null;

  const fullChanges = authored.read.groupDetails(groupId)?.changes ?? [];

  if (fullChanges.length === 0) return null;

  const names: string[] = [];

  for (const change of fullChanges) {
    const name = describeTableSuggestion(editor, change);

    if (name === null) return null;
    if (limit === undefined || names.length < limit) names.push(name);
  }

  return names;
};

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

const pendingMountIds = new WeakMap<object, number>();
let nextPendingMountId = 1;

const getPendingMountId = (pending: object): number => {
  const existing = pendingMountIds.get(pending);
  if (existing !== undefined) return existing;
  const id = nextPendingMountId;
  nextPendingMountId += 1;
  pendingMountIds.set(pending, id);
  return id;
};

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

/** Where a discussion item starts in the document, or `null` when detached. */
export type DiscussionOrderKey = Readonly<{
  createdAt: Date;
  start: Point | null;
}>;

/**
 * Orders discussion items top to bottom by document position, oldest first
 * at the same position, with detached items after every anchored one.
 */
export const compareDiscussionOrder = (
  left: DiscussionOrderKey,
  right: DiscussionOrderKey
) => {
  if (left.start && right.start) {
    const order = PointApi.compare(left.start, right.start);

    if (order !== 0) return order;
  } else if (left.start || right.start) {
    return left.start ? -1 : 1;
  }

  return left.createdAt.getTime() - right.createdAt.getTime();
};

const isPainted = ({ height, width }: DOMRect) => height > 0 || width > 0;

/**
 * How far below `origin` a margin card for `range` belongs: `anchorOffset`
 * above the range's first painted line, or above its top-level block when the
 * range paints nothing, such as text a block replaced. Never above `origin`;
 * `null` when neither paints.
 */
export const resolveDiscussionAnchorTop = (
  editor: RuntimeEditor,
  range: Range,
  origin: number,
  anchorOffset = 16
): number | null => {
  const domRange = editor.api.dom.resolveDOMRange(range);
  const rangeRect = domRange
    ? (Array.from(domRange.getClientRects()).find(isPainted) ??
      domRange.getBoundingClientRect())
    : null;
  const readBlockRect = () => {
    const start = RangeApi.start(range);

    if (start.root !== editor.read.view.root()) return null;

    const key = editor.key([start.path[0]]);

    return key
      ? (editor.api.dom.resolveDOMNode(key)?.getBoundingClientRect() ?? null)
      : null;
  };
  const rect = rangeRect && isPainted(rangeRect) ? rangeRect : readBlockRect();

  if (!rect || !isPainted(rect)) return null;

  return Math.max(rect.top - origin - anchorOffset, 0);
};

/** One margin card: its preferred top and its measured height. */
export type DiscussionMarginPlacement = Readonly<{
  anchor: number;
  height: number;
  id: string;
}>;

/**
 * Places margin cards, given in document order, as close to their anchors as
 * they fit. The active card keeps its anchor when it can; cards before it
 * move up and cards after it move down only as far as an overlap needs. Cards
 * never overlap, never start above 0, and stay in the order given, even when
 * a later card's anchor is higher.
 */
export const layoutDiscussionMarginCards = (
  placements: readonly DiscussionMarginPlacement[],
  activeId: string | null,
  cardGap = 10
): ReadonlyMap<string, number> => {
  const tops = placements.map(({ anchor }) => anchor);
  const pushDown = (from: number) => {
    for (let index = from + 1; index < placements.length; index++) {
      const below = tops[index - 1] + placements[index - 1].height + cardGap;

      tops[index] = Math.max(tops[index], below);
    }
  };
  const pivot = Math.max(
    placements.findIndex(({ id }) => id === activeId),
    0
  );

  pushDown(pivot);
  for (let index = pivot - 1; index >= 0; index--) {
    const above = tops[index + 1] - placements[index].height - cardGap;

    tops[index] = Math.min(tops[index], above);
  }
  if (tops.length > 0 && tops[0] < 0) {
    tops[0] = 0;
    pushDown(0);
  }

  return new Map(placements.map(({ id }, index) => [id, tops[index]]));
};

/** The document point a comment thread's live attachment starts at. */
export const commentAttachmentStart = (
  attachment: CommentAttachment | null | undefined
): Point | null => {
  if (attachment?.type === 'range') {
    return attachment.status === 'attached'
      ? RangeApi.start(attachment.range)
      : null;
  }

  const range = attachment?.locations[0]?.range ?? attachment?.ranges[0];

  return range ? RangeApi.start(range) : null;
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
  const threadIndex = useCommentThreadIndex();
  const [store] = React.useState(createDiscussionStore);

  useIsomorphicLayoutEffect(() => {
    store.syncIndex(threadIndex);
  }, [store, threadIndex]);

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
}: {
  autoFocusReply?: boolean;
  item: DiscussionItem;
  onDecisionApplied: () => void;
  onInteractionChange?: (blocked: boolean) => void;
}) {
  return item.kind === 'comment' ? (
    <CommentThreadCard
      autoFocusReply={autoFocusReply}
      id={item.id}
      onInteractionChange={onInteractionChange}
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

// A decision closes each conversation whose suggestion it settled, including
// related suggestions decided alongside. Resolving keeps the messages, and a
// failed resolve must not undo the decision.
const watchSuggestionThreads = (editor: RuntimeEditor) => {
  const comments = editor.plugin(CommentsPlugin);
  const pending = comments.installed
    ? comments.api.getThreads().flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = comments.api.attachment(id);
        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = comments.api.attachment(id);
      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => comments.api.resolve(id))
          .catch(() => undefined);
      }
    }
  };
};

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
        descriptions:
          describeTableSuggestionGroup(current, group.id, {
            limit: shown,
          }) ?? describeSuggestion(details),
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
      <header className="relative flex items-center pe-14">
        <Avatar className="size-5">
          <AvatarImage alt={user?.name} src={user?.avatarUrl} />
          {isAIAuthorId(group.authorId) ? (
            <AvatarFallback className="bg-amber-500/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
              <SparklesIcon className="size-3" />
            </AvatarFallback>
          ) : (
            <AvatarFallback>{user?.name?.[0] ?? '?'}</AvatarFallback>
          )}
        </Avatar>
        <span className="mx-2 text-sm leading-none font-semibold">
          {user?.name ?? group.authorId}
        </span>
        <span className="text-xs leading-none text-muted-foreground/80">
          {formatCommentDate(createdAt)}
        </span>
        <span className="editor-suggestion-actions absolute end-0 top-0 flex gap-1">
          <Button
            aria-label="Accept suggestion"
            className="size-6 p-1 text-muted-foreground hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400"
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
            className="size-6 p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            data-ink-passthrough=""
            disabled={!canReject}
            onClick={() => decide('reject')}
            title="Reject suggestion"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        </span>
      </header>

      <div className="relative mt-1 mb-4 flex flex-col gap-2 ps-[32px] text-sm">
        {descriptions.map((description, index) => (
          <p className="text-muted-foreground" key={`${index}:${description}`}>
            {description}
          </p>
        ))}
        {reasons.length > 0 && (
          <div
            className="flex flex-col gap-1 rounded-md border-s-2 border-amber-500/50 bg-muted/50 px-3 py-2 text-foreground dark:border-amber-400/50"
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
  pendingRoot,
}: {
  autoFocus: boolean;
  focusEditor: () => void;
  onCreated?: (threadId: string, token: number) => void;
  onInteractionChange?: (blocked: boolean) => void;
  onSubmitFailed?: (token: number) => void;
  onSubmitStart?: () => number;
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
      onCancel={() => {
        onSubmitFailed?.(-1);
        comments.cancel();
        focusEditor();
      }}
      className="px-3 py-2"
      onInteractionChange={onInteractionChange}
      onSubmit={async (body) => {
        const token = onSubmitStart?.() ?? 0;
        try {
          const result = await comments.create(body);

          if (result.status === 'applied') {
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
  const hasComments = block.comments > 0 || threads > 0;
  const totalCount = block.comments + cards + threads;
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
    <div className="flex w-full justify-between">
      <div className="w-full min-w-0">{children}</div>
      <div
        className="relative start-0 size-0 select-none"
        contentEditable={false}
      >
        {totalCount > 0 && (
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
        )}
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
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) [data-editor="true"][data-variant="default"]:not([data-discussion-popover] *):not([data-editor-paged] *),
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) [data-editor="true"][data-variant="demo"]:not([data-discussion-popover] *):not([data-editor-paged] *),
*:has(> [data-discussion-root][data-discussion-margin-reserve="true"]) > [contenteditable="true"]:not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-variant="select"]):not([data-variant="ai"]):not([data-variant="aiChat"]):not([data-variant="none"]):not([data-editor-paged] *) {
  padding-inline-start: max(64px, calc(100% - 700px - max(284px, calc(50% - 350px)))) !important;
  padding-inline-end: max(284px, calc(50% - 350px)) !important;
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
  const rawActiveCommentIds = useActiveCommentIds();
  const activeCommentIds = isPrimaryForRoot ? rawActiveCommentIds : NO_IDS;
  const suggestions = React.useContext(SuggestionsInstalledContext);
  const targetKey = snapshot.target?.blockKey ?? null;
  const threads = threadIndex.groupThreads;
  // An edit before a change can move its range and keep its revision, so the
  // anchor reads each range through its own selector.
  const commentAnchor = useEditorSelector(
    (current) => {
      if (!isPrimaryForRoot) return null;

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
  const changeId = commentAnchor?.changeId ?? null;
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
  const activeItems: DiscussionItem[] = React.useMemo(() => {
    const activeOrder = new Map(
      activeCommentIds.map((id, index) => [id, index])
    );

    return [
      ...activeCommentIds.flatMap((id): readonly CommentItem[] => {
        const blockKeys = threadIndex.threadBlocks.get(id);
        const thread = blockKeys ? comments.getThread(id) : undefined;
        if (!blockKeys || !thread) return [];

        return [
          {
            blockKeys,
            createdAt: new Date(thread.createdAt),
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
    comments,
    threadIndex.threadBlocks,
    threads,
  ]);
  const targetOrderRevision = useEditorSelector(
    (current) => (targetKey ? current.read.revision() : null),
    { dependsOn: DISCUSSION_DOCUMENT_DEPENDENCIES }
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

    const blockThreadIds = threadIndex.blockThreads.get(targetKey) ?? NO_IDS;
    const blockComments = blockThreadIds.flatMap(
      (id): readonly CommentItem[] => {
        const thread = comments.getThread(id);
        if (!thread) return [];

        return [
          {
            blockKeys: threadIndex.threadBlocks.get(id) ?? [],
            createdAt: new Date(thread.createdAt),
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
    comments,
    presentationView,
    targetGroups,
    targetKey,
    targetOrderRevision,
    threadIndex.blockThreads,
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
  const pendingMountId = pending ? getPendingMountId(pending) : null;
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
    !pending && submitHandoff
      ? submitHandoff.threadId !== null
        ? activeCommentIds.includes(submitHandoff.threadId)
          ? submitHandoff.threadId
          : null
        : (activeCommentIds.find(
            (id) => !submitHandoff.knownThreadIds.has(id)
          ) ?? null)
      : null;
  const target = !pending && activeItems.length === 0 ? snapshot.target : null;
  const [pagination, setPagination] = React.useState<{
    count: number;
    targetKey: NodeKey | null;
  }>({ count: DISCUSSION_PAGE_SIZE, targetKey });
  const visibleCount =
    pagination.targetKey === targetKey
      ? pagination.count
      : DISCUSSION_PAGE_SIZE;
  const shownItems =
    activeItems.length > 0 ? activeItems : targetItems.slice(0, visibleCount);
  const view = useEditorSelector(readAuthoredViewMode, {
    dependsOn: 'authored',
  });
  const preview = view?.startsWith('preview:') ?? false;
  // A suggestion's ranges are places of the stored document, so a preview
  // anchors on the block whose trigger was pressed last, and only while that
  // block shows the open card.
  const previewHidesRange =
    preview &&
    !pendingRange &&
    (commentAnchor
      ? commentAnchor.changeId !== null
      : Boolean(activeSuggestionRange));
  const shownTrigger = useEditorSelector(
    (current) => {
      const key = snapshot.lastTrigger;

      if (!previewHidesRange || !key) return null;

      const { read } = current.plugin(AuthoredPlugin);
      const openId = changeId ? read.groupOf(changeId)?.id : activeGroupId;

      return read
        .groups({ anchored: true, at: key })
        .some(({ id }) => id === openId)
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
    : (pendingRange ?? commentAnchor?.range ?? activeSuggestionRange ?? null);
  const wantsMargin =
    anchorRange !== null &&
    RangeApi.start(anchorRange).root === viewRoot &&
    (Boolean(pending) ||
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
      if (Boolean(pending) && releasedPendingRef.current !== pending) {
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
  });
  const open = Boolean(
    anchorElement &&
    (pending || activeItems.length > 0 || targetItems.length > 0)
  );
  const openRef = React.useRef(open);
  const blockedInteractionsRef = React.useRef<Set<string>>(new Set());
  const [placedAnchor, setPlacedAnchor] = React.useState<object | null>(null);
  const handledFocusThreadRef = React.useRef<string | null>(null);
  const autoFocusThreadId =
    !pending &&
    submitHandoff?.focusPending &&
    activeHandoffThreadId !== null &&
    activeItems.some(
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
      pending ||
      activeItems.some(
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
  }, [activeItems, editableRef, focusEditor, pending, submitHandoff]);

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

  const pendingMountIdRef = React.useRef(pendingMountId);
  useIsomorphicLayoutEffect(() => {
    pendingMountIdRef.current = pendingMountId;
    for (const key of [...blockedInteractionsRef.current]) {
      if (key.startsWith('pending:') && key !== `pending:${pendingMountId}`) {
        blockedInteractionsRef.current.delete(key);
      }
    }
  }, [pendingMountId]);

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
      (pending || activeItems.length > 0 || targetItems.length === 0)
    ) {
      store.clearTarget();
    }
  }, [activeItems.length, pending, snapshot.target, store, targetItems.length]);

  React.useEffect(() => {
    store.setPrepareSelection(() => {
      if (blockedInteractionsRef.current.size > 0) return false;
      setSubmitHandoff(null);
      setPlacedAnchor(null);
      if (pending) comments.cancel();
      if (activeItems.length > 0) comments.setActive([]);
      setActiveSuggestionId?.(null);
      return true;
    });

    return () => store.setPrepareSelection(null);
  }, [activeItems.length, comments, pending, setActiveSuggestionId, store]);

  const editorDecidesOpen = !pending && activeItems.length > 0;
  const isBlockTrigger = React.useCallback(
    (element: Element) => store.isBlockTrigger(element),
    [store]
  );

  return (
    <div
      data-discussion-margin={marginAnchor || undefined}
      data-discussion-margin-reserve={reserveMargin || undefined}
      data-discussion-root=""
    >
      {reserveMargin && (
        <style href="discussion-margin" precedence="default">
          {DISCUSSION_MARGIN_STYLE}
        </style>
      )}
      <FloatingPopover
        insideElement={editorDecidesOpen ? rootElement : null}
        isInside={isBlockTrigger}
        modal={false}
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) return;
          if (blockedInteractionsRef.current.size > 0) return;

          setSubmitHandoff(null);
          setPlacedAnchor(null);
          store.clearTarget();
          if (pending) comments.cancel();
          if (activeItems.length > 0) {
            comments.setActive([]);
          }
          setActiveSuggestionId?.(null);
        }}
      >
        {anchorElement && <FloatingPopoverAnchor element={anchorElement} />}
        <FloatingPopoverContent
          align={marginAnchor ? 'start' : 'center'}
          alignOffset={marginAnchor ? -12 : undefined}
          anchorHidden={hidden}
          aria-label={pending ? 'New comment' : 'Discussion items'}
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
          onFocus={(event) => {
            const onControl = event.target !== event.currentTarget;

            focusedControlRef.current = onControl ? event.target : null;
            if (onControl && pending) releasedPendingRef.current = pending;
            if (onControl && !pending && submitHandoff?.focusPending) {
              setSubmitHandoff((previous) =>
                previous ? { ...previous, focusPending: false } : null
              );
            }
          }}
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
          sideOffset={marginAnchor ? 0 : undefined}
        >
          {pending && pendingMountId !== null ? (
            <NewComment
              autoFocus={placedAnchor === anchorElement}
              focusEditor={focusEditor}
              key={pendingMountId}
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
                const key = `pending:${pendingMountId}`;
                setInteractionBlocked(
                  key,
                  blocked && pendingMountIdRef.current === pendingMountId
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
                  pending,
                  threadId: null,
                  token,
                });
                return token;
              }}
              pendingRoot={
                pendingRange ? RangeApi.start(pendingRange).root : undefined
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
                        setInteractionBlocked(
                          `${item.kind}-${item.id}`,
                          blocked
                        )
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
                              if (
                                attachment?.type === 'change' &&
                                suggestions
                              ) {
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
                    />
                  </div>
                  {(index < shownItems.length - 1 ||
                    shownItems.length < targetItems.length) && (
                    <Separator data-discussion-separator="" />
                  )}
                </React.Fragment>
              ))}
              {activeItems.length === 0 &&
                shownItems.length < targetItems.length && (
                  <div className="p-3">
                    <Button
                      className="w-full"
                      onClick={() =>
                        setPagination({
                          count: Math.min(
                            visibleCount + DISCUSSION_PAGE_SIZE,
                            targetItems.length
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
          )}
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

export const DiscussionSlots = {
  afterEditable: Discussion,
  wrapNode: DiscussionBlockSlot,
  wrapRoot: DiscussionRoot,
} satisfies typeof CommentsPlugin.slots;

export const DiscussionKit = [
  ...CommentKit,
  CommentsPlugin.configure({ slots: DiscussionSlots }),
];
