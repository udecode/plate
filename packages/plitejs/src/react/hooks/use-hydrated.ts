import { createContext, useContext, useSyncExternalStore } from 'react';

const subscribeToNothing = () => () => {};

/** @internal */
export const HydratedContext = createContext<boolean | null>(null);

/**
 * False on the server and during hydration, then true on the client, so a
 * render that depends on the DOM matches the server HTML first.
 *
 * @internal
 */
export const useHydrated = () =>
  useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );

/** @internal */
export const useRootHydrated = () => {
  const fromContext = useContext(HydratedContext);

  return fromContext ?? false;
};
