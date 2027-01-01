import { View } from '../engine/view';
import { shownBy } from '../engine/view/rows';
import type { Mount } from './types';

/** Draws a document into an element and keeps it up to date. A view that was in the element makes room for it. */
export const mount: Mount = (session, host, hooks, options) =>
  new View(session, host, hooks, options);
/** The key of the node that an element shows. Unlike `closest`, it needs no view. */
export const keyShownBy = (el: Element) => shownBy(el)?.key;
