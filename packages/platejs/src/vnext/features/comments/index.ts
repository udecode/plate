import { definePlugin, isTextNode, type Path } from '../../core';

export interface CommentThread {
  readonly authorId: string;
  readonly body: string;
  readonly createdAt: number;
  readonly id: string;
  readonly resolved: boolean;
}

/**
 * Comments plugin storing threads in DocumentSession.records['comments']
 * and attaching Lane 2 DOM semantic attribute spans (`comment_<id>` -> `[data-comment-id]`).
 */
export const CommentsPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    return {
      getThread: (id: string) =>
        ed.read.record('comments', id) as CommentThread | undefined,
      listThreads: (): CommentThread[] => {
        const col = ed.read.records().comments ?? {};
        return Object.values(col) as CommentThread[];
      },
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      addComment: (leafPath: Path, id: string, body: string) => {
        ed.tx(
          (tx) => {
            tx.setLeafMarks(leafPath, {
              comment: true,
              [`comment_${id}`]: true,
            });
            tx.setRecord('comments', id, {
              authorId: ed.userId ?? 'anon',
              body,
              createdAt: Date.now(),
              id,
              resolved: false,
            } satisfies CommentThread);
          },
          { merge: false, origin: 'comments:add' }
        );
      },
      removeComment: (leafPath: Path, id: string) => {
        ed.tx(
          (tx) => {
            const leaf = ed.read.node(leafPath);
            const targetKey = `comment_${id}`;
            const hasOtherComments =
              leaf &&
              isTextNode(leaf) &&
              Object.keys(leaf).some(
                (k) =>
                  k.startsWith('comment_') &&
                  k !== targetKey &&
                  leaf[k] !== undefined
              );
            tx.setLeafMarks(leafPath, {
              ...(hasOtherComments ? {} : { comment: undefined }),
              [targetKey]: undefined,
            });
            tx.deleteRecord('comments', id);
          },
          { merge: false, origin: 'comments:remove' }
        );
      },
      resolveComment: (id: string) => {
        const existing = ed.read.record('comments', id) as
          | CommentThread
          | undefined;
        if (!existing) return;
        ed.tx(
          (tx) => {
            tx.setRecord('comments', id, { ...existing, resolved: true });
          },
          { merge: false, origin: 'comments:resolve' }
        );
      },
    };
  },
  key: 'comments',
});
