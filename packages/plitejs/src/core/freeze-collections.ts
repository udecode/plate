const createImmutableCollectionMutation = (message: string) => () => {
  throw new Error(message);
};

const DEFAULT_IMMUTABLE_MESSAGE = 'Compiled editor schemas are immutable.';

export const freezeMap = <TKey, TValue>(
  source: ReadonlyMap<TKey, TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<TKey, TValue> => {
  const immutableMutation = createImmutableCollectionMutation(message);
  const map = new Map(source);
  const immutable: Map<TKey, TValue> = new Proxy(map, {
    get(target, property) {
      if (property === 'clear' || property === 'delete' || property === 'set') {
        return immutableMutation;
      }
      if (property === 'forEach') {
        return (
          callback: (value: TValue, key: TKey, map: Map<TKey, TValue>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value, key) => {
            callback.call(thisArg, value, key, immutable);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return Object.freeze(immutable);
};

export const freezeSet = <TValue>(
  source: Iterable<TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlySet<TValue> => {
  const immutableMutation = createImmutableCollectionMutation(message);
  const set = new Set(source);
  const immutable: Set<TValue> = new Proxy(set, {
    get(target, property) {
      if (property === 'add' || property === 'clear' || property === 'delete') {
        return immutableMutation;
      }
      if (property === 'forEach') {
        return (
          callback: (value: TValue, key: TValue, set: Set<TValue>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value) => {
            callback.call(thisArg, value, value, immutable);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return Object.freeze(immutable);
};

export const freezeSetMap = (
  source: ReadonlyMap<string, Iterable<string>>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<string, ReadonlySet<string>> =>
  freezeMap(
    new Map(
      [...source]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, values]) => [
          key,
          freezeSet(
            [...values].sort((left, right) => left.localeCompare(right)),
            message
          ),
        ])
    ),
    message
  );
