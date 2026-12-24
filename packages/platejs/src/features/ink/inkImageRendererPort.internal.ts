import type { PortToken } from '../../core';
import type { InkPassage } from './index';

type InkPassageRenderedImage = Readonly<{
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
  options: Readonly<{ maxSide: number; priorMarkIds?: readonly string[] }>
) => Promise<ReadonlyArray<InkPassageRenderedImage | null>>;

export const INK_IMAGE_RENDERER_PORT: PortToken<InkImageRenderer> =
  /*#__PURE__*/
  Object.freeze({
    description: 'ink.imageRenderer',
    id:
      /*#__PURE__*/
      Symbol.for('platejs.port.ink.imageRenderer'),
  });
