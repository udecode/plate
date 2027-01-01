'use client';

import { cn } from 'cn';
import { draw, type ElementNode } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/react';

const tableContainerClass =
  'my-4 max-w-full overflow-x-auto overscroll-x-contain rounded-md border border-border';

const tableClass = 'w-full border-collapse text-sm';

const rowClass = 'border-b border-border last:border-b-0';

const figureClass = 'my-4';

const imageContainerClass = 'select-none';

const imageClass =
  'max-h-[420px] max-w-full rounded-md border bg-muted/30 object-contain';

const emptyImageClass =
  'flex h-32 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground';

const captionClass = 'mt-1.5 text-xs text-muted-foreground';

export const markdownTableDomSpec = () =>
  draw({
    tag: 'div',
    className: tableContainerClass,
    children: [
      {
        tag: 'table',
        attrs: { class: tableClass },
        children: [{ tag: 'tbody', children: [0] }],
      },
    ],
  });

export const markdownTableRowDomSpec = () =>
  draw({ tag: 'tr', className: rowClass });

function cellProps(element: ElementNode) {
  const isHeader = Boolean(element.header);
  return {
    tag: isHeader ? ('th' as const) : ('td' as const),
    className: cn(
      'min-w-24 border-e border-border px-3 py-2 text-start align-top last:border-e-0',
      isHeader && 'bg-muted/50 font-semibold'
    ),
  };
}

export const markdownTableCellDomSpec = (element: ElementNode) =>
  draw(cellProps(element));

function imageProps(element: ElementNode) {
  return {
    alt: typeof element.alt === 'string' ? element.alt : '',
    url: typeof element.url === 'string' ? element.url : undefined,
  };
}

export function markdownImageDomSpec(element: ElementNode) {
  const { alt, url } = imageProps(element);
  return draw({
    tag: 'figure',
    className: figureClass,
    children: [
      {
        tag: 'div',
        attrs: { class: imageContainerClass },
        children: [
          url
            ? {
                tag: 'img',
                attrs: { alt, class: imageClass, src: url },
                children: [],
              }
            : {
                tag: 'div',
                attrs: { class: emptyImageClass },
                children: ['Empty image'],
              },
          ...(alt
            ? [
                {
                  tag: 'figcaption',
                  attrs: { class: captionClass },
                  children: [alt],
                },
              ]
            : []),
        ],
      },
    ],
  });
}

export function MarkdownTableElement(props: EditorElementProps) {
  return (
    <EditorElement {...props} as="div" className={tableContainerClass}>
      <table className={tableClass}>
        <tbody>{props.children}</tbody>
      </table>
    </EditorElement>
  );
}

export function MarkdownTableRowElement(props: EditorElementProps) {
  return <EditorElement {...props} as="tr" className={rowClass} />;
}

export function MarkdownTableCellElement(props: EditorElementProps) {
  const { tag, className } = cellProps(props.element);
  return <EditorElement {...props} as={tag} className={className} />;
}

export function MarkdownImageElement(props: EditorElementProps) {
  const { alt, url } = imageProps(props.element);
  return (
    <EditorElement {...props} as="figure" className={figureClass}>
      <div contentEditable={false} className={imageContainerClass}>
        {url ? (
          // oxlint-disable-next-line next/no-img-element -- Markdown images reference arbitrary user-provided URLs.
          <img alt={alt} className={imageClass} src={url} />
        ) : (
          <div className={emptyImageClass}>Empty image</div>
        )}
        {alt ? <figcaption className={captionClass}>{alt}</figcaption> : null}
      </div>
      {props.children}
    </EditorElement>
  );
}
