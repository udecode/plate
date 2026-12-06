'use client';

import { cn } from 'cn';
import { useIsLocked } from 'platejs/lock/react';
import {
  DEFAULT_IMAGE_WRAP_MARGIN,
  type ImageCrop,
  type ImageWrapMode,
  normalizeImageCrop,
} from 'platejs/media';
import { ImagePlugin } from 'platejs/media/react';
import {
  EditorElement,
  useEditor,
  useEditorFocused,
  useElementSelected,
  usePath,
  useViewStore,
  type EditorElementProps,
} from 'platejs/react';
import * as React from 'react';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { MediaPreviewPlugin } from './media-preview-dialog';
import { MediaToolbar } from './media-toolbar';
import {
  mediaResizeHandleVariants,
  Resizable,
  ResizeHandle,
} from './resize-handle';

const EMPTY_CROP: ImageCrop = { bottom: 0, left: 0, right: 0, top: 0 };
const MIN_CROP_VISIBLE = 10;

const IMAGE_WRAP_CSS = `
[data-editor="true"]:has([data-wrap-mode="wrap"])::after {
  content: "";
  display: table;
  clear: both;
}
.editor-draggable:has(> .editor-blockWrapper > [data-wrap-mode="wrap"]) {
  z-index: 1;
}
.editor-draggable:has(> .editor-blockWrapper > [data-wrap-mode="wrap"]) > .editor-blockWrapper,
.editor-draggable:has(> .editor-blockWrapper > [data-wrap-mode="wrap"]) ~ .editor-draggable > .editor-blockWrapper {
  display: block;
}
.editor-draggable:has(> .editor-blockWrapper > [data-wrap-mode="break"]),
.editor-draggable:has(> .editor-blockWrapper > [data-wrap-mode="inline"]) {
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

const clampCropEdge = (value: number, opposite: number) =>
  Math.round(
    Math.min(100 - opposite - MIN_CROP_VISIBLE, Math.max(0, value)) * 10
  ) / 10;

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

const getWrapElementStyle = (
  wrapMode: ImageWrapMode | undefined,
  wrapSide: 'left' | 'right',
  wrapMargin: number,
  width: number | string | undefined
): React.CSSProperties | undefined => {
  if (!wrapMode) return undefined;

  if (wrapMode === 'wrap') {
    return {
      float: wrapSide,
      marginBottom: wrapMargin,
      ...(wrapSide === 'right'
        ? { marginLeft: wrapMargin }
        : { marginRight: wrapMargin }),
      maxWidth: '100%',
      position: 'relative',
      zIndex: 1,
      ...(typeof width === 'number' ? {} : { width: width ?? '50%' }),
    };
  }
  if (wrapMode === 'break') {
    return {
      clear: 'both',
      marginBottom: wrapMargin,
      marginTop: wrapMargin,
    };
  }
  if (wrapMode === 'inline') {
    return { clear: 'both' };
  }
  if (wrapMode === 'behind') {
    return {
      marginBottom: wrapMargin,
      marginTop: wrapMargin,
      position: 'relative',
      zIndex: 0,
    };
  }

  return {
    marginBottom: wrapMargin,
    marginTop: wrapMargin,
    position: 'relative',
    zIndex: 20,
  };
};

export function ImageElement(props: EditorElementProps<typeof ImagePlugin>) {
  const editor = useEditor();

  if (editor.plugin(MediaPreviewPlugin).installed) {
    return <PreviewableImageElement {...props} />;
  }

  return <ImageElementView {...props} previewOpen={false} />;
}

function PreviewableImageElement(
  props: EditorElementProps<typeof ImagePlugin>
) {
  const previewOpen = useViewStore(
    MediaPreviewPlugin,
    (state) => state.currentPreview !== null
  );

  return <ImageElementView {...props} previewOpen={previewOpen} />;
}

function ImageElementView({
  previewOpen,
  ...props
}: EditorElementProps<typeof ImagePlugin> & { previewOpen: boolean }) {
  const path = usePath();
  const locked = useIsLocked(path);
  const focused = useEditorFocused();
  const selected = useElementSelected({ mode: 'object' });
  const textAlign = getMediaTextAlign(props.element);
  const editor = useEditor();
  const [cropping, setCropping] = React.useState(false);
  const [draftCrop, setDraftCrop] = React.useState<ImageCrop>(EMPTY_CROP);
  const [measuredSize, setMeasuredSize] = React.useState<{
    height: number;
    width: number;
  } | null>(null);
  const cropStageRef = React.useRef<HTMLDivElement>(null);

  if (cropping && (!selected || locked)) {
    setCropping(false);
  }

  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props.attributes,
    editor.userId
  );
  const { crop, naturalHeight, naturalWidth, wrapMargin, wrapMode } =
    props.element;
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
  const effectiveWrapMargin = wrapMargin ?? DEFAULT_IMAGE_WRAP_MARGIN;
  const wrapSide =
    textAlign === 'right' || textAlign === 'end' ? 'right' : 'left';
  const isWrapped = wrapMode === 'wrap';
  const wrapStyle = getWrapElementStyle(
    wrapMode,
    wrapSide,
    effectiveWrapMargin,
    props.element.width
  );
  const preview = editor.plugin(MediaPreviewPlugin);
  const openPreview =
    inert || !preview.installed || cropping
      ? undefined
      : () => {
          preview.api.open(path, props.element.url);
        };
  const committedHasCrop = hasActiveCrop(crop);
  const draftHasCrop = hasActiveCrop(draftCrop);
  const editableWidth = isWrapped
    ? editor.api.dom.editable()?.clientWidth
    : undefined;

  const startCrop = () => {
    if (inert || locked) return;
    setDraftCrop(crop ?? EMPTY_CROP);
    setCropping(true);
  };

  const commitCrop = (nextCrop: ImageCrop | undefined) => {
    editor.update((tx) => {
      tx.history.isolate();
      tx.plugin(ImagePlugin).set({ crop: nextCrop }, { at: path });
    });
    setCropping(false);
    editor.api.dom.focus();
  };

  const applyCrop = () => {
    commitCrop(normalizeImageCrop(draftCrop));
  };

  const cancelCrop = () => {
    setCropping(false);
    editor.api.dom.focus();
  };

  const resetCrop = () => {
    setDraftCrop(EMPTY_CROP);
    commitCrop(undefined);
  };

  React.useEffect(() => {
    if (!cropping) return undefined;

    const doc =
      cropStageRef.current?.ownerDocument ??
      editor.api.dom.editable()?.ownerDocument ??
      document;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        // native-override: Commit active image crop on Enter without splitting the block.
        event.preventDefault();
        event.stopPropagation();
        const nextCrop = normalizeImageCrop(draftCrop);

        editor.update((tx) => {
          tx.history.isolate();
          tx.plugin(ImagePlugin).set({ crop: nextCrop }, { at: path });
        });
        setCropping(false);
        editor.api.dom.focus();
      } else if (event.key === 'Escape') {
        // native-override: Cancel active image crop on Escape and keep selection on the image.
        event.preventDefault();
        event.stopPropagation();
        setCropping(false);
        editor.api.dom.focus();
      }
    };

    doc.addEventListener('keydown', onKeyDown, true);

    return () => {
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [cropping, draftCrop, editor, path]);

  const startCropHandleDrag = (
    direction: CropHandleDirection,
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    // native-override: Drag crop handles without starting native text selection or image drag.
    event.preventDefault();
    event.stopPropagation();

    const stage = cropStageRef.current;

    if (!stage) return;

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

  const renderImage = () => {
    if (inert) {
      return (
        <PendingRemoteMediaCard label="Pending image" url={props.element.url} />
      );
    }

    const handleImageLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
      if (hasNaturalSize) return;

      const { naturalHeight: loadedHeight, naturalWidth: loadedWidth } =
        event.currentTarget;

      if (loadedWidth > 0 && loadedHeight > 0) {
        setMeasuredSize({ height: loadedHeight, width: loadedWidth });
      }
    };

    if (cropping) {
      return (
        <div
          ref={cropStageRef}
          className="relative overflow-hidden rounded-sm select-none"
          data-editor-prevent-deselect=""
          data-slot="image-crop-stage"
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
              focused && selected && 'ring-2 ring-ring ring-offset-2',
              '[[data-editor-dragging]_&]:opacity-50'
            )}
            data-cropped="true"
            data-slot="image-crop-frame"
            style={{
              aspectRatio: `${(intrinsicWidth * visibleWidth) / (intrinsicHeight * visibleHeight)}`,
            }}
          >
            {/* oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- [P1 local-invariant] Cropped viewport renders the original user URL non-destructively while keeping native block drag and double-click preview. */}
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
              onDoubleClickCapture={openPreview}
              onDragStart={(event) => {
                if (
                  !editor.api.dom.drag.start(event.nativeEvent, {
                    node: props.element,
                  })
                ) {
                  // native-override: Cancel browser drag when Plate declines dragging this image node.
                  event.preventDefault();
                }
              }}
              onLoad={handleImageLoad}
            />
          </div>
        );
      }

      return (
        <div
          className={cn(
            'relative w-full overflow-hidden rounded-sm',
            focused && selected && 'ring-2 ring-ring ring-offset-2',
            '[[data-editor-dragging]_&]:opacity-50'
          )}
          data-cropped="true"
          data-slot="image-crop-frame"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- [P1 local-invariant] Fallback clip-path crop keeps the original URL intact until intrinsic dimensions load. */}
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
            onDoubleClickCapture={openPreview}
            onDragStart={(event) => {
              if (
                !editor.api.dom.drag.start(event.nativeEvent, {
                  node: props.element,
                })
              ) {
                // native-override: Cancel browser drag when Plate declines dragging this image node.
                event.preventDefault();
              }
            }}
            onLoad={handleImageLoad}
          />
        </div>
      );
    }

    return (
      // oxlint-disable-next-line nextjs/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- [P1 local-invariant] The editor node owns a user URL, native draggable image that starts its block drag, composed ref, and resizable width.
      <img
        className={cn(
          'block h-auto w-full max-w-full cursor-pointer object-cover px-0',
          'rounded-sm',
          focused && selected && 'ring-2 ring-ring ring-offset-2',
          '[[data-editor-dragging]_&]:opacity-50'
        )}
        alt={props.element.alt}
        draggable
        height={hasNaturalSize ? naturalHeight : undefined}
        src={props.element.url}
        width={hasNaturalSize ? naturalWidth : undefined}
        onDoubleClickCapture={openPreview}
        onDragStart={(event) => {
          if (
            !editor.api.dom.drag.start(event.nativeEvent, {
              node: props.element,
            })
          ) {
            // native-override: Cancel browser drag when Plate declines dragging this image node.
            event.preventDefault();
          }
        }}
        onLoad={handleImageLoad}
      />
    );
  };

  return (
    <MediaToolbar
      cropping={cropping}
      disabled={previewOpen}
      hasCrop={cropping ? draftHasCrop || committedHasCrop : committedHasCrop}
      plugin={ImagePlugin}
      selected={selected}
      onCropApply={applyCrop}
      onCropCancel={cancelCrop}
      onCropReset={resetCrop}
      onCropStart={inert ? undefined : startCrop}
      onPreview={openPreview}
    >
      <EditorElement
        {...props}
        attributes={{
          ...props.attributes,
          ...(wrapMode ? { 'data-wrap-mode': wrapMode } : {}),
          ...(isWrapped ? { 'data-wrap-side': wrapSide } : {}),
        }}
        className={cn(
          wrapMode === 'inline' || isWrapped ? 'py-1' : 'py-2.5',
          wrapMode === 'behind' && !selected && !cropping && 'opacity-85',
          wrapMode === 'in-front' && '[&_[data-ink-box]]:shadow-md'
        )}
        style={wrapStyle}
      >
        {wrapMode && (
          <style href="image-wrap" precedence="default">
            {IMAGE_WRAP_CSS}
          </style>
        )}
        <figure className="relative m-0 hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              align={isWrapped ? wrapSide : textAlign}
              maxWidth={
                isWrapped && editableWidth && editableWidth > 0
                  ? editableWidth
                  : '100%'
              }
              minWidth={92}
              width={
                isWrapped && typeof props.element.width !== 'number'
                  ? '100%'
                  : props.element.width
              }
              onResizeEnd={(width) =>
                editor.plugin(ImagePlugin).update.set({ width }, { at: path })
              }
            >
              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'left' })}
                direction="left"
                disabled={locked || cropping}
              />
              <div data-ink-box="">{renderImage()}</div>
              <ResizeHandle
                className={mediaResizeHandleVariants({
                  direction: 'right',
                })}
                direction="right"
                disabled={locked || cropping}
              />
            </Resizable>
          </div>
          <Caption
            align={isWrapped ? wrapSide : textAlign}
            className={
              isWrapped && typeof props.element.width === 'string'
                ? 'w-full!'
                : undefined
            }
            element={props.element}
            slots={props.slots}
          >
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
