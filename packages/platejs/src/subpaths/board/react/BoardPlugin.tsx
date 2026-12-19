import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardStrokePlugin,
  BaseBoardTextPlugin,
} from '../../../features/board';
import { toReactPlugin } from './boardCompat.internal';

export { BaseBoardPlugin };

/** React plugin for interactive whiteboard canvas blocks. */
export const BoardPlugin = toReactPlugin(BaseBoardPlugin);

/** React plugin for sticky note shapes on a board. */
export const BoardNotePlugin = toReactPlugin(BaseBoardNotePlugin);

/** React plugin for geometric shapes on a board. */
export const BoardGeoPlugin = toReactPlugin(BaseBoardGeoPlugin);

/** React plugin for connector arrows on a board. */
export const BoardArrowPlugin = toReactPlugin(BaseBoardArrowPlugin);

/** React plugin for grouping frame containers on a board. */
export const BoardFramePlugin = toReactPlugin(BaseBoardFramePlugin);

/** React plugin for freehand ink strokes on a board. */
export const BoardStrokePlugin = toReactPlugin(BaseBoardStrokePlugin);

/**
 * Free text on a board, growing with its content while `autoSize` is true
 * until resized.
 */
export const BoardTextPlugin = toReactPlugin(BaseBoardTextPlugin);

/**
 * A picture on a board, holding at most one image element or upload draft. The
 * board keeps it selected as an object, since it holds no text a caret can
 * enter.
 */
export const BoardImagePlugin = toReactPlugin(BaseBoardImagePlugin);
