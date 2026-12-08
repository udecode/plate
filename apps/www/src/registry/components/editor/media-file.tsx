'use client';

import { cn } from 'cn';
import { FileUp } from 'lucide-react';
import { FilePlugin } from 'platejs/media/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Caption } from './caption';
import { MediaToolbar } from './media-toolbar';
import { MiddleTruncate } from './middle-truncate';

export function FileElement(props: EditorElementProps<typeof FilePlugin>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();

  return (
    <MediaToolbar
      onPreview={() => {
        window.open(props.element.url, '_blank', 'noopener,noreferrer');
      }}
      plugin={FilePlugin}
      placement="top"
    >
      <EditorElement {...props} className="group/selected rounded-sm">
        <figure className="group relative m-0 [&>figcaption]:text-start">
          <div className="py-1" contentEditable={false}>
            <a
              className="flex cursor-pointer items-center rounded px-0.5 py-[3px] hover:bg-muted in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2"
              download={props.element.name}
              href={props.element.url}
              rel="noopener noreferrer"
              target="_blank"
              onClick={(event) => {
                // A click in an editable editor selects the file; the second
                // click of a double-click follows the link.
                if (!readOnly && event.detail !== 2) {
                  event.preventDefault();
                  editor.update.selection.setNodes([props.element], {
                    mode: 'object',
                  });
                  editor.api.dom.focus();
                }
              }}
            >
              <div className={cn('flex min-w-0 items-center gap-1 p-1')}>
                <FileUp className="size-5 shrink-0" />
                <MiddleTruncate>
                  {props.element.name || props.element.url}
                </MiddleTruncate>
              </div>
            </a>
          </div>
          <Caption align="start" element={props.element} slots={props.slots}>
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
