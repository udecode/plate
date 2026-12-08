/**
 * Yields one portable macrotask turn across Node, Bun, Cloudflare Workers, and
 * browsers without incurring Node's 1 ms `setTimeout(0)` minimum clamp.
 */
const yieldMacrotask = (): Promise<void> => {
  if (typeof setImmediate === 'function') {
    return new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const channel = new MessageChannel();

      channel.port1.addEventListener(
        'message',
        () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        },
        { once: true }
      );
      channel.port1.start?.();
      channel.port2.postMessage(undefined);
    });
  }

  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

/**
 * Flushes microtasks and portable macrotask turns (such as `crypto.subtle.digest`)
 * until `isBusy()` reports idle or `maxRounds` is reached.
 */
export const flushAsyncTurns = async (
  isBusy: () => boolean = () => false,
  maxRounds = 64
): Promise<void> => {
  for (let round = 0; round < maxRounds; round += 1) {
    await Promise.resolve();
    await yieldMacrotask();
    await Promise.resolve();
    if (!isBusy()) return;
  }
};
