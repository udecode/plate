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
import { nodeViews } from '../../../react/node-views-feature';
import { withReactExtensions } from '../../../react/react-facets';
import { provideViewFeature } from '../../../react/view-features';

export { BaseBoardPlugin };

/* oxlint-disable plate/no-second-name -- v54 compatibility React plugin aliases kept under v54 scope freeze; expires 2027-02-28; approved zbeyens */
/** React plugin for interactive whiteboard canvas blocks. */
export const BoardPlugin =
  /*#__PURE__*/
  withReactExtensions(BaseBoardPlugin, () => [provideViewFeature(nodeViews())]);

/** React plugin for sticky note shapes on a board. */
export const BoardNotePlugin = BaseBoardNotePlugin;

/** React plugin for geometric shapes on a board. */
export const BoardGeoPlugin = BaseBoardGeoPlugin;

/** React plugin for connector arrows on a board. */
export const BoardArrowPlugin = BaseBoardArrowPlugin;

/** React plugin for grouping frame containers on a board. */
export const BoardFramePlugin = BaseBoardFramePlugin;

/** React plugin for freehand ink strokes on a board. */
export const BoardStrokePlugin = BaseBoardStrokePlugin;

/**
 * Free text on a board, growing with its content while `autoSize` is true
 * until resized.
 */
export const BoardTextPlugin = BaseBoardTextPlugin;

/**
 * A picture on a board, holding at most one image element or upload draft. The
 * board keeps it selected as an object, since it holds no text a caret can
 * enter.
 */
export const BoardImagePlugin = BaseBoardImagePlugin;
