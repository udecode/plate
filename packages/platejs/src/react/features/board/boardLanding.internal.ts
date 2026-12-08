import {
  type ContentSlice,
  type Element,
  ElementApi,
  type NodeKey,
  type PluginTransaction,
} from '../../../core';
import type { Editor as RuntimeEditor } from '../../../facade';
import {
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  type BoardPlace,
  type BoardSize,
} from '../../../features/board/lib';
import { uploadDraftsOf } from '../../../internal/plugin/uploadDrafts';
import type { Editor } from '../../core';
import { BOARD_PLACE_SIZE } from './boardPick.internal';
import { createPendingPictures } from './boardPictures.internal';
import type { BoardStyle } from './boardStyleView.internal';

const PICTURE_GAP = 16;

export const FILE_DRAG_EVENTS = ['dragenter', 'dragover', 'drop'] as const;

export const createBoardLanding = ({
  board,
  boardPointAt,
  editedShape,
  editor,
  insertAndSelect,
  isClipboardBridge,
  measure,
  mounted,
  noteStyle,
  root,
  selectIds,
  selectedKeys,
  setShapeSelection,
  shapes,
  shownView,
  surface,
  takesPictureFiles,
  writable,
  write,
}: Readonly<{
  board: NodeKey;
  boardPointAt: (client: BoardPlace) => BoardPlace;
  editedShape: () => unknown;
  editor: Editor;
  insertAndSelect: (
    insert: (tx: PluginTransaction) => string | undefined
  ) => boolean;
  isClipboardBridge: (node: Node | null) => boolean;
  measure: () => void;
  mounted: Editor;
  noteStyle: () => BoardStyle;
  root: string;
  selectIds: (ids: readonly string[]) => void;
  selectedKeys: () => readonly NodeKey[];
  setShapeSelection: (tx: PluginTransaction, keys: readonly NodeKey[]) => void;
  shapes: RuntimeEditor;
  shownView: () => Editor;
  surface: () => HTMLElement | null;
  takesPictureFiles: () => boolean;
  writable: () => boolean;
  write: <T>(change: (tx: PluginTransaction) => T) => T | undefined;
}>) => {
  const pendingPictures = createPendingPictures({
    editor,
    isClipboardBridge,
    shapes,
    writable,
  });

  const land = (slice: ContentSlice, place?: BoardPlace) => {
    const ids = write((tx) =>
      tx
        .plugin(BaseBoardPlugin)
        .insertCopy(slice, { board, ...(place ? { place } : {}) })
    );

    if (!ids) return false;
    selectIds(ids);

    return true;
  };

  const landRow = (
    tx: PluginTransaction,
    children: readonly Element[],
    sizes: readonly BoardSize[],
    point: BoardPlace
  ) => {
    const width =
      sizes.reduce((total, box) => total + box.width, 0) +
      PICTURE_GAP * (sizes.length - 1);
    let x = point.x - width / 2;

    return children.flatMap((child, at) => {
      const box = sizes[at];
      const id = tx
        .plugin(BaseBoardImagePlugin)
        .insert(
          { children: [child], ...box, x, y: point.y - box.height / 2 },
          { board }
        );

      x += box.width + PICTURE_GAP;

      return id ?? [];
    });
  };

  const landPictureFiles = (
    files: readonly File[],
    point: BoardPlace,
    refused?: () => void
  ) => {
    const host = surface();

    if (!host || files.length === 0) return;
    pendingPictures.load(host, files, (sizes) => {
      const ids = write((tx) => {
        const upload = uploadDraftsOf(tx);
        let taken = files;
        let batch = upload?.admit(taken, { kind: 'image' });

        if (
          batch &&
          'failure' in batch &&
          batch.failure.code === 'unsupported-file-type'
        ) {
          const others = new Set(batch.failure.files);

          taken = files.filter((file) => !others.has(file));
          batch = upload?.admit(taken, { kind: 'image' });
        }
        if (!batch || 'failure' in batch) return [];

        const landed = landRow(
          tx,
          batch.drafts,
          taken.map((file) => sizes[files.indexOf(file)]),
          point
        );

        batch.fill(
          landed.flatMap((id) => {
            const holder = tx.unique.holder('shapeId', id);
            const shape = holder && tx.nodes.get(holder.key)?.[0];
            const draft =
              shape && ElementApi.isElement(shape) && shape.children[0];

            return (draft && tx.key(draft)) || [];
          })
        );

        return landed;
      });

      if (ids && ids.length > 0) selectIds(ids);
      else refused?.();
    });
  };

  const landPictures = (
    images: readonly Element[],
    point: BoardPlace,
    fallbackFiles: readonly File[] = []
  ) => {
    const host = surface();

    if (!host) return;
    pendingPictures.load(
      host,
      images.map(({ url }) => String(url)),
      (sizes, failed) => {
        const landLinks = () => {
          const ids = write((tx) => landRow(tx, images, sizes, point));

          if (ids) selectIds(ids);
        };

        if (failed && fallbackFiles.length > 0) {
          landPictureFiles(fallbackFiles, point, landLinks);
        } else landLinks();
      }
    );
  };

  const paste = (data: DataTransfer) => {
    if (!writable()) return false;

    const view = shownView();
    const keys = selectedKeys();

    view.update((tx) => setShapeSelection(tx, keys));

    return !!view.api.dom.clipboard.insertData(data);
  };

  const pasteNote = (data: DataTransfer, point: BoardPlace) => {
    const { height, width } = BOARD_PLACE_SIZE.note;

    return insertAndSelect((tx) => {
      const id = tx.plugin(BaseBoardNotePlugin).insert(
        {
          height,
          width,
          x: point.x - width / 2,
          y: point.y - height / 2,
          ...noteStyle(),
        },
        { board }
      );
      const holder = id && tx.unique.holder('shapeId', id);
      const shape = holder && tx.nodes.get(holder.key);

      if (shape) {
        const at = { offset: 0, path: [...shape[1], 0, 0], root };

        tx.selection.set({ anchor: at, focus: at });
        shownView().api.dom.clipboard.insertData(data);
      }

      return id;
    });
  };

  const onFileDrag = (event: DragEvent) => {
    const data = event.dataTransfer;

    if (
      event.defaultPrevented ||
      !data ||
      !Array.from(data.types).includes('Files') ||
      editedShape() ||
      !takesPictureFiles()
    ) {
      return;
    }
    // native-override: HTML5 file drag-and-drop requires preventDefault to accept the drop and stop browser file navigation
    event.preventDefault();
    event.stopPropagation();
    data.dropEffect = 'copy';
    mounted.api.dom.drag.indicate(null);
    if (event.type !== 'drop') return;
    measure();
    landPictureFiles(
      Array.from(data.files),
      boardPointAt({ x: event.clientX, y: event.clientY })
    );
  };

  return {
    cancel: pendingPictures.cancel,
    land,
    landPictureFiles,
    landPictures,
    onFileDrag,
    paste,
    pasteNote,
  };
};
