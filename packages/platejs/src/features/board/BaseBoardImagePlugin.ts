import {
  componentFacet,
  type Descendant,
  type Editor,
  EditorSchemaValidationError,
  type ElementNode,
  hasPlugin,
  htmlRule,
  type NodeKey,
  type Plugin,
  provide,
  schemaContribution,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import {
  boardFramesIn,
  boardLayerOf,
  type BoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  appendBoardMember,
  boardShapesRootOf,
  type BoardSize,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import { createBoardImageHtmlCodec } from './boardHtml.internal';
import {
  boardNanoid as nanoid,
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
} from './vnextBoardCore.internal';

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
  children?: readonly Descendant[];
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
    throw new EditorSchemaValidationError(missingMedia);
  }
  const root = boardShapesRootOf(tx, board);

  if (!root) return undefined;

  const frameType = readInstalledBoardNodeType(
    editor,
    BaseBoardFramePlugin.key
  );
  const shapes = readTxRootChildren(tx, root);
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
export const BaseBoardImagePlugin = defineBuiltinPlugin<{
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
      schemaContribution(
        ({
          plugins,
        }: {
          plugins: { targetType: (key: string) => string | undefined };
        }) => {
          const types = targetKeys.flatMap(
            (key) => plugins.targetType(key) ?? []
          );
          // A standalone data kit can register the shape without a media editor.
          return {
            element: {
              content: {
                allowed: { kind: 'types', types },
                min: 0,
              },
              object: true,
              type: BOARD_IMAGE_TYPE,
            },
            ...(!types.length ? { authoringError: missingMedia } : {}),
          };
        },
        BOARD_IMAGE_TYPE
      ),
      htmlRule(BOARD_IMAGE_TYPE, createBoardImageHtmlCodec()),
    ];
    if (options.component != null) {
      items.push(
        provide(componentFacet, {
          component: options.component,
          pluginKey: BOARD_IMAGE_TYPE,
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
): string | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  const type =
    readInstalledBoardNodeType(editor, BOARD_IMAGE_TYPE) ?? BOARD_IMAGE_TYPE;
  if (tx) return insertImageInTx(editor, tx, type, input, opts);
  let id: string | undefined;
  editor.tx((innerTx) => {
    id = insertImageInTx(editor, innerTx, type, input, opts);
  });
  return id;
};
