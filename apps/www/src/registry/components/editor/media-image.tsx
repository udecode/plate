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
import {
  DEFAULT_FOCUS,
  EMPTY_CROP,
  hasActiveCrop,
  hasCustomFocus,
  ImageCropStage,
  MIN_IMAGE_WIDTH,
  resolveCroppedWidth,
  resolveCropStageWidth,
} from './media-image-crop';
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
const OBJECT_SELECTED_RING =
  'in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2';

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
const keepImageSelected = (event: React.MouseEvent) => {
  // native-override: Toolbar presses keep the image node selected.
  event.preventDefault();
};

const WRAP_OPTIONS = [
  { icon: null, label: 'Block', wrap: undefined },
  {
    icon: <AlignLeftIcon className="size-3.5" />,
    label: 'Wrap left',
    wrap: 'left',
  },
  {
    icon: <AlignRightIcon className="size-3.5" />,
    label: 'Wrap right',
    wrap: 'right',
  },
] as const;

const hasOpenModalDialog = (doc: Document) =>
  doc.querySelector(
    'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"]'
  ) !== null;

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

  const setImage = (attributes: Parameters<typeof imageSet>[1]) => {
    editor.update(
      (tx) => {
        imageSet(tx, attributes, { at: props.nodeKey });
      },
      { merge: false }
    );
  };

  const startCrop = () => {
    if (inert || locked || readOnly) return;
    setDraftCrop(crop ?? EMPTY_CROP);
    setDraftFocus(focus ?? DEFAULT_FOCUS);
    setPlacingFocus(false);
    setCropping(true);
  };

  const closeCrop = () => {
    setCropping(false);
    setPlacingFocus(false);
    focusEditor(editor);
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

    setImage({
      crop: nextCrop,
      focus: nextFocus,
      ...(nextWidth !== props.element.width ? { width: nextWidth } : {}),
    });
    closeCrop();
  };

  const applyCrop = () => {
    commitCrop(
      hasActiveCrop(draftCrop) ? draftCrop : undefined,
      hasCustomFocus(draftFocus) ? draftFocus : undefined
    );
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
      applyCrop();
    } else if (event.key === 'Escape') {
      // native-override: Cancel active image crop on Escape and keep selection on the image.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeCrop();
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

  const setWrapMargin = (nextMargin: number) => {
    setImage({
      wrapMargin: Math.min(MAX_WRAP_MARGIN, Math.max(0, nextMargin)),
    });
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
      return (
        <ImageCropStage
          ref={cropStageRef}
          alt={props.element.alt}
          crop={draftCrop}
          focus={draftFocus}
          height={hasNaturalSize ? naturalHeight : undefined}
          placingFocus={placingFocus}
          url={props.element.url}
          width={hasNaturalSize ? naturalWidth : undefined}
          onCropChange={setDraftCrop}
          onFocusChange={setDraftFocus}
          onLoad={handleImageLoad}
        />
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
        onMouseDown={keepImageSelected}
      >
        <Scan className="size-3.5" />
        Focus
      </Button>

      <Button
        size="sm"
        variant="default"
        onClick={applyCrop}
        onMouseDown={keepImageSelected}
      >
        Apply
      </Button>

      <Button
        disabled={!hasCrop}
        size="sm"
        variant="ghost"
        onClick={resetCrop}
        onMouseDown={keepImageSelected}
      >
        Reset crop
      </Button>

      <Button
        size="sm"
        variant="ghost"
        onClick={closeCrop}
        onMouseDown={keepImageSelected}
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
        {WRAP_OPTIONS.map(({ icon, label, wrap: nextWrap }) => {
          const active = nextWrap ? wrap === nextWrap : !isWrapped;

          return (
            <Button
              key={label}
              aria-pressed={active}
              className={cn(active && 'bg-accent text-accent-foreground')}
              data-state={active ? 'on' : 'off'}
              size="xs"
              variant="ghost"
              onClick={() =>
                setImage(
                  nextWrap
                    ? { wrap: nextWrap }
                    : { wrap: undefined, wrapMargin: undefined }
                )
              }
              onMouseDown={keepImageSelected}
            >
              {icon}
              {label}
            </Button>
          );
        })}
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
              onMouseDown={keepImageSelected}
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
              onMouseDown={keepImageSelected}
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
            onMouseDown={keepImageSelected}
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
          setImage({ alt: nextAlt.trim() || undefined });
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
              onResizeEnd={(width) => setImage({ width })}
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
