import {
  boardImageInsert,
  boardInsertCopy,
  boardNoteInsert,
  type BoardPlace,
  type BoardSize,
} from '..';
import {
  applyInputRules,
  type Editor,
  hasPlugin,
  pluginElementType,
  safeUrl,
  selectionOf,
  decodeSlice,
  type ElementNode,
  elementOf,
  contributionFacet,
  hasEdits,
  insertSlice,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point as makePoint,
  select,
  type Slice,
  SLICE_FORMAT,
  span,
  type Transaction,
} from '../../core';
import {
  collectNodeText,
  readInstalledBoardNodeType,
} from '../boardGeometry.internal';
import {
  boardSliceMembers,
  findUniqueShapeHolder,
} from '../boardMember.internal';
import { BOARD_PLACE_SIZE } from '../lib/boardPick.internal';
import type { BoardStyle } from './boardStyleView.internal';
import type { BoardSession, Insert } from './boardViewTypes.internal';
import { activeElementOf } from './boardVoice.internal';
import { listen } from './boardWindow.internal';

type AdmitImages = (
  tx: Transaction,
  files: readonly File[],
  options: { kind: 'image' }
) =>
  | { drafts: readonly ElementNode[]; fill: (keys: readonly NodeKey[]) => void }
  | { failure: { code: string; files: readonly File[] } }
  | undefined;

