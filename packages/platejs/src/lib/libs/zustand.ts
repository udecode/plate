export type StoreApi<TState> = Readonly<{
  getInitialState: () => TState;
  getState: () => TState;
  setState: (
    partial:
      | TState
      | Partial<TState>
      | ((state: TState) => TState | Partial<TState>),
    replace?: boolean
  ) => void;
  subscribe: (
    listener: (state: TState, prevState: TState) => void
  ) => () => void;
}>;

export type ZustandStoreOptions = Readonly<{
  name?: string;
}>;

export type ZustandStoreApi<TState extends object> = Readonly<{
  get: {
    (): TState;
    (key: 'state'): TState;
    <TKey extends keyof TState>(key: TKey): TState[TKey];
  };
  set: {
    (key: 'state', value: TState): void;
    <TKey extends keyof TState>(
      key: TKey,
      value: TState[TKey] | ((previous: TState[TKey]) => TState[TKey])
    ): void;
  };
  store: StoreApi<TState>;
  subscribe: StoreApi<TState>['subscribe'];
}>;

function createVanillaStore<TState>(initialState: TState): StoreApi<TState> {
  let state = initialState;
  const listeners = new Set<(state: TState, prevState: TState) => void>();

  const setState: StoreApi<TState>['setState'] = (partial, replace) => {
    const nextState =
      typeof partial === 'function'
        ? (partial as (current: TState) => TState | Partial<TState>)(state)
        : partial;

    if (!Object.is(nextState, state)) {
      const previousState = state;

      state =
        (replace ?? (typeof nextState !== 'object' || nextState === null))
          ? (nextState as TState)
          : Object.assign({}, state, nextState);
      listeners.forEach((listener) => {
        listener(state, previousState);
      });
    }
  };

  const getState = () => state;
  const getInitialState = () => initialState;
  const subscribe: StoreApi<TState>['subscribe'] = (listener) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  return { getInitialState, getState, setState, subscribe };
}

export function createZustandStore<TState extends object>(
  initialState: TState,
  _options: ZustandStoreOptions = {}
): ZustandStoreApi<TState> {
  const store = createVanillaStore(initialState);

  function get(): TState;
  function get(key: 'state'): TState;
  function get<TKey extends keyof TState>(key: TKey): TState[TKey];
  function get(key?: keyof TState | 'state') {
    return key === undefined || key === 'state'
      ? store.getState()
      : store.getState()[key];
  }

  function set(key: 'state', value: TState): void;
  function set<TKey extends keyof TState>(
    key: TKey,
    value: TState[TKey] | ((previous: TState[TKey]) => TState[TKey])
  ): void;
  function set(
    key: keyof TState | 'state',
    value: TState | TState[keyof TState] | ((previous: unknown) => unknown)
  ) {
    if (key === 'state') {
      store.setState(value as TState, true);
      return;
    }

    const previous = store.getState()[key];
    const nextValue =
      typeof value === 'function' && typeof previous !== 'function'
        ? (value as (previous: unknown) => unknown)(previous)
        : value;

    if (Object.is(previous, nextValue)) return;

    store.setState({ [key]: nextValue } as Partial<TState>);
  }

  return {
    get,
    set,
    store,
    subscribe: store.subscribe,
  };
}
