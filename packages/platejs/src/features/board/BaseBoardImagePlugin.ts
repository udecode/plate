import {
  definePlugin,
  type Descendant,
  type Editor,
  EditorSchemaValidationError,
  type ElementNode,
  type NodeKey,
  type Transaction,
} from '../../core';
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
  if (
    editor.kit.pluginsByKey.get(BOARD_IMAGE_TYPE)?.schemaDeclaration
      ?.authoringError
  ) {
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
export const BaseBoardImagePlugin = definePlugin<
  typeof BOARD_IMAGE_TYPE,
  { readonly component?: unknown; readonly [key: string]: unknown },
  BoardImageElement,
  Readonly<{
    insert: (
      input: BoardImageInsertInput,
      opts: Readonly<{ board: NodeKey | string }>
    ) => string | undefined;
  }>
>({
  commands: ({ editor }) => ({
    insert: (input, opts) => {
      let id: string | undefined;
      editor.tx((tx) => {
        id = insertImageInTx(editor, tx, BOARD_IMAGE_TYPE, input, opts);
      });

      return id;
    },
  }),
  formats: {
    html: createBoardImageHtmlCodec(),
  },
  key: BOARD_IMAGE_TYPE,
  node: {
    contentMin: 0,
    contentMax: 1,
    object: true,
    type: BOARD_IMAGE_TYPE,
  },
  schema: ({
    plugins,
  }: {
    plugins: { targetType: (key: string) => string | undefined };
  }) => {
    const types = ['image', 'upload'].flatMap(
      (key) => plugins.targetType(key) ?? []
    );
    // A standalone data kit can register the shape without a media editor.
    return {
      element: { content: { allowed: { kind: 'types', types } } },
      ...(!types.length ? { authoringError: missingMedia } : {}),
    };
  },
  options: {},
  update: ({ editor, schema, tx }) => {
    const type =
      typeof (schema as { readonly type?: unknown } | undefined)?.type ===
      'string'
        ? (schema as { readonly type: string }).type
        : BOARD_IMAGE_TYPE;

    return {
      insert: (
        input: BoardImageInsertInput,
        opts: Readonly<{ board: NodeKey | string }>
      ) =>
        insertImageInTx(editor as Editor, tx as Transaction, type, input, opts),
    };
  },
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
