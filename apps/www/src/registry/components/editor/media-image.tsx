'use client';

import { cn } from 'cn';
import { useIsLocked } from 'platejs/lock/react';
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
  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props.attributes,
    editor.userId
  );
  const { naturalHeight, naturalWidth } = props.element;
  const hasNaturalSize =
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    typeof naturalHeight === 'number' &&
    Number.isFinite(naturalHeight) &&
    naturalHeight > 0;
  const preview = editor.plugin(MediaPreviewPlugin);
  const openPreview =
    inert || !preview.installed
      ? undefined
      : () => {
          preview.api.open(path, props.element.url);
        };

  return (
    <MediaToolbar
      disabled={previewOpen}
      onPreview={openPreview}
      plugin={ImagePlugin}
      selected={selected}
    >
      <EditorElement {...props} className="py-2.5">
        <figure className="relative m-0 hover:[&_.editor-media-resize-handle]:after:opacity-100">
          <div contentEditable={false}>
            <Resizable
              align={textAlign}
              minWidth={92}
              onResizeEnd={(width) =>
                editor.plugin(ImagePlugin).update.set({ width }, { at: path })
              }
              width={props.element.width}
            >
              <ResizeHandle
                className={mediaResizeHandleVariants({ direction: 'left' })}
                direction="left"
                disabled={locked}
              />
              <div data-ink-box="">
                {inert ? (
                  <PendingRemoteMediaCard
                    label="Pending image"
                    url={props.element.url}
                  />
                ) : (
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
                    onDragStart={(event) => {
                      if (
                        !editor.api.dom.drag.start(event.nativeEvent, {
                          node: props.element,
                        })
                      ) {
                        event.preventDefault();
                      }
                    }}
                    onDoubleClickCapture={openPreview}
                  />
                )}
              </div>
              <ResizeHandle
                className={mediaResizeHandleVariants({
                  direction: 'right',
                })}
                direction="right"
                disabled={locked}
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
