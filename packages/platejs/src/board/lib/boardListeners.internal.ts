export const createBoardListeners = <Key>() => {
  const listeners = new Map<Key, Set<() => void>>();
  const notify = (key: Key) => {
    const group = listeners.get(key);
    if (group) for (const listener of group) listener();
  };

  return {
    notify,
    notifyMany: (keys: Iterable<Key> = listeners.keys()) => {
      for (const key of keys) notify(key);
    },
    subscribe: (key: Key, listener: () => void) => {
      const group = listeners.get(key) ?? new Set<() => void>();

      group.add(listener);
      listeners.set(key, group);

      return () => {
        group.delete(listener);
        if (!group.size) listeners.delete(key);
      };
    },
  };
};
