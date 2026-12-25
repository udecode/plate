'use client';

import { cva } from 'class-variance-authority';
import { type Range, selectionGet, textString } from 'platejs';
import { EditorContent, useEditorSelector } from 'platejs/react';
import {
  type Dispatch,
  type PointerEvent,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';

import {
  type CommentEditor,
  type CommentThread,
  type CommentTone,
  type CommentViewStore,
  commentAnchorOptions,
  commentVisualState,
  findSeedCommentRange,
  formatRange,
  isCollapsed,
} from './comment-store';

const commentToneBadgeVariants = cva('editor-comment-mode-tone-badge', {
  variants: {
    state: {
      question: 'is-question',
      resolved: 'is-resolved',
      review: 'is-review',
    },
  },
});

export const CommentModePane = ({
  comments,
  editor,
  onCommentWrite,
  setComments,
  store,
}: {
  comments: readonly CommentThread[];
  editor: CommentEditor;
  onCommentWrite: () => void;
  setComments: Dispatch<SetStateAction<CommentThread[]>>;
  store: CommentViewStore;
}) => {
  const nextCommentId = useRef(1);
  const paneRef = useRef<HTMLDivElement>(null);
  const [ownsSelection, setOwnsSelection] = useState(false);
  const modelSelection = useEditorSelector((current) => selectionGet(current), {
    dependsOn: ['selection', 'document'],
  });
  const selection = ownsSelection ? modelSelection : null;
  const canSeedComment = useEditorSelector(
    (current) => findSeedCommentRange(current) !== null,
    { dependsOn: 'document' }
  );
  const resolvedComments = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );

  useEffect(() => {
    const document = paneRef.current?.ownerDocument;

    if (!document) return undefined;
    const onSelectionChange = () => {
      const anchor = document.getSelection()?.anchorNode;

      setOwnsSelection(
        !!anchor &&
          !!paneRef.current?.querySelector('[data-editor]')?.contains(anchor)
      );
    };

    document.addEventListener('selectionchange', onSelectionChange);

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, []);

  const createComment = (range: Range) => {
    const id = `comment-${nextCommentId.current}`;
    const tone: CommentTone =
      nextCommentId.current % 2 === 0 ? 'question' : 'review';
    const snippet =
      textString(editor, range).replace(/\s+/g, ' ').trim() || 'selection';
    const anchor = editor.anchor(range, commentAnchorOptions);

    nextCommentId.current += 1;
    onCommentWrite();
    setComments((current) => [
      ...current,
      {
        anchor,
        body: `Discuss: ${snippet.slice(0, 56)}`,
        id,
        label: `Comment ${comments.length + 1}`,
        status: 'open',
        tone,
      },
    ]);
  };

  const addComment = () => {
    if (!selection || isCollapsed(selection)) {
      return;
    }

    createComment(selection);
  };

  const seedComment = () => {
    const range = findSeedCommentRange(editor);

    if (!range) {
      return;
    }

    createComment(range);
  };

  const removeComment = (id: string) => {
    const target = comments.find((comment) => comment.id === id);

    target?.anchor.release();
    onCommentWrite();
    setComments((current) => current.filter((comment) => comment.id !== id));
  };

  const clearComments = () => {
    comments.forEach((comment) => {
      comment.anchor.release();
    });
    onCommentWrite();
    setComments([]);
  };

  const retoneFirstComment = () => {
    if (comments.length === 0) {
      return;
    }

    onCommentWrite();
    setComments((current) =>
      current.map((comment, index) =>
        index === 0
          ? {
              ...comment,
              tone: comment.tone === 'review' ? 'question' : 'review',
            }
          : comment
      )
    );
  };

  const updateFirstCommentBody = () => {
    if (comments.length === 0) {
      return;
    }

    onCommentWrite();
    setComments((current) =>
      current.map((comment, index) =>
        index === 0
          ? {
              ...comment,
              body: `${comment.body} Updated from the comment channel.`,
            }
          : comment
      )
    );
  };

  const toggleFirstCommentStatus = () => {
    if (comments.length === 0) {
      return;
    }

    onCommentWrite();
    setComments((current) =>
      current.map((comment, index) =>
        index === 0
          ? {
              ...comment,
              status: comment.status === 'open' ? 'resolved' : 'open',
            }
          : comment
      )
    );
  };

  return (
    <div
      className="editor-comment-mode-pane editor-comment-mode-comment-pane"
      ref={paneRef}
    >
      <div className="editor-comment-mode-pane-header">
        <span className="editor-comment-mode-title">Comment mode</span>
        <span className="editor-comment-mode-muted">
          read-only document, writable comments
        </span>
      </div>
      <EditorContent
        className="editor-comment-mode-editor"
        id="comment-mode"
        readOnly
      />
      <div className="editor-comment-mode-controls">
        <Button
          disabled={isCollapsed(selection)}
          onClick={addComment}
          onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
            event.preventDefault();
          }}
          type="button"
          variant="outline"
        >
          Add comment on selection
        </Button>
        <Button
          disabled={!canSeedComment}
          onClick={seedComment}
          type="button"
          variant="outline"
        >
          Seed example comment
        </Button>
        <Button
          disabled={comments.length === 0}
          onClick={retoneFirstComment}
          type="button"
          variant="outline"
        >
          Retone first comment
        </Button>
        <Button
          disabled={comments.length === 0}
          onClick={updateFirstCommentBody}
          type="button"
          variant="outline"
        >
          Update first comment
        </Button>
        <Button
          disabled={comments.length === 0}
          onClick={toggleFirstCommentStatus}
          type="button"
          variant="outline"
        >
          Toggle resolved
        </Button>
        <Button
          disabled={comments.length === 0}
          onClick={clearComments}
          type="button"
          variant="outline"
        >
          Clear comments
        </Button>
        <span className="editor-comment-mode-code" id="comment-mode-selection">
          selection:{formatRange(selection)}
        </span>
      </div>
      <div className="editor-comment-mode-sidebar">
        {resolvedComments.length === 0 ? (
          <span className="editor-comment-mode-code" id="comments-empty">
            comments:none
          </span>
        ) : (
          resolvedComments.map((comment) => (
            <div
              className="editor-comment-mode-comment-card"
              id={`comment-card-${comment.id}`}
              key={comment.id}
            >
              <span
                className={cn(
                  commentToneBadgeVariants({
                    state: commentVisualState(comment.tone, comment.status),
                  })
                )}
              >
                {comment.label} - {comment.status}
              </span>
              <strong>{comment.body}</strong>
              <span className="editor-comment-mode-code">
                range:{formatRange(comment.range)}
              </span>
              <Button
                onClick={() => {
                  removeComment(comment.id);
                }}
                type="button"
                variant="outline"
              >
                Remove comment
              </Button>
            </div>
          ))
        )}
        <div className="editor-comment-mode-annotation-row">
          {resolvedComments.length === 0 ? (
            <span className="editor-comment-mode-code" id="annotations-empty">
              annotations:none
            </span>
          ) : (
            resolvedComments.map((comment) => (
              <span className="editor-comment-mode-code" key={comment.id}>
                {comment.id}:{comment.label}
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
