import type React from 'react';

import {
  DOM_HANDLER_PROP_SET,
  DOM_HANDLERS,
  type DOMHandlerProp,
} from '../../internal/plugin/domHandlers';

const _assertReactDOMHandlers: ReadonlyArray<
  keyof React.DOMAttributes<Element> | 'onDOMBeforeInput'
> = DOM_HANDLERS;
void _assertReactDOMHandlers;

export { DOM_HANDLER_PROP_SET, DOM_HANDLERS, type DOMHandlerProp };
