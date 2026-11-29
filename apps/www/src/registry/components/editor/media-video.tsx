'use client';

import { cn } from 'cn';
import {
  parseMediaUrl,
  parseTwitterUrl,
  parseVideoUrl,
  VIDEO_PROVIDERS,
} from 'platejs/media';
import { VideoPlugin } from 'platejs/media/react';
import {
  EditorElement,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorRootElement,
  useElementSelected,
  usePath,
  type EditorElementProps,
} from 'platejs/react';
import * as React from 'react';
import LiteYouTubeEmbed from 'react-lite-youtube-embed';
import ReactPlayer from 'react-player';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { MediaToolbar } from './media-toolbar';
import {
  mediaResizeHandleVariants,
  Resizable,
  ResizeHandle,
} from './resize-handle';

export function VideoElement(props: EditorElementProps<typeof VideoPlugin>) {
  const path = usePath();
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'object' });
  const { provider, url: unsafeUrl } = props.element;
  const textAlign = getMediaTextAlign(props.element);
  const embed = React.useMemo(
    () =>
      parseMediaUrl(unsafeUrl, {
        urlParsers: [parseTwitterUrl, parseVideoUrl],
      }),
    [unsafeUrl]
  );
  const isVideo = !!embed?.provider && VIDEO_PROVIDERS.includes(embed.provider);
  const isYoutube = embed?.provider === 'youtube';
  const youtubeId = isYoutube ? embed.id : undefined;
  const editor = useEditor();
  const inert = isInertRemoteMedia(
    editor,
    unsafeUrl,
    props.attributes,
    editor.userId
  );
  const isEditorMounted = useEditorRootElement(editor) !== null;
  const shouldRenderEmbedPlayer =
    !inert && isEditorMounted && provider !== 'file' && !isYoutube && isVideo;
  const shouldRenderFileVideo =
    !inert && isEditorMounted && (provider === 'file' || !isVideo);
  const isTweet = embed?.provider === 'twitter';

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
      selected={selected}
    >
      <EditorElement {...props} className="py-2.5">
        <figure className="relative m-0 cursor-default hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              className={cn(
                focused &&
                  selected &&
                  'rounded-sm ring-2 ring-ring ring-offset-2',
                '[[data-editor-dragging]_&]:opacity-50'
              )}
              align={textAlign}
              maxWidth={isTweet ? 550 : '100%'}
              minWidth={isTweet ? 300 : 100}
              onResizeEnd={(width) => {
                editor.plugin(VideoPlugin).update.set({ width }, { at: path });
              }}
              width={props.element.width}
            >
              <div className="group/media" data-ink-box="">
                <ResizeHandle
                  className={mediaResizeHandleVariants({ direction: 'left' })}
                  direction="left"
                />

                <ResizeHandle
                  className={mediaResizeHandleVariants({ direction: 'right' })}
                  direction="right"
                />

                {inert && (
                  <PendingRemoteMediaCard
                    label="Pending video"
                    url={unsafeUrl}
                  />
                )}

                {!inert && provider !== 'file' && youtubeId && (
                  <div
                    draggable
                    onDragStart={(event) => {
                      if (
                        !editor.api.dom.drag.start(event.nativeEvent, {
                          node: props.element,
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
                        !editor.api.dom.drag.start(event.nativeEvent, {
                          node: props.element,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility. */}
                    <video
                      className="w-full max-w-full rounded-sm object-cover px-0"
                      src={unsafeUrl}
                      controls
                      onFocus={() => {
                        if (readOnly) return;

                        // The native controls take focus once a click ends, so
                        // arrow keys would drive the player. Select the video
                        // and give the keyboard back to the editor.
                        editor.update.selection.setNodes([props.element], {
                          mode: 'object',
                        });
                        editor.api.dom.focus();
                      }}
                    />
                  </div>
                )}

                {shouldRenderEmbedPlayer && (
                  <div
                    draggable
                    onDragStart={(event) => {
                      if (
                        !editor.api.dom.drag.start(event.nativeEvent, {
                          node: props.element,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                  >
                    <ReactPlayer
                      height="100%"
                      src={unsafeUrl}
                      width="100%"
                      controls
                    />
                  </div>
                )}
              </div>
            </Resizable>
          </div>
          <Caption
            align={textAlign}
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
