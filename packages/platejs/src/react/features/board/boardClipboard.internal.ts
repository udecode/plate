import { ElementApi } from '../../../core';
import { usesAppleDOMHotkeys } from '../../../dom/plite-dom.internal';
import {
  BaseBoardImagePlugin,
  type BoardPlace,
} from '../../../features/board/lib';
import { readImageLink } from '../../../internal/plugin/imageLink';
import { pastedUploadFiles } from '../../../internal/plugin/pastedUploadFiles';
import type { BoardViewCore } from './boardView.internal';
import { activeElementOf } from './boardVoice.internal';

const CLIPBOARD_BRIDGE_TIMEOUT_MS = 150;

const clipboardLetterOf = (event: KeyboardEvent) => {
  if (event.key.length === 1 && /^[a-z]$/i.test(event.key)) {
    return event.key.toLowerCase();
  }
  if (/^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }

  return undefined;
};

const clipboardCommandOf = (
  event: KeyboardEvent
): 'copy' | 'cut' | 'paste' | null => {
  if (event.defaultPrevented || event.isComposing || event.altKey) return null;

  const apple = usesAppleDOMHotkeys(event);
  const hasMod = apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

  if (!hasMod) return null;

  const letter = clipboardLetterOf(event);

  if (letter === 'v') return 'paste';
  if (event.shiftKey) return null;
  if (letter === 'c') return 'copy';
  if (letter === 'x') return 'cut';

  return null;
};

export const attachBoardClipboard = (
  host: HTMLElement,
  core: BoardViewCore
) => {
  const { editor } = core;
  let bridge: HTMLDivElement | null = null;
  let bridgeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let savedRanges: Range[] = [];
  let hover: BoardPlace | null = null;

  const isBridgeTarget = (rawTarget: EventTarget | null) =>
    !!bridge &&
    (rawTarget === bridge ||
      (rawTarget instanceof Node && bridge.contains(rawTarget)) ||
      activeElementOf(host) === bridge ||
      host.ownerDocument.activeElement === bridge);

  const disarmBridge = (restoreFocus: boolean) => {
    const el = bridge;

    if (!el) return;
    bridge = null;

    const doc = host.ownerDocument;

    if (bridgeTimer !== null) {
      globalThis.clearTimeout(bridgeTimer);
      bridgeTimer = null;
    }

    const ranges = savedRanges;

    savedRanges = [];

    const stillOnBridge =
      activeElementOf(host) === el || doc.activeElement === el;
    const selection = doc.getSelection();

    if (
      selection &&
      ((selection.anchorNode && el.contains(selection.anchorNode)) ||
        (selection.focusNode && el.contains(selection.focusNode)))
    ) {
      selection.removeAllRanges();
      if (restoreFocus && stillOnBridge && ranges.length > 0) {
        for (const range of ranges) {
          if (
            range.startContainer.isConnected &&
            range.endContainer.isConnected
          ) {
            selection.addRange(range);
          }
        }
      }
    }

    el.remove();

    if (
      restoreFocus &&
      stillOnBridge &&
      core.focusTarget.current?.isConnected
    ) {
      core.focusTarget.current.focus({ preventScroll: true });
    }
  };

  // iOS Safari drops Cmd+V/C/X clipboard events when focus sits on a
  // non-editable element or an empty DOM selection. Temporarily focusing an
  // offscreen contenteditable bridge with inputmode="none" lets WebKit fire
  // the real clipboard event without opening the software keyboard or touching
  // the outer editor.
  const armBridge = (kind: 'copy' | 'cut' | 'paste') => {
    const doc = host.ownerDocument;
    const container = doc.body ?? doc.documentElement;

    if (!container) return;
    disarmBridge(false);

    const selection = doc.getSelection();

    savedRanges = selection
      ? Array.from({ length: selection.rangeCount }, (_, index) =>
          selection.getRangeAt(index).cloneRange()
        )
      : [];

    const el = doc.createElement('div');

    el.contentEditable = 'true';
    el.tabIndex = -1;
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-board-clipboard-bridge', '');
    el.setAttribute('inputmode', 'none');
    el.style.position = 'fixed';
    el.style.left = '0';
    el.style.top = '0';
    el.style.width = '1px';
    el.style.height = '1px';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    el.style.overflow = 'hidden';
    el.style.whiteSpace = 'pre';
    el.style.fontSize = '16px';
    el.textContent = ' ';
    container.append(el);
    bridge = el;
    el.focus({ preventScroll: true });

    if (selection) {
      const range = doc.createRange();

      range.selectNodeContents(el);
      if (kind === 'paste') range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    bridgeTimer = globalThis.setTimeout(() => {
      disarmBridge(true);
    }, CLIPBOARD_BRIDGE_TIMEOUT_MS);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const kind = clipboardCommandOf(event);

    if (!kind) return;

    const focusTarget = core.focusTarget.current;

    if (!focusTarget || activeElementOf(host) !== focusTarget) return;
    if (kind !== 'paste' && core.selectedShapes().length === 0) return;

    armBridge(kind);
  };

  // Firefox fires clipboard events at the body when a shape selection leaves
  // no DOM range, and Chromium and Firefox fire them at the start of a
  // document range that focus left for the board. The focused element names
  // the view they are for.
  const clipboardTarget = (rawTarget: EventTarget | null) => {
    if (isBridgeTarget(rawTarget)) return core.focusTarget.current;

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

  host.addEventListener('keydown', onKeyDown);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerleave', onPointerLeave);

  return {
    detach: () => {
      disarmBridge(false);
      hover = null;
      host.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerleave', onPointerLeave);
    },
    onClipboard: (
      kind: 'copy' | 'cut' | 'paste',
      event: ClipboardEvent,
      rawTarget: EventTarget | null
    ) => {
      const bridged = isBridgeTarget(rawTarget);

      try {
        if (kind === 'copy') onCopy(event, rawTarget);
        else if (kind === 'cut') onCut(event, rawTarget);
        else onPaste(event, rawTarget);
      } finally {
        if (bridged) disarmBridge(true);
      }
    },
  };
};
