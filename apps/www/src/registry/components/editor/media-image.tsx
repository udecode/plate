'use client';

import { cn } from 'cn';
import {
  AlignLeftIcon,
  AlignRightIcon,
  CropIcon,
  MinusIcon,
  PlusIcon,
  Scan,
  TextIcon,
} from 'lucide-react';
import { hasPlugin, select } from 'platejs';
import { startNativeBlockDrag } from 'platejs/dnd/react';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  resolveWindow,
} from 'platejs/dom';
import { useIsLocked } from 'platejs/lock/react';
import {
  type ImageCrop,
  type ImageElement as ImageElementNode,
  type ImageFocus,
  type ImageWrap,
  ImagePlugin,
  imageSet,
} from 'platejs/media';
import {
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useViewStore,
  type EditorElementProps,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { observeResize } from '@/registry/lib/resize-observer';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { MediaPreviewPlugin, openMediaPreview } from './media-preview-dialog';
import { MediaToolbar, useObjectSelected } from './media-toolbar';
import {
  mediaResizeHandleVariants,
  Resizable,
  ResizeHandle,
} from './resize-handle';

const DEFAULT_WRAP_MARGIN = 12;
const MAX_WRAP_MARGIN = 64;
const WRAP_MARGIN_STEP = 4;
const EMPTY_CROP: ImageCrop = { bottom: 0, left: 0, right: 0, top: 0 };
const DEFAULT_FOCUS: ImageFocus = { x: 50, y: 50 };
const MIN_CROP_VISIBLE = 10;
const MIN_IMAGE_WIDTH = 92;
const OBJECT_SELECTED_RING =
  'in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2';

const hasCustomFocus = (focus: ImageFocus | undefined): focus is ImageFocus =>
  focus !== undefined &&
  (Math.round(focus.x) !== 50 || Math.round(focus.y) !== 50);

const IMAGE_WRAP_COUNTS = new WeakMap<HTMLElement, number>();

const IMAGE_WRAP_CSS = `
[data-editor="true"][data-has-image-wrap="true"]::after {
  content: "";
  display: table;
  clear: both;
}
[data-editor="true"] [data-image-wrap] {
  z-index: 1;
}
[data-editor="true"] [data-image-block] {
  clear: both;
}
`;

type CropHandleDirection = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w';

const CROP_HANDLES: ReadonlyArray<{
  className: string;
  direction: CropHandleDirection;
  label: string;
}> = [
  {
    className: 'top-0 left-0 size-4 cursor-nwse-resize border-t-4 border-l-4',
    direction: 'nw',
    label: 'Crop top-left corner',
  },
  {
    className:
      'top-0 left-1/2 h-3 w-8 -translate-x-1/2 cursor-ns-resize border-t-4',
    direction: 'n',
    label: 'Crop top edge',
  },
  {
    className: 'top-0 right-0 size-4 cursor-nesw-resize border-t-4 border-r-4',
    direction: 'ne',
    label: 'Crop top-right corner',
  },
  {
    className:
      'top-1/2 right-0 h-8 w-3 -translate-y-1/2 cursor-ew-resize border-r-4',
    direction: 'e',
    label: 'Crop right edge',
  },
  {
    className:
      'right-0 bottom-0 size-4 cursor-nwse-resize border-r-4 border-b-4',
    direction: 'se',
    label: 'Crop bottom-right corner',
  },
  {
    className:
      'bottom-0 left-1/2 h-3 w-8 -translate-x-1/2 cursor-ns-resize border-b-4',
    direction: 's',
    label: 'Crop bottom edge',
  },
  {
    className:
      'bottom-0 left-0 size-4 cursor-nesw-resize border-b-4 border-l-4',
    direction: 'sw',
    label: 'Crop bottom-left corner',
  },
  {
    className:
      'top-1/2 left-0 h-8 w-3 -translate-y-1/2 cursor-ew-resize border-l-4',
    direction: 'w',
    label: 'Crop left edge',
  },
];

const hasActiveCrop = (crop: ImageCrop | undefined): crop is ImageCrop =>
  crop !== undefined &&
  (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0);

const getCropVisibleWidth = (crop: ImageCrop | undefined): number =>
  hasActiveCrop(crop) ? Math.max(1, 100 - crop.left - crop.right) : 100;

const parsePixelWidth = (
  width: number | string | undefined
): number | undefined => {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
    return width;
  }

  const trimmed = typeof width === 'string' ? width.trim() : undefined;

  if (trimmed?.endsWith('px')) {
    const px = Number.parseFloat(trimmed);

    if (Number.isFinite(px) && px > 0) return px;
  }

  return undefined;
};

const clampCroppedPixelWidth = (
  px: number,
  maxWidth: number | undefined
): number => {
  const floored = Math.max(MIN_IMAGE_WIDTH, Math.round(px));

  return maxWidth && maxWidth > 0 ? Math.min(maxWidth, floored) : floored;
};

