'use client';

import { InsertText, nodesInsert, selectionGet, selectionSet } from 'platejs';
import {
  EditorContent,
  useEditorFocused,
  useEditorSelector,
} from 'platejs/react';
import { useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';

import {
  type CommentEditor,
  type CommentViewStore,
  formatRange,
} from './comment-store';

export const WriterPane = ({
  editor,
  store,
}: {
  editor: CommentEditor;
  store: CommentViewStore;
}) => {
  const modelSelection = useEditorSelector((current) => selectionGet(current), {
    dependsOn: ['selection', 'document'],
  });
  const selection = useEditorFocused() ? modelSelection : null;
  const resolvedComments = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const firstComment = resolvedComments[0] ?? null;

  const insertPrefixBeforeFirstComment = () => {
    if (!firstComment?.range) {
      return;
    }

    const { path } = firstComment.range.anchor;

    editor.update((tx) => {
      tx.run(InsertText, {
        at: {
          offset: 0,
          path,
        },
        text: '>',
      });
    });
  };

  const insertParagraphBeforeFirstComment = () => {
    if (!firstComment?.range) {
      return;
    }

    const at = {
      offset: 0,
      path: firstComment.range.anchor.path,
    };

    editor.update((tx) => {
      selectionSet(tx, {
        anchor: at,
        focus: at,
      });
      nodesInsert(
        tx,
        [
          {
            type: 'paragraph',
            children: [
              { text: 'Inserted review context before the first comment.' },
            ],
          },
        ],
        { at }
      );
    });
  };

  return (
    <div className="editor-comment-mode-pane editor-comment-mode-writer-pane">
      <div className="editor-comment-mode-pane-header">
        <span className="editor-comment-mode-title">Edit mode</span>
        <span className="editor-comment-mode-muted">
          document writes enabled
        </span>
      </div>
      <EditorContent
        className="editor-comment-mode-editor"
        id="comment-mode-document"
        readOnly={false}
      />
      <div className="editor-comment-mode-controls">
        <Button
          disabled={!firstComment?.range}
          onClick={insertPrefixBeforeFirstComment}
          type="button"
          variant="outline"
        >
          Insert prefix before first comment
        </Button>
        <Button
          disabled={!firstComment?.range}
          onClick={insertParagraphBeforeFirstComment}
          type="button"
          variant="outline"
        >
          Insert paragraph before first comment
        </Button>
        <span className="editor-comment-mode-code">
          selection:{formatRange(selection)}
        </span>
      </div>
    </div>
  );
};
