import type { Descendant } from '../../../core';
import {
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  type BoardPlace,
  type BoardSize,
} from '../../../features/board';
import {
  type ContentSlice,
  type Editor,
  ElementApi,
  type ElementNode,
  findUniqueShapeHolder,
  insertClipboardData,
  type NodeKey,
  readSliceFromClipboard,
  runWithHistoryMerge,
  type RuntimeEditor,
  type Transaction,
  uploadDraftsOf,
} from './boardCompat.internal';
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
  shapes: RuntimeEditor;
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
        const upload = uploadDraftsOf(editor, tx);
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

        const draftKeys = landed.flatMap((id) => {
          const found = findUniqueShapeHolder(tx, id);
          const shape = found?.[1];
          const draft =
            shape && ElementApi.isElement(shape) && shape.children[0];

          return (draft && tx.key(draft)) || [];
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

    return insertClipboardData(view, data);
  };

  const pasteNote = (data: DataTransfer, point: BoardPlace) => {
    const { height, width } = BOARD_PLACE_SIZE.note;
    const html = data.getData('text/html');
    const normalized = data
      .getData('text/plain')
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n');

    const matchingPasteRules =
      normalized.length > 0 && !normalized.includes('\n')
        ? editor.kit.inputRules.flatMap((rule) => {
            if (
              !rule ||
              !(rule.match instanceof RegExp) ||
              typeof rule.run !== 'function'
            ) {
              return [];
            }
            const trigger = (rule as { readonly on?: string }).on ?? 'insert';

            if (trigger !== 'paste') return [];
            const match = normalized.match(rule.match);

            return match ? [{ match, run: rule.run }] : [];
          })
        : [];

    const fillNote = (tx: Transaction, holderPath: readonly number[]) => {
      if (html) {
        const parsed = editor.api.html?.parseSlice(html, {
          lossPolicy: 'allow',
        });

        if (parsed?.ok && parsed.slice && parsed.slice.content.length > 0) {
          const blocks = parsed.slice.content.map((item: Descendant) =>
            ElementApi.isElement(item)
              ? item
              : { children: [item], type: 'paragraph' }
          );

          tx.removeNodes(holderPath, 0, 1, root);
          tx.insertNodes(holderPath, 0, blocks, root);

          return;
        }
      }

      if (normalized.length > 0) {
        if (normalized.includes('\n')) {
          const paragraphs = normalized.split('\n').map((line) => ({
            children: [{ text: line }],
            type: 'paragraph',
          }));

          tx.removeNodes(holderPath, 0, 1, root);
          tx.insertNodes(holderPath, 0, paragraphs, root);
        } else {
          tx.insertText([...holderPath, 0, 0], 0, normalized, root);
        }
      }
    };

    let pendingPoint:
      | Readonly<{
          offset: number;
          path: readonly number[];
          root: string;
        }>
      | undefined;

    return insertAndSelect(
      (tx) => {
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
        const holder = id ? findUniqueShapeHolder(tx, id)?.[0] : undefined;

        if (!holder) return id;

        const at = { offset: 0, path: [...holder.path, 0, 0], root };

        tx.selection.set({ anchor: at, focus: at });

        if (matchingPasteRules.length > 0) {
          pendingPoint = at;

          return id;
        }

        fillNote(tx, holder.path);

        return id;
      },
      matchingPasteRules.length > 0
        ? (id) => {
            if (!pendingPoint) return;
            const at = pendingPoint;
            const view = shownView();
            const handled = runWithHistoryMerge(mounted, () => {
              for (const { match, run } of matchingPasteRules) {
                if (run(view, match, at)) return true;
              }

              return false;
            });

            if (!handled) {
              write((tx) => {
                const holder = findUniqueShapeHolder(tx, id)?.[0];

                if (!holder) return;
                fillNote(tx, holder.path);
                setShapeSelection(tx, [holder.key]);
              }, 'merge');
            }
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
        types.has('application/x-editor-fragment') ||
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
        const read = readSliceFromClipboard(editor, data);

        if (read.kind !== 'slice' || !('slice' in read)) return;
        measure();
        const landed = land(
          read.slice,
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
    (
      mounted.api.dom as {
        readonly drag?: { readonly indicate?: (target: null) => void };
      }
    )?.drag?.indicate?.(null);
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
