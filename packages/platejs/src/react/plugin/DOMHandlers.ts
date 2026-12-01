import type React from 'react';

import type { DOMHandlerName } from '../../internal/plugin/domHandlers';
import type {
  AnyBasePluginDefinition,
  HandlerReturnType,
  BasePluginDefinition,
} from '../../lib';
import type { PluginContext } from './PlatePlugin';

export type DOMHandler<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  EV = React.SyntheticEvent,
> = (
  ctx: PluginContext<C> & {
    event: EV;
  }
) => HandlerReturnType;

export type DOMHandlers<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = {
  [K in DOMHandlerName]?: DOMHandler<
    C,
    K extends 'domBeforeInput'
      ? InputEvent
      : `on${Capitalize<K>}` extends keyof React.DOMAttributes<Element>
        ? Parameters<
            NonNullable<React.DOMAttributes<Element>[`on${Capitalize<K>}`]>
          >[0]
        : never
  >;
};
