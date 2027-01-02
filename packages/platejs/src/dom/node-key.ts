import type { NodeKey } from '../core/types';
import { keyShownBy } from '../kernel/view';

/** The key of the node that an element shows. */
export const nodeKeyOf = (el: Element | null | undefined): NodeKey | null =>
  (el && keyShownBy(el)) ?? null;
