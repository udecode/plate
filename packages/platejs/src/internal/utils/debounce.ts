export type DebouncedFunction<T extends (...args: any[]) => unknown> = ((
  ...args: Parameters<T>
) => void) & {
  cancel: () => void;
};

export const debounce = <T extends (...args: any[]) => unknown>(
  fn: T,
  waitMs: number
): DebouncedFunction<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: Parameters<T> | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    lastArgs = null;
  };

  const debounced = ((...args: Parameters<T>) => {
    lastArgs = args;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      const invokeArgs = lastArgs;

      timer = null;
      lastArgs = null;
      if (invokeArgs) {
        fn(...invokeArgs);
      }
    }, waitMs);
  }) as DebouncedFunction<T>;

  debounced.cancel = cancel;

  return debounced;
};
