import { createContext, useContext, useSyncExternalStore } from 'react';

const subscribeToNothing = () => () => {};

/** @internal */
export type PliteHydrationState = Readonly<{
  hydrated: boolean;
  imperativeTextFlow: boolean;
}>;

const DEFAULT_HYDRATION_STATE: PliteHydrationState = {
  hydrated: false,
  imperativeTextFlow: true,
};

/** @internal */
export const PliteHydrationContext = createContext<PliteHydrationState>(
  DEFAULT_HYDRATION_STATE
);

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
export const useRootHydrated = () => useContext(PliteHydrationContext).hydrated;

/** @internal */
export const useImperativeTextFlow = () =>
  useContext(PliteHydrationContext).imperativeTextFlow;
