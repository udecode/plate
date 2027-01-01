/** What is known for a key, or else what `make` finds, which stays known. */
export function recall<K, V>(
  known: Readonly<{
    get: (key: K) => V | undefined;
    set: (key: K, value: V) => unknown;
  }>,
  key: K,
  make: () => NoInfer<V>
): V {
  const was = known.get(key);
  if (was !== undefined) return was;
  const now = make();
  known.set(key, now);
  return now;
}
