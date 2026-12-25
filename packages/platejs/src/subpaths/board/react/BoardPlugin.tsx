import { BoardPlugin as CoreBoardPlugin } from '../../../features/board';
import { nodeViews } from '../../../react/node-views-feature';
import { withReactExtensions } from '../../../react/react-facets';
import { provideViewFeature } from '../../../react/view-features';

export {
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  BoardImagePlugin,
  BoardNotePlugin,
  BoardStrokePlugin,
  BoardTextPlugin,
} from '../../../features/board';

/** React plugin for interactive whiteboard canvas blocks. */
export const BoardPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreBoardPlugin, () => [provideViewFeature(nodeViews())]);
