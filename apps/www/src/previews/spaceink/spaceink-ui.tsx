'use client';

import * as React from 'react';

import type * as M from './spaceink-model';

export const SpaceInkContext = React.createContext({
  cards: [] as readonly M.SpaceInkProgramCard[],
  clean: false,
  freshId: null as string | null,
  marginPx: 0,
  pockets: [] as readonly M.SpaceInkPocketElementNode[],
  setClean: (_clean: boolean) => {},
});

export const MINI_ICON =
  'inline-flex size-5 items-center justify-center rounded-full hover:bg-muted [&>svg]:size-3';

/** A button that is a mini icon unless given its own `className`. */
export const Btn = (props: React.ComponentProps<'button'>) => (
  <button className={MINI_ICON} type="button" {...props} />
);
