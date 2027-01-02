import { cloneJsonValue } from './admission';
import {
  answerWith,
  type CommentCommand,
  type CommentPrincipal,
  type CommentRow,
  type CommentStore,
  createCommentLog,
  createWaker,
  hashOf,
  isCommentCommand,
  nothingOf,
  receiptOf,
} from './store';

/** What a store in memory begins with. */
export type MemoryCommentsOptions = Readonly<{
  /** The last edit that the room of the document has. An anchor that claims to be about a later one is refused. */
  order?: () => number;
  rows?: readonly CommentRow[];
  scope?: string;
}>;

/** Internal factory allowing a custom command digest (avoids pulling edge-crypto into the default single-editor plugin bundle). */
export function createMemoryFeed(
  { order, rows, scope = 'document' }: MemoryCommentsOptions,
  digest: (command: CommentCommand) => string
) {
  const feed = createWaker();
  const log = createCommentLog(scope, rows);
  return (
    principal?: CommentPrincipal,
    canRead: () => boolean = () => true
  ): CommentStore => {
    const { clear, wake, watch } = createWaker();
    const detach = feed.watch(wake);
    /** Who writes here. Without a user it is whoever did last. */
    let writer = principal?.actor ?? '';
    let isClosed = false;
    const isHidden = () => isClosed || !canRead();
    return {
      close() {
        isClosed = true;
        detach();
        clear();
      },
      pull: (after, signal) =>
        answerWith(signal, () =>
          isHidden() ? nothingOf(scope) : log.delta(after, [writer])
        ),
      result: (mutationId, signal) =>
        answerWith(signal, () => {
          const known = isHidden() ? undefined : log.receipts.get(mutationId);
          return known ?? receiptOf(mutationId)('unavailable');
        }),
      submit: (given, signal, holes) =>
        answerWith(undefined, () => {
          const { mutationId } = given;
          const end = receiptOf(mutationId);
          if (!isCommentCommand(given)) return end('rejected');
          const command = cloneJsonValue(given);
          const hash = digest(command);
          if (isClosed || signal?.aborted) return end('aborted');
          if (isHidden()) return end('unavailable');
          const known = log.receipts.get(mutationId);
          if (known) return known.hash === hash ? known : end('conflict');
          const { actor, thread, userId } = command;
          const seq = log.order + 1;
          const isTaken = log.take(
            command,
            principal ?? {
              actor,
              canSpeakFor: () => true,
              canWrite: true,
              isModerator: true,
              scope,
              userId,
            },
            { createdAt: Date.now(), seq },
            holes,
            order?.()
          );
          if (!isTaken) return end('rejected');
          log.order = seq;
          writer = actor;
          const receipt = { ...end('committed'), hash, seq, thread };
          log.receipts.set(mutationId, receipt);
          feed.wake();
          return receipt;
        }),
      watch,
    };
  };
}

/**
 * Comments of one document in memory, as a server would keep them. Call the result for each user. Without a user the store
 * is for a page that trusts whoever writes there.
 */
export const memoryFeed = (options: MemoryCommentsOptions = {}) =>
  createMemoryFeed(options, hashOf);

/** Comments in memory, for one page. They go with it, unless the app saves `commentsGetThreads` and `commentsAnchors`. */
export const memoryComments = (options?: MemoryCommentsOptions): CommentStore =>
  memoryFeed(options)();
