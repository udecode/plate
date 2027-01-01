import {
  contributionFacet,
  decorationFacet,
  type DecorationEntry,
  definePlugin,
  domLeafSpecFacet,
  draw,
  type Editor,
  ends,
  lifecycleFacet,
  markSchema,
  pluginStoreFacet,
  provide,
  recordSetSchema,
  runsIn,
  span,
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
import { findMarkedSpanForComment } from './runtime-helpers';
import type { CommentsPluginOptions, CommentsPluginViewState } from './types';

type DecorationItem =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

export {
  addCommentOnEditor,
  getCommentsEditorRuntime,
  removeCommentOnEditor,
  resolveCommentOnEditor,
};

const commentIdsOf = (value: unknown): readonly string[] => {
  if (typeof value === 'string' && value.length > 0) return [value];
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is string => typeof item === 'string' && item.length > 0
    );
  }
  return [];
};

const readCommentDecorateProps = (
  options: CommentsPluginOptions | undefined
): Readonly<{
  attrs?: Readonly<Record<string, string>>;
  className?: string;
  style?: Readonly<Record<string, string | number | undefined>>;
}> => {
  const raw = options?.decorate?.attributes;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Readonly<Record<string, unknown>>;
  const className =
    typeof record.className === 'string' && record.className.length > 0
      ? record.className
      : typeof record.class === 'string' && record.class.length > 0
        ? record.class
        : undefined;
  const style =
    typeof record.style === 'object' &&
    record.style !== null &&
    !Array.isArray(record.style)
      ? (record.style as Readonly<Record<string, string | number | undefined>>)
      : undefined;
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(record)) {
    if (k === 'className' || k === 'class' || k === 'style') continue;
    if (typeof v === 'string') {
      attrs ??= {};
      attrs[k] = v;
    }
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
  };
};

const drawCommentSpan = (
  options: CommentsPluginOptions | undefined,
  attrs: Readonly<Record<string, string>>
) => {
  const extra = readCommentDecorateProps(options);
  return draw({
    tag: 'span',
    ...(extra.className ? { className: extra.className } : {}),
    ...(extra.style ? { style: extra.style } : {}),
    attrs: {
      ...extra.attrs,
      ...attrs,
    },
    children: [0],
  });
};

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
          const ids = commentIdsOf(value);
          if (ids.length === 0) return null;
          return drawCommentSpan(options, {
            'data-comment': 'true',
            'data-comment-id': ids[0],
            'data-comment-ids': ids.join(' '),
          });
        },
      }),
      provide(decorationFacet, {
        pluginKey: COMMENT_MARK,
        decorate: ({ editor, state }) => {
          const rt = getCommentsEditorRuntime(editor);
          const liveOptions =
            editor.plugins.options.get(COMMENT_MARK) ?? options;
          const decorations: DecorationItem[] = [];
          const active = new Set(rt.activeIds());
          for (const thread of rt.getThreads()) {
            const isActive = active.has(thread.id);
            if (thread.resolution !== null && !isActive) continue;
            const att = rt.attachment(thread.id);
            if (att?.type !== 'range' || att.status !== 'attached') continue;
            const hasMark =
              findMarkedSpanForComment(editor, thread.id) !== null;
            if (hasMark) {
              const { from, to, root } = ends(att.range);
              for (const run of runsIn(state.doc, span(from, to, root))) {
                if (run.to <= run.from) continue;
                const ids = commentIdsOf(run.marks[COMMENT_MARK]);
                if (!ids.includes(thread.id)) {
                  decorations.push({
                    kind: 'mark',
                    range: span(run.from, run.to, root),
                    spec: drawCommentSpan(liveOptions, {
                      'data-comment': 'true',
                      'data-comment-id': thread.id,
                      'data-comment-ids': thread.id,
                      ...(isActive ? { 'data-comment-active': 'true' } : {}),
                    }),
                  });
                }
              }
              if (!isActive) continue;
              decorations.push({
                kind: 'mark',
                range: att.range,
                spec: drawCommentSpan(liveOptions, {
                  'data-comment-active': 'true',
                }),
              });
            } else {
              decorations.push({
                kind: 'mark',
                range: att.range,
                spec: drawCommentSpan(liveOptions, {
                  'data-comment': 'true',
                  'data-comment-id': thread.id,
                  'data-comment-ids': thread.id,
                  ...(isActive ? { 'data-comment-active': 'true' } : {}),
                }),
              });
            }
          }
          const pending = rt.pendingRange();
          if (pending) {
            decorations.push({
              kind: 'mark',
              range: pending,
              spec: drawCommentSpan(liveOptions, {
                'data-comment-pending': 'true',
              }),
            });
          }
          return decorations;
        },
        observe: ({ editor, refresh }) => {
          const rt = getCommentsEditorRuntime(editor);
          const unsubActive = rt.subscribeActive(refresh);
          const unsubSnap = rt.subscribeSnapshot(refresh);
          return () => {
            unsubActive();
            unsubSnap();
          };
        },
      }),
    ],
  });
