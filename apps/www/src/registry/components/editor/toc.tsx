'use client';

import { cva } from 'class-variance-authority';
import type { NodeKey } from 'platejs';
import { BaseDetailsPlugin } from 'platejs/details';
import {
  type EditorElementProps,
  NavigationFeedbackPlugin,
  EditorElement,
  useEditor,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import { TocPlugin } from 'platejs/toc/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

const headingItemVariants = cva(
  'block h-auto w-full cursor-pointer truncate rounded-sm px-0.5 py-1.5 text-start font-medium text-muted-foreground underline decoration-[0.5px] underline-offset-4 hover:bg-accent hover:text-foreground',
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

export function TocElement({
  isScroll = true,
  topOffset = 80,
  ...props
}: EditorElementProps<typeof TocPlugin> & {
  isScroll?: boolean;
  topOffset?: number;
}) {
  const editor = useEditor();
  const navigation = editor.plugin(NavigationFeedbackPlugin);
  const details = editor.plugin(BaseDetailsPlugin);
  const openDetailsHolding = (key: NodeKey) => {
    const path = (details.installed && editor.read.nodes.path(key)) || [];
    const closedKeys = path.flatMap((childIndex, depth) => {
      const ancestor = path.slice(0, depth);
      const isTitle = childIndex === 0;
      const detailsKey =
        depth > 0 &&
        !isTitle &&
        editor.read.nodes.get(ancestor, { type: BaseDetailsPlugin })
          ? editor.key(ancestor)
          : undefined;

      return detailsKey && !details.api.isOpen(detailsKey) ? [detailsKey] : [];
    });

    for (const detailsKey of closedKeys) {
      details.api.setOpen(detailsKey, true);
    }

    return closedKeys.length > 0;
  };
  const selected = useElementSelected({ mode: 'text' });
  const headingList = useEditorSelector(
    (innerEditor) => innerEditor.plugin(TocPlugin).read.headings(),
    {
      equalityFn: (previous, next) =>
        previous.length === next.length &&
        previous.every((heading, index) => {
          const nextHeading = next[index];

          return (
            heading.key === nextHeading?.key &&
            heading.level === nextHeading.level &&
            heading.title === nextHeading.title
          );
        }),
      dependsOn: 'document',
    }
  );

  const minLevel =
    headingList.length > 0
      ? Math.min(...headingList.map((item) => item.level))
      : 1;

  return (
    <EditorElement {...props} className="mb-1 p-0">
      <nav
        aria-label="Table of contents"
        className="rounded-sm data-[selected=true]:bg-primary/10"
        contentEditable={false}
        data-selected={selected}
      >
        {headingList.length > 0 ? (
          headingList.map((item) => (
            <Button
              key={item.key}
              variant="ghost"
              className={headingItemVariants({
                level: indentLevels[item.level - minLevel] ?? 1,
              })}
              onClick={(event) => {
                event.preventDefault();

                const navigate = () => {
                  const entry = editor.read.nodes.get(item.key);

                  if (!entry) return;

                  if (isScroll) {
                    editor.api.dom.scrollIntoView(entry[1], {
                      behavior: window.matchMedia(
                        '(prefers-reduced-motion: reduce)'
                      ).matches
                        ? 'auto'
                        : 'smooth',
                      block: 'start',
                      scrollMargin: { top: topOffset },
                      scrollMode: 'always',
                    });
                  }
                  navigation.api.flashTarget({
                    key: item.key,
                    attributes: {
                      className: 'rounded-md bg-highlight/30',
                    },
                  });
                };

                if (openDetailsHolding(item.key)) {
                  requestAnimationFrame(navigate);
                } else {
                  navigate();
                }
              }}
            >
              {item.title}
            </Button>
          ))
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

export const TocKit = [
  TocPlugin.configure({
    component: TocElement,
  }),
];
