import {
  BaseColumnGroupPlugin,
  BaseColumnItemPlugin,
} from '../../../features/column';
import { toReactPlugin } from '../../react';

export { BaseColumnGroupPlugin, BaseColumnItemPlugin };
/** React plugin for individual column items inside a column group. */
export const ColumnItemPlugin = toReactPlugin(BaseColumnItemPlugin);
/** React plugin for multi-column layout groups. */
export const ColumnGroupPlugin = toReactPlugin(BaseColumnGroupPlugin, {
  dependencies: [ColumnItemPlugin],
});
