/** Listeners, and a way to call them. */
export interface Signal<A extends readonly unknown[]> {
  readonly tell: (...args: A) => void;
  readonly subscribe: (listener: (...args: A) => void) => () => void;
  readonly clear: () => void;
}
/** Makes a list of listeners. One that stops during a call still hears of it. */
export function createSignal<A extends readonly unknown[] = []>(): Signal<A> {
  const listeners = new Set<(...args: A) => void>();
  return {
    tell: (...args) => {
      for (const listener of [...listeners]) listener(...args);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear: () => listeners.clear(),
  };
}
