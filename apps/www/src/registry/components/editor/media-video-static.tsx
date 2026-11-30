import type { BaseVideoPlugin } from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { CaptionStatic, getMediaTextAlign } from './caption-static';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { resolveMediaEmbed } from './media-embed-static';

export function VideoElementStatic(
  props: EditorElementProps<typeof BaseVideoPlugin>
) {
  const { provider, url, width } = props.element;
  const textAlign = getMediaTextAlign(props.element);
  const embed =
    provider === 'file' ? undefined : resolveMediaEmbed(props.element);

  return (
    <EditorElement className="py-2.5" {...props}>
      <div style={{ textAlign }}>
        <figure
          className="group relative m-0 inline-block cursor-default"
          style={{ width }}
        >
          <div>
            {isInertRemoteMedia(props.editor, url, props.attributes) ? (
              <PendingRemoteMediaCard label="Pending video" url={url} />
            ) : embed?.kind === 'video' ? (
              <iframe
                className="aspect-video w-full rounded-sm border-0"
                referrerPolicy="strict-origin-when-cross-origin"
                // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
                sandbox="allow-scripts allow-same-origin allow-presentation"
                src={embed.url}
                title="Embedded video"
                allowFullScreen
              />
            ) : (
              // oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility.
              <video
                className="w-full max-w-full rounded-sm object-cover px-0"
                src={url}
                controls
              />
            )}
          </div>
          <CaptionStatic align={textAlign} element={props.element}>
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}
