import type { BaseFilePlugin } from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { CaptionStatic } from './caption-static';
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

export function FileElementStatic(
  props: EditorElementProps<typeof BaseFilePlugin>
) {
  const { name, url } = props.element;
  const extension = deriveExtension(name, url);

  return (
    <EditorElement className="my-2 rounded-md" {...props}>
      <figure className="group relative m-0 [&>figcaption]:text-start">
        <a
          aria-label={name || 'Download file'}
          className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm transition-colors hover:bg-muted/70"
          download={name}
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <div className="flex min-w-0 items-center">
            <div className="me-3 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60">
              <svg
                aria-hidden="true"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                viewBox="0 0 24 24"
              >
                <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                <path d="M10 9H8" />
                <path d="M16 13H8" />
                <path d="M16 17H8" />
              </svg>
            </div>
            <div className="min-w-0">
              <MiddleTruncate className="flex text-foreground/90">
                {name || url}
              </MiddleTruncate>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {extension ? `${extension} file` : 'Attachment'}
              </div>
            </div>
          </div>
        </a>
        <CaptionStatic align="start" element={props.element}>
          {props.children}
        </CaptionStatic>
      </figure>
    </EditorElement>
  );
}
