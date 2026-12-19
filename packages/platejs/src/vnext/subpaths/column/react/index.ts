import {
  BaseColumnGroupPlugin,
  BaseColumnItemPlugin,
} from '../../../features/column';
import { toReactPlugin } from '../../react';

export { BaseColumnGroupPlugin, BaseColumnItemPlugin };
export const ColumnGroupPlugin = toReactPlugin(BaseColumnGroupPlugin);
export const ColumnItemPlugin = toReactPlugin(BaseColumnItemPlugin);
