import type { DecorationAttributes } from 'platejs';

export const commentDecorationAttributes: DecorationAttributes = {
  className:
    'border-b-2 border-b-amber-700 bg-highlight/15 dark:border-b-amber-400/80 [&_[data-comment-id]]:border-b-amber-800 [&_[data-comment-id]]:bg-highlight/25',
};
