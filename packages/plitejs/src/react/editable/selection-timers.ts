export type RuntimeSelectionChangeHandler = (() => void) & {
  cancel: () => void;
  flush: () => void;
};

/**
 * Throttle a zero-argument callback with leading and trailing execution,
 * matching the selection-import scheduler's re-entry, flush, and cancel
 * semantics without pulling lodash into plitejs.
 */
export const createThrottledAction = (
  fn: () => void,
  waitMs: number
): RuntimeSelectionChangeHandler => {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let lastCallTime: number | undefined;
  let lastInvokeTime = 0;
  let pending = false;

  const invoke = (time: number) => {
    pending = false;
    lastInvokeTime = time;
    fn();
  };

  const shouldInvoke = (time: number) => {
    if (lastCallTime === undefined) return true;

    const timeSinceLastCall = time - lastCallTime;
    const timeSinceLastInvoke = time - lastInvokeTime;

    return (
      timeSinceLastCall >= waitMs ||
      timeSinceLastCall < 0 ||
      timeSinceLastInvoke >= waitMs
    );
  };

  const remainingWait = (time: number) => {
    const timeSinceLastCall = time - (lastCallTime ?? time);
    const timeSinceLastInvoke = time - lastInvokeTime;
    const timeWaiting = waitMs - timeSinceLastCall;

    return Math.max(0, Math.min(timeWaiting, waitMs - timeSinceLastInvoke));
  };

  const trailingEdge = (time: number) => {
    timerId = undefined;

    if (pending) {
      invoke(time);
    }
  };

  const timerExpired = () => {
    const time = Date.now();

    if (shouldInvoke(time)) {
      trailingEdge(time);
      return;
    }

    timerId = globalThis.setTimeout(timerExpired, remainingWait(time));
  };

  const leadingEdge = (time: number) => {
    lastInvokeTime = time;
    timerId = globalThis.setTimeout(timerExpired, waitMs);
    invoke(time);
  };

  const throttled = (() => {
    const time = Date.now();
    const invoking = shouldInvoke(time);

    lastCallTime = time;
    pending = true;

    if (invoking) {
      if (timerId === undefined) {
        leadingEdge(time);
        return;
      }

      globalThis.clearTimeout(timerId);
      timerId = globalThis.setTimeout(timerExpired, waitMs);
      invoke(time);
      return;
    }

    if (timerId === undefined) {
      timerId = globalThis.setTimeout(timerExpired, waitMs);
    }
  }) as RuntimeSelectionChangeHandler;

  throttled.cancel = () => {
    if (timerId !== undefined) {
      globalThis.clearTimeout(timerId);
    }
    lastInvokeTime = 0;
    lastCallTime = undefined;
    pending = false;
    timerId = undefined;
  };

  throttled.flush = () => {
    if (timerId === undefined) return;

    globalThis.clearTimeout(timerId);
    trailingEdge(Date.now());
  };

  return throttled;
};

/**
 * Debounce a zero-argument callback on the trailing edge with cancel and flush.
 */
export const createDebouncedAction = (
  fn: () => void,
  waitMs: number
): RuntimeSelectionChangeHandler => {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let lastCallTime: number | undefined;
  let pending = false;

  const invoke = () => {
    pending = false;
    fn();
  };

  const timerExpired = () => {
    const time = Date.now();
    const timeSinceLastCall =
      lastCallTime === undefined ? waitMs : time - lastCallTime;

    if (timeSinceLastCall >= waitMs || timeSinceLastCall < 0) {
      timerId = undefined;

      if (pending) {
        invoke();
      }
      return;
    }

    timerId = globalThis.setTimeout(timerExpired, waitMs - timeSinceLastCall);
  };

  const debounced = (() => {
    lastCallTime = Date.now();
    pending = true;

    if (timerId === undefined) {
      timerId = globalThis.setTimeout(timerExpired, waitMs);
    }
  }) as RuntimeSelectionChangeHandler;

  debounced.cancel = () => {
    if (timerId !== undefined) {
      globalThis.clearTimeout(timerId);
    }
    lastCallTime = undefined;
    pending = false;
    timerId = undefined;
  };

  debounced.flush = () => {
    if (timerId === undefined) return;

    globalThis.clearTimeout(timerId);
    timerId = undefined;

    if (pending) {
      invoke();
    }
  };

  return debounced;
};
