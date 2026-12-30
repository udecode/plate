'use client';

import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  elementOf,
  type ElementNode,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
  textOf,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import { useEditor, useEditorSelector, useNodeKey } from 'platejs/react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';

import type { getMediaTextAlign } from './media-shell';

export { getMediaTextAlign } from './media-shell';

const captionVariants = cva('max-w-full', {
  defaultVariants: {
    align: 'center',
  },
  variants: {
    align: {
      center: 'mx-auto justify-center text-center',
      end: 'ms-auto justify-end text-end',
      left: '[margin-right:auto] [justify-content:left] [text-align:left]',
      right: '[margin-left:auto] [justify-content:right] [text-align:right]',
      start: 'me-auto justify-start text-start',
    },
  },
});

function useCaptionFocused(nodeKey: NodeKey) {
  return useEditorSelector(
    (editor) => {
      const selection = selectionOf(editor);
      if (selection?.kind === 'node') return false;
      const range = rangeOf(selection);
      const block = range ? elementOf(editor, nodeKey) : null;
      if (!range || !block || range.focus.root !== block.root) return false;
      return (
        (range.anchor.pos >= block.start && range.anchor.pos <= block.end) ||
        (range.focus.pos >= block.start && range.focus.pos <= block.end)
      );
    },
    { dependsOn: 'selection' }
  );
}

export function Caption({
  align,
  children,
  className,
  element,
  placeholder = 'Write a caption...',
  style,
  ...props
}: React.ComponentProps<'figcaption'> & {
  align?: ReturnType<typeof getMediaTextAlign>;
  element: ElementNode;
  placeholder?: string;
}) {
  const nodeKey = useNodeKey();
  const width = 'width' in element ? element.width : undefined;
  const empty = useEditorSelector(
    (current) => textOf(current, nodeKey).length === 0,
    { dependsOn: nodeKey }
  );
  const focused = useCaptionFocused(nodeKey);
  const hidden = !focused && empty;

  return (
    <figcaption
      {...props}
      className={cn(
        captionVariants({ align }),
        'relative mt-2 min-h-6 w-full bg-inherit p-0 font-[inherit] text-inherit',
        focused && empty && 'flex items-center',
        'after:pointer-events-none after:text-muted-foreground after:content-[attr(data-placeholder)]',
        'print:placeholder:text-transparent',
        className
      )}
      data-placeholder={empty ? placeholder : undefined}
      hidden={hidden}
      style={{
        ...style,
        width:
          typeof width === 'number' || typeof width === 'string'
            ? width
            : undefined,
      }}
    >
      {children}
    </figcaption>
  );
}

export function CaptionButton({
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const editor = useEditor();
  const nodeKey = useNodeKey();

  return (
    <Button
      {...props}
      onClick={(...args) => {
        onClick?.(...args);
        const [event] = args;

        if (event.defaultPrevented) return;

        const block = elementOf(editor, nodeKey);
        if (!block) return;

        if (!editor.readOnly) {
          editor.update((tx) => {
            select(tx, point(block.start, block.root));
          });
        }
        focusEditor(editor, block.root ? { root: block.root } : undefined);
      }}
    />
  );
}
