'use client';

import { cn } from 'cn';
import { ExternalLinkIcon } from 'lucide-react';
import { select } from 'platejs';
import { focusEditor } from 'platejs/dom';
import { useIsLocked } from 'platejs/lock/react';
import {
  type MediaEmbedElement as MediaEmbedElementNode,
  MediaEmbedPlugin,
  mediaEmbedSet,
} from 'platejs/media';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  useSelected,
} from 'platejs/react';
import * as React from 'react';
import LiteYouTubeEmbed from 'react-lite-youtube-embed';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { lazyComponent } from './lazy-component';
import {
  getMediaEmbedAspectClass,
  parseGenericEmbedUrl,
  resolveMediaEmbed,
} from './media-shell';
import { MediaToolbar } from './media-toolbar';
import {
  mediaResizeHandleVariants,
  Resizable,
  ResizeHandle,
} from './resize-handle';

const OBJECT_SELECTED_RING =
  'in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2';

const Tweet = lazyComponent(async () => {
  const mod = await import('react-tweet');
  return { default: mod.Tweet };
});

export function MediaEmbedElement(
  props: EditorElementProps<MediaEmbedElementNode>
) {
  const locked = useIsLocked(props.nodeKey);
  const readOnly = useEditorReadOnly();
  const textAlign = getMediaTextAlign(props.element);
  const { sourceUrl, url } = props.element;
  const embed = React.useMemo(
    () => resolveMediaEmbed({ sourceUrl, url }),
    [sourceUrl, url]
  );
  const generic = React.useMemo(
    () => (embed ? undefined : parseGenericEmbedUrl(url)),
    [embed, url]
  );
  const isTweet = embed?.kind === 'tweet';
  const video = embed?.kind === 'video' ? embed : undefined;
  // LiteYouTubeEmbed builds its iframe src from fixed parameters and ignores
  // its typed `params` prop, so a start time needs the plain iframe.
  const youtubeId =
    video?.provider === 'youtube' && !video.url.includes('start=')
      ? video.id
      : undefined;
  // A page from this site would run with the editor's origin, so it opens
  // in a new tab instead of a frame.
  const sameOrigin =
    generic !== undefined &&
    typeof window !== 'undefined' &&
    generic.origin === window.location.origin;
  const editor = useEditor();
  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props as unknown as Record<string, unknown>,
    editor.userId
  );
  const selected = useSelected();
  const frameHostRef = React.useRef<HTMLDivElement>(null);
  const [inViewport, setInViewport] = React.useState(
    () => typeof IntersectionObserver === 'undefined'
  );
  const frameReady = inViewport || selected;
  React.useEffect(() => {
    if (frameReady || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const host = frameHostRef.current;
    if (!host) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [frameReady]);

  return (
    <MediaToolbar plugin={MediaEmbedPlugin}>
      <EditorElement {...props} className="group/selected py-2.5">
        <figure className="relative m-0 w-full cursor-default hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false} ref={frameHostRef}>
            <Resizable
              align={textAlign}
              maxWidth={isTweet ? 550 : '100%'}
              minWidth={isTweet ? 300 : 100}
              onResizeEnd={(width) =>
                editor.update(
                  (tx) => {
                    mediaEmbedSet(tx, { width }, { at: props.nodeKey });
                  },
                  { merge: false }
                )
              }
              width={props.element.width}
            >
              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'left' })}
                direction="left"
                disabled={locked}
              />

              {inert ? (
                <PendingRemoteMediaCard
                  label="Pending embed"
                  url={props.element.url}
                />
              ) : !frameReady ? (
                <div className="relative rounded-sm bg-muted/40 pb-[56.25%]" />
              ) : video ? (
                youtubeId ? (
                  <div>
                    <LiteYouTubeEmbed
                      id={youtubeId}
                      title="youtube"
                      wrapperClass={cn(
                        'rounded-sm',
                        OBJECT_SELECTED_RING,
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
                      'relative',
                      getMediaEmbedAspectClass(video.provider)
                    )}
                  >
                    <iframe
                      className={cn(
                        'absolute top-0 start-0 size-full rounded-sm border-0',
                        OBJECT_SELECTED_RING
                      )}
                      referrerPolicy="strict-origin-when-cross-origin"
                      // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
                      sandbox="allow-scripts allow-same-origin allow-presentation"
                      title="embed"
                      src={video.url}
                      allowFullScreen
                    />
                  </div>
                )
              ) : generic && sameOrigin ? (
                <a
                  className={cn(
                    'flex items-center gap-2 rounded-sm border bg-muted px-3 py-2 text-sm hover:bg-accent',
                    OBJECT_SELECTED_RING
                  )}
                  href={generic.href}
                  rel="noopener noreferrer"
                  target="_blank"
                  onClick={(event) => {
                    // A click in an editable editor selects the embed; the
                    // second click of a double-click follows the link.
                    if (!readOnly && event.detail !== 2) {
                      event.preventDefault();
                      editor.update((tx) => {
                        select(tx, {
                          kind: 'node',
                          keys: [props.nodeKey],
                          mode: 'object',
                        });
                      });
                      focusEditor(editor);
                    }
                  }}
                >
                  <ExternalLinkIcon className="size-4 shrink-0" />
                  <span className="truncate">{generic.href}</span>
                </a>
              ) : generic ? (
                <div className="relative pb-[56.25%]">
                  <iframe
                    className={cn(
                      'absolute top-0 start-0 size-full rounded-sm border-0',
                      OBJECT_SELECTED_RING
                    )}
                    referrerPolicy="strict-origin-when-cross-origin"
                    // An unknown page runs without its origin, so it cannot
                    // read storage or cookies of the site it came from.
                    sandbox="allow-scripts allow-presentation"
                    src={generic.href}
                    title="embed"
                    allowFullScreen
                  />
                </div>
              ) : null}

              {!inert && frameReady && isTweet && embed.id && (
                <div
                  className={cn(
                    '[&_.react-tweet-theme]:my-0',
                    !readOnly &&
                      'group-data-[editor-selection-mode~=object]/selected:[&_.react-tweet-theme]:ring-2 group-data-[editor-selection-mode~=object]/selected:[&_.react-tweet-theme]:ring-ring group-data-[editor-selection-mode~=object]/selected:[&_.react-tweet-theme]:ring-offset-2'
                  )}
                >
                  <Tweet id={embed.id} />
                </div>
              )}

              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'right' })}
                direction="right"
                disabled={locked}
              />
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
