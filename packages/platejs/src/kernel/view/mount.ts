import { View } from '../engine/view';
import type { Mount } from './types';

/** Draws a document into an element and keeps it up to date. A view that was in the element makes room for it. */
export const mount: Mount = (session, host, hooks, options) =>
  new View(session, host, hooks, options);