const resolveCroppedWidth = ({
  currentWidth,
  maxWidth,
  naturalWidth,
  nextCrop,
  prevCrop,
  stageWidth,
}: {
  currentWidth: number | string | undefined;
  maxWidth: number | undefined;
  naturalWidth: number | undefined;
  nextCrop: ImageCrop | undefined;
  prevCrop: ImageCrop | undefined;
  stageWidth: number | undefined;
}): number | string | undefined => {
  const prevVisibleWidth = getCropVisibleWidth(prevCrop);
  const nextVisibleWidth = getCropVisibleWidth(nextCrop);

  if (Math.abs(nextVisibleWidth - prevVisibleWidth) < 0.05) {
    return currentWidth;
  }

  const scale = nextVisibleWidth / prevVisibleWidth;
  const currentPx = parsePixelWidth(currentWidth);

  if (currentPx !== undefined) {
    return clampCroppedPixelWidth(currentPx * scale, maxWidth);
  }

  const trimmed =
    typeof currentWidth === 'string' ? currentWidth.trim() : undefined;

  if (trimmed?.endsWith('%')) {
    const pct = Number.parseFloat(trimmed);

    if (Number.isFinite(pct) && pct > 0) {
      if (stageWidth && stageWidth > 0) {
        return clampCroppedPixelWidth(
          stageWidth * (nextVisibleWidth / 100),
          maxWidth
        );
      }

      const scaledPct =
        Math.round(Math.min(100, Math.max(1, pct * scale)) * 10) / 10;

      return `${scaledPct}%`;
    }
  }

  if (stageWidth && stageWidth > 0) {
    return clampCroppedPixelWidth(
      stageWidth * (nextVisibleWidth / 100),
      maxWidth
    );
  }

  if (
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    nextVisibleWidth < 100
  ) {
    return clampCroppedPixelWidth(
      naturalWidth * (nextVisibleWidth / 100),
      maxWidth
    );
  }

  return currentWidth;
};

const resolveCropStageWidth = (
  baseWidth: number | string | undefined,
  crop: ImageCrop | undefined,
  maxWidth: number | undefined
): number | string | undefined => {
  const visibleWidth = getCropVisibleWidth(crop);

  if (visibleWidth >= 100) return baseWidth;

  const basePx = parsePixelWidth(baseWidth);

  if (basePx !== undefined) {
    return clampCroppedPixelWidth(basePx / (visibleWidth / 100), maxWidth);
  }

  const trimmed = typeof baseWidth === 'string' ? baseWidth.trim() : undefined;

  if (trimmed?.endsWith('%')) {
    const pct = Number.parseFloat(trimmed);

    if (Number.isFinite(pct) && pct > 0) {
      const expanded = Math.min(
        100,
        Math.round((pct / (visibleWidth / 100)) * 10) / 10
      );

      return `${expanded}%`;
    }
  }

  return baseWidth;
};

const hasOpenModalDialog = (doc: Document) =>
  doc.querySelector(
    'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"]'
  ) !== null;

const clampCropEdge = (value: number, opposite: number) => {
  const maxEdge = Math.max(0, 100 - opposite - MIN_CROP_VISIBLE);

  return Math.round(Math.min(maxEdge, Math.max(0, value)) * 10) / 10;
};

const applyCropHandleDelta = (
  start: ImageCrop,
  direction: CropHandleDirection,
  dxPercent: number,
  dyPercent: number
): ImageCrop => ({
  bottom: direction.includes('s')
    ? clampCropEdge(start.bottom - dyPercent, start.top)
    : start.bottom,
  left: direction.includes('w')
    ? clampCropEdge(start.left + dxPercent, start.right)
    : start.left,
  right: direction.includes('e')
    ? clampCropEdge(start.right - dxPercent, start.left)
    : start.right,
  top: direction.includes('n')
    ? clampCropEdge(start.top + dyPercent, start.bottom)
    : start.top,
});

const resolveWrappedPixelWidth = (
  width: number | string | undefined,
  editableWidth: number | undefined,
  maxWidth: number | undefined
): number | undefined => {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
    return maxWidth
      ? Math.min(maxWidth, Math.max(MIN_IMAGE_WIDTH, width))
      : Math.max(MIN_IMAGE_WIDTH, width);
  }
  if (!editableWidth || editableWidth <= 0) return undefined;

  const trimmed = typeof width === 'string' ? width.trim() : undefined;

  if (trimmed?.endsWith('px')) {
    const px = Number.parseFloat(trimmed);

    if (Number.isFinite(px) && px > 0) {
      return maxWidth ? Math.min(maxWidth, Math.max(MIN_IMAGE_WIDTH, px)) : px;
    }
  }

  const percent = trimmed?.endsWith('%') ? Number.parseFloat(trimmed) : 50;
  const ratio = Number.isFinite(percent) && percent > 0 ? percent / 100 : 0.5;
  const computed = Math.round(editableWidth * ratio);

  return maxWidth
    ? Math.min(maxWidth, Math.max(MIN_IMAGE_WIDTH, computed))
    : Math.max(MIN_IMAGE_WIDTH, computed);
};

