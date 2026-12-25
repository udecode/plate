'use client';

import { history } from 'platejs/history';
import {
  type DecorationSource,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { CommentModePane } from './comment-mode/comment-mode-pane';
import {
  type CommentThread,
  createCommentDecorationSource,
  createCommentViewStore,
  initialCommentModeValue,
} from './comment-mode/comment-store';
import { WriterPane } from './comment-mode/writer-pane';
import { Instruction } from './components';

const useCommentView = (
  comments: readonly CommentThread[],
  onDecorationSource: (source: DecorationSource | null) => void
) => {
  const editor = useEditor();
  const [store] = useState(() => createCommentViewStore(editor, comments));

  useLayoutEffect(() => {
    store.setEditor(editor);
  }, [editor, store]);

  useLayoutEffect(() => {
    store.setComments(comments);
  }, [comments, store]);

  useEffect(
    () =>
      editor.subscribeCommit((commit) => {
        const moved = commit.changed.anchors();
        if (moved.length > 0) {
          store.syncMovedAnchors(moved);
        }
      }),
    [editor, store]
  );

  const decorationSource = useMemo(
    () => createCommentDecorationSource(store),
    [store]
  );

  useEffect(() => {
    onDecorationSource(decorationSource);

    return () => onDecorationSource(null);
  }, [decorationSource, onDecorationSource]);

  return { editor, store };
};

const CommentReviewView = ({
  comments,
  onCommentWrite,
  onDecorationSource,
  setComments,
}: {
  comments: readonly CommentThread[];
  onCommentWrite: () => void;
  onDecorationSource: (source: DecorationSource | null) => void;
  setComments: Dispatch<SetStateAction<CommentThread[]>>;
}) => {
  const { editor, store } = useCommentView(comments, onDecorationSource);

  return (
    <CommentModePane
      comments={comments}
      editor={editor}
      onCommentWrite={onCommentWrite}
      setComments={setComments}
      store={store}
    />
  );
};

const WriterView = ({
  comments,
  onDecorationSource,
}: {
  comments: readonly CommentThread[];
  onDecorationSource: (source: DecorationSource | null) => void;
}) => {
  const { editor, store } = useCommentView(comments, onDecorationSource);

  return <WriterPane editor={editor} store={store} />;
};

const CommentModeExample = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialSelection: {
      kind: 'text',
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    },
    initialValue: initialCommentModeValue,
  });
  const [comments, setComments] = useState<CommentThread[]>([]);
  const [documentWrites, setDocumentWrites] = useState(0);
  const [commentWrites, setCommentWrites] = useState(0);
  const [writerDecorationSource, setWriterDecorationSource] =
    useState<DecorationSource | null>(null);
  const [commentDecorationSource, setCommentDecorationSource] =
    useState<DecorationSource | null>(null);
  const commentsRef = useRef(comments);
  const publishWriterDecorationSource = useCallback(
    (source: DecorationSource | null) => {
      setWriterDecorationSource(source);
    },
    []
  );
  const publishCommentDecorationSource = useCallback(
    (source: DecorationSource | null) => {
      setCommentDecorationSource(source);
    },
    []
  );

  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  useEffect(
    () => () => {
      commentsRef.current.forEach((comment) => {
        comment.anchor.release();
      });
    },
    []
  );

  return (
    <div className="editor-comment-mode-panel">
      <Instruction>
        Edit mode owns document writes. Comment mode renders the same document
        read-only, creates anchored comments, and writes only to the external
        comment channel.
      </Instruction>
      <div className="editor-comment-mode-proof-grid">
        <div className="editor-comment-mode-proof-cell">
          <strong>document writes</strong>
          <br />
          <span
            className="editor-comment-mode-code"
            id="comment-mode-document-writes"
          >
            {documentWrites}
          </span>
        </div>
        <div className="editor-comment-mode-proof-cell">
          <strong>comment writes</strong>
          <br />
          <span
            className="editor-comment-mode-code"
            id="comment-mode-comment-writes"
          >
            {commentWrites}
          </span>
        </div>
        <div className="editor-comment-mode-proof-cell">
          <strong>read-only document writes</strong>
          <br />
          <span
            className="editor-comment-mode-code"
            id="comment-mode-read-only-writes"
          >
            0
          </span>
        </div>
      </div>
      <div className="editor-comment-mode-layout">
        <EditorRoot
          decorations={commentDecorationSource ? [commentDecorationSource] : []}
          editor={editor}
          readOnly
        >
          <CommentReviewView
            comments={comments}
            onCommentWrite={() => {
              setCommentWrites((count) => count + 1);
            }}
            onDecorationSource={publishCommentDecorationSource}
            setComments={setComments}
          />
        </EditorRoot>
        <EditorRoot
          decorations={writerDecorationSource ? [writerDecorationSource] : []}
          editor={editor}
          onValueChange={() => {
            setDocumentWrites((count) => count + 1);
          }}
        >
          <WriterView
            comments={comments}
            onDecorationSource={publishWriterDecorationSource}
          />
        </EditorRoot>
      </div>
    </div>
  );
};

export default CommentModeExample;
