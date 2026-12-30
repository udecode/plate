import type { Editor, Transaction } from '../core';
import type {
  InkCopy,
  InkDigitizedMeta,
  InkMark,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkRoundRecord,
} from './index';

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

export interface InkAgentRuntime {
  readonly copy: (editor: Editor, id: string) => InkCopy | undefined;
  readonly digitized: (
    editor: Editor,
    markId: string
  ) => boolean | InkDigitizedMeta | undefined;
  readonly mark: (editor: Editor, id: string) => InkMark | undefined;
  readonly marks: (editor: Editor) => readonly InkMark[];
  readonly passages: (
    editor: Editor,
    markIds: readonly string[]
  ) => readonly InkPassage[];
  readonly renderPassageSvg: (
    editor: Editor,
    passage: InkPassage,
    options?: InkPassageSvgOptions
  ) => InkPassageSvg | null;
  readonly round: (editor: Editor, id: string) => InkRoundRecord | undefined;
  readonly setDigitized: (
    tx: Transaction,
    markIds: readonly string[],
    value: boolean | InkDigitizedMeta
  ) => void;
  readonly shownMarks: (editor: Editor) => readonly InkMark[];
}
