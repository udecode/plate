export { isComposingKeyEvent } from './composing-key';

/** Tag forbidding adjacent text-leaf merges into/out of an actively composing node. */
export const DEFER_COMPOSITION_MERGE_TAG = 'defer-composition-merge';
