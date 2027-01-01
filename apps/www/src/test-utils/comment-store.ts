import {
  type CommentCommand,
  type CommentStore,
  memoryComments,
} from 'platejs/comments';

/**
 * Comments in memory that ask about each command first. The answer can take its time, and a code in it is a refusal. With the
 * code `aborted` nobody waits for the answer anymore.
 */
export const commentsThatAsk = (
  ask: (
    command: CommentCommand,
    signal?: AbortSignal
  ) => Promise<string | void> | string | void
): CommentStore => {
  const memory = memoryComments();

  return {
    ...memory,
    async submit(command, signal, holes) {
      const code = await ask(command, signal);

      if (code === 'aborted') {
        return { mutationId: command.mutationId, status: code };
      }

      return code
        ? { code, mutationId: command.mutationId, status: 'rejected' }
        : memory.submit(command, signal, holes);
    },
  };
};
