import type { Editor } from '../core';
import type {
  InkPassage,
  InkPassageSvg,
  InkPassageSvgBlockLayout,
} from './types';

/** Options for rendering ink passage images. */
export type InkImagesOptions = Readonly<{
  maxSide: number;
  priorMarkIds?: readonly string[];
}>;

type InkImageRenderer = (
  passages: readonly InkPassage[],
  options: InkImagesOptions
) => Promise<ReadonlyArray<InkPassageSvg | null>>;

/** Lets one module give an editor what another one uses, when it is there. */
export const createInkPort = <T>() => {
  const known = new WeakMap<Editor, T>();
  return {
    get: (editor: Editor) => known.get(editor),
    register: (editor: Editor, value: T) => {
      known.set(editor, value);
      return () => {
        if (known.get(editor) === value) known.delete(editor);
      };
    },
  };
};
export const { get: getInkImageRenderer, register: registerInkImageRenderer } =
  /*#__PURE__*/
  createInkPort<InkImageRenderer>();
export const { get: getInkLayout, register: registerInkLayout } =
  /*#__PURE__*/
  createInkPort<(blockId: string) => InkPassageSvgBlockLayout | undefined>();
