import { lazyRootOf } from '../../core/change/lazy-root';
import { getPlacementGeneration } from '../../core/view-carets';
import type { AnyEditor } from './runtime-editor-api';

export type ModelStamp = Readonly<{ document: unknown; placement: number }>;

/**
 * Identity token for the current document and placement generation without
 * materializing lazy root arrays on hot keydown and selectionchange paths.
 */
export const readModelStamp = (editor: AnyEditor): ModelStamp => {
  const snapshot = editor.read.runtime.snapshot();

  return {
    document: lazyRootOf(snapshot, 'children') ?? snapshot.children,
    placement: getPlacementGeneration(editor),
  };
};
