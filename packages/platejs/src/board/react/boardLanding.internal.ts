import {
  boardImageInsert,
  boardInsertCopy,
  boardNoteInsert,
  type BoardPlace,
  type BoardSize,
} from '..';
import {
  applyInputRules,
  decodeSlice,
  type Editor,
  type ElementNode,
  elementOf,
  hasPlugin,
  insertSlice,
  insertText,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point as makePoint,
  replace,
  select,
  type Slice,
  SLICE_FORMAT,
  span,
  type Transaction,
} from '../../core';
import { uploadAdmit, UploadPlugin } from '../../features/upload';
import { findUniqueShapeHolder } from '../boardMember.internal';
import { BOARD_PLACE_SIZE } from '../lib/boardPick.internal';
import { createPendingPictures } from './boardPictures.internal';
import type { BoardStyle } from './boardStyleView.internal';

const readDataTransferMap = (
  data: Pick<DataTransfer, 'getData' | 'types'>
): Map<string, string> => {
  const out = new Map<string, string>();
  for (const type of Array.from(data.types ?? [])) {
    const val = data.getData(type);
    if (val) out.set(type, val);
  }
  for (const mime of [SLICE_FORMAT, 'text/html', 'text/plain']) {
    if (!out.has(mime)) {
      const val = data.getData(mime);
      if (val) out.set(mime, val);
    }
  }
  return out;
};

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
  root: _root,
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
    insert: (tx: Transaction) => string | undefined,
    after?: (id: string) => void
  ) => boolean;
  isClipboardBridge: (node: Node | null) => boolean;
  measure: () => void;
  mounted: Editor;
  noteStyle: () => BoardStyle;
  root: string;
  selectIds: (ids: readonly string[]) => void;
  selectedKeys: () => readonly NodeKey[];
  setShapeSelection: (tx: Transaction, keys: readonly NodeKey[]) => void;
  shapes: Editor;
  shownView: () => Editor;
  surface: () => HTMLElement | null;
  takesPictureFiles: () => boolean;
  writable: () => boolean;
  write: <T>(
    change: (tx: Transaction) => T,
    historyMode?: 'merge' | 'new-batch'
  ) => T | undefined;
}>) => {
  const pendingPictures = createPendingPictures({
    editor,
    isClipboardBridge,
    shapes,
    writable,
  });

  const land = (slice: Slice, place?: BoardPlace) => {
    const ids = write((tx) =>
      boardInsertCopy(tx, slice, { board, ...(place ? { place } : {}) })
    );

    if (!ids) return false;
    selectIds(ids);

    return true;
  };

  const landRow = (
    tx: Transaction,
    children: readonly ElementNode[],
    sizes: readonly BoardSize[],
    point: BoardPlace
  ) => {
    const width =
      sizes.reduce((total, box) => total + box.width, 0) +
      PICTURE_GAP * (sizes.length - 1);
    let x = point.x - width / 2;

    return children.flatMap((child, at) => {
      const box = sizes[at];
      const id = boardImageInsert(
        tx,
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
        const hasUpload = hasPlugin(editor, UploadPlugin);
        let taken = files;
        let batch = hasUpload
          ? uploadAdmit(tx, taken, { kind: 'image' })
          : undefined;

        if (
          batch &&
          'failure' in batch &&
          batch.failure.code === 'unsupported-file-type'
        ) {
          const others = new Set(batch.failure.files);

          taken = files.filter((file) => !others.has(file));
          batch = hasUpload
            ? uploadAdmit(tx, taken, { kind: 'image' })
            : undefined;
        }
        if (!batch || 'failure' in batch) return [];

        const landed = landRow(
          tx,
          batch.drafts,
          taken.map((file) => sizes[files.indexOf(file)]),
          point
        );

        const draftKeys = landed.flatMap((id) => {
          const found = findUniqueShapeHolder(tx, id);
          const block = found ? elementOf(tx, found[0].key) : null;
          if (!block || block.start >= block.end) return [];
          for (const [childKey, at] of tx.state.doc.nodes(
            span(block.start, block.end, block.root)
          )) {
            if (at.pos === block.start) return [childKey];
          }
          return [];
        });

        if (draftKeys.length > 0) batch.fill(draftKeys);

        return landed;
      });

      if (ids && ids.length > 0) selectIds(ids);
      else refused?.();
    });
  };

  const landPictures = (
    images: readonly ElementNode[],
    point: BoardPlace,
    fallbackFiles: readonly File[] = []
  ) => {
    const host = surface();

    if (!host) return;
    pendingPictures.load(
      host,
      images.flatMap(({ url }) => (typeof url === 'string' ? [url] : [])),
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

    const decoded = decodeSlice(editor, readDataTransferMap(data));
    if (!decoded) return false;
    const view = shownView();
    const keys = selectedKeys();

    return (
      view.update((tx) => {
        setShapeSelection(tx, keys);
        insertSlice(tx, decoded);
      }) !== null
    );
  };

  const pasteNote = (data: DataTransfer, point: BoardPlace) => {
    const { height, width } = BOARD_PLACE_SIZE.note;
    const html = data.getData('text/html');
    const normalized = data
      .getData('text/plain')
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n');

    const fillNote = (tx: Transaction, holderKey: NodeKey) => {
      const block = elementOf(tx, holderKey);
      if (!block) return;

      if (html) {
        const parsedSlice = decodeSlice(editor, new Map([['text/html', html]]));

        if (parsedSlice && parsedSlice.value.children.length > 0) {
          const blocks: NodeJSON[] = parsedSlice.value.children.map((item) =>
            isElementNode(item) ? item : { children: [item], type: 'paragraph' }
          );

          replace(tx, block.start, block.end, block.root, blocks);

          return;
        }
      }

      if (normalized.length > 0) {
        const paragraphs: NodeJSON[] = normalized.split('\n').map((line) => ({
          children: [{ text: line }],
          type: 'paragraph',
        }));

        replace(tx, block.start, block.end, block.root, paragraphs);
      }
    };

    return insertAndSelect(
      (tx) => {
        const id = boardNoteInsert(
          tx,
          {
            height,
            width,
            x: point.x - width / 2,
            y: point.y - height / 2,
            ...noteStyle(),
          },
          { board }
        );
        const holder = id ? findUniqueShapeHolder(tx, id)?.[0] : undefined;

        if (!holder) return id;
        fillNote(tx, holder.key);

        return id;
      },
      normalized.length > 0 && !normalized.includes('\n') && !html
        ? (id) => {
            const holder = findUniqueShapeHolder(mounted, id)?.[0];
            const block = holder ? elementOf(mounted, holder.key) : null;
            if (!holder || !block) return;
            mounted.update(
              (tx) => {
                select(tx, makePoint(block.end - 1, block.root));
              },
              { save: false }
            );
            applyInputRules(mounted);
            void insertText;
          }
        : undefined
    );
  };

  const onFileDrag = (event: DragEvent) => {
    const data = event.dataTransfer;

    if (event.defaultPrevented || !data || editedShape()) {
      return;
    }

    const types = new Set(Array.from(data.types));
    const hasFiles = types.has('Files') && takesPictureFiles();
    const hasHtmlSlice =
      !hasFiles &&
      writable() &&
      (types.has('text/html') ||
        types.has(SLICE_FORMAT) ||
        Array.from(types).some(
          (mime) =>
            mime.startsWith('application/x-') &&
            (mime.endsWith('-slice') || mime.endsWith('-fragment'))
        ));

    if (!hasFiles && !hasHtmlSlice) {
      return;
    }
    if (hasHtmlSlice) {
      if (event.type === 'drop') {
        const decoded = decodeSlice(editor, readDataTransferMap(data));

        if (!decoded) return;
        measure();
        const landed = land(
          decoded,
          boardPointAt({ x: event.clientX, y: event.clientY })
        );

        if (!landed) return;
      }
      // native-override: accept dropped board shapes as new shapes instead of letting the editable drop into a selected shape
      event.preventDefault();
      event.stopPropagation();
      data.dropEffect = 'copy';

      return;
    }
    // native-override: HTML5 file drag-and-drop requires preventDefault to accept the drop and stop browser file navigation
    event.preventDefault();
    event.stopPropagation();
    data.dropEffect = 'copy';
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
