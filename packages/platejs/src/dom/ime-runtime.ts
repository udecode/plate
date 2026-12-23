import type { Point } from '../core';

export { isComposingKeyEvent } from './composing-key';

/** Tag forbidding adjacent text-leaf merges into/out of an actively composing node (GAP-02). */
export const DEFER_COMPOSITION_MERGE_TAG = 'defer-composition-merge';

/** Active IME composition lease state tracked across beforeinput and composition events. */
export interface CompositionLeaseState {
  active: boolean;
  blockIndex: number;
  bufferedData: string;
  committedData: string;
  lastEndAt: number;
  startPoint: Point | null;
}
