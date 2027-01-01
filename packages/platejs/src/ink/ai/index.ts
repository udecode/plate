import {
  agentToolFacet,
  definePlugin,
  lifecycleFacet,
  provide,
} from '../../core';
import { InkPlugin } from '../index';
import {
  getInkLayout,
  registerInkImageRenderer,
} from '../inkImageRendererPort.internal';
import { inkImages } from './inkPassages.internal';
import { inkTools } from './inkTools.internal';

export type { InkImagesOptions } from '../inkImageRendererPort.internal';
export { inkImages, inkPassages } from './inkPassages.internal';

/** Lets agents read ink with the text under it, and say what they dealt with. */
export const InkAIPlugin = definePlugin({
  build: () => [
    ...inkTools.map((tool) => provide(agentToolFacet, tool)),
    provide(lifecycleFacet, {
      key: 'ink-ai',
      mount: ({ editor }) =>
        registerInkImageRenderer(editor, async (passages, options) =>
          // Without a page there are no pictures, and the agent gets SVG.
          getInkLayout(editor) ? inkImages(editor, passages, options) : []
        ),
    }),
  ],
  key: 'ink-ai',
  requires: [InkPlugin],
});
