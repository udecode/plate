import {
  BaseDetailsPlugin,
  BaseDetailsSummaryPlugin,
} from '../../../features/details';
import { toReactPlugin } from '../../react';

export { BaseDetailsPlugin, BaseDetailsSummaryPlugin };
/** React plugin for collapsible details disclosure blocks. */
export const DetailsPlugin = toReactPlugin(BaseDetailsPlugin);
/** React plugin for summary headings inside details blocks. */
export const DetailsSummaryPlugin = toReactPlugin(BaseDetailsSummaryPlugin);
