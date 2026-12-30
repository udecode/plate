'use client';

import { cn } from 'cn';
import { FileTextIcon } from 'lucide-react';
import { select } from 'platejs';
import { startNativeBlockDrag } from 'platejs/dnd/react';
import { focusEditor } from 'platejs/dom';
import { type FileElement as FileElementNode, FilePlugin } from 'platejs/media';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';

import { Caption } from './caption';
import { MediaToolbar } from './media-toolbar';
import { MiddleTruncate } from './middle-truncate';

const deriveExtension = (name?: string, url?: string) => {
  const source = name || url || '';
  const clean = source.split(/[?#]/u, 1)[0] ?? '';
  const leaf = clean.split('/').reverse().find(Boolean) ?? '';
  const dot = leaf.lastIndexOf('.');

  if (dot <= 0 || dot === leaf.length - 1) return undefined;

  const ext = leaf.slice(dot + 1);

  return /^[a-z0-9]{1,6}$/iu.test(ext) ? ext.toUpperCase() : undefined;
};

export function FileElement(props: EditorElementProps<FileElementNode>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const extension = deriveExtension(props.element.name, props.element.url);

  return (
    <MediaToolbar
      onPreview={() => {
        window.open(props.element.url, '_blank', 'noopener,noreferrer');
      }}
      plugin={FilePlugin}
      placement="top"
    >
      <EditorElement {...props} className="group/selected my-2 rounded-md">
        <figure className="group relative m-0 [&>figcaption]:text-start">
          <div contentEditable={false}>
            <a
              aria-label={props.element.name || 'Download file'}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm transition-colors hover:bg-muted/70 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=object]/selected:ring-offset-2 [[data-editor-dragging]_&]:opacity-50"
              download={props.element.name}
              draggable
              href={props.element.url}
              rel="noopener noreferrer"
              target="_blank"
              onClick={(event) => {
                // A click in an editable editor selects the file; the second
                // click of a double-click follows the link.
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
              onDragStart={(event) => {
                if (
                  !startNativeBlockDrag(editor, event, props.element, {
                    key: props.nodeKey,
                  })
                ) {
                  // native-override: Cancel browser link drag when Plate declines dragging this file node.
                  event.preventDefault();
                }
              }}
            >
              <div className={cn('flex min-w-0 items-center')}>
                <div className="me-3 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60">
                  <FileTextIcon className="size-5" />
                </div>
                <div className="min-w-0">
                  <MiddleTruncate className="flex text-foreground/90">
                    {props.element.name || props.element.url}
                  </MiddleTruncate>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {extension ? `${extension} file` : 'Attachment'}
                  </div>
                </div>
              </div>
            </a>
          </div>
          <Caption align="start" element={props.element}>
            {props.children}
          </Caption>
        </figure>
      </EditorElement>
    </MediaToolbar>
  );
}
