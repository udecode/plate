/** The mark that earlier versions put on text with a comment. The value names the thread. */
export const COMMENT_MARK = 'comment';
/** The records next to the document that earlier versions kept threads, messages and places in. */
export const COMMENT_RECORDS = {
  anchors: 'comment-anchors',
  authored: 'authored-threads',
  messages: 'comment-messages',
  threads: 'comment-threads',
} as const;
