import { nanoid } from 'nanoid';

import {
  BaseParagraphPlugin,
  type BasePluginContext,
  type BasePluginDefinition,
  definePlugin,
  type Descendant,
  type EditorUpdateContext,
  locateAt,
  type NodeKey,
  PLUGINS,
  type PluginTransaction,
  type PropertyValueOf,
  schema,
  type SchemaElement,
  type SchemaElementProperties,
  txLocate,
} from '../../../core';
import type { TxDeclaredMethod } from '../../../facade';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import { boardFramesIn, boardLayerOf, placeAmong } from './boardFrame.internal';
import {
  appendBoardMember,
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
  BOARD_NOTE_SIZE,
  BOARD_SHAPES_SLOT,
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  type BoardPlace,
  type BoardRestackDirection,
  boardShapesRootOf,
  type BoardSize,
  definedProps,
  isBoardGeo,
  isBoardPlace,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
  stackingKeyAboveLayer,
  stackingKeysBetween,
} from './boardGeometry.internal';
import type { BoardMemberEntry, BoardMembers } from './boardMember.internal';
import {
  type BoardStyleDefaults,
  type BoardStyles,
  boardStyleProperties,
  isBoardStyleKey,
} from './boardStyle.internal';

export {
  appendBoardMember,
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
  BOARD_NOTE_SIZE,
  BOARD_SHAPES_SLOT,
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  type BoardPlace,
  type BoardRestackDirection,
  boardShapesRootOf,
  type BoardSize,
  definedProps,
  isBoardGeo,
  isBoardPlace,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
  stackingKeyAboveLayer,
  stackingKeysBetween,
};

/** The members of the board block `board`, in stored order. */
export const boardShapesOf = (
  reader: Parameters<typeof boardShapesRootOf>[0],
  members: Pick<BoardMembers, 'membersIn'>,
  board: NodeKey
): BoardMemberEntry[] => {
  const root = boardShapesRootOf(reader, board);

  return root ? members.membersIn(root) : [];
};

export type BoardShapeInsertProps<TOwn> = Readonly<{
  children?: readonly Descendant[];
  /**
   * The id of a frame to join when the shape overlaps it, in place of the
   * frontmost frame under the shape's middle.
   */
  frame?: string;
  height?: number;
  width?: number;
  x: number;
  y: number;
}> &
  Partial<TOwn>;

type BoardShapeDefinition = BasePluginDefinition &
  Readonly<{ schema: Readonly<{ element: SchemaElement }> }>;

type BoardShapeUpdate<TOwn> = {
  insert: TxDeclaredMethod<
    (
      props: BoardShapeInsertProps<TOwn>,
      options: Readonly<{ board: NodeKey }>
    ) => string | undefined
  >;
};

type BoardShapeStage<C extends BoardShapeDefinition, TOwn> = (
  context: BasePluginContext<C>
) => {
  update: (
    context: BasePluginContext<C> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<C>;
    }
  ) => BoardShapeUpdate<TOwn>;
};

function boardShapeStage<TOwn>(
  size: BoardSize
): <const C extends BoardShapeDefinition>(
  context: BasePluginContext<C>
) => ReturnType<BoardShapeStage<C, TOwn>>;
function boardShapeStage(size: BoardSize): unknown {
  const stage: BoardShapeStage<
    BoardShapeDefinition,
    Readonly<Record<string, unknown>>
  > = ({ editor, schema: { type } }) => ({
    update: ({ tx }) => ({
      insert: txLocate(
        locateAt(1, 'board'),
        (
          {
            children,
            frame,
            height = size.height,
            width = size.width,
            x,
            y,
            ...own
          }: BoardShapeInsertProps<Readonly<Record<string, unknown>>>,
          { board }: Readonly<{ board: NodeKey }>
        ) => {
          const root = boardShapesRootOf(tx, board);

          if (!root) return undefined;

          const framePlugin = editor.plugin(BaseBoardFramePlugin);
          const frameType = framePlugin.installed
            ? framePlugin.schema.type
            : undefined;
          const shapes = tx.root(root);
          const place = placeAmong(
            boardFramesIn(shapes, frameType).values(),
            { place: { x, y }, size: { height, width } },
            { requested: frame }
          );

          if (![place.x, place.y, height, width].every(Number.isFinite)) {
            return undefined;
          }

          const shapeId = nanoid();
          const shape = tx.schema.create(type, {
            ...definedProps(own),
            place,
            shapeId,
            size: { height, width },
            zIndex: stackingKeyAboveLayer(
              shapes,
              boardLayerOf(type, frameType),
              frameType
            ),
          });

          appendBoardMember(
            tx,
            root,
            children ? { ...shape, children: [...children] } : shape
          );

          return shapeId;
        }
      ),
    }),
  });

  return stage;
}

/**
 * A board shape kind named `name`: an object block of paragraphs and
 * headings with `properties`, a default `size`, and `styles`, the default of
 * each board style it takes. A style is declared only in `styles`.
 */
export const defineBoardShape = <
  const TName extends string,
  const TProperties extends SchemaElementProperties &
    Readonly<{ [K in keyof BoardStyles]?: never }> = {},
  const TStyles extends object & BoardStyleDefaults<TStyles> = {},
>(
  name: TName,
  {
    properties,
    size,
    styles,
  }: Readonly<{ properties: TProperties; size: BoardSize; styles: TStyles }>
) => {
  const style = Object.keys(properties).find(isBoardStyleKey);

  if (style !== undefined) {
    throw new Error(
      `Board shape "${name}" declares the style "${style}" in its properties; declare it in its styles.`
    );
  }

  const own = { ...properties, ...boardStyleProperties(styles) };

  return definePlugin(name, {
    schema: ({ targetElementTypes }) => ({
      element: {
        blockContent: false,
        content: schema.content.types(targetElementTypes, {
          default: { type: targetElementTypes[0] },
          min: 1,
        }),
        object: true,
        properties: own,
      },
    }),
    targetPlugins: [BaseParagraphPlugin, PLUGINS.heading],
  }).extend(
    boardShapeStage<
      {
        [K in keyof TProperties]: PropertyValueOf<TProperties[K]>;
      } & { [K in keyof TStyles & keyof BoardStyles]: BoardStyles[K] }
    >(size)
  );
};
