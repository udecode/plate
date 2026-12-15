import type { InkPassage } from '../../features/ink';
import type { EditorInkPassageImage } from './editorAgentTypes.internal';

export type InkImageRenderer = (
  passages: readonly InkPassage[],
  options: Readonly<{ maxSide: number; priorMarkIds?: readonly string[] }>
) => Promise<ReadonlyArray<EditorInkPassageImage | null>>;

const inkImageRenderers = new WeakMap<object, InkImageRenderer>();

export const bindInkImageRenderer = (
  optionsKey: object,
  renderer: InkImageRenderer
): void => {
  inkImageRenderers.set(optionsKey, renderer);
};

export const getInkImageRenderer = (
  optionsKey: object
): InkImageRenderer | undefined => inkImageRenderers.get(optionsKey);
