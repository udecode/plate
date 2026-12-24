'use client';

import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  type ElementNode,
  type Path,
  isRange,
  nodeText,
  pathIsDescendant,
  focusEditor,
  nodesGet,
  pointsStart,
  selectionGet,
  selectionNodeEntries,
  selectionSet,
} from 'platejs';
import {
  type RenderElementProps,
  useEditor,
  useEditorSelector,
  useElement,
  usePath,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import type { getMediaTextAlign } from './caption-static';

export { getMediaTextAlign } from './caption-static';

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

function useCaptionFocused(path: Path) {
  return useEditorSelector((editor) => {
    // A media NodeSelection also reads as a caret at the caption start.
    if (selectionNodeEntries(editor).length > 0) return false;

    const selection = selectionGet(editor);

    return (
      isRange(selection) &&
      (pathIsDescendant(selection.anchor.path, path) ||
        pathIsDescendant(selection.focus.path, path))
    );
  });
}

export function Caption({
  align,
  children,
  className,
  element,
  placeholder = 'Write a caption...',
  slots: _slots,
  style,
  ...props
}: React.ComponentProps<'figcaption'> & {
  align?: ReturnType<typeof getMediaTextAlign>;
  element: ElementNode;
  placeholder?: string;
  slots: RenderElementProps['slots'];
}) {
  const editor = useEditor();
  const path = usePath();
  const nodeKey = editor.key(element);
  const width = 'width' in element ? element.width : undefined;
  const empty = useEditorSelector(
    (current) => nodeText(nodesGet(current, path)?.[0] ?? element).length === 0,
    { dependsOn: { nodeKey } }
  );
  const focused = useCaptionFocused(path);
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
  const element = useElement();

  return (
    <Button
      {...props}
      onClick={(...args) => {
        onClick?.(...args);
        const [event] = args;

        if (event.defaultPrevented) return;

        const point = pointsStart(editor, element);

        if (!point) return;

        if (!editor.state.readOnly) {
          editor.update((tx) => {
            selectionSet(tx, point);
          });
        }
        focusEditor(editor);
      }}
    />
  );
}
