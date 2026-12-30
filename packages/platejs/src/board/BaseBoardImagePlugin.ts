import {
  componentFacet,
  definePlugin,
  type Editor,
  type ElementNode,
  hasPlugin,
  htmlRule,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  provide,
  schemaContribution,
  type Transaction,
} from '../core';
import { nanoid } from '../core/nanoid';
import { BoardFramePlugin } from './BaseBoardFramePlugin';
import {
  boardFramesIn,
  boardLayerOf,
  type BoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  appendBoardMember,
  boardRootChildren,
  boardShapesRootOf,
  type BoardSize,
  readInstalledBoardNodeType,
  stackingKeyAboveLayer,
  writeBoard,
} from './boardGeometry.internal';
import { createBoardImageHtmlCodec } from './boardHtml.internal';

/** Element type identifier for board image elements. */
export const BOARD_IMAGE_TYPE = 'boardImage';

/** Element node representing an image item on a board. */
export interface BoardImageElement extends ElementNode {
  readonly opacity?: number;
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly type: 'boardImage' | 'board_image';
  readonly zIndex?: string;
}

/** Input options for inserting an image element onto a board. */
export type BoardImageInsertInput = Readonly<{
  children?: readonly NodeJSON[];
  frame?: string;
  height?: number;
  opacity?: number;
  url?: string;
  width?: number;
  x?: number;
  y?: number;
}>;

const missingMedia =
  'Board image shapes hold an image, so install the "image" plugin, the "upload" plugin or both.';

const insertImageInTx = (
  editor: Editor,
  tx: Transaction,
  type: string,
  {
    children,
    frame,
    height = 240,
    opacity,
    url,
    width = 320,
    x = 0,
    y = 0,
  }: BoardImageInsertInput,
  { board }: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  if (!hasPlugin(editor, 'image') && !hasPlugin(editor, 'upload')) {
    throw new RangeError(missingMedia);
  }
  const root = boardShapesRootOf(tx, board);

  if (!root) return undefined;

  const frameType = readInstalledBoardNodeType(editor, BoardFramePlugin.key);
  const shapes = boardRootChildren(tx, root);
  const size = { height, width };
  const place = placeAmong(
    boardFramesIn(shapes, frameType).values(),
    { place: { x, y }, size },
    { requested: frame }
  );

  if (![place.x, place.y, height, width].every(Number.isFinite)) {
    return undefined;
  }

  const shapeId = nanoid();

  appendBoardMember(tx, root, {
    children: children && children.length > 0 ? [...children] : [{ text: '' }],
    ...(opacity !== undefined ? { opacity } : {}),
    place,
    shapeId,
    size,
    type,
    ...(url !== undefined ? { url } : {}),
    zIndex: stackingKeyAboveLayer(
      shapes,
      boardLayerOf(type, frameType),
      frameType
    ),
  });

  return shapeId;
};

/**
 * A picture on a board: an object block holding at most one child, its image
 * element or an upload draft.
 */
export const BoardImagePlugin = definePlugin<{
  readonly component?: unknown;
  readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
  readonly [key: string]: unknown;
}>({
  build({ options }) {
    const targetKeys = options.targetPlugins
      ? options.targetPlugins.flatMap((target) => {
          const key =
            typeof target === 'string'
              ? target
              : (target as { readonly key?: string })?.key;
          return key ? [key] : [];
        })
      : ['image', 'upload'];
    const items: Plugin[] = [
      schemaContribution(({ typeOf }) => {
        const types = targetKeys.flatMap((key) => typeOf(key) ?? []);
        return {
          element: {
            content: types.length ? `(${types.join('|')})*` : 'block*',
            type: BOARD_IMAGE_TYPE,
          },
        };
      }, BOARD_IMAGE_TYPE),
      htmlRule(BOARD_IMAGE_TYPE, createBoardImageHtmlCodec()),
    ];
    if (options.component != null) {
      items.push(
        provide(componentFacet, {
          component: options.component,
          type: BOARD_IMAGE_TYPE,
        })
      );
    }
    return items;
  },
  key: BOARD_IMAGE_TYPE,
  options: { targetPlugins: undefined },
});

/** Inserts a picture shape onto `opts.board` in `target` and returns its `shapeId`. */
export const boardImageInsert = (
  target: Editor | Transaction,
  input: BoardImageInsertInput,
  opts: Readonly<{ board: NodeKey | string }>
): string | undefined =>
  writeBoard(
    target,
    (editor, tx, type) => insertImageInTx(editor, tx, type, input, opts),
    undefined,
    BOARD_IMAGE_TYPE
  );
