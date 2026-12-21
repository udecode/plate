import type { PlateViewStage } from '../../../react/plate-view-shared';
import { attachViewInteractions } from '../../roots/react/view-interactions';
import { externalTextHost } from './external-text-host';

/** Enable foreign text surfaces in registry components. */
export function externalText(): PlateViewStage {
  return {
    view: {
      externalTextHost: externalTextHost as unknown as NonNullable<
        Extract<
          PlateViewStage,
          { readonly view: unknown }
        >['view']['externalTextHost']
      >,
      interactions: attachViewInteractions,
    },
  };
}
