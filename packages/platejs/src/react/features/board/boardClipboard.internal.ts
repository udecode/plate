import { ElementApi } from '../../../core';
import {
  BaseBoardImagePlugin,
  type BoardPlace,
} from '../../../features/board/lib';
import { readImageLink } from '../../../internal/plugin/imageLink';
import { pastedUploadFiles } from '../../../internal/plugin/pastedUploadFiles';
import type { BoardViewCore } from './boardView.internal';
import { activeElementOf } from './boardVoice.internal';

export const attachBoardClipboard = (
  host: HTMLElement,
  core: BoardViewCore
) => {
  const { editor } = core;
  let hover: BoardPlace | null = null;

  // Firefox fires clipboard events at the body when a shape selection leaves
  // no DOM range, and Chromium and Firefox fire them at the start of a
  // document range that focus left for the board. The focused element names
  // the view they are for.
  const clipboardTarget = (rawTarget: EventTarget | null) => {
    const active = activeElementOf(host);

    return active !== core.focusTarget.current &&
      editor.api.dom.hasEditableTarget(rawTarget)
      ? rawTarget
      : active;
  };
  const onCopy = (event: ClipboardEvent, rawTarget: EventTarget | null) => {
    const target = clipboardTarget(rawTarget);

    if (
      !target ||
      target !== core.focusTarget.current ||
      !event.clipboardData ||
      core.selectedShapes().length === 0
    ) {
      return;
    }
    // native-override: write selected board shapes to clipboardData instead of letting the browser copy an empty DOM range
    event.preventDefault();
    event.stopPropagation();
    editor.api.dom.clipboard.writeSelection(event.clipboardData);
  };
  const onCut = (event: ClipboardEvent, rawTarget: EventTarget | null) => {
    const shapes = core.selectedShapes();
    const target = clipboardTarget(rawTarget);
    const onTarget = !!target && target === core.focusTarget.current;
    const ids = shapes.map(({ id }) => id);

    if (
      !onTarget &&
      (ids.length === 0 ||
        !editor.api.dom.hasEditableTarget(target) ||
        !host.contains(target))
    ) {
      return;
    }
    // native-override: board owns shape cut and blocks stale outer-document range cuts while its focus target is active
    event.preventDefault();
    event.stopPropagation();
    if (ids.length === 0 || !event.clipboardData || !core.canRemove(ids)) {
      return;
    }
    editor.api.dom.clipboard.writeSelection(event.clipboardData);
    core.commit({ ids, kind: 'remove' });
  };
  const picturesIn = (data: DataTransfer) => {
    const link = readImageLink(editor, data.getData('text/plain'));

    if (link) return [link];

    const html = data.getData('text/html');
    const parsed = html
      ? editor.api.html.parseSlice(html, { lossPolicy: 'allow' })
      : undefined;

    if (!parsed?.ok) return undefined;

    const holds =
      editor.read.schema.element(
        editor.plugin(BaseBoardImagePlugin).schema.type
      )?.content?.allowedElementTypes ?? [];
    const blocks = parsed.slice.content.filter(
      (block) =>
        !(ElementApi.isElement(block) && editor.read.nodes.isEmpty(block))
    );
    const pictures = blocks.flatMap((block) =>
      ElementApi.isElement(block) &&
      holds.includes(block.type) &&
      typeof block.url === 'string'
        ? [block]
        : []
    );

    return pictures.length > 0 && pictures.length === blocks.length
      ? pictures
      : undefined;
  };
  const onPaste = (event: ClipboardEvent, rawTarget: EventTarget | null) => {
    const target = clipboardTarget(rawTarget);
    const onTarget = !!target && target === core.focusTarget.current;
    const onBoard =
      onTarget ||
      (!!hover &&
        editor.api.dom.hasEditableTarget(target) &&
        (host.contains(target) || target.contains(host)));

    if (!event.clipboardData || !onBoard) return;

    const data = event.clipboardData;
    const read = editor.api.dom.clipboard.readSlice(data);
    const holdsFiles = data.files.length > 0 && read.kind !== 'slice';

    if (holdsFiles && !onTarget) return;

    core.measure();

    const point = hover ? core.boardPointAt(hover) : core.viewCenter();
    const open = read.kind !== 'slice' && !core.editedShape();
    const pictures =
      open && core.writable() && editor.plugin(BaseBoardImagePlugin).installed
        ? picturesIn(data)
        : undefined;
    const takesFiles = open && core.takesPictureFiles();
    const fallbackFiles = takesFiles && pictures ? Array.from(data.files) : [];
    const pictureFiles = takesFiles && !pictures ? pastedUploadFiles(data) : [];

    if (pictures || pictureFiles.length > 0) {
      // native-override: board inserts pasted images and picture files as shapes instead of letting the editable paste them
      event.preventDefault();
      event.stopPropagation();
      if (pictures) core.landPictures(pictures, point, fallbackFiles);
      else core.landPictureFiles(pictureFiles, point);

      return;
    }

    const pasted =
      read.kind === 'slice'
        ? core.land(read.slice, hover ? core.boardPointAt(hover) : undefined)
        : onTarget &&
          !holdsFiles &&
          ((core.selectedShapes().length > 0 && core.paste(data)) ||
            (open &&
              data.getData('text/plain').trim() !== '' &&
              core.pasteNote(data, point)));

    if (!(pasted || onTarget)) return;
    // native-override: board already landed pasted content or owns focusTarget so paste must not leak into the outer document
    event.preventDefault();
    event.stopPropagation();
  };
  const onPointerMove = (event: PointerEvent) => {
    hover = { x: event.clientX, y: event.clientY };
  };
  const onPointerLeave = () => {
    hover = null;
  };

  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerleave', onPointerLeave);

  return {
    detach: () => {
      hover = null;
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerleave', onPointerLeave);
    },
    onClipboard: (
      kind: 'copy' | 'cut' | 'paste',
      event: ClipboardEvent,
      rawTarget: EventTarget | null
    ) => {
      if (kind === 'copy') onCopy(event, rawTarget);
      else if (kind === 'cut') onCut(event, rawTarget);
      else onPaste(event, rawTarget);
    },
  };
};
