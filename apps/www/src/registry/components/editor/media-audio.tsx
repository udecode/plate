'use client';

import { select } from 'platejs';
import { focusEditor, getEditableElement } from 'platejs/dom';
import {
  type AudioElement as AudioElementNode,
  AudioPlugin,
} from 'platejs/media';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';

import { Caption, getMediaTextAlign } from './caption';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { MediaToolbar } from './media-toolbar';

export function AudioElement(props: EditorElementProps<AudioElementNode>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const textAlign = getMediaTextAlign(props.element);
  const inert = isInertRemoteMedia(
    editor,
    props.element.url,
    props as unknown as Record<string, unknown>,
    editor.userId
  );

  return (
    <MediaToolbar
      onPreview={
        inert
          ? undefined
          : () => {
              window.open(props.element.url, '_blank', 'noopener,noreferrer');
            }
      }
      plugin={AudioPlugin}
      placement="top"
    >
      <EditorElement {...props} className="group/selected">
        <figure className="group relative cursor-default [&>figcaption]:min-h-20">
          <div className="py-1" contentEditable={false}>
            <div className="rounded-full in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2">
              {inert ? (
                <PendingRemoteMediaCard
                  label="Pending audio"
                  url={props.element.url}
                />
              ) : (
                // oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility.
                <audio
                  className="block w-full"
                  src={props.element.url}
                  controls
                  onFocus={() => {
                    if (readOnly) return;

                    // The native controls take focus once a click ends, so arrow
                    // keys would drive the player. Select the audio and give the
                    // keyboard back to the editor without restoring a stale text range.
                    editor.update((tx) => {
                      select(tx, {
                        kind: 'node',
                        keys: [props.nodeKey],
                        mode: 'object',
                      });
                    });
                    const editable = getEditableElement(editor);

                    editable?.ownerDocument.getSelection()?.removeAllRanges();
                    if (editable?.isConnected) {
                      editable.focus({ preventScroll: true });
                    } else {
                      focusEditor(editor);
                    }
                    editable?.ownerDocument.getSelection()?.removeAllRanges();
                  }}
                />
              )}
            </div>
          </div>
          <Caption align={textAlign} element={props.element}>
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
