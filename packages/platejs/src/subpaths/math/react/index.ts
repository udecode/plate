import {
  BaseEquationPlugin,
  BaseInlineEquationPlugin,
} from '../../../features/math';
import { toReactPlugin } from '../../react';

/** React plugin for block-level math equation elements. */
export const EquationPlugin = toReactPlugin(BaseEquationPlugin);
/** React plugin for inline math equation elements. */
export const InlineEquationPlugin = toReactPlugin(BaseInlineEquationPlugin);
