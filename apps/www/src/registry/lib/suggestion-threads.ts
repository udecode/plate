import { CommentsPlugin } from 'platejs/comments/react';
import type { Editor } from 'platejs/react';

// A decision closes each conversation whose suggestion it settled. Resolving
// keeps the messages, and a failed resolve must not undo the decision.
export const watchSuggestionThreads = (editor: Editor) => {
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
          .then(() => comments.api.resolve(id, { history: 'skip' }))
          .catch(() => undefined);
      }
    }
  };
};
