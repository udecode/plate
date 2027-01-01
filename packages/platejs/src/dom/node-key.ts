import type { NodeKey } from '../core/types';
import { keyShownBy } from '../kernel/view';

/** The key of the node that an element shows. A page that no view drew has it in an attribute. */
export const nodeKeyOf = (el: Element | null | undefined): NodeKey | null =>
  (el &&
    (keyShownBy(el) ??
      (el.getAttribute('data-editor-node-key') as NodeKey | null))) ??
  null;