const getWrapElementStyle = (
  wrap: ImageWrap | undefined,
  wrapMargin: number,
  width: number | string | undefined,
  hasResolvedWrappedWidth: boolean
): React.CSSProperties => {
  if (!wrap) {
    return { clear: 'both' };
  }

  return {
    float: wrap,
    marginBottom: wrapMargin,
    ...(wrap === 'right'
      ? { marginLeft: wrapMargin }
      : { marginRight: wrapMargin }),
    maxWidth: '100%',
    position: 'relative',
    zIndex: 1,
    ...(hasResolvedWrappedWidth ? {} : { width: width ?? '50%' }),
  };
};

export function ImageElement(props: EditorElementProps<ImageElementNode>) {
  const editor = useEditor();

  if (hasPlugin(editor, MediaPreviewPlugin)) {
    return <PreviewableImageElement {...props} />;
  }

  return <ImageElementView {...props} previewOpen={false} />;
}

function PreviewableImageElement(props: EditorElementProps<ImageElementNode>) {
  const previewOpen = useViewStore(
    MediaPreviewPlugin,
    (state) => state.currentPreview !== null
  );

  return <ImageElementView {...props} previewOpen={previewOpen} />;
}

const readEditableContentWidth = (
  editor: ReturnType<typeof useEditor>
): number | undefined => {
  const editable = getEditableElement(editor);

  if (!editable) return undefined;

  const win = editable.ownerDocument.defaultView;
  const style = win?.getComputedStyle(editable);
  const paddingX = style
    ? (Number.parseFloat(style.paddingLeft) || 0) +
      (Number.parseFloat(style.paddingRight) || 0)
    : 0;
  const width = Math.round(editable.clientWidth - paddingX);

  return width > 0 ? width : undefined;
};

const createEditableWidthStore = (
  editor: ReturnType<typeof useEditor>,
  enabled: boolean
) => {
  let current: number | undefined;

  return {
    getSnapshot: () => current,
    subscribe: (onStoreChange: () => void) => {
      const update = () => {
        const next = enabled ? readEditableContentWidth(editor) : undefined;

        if (next !== current) {
          current = next;
          onStoreChange();
        }
      };

      update();

      if (!enabled) {
        return () => {};
      }

      const editable = getEditableElement(editor);

      if (!editable) return () => {};

      return observeResize(editable, update);
    },
  };
};

function useEditableWidth(
  editor: ReturnType<typeof useEditor>,
  enabled: boolean
) {
  const store = React.useMemo(
    () => createEditableWidthStore(editor, enabled),
    [editor, enabled]
  );

  return React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => undefined
  );
}

