import { nanoid } from 'nanoid';

import {
  BaseParagraphPlugin,
  definePlugin,
  type Descendant,
  ElementApi,
  type ElementOf,
  locateAt,
  type NodeKey,
  PLUGINS,
  property,
  schema,
  txLocate,
} from '../../../core';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import {
  BOARD_ARROW_TYPE,
  type BoardArrowAnchor,
  type BoardArrowEnd,
  type BoardArrowSide,
  boardTargetsOn,
  isBoardArrowEnd,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import { boardLayerOf } from './boardFrame.internal';
import {
  appendBoardMember,
  type BoardPlace,
  boardShapesRootOf,
  definedProps,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import { boardNodeMembersOf } from './boardMember.internal';
import {
  BOARD_ARROW_STYLES,
  type BoardStyles,
  boardStyleProperties,
} from './boardStyle.internal';

export type {
  BoardArrowAnchor,
  BoardArrowEnd,
  BoardArrowEnds,
  BoardArrowSide,
} from './boardArrow.internal';

/**
 * An arrow end as a command takes it: a shape id, bound at the shape's
 * center; a shape with the anchor to aim at, as fractions of its box; or a
 * free board point.
 */
export type BoardArrowEndInput =
  | BoardPlace
  | string
  | Readonly<{ anchor?: BoardArrowAnchor; shape: string }>;

/**
 * An arrow on a board, holding a text label. Each end is stored on the arrow,
 * bound to a shape of the same board or free at a board point.
 */
export const BaseBoardArrowPlugin = definePlugin(BOARD_ARROW_TYPE, {
  schema: ({ targetElementTypes }) => ({
    element: {
      blockContent: false,
      content: schema.content.types(targetElementTypes, {
        default: { type: targetElementTypes[0] },
        min: 1,
      }),
      object: true,
      properties: {
        end: property.json({
          required: true,
          validate: isBoardArrowEnd,
          validationVersion: 1,
        }),
        start: property.json({
          required: true,
          validate: isBoardArrowEnd,
          validationVersion: 1,
        }),
        ...boardStyleProperties(BOARD_ARROW_STYLES),
      },
    },
  }),
  targetPlugins: [BaseParagraphPlugin, PLUGINS.heading],
  update: ({ editor, schema: { type }, tx }) => {
    const framePlugin = editor.plugin(BaseBoardFramePlugin);
    const frameType = () =>
      framePlugin.installed ? framePlugin.schema.type : undefined;
    const storedOf = (input: BoardArrowEndInput): BoardArrowEnd =>
      typeof input === 'string'
        ? { anchor: [0.5, 0.5], shape: input, x: 0, y: 0 }
        : 'shape' in input
          ? {
              anchor: input.anchor ?? [0.5, 0.5],
              shape: input.shape,
              x: 0,
              y: 0,
            }
          : { x: input.x, y: input.y };
    const endsToWrite = (
      ends: Readonly<Record<BoardArrowSide, BoardArrowEnd>>,
      root: string,
      sides: readonly BoardArrowSide[]
    ) => {
      const targetOnBoard = boardTargetsOn(
        boardNodeMembersOf(tx, frameType()).member,
        root
      );
      const drawn = resolveBoardArrow(ends, targetOnBoard);
      const written: Partial<Record<BoardArrowSide, BoardArrowEnd>> = {};

      for (const side of sides) {
        const end = ends[side];
        const point = isBoundArrowEnd(end) ? { ...end, ...drawn[side] } : end;

        if (
          !isBoardArrowEnd(point) ||
          (isBoundArrowEnd(end) && !targetOnBoard(end.shape))
        ) {
          return null;
        }
        written[side] = point;
      }

      return written;
    };

    return {
      /**
       * Add an arrow above every shape of its board and return its id, with
       * the styles given and the default of each other style. The arrow joins
       * the board its bound ends name; `board` names it when both ends are
       * free. Each bound end saves the point it draws at. Return
       * undefined when an end names a missing shape, an arrow or a shape of
       * another board.
       */
      insert: txLocate(
        locateAt(1, 'board'),
        (
          {
            children,
            end,
            start,
            ...styles
          }: Readonly<{
            children?: readonly Descendant[];
            end: BoardArrowEndInput;
            start: BoardArrowEndInput;
          }> &
            Partial<Pick<BoardStyles, keyof typeof BOARD_ARROW_STYLES>>,
          { board }: Readonly<{ board?: NodeKey }> = {}
        ): string | undefined => {
          const ends = { end: storedOf(end), start: storedOf(start) };
          const named =
            board === undefined ? undefined : boardShapesRootOf(tx, board);
          const bound = [ends.start, ends.end].find(isBoundArrowEnd);
          const root =
            named ?? (bound && tx.unique.holder('shapeId', bound.shape)?.root);
          const written = root
            ? endsToWrite(ends, root, ['start', 'end'])
            : null;

          if (!root || !written || (board !== undefined && !named)) {
            return undefined;
          }

          const resolvedFrameType = frameType();
          const shapeId = nanoid();
          const arrow = tx.schema.create(type, {
            ...definedProps(styles),
            ...written,
            shapeId,
            zIndex: stackingKeyAboveLayer(
              tx.root(root),
              boardLayerOf(type, resolvedFrameType),
              resolvedFrameType
            ),
          });

          appendBoardMember(
            tx,
            root,
            children ? { ...arrow, children: [...children] } : arrow
          );

          return shapeId;
        }
      ),
      /**
       * Set one end of arrow `id`. A bound end saves the point it draws at.
       * Return false, writing nothing, when `id` names no arrow or the end
       * names a missing shape, an arrow or a shape of another board.
       */
      setEnd: txLocate(
        false,
        (id: string, side: BoardArrowSide, input: BoardArrowEndInput) => {
          const holder = tx.unique.holder('shapeId', id);
          const arrow = holder && tx.nodes.get(holder.key)?.[0];

          if (
            !holder ||
            !arrow ||
            !ElementApi.isElement(arrow) ||
            arrow.type !== type ||
            !isBoardArrowEnd(arrow.start) ||
            !isBoardArrowEnd(arrow.end)
          ) {
            return false;
          }

          const written = endsToWrite(
            { end: arrow.end, start: arrow.start, [side]: storedOf(input) },
            holder.root,
            [side]
          );

          if (!written) return false;
          tx.nodes.set(written, { at: holder.key });

          return true;
        }
      ),
    };
  },
});

export type BoardArrowElement = ElementOf<typeof BaseBoardArrowPlugin>;
