import {
  contributionFacet,
  decorationFacet,
  definePlugin,
  domLeafSpecFacet,
  type DOMPart,
  draw,
  type Editor,
  lifecycleFacet,
  markSchema,
  type NodeKey,
  pluginStoreFacet,
  provide,
  recordSetSchema,
  runsIn,
  span,
} from '../../core';
import { isPlainRecord } from './admission';
import type { CommentPart } from './ranges';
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
import { commentIdsFromMarkValue } from './runtime-helpers';
import type { CommentsPluginOptions, CommentsPluginViewState } from './types';

export {
  addCommentOnEditor,
  getCommentsEditorRuntime,
  removeCommentOnEditor,
  resolveCommentOnEditor,
};

type CommentStyle = Readonly<Record<string, string | number | undefined>>;
const drawCommentSpan = (
  options: CommentsPluginOptions | undefined,
  own: Readonly<Record<string, string>>
) => {
  const given = options?.decorate?.attributes;
  const {
    class: name,
    className = name,
    style,
    ...rest
  } = isPlainRecord(given) ? given : {};
  const attrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === 'string') attrs[key] = value;
  }
  return draw({
    tag: 'span',
    ...(typeof className === 'string' && { className }),
    ...(isPlainRecord(style) && { style: style as CommentStyle }),
    attrs: { ...attrs, ...own },
    children: [0],
  });
};

const attrsOf = (ids: readonly string[]) => ({
  'data-comment': 'true',
  'data-comment-id': ids[0],
  'data-comment-ids': ids.join(' '),
});

type CommentMark = readonly [block: NodeKey, part: DOMPart];
const drawn =
  /*#__PURE__*/
  new WeakMap<
    CommentPart,
    Readonly<{
      isActive: boolean;
      live: CommentsPluginOptions | undefined;
      marks: readonly CommentMark[];
    }>
  >();

/** Headless comments plugin providing anchored inline comment threads, records, and decorations. */
export const CommentsPlugin =
  /*#__PURE__*/
  definePlugin<CommentsPluginOptions>({
    key: COMMENT_MARK,
    build: ({ options }) => [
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
        value: (editor: Editor) => {
          const rt = getCommentsEditorRuntime(editor);
          return {
            attachment: (id: string) => rt.attachment(id),
            getThreads: () => rt.getThreads(),
          };
        },
      }),
      provide(contributionFacet, {
        id: 'comments.active',
        value: (editor: Editor) => ({
          activeIds: () => getCommentsEditorRuntime(editor).activeIds(),
          subscribe: (fn: () => void) =>
            getCommentsEditorRuntime(editor).subscribeActive(fn),
        }),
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
      provide(domLeafSpecFacet, {
        type: COMMENT_MARK,
        renderer: (value) => {
          const ids = commentIdsFromMarkValue(value);
          if (ids.length === 0) return null;
          return drawCommentSpan(options, attrsOf(ids));
        },
      }),
      provide(decorationFacet, {
        pluginKey: COMMENT_MARK,
        ranges: (editor) => getCommentsEditorRuntime(editor).ranges(),
        *nodes({ doc }, { editor }) {
          const rt = getCommentsEditorRuntime(editor);
          const live = editor.plugins.options.get(COMMENT_MARK) ?? options;
          const drawOver = (attrs: Readonly<Record<string, string>>) => {
            const spec = drawCommentSpan(live, attrs);
            return (key: NodeKey, from: number, to: number): CommentMark => [
              key,
              { kind: 'mark', from, to, spec },
            ];
          };
          /** The marks of a part. They stay the same until its blocks change, so a draw only reads those that did. */
          const marksOf = (
            part: CommentPart,
            isActive = false,
            id?: string
          ) => {
            const was = drawn.get(part);
            if (was?.live === live && was.isActive === isActive) {
              return was.marks;
            }
            const active = { 'data-comment-active': 'true' };
            const over = drawOver(
              id ? active : { 'data-comment-pending': 'true' }
            );
            const own =
              id && drawOver({ ...attrsOf([id]), ...(isActive && active) });
            const marks = part.cuts.flatMap(([key, from, to]) => {
              const { at } = doc.node(key) ?? {};
              if (!at) return [];
              if (!own) return [over(key, from, to)];
              const start = at.pos + 1;
              const range = span(start + from, start + to, at.root);
              const runs = [...runsIn(doc, range)];
              // The renderer of the mark is around the rest.
              const bare = runs.filter(
                (run) =>
                  !commentIdsFromMarkValue(run.marks[COMMENT_MARK]).includes(id)
              );
              if (bare.length === runs.length) return [own(key, from, to)];
              return [
                ...bare.map((run) =>
                  own(key, run.from - start, run.to - start)
                ),
                ...(isActive ? [over(key, from, to)] : []),
              ];
            });
            drawn.set(part, { isActive, live, marks });
            return marks;
          };
          const active = new Set(rt.activeIds());
          for (const { id, resolution } of rt.getThreads()) {
            const isActive = active.has(id);
            if (resolution !== null && !isActive) continue;
            for (const part of rt.partsOf(id)) {
              yield* marksOf(part, isActive, id);
            }
          }
          for (const part of rt.partsOf()) yield* marksOf(part);
        },
        observe: ({ editor, refresh }) => {
          const rt = getCommentsEditorRuntime(editor);
          const again = () => refresh([]);
          const unsubActive = rt.subscribeActive(again);
          const unsubSnap = rt.subscribeSnapshot(again);
          return () => {
            unsubActive();
            unsubSnap();
          };
        },
      }),
    ],
  });
