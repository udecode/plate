'use client';

import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  type EditorElementProps,
  NavigationFeedbackPlugin,
  EditorElement,
  useEditor,
  useEditorEditableElement,
  useEditorScrollElement,
  useEditorSelector,
} from 'platejs/react';
import type { Heading } from 'platejs/toc';
import { TocPlugin, useTocHeadingPage } from 'platejs/toc/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

const headingItemVariants = cva(
  'flex h-auto w-full cursor-pointer items-baseline justify-between gap-2 rounded-sm px-0.5 py-1.5 text-start font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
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

const sameHeadingList = <
  T extends { key: string; level: number; title: string },
>(
  previous: readonly T[],
  next: readonly T[]
) =>
  previous === next ||
  (previous.length === next.length &&
    previous.every(
      (item, index) =>
        item.key === next[index]?.key &&
        item.level === next[index]?.level &&
        item.title === next[index]?.title
    ));

const indentLevels = [1, 2, 3, 4, 5, 6] as const;

/** Opens collapsed toggles around a heading, then scrolls to it and flashes it. */
const navigateToHeading = (
  editor: ReturnType<typeof useEditor>,
  key: Heading['key'],
  {
    flashClassName,
    scroll,
    topOffset,
  }: { flashClassName: string; scroll: boolean; topOffset: number }
) => {
  const navigate = () => {
    const entry = editor.read.nodes.get(key);

    if (!entry) return;

    if (scroll) {
      editor.api.dom.scrollIntoView(entry[1], {
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
        block: 'start',
        scrollMargin: { top: topOffset },
        scrollMode: 'always',
      });
    }
    editor.plugin(NavigationFeedbackPlugin).api.flashTarget({
      key,
      attributes: { className: flashClassName },
    });
  };
  if (editor.api.dom.reveal(key)) {
    requestAnimationFrame(navigate);
  } else {
    navigate();
  }
};

function TocHeadingButton({
  isScroll,
  item,
  level,
  topOffset,
}: {
  isScroll: boolean;
  item: Heading;
  level: (typeof indentLevels)[number];
  topOffset: number;
}) {
  const editor = useEditor();
  const pageLocation = useTocHeadingPage(item.key);
  const pageNumber = pageLocation?.displayPageNumber ?? null;

  return (
    <Button
      variant="ghost"
      className={headingItemVariants({ level })}
      onClick={(event) => {
        event.preventDefault();
        navigateToHeading(editor, item.key, {
          flashClassName: 'rounded-md bg-highlight/30',
          scroll: isScroll,
          topOffset,
        });
      }}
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
    </Button>
  );
}

export function TocElement({
  isScroll = true,
  topOffset = 80,
  ...props
}: EditorElementProps<typeof TocPlugin> & {
  isScroll?: boolean;
  topOffset?: number;
}) {
  const headingList = useEditorSelector(
    (innerEditor) => innerEditor.plugin(TocPlugin).read.headings(),
    { dependsOn: 'document', equalityFn: sameHeadingList }
  );

  const minLevel =
    headingList.length > 0
      ? Math.min(...headingList.map((item) => item.level))
      : 1;

  return (
    <EditorElement {...props} className="group/selected mb-1 p-0">
      <nav
        aria-label="Table of contents"
        className="rounded-sm group-data-[editor-selection-mode~=text]/selected:bg-primary/10"
        contentEditable={false}
      >
        {headingList.length > 0 ? (
          headingList.map((item) => (
            <TocHeadingButton
              isScroll={isScroll}
              item={item}
              key={item.key}
              level={indentLevels[item.level - minLevel] ?? 1}
              topOffset={topOffset}
            />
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

const sidebarItemVariants = cva(
  'flex h-auto w-full items-baseline justify-between gap-2 rounded-md px-2 py-1 text-start text-xs leading-5',
  {
    variants: {
      active: {
        false: 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
        true: 'bg-accent/80 font-medium text-foreground',
      },
      depth: {
        0: 'ps-2',
        1: 'ps-4',
        2: 'ps-6',
      },
    },
  }
);

const sidebarDepths = [0, 1, 2] as const;
const tickWidths = ['14px', '10px', '7px'] as const;

function TocSidebarItem({
  active,
  depth,
  item,
  topOffset,
}: {
  active: boolean;
  depth: (typeof sidebarDepths)[number];
  item: Heading;
  topOffset: number;
}) {
  const editor = useEditor();
  const pageLocation = useTocHeadingPage(item.key);
  const pageNumber = pageLocation?.displayPageNumber ?? null;

  return (
    <Button
      aria-current={active ? 'location' : undefined}
      className={sidebarItemVariants({ active, depth })}
      onClick={(event) => {
        event.preventDefault();
        navigateToHeading(editor, item.key, {
          flashClassName: 'rounded-md bg-highlight/25',
          scroll: true,
          topOffset,
        });
      }}
      variant="ghost"
    >
      <span className="min-w-0 truncate">{item.title}</span>
      {pageNumber !== null && (
        <span
          className="shrink-0 text-[11px] font-normal text-muted-foreground tabular-nums"
          data-slot="toc-page-number"
        >
          {pageNumber}
        </span>
      )}
    </Button>
  );
}

/**
 * A rail of heading ticks in the editor's left gutter. Hovering or focusing it
 * opens the outline. The rail hides when the gutter is too narrow for it.
 */
export function TocSidebar({
  className,
  maxShowCount = 20,
  topOffset = 80,
}: {
  className?: string;
  maxShowCount?: number;
  topOffset?: number;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const editable = useEditorEditableElement(editor);
  const headingList = useEditorSelector(
    (innerEditor) => innerEditor.plugin(TocPlugin).read.headings(),
    { dependsOn: 'document', equalityFn: sameHeadingList }
  );
  const [activeKey, setActiveKey] = React.useState<Heading['key'] | null>(null);
  const [hasGutter, setHasGutter] = React.useState(false);

  React.useLayoutEffect(() => {
    if (!editable) return undefined;

    const measure = () =>
      setHasGutter(
        Number.parseFloat(getComputedStyle(editable).paddingLeft) >= 48
      );
    const observer = new ResizeObserver(measure);

    observer.observe(editable);
    measure();

    return () => observer.disconnect();
  }, [editable]);

  // The active heading is the last one whose top has passed `topOffset`.
  React.useEffect(() => {
    let frame = 0;

    const update = () => {
      frame = 0;

      const scrolls =
        scrollElement &&
        scrollElement.scrollHeight > scrollElement.clientHeight;
      const top =
        (scrolls ? scrollElement.getBoundingClientRect().top : 0) + topOffset;
      let nextKey = headingList[0]?.key ?? null;

      for (const heading of headingList) {
        const entry = editor.read.nodes.get(heading.key);
        const element = entry && editor.api.dom.resolveDOMNode(entry[0]);

        if (!element) continue;
        if (element.getBoundingClientRect().top > top + 1) break;
        nextKey = heading.key;
      }

      setActiveKey(nextKey);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    schedule();
    scrollElement?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);

    return () => {
      cancelAnimationFrame(frame);
      scrollElement?.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [editor, headingList, scrollElement, topOffset]);

  if (headingList.length === 0) return null;

  const minLevel = Math.min(...headingList.map((item) => item.level));
  const depthOf = (item: Heading) => sidebarDepths[item.level - minLevel] ?? 2;

  return (
    <div
      className={cn(
        'pointer-events-none sticky top-0 left-0 z-30 hidden h-0',
        hasGutter && 'lg:block',
        className
      )}
      data-slot="toc-sidebar"
    >
      <div className="group pointer-events-auto absolute top-0 left-0 max-h-[400px]">
        <div className="relative z-10 ml-2 flex flex-col justify-center py-2 pr-4 pl-1.5">
          <div className="flex flex-col gap-3">
            {headingList.slice(0, maxShowCount).map((item) => (
              <div
                className={cn(
                  'h-0.5 rounded-full',
                  item.key === activeKey
                    ? 'bg-foreground'
                    : 'bg-foreground/20 group-hover:bg-foreground/30'
                )}
                key={item.key}
                style={{
                  marginInlineStart: `${depthOf(item) * 3}px`,
                  width: tickWidths[depthOf(item)],
                }}
              />
            ))}
          </div>

          <nav
            aria-label="Table of contents"
            className={cn(
              'absolute -top-2 left-2 z-30 transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none',
              'pointer-events-none -translate-x-2 opacity-0',
              'group-focus-within:pointer-events-auto group-focus-within:translate-x-0 group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:translate-x-0 group-hover:opacity-100'
            )}
          >
            <div className="max-h-96 w-[240px] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-md">
              {headingList.map((item) => (
                <TocSidebarItem
                  active={item.key === activeKey}
                  depth={depthOf(item)}
                  item={item}
                  key={item.key}
                  topOffset={topOffset}
                />
              ))}
            </div>
          </nav>
        </div>
      </div>
    </div>
  );
}

export const TocKit = [
  TocPlugin.configure({
    component: TocElement,
  }),
];
