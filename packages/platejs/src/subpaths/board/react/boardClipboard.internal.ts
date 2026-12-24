import {
  type ContentSlice,
  contentSliceFromJSON,
  type ElementNode,
  hasPlugin,
  isElementNode,
  htmlParseSlice,
  nodesIsEmpty,
  pluginElementType,
  selectionGet,
} from '../../../core';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardStrokePlugin,
  BaseBoardTextPlugin,
  type BoardPlace,
} from '../../../features/board';
import {
  decodeBoardArrowAttributes,
  decodeBoardFrameAttributes,
  decodeBoardShapeAttributes,
  decodeBoardStrokeAttributes,
  decodeBoardTextAttributes,
} from '../../../features/board/boardHtml.internal';
import {
  BOARD_ARROW_STYLES,
  BOARD_GEO_STYLES,
  BOARD_NOTE_STYLES,
  BOARD_STROKE_STYLES,
  BOARD_TEXT_STYLES,
  decodeBoardStyleAttributes,
} from '../../../features/board/boardStyle.internal';
import {
  captureDOMSelection,
  clearEditableDOMSelection,
  type DOMSelectionSnapshot,
  hasEditableTarget,
  isComposingKeyEvent,
  isDOMNode,
  isElementFocused,
  pastedUploadFiles,
  readImageLink,
  readSliceFromClipboard,
  usesAppleDOMHotkeys,
  writeEditableDOMSelection,
  writeSelectionToClipboard,
} from './boardCompat.internal';
import type { BoardViewCore } from './boardView.internal';
import { activeElementOf } from './boardVoice.internal';
import { boardLetterOf } from './boardWindow.internal';

const CLIPBOARD_BRIDGE_TIMEOUT_MS = 150;
const MODAL_CONTAINER_SELECTOR =
  'dialog, [role="dialog"][aria-modal="true"], [aria-modal="true"]';

type ClipboardKind = 'copy' | 'cut' | 'paste';

