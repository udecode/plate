import {
  contributionFacet,
  decorationFacet,
  definePlugin,
  type Editor,
  editorOf,
  lifecycleFacet,
  markSchema,
  pluginStoreFacet,
  provide,
  recordSetSchema,
} from '../../core';
import {
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  addCommentOnEditor,
  getCommentsEditorRuntime,
  removeCommentOnEditor,
  resolveCommentOnEditor,
} from './runtime';
import type { CommentsPluginOptions, CommentsPluginViewState } from './types';

export {
  addCommentOnEditor,
  getCommentsEditorRuntime,
  removeCommentOnEditor,
  resolveCommentOnEditor,
};

/** Headless comments plugin providing anchored inline comment threads, records, and decorations. */
export const CommentsPlugin =
  /*#__PURE__*/
  definePlugin<CommentsPluginOptions>({
    key: COMMENT_MARK,
    build: () => [
      ...markSchema(COMMENT_MARK, { holds: 'set' }),
      ...recordSetSchema(
        {
          names: [
            COMMENT_THREADS_COLLECTION,
            COMMENT_ANCHORS_COLLECTION,
            COMMENT_MESSAGES_COLLECTION,
          ],
        },
        COMMENT_MARK
      ),
      provide(contributionFacet, {
        id: 'comments.threads',
        value: getCommentsEditorRuntime,
      }),
      provide(contributionFacet, {
        id: 'comments.active',
        value: (editor: Editor) => {
          const rt = getCommentsEditorRuntime(editor);
          return {
            activeIds: rt.activeIds,
            subscribe: rt.subscribeActive,
          };
        },
      }),
      provide(pluginStoreFacet, {
        key: COMMENT_MARK,
        initial: (): CommentsPluginViewState => ({ activeIds: [] }),
      }),
      provide(lifecycleFacet, {
        mount: ({ editor }) => {
          getCommentsEditorRuntime(editor);
        },
        onCommit: ({ editor, receipt }) => {
          getCommentsEditorRuntime(editor).onCommit(receipt);
        },
      }),
      provide(decorationFacet, {
        pluginKey: COMMENT_MARK,
        ranges: (editor) => getCommentsEditorRuntime(editor).ranges(),
        // None of these has a key: the thread under one is the annotation there, and a draft is none yet.
        selections: (state) =>
          getCommentsEditorRuntime(editorOf(state)).looks(),
        observe: ({ editor, refresh }) => {
          const rt = getCommentsEditorRuntime(editor);
          const again = () => refresh([]);
          const offHover = rt.subscribeHovered(again);
          const offSnap = rt.subscribeSnapshot(again);
          return () => {
            offHover();
            offSnap();
          };
        },
      }),
    ],
  });
