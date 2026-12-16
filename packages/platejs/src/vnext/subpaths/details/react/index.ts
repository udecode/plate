import {
  BaseDetailsPlugin,
  BaseDetailsSummaryPlugin,
} from '../../../features/details';
import { toReactPlugin } from '../../react';

export const DetailsPlugin = toReactPlugin(BaseDetailsPlugin);
export const DetailsSummaryPlugin = toReactPlugin(BaseDetailsSummaryPlugin);
