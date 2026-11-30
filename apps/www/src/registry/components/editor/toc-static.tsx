import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ElementApi } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import { BaseTocPlugin } from 'platejs/toc';
import * as React from 'react';

import { buttonVariants } from '@/components/ui/button';

const headingItemVariants = cva(
  'block h-auto w-full truncate rounded-sm px-0.5 py-1.5 text-start font-medium text-muted-foreground',
  {
    variants: {
      level: {
        1: 'ps-0.5',
        2: 'ps-[26px]',
        3: 'ps-[50px]',
        4: 'ps-[74px]',
        5: 'ps-[98px]',
        6: 'ps-[122px]',
      },
    },
  }
);

const indentLevels = [1, 2, 3, 4, 5, 6] as const;

export function TocElementStatic(
  props: EditorElementProps<typeof BaseTocPlugin>
) {
  const headingList = props.editor.plugin(BaseTocPlugin).read.headings();
  const minLevel =
    headingList.length > 0
      ? Math.min(...headingList.map((item) => item.level))
      : 1;

  return (
    <EditorElement {...props} className="mb-1 p-0">
      <nav aria-label="Table of contents">
        {headingList.length > 0 ? (
          headingList.map((item) => {
            const entry = props.editor.read.nodes.get(item.key);
            const headingId =
              entry && ElementApi.isElement(entry[0]) ? entry[0].id : undefined;
            const levelClassName = headingItemVariants({
              level: indentLevels[item.level - minLevel] ?? 1,
            });

            return headingId ? (
              <a
                key={item.key}
                className={cn(
                  buttonVariants({ variant: 'ghost' }),
                  levelClassName,
                  'cursor-pointer underline decoration-[0.5px] underline-offset-4 hover:bg-accent hover:text-foreground'
                )}
                href={`#heading-${headingId}`}
              >
                {item.title}
              </a>
            ) : (
              <span key={item.key} className={cn(levelClassName, 'text-sm')}>
                {item.title}
              </span>
            );
          })
        ) : (
          <div className="text-sm text-muted-foreground">
            Create a heading to display the table of contents.
          </div>
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

export const BaseTocKit = [
  BaseTocPlugin.configure({ component: TocElementStatic }),
];