function ImageElementView({
  previewOpen,
  ...props
}: EditorElementProps<ImageElementNode> & { previewOpen: boolean }) {
  const locked = useIsLocked(props.nodeKey);
  const readOnly = useEditorReadOnly();
  const selected = useObjectSelected(props.nodeKey);
  const textAlign = getMediaTextAlign(props.element);
  const editor = useEditor();
  const [cropping, setCropping] = React.useState(false);
  const [draftCrop, setDraftCrop] = React.useState<ImageCrop>(EMPTY_CROP);
  const [draftFocus, setDraftFocus] = React.useState<ImageFocus>(DEFAULT_FOCUS);
  const [placingFocus, setPlacingFocus] = React.useState(false);
  const [measuredSize, setMeasuredSize] = React.useState<{
    height: number;
    width: number;
  } | null>(null);
  const cropStageRef = React.useRef<HTMLDivElement>(null);

  const canCrop = selected && !locked && !readOnly;

  if (cropping && !canCrop) {
    setCropping(false);
  }

  const isCropping = cropping && canCrop;

  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props,
    editor.userId
  );
  const { crop, focus, naturalHeight, naturalWidth, wrap, wrapMargin } =
    props.element;
  const isWrapped = wrap === 'left' || wrap === 'right';
  const effectiveWrapMargin = wrapMargin ?? DEFAULT_WRAP_MARGIN;
  const editableWidth = useEditableWidth(editor, isWrapped || isCropping);

  const hasNaturalSize =
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    typeof naturalHeight === 'number' &&
    Number.isFinite(naturalHeight) &&
    naturalHeight > 0;
  const intrinsicWidth = hasNaturalSize ? naturalWidth : measuredSize?.width;
  const intrinsicHeight = hasNaturalSize ? naturalHeight : measuredSize?.height;
  const hasIntrinsicRatio =
    typeof intrinsicWidth === 'number' &&
    intrinsicWidth > 0 &&
    typeof intrinsicHeight === 'number' &&
    intrinsicHeight > 0;
  const maxWrapWidth =
    isWrapped && editableWidth && editableWidth > 0
      ? Math.max(MIN_IMAGE_WIDTH, editableWidth - effectiveWrapMargin)
      : undefined;
  const resolvedWrappedWidth = isWrapped
    ? resolveWrappedPixelWidth(props.element.width, editableWidth, maxWrapWidth)
    : undefined;
  const displayWidth = isWrapped
    ? (resolvedWrappedWidth ?? '100%')
    : props.element.width;
  const cropStageWidth = isCropping
    ? resolveCropStageWidth(
        isWrapped ? resolvedWrappedWidth : props.element.width,
        crop,
        maxWrapWidth ?? editableWidth
      )
    : undefined;
  const wrapStyle = getWrapElementStyle(
    wrap,
    effectiveWrapMargin,
    props.element.width,
    resolvedWrappedWidth !== undefined
  );
  const openPreview =
    inert || !hasPlugin(editor, MediaPreviewPlugin) || isCropping
      ? undefined
      : () => {
          if (!editor.readOnly) {
            editor.update((tx) => {
              select(tx, {
                kind: 'node',
                keys: [props.nodeKey],
                mode: 'object',
              });
            });
          }
          resolveWindow(editor)?.getSelection()?.removeAllRanges();
          openMediaPreview(editor, props.nodeKey, props.element.url);
        };
  const handleImageDoubleClick = openPreview
    ? (event: React.MouseEvent<HTMLImageElement>) => {
        event.preventDefault();
        event.stopPropagation();
        openPreview();
      }
    : undefined;
  const handleImageClick = openPreview
    ? (event: React.MouseEvent<HTMLImageElement>) => {
        if (event.detail === 2 && !previewOpen) {
          event.preventDefault();
          event.stopPropagation();
          openPreview();
        }
      }
    : undefined;
  const handleImageMouseDown = openPreview
    ? (event: React.MouseEvent<HTMLImageElement>) => {
        if (event.detail >= 2) {
          event.preventDefault();
        }
      }
    : undefined;
  const committedHasCrop = hasActiveCrop(crop);
  const draftHasCrop = hasActiveCrop(draftCrop);
  const committedHasFocus = hasCustomFocus(focus);
  const draftHasFocus = hasCustomFocus(draftFocus);

  const startCrop = () => {
    if (inert || locked || readOnly) return;
    setDraftCrop(crop ?? EMPTY_CROP);
    setDraftFocus(focus ?? DEFAULT_FOCUS);
    setPlacingFocus(false);
    setCropping(true);
  };

  const commitCrop = (
    nextCrop: ImageCrop | undefined,
    nextFocus: ImageFocus | undefined
  ) => {
    const stageWidth = cropStageRef.current?.getBoundingClientRect().width;
    const nextWidth = resolveCroppedWidth({
      currentWidth: isWrapped
        ? (resolvedWrappedWidth ?? props.element.width)
        : props.element.width,
      maxWidth: maxWrapWidth ?? editableWidth,
      naturalWidth: intrinsicWidth,
      nextCrop,
      prevCrop: crop,
      stageWidth: stageWidth && stageWidth > 0 ? stageWidth : undefined,
    });

    editor.update(
      (tx) => {
        imageSet(
          tx,
          {
            crop: nextCrop,
            focus: nextFocus,
            ...(nextWidth !== props.element.width ? { width: nextWidth } : {}),
          },
          { at: props.nodeKey }
        );
      },
      { merge: false }
    );
    setCropping(false);
    setPlacingFocus(false);
    focusEditor(editor);
  };

  const applyCrop = () => {
    commitCrop(
      hasActiveCrop(draftCrop) ? draftCrop : undefined,
      hasCustomFocus(draftFocus) ? draftFocus : undefined
    );
  };

  const cancelCrop = () => {
    setCropping(false);
    setPlacingFocus(false);
    focusEditor(editor);
  };

  const resetCrop = () => {
    setDraftCrop(EMPTY_CROP);
    setDraftFocus(DEFAULT_FOCUS);
    commitCrop(undefined, undefined);
  };

  const onCropKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (isComposingKeyEvent(event)) return;

    const doc =
      cropStageRef.current?.ownerDocument ??
      getEditableElement(editor)?.ownerDocument ??
      document;
    const rawTarget = event.target;
    const scopeNode =
      rawTarget instanceof Node && rawTarget !== doc && rawTarget !== doc.body
        ? rawTarget
        : doc.activeElement;
    const scopeElement =
      scopeNode instanceof Element ? scopeNode : scopeNode?.parentElement;
    const editable = getEditableElement(editor);
    const cropStage = cropStageRef.current;
    const cropToolbar = scopeElement?.closest(
      '[data-slot="image-crop-toolbar"]'
    );
    const focusFellBackToDocument =
      (scopeNode === null ||
        scopeNode === doc ||
        scopeNode === doc.body ||
        scopeNode === doc.documentElement) &&
      !hasOpenModalDialog(doc);
    const insideScope =
      focusFellBackToDocument ||
      Boolean(cropToolbar) ||
      Boolean(scopeNode && cropStage?.contains(scopeNode)) ||
      Boolean(scopeNode && editable?.contains(scopeNode));

    if (!insideScope) return;

    if (event.key === 'Enter') {
      if (cropToolbar && scopeElement?.closest('button')) return;

      // native-override: Commit active image crop on Enter without splitting the block.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      commitCrop(
        hasActiveCrop(draftCrop) ? draftCrop : undefined,
        hasCustomFocus(draftFocus) ? draftFocus : undefined
      );
    } else if (event.key === 'Escape') {
      // native-override: Cancel active image crop on Escape and keep selection on the image.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setCropping(false);
      setPlacingFocus(false);
      focusEditor(editor);
    }
  });

  React.useEffect(() => {
    if (!isCropping) return undefined;

    const doc =
      cropStageRef.current?.ownerDocument ??
      getEditableElement(editor)?.ownerDocument ??
      document;
    const win = doc.defaultView ?? window;
    const active = doc.activeElement;

    if (
      active === null ||
      active === doc.body ||
      active === doc.documentElement
    ) {
      cropStageRef.current?.focus({ preventScroll: true });
    }

    win.addEventListener('keydown', onCropKeyDown, true);

    return () => {
      win.removeEventListener('keydown', onCropKeyDown, true);
    };
  }, [editor, isCropping]);

  const startCropHandleDrag = (
    direction: CropHandleDirection,
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    // native-override: Drag crop handles without starting native text selection or image drag.
    event.preventDefault();
    event.stopPropagation();

    const stage = cropStageRef.current;

    if (!stage) return;

    stage.focus({ preventScroll: true });

    const rect = stage.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const initialCrop = draftCrop;
    const win = stage.ownerDocument.defaultView ?? window;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dxPercent = ((moveEvent.clientX - startX) / rect.width) * 100;
      const dyPercent = ((moveEvent.clientY - startY) / rect.height) * 100;

      setDraftCrop(
        applyCropHandleDelta(initialCrop, direction, dxPercent, dyPercent)
      );
    };

    const stop = () => {
      win.removeEventListener('pointermove', onPointerMove);
      win.removeEventListener('pointerup', stop);
      win.removeEventListener('pointercancel', stop);
    };

    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', stop);
    win.addEventListener('pointercancel', stop);
  };

  const nudgeCropHandle = (
    direction: CropHandleDirection,
    event: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    const step = event.shiftKey ? 5 : 2;
    let dx = 0;
    let dy = 0;

    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;

    // native-override: Nudge focused crop handle bounds with arrow keys.
    event.preventDefault();
    event.stopPropagation();
    setDraftCrop((current) => applyCropHandleDelta(current, direction, dx, dy));
  };

  React.useLayoutEffect(() => {
    if (!isWrapped) return undefined;
    const editable = getEditableElement(editor);
    if (!editable) return undefined;
    const next = (IMAGE_WRAP_COUNTS.get(editable) ?? 0) + 1;
    IMAGE_WRAP_COUNTS.set(editable, next);
    editable.setAttribute('data-has-image-wrap', 'true');
    return () => {
      const count = (IMAGE_WRAP_COUNTS.get(editable) ?? 1) - 1;
      if (count <= 0) {
        IMAGE_WRAP_COUNTS.delete(editable);
        editable.removeAttribute('data-has-image-wrap');
      } else {
        IMAGE_WRAP_COUNTS.set(editable, count);
      }
    };
  }, [editor, isWrapped]);

  const setWrap = (nextWrap: ImageWrap | undefined) => {
    editor.update(
      (tx) => {
        imageSet(
          tx,
          nextWrap
            ? { wrap: nextWrap }
            : { wrap: undefined, wrapMargin: undefined },
          { at: props.nodeKey }
        );
      },
      { merge: false }
    );
  };

  const setWrapMargin = (nextMargin: number) => {
    const clamped = Math.min(MAX_WRAP_MARGIN, Math.max(0, nextMargin));

    editor.update(
      (tx) => {
        imageSet(tx, { wrapMargin: clamped }, { at: props.nodeKey });
      },
      { merge: false }
    );
  };

  const renderImage = () => {
    if (inert) {
      return (
        <PendingRemoteMediaCard label="Pending image" url={props.element.url} />
      );
    }

    const handleDragStart = (event: React.DragEvent<HTMLImageElement>) => {
      if (
        !startNativeBlockDrag(editor, event, props.element, {
          key: props.nodeKey,
        })
      ) {
        // native-override: Cancel browser drag when Plate declines dragging this image node.
        event.preventDefault();
      }
    };

    const handleImageLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
      if (hasNaturalSize) return;

      const { naturalHeight: loadedHeight, naturalWidth: loadedWidth } =
        event.currentTarget;

      if (loadedWidth > 0 && loadedHeight > 0) {
        setMeasuredSize({ height: loadedHeight, width: loadedWidth });
      }
    };

    if (isCropping) {
      const updateFocusFromPointer = (
        event: React.PointerEvent<HTMLDivElement>
      ) => {
        if (!placingFocus) return;
        const stage = cropStageRef.current;

        if (!stage) return;
        const rect = stage.getBoundingClientRect();

        if (rect.width <= 0 || rect.height <= 0) return;

        // native-override: Place focal point coordinates directly on the crop preview.
        event.preventDefault();
        event.stopPropagation();
        const x = Math.round(
          Math.max(
            0,
            Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)
          )
        );
        const y = Math.round(
          Math.max(
            0,
            Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)
          )
        );

        setDraftFocus({ x, y });
      };

      return (
        <div
          ref={cropStageRef}
          className={cn(
            'relative overflow-hidden rounded-sm select-none focus:outline-none',
            placingFocus && 'cursor-crosshair'
          )}
          data-editor-prevent-deselect=""
          data-slot="image-crop-stage"
          onPointerDown={updateFocusFromPointer}
          tabIndex={-1}
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Crop preview renders the document-owned full source image underneath interactive crop handles. */}
          <img
            alt={props.element.alt}
            className="block h-auto w-full max-w-full px-0"
            draggable={false}
            height={hasNaturalSize ? naturalHeight : undefined}
            src={props.element.url}
            width={hasNaturalSize ? naturalWidth : undefined}
            onLoad={handleImageLoad}
          />
          <div
            className="pointer-events-none absolute border border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.48)]"
            data-slot="image-crop-box"
            style={{
              bottom: `${draftCrop.bottom}%`,
              left: `${draftCrop.left}%`,
              right: `${draftCrop.right}%`,
              top: `${draftCrop.top}%`,
            }}
          >
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              <div className="border-r border-b border-white/35" />
              <div className="border-r border-b border-white/35" />
              <div className="border-b border-white/35" />
              <div className="border-r border-b border-white/35" />
              <div className="border-r border-b border-white/35" />
              <div className="border-b border-white/35" />
              <div className="border-r border-white/35" />
              <div className="border-r border-white/35" />
              <div />
            </div>

            {CROP_HANDLES.map((handle) => (
              <button
                key={handle.direction}
                aria-label={handle.label}
                className={cn(
                  'pointer-events-auto absolute z-10 border-white bg-transparent p-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] focus-visible:outline-2 focus-visible:outline-ring',
                  handle.className
                )}
                data-crop-handle={handle.direction}
                data-editor-prevent-deselect=""
                type="button"
                onKeyDown={(event) => nudgeCropHandle(handle.direction, event)}
                onPointerDown={(event) =>
                  startCropHandleDrag(handle.direction, event)
                }
              />
            ))}
          </div>
          {(placingFocus || draftHasFocus) && (
            <div
              aria-hidden
              className="pointer-events-none absolute z-20 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-black/45 shadow-md"
              data-slot="image-focal-dot"
              style={{ left: `${draftFocus.x}%`, top: `${draftFocus.y}%` }}
            >
              <span className="size-1.5 rounded-full bg-white" />
            </div>
          )}
        </div>
      );
    }

    if (committedHasCrop) {
      const visibleWidth = 100 - crop.left - crop.right;
      const visibleHeight = 100 - crop.top - crop.bottom;

      if (hasIntrinsicRatio) {
        return (
          <div
            className={cn(
              'relative w-full overflow-hidden rounded-sm',
              selected && OBJECT_SELECTED_RING,
              '[[data-editor-dragging]_&]:opacity-50'
            )}
            data-cropped="true"
            data-slot="image-crop-frame"
            style={{
              aspectRatio: `${(intrinsicWidth * visibleWidth) / (intrinsicHeight * visibleHeight)}`,
            }}
          >
            {/* oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- [P1 local-invariant] Cropped viewport renders the original user URL non-destructively while keeping native block drag and double-click preview. */}
            <img
              alt={props.element.alt}
              className="block max-w-none cursor-pointer px-0"
              draggable
              height={hasNaturalSize ? naturalHeight : undefined}
              src={props.element.url}
              style={{
                height: `${(100 / visibleHeight) * 100}%`,
                left: `${(-crop.left / visibleWidth) * 100}%`,
                position: 'absolute',
                top: `${(-crop.top / visibleHeight) * 100}%`,
                width: `${(100 / visibleWidth) * 100}%`,
              }}
              width={hasNaturalSize ? naturalWidth : undefined}
              onClick={handleImageClick}
              onDoubleClick={handleImageDoubleClick}
              onDragStart={handleDragStart}
              onLoad={handleImageLoad}
              onMouseDown={handleImageMouseDown}
            />
          </div>
        );
      }

      return (
        <div
          className={cn(
            'relative w-full overflow-hidden rounded-sm',
            selected && OBJECT_SELECTED_RING,
            '[[data-editor-dragging]_&]:opacity-50'
          )}
          data-cropped="true"
          data-slot="image-crop-frame"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- [P1 local-invariant] Fallback clip-path crop keeps the original URL intact until intrinsic dimensions load. */}
          <img
            alt={props.element.alt}
            className="block h-auto w-full max-w-full cursor-pointer object-cover px-0"
            draggable
            height={hasNaturalSize ? naturalHeight : undefined}
            src={props.element.url}
            style={{
              clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`,
            }}
            width={hasNaturalSize ? naturalWidth : undefined}
            onClick={handleImageClick}
            onDoubleClick={handleImageDoubleClick}
            onDragStart={handleDragStart}
            onLoad={handleImageLoad}
            onMouseDown={handleImageMouseDown}
          />
        </div>
      );
    }

    const focusStyle = focus
      ? { objectPosition: `${focus.x}% ${focus.y}%` }
      : undefined;

    return (
      // oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- [P1 local-invariant] The editor node owns a user URL, native draggable image that starts its block drag, composed ref, and resizable width.
      <img
        className={cn(
          'block h-auto w-full max-w-full cursor-pointer object-cover px-0',
          'rounded-sm',
          selected && OBJECT_SELECTED_RING,
          '[[data-editor-dragging]_&]:opacity-50'
        )}
        alt={props.element.alt}
        data-image-focus={focus ? `${focus.x},${focus.y}` : undefined}
        draggable
        height={hasNaturalSize ? naturalHeight : undefined}
        src={props.element.url}
        style={focusStyle}
        width={hasNaturalSize ? naturalWidth : undefined}
        onClick={handleImageClick}
        onDoubleClick={handleImageDoubleClick}
        onDragStart={handleDragStart}
        onLoad={handleImageLoad}
        onMouseDown={handleImageMouseDown}
      />
    );
  };

  const hasCrop = isCropping
    ? draftHasCrop || committedHasCrop || draftHasFocus || committedHasFocus
    : committedHasCrop || committedHasFocus;

  const cropToolbar = isCropping ? (
    <div className="flex items-center gap-1" data-slot="image-crop-toolbar">
      <Button
        aria-pressed={placingFocus}
        className={cn(placingFocus && 'bg-accent text-accent-foreground')}
        data-slot="image-focal-toggle"
        data-state={placingFocus ? 'on' : 'off'}
        size="sm"
        variant="ghost"
        onClick={() => setPlacingFocus((prev) => !prev)}
        onMouseDown={(event) => {
          // native-override: Keep the image selected while toggling focal point placement.
          event.preventDefault();
        }}
      >
        <Scan className="size-3.5" />
        Focus
      </Button>

      <Button
        size="sm"
        variant="default"
        onClick={applyCrop}
        onMouseDown={(event) => {
          // native-override: Keep the image selected while committing crop mode.
          event.preventDefault();
        }}
      >
        Apply
      </Button>

      <Button
        disabled={!hasCrop}
        size="sm"
        variant="ghost"
        onClick={resetCrop}
        onMouseDown={(event) => {
          // native-override: Keep the image selected while resetting crop bounds.
          event.preventDefault();
        }}
      >
        Reset crop
      </Button>

      <Button
        size="sm"
        variant="ghost"
        onClick={cancelCrop}
        onMouseDown={(event) => {
          // native-override: Keep the image selected while cancelling crop mode.
          event.preventDefault();
        }}
      >
        Cancel
      </Button>
    </div>
  ) : undefined;

  const layoutFooter = (
    <div
      className="mt-1 flex flex-wrap items-center gap-1 border-t border-border/60 pt-1"
      data-slot="image-layout-bar"
    >
      <div
        aria-label="Image text wrapping"
        className="flex items-center gap-0.5"
        role="group"
      >
        <Button
          aria-pressed={!isWrapped}
          className={cn(!isWrapped && 'bg-accent text-accent-foreground')}
          data-state={!isWrapped ? 'on' : 'off'}
          size="xs"
          variant="ghost"
          onClick={() => setWrap(undefined)}
          onMouseDown={(event) => {
            // native-override: Keep image node selection active when switching to block flow.
            event.preventDefault();
          }}
        >
          Block
        </Button>
        <Button
          aria-pressed={wrap === 'left'}
          className={cn(wrap === 'left' && 'bg-accent text-accent-foreground')}
          data-state={wrap === 'left' ? 'on' : 'off'}
          size="xs"
          variant="ghost"
          onClick={() => setWrap('left')}
          onMouseDown={(event) => {
            // native-override: Keep image node selection active when wrapping left.
            event.preventDefault();
          }}
        >
          <AlignLeftIcon className="size-3.5" />
          Wrap left
        </Button>
        <Button
          aria-pressed={wrap === 'right'}
          className={cn(wrap === 'right' && 'bg-accent text-accent-foreground')}
          data-state={wrap === 'right' ? 'on' : 'off'}
          size="xs"
          variant="ghost"
          onClick={() => setWrap('right')}
          onMouseDown={(event) => {
            // native-override: Keep image node selection active when wrapping right.
            event.preventDefault();
          }}
        >
          <AlignRightIcon className="size-3.5" />
          Wrap right
        </Button>
      </div>

      {isWrapped && (
        <>
          <Separator orientation="vertical" className="mx-0.5 h-4" />
          <div
            aria-label="Image wrap margin"
            className="flex items-center gap-0.5"
            role="group"
          >
            <Button
              aria-label="Decrease wrap margin"
              disabled={effectiveWrapMargin <= 0}
              size="icon-xs"
              variant="ghost"
              onClick={() =>
                setWrapMargin(effectiveWrapMargin - WRAP_MARGIN_STEP)
              }
              onMouseDown={(event) => {
                // native-override: Keep image selected while adjusting wrap margin.
                event.preventDefault();
              }}
            >
              <MinusIcon />
            </Button>
            <span
              className="min-w-8 text-center text-xs text-muted-foreground tabular-nums"
              data-slot="image-wrap-margin"
            >
              {effectiveWrapMargin}px
            </span>
            <Button
              aria-label="Increase wrap margin"
              disabled={effectiveWrapMargin >= MAX_WRAP_MARGIN}
              size="icon-xs"
              variant="ghost"
              onClick={() =>
                setWrapMargin(effectiveWrapMargin + WRAP_MARGIN_STEP)
              }
              onMouseDown={(event) => {
                // native-override: Keep image selected while adjusting wrap margin.
                event.preventDefault();
              }}
            >
              <PlusIcon />
            </Button>
          </div>
        </>
      )}
    </div>
  );

  return (
    <MediaToolbar
      actions={
        inert ? undefined : (
          <Button
            aria-pressed={committedHasCrop}
            className={cn(
              committedHasCrop && 'bg-accent text-accent-foreground'
            )}
            data-state={committedHasCrop ? 'on' : 'off'}
            size="sm"
            variant="ghost"
            onClick={startCrop}
            onMouseDown={(event) => {
              // native-override: Keep the image selected when entering crop mode.
              event.preventDefault();
            }}
          >
            <CropIcon className="size-3.5" />
            Crop
          </Button>
        )
      }
      disabled={previewOpen}
      footer={layoutFooter}
      inlineEdit={{
        ariaLabel: 'Alt text',
        icon: <TextIcon className="size-4" />,
        label: 'Alt text',
        onSave: (nextAlt) => {
          editor.update(
            (tx) => {
              imageSet(
                tx,
                { alt: nextAlt.trim() || undefined },
                { at: props.nodeKey }
              );
            },
            { merge: false }
          );
        },
        placeholder: 'Describe the image...',
        value: props.element.alt ?? '',
      }}
      keepOpen={isCropping}
      override={cropToolbar}
      plugin={ImagePlugin}
      selected={selected}
      onPreview={openPreview}
    >
      <EditorElement
        {...props}
        {...(isWrapped
          ? { 'data-image-wrap': wrap }
          : { 'data-image-block': '' })}
        className={cn('group/selected', isWrapped ? 'py-1' : 'py-2.5')}
        style={wrapStyle}
      >
        {isWrapped && (
          <style href="image-wrap" precedence="default">
            {IMAGE_WRAP_CSS}
          </style>
        )}
        <figure className="relative m-0 hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              align={isWrapped ? wrap : textAlign}
              maxWidth={maxWrapWidth ?? '100%'}
              minWidth={MIN_IMAGE_WIDTH}
              width={
                isCropping ? (cropStageWidth ?? displayWidth) : displayWidth
              }
              onResizeEnd={(width) =>
                editor.update(
                  (tx) => {
                    imageSet(tx, { width }, { at: props.nodeKey });
                  },
                  { merge: false }
                )
              }
            >
              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'left' })}
                direction="left"
                disabled={locked || isCropping}
              />
              <div data-ink-box="">{renderImage()}</div>
              <ResizeHandle
                className={mediaResizeHandleVariants({
                  direction: 'right',
                })}
                direction="right"
                disabled={locked || isCropping}
              />
            </Resizable>
          </div>
          <Caption
            align={isWrapped ? wrap : textAlign}
            className={isWrapped ? 'w-full!' : undefined}
            element={props.element}
          >
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
