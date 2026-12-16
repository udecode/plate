import {
  BaseEquationPlugin,
  BaseInlineEquationPlugin,
} from '../../../features/math';
import { toReactPlugin } from '../../react';

export const EquationPlugin = toReactPlugin(BaseEquationPlugin);
export const InlineEquationPlugin = toReactPlugin(BaseInlineEquationPlugin);
