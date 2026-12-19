export const abortReason = (
  signal: AbortSignal,
  abortError: () => unknown = () => new DOMException('Aborted', 'AbortError')
): unknown => ('reason' in signal ? signal.reason : abortError());

export const throwIfDocxAborted = (
  signal: AbortSignal | undefined,
  abortError: () => unknown = () => new DOMException('Aborted', 'AbortError')
) => {
  if (!signal?.aborted) return;

  throw abortReason(signal, abortError);
};
