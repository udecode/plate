import { BoardImagePlugin, type BoardPlace } from '..';
import {
  copySlice,
  createEditor,
  decodeSlice,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  pluginElementType,
  safeUrl,
  select,
  selectionOf,
  type Slice,
  SLICE_FORMAT,
  span,
} from '../../core';
import {
  usesAppleDOMHotkeys as isApple,
  isComposingKeyEvent,
  type Mounted,
  mountEditor,
  writeDataTransferFragment,
} from '../../dom';
import {
  collectNodeText,
  getBoardMemberTypes,
  readInstalledBoardNodeType,
} from '../boardGeometry.internal';
import type { BoardViewCore } from './boardViewTypes.internal';
import { activeElementOf } from './boardVoice.internal';
import {
  boardLetterOf,
  isDOMElement,
  isDOMNode,
  isElementFocused,
} from './boardWindow.internal';

const IMAGE_URL_RE =
  /^(?:https?:\/\/\S+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[?#]\S*)?|data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$/iu;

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

const pastedUploadFiles = ({
  files,
  types,
}: Readonly<{
  files?: ArrayLike<File> | null;
  types?: ArrayLike<string> | null;
}>) =>
  Array.from(types ?? []).includes('text/html') ? [] : Array.from(files ?? []);

const hasEditableTarget = (
  target: EventTarget | null
): target is globalThis.Node => {
  if (!isDOMNode(target)) return false;
  const el = isDOMElement(target) ? target : target.parentElement;

  return Boolean(
    el &&
    !el.closest('input, textarea, select, button, [data-board-toolbar]') &&
    el
      .closest('[contenteditable]')
      ?.matches('[data-editor="true"][contenteditable="true"]')
  );
};

const CLIPBOARD_BRIDGE_TIMEOUT_MS = 150;
const MODAL_CONTAINER_SELECTOR =
  'dialog, [role="dialog"][aria-modal="true"], [aria-modal="true"]';

type ClipboardKind = 'copy' | 'cut' | 'paste';

const clipboardCommandOf = (event: KeyboardEvent): ClipboardKind | null => {
  if (event.defaultPrevented || isComposingKeyEvent(event)) return null;

  const apple = isApple(event.view ?? undefined);
  const hasMod = apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

  if (!hasMod) return null;

  const letter = boardLetterOf(event);

  if (letter === 'v') {
    return !event.altKey || (apple && event.shiftKey) ? 'paste' : null;
  }
  if (event.altKey || event.shiftKey) return null;
  if (letter === 'c') return 'copy';
  if (letter === 'x') return 'cut';

  return null;
};

const resolveBridgeContainer = (
  host: HTMLElement
): Element | ShadowRoot | null => {
  const root = host.getRootNode();
  let outerEditable: HTMLElement | null = null;

  for (let node: HTMLElement | null = host; node; node = node.parentElement) {
    if (node.dataset.editor === 'true' || node.isContentEditable) {
      outerEditable = node;
    }
  }

  const aboveEditable = outerEditable?.parentElement ?? host.parentElement;
  const modal = aboveEditable?.closest<HTMLElement>(MODAL_CONTAINER_SELECTOR);

  if (modal) return modal;
  if (root.nodeType === 11 && 'host' in root) return root as ShadowRoot;

  return host.ownerDocument.body ?? host.ownerDocument.documentElement;
};

export const attachBoardClipboard = (
  host: HTMLElement,
  core: BoardViewCore
) => {
  const { editor } = core;
  let bridge: HTMLDivElement | null = null;
  let bridgeEditor: Editor | null = null;
  let bridgeMount: Mounted | null = null;
  let bridgeKind: ClipboardKind | null = null;
  let bridgeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let hover: BoardPlace | null = null;

  const ownsBridge = (rawTarget: EventTarget | null) =>
    !!bridge &&
    (rawTarget === bridge ||
      (isDOMNode(rawTarget) && bridge.contains(rawTarget)));

  const isBridgeFocused = () =>
    !!bridge &&
    (isElementFocused(bridge) ||
      activeElementOf(host) === bridge ||
      host.ownerDocument.activeElement === bridge);

  const isBridgeTarget = (rawTarget: EventTarget | null) =>
    ownsBridge(rawTarget) || isBridgeFocused();

  const disarmBridge = (restoreFocus: boolean) => {
    const el = bridge;

    if (!el) return;
    bridge = null;
    bridgeKind = null;

    if (bridgeTimer !== null) {
      globalThis.clearTimeout(bridgeTimer);
      bridgeTimer = null;
    }

    const stillOnBridge =
      isElementFocused(el) ||
      activeElementOf(host) === el ||
      host.ownerDocument.activeElement === el;

    bridgeMount?.destroy();
    bridgeMount = null;
    bridgeEditor?.destroy();
    bridgeEditor = null;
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
  // non-editable element. Focusing an offscreen contenteditable bridge with
  // inputmode="none" inside the board's own root tree lets WebKit dispatch the
  // clipboard event without mutating the document Selection.
  const armBridge = (kind: ClipboardKind) => {
    const container = resolveBridgeContainer(host);

    if (!container) return;
    disarmBridge(false);

    const el = host.ownerDocument.createElement('div');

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
    container.append(el);
    bridge = el;
    bridgeKind = kind;

    bridgeEditor = createEditor({
      initialSelection: {
        kind: 'text',
        range: kind === 'paste' ? span(1, 1) : span(1, 2),
      },
      initialValue: [{ children: [{ text: ' ' }], type: 'paragraph' }],
    });
    bridgeMount = mountEditor(el, bridgeEditor);
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('inputmode', 'none');
    el.focus({ preventScroll: true });
    bridgeEditor.update((tx) => {
      select(tx, kind === 'paste' ? span(1, 1) : span(1, 2));
    });
    bridgeMount.view.focus();

    bridgeTimer = globalThis.setTimeout(() => {
      disarmBridge(true);
    }, CLIPBOARD_BRIDGE_TIMEOUT_MS);
  };

  const isBridgeRepeatKey = (event: KeyboardEvent) =>
    event.repeat &&
    bridgeKind !== null &&
    clipboardCommandOf(event) === bridgeKind;

  const onClipboardKeyDown = (event: KeyboardEvent, target: Element) => {
    if (event.repeat) return;

    const kind = clipboardCommandOf(event);

    if (!kind) return;

    const focusTarget = core.focusTarget.current;

    if (
      !focusTarget ||
      target !== focusTarget ||
      activeElementOf(host) !== focusTarget
    ) {
      return;
    }
    if (kind === 'paste') {
      if (!core.writable()) return;
    } else {
      const shapes = core.selectedShapes();

      if (shapes.length === 0) return;
      if (kind === 'cut' && !core.canRemove(shapes.map(({ id }) => id))) {
        return;
      }
    }

    armBridge(kind);
  };

  // Firefox fires clipboard events at the body when a shape selection leaves
  // no DOM range, and Chromium and Firefox fire them at the start of a
  // document range that focus left for the board. The focused element names
  // the view they are for.
  const clipboardTarget = (rawTarget: EventTarget | null) => {
    if (isBridgeTarget(rawTarget)) return core.focusTarget.current;
    if (
      isDOMNode(rawTarget) &&
      rawTarget.parentElement?.closest('[data-board-toolbar]')
    ) {
      return null;
    }

    const active = activeElementOf(host);

    return active !== core.focusTarget.current && hasEditableTarget(rawTarget)
      ? rawTarget
      : active;
  };
  const onCopy = (
    event: ClipboardEvent,
    rawTarget: EventTarget | null
  ): boolean => {
    const target = clipboardTarget(rawTarget);

    if (
      !target ||
      target !== core.focusTarget.current ||
      !event.clipboardData ||
      core.selectedShapes().length === 0
    ) {
      return false;
    }
    // native-override: write selected board shapes to clipboardData instead of letting the browser copy an empty DOM range
    event.preventDefault();
    event.stopPropagation();
    const selectedSlice =
      core.slice(core.selectedShapes().map(({ id }) => id)) ??
      copySlice(editor);
    writeDataTransferFragment(editor, event.clipboardData, selectedSlice);
    return true;
  };
  const onCut = (
    event: ClipboardEvent,
    rawTarget: EventTarget | null
  ): boolean => {
    const shapes = core.selectedShapes();
    const target = clipboardTarget(rawTarget);
    const onTarget = !!target && target === core.focusTarget.current;
    const ids = shapes.map(({ id }) => id);

    if (
      !onTarget &&
      (ids.length === 0 || !hasEditableTarget(target) || !host.contains(target))
    ) {
      return false;
    }
    // native-override: board owns shape cut and blocks stale outer-document range cuts while its focus target is active
    event.preventDefault();
    event.stopPropagation();
    if (ids.length === 0 || !event.clipboardData || !core.canRemove(ids)) {
      return true;
    }
    const selectedSlice = core.slice(ids) ?? copySlice(editor);
    writeDataTransferFragment(editor, event.clipboardData, selectedSlice);
    core.commit({ ids, kind: 'remove' });
    return true;
  };
  const picturesIn = (data: DataTransfer) => {
    const link = readImageLink(editor, data.getData('text/plain'));

    if (link) return [link];

    const html = data.getData('text/html');
    const parsedSlice = html
      ? decodeSlice(editor, new Map([['text/html', html]]))
      : null;

    if (!parsedSlice) return undefined;

    const imageSpec =
      editor.state.schema.nodes[
        pluginElementType(editor, BoardImagePlugin) ?? BoardImagePlugin.key
      ];
    const holds =
      typeof imageSpec?.content === 'string'
        ? imageSpec.content
            .replace(/[()*+?]/gu, ' ')
            .split(/[\s|]+/u)
            .filter(Boolean)
        : ['img', 'image', 'upload'];
    const installedImageType = hasPlugin(editor, 'img')
      ? pluginElementType(editor, 'img')
      : hasPlugin(editor, 'image')
        ? pluginElementType(editor, 'image')
        : undefined;
    const isPictureBlock = (
      block: unknown
    ): block is ElementNode & { readonly url: string } =>
      isElementNode(block) &&
      holds.includes(block.type) &&
      typeof block.url === 'string';
    const blocks = parsedSlice.value.children.filter(
      (block) =>
        isPictureBlock(block) ||
        !(isElementNode(block) && collectNodeText(block).length === 0)
    );
    const pictures = blocks.flatMap((block) => {
      if (!isPictureBlock(block)) return [];
      const nextType =
        installedImageType &&
        (block.type === 'img' || block.type === 'image') &&
        block.type !== installedImageType
          ? installedImageType
          : block.type;

      return [nextType === block.type ? block : { ...block, type: nextType }];
    });

    return pictures.length > 0 && pictures.length === blocks.length
      ? pictures
      : undefined;
  };
  const decodeBoardHtmlSlice = (data: DataTransfer): Slice | undefined => {
    const html = data.getData('text/html');

    if (!html || !html.includes('data-editor-html-board')) return undefined;
    const parsedSlice = decodeSlice(editor, new Map([['text/html', html]]));

    if (!parsedSlice) return undefined;

    const memberTypes = new Set(getBoardMemberTypes(editor));
    const shapes = parsedSlice.value.children.filter(
      (node): node is ElementNode =>
        isElementNode(node) && memberTypes.has(node.type)
    );

    if (shapes.length === 0) return undefined;

    return {
      openEnd: 0,
      openStart: 0,
      value: { children: shapes },
    };
  };
  const onPaste = (
    event: ClipboardEvent,
    rawTarget: EventTarget | null
  ): boolean => {
    const target = clipboardTarget(rawTarget);
    const onTarget = !!target && target === core.focusTarget.current;
    const onBoard =
      onTarget ||
      (!!hover &&
        hasEditableTarget(target) &&
        (host.contains(target) || target.contains(host)));

    if (!event.clipboardData || !onBoard) return false;

    const data = event.clipboardData;
    const dataMap = readDataTransferMap(data);
    const decoded = dataMap.has(SLICE_FORMAT)
      ? decodeSlice(editor, dataMap)
      : null;
    const boardHtmlSlice =
      !decoded && !data.files.length ? decodeBoardHtmlSlice(data) : undefined;
    const resolvedSlice = decoded ?? boardHtmlSlice ?? null;
    const holdsFiles = data.files.length > 0;
    if (holdsFiles && resolvedSlice !== null && !data.getData(SLICE_FORMAT)) {
      if (!onTarget) return false;
      // native-override: mixed file and embedded HTML cannot safely replace a shape selection.
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (holdsFiles && !onTarget) return false;

    core.measure();

    const point = hover ? core.boardPointAt(hover) : core.viewCenter();
    const open = resolvedSlice === null && !core.editedShape();
    const pictures =
      open && core.writable() && hasPlugin(editor, BoardImagePlugin)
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

      return true;
    }

    const hasPlainText = data.getData('text/plain').trim() !== '';
    const hasNonBlankPayload =
      hasPlainText ||
      data.getData('text/html').trim() !== '' ||
      Array.from(data.types ?? []).some(
        (type) =>
          type !== 'text/plain' &&
          type !== 'text/html' &&
          Boolean(data.getData(type))
      );
    const pasted =
      resolvedSlice !== null
        ? core.land(resolvedSlice, hover ? core.boardPointAt(hover) : undefined)
        : onTarget &&
          !holdsFiles &&
          hasNonBlankPayload &&
          ((open && hasPlainText && core.pasteNote(data, point)) ||
            (core.selectedShapes().length > 0 && core.paste(data)));

    if (!pasted && !onTarget && (!open || selectionOf(editor))) {
      return false;
    }
    // native-override: a hovered board without a text caret has no document paste target.
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const onPointerMove = (event: PointerEvent) => {
    hover = { x: event.clientX, y: event.clientY };
  };
  const onPointerLeave = () => {
    hover = null;
  };

  host.addEventListener('pointerdown', onPointerMove, true);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerleave', onPointerLeave);

  return {
    detach: () => {
      disarmBridge(false);
      hover = null;
      host.removeEventListener('pointerdown', onPointerMove, true);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerleave', onPointerLeave);
    },
    disarmBridge,
    isBridgeRepeatKey,
    onClipboard: (
      kind: ClipboardKind,
      event: ClipboardEvent,
      rawTarget: EventTarget | null
    ): boolean => {
      const bridged = isBridgeTarget(rawTarget);

      try {
        if (kind === 'copy') return onCopy(event, rawTarget);
        if (kind === 'cut') return onCut(event, rawTarget);
        return onPaste(event, rawTarget);
      } finally {
        if (bridged) disarmBridge(true);
      }
    },
    onClipboardKeyDown,
    ownsBridge,
  };
};
