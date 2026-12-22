import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ElementApi, isValidBookmarkSlug } from 'platejs';
import type { LayoutIntrospector } from 'platejs/pagination';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import { BaseTocPlugin } from 'platejs/toc';
import * as React from 'react';

import { buttonVariants } from '@/components/ui/button';

const headingItemVariants = cva(
  'flex h-auto w-full items-baseline justify-between gap-2 rounded-sm px-0.5 py-1.5 text-start font-medium text-muted-foreground',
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

export function TocElementStatic({
  layoutIntrospector,
  ...props
}: EditorElementProps<typeof BaseTocPlugin> & {
  layoutIntrospector?: LayoutIntrospector | null;
}) {
  const toc = props.editor.plugin(BaseTocPlugin);
  const allHeadings = toc.read.headings();
  const leadingEntry =
    allHeadings.length >= 2 &&
    allHeadings[0].level === 1 &&
    allHeadings.every((item, index) => index === 0 || item.level > 1)
      ? props.editor.read.nodes.get(allHeadings[0].key)
      : undefined;
  const headingList =
    leadingEntry && leadingEntry[1].length === 1 && leadingEntry[1][0] === 0
      ? allHeadings.slice(1)
      : allHeadings;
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
            const headingNode =
              entry && ElementApi.isElement(entry[0]) ? entry[0] : undefined;
            const anchorHref = isValidBookmarkSlug(headingNode?.bookmark)
              ? `#${headingNode.bookmark}`
              : headingNode?.id
                ? `#heading-${encodeURIComponent(headingNode.id)}`
                : undefined;
            const levelClassName = headingItemVariants({
              level: indentLevels[item.level - minLevel] ?? 1,
            });
            const pageNumber =
              layoutIntrospector !== undefined
                ? (toc.read.pageOfHeading(item.key, layoutIntrospector)
                    ?.displayPageNumber ?? null)
                : (item.pageNumber ?? null);

            return anchorHref ? (
              <a
                key={item.key}
                className={cn(
                  buttonVariants({ variant: 'ghost' }),
                  levelClassName,
                  'cursor-pointer hover:bg-accent hover:text-foreground'
                )}
                href={anchorHref}
              >
                <span className="min-w-0 truncate underline decoration-[0.5px] underline-offset-4">
                  {item.title}
                </span>
                {pageNumber !== null && (
                  <span
                    className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
                    data-slot="toc-page-number"
                  >
                    {pageNumber}
                  </span>
                )}
              </a>
            ) : (
              <span key={item.key} className={cn(levelClassName, 'text-sm')}>
                <span className="min-w-0 truncate">{item.title}</span>
                {pageNumber !== null && (
                  <span
                    className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
                    data-slot="toc-page-number"
                  >
                    {pageNumber}
                  </span>
                )}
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
