'use client';

import { cn } from 'cn';
import { select } from 'platejs';
import { startNativeBlockDrag } from 'platejs/dnd/react';
import { focusEditor, getEditableElement } from 'platejs/dom';
import { useIsLocked } from 'platejs/lock/react';
import {
  type VideoElement as VideoElementNode,
  VideoPlugin,
  videoSet,
} from 'platejs/media';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';
import LiteYouTubeEmbed from 'react-lite-youtube-embed';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { getMediaEmbedAspectClass, resolveMediaEmbed } from './media-shell';
import { MediaToolbar } from './media-toolbar';
import {
  mediaResizeHandleVariants,
  Resizable,
  ResizeHandle,
} from './resize-handle';

// Removing a <video> leaves its media download open; React can reattach the
// ref within the same commit, so defer cancellation to a microtask.
function cancelDetachedVideo(video: HTMLVideoElement | null) {
  if (!video) return undefined;

  return () => {
    queueMicrotask(() => {
      if (video.isConnected) return;

      video.removeAttribute('src');
      if (typeof video.load === 'function') video.load();
    });
  };
}

const subscribeEmpty = () => () => {};
const getTrue = () => true;
const getFalse = () => false;

export function VideoElement(props: EditorElementProps<VideoElementNode>) {
  const locked = useIsLocked(props.nodeKey);
  const readOnly = useEditorReadOnly();
  const { provider, sourceUrl, url: unsafeUrl } = props.element;
  const textAlign = getMediaTextAlign(props.element);
  const embed = React.useMemo(
    () => resolveMediaEmbed({ sourceUrl, url: unsafeUrl }),
    [sourceUrl, unsafeUrl]
  );
  const video =
    provider !== 'file' && embed?.kind === 'video' ? embed : undefined;
  // LiteYouTubeEmbed builds its iframe src from fixed parameters and ignores
  // its typed `params` prop, so a start time needs the plain iframe.
  const youtubeId =
    video?.provider === 'youtube' && !video.url.includes('start=')
      ? video.id
      : undefined;
  const editor = useEditor();
  const inert = isInertRemoteMedia(
    editor,
    unsafeUrl,
    props as unknown as Record<string, unknown>,
    editor.userId
  );
  const isEditorMounted = React.useSyncExternalStore(
    subscribeEmpty,
    getTrue,
    getFalse
  );
  const shouldRenderEmbedPlayer =
    !inert && isEditorMounted && video !== undefined && !youtubeId;
  const shouldRenderFileVideo = !inert && isEditorMounted && !video;

  return (
    <MediaToolbar
      onPreview={
        inert
          ? undefined
          : () => {
              window.open(props.element.url, '_blank', 'noopener,noreferrer');
            }
      }
      plugin={VideoPlugin}
    >
      <EditorElement {...props} className="group/selected py-2.5">
        <figure className="relative m-0 cursor-default hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              className="in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:rounded-sm in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2 [[data-editor-dragging]_&]:opacity-50"
              align={textAlign}
              maxWidth="100%"
              minWidth={100}
              onResizeEnd={(width) =>
                editor.update(
                  (tx) => {
                    videoSet(tx, { width }, { at: props.nodeKey });
                  },
                  { merge: false }
                )
              }
              width={props.element.width}
            >
              <div className="group/media" data-ink-box="">
                <ResizeHandle
                  className={mediaResizeHandleVariants({ direction: 'left' })}
                  direction="left"
                  disabled={locked}
                />

                <ResizeHandle
                  className={mediaResizeHandleVariants({ direction: 'right' })}
                  direction="right"
                  disabled={locked}
                />

                {inert && (
                  <PendingRemoteMediaCard
                    label="Pending video"
                    url={unsafeUrl}
                  />
                )}

                {!inert && youtubeId && (
                  <div
                    draggable
                    onDragStart={(event) => {
                      if (
                        !startNativeBlockDrag(editor, event, props.element, {
                          key: props.nodeKey,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    <LiteYouTubeEmbed
                      id={youtubeId}
                      title="youtube"
                      wrapperClass={cn(
                        'aspect-video rounded-sm',
                        'relative block cursor-pointer bg-black bg-center bg-cover [contain:content]',
                        '[&.lyt-activated]:before:absolute [&.lyt-activated]:before:top-0 [&.lyt-activated]:before:h-[60px] [&.lyt-activated]:before:w-full [&.lyt-activated]:before:bg-top [&.lyt-activated]:before:bg-repeat-x [&.lyt-activated]:before:pb-[50px] [&.lyt-activated]:before:[transition:all_0.2s_cubic-bezier(0,_0,_0.2,_1)]',
                        '[&.lyt-activated]:before:bg-[url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAADGCAYAAAAT+OqFAAAAdklEQVQoz42QQQ7AIAgEF/T/D+kbq/RWAlnQyyazA4aoAB4FsBSA/bFjuF1EOL7VbrIrBuusmrt4ZZORfb6ehbWdnRHEIiITaEUKa5EJqUakRSaEYBJSCY2dEstQY7AuxahwXFrvZmWl2rh4JZ07z9dLtesfNj5q0FU3A5ObbwAAAABJRU5ErkJggg==)]',
                        'after:block after:pb-[var(--aspect-ratio)] after:content-[""]',
                        '[&_>_iframe]:absolute [&_>_iframe]:top-0 [&_>_iframe]:start-0 [&_>_iframe]:size-full',
                        '[&_>_.lty-playbtn]:z-1 [&_>_.lty-playbtn]:h-[46px] [&_>_.lty-playbtn]:w-[70px] [&_>_.lty-playbtn]:rounded-[14%] [&_>_.lty-playbtn]:bg-[#212121] [&_>_.lty-playbtn]:opacity-80 [&_>_.lty-playbtn]:[transition:all_0.2s_cubic-bezier(0,_0,_0.2,_1)]',
                        '[&:hover_>_.lty-playbtn]:bg-[red] [&:hover_>_.lty-playbtn]:opacity-100',
                        '[&_>_.lty-playbtn]:before:border-[transparent_transparent_transparent_#fff] [&_>_.lty-playbtn]:before:border-y-[11px] [&_>_.lty-playbtn]:before:[border-right-width:0] [&_>_.lty-playbtn]:before:[border-left-width:19px] [&_>_.lty-playbtn]:before:content-[""]',
                        '[&_>_.lty-playbtn]:absolute [&_>_.lty-playbtn]:top-1/2 [&_>_.lty-playbtn]:[left:50%] [&_>_.lty-playbtn]:[transform:translate3d(-50%,-50%,0)]',
                        '[&_>_.lty-playbtn]:before:absolute [&_>_.lty-playbtn]:before:top-1/2 [&_>_.lty-playbtn]:before:[left:50%] [&_>_.lty-playbtn]:before:[transform:translate3d(-50%,-50%,0)]',
                        '[&.lyt-activated]:cursor-[unset]',
                        '[&.lyt-activated]:before:pointer-events-none [&.lyt-activated]:before:opacity-0',
                        '[&.lyt-activated_>_.lty-playbtn]:pointer-events-none [&.lyt-activated_>_.lty-playbtn]:opacity-0!'
                      )}
                    />
                  </div>
                )}

                {shouldRenderFileVideo && (
                  <div
                    draggable
                    onDragStart={(event) => {
                      if (
                        !startNativeBlockDrag(editor, event, props.element, {
                          key: props.nodeKey,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility. */}
                    <video
                      ref={cancelDetachedVideo}
                      className="w-full max-w-full rounded-sm object-cover px-0"
                      src={unsafeUrl}
                      controls
                      onFocus={() => {
                        if (readOnly) return;

                        // The native controls take focus once a click ends, so
                        // arrow keys would drive the player. Select the video
                        // and give the keyboard back to the editor without restoring a stale text range.
                        editor.update((tx) => {
                          select(tx, {
                            kind: 'node',
                            keys: [props.nodeKey],
                            mode: 'object',
                          });
                        });
                        const editable = getEditableElement(editor);

                        editable?.ownerDocument
                          .getSelection()
                          ?.removeAllRanges();
                        if (editable?.isConnected) {
                          editable.focus({ preventScroll: true });
                        } else {
                          focusEditor(editor);
                        }
                        editable?.ownerDocument
                          .getSelection()
                          ?.removeAllRanges();
                      }}
                    />
                  </div>
                )}

                {shouldRenderEmbedPlayer && (
                  <div
                    className={cn(
                      'relative',
                      getMediaEmbedAspectClass(video.provider)
                    )}
                    draggable
                    onDragStart={(event) => {
                      if (
                        !startNativeBlockDrag(editor, event, props.element, {
                          key: props.nodeKey,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    <iframe
                      className="absolute start-0 top-0 size-full rounded-sm border-0"
                      referrerPolicy="strict-origin-when-cross-origin"
                      // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
                      sandbox="allow-scripts allow-same-origin allow-presentation"
                      src={video.url}
                      title="Embedded video"
                      allowFullScreen
                    />
                  </div>
                )}
              </div>
            </Resizable>
          </div>
          <Caption align={textAlign} element={props.element}>
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
