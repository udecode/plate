import {
  commentFacet,
  contributionFacet,
  dataTransferFormatFacet,
  decorationFacet,
  definePlugin,
  type Editor,
  editorOf,
  lifecycleFacet,
  provide,
  transferFacet,
} from '../../core';
import { CUT_FORMAT } from './moves';
import { COMMENTS, getCommentsEditorRuntime } from './runtime';
import type { CommentsPluginOptions } from './types';

/** Headless comments plugin that keeps threads in a store outside of the document and colors the text they are about. */
export const CommentsPlugin =
  /*#__PURE__*/
  definePlugin<CommentsPluginOptions>({
    key: COMMENTS,
    build: () => [
      provide(commentFacet, getCommentsEditorRuntime),
      provide(contributionFacet, {
        id: 'comments.active',
        value: (editor: Editor) => {
          const { activeIds, subscribe } = getCommentsEditorRuntime(editor);
          return {
            activeIds,
            subscribe: (listener: () => void) => subscribe('active', listener),
          };
        },
      }),
      provide(lifecycleFacet, {
        mount: ({ editor }) => getCommentsEditorRuntime(editor).watch(),
        onCommit: ({ editor, receipt }) => {
          getCommentsEditorRuntime(editor).onCommit(receipt);
        },
      }),
      provide(dataTransferFormatFacet, {
        type: CUT_FORMAT,
        encode: (_slice, state, operation) => {
          const editor = editorOf(state);
          const { moves } = getCommentsEditorRuntime(editor);
          return moves.claim(editor, !operation || operation === 'copy');
        },
      }),
      provide(transferFacet, {
        onPaste: (slice, state, data) => {
          const { moves } = getCommentsEditorRuntime(editorOf(state));
          moves.expect(data?.get(CUT_FORMAT));
          return slice;
        },
      }),
      provide(decorationFacet, {
        pluginKey: COMMENTS,
        ranges: (editor) => getCommentsEditorRuntime(editor).ranges.layer(),
        // None of these has a key: the thread under one is the annotation there, and a draft is none yet.
        selections: (state) => {
          const editor = editorOf(state);
          return getCommentsEditorRuntime(editor).looks(editor);
        },
        observe: ({ editor, refresh }) => {
          const { subscribe } = getCommentsEditorRuntime(editor);
          const stops = (['hovered', 'snapshot'] as const).map((topic) =>
            subscribe(topic, () => refresh([]))
          );
          return () => {
            for (const stop of stops) stop();
          };
        },
      }),
    ],
  });
