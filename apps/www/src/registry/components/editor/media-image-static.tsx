import { cn } from 'cn';
import type { BaseImagePlugin } from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { CaptionStatic, getMediaTextAlign } from './caption-static';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';

export function ImageElementStatic(
  props: EditorElementProps<typeof BaseImagePlugin>
) {
  const { alt, naturalHeight, naturalWidth, url, width } = props.element;
  const hasNaturalSize =
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    typeof naturalHeight === 'number' &&
    Number.isFinite(naturalHeight) &&
    naturalHeight > 0;
  const textAlign = getMediaTextAlign(props.element);

  return (
    <EditorElement {...props} className="py-2.5">
      <div style={{ textAlign }}>
        <figure className="group relative m-0 inline-block" style={{ width }}>
          <div className="relative max-w-full min-w-[92px]">
            <div>
              {isInertRemoteMedia(props.editor, url, props.attributes) ? (
                <PendingRemoteMediaCard label="Pending image" url={url} />
              ) : (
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
              )}
            </div>
          </div>
          <CaptionStatic align={textAlign} element={props.element}>
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}
