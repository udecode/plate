import { cn } from 'cn';
import {
  type BaseImagePlugin,
  DEFAULT_IMAGE_WRAP_MARGIN,
  type ImageCrop,
  type ImageWrapMode,
} from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { CaptionStatic, getMediaTextAlign } from './caption-static';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';

const IMAGE_WRAP_STATIC_CSS = `
[data-editor="true"]:has([data-wrap-mode="wrap"])::after {
  content: "";
  display: table;
  clear: both;
}
`;

const hasActiveCrop = (crop: ImageCrop | undefined): crop is ImageCrop =>
  crop !== undefined &&
  (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0);

const getStaticWrapElementStyle = (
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
      width: width ?? '50%',
      zIndex: 1,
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

export function ImageElementStatic(
  props: EditorElementProps<typeof BaseImagePlugin>
) {
  const {
    alt,
    crop,
    naturalHeight,
    naturalWidth,
    url,
    width,
    wrapMargin,
    wrapMode,
  } = props.element;
  const hasNaturalSize =
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    typeof naturalHeight === 'number' &&
    Number.isFinite(naturalHeight) &&
    naturalHeight > 0;
  const textAlign = getMediaTextAlign(props.element);
  const effectiveWrapMargin = wrapMargin ?? DEFAULT_IMAGE_WRAP_MARGIN;
  const wrapSide =
    textAlign === 'right' || textAlign === 'end' ? 'right' : 'left';
  const isWrapped = wrapMode === 'wrap';
  const wrapStyle = getStaticWrapElementStyle(
    wrapMode,
    wrapSide,
    effectiveWrapMargin,
    width
  );
  const inert = isInertRemoteMedia(props.editor, url, props.attributes);
  const cropped = hasActiveCrop(crop);

  const renderStaticImage = () => {
    if (inert) {
      return <PendingRemoteMediaCard label="Pending image" url={url} />;
    }

    if (cropped) {
      const visibleWidth = 100 - crop.left - crop.right;
      const visibleHeight = 100 - crop.top - crop.bottom;

      if (hasNaturalSize) {
        return (
          <div
            className="relative w-full overflow-hidden rounded-sm"
            data-cropped="true"
            data-slot="image-crop-frame"
            style={{
              aspectRatio: `${(naturalWidth * visibleWidth) / (naturalHeight * visibleHeight)}`,
            }}
          >
            {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and non-destructive crop viewport without Next loader ownership. */}
            <img
              alt={alt}
              className="block max-w-none cursor-default px-0"
              height={naturalHeight}
              src={url}
              style={{
                height: `${(100 / visibleHeight) * 100}%`,
                left: `${(-crop.left / visibleWidth) * 100}%`,
                position: 'absolute',
                top: `${(-crop.top / visibleHeight) * 100}%`,
                width: `${(100 / visibleWidth) * 100}%`,
              }}
              width={naturalWidth}
            />
          </div>
        );
      }

      return (
        <div
          className="relative w-full overflow-hidden rounded-sm"
          data-cropped="true"
          data-slot="image-crop-frame"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and clip-path crop without Next loader ownership. */}
          <img
            alt={alt}
            className="h-auto w-full max-w-full cursor-default object-cover px-0"
            src={url}
            style={{
              clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`,
            }}
          />
        </div>
      );
    }

    return (
      // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and width without Next loader ownership.
      <img
        className={cn(
          'h-auto w-full max-w-full cursor-default object-cover px-0',
          'rounded-sm'
        )}
        alt={alt}
        height={hasNaturalSize ? naturalHeight : undefined}
        src={url}
        width={hasNaturalSize ? naturalWidth : undefined}
      />
    );
  };

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        ...(wrapMode ? { 'data-wrap-mode': wrapMode } : {}),
        ...(isWrapped ? { 'data-wrap-side': wrapSide } : {}),
      }}
      className={cn(
        wrapMode === 'inline' || isWrapped ? 'py-1' : 'py-2.5',
        wrapMode === 'behind' && 'opacity-85',
        wrapMode === 'in-front' && '[&_figure]:shadow-md'
      )}
      style={wrapStyle}
    >
      {isWrapped && (
        <style href="image-wrap-static" precedence="default">
          {IMAGE_WRAP_STATIC_CSS}
        </style>
      )}
      <div style={{ textAlign: isWrapped ? wrapSide : textAlign }}>
        <figure
          className={cn(
            'group relative m-0',
            isWrapped ? 'block w-full' : 'inline-block'
          )}
          style={isWrapped ? undefined : { width }}
        >
          <div className="relative max-w-full min-w-[92px]">
            <div>{renderStaticImage()}</div>
          </div>
          <CaptionStatic
            align={isWrapped ? wrapSide : textAlign}
            element={props.element}
          >
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}
