import { cva } from 'class-variance-authority';
import {
  type Anchor,
  type NodeKey,
  type Range,
  type Value,
  isTextNode,
  nodesEntries,
  rangeEdges,
  rangeEquals,
  rangeIntersection,
} from 'platejs';
import type { DecorationSource, Editor } from 'platejs/react';

export type CommentStatus = 'open' | 'resolved';
export type CommentTone = 'question' | 'review';
export type CommentVisualState = 'question' | 'resolved' | 'review';
export type CommentEditor = Editor;

export type CommentThread = {
  anchor: Anchor<Range>;
  body: string;
  id: string;
  label: string;
  status: CommentStatus;
  tone: CommentTone;
};

export type ResolvedComment = Readonly<{
  body: string;
  id: string;
  label: string;
  nodeKeys: readonly NodeKey[];
  range: Range | null;
  status: CommentStatus;
  tone: CommentTone;
}>;

export type CommentViewStore = Readonly<{
  getSnapshot: () => readonly ResolvedComment[];
  setComments: (next: readonly CommentThread[]) => void;
  setEditor: (next: CommentEditor) => void;
  subscribe: (listener: () => void) => () => void;
  subscribePaint: (
    listener: (nodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  syncMovedAnchors: (movedAnchors: readonly unknown[]) => void;
}>;

export const initialCommentModeValue: Value = [
  {
    type: 'paragraph',
    children: [
      {
        text: 'Comment mode in Plite uses anchored annotations instead of trying to smuggle durable state through decorate.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Select text in comment mode, add a comment, then edit the document to watch the anchor, inline highlight, and sidebar stay in sync.',
      },
    ],
  },
];

export const commentAnchorOptions = {
  association: 'inward',
  deletion: 'nearest',
} as const;

const commentHighlightVariants = cva('editor-comment-mode-highlight', {
  variants: {
    overlap: {
      false: 'editor-comment-mode-highlight-single',
      true: 'editor-comment-mode-highlight-overlap',
    },
    state: {
      question: 'editor-comment-mode-highlight-question',
      resolved: 'editor-comment-mode-highlight-resolved',
      review: 'editor-comment-mode-highlight-review',
    },
  },
});

export const findSeedCommentRange = (editor: CommentEditor): Range | null => {
  for (const [node, path] of nodesEntries(editor, {
    at: [],
    match: isTextNode,
  })) {
    if (node.text.length > 0) {
      return {
        anchor: { offset: 0, path },
        focus: { offset: Math.min(24, node.text.length), path },
      };
    }
  }

  return null;
};

export const isCollapsed = (range: Range | null) =>
  !range ||
  (range.anchor.path.join('.') === range.focus.path.join('.') &&
    range.anchor.offset === range.focus.offset);

export const formatRange = (range: Range | null) =>
  range
    ? `${range.anchor.path.join('.')}:${
        range.anchor.offset
      }|${range.focus.path.join('.')}:${range.focus.offset}`
    : 'none';

export const commentVisualState = (
  tone: CommentTone,
  status: CommentStatus
): CommentVisualState => (status === 'resolved' ? 'resolved' : tone);

const textNodeKeysInRange = (
  editor: CommentEditor,
  range: Range | null
): readonly NodeKey[] => {
  if (!range) return [];
  const keys = new Set<NodeKey>();
  for (const [node] of nodesEntries(editor, {
    at: range,
    match: isTextNode,
  })) {
    const key = editor.key(node);
    if (key) keys.add(key);
  }
  return [...keys];
};

const resolveCommentEntry = (
  editor: CommentEditor,
  comment: CommentThread
): ResolvedComment => {
  const range = comment.anchor.resolve(editor);
  return {
    body: comment.body,
    id: comment.id,
    label: comment.label,
    nodeKeys: textNodeKeysInRange(editor, range),
    range,
    status: comment.status,
    tone: comment.tone,
  };
};

export const createCommentViewStore = (
  initialEditor: CommentEditor,
  initialComments: readonly CommentThread[]
): CommentViewStore => {
  let currentEditor = initialEditor;
  let currentComments = initialComments;
  let snapshot: readonly ResolvedComment[] = initialComments.map((comment) =>
    resolveCommentEntry(currentEditor, comment)
  );
  const listeners = new Set<() => void>();
  const paintListeners = new Set<(nodeKeys: readonly NodeKey[]) => void>();
  const notify = (
    nextSnapshot: readonly ResolvedComment[],
    paintKeys: Set<NodeKey>
  ) => {
    snapshot = nextSnapshot;
    listeners.forEach((listener) => listener());
    if (paintKeys.size > 0) {
      const keys = [...paintKeys];
      paintListeners.forEach((listener) => listener(keys));
    }
  };
  const rebuildAll = () => {
    const previousById = new Map(snapshot.map((entry) => [entry.id, entry]));
    const nextSnapshot = currentComments.map((comment) =>
      resolveCommentEntry(currentEditor, comment)
    );
    const nextIds = new Set(nextSnapshot.map((entry) => entry.id));
    const paintKeys = new Set<NodeKey>();
    for (const next of nextSnapshot) {
      const prev = previousById.get(next.id);
      if (
        !prev ||
        prev.status !== next.status ||
        prev.tone !== next.tone ||
        !rangeEquals(prev.range, next.range)
      ) {
        for (const key of prev?.nodeKeys ?? []) paintKeys.add(key);
        for (const key of next.nodeKeys) paintKeys.add(key);
      }
    }
    for (const [id, prev] of previousById) {
      if (!nextIds.has(id)) {
        for (const key of prev.nodeKeys) paintKeys.add(key);
      }
    }
    notify(nextSnapshot, paintKeys);
  };

  return {
    getSnapshot: () => snapshot,
    setComments: (next) => {
      if (next === currentComments) return;
      currentComments = next;
      rebuildAll();
    },
    setEditor: (next) => {
      if (next === currentEditor) return;
      currentEditor = next;
      rebuildAll();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribePaint: (listener) => {
      paintListeners.add(listener);
      return () => {
        paintListeners.delete(listener);
      };
    },
    syncMovedAnchors: (movedAnchors) => {
      const movedSet = new Set<unknown>(movedAnchors);
      const paintKeys = new Set<NodeKey>();
      let changed = false;
      const nextSnapshot = currentComments.map((comment, index) => {
        const prev = snapshot[index];
        if (prev && prev.id === comment.id && !movedSet.has(comment.anchor)) {
          return prev;
        }
        const next = resolveCommentEntry(currentEditor, comment);
        if (!prev || !rangeEquals(prev.range, next.range)) {
          changed = true;
          for (const key of prev?.nodeKeys ?? []) paintKeys.add(key);
          for (const key of next.nodeKeys) paintKeys.add(key);
        }
        return next;
      });
      if (changed) notify(nextSnapshot, paintKeys);
    },
  };
};

export const createCommentDecorationSource = (
  store: CommentViewStore
): DecorationSource => ({
  id: 'comments',
  observe: ({ refresh }) =>
    store.subscribePaint((nodeKeys) => {
      refresh({ nodeKeys });
    }),
  read: ({ entry: [node, path] }) => {
    if (!isTextNode(node)) return [];

    const textRange: Range = {
      anchor: { offset: 0, path },
      focus: { offset: node.text.length, path },
    };
    const resolved = store
      .getSnapshot()
      .flatMap((comment) => {
        const intersection = comment.range
          ? rangeIntersection(comment.range, textRange)
          : null;

        if (!intersection) return [];

        const [start, end] = rangeEdges(intersection);

        return start.offset === end.offset
          ? []
          : [
              {
                end: end.offset,
                id: comment.id,
                start: start.offset,
                status: comment.status,
                tone: comment.tone,
              },
            ];
      })
      .sort((left, right) => left.id.localeCompare(right.id));
    const boundaries = [
      ...new Set(resolved.flatMap(({ end, start }) => [start, end])),
    ].sort((left, right) => left - right);

    return boundaries.slice(0, -1).flatMap((start, index) => {
      const end = boundaries[index + 1];
      const active = resolved.filter(
        (comment) => comment.start < end && comment.end > start
      );
      const first = active[0];

      if (!first || start === end) return [];

      return [
        {
          attributes: {
            className: commentHighlightVariants({
              overlap: active.length > 1,
              state: commentVisualState(first.tone, first.status),
            }),
            'data-comment-count': active.length,
            'data-comment-status': first.status,
            'data-comment-tone': first.tone,
          },
          key: `comments:${path.join('.')}:${start}:${end}:${active
            .map(({ id }) => id)
            .join(',')}`,
          range: {
            anchor: { offset: start, path },
            focus: { offset: end, path },
          },
        },
      ];
    });
  },
});
