import type { Editor } from '../core';
import type { InkPassage } from './types';

/** Options for rendering ink passage images. */
export type InkImagesOptions = Readonly<{
  maxSide: number;
  priorMarkIds?: readonly string[];
}>;

/**
 * Two PNG data URLs for one passage (`inkAlone` and `inkOnText`), each mark's
 * bounding box in picture pixels (`[left, top, right, bottom]`), and each
 * inline void's visible text keyed by its character offset in the saved copy.
 */
export type InkPassageImages = Readonly<{
  boxes: Readonly<
    Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    >
  >;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

export type InkImageRenderer = (
  passages: readonly InkPassage[],
  options: InkImagesOptions
) => Promise<ReadonlyArray<InkPassageImages | null>>;

const inkImageRenderers = new WeakMap<Editor, InkImageRenderer>();

export const registerInkImageRenderer = (
  editor: Editor,
  renderer: InkImageRenderer
): (() => void) => {
  inkImageRenderers.set(editor, renderer);
  return () => {
    if (inkImageRenderers.get(editor) === renderer) {
      inkImageRenderers.delete(editor);
    }
  };
};

export const getInkImageRenderer = (
  editor: Editor
): InkImageRenderer | undefined => inkImageRenderers.get(editor);
