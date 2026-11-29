'use client';

import { cn } from 'cn';
import {
  parseMediaUrl,
  parseTwitterUrl,
  parseVideoUrl,
  VIDEO_PROVIDERS,
} from 'platejs/media';
import { MediaEmbedPlugin } from 'platejs/media/react';
import {
  EditorElement,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useElementSelected,
  usePath,
  type EditorElementProps,
} from 'platejs/react';
import * as React from 'react';
import LiteYouTubeEmbed from 'react-lite-youtube-embed';
import { Tweet } from 'react-tweet';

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

export function MediaEmbedElement(
  props: EditorElementProps<typeof MediaEmbedPlugin>
) {
  const path = usePath();
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'object' });
  const textAlign = getMediaTextAlign(props.element);
  const embed = React.useMemo(
    () =>
      parseMediaUrl(props.element.url, {
        urlParsers: [parseTwitterUrl, parseVideoUrl],
      }),
    [props.element.url]
  );
  const isTweet = embed?.provider === 'twitter';
  const isVideo = !!embed?.provider && VIDEO_PROVIDERS.includes(embed.provider);
  const isYoutube = embed?.provider === 'youtube';
  // LiteYouTubeEmbed builds its iframe src from fixed parameters and ignores
  // its typed `params` prop, so a start time needs the plain iframe.
  const youtubeId =
    isYoutube && !embed.url?.includes('start=') ? embed.id : undefined;
  const editor = useEditor();
  const provider = embed?.provider;
  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props.attributes,
    editor.userId
  );

  return (
    <MediaToolbar plugin={MediaEmbedPlugin} selected={selected}>
      <EditorElement {...props} className="py-2.5">
        <figure className="relative m-0 w-full cursor-default hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              align={textAlign}
              maxWidth={isTweet ? 550 : '100%'}
              minWidth={isTweet ? 300 : 100}
              onResizeEnd={(width) => {
                editor
                  .plugin(MediaEmbedPlugin)
                  .update.set({ width }, { at: path });
              }}
              width={props.element.width}
            >
              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'left' })}
                direction="left"
              />

              {inert ? (
                <PendingRemoteMediaCard
                  label="Pending embed"
                  url={props.element.url}
                />
              ) : isVideo ? (
                youtubeId ? (
                  <div>
                    <LiteYouTubeEmbed
                      id={youtubeId}
                      title="youtube"
                      wrapperClass={cn(
                        'rounded-sm',
                        focused && selected && 'ring-2 ring-ring ring-offset-2',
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
                ) : (
                  <div
                    className={cn(
                      provider === 'vimeo' && 'pb-[75%]',
                      provider === 'youtube' && 'pb-[56.25%]',
                      provider === 'youku' && 'pb-[56.25%]',
                      provider === 'dailymotion' && 'pb-[56.0417%]',
                      provider === 'coub' && 'pb-[51.25%]'
                    )}
                  >
                    <iframe
                      className={cn(
                        'absolute top-0 start-0 size-full rounded-sm',
                        isVideo && 'border-0',
                        focused && selected && 'ring-2 ring-ring ring-offset-2'
                      )}
                      referrerPolicy="strict-origin-when-cross-origin"
                      // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
                      sandbox="allow-scripts allow-same-origin allow-presentation"
                      title="embed"
                      src={embed.url}
                      allowFullScreen
                    />
                  </div>
                )
              ) : null}

              {!inert && isTweet && embed.id && (
                <div
                  className={cn(
                    '[&_.react-tweet-theme]:my-0',
                    !readOnly &&
                      selected &&
                      '[&_.react-tweet-theme]:ring-2 [&_.react-tweet-theme]:ring-ring [&_.react-tweet-theme]:ring-offset-2'
                  )}
                >
                  <Tweet id={embed.id} />
                </div>
              )}

              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'right' })}
                direction="right"
              />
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