const clipboardCommandOf = (event: KeyboardEvent): ClipboardKind | null => {
  if (event.defaultPrevented || isComposingKeyEvent(event)) return null;

  const apple = usesAppleDOMHotkeys(event);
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
  let bridgeKind: ClipboardKind | null = null;
  let bridgeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let savedSelection: DOMSelectionSnapshot | null = null;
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

    const previousSelection = savedSelection;

    savedSelection = null;

    const stillOnBridge =
      isElementFocused(el) ||
      activeElementOf(host) === el ||
      host.ownerDocument.activeElement === el;

    clearEditableDOMSelection(el, {
      policy: 'owned',
      restore: restoreFocus && stillOnBridge ? previousSelection : null,
    });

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
  // offscreen contenteditable bridge with inputmode="none" in the board's own
  // root tree (outside the outer editable) lets WebKit fire the real clipboard
  // event without opening the software keyboard or crossing modal/Shadow DOM
  // boundaries.
  const armBridge = (kind: ClipboardKind) => {
    const container = resolveBridgeContainer(host);

    if (!container) return;
    disarmBridge(false);

    const root = container.getRootNode();
    const tree =
      root.nodeType === 9 || root.nodeType === 11
        ? (root as Document | ShadowRoot)
        : host.ownerDocument;

    savedSelection = captureDOMSelection(tree);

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
    el.textContent = ' ';
    container.append(el);
    bridge = el;
    bridgeKind = kind;
    el.focus({ preventScroll: true });

    writeEditableDOMSelection(
      el,
      {
        anchor: [el, 0],
        focus: [el, kind === 'paste' ? 0 : el.childNodes.length],
      },
      { policy: 'focused' }
    );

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

    return active !== core.focusTarget.current &&
      hasEditableTarget(editor, rawTarget)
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
    writeSelectionToClipboard(editor, event.clipboardData);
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
      (ids.length === 0 ||
        !hasEditableTarget(editor, target) ||
        !host.contains(target))
    ) {
      return false;
    }
    // native-override: board owns shape cut and blocks stale outer-document range cuts while its focus target is active
    event.preventDefault();
    event.stopPropagation();
    if (ids.length === 0 || !event.clipboardData || !core.canRemove(ids)) {
      return true;
    }
    writeSelectionToClipboard(editor, event.clipboardData);
    core.commit({ ids, kind: 'remove' });
    return true;
  };
  const picturesIn = (data: DataTransfer) => {
    const link = readImageLink(editor, data.getData('text/plain'));

    if (link) return [link];

    const html = data.getData('text/html');
    const parsed = html
      ? htmlParseSlice(editor, html, { lossPolicy: 'allow' })
      : undefined;

    if (!parsed?.ok || !parsed.slice) return undefined;

    const imageSpec = editor.state.schema.element(
      pluginElementType(editor, BaseBoardImagePlugin) ??
        BaseBoardImagePlugin.key
    ) as
      | {
          readonly content?:
            | string
            | { readonly allowedElementTypes?: readonly string[] };
        }
      | undefined;
    const holds =
      typeof imageSpec?.content === 'object' &&
      Array.isArray(imageSpec.content?.allowedElementTypes)
        ? imageSpec.content.allowedElementTypes
        : typeof imageSpec?.content === 'string'
          ? imageSpec.content.split(/[\s|]+/u).filter(Boolean)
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
    const blocks = parsed.slice.content.filter(
      (block: unknown) =>
        isPictureBlock(block) ||
        !(isElementNode(block) && nodesIsEmpty(editor, block))
    );
    const pictures = blocks.flatMap((block: unknown) => {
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
  const decodeBoardHtmlSlice = (
    data: DataTransfer
  ): ContentSlice | undefined => {
    const html = data.getData('text/html');

    if (!html || !html.includes('data-editor-html-board')) return undefined;
    const htmlDoc = host.ownerDocument.implementation?.createHTMLDocument('');
    if (!htmlDoc?.body) return undefined;
    htmlDoc.body.innerHTML = html;
    const candidates = Array.from(
      htmlDoc.body.querySelectorAll<HTMLElement>('[data-editor-html-board]')
    ).filter((el) => !el.parentElement?.closest('[data-editor-html-board]'));

    if (candidates.length === 0) return undefined;

    const noop = () => {};
    const styleCtx = { preserve: noop, report: noop } as const;
    const installedImageType = hasPlugin(editor, 'img')
      ? pluginElementType(editor, 'img')
      : hasPlugin(editor, 'image')
        ? pluginElementType(editor, 'image')
        : undefined;
    const parseShapeBlocks = (innerHtml: string): readonly ElementNode[] => {
      if (!innerHtml.trim()) {
        return [{ children: [{ text: '' }], type: 'paragraph' }];
      }
      const parsed = htmlParseSlice(editor, innerHtml, {
        lossPolicy: 'allow',
      });

      if (!parsed?.ok || !parsed.slice || parsed.slice.content.length === 0) {
        return [{ children: [{ text: '' }], type: 'paragraph' }];
      }

      const blocks: ElementNode[] = [];

      for (const item of parsed.slice.content) {
        if (isElementNode(item)) blocks.push(item);
        else blocks.push({ children: [item], type: 'paragraph' });
      }

      return blocks.length > 0
        ? blocks
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    };

    const shapes: ElementNode[] = [];

    for (const el of candidates) {
      const kind = el.getAttribute('data-editor-html-board');

      if (kind === 'note') {
        const shape = hasPlugin(editor, BaseBoardNotePlugin)
          ? decodeBoardShapeAttributes(el)
          : undefined;

        if (!shape) continue;
        shapes.push({
          ...BOARD_NOTE_STYLES,
          ...shape,
          ...decodeBoardStyleAttributes(el, BOARD_NOTE_STYLES, styleCtx),
          children: parseShapeBlocks(el.innerHTML),
          type:
            pluginElementType(editor, BaseBoardNotePlugin) ??
            BaseBoardNotePlugin.key,
        });
      } else if (kind === 'text') {
        const shape = hasPlugin(editor, BaseBoardTextPlugin)
          ? decodeBoardTextAttributes(el)
          : undefined;

        if (!shape) continue;
        shapes.push({
          ...BOARD_TEXT_STYLES,
          ...shape,
          ...decodeBoardStyleAttributes(el, BOARD_TEXT_STYLES, styleCtx),
          children: parseShapeBlocks(el.innerHTML),
          type:
            pluginElementType(editor, BaseBoardTextPlugin) ??
            BaseBoardTextPlugin.key,
        });
      } else if (kind === 'geo') {
        const shape = hasPlugin(editor, BaseBoardGeoPlugin)
          ? decodeBoardShapeAttributes(el)
          : undefined;

        if (!shape) continue;
        const rawGeo = el.getAttribute('data-editor-html-board-geo');
        const geo =
          rawGeo === 'diamond' ||
          rawGeo === 'ellipse' ||
          rawGeo === 'rectangle' ||
          rawGeo === 'triangle'
            ? rawGeo
            : undefined;

        shapes.push({
          ...BOARD_GEO_STYLES,
          ...shape,
          ...decodeBoardStyleAttributes(el, BOARD_GEO_STYLES, styleCtx),
          ...(geo ? { geo } : {}),
          children: parseShapeBlocks(el.innerHTML),
          type:
            pluginElementType(editor, BaseBoardGeoPlugin) ??
            BaseBoardGeoPlugin.key,
        });
      } else if (kind === 'image') {
        const shape = hasPlugin(editor, BaseBoardImagePlugin)
          ? decodeBoardShapeAttributes(el)
          : undefined;

        if (!shape) continue;
        const parsed = el.innerHTML.trim()
          ? htmlParseSlice(editor, el.innerHTML, { lossPolicy: 'allow' })
          : undefined;
        const rawPic = parsed?.ok
          ? parsed.slice?.content.find(
              (item: unknown) =>
                isElementNode(item) && typeof item.url === 'string'
            )
          : undefined;
        const pic =
          rawPic && isElementNode(rawPic)
            ? installedImageType &&
              (rawPic.type === 'img' || rawPic.type === 'image') &&
              rawPic.type !== installedImageType
              ? { ...rawPic, type: installedImageType }
              : rawPic
            : undefined;

        shapes.push({
          ...shape,
          children: pic ? [pic] : [{ text: '' }],
          type:
            pluginElementType(editor, BaseBoardImagePlugin) ??
            BaseBoardImagePlugin.key,
        });
      } else if (kind === 'arrow') {
        const arrow = hasPlugin(editor, BaseBoardArrowPlugin)
          ? decodeBoardArrowAttributes(el)
          : undefined;

        if (!arrow) continue;
        shapes.push({
          ...BOARD_ARROW_STYLES,
          ...arrow,
          ...decodeBoardStyleAttributes(el, BOARD_ARROW_STYLES, styleCtx),
          children: parseShapeBlocks(el.innerHTML),
          type:
            pluginElementType(editor, BaseBoardArrowPlugin) ??
            BaseBoardArrowPlugin.key,
        });
      } else if (kind === 'frame') {
        const frame = hasPlugin(editor, BaseBoardFramePlugin)
          ? decodeBoardFrameAttributes(el)
          : undefined;

        if (!frame) continue;
        shapes.push({
          ...frame,
          children: [{ text: '' }],
          type:
            pluginElementType(editor, BaseBoardFramePlugin) ??
            BaseBoardFramePlugin.key,
        });
      } else if (kind === 'stroke') {
        const stroke = hasPlugin(editor, BaseBoardStrokePlugin)
          ? decodeBoardStrokeAttributes(el)
          : undefined;

        if (!stroke) continue;
        shapes.push({
          ...BOARD_STROKE_STYLES,
          ...stroke,
          ...decodeBoardStyleAttributes(el, BOARD_STROKE_STYLES, styleCtx),
          children: [{ text: '' }],
          type:
            pluginElementType(editor, BaseBoardStrokePlugin) ??
            BaseBoardStrokePlugin.key,
        });
      }
    }

    if (shapes.length === 0) return undefined;

    return contentSliceFromJSON({
      content: shapes,
      openEnd: 0,
      openStart: 0,
    });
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
        hasEditableTarget(editor, target) &&
        (host.contains(target) || target.contains(host)));

    if (!event.clipboardData || !onBoard) return false;

    const data = event.clipboardData;
    const rawRead = readSliceFromClipboard(editor, data);
    const boardHtmlSlice =
      rawRead.kind !== 'slice' && !data.files.length
        ? decodeBoardHtmlSlice(data)
        : undefined;
    const read = boardHtmlSlice
      ? ({ kind: 'slice', slice: boardHtmlSlice } as const)
      : rawRead;
    const holdsFiles = data.files.length > 0;
    if (
      holdsFiles &&
      read.kind === 'slice' &&
      !data.getData('application/x-editor-fragment')
    ) {
      if (!onTarget) return false;
      // native-override: mixed file and embedded HTML cannot safely replace a shape selection.
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (holdsFiles && !onTarget) return false;

    core.measure();

    const point = hover ? core.boardPointAt(hover) : core.viewCenter();
    const open = read.kind !== 'slice' && !core.editedShape();
    const pictures =
      open && core.writable() && hasPlugin(editor, BaseBoardImagePlugin)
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

    const pasted =
      read.kind === 'slice' && 'slice' in read
        ? core.land(read.slice, hover ? core.boardPointAt(hover) : undefined)
        : onTarget &&
          !holdsFiles &&
          ((open &&
            data.getData('text/plain').trim() !== '' &&
            core.pasteNote(data, point)) ||
            (core.selectedShapes().length > 0 && core.paste(data)));

    if (!pasted && !onTarget && (!open || selectionGet(editor))) {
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
