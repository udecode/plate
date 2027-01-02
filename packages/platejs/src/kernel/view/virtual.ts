import { VirtualViewport } from '../engine/view/virtual';
import type { ViewportPolicy, VirtualRows } from './types';

/** Keeps only the rows near the viewport on the page. */
export const virtual =
  (policy: ViewportPolicy = {}): VirtualRows =>
  (host, root) =>
    new VirtualViewport(host, root, policy);
