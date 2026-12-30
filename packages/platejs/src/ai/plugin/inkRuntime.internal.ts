import {
  getInkImageRenderer as getEditorInkImageRenderer,
  type InkImageRenderer,
} from '../../ink/inkImageRendererPort.internal';

export { getEditorInkImageRenderer, type InkImageRenderer };

const inkImageRenderers = new WeakMap<object, InkImageRenderer>();

/** Associates an ink passage image renderer with an editor-agent options object. */
export const bindInkImageRenderer = (
  optionsKey: object,
  renderer: InkImageRenderer
): void => {
  inkImageRenderers.set(optionsKey, renderer);
};

export const getInkImageRenderer = (
  optionsKey: object
): InkImageRenderer | undefined => inkImageRenderers.get(optionsKey);
