import { createContext, useContext, useSyncExternalStore } from 'react';

import { PliteViewContext } from '../view-context';

const subscribeToNothing = () => () => {};
const returnTrue = () => true;
const returnFalse = () => false;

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
export const PliteHydrationContext = createContext<PliteHydrationState | null>(
  null
);

/**
 * False on the server and during hydration, then true on the client, so a
 * render that depends on the DOM matches the server HTML first.
 *
 * @internal
 */
export const useHydrated = () =>
  useSyncExternalStore(subscribeToNothing, returnTrue, returnFalse);

const usePliteHydrationState = (): PliteHydrationState => {
  const direct = useContext(PliteHydrationContext);
  const view = useContext(PliteViewContext);

  return direct ?? view?.hydration ?? DEFAULT_HYDRATION_STATE;
};

/** @internal */
export const useRootHydrated = () => usePliteHydrationState().hydrated;

/** @internal */
export const useImperativeTextFlow = () =>
  usePliteHydrationState().imperativeTextFlow;
