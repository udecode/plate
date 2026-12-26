import {
  type ContentSlice,
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  hasPlugin,
  indicateEditorDrag,
  inputRuleFacet,
  insertClipboardData,
  isElementNode,
  type NodeKey,
  nodesInsert,
  nodesReplaceChildren,
  readClipboardSlice,
  selectionSet,
  type Transaction,
} from '../../../core';
import { htmlParseSlice } from '../../../core/api-html';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import {
  boardImageInsert,
  boardInsertCopy,
  boardNoteInsert,
  type BoardPlace,
  type BoardSize,
} from '../../../features/board';
import { findUniqueShapeHolder } from '../../../features/board/boardMember.internal';
import { UploadPlugin, uploadAdmit } from '../../../features/upload';
import { BOARD_PLACE_SIZE } from './boardPick.internal';
import { createPendingPictures } from './boardPictures.internal';
import type { BoardStyle } from './boardStyleView.internal';

const runWithHistoryMerge = <T>(editor: Editor, fn: () => T): T => {
  const controls = EDITOR_INTERNALS.get(editor);
  const stack =
    controls?.historyMetaStack ??
    (controls?.parentEditor
      ? EDITOR_INTERNALS.get(controls.parentEditor)?.historyMetaStack
      : undefined);

  if (!stack) return fn();
  stack.push({ merge: true });
  try {
    return fn();
  } finally {
    stack.pop();
  }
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

  const land = (slice: ContentSlice, place?: BoardPlace) => {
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
          const shape = found?.[1];
          const draft = shape && isElementNode(shape) && shape.children[0];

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
        ? facet(editor, inputRuleFacet).flatMap((rule) => {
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
        const parsed = htmlParseSlice(editor, html, {
          lossPolicy: 'allow',
        });

        if (parsed?.ok && parsed.slice && parsed.slice.content.length > 0) {
          const blocks = parsed.slice.content.map((item: Descendant) =>
            isElementNode(item) ? item : { children: [item], type: 'paragraph' }
          );

          nodesReplaceChildren(tx, [], {
            at: holderPath,
            count: 1,
            index: 0,
            root,
          });
          nodesInsert(tx, blocks, { at: [...holderPath, 0], root });

          return;
        }
      }

      if (normalized.length > 0) {
        const paragraphs = normalized.split('\n').map((line) => ({
          children: [{ text: line }],
          type: 'paragraph',
        }));

        nodesReplaceChildren(tx, [], {
          at: holderPath,
          count: 1,
          index: 0,
          root,
        });
        nodesInsert(tx, paragraphs, { at: [...holderPath, 0], root });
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

        if (matchingPasteRules.length > 0) {
          const at = { offset: 0, path: [...holder.path, 0, 0], root };

          selectionSet(tx, { anchor: at, focus: at });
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
        const read = readClipboardSlice(editor, data);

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
    indicateEditorDrag(mounted, null);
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
