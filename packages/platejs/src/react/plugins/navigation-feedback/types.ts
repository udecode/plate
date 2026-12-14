import type { DecorationAttributes, NodeKey, Range } from '../../../facade';
import type { ViewElementAttributes } from '../../plugin/PlatePlugin';

export type NavigationFeedbackPluginState = {
  /** Default feedback duration in milliseconds. */
  duration: number;
};

export type NavigationFlashTargetOptions =
  | {
      /** Live element identity in the current mounted view. */
      key: NodeKey;
      range?: never;
      /** Safe whole-element presentation; lifecycle markers remain plugin-owned. */
      attributes?: ViewElementAttributes;
      /** Override the configured duration in milliseconds. */
      duration?: number;
    }
  | {
      /** Non-collapsed inline text range in the current mounted view. */
      range: Range;
      key?: never;
      /** Safe inline decoration presentation; lifecycle markers remain plugin-owned. */
      attributes?: DecorationAttributes;
      /** Override the configured duration in milliseconds. */
      duration?: number;
    };