const IMAGE_URL_RE =
  /^(?:https?:\/\/\S+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[?#]\S*)?|data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/iu;

const readImageLink = (
  editor: Editor,
  rawText: string
): ElementNode | undefined => {
  const text = rawText.trim();

  if (!text || !IMAGE_URL_RE.test(text)) return undefined;
  const imageType =
    readInstalledBoardNodeType(editor, 'image') ??
    readInstalledBoardNodeType(editor, 'img');
  if (!imageType) return undefined;
  const normalized = text.startsWith('data:image/') ? text : safeUrl(text);
  if (!normalized) return undefined;

  return {
    children: [{ text: '' }],
    type: imageType,
    url: normalized,
  };
};

function readDataTransferMap(data: DataTransfer) {
  const values = new Map<string, string>();
  for (const type of new Set([
    ...(data.types ?? []),
    SLICE_FORMAT,
    'text/html',
    'text/plain',
  ])) {
    const value = data.getData(type);
    if (value) values.set(type, value);
  }
  return values;
}

const PICTURE_GAP = 16;

export const FILE_DRAG_EVENTS = ['dragenter', 'dragover', 'drop'] as const;

export function createBoardLanding(
  session: BoardSession,
  insertAndSelect: Insert,
  noteStyle: () => BoardStyle
) {
  const {
    board,
    boardPointAt,
    editedShape,
    editor,
    measure,
    selectIds,
    selectedShapes,
    setShapeSelection,
    surface,
    viewCenter,
    takesPictureFiles,
    writable,
    write,
  } = session;
  const pendingPictures = createPendingPictures(session);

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
        const admit = editor.plugins
          .getFacet(contributionFacet)
          .find(
            ({ id, pluginKey }) =>
              id === 'upload.admit' && pluginKey === 'upload'
          )?.value as AdmitImages | undefined;
        let taken = files;
        let batch = admit?.(tx, taken, { kind: 'image' });

        if (
          batch &&
          'failure' in batch &&
          batch.failure.code === 'unsupported-file-type'
        ) {
          const others = new Set(batch.failure.files);

          taken = files.filter((file) => !others.has(file));
          batch = admit?.(tx, taken, { kind: 'image' });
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

  function picturesIn(text: string, rich: readonly NodeJSON[]) {
    const link = readImageLink(editor, text);
    if (link) return [link];
    if (!rich.length) return [];
    const spec =
      editor.state.schema.nodes[
        pluginElementType(editor, 'boardImage') ?? 'boardImage'
      ];
    const holds =
      typeof spec?.content === 'string'
        ? spec.content.split(/[()*+?\s|]+/u)
        : ['img', 'image', 'upload'];
    const installed =
      readInstalledBoardNodeType(editor, 'img') ??
      readInstalledBoardNodeType(editor, 'image');
    const pictures: ElementNode[] = [];
    for (const block of rich) {
      if (!isElementNode(block)) return [];
      if (typeof block.url === 'string' && holds.includes(block.type)) {
        pictures.push(
          installed && (block.type === 'img' || block.type === 'image')
            ? { ...block, type: installed }
            : block
        );
      } else if (collectNodeText(block)) return [];
    }
    return pictures;
  }

  function paste(
    data: DataTransfer,
    hover: BoardPlace | null,
    focused: boolean
  ) {
    const files = Array.from(data.files);
    if (files.length && !focused) return false;
    const values = readDataTransferMap(data);
    let slice = values.has(SLICE_FORMAT) ? decodeSlice(editor, values) : null;
    const html = values.get('text/html');
    const text = values.get('text/plain') ?? '';
    const rich =
      (!slice &&
      html &&
      (!files.length ||
        (!editedShape() && writable() && hasPlugin(editor, 'boardImage')))
        ? decodeSlice(editor, new Map([['text/html', html]]))?.value.children
        : undefined) ?? [];
    if (!slice && !files.length && html?.includes('data-editor-html-board')) {
      const shapes = rich.filter(boardSliceMembers(editor).isShape);
      if (shapes.length) {
        slice = { openEnd: 0, openStart: 0, value: { children: shapes } };
      }
    }
    measure();
    const point = hover ? boardPointAt(hover) : viewCenter();
    if (slice) return land(slice, hover ? point : undefined) || focused;
    const open = !editedShape();
    if (open && writable() && hasPlugin(editor, 'boardImage')) {
      const images = picturesIn(text, rich);
      const upload = takesPictureFiles();
      if (images.length) {
        landPictures(images, point, upload ? files : []);
        return true;
      }
      if (
        upload &&
        files.length &&
        !Array.from(data.types ?? []).includes('text/html')
      ) {
        landPictureFiles(files, point);
        return true;
      }
    }
    if (!focused) return open && !selectionOf(editor);
    if (files.length || ![...values.values()].some((value) => value.trim())) {
      return true;
    }
    if (open && text.trim() && pasteNote(text, point, rich, !!html)) {
      return true;
    }
    const selected = selectedShapes();
    if (selected.length && writable()) {
      const decoded = decodeSlice(editor, values);
      if (decoded) {
        write((tx) => {
          setShapeSelection(
            tx,
            selected.map((s) => s.key)
          );
          insertSlice(tx, decoded);
        });
      }
    }
    return true;
  }

  function pasteNote(
    plain: string,
    point: BoardPlace,
    rich: readonly NodeJSON[],
    html: boolean
  ) {
    const { height, width } = BOARD_PLACE_SIZE.note;
    const normalized = plain.replaceAll(/\r\n?/g, '\n');
    const children: NodeJSON[] = rich.length
      ? rich.map((node) =>
          isElementNode(node) ? node : { type: 'paragraph', children: [node] }
        )
      : normalized
          .split('\n')
          .map((text) => ({ type: 'paragraph', children: [{ text }] }));
    return insertAndSelect(
      (tx) =>
        boardNoteInsert(
          tx,
          {
            height,
            width,
            children,
            x: point.x - width / 2,
            y: point.y - height / 2,
            ...noteStyle(),
          },
          { board }
        ),
      normalized.length > 0 && !normalized.includes('\n') && !html
        ? (id) => {
            const holder = findUniqueShapeHolder(editor, id)?.[0];
            const block = holder ? elementOf(editor, holder.key) : null;
            if (!holder || !block) return;
            editor.update(
              (tx) => {
                select(tx, makePoint(block.end - 1, block.root));
              },
              { save: false }
            );
            applyInputRules(editor);
          }
        : undefined
    );
  }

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

    if (!hasFiles && !hasHtmlSlice) return;
    if (event.type === 'drop') {
      measure();
      const at = boardPointAt({ x: event.clientX, y: event.clientY });
      if (hasFiles) landPictureFiles(Array.from(data.files), at);
      else {
        const decoded = decodeSlice(editor, readDataTransferMap(data));
        if (!decoded || !land(decoded, at)) return;
      }
    }
    // native-override: keep board drops out of the selected shape's editable.
    event.preventDefault();
    event.stopPropagation();
    data.dropEffect = 'copy';
  };
  return {
    cancel: pendingPictures.cancel,
    land,
    landPictureFiles,
    onFileDrag,
    paste,
  };
}

const LONGEST_SIDE = 480;
const UNLOADED: BoardSize = { height: 240, width: 320 };

const fit = ({ naturalHeight, naturalWidth }: HTMLImageElement): BoardSize => {
  if (!(naturalWidth > 0 && naturalHeight > 0)) return UNLOADED;

  const scale = Math.min(
    1,
    LONGEST_SIDE / Math.max(naturalWidth, naturalHeight)
  );

  return { height: naturalHeight * scale, width: naturalWidth * scale };
};

function createPendingPictures({
  editor,
  isClipboardBridge,
  writable,
}: BoardSession) {
  let stop: (() => void) | null = null;

  const cancel = () => {
    const held = stop;

    stop = null;
    held?.();
  };

  const load = (
    host: HTMLElement,
    sources: ReadonlyArray<File | string>,
    loaded: (sizes: readonly BoardSize[], failed: boolean) => void
  ) => {
    cancel();

    const view = host.ownerDocument.defaultView;

    if (!view) return;

    const urls = sources.map((source) =>
      typeof source === 'string' ? source : view.URL.createObjectURL(source)
    );
    const sizes: Array<BoardSize | undefined> = sources.map(() => undefined);
    const images = sources.map(() => new view.Image());
    let failed = false;
    // happy-dom still runs a listener removed during the event it is handling,
    // so each handler acts only while its own batch is the pending one.
    const drop = () => {
      if (stop === halt) cancel();
    };
    const settle = (at: number, size: BoardSize) => {
      if (stop !== halt) return;
      sizes[at] = size;
      if (sizes.includes(undefined)) return;
      cancel();
      loaded(
        sizes.map((box) => box ?? UNLOADED),
        failed
      );
    };
    const onPress = (event: Event) => {
      if (event.composedPath().includes(host)) drop();
    };
    // A window that loses focus fires focusout with no relatedTarget and keeps
    // its active element, so the wait goes on when the window comes back.
    const onFocusOut = ({ relatedTarget }: FocusEvent) => {
      const next =
        relatedTarget instanceof view.Node
          ? relatedTarget
          : activeElementOf(host);

      if (isClipboardBridge(next) || host.contains(next)) return;
      drop();
    };
    const detach = [
      listen(view, ['keydown', 'pointerdown'], onPress, true),
      listen(view, 'paste', drop, true),
      listen(host, 'focusout', onFocusOut),
    ];
    const halt = () => {
      for (const remove of detach) remove();
      images.forEach((image, at) => {
        image.src = '';
        if (typeof sources[at] !== 'string') view.URL.revokeObjectURL(urls[at]);
      });
      stopCommits();
      stopViewState();
    };
    const stopCommits = editor.subscribe((receipt) => {
      const { tags } = receipt.change;
      const isUploadCommit =
        tags.includes('upload:complete') ||
        tags.includes('upload:cancel') ||
        tags.includes('upload');
      const selectionChanged =
        receipt.before.selection !== receipt.after.selection;

      if (!isUploadCommit && (hasEdits(receipt) || selectionChanged)) {
        drop();
      }
    });
    const stopViewState = editor.onConfigure(() => {
      if (!writable()) drop();
    });

    stop = halt;
    images.forEach((image, at) => {
      detach.push(
        listen(image, 'load', () => settle(at, fit(image))),
        listen(image, 'error', () => {
          failed = true;
          settle(at, UNLOADED);
        })
      );
      image.src = urls[at];
    });
  };

  return { cancel, load };
}
