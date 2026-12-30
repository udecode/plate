'use client';

import { cn } from 'cn';
import { type EditorElementProps, EditorElement } from 'platejs/react';

export function MarkdownTableElement(props: EditorElementProps) {
  return (
    <EditorElement
      {...props}
      as="div"
      className="my-4 max-w-full overflow-x-auto overscroll-x-contain rounded-md border border-border"
    >
      <table className="w-full border-collapse text-sm">
        <tbody>{props.children}</tbody>
      </table>
    </EditorElement>
  );
}

export function MarkdownTableRowElement(props: EditorElementProps) {
  return (
    <EditorElement
      {...props}
      as="tr"
      className="border-b border-border last:border-b-0"
    />
  );
}

export function MarkdownTableCellElement(props: EditorElementProps) {
  const isHeader = Boolean(props.element.header);

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        'min-w-24 border-e border-border px-3 py-2 text-start align-top last:border-e-0',
        isHeader && 'bg-muted/50 font-semibold'
      )}
    />
  );
}

export function MarkdownImageElement(props: EditorElementProps) {
  const alt =
    typeof props.element.alt === 'string' ? props.element.alt : undefined;
  const url =
    typeof props.element.url === 'string' ? props.element.url : undefined;

  return (
    <EditorElement {...props} as="figure" className="my-4">
      <div contentEditable={false} className="select-none">
        {url ? (
          // oxlint-disable-next-line next/no-img-element -- Markdown images reference arbitrary user-provided URLs.
          <img
            alt={alt ?? ''}
            className="max-h-[420px] max-w-full rounded-md border bg-muted/30 object-contain"
            src={url}
          />
        ) : (
          <div className="flex h-32 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            Empty image
          </div>
        )}
        {alt ? (
          <figcaption className="mt-1.5 text-xs text-muted-foreground">
            {alt}
          </figcaption>
        ) : null}
      </div>
      {props.children}
    </EditorElement>
  );
}
