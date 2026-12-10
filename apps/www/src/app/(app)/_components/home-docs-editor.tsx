'use client';

import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import { CopilotKit } from '@/registry/components/editor/copilot';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  FloatingDiscussionKit,
  FloatingDiscussionSlots,
} from '@/registry/components/editor/floating-discussion';
import { LockKit } from '@/registry/components/editor/lock';
import { EditorKit } from '@/registry/components/editor/plugins';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  HOME_DOCS_PRESENCE,
  HOME_DOCS_THREAD,
  HOME_USERS,
  homeDocsComments,
  homeDocsValue,
} from './home-content';

const MAYA_COLOR = '#7C3AED';
const MAYA_DWELL_MS = 3600;

// The margin column for discussion cards appears from this container width.
const MARGIN_COLUMN_MIN = 560;
const MAYA_LABEL_WIDTH = 44;

type Caret = Readonly<{
  /** The name tag hangs to the left when the caret is at the right edge. */
  flip: boolean;
  height: number;
  left: number;
  top: number;
}>;

const findCaret = (container: HTMLElement, after: string): Caret | null => {
  const editable = container.querySelector<HTMLElement>('[data-editor="true"]');

  if (!editable) return null;

  const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.nodeValue?.indexOf(after) ?? -1;

    if (index === -1) continue;

    const range = document.createRange();
    const offset = index + after.length;

    range.setStart(node, offset);
    range.setEnd(node, offset);

    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();

    if (rect.height === 0) return null;

    const frame = container.getBoundingClientRect();

    const left = rect.left - frame.left + container.scrollLeft;

    return {
      flip: left > container.clientWidth - MAYA_LABEL_WIDTH,
      height: rect.height,
      left,
      top: rect.top - frame.top + container.scrollTop,
    };
  }

  return null;
};

/**
 * A scripted teammate caret. It reads its position from the live DOM, so it
 * follows reflow and edits, and steps through the review stops on a timer.
 */
function MayaPresence({ container }: { container: HTMLElement | null }) {
  const [stop, setStop] = React.useState(0);
  const [caret, setCaret] = React.useState<Caret | null>(null);

  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStop((current) => (current + 1) % HOME_DOCS_PRESENCE.length),
      MAYA_DWELL_MS
    );

    return () => window.clearInterval(timer);
  }, []);

  React.useEffect(() => {
    if (!container) return undefined;

    let frame = 0;
    const measure = () => {
      frame = 0;

      // Fall through the stops when the reader edited the current one away.
      for (let step = 0; step < HOME_DOCS_PRESENCE.length; step += 1) {
        const after =
          HOME_DOCS_PRESENCE[(stop + step) % HOME_DOCS_PRESENCE.length];
        const next = findCaret(container, after);

        if (next) {
          setCaret((current) =>
            current &&
            current.flip === next.flip &&
            current.left === next.left &&
            current.top === next.top &&
            current.height === next.height
              ? current
              : next
          );

          return;
        }
      }

      setCaret(null);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    const mutation = new MutationObserver(schedule);

    resize.observe(container);
    mutation.observe(container, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, [container, stop]);

  if (!container || !caret) return null;

  return createPortal(
    <span
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 z-10 w-0.5 rounded-full transition-transform duration-500 ease-out motion-reduce:transition-none"
      contentEditable={false}
      data-slot="home-presence-caret"
      style={{
        backgroundColor: MAYA_COLOR,
        height: caret.height,
        transform: `translate(${caret.left}px, ${caret.top}px)`,
      }}
    >
      <span
        className={cn(
          'absolute bottom-full rounded-sm px-1 text-xs leading-4 font-semibold whitespace-nowrap text-white',
          caret.flip ? 'right-0 rounded-br-none' : 'left-0 rounded-bl-none'
        )}
        style={{ backgroundColor: MAYA_COLOR }}
      >
        Maya
      </span>
    </span>,
    container
  );
}

/** Who is in the document, for the tile header and the stage bar. */
export function HomeDocsPresenceStack({ label }: { label: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      data-slot="home-presence-stack"
    >
      <span className="flex -space-x-1">
        <span
          className="flex size-5 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 ring-card"
          style={{ backgroundColor: MAYA_COLOR }}
        >
          M
        </span>
        <span className="flex size-5 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background ring-2 ring-card">
          Y
        </span>
      </span>
      <span className="size-1.5 rounded-full bg-emerald-500" />
      {label}
    </span>
  );
}

/**
 * Opens the seeded thread with its reply box, without taking page focus. A
 * narrow editor shows the open thread as a sheet over the text, so it stays
 * closed there.
 */
function OpenThread({ container }: { container: HTMLElement | null }) {
  const editor = useEditor();

  React.useEffect(() => {
    if (!container || container.clientWidth < MARGIN_COLUMN_MIN) return;

    editor.plugin(CommentsPlugin).api.setActive([HOME_DOCS_THREAD]);
  }, [container, editor]);

  return null;
}

const DOCS_PLUGINS = [
  ...EditorKit,
  ...CopilotKit,
  ...FloatingDiscussionKit,
  ...LockKit,
  CommentsPlugin.configure({
    initialState: { initialComments: homeDocsComments },
    slots: FloatingDiscussionSlots,
  }),
];

/**
 * The one live editor on the home page. `compact` is the bento tile: no fixed
 * toolbar and tighter type. The same instance grows into the full stage.
 */
export function HomeDocsEditor({ compact }: { compact: boolean }) {
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
  const editor = useCreateEditor({
    initialValue: homeDocsValue,
    plugins: DOCS_PLUGINS,
    userId: 'user',
  });

  return (
    <TooltipProvider>
      <UserDirectoryProvider initialUsers={HOME_USERS}>
        <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
          <EditorFrame
            className={cn(
              // Accept, Reject and Resolve stay on screen instead of on hover.
              '@container [&_.editor-comment-actions]:pointer-events-auto [&_.editor-comment-actions]:opacity-100',
              // Plate AI signs with a square mark; people keep round avatars.
              '[&_[data-slot=avatar]:has(>img[alt^=Plate])]:rounded-[5px]',
              // The `ai` author hashes to the rust slot, which reads as an
              // error beside a strikethrough; its edits take the indigo slot.
              '[&_[data-editor-authored-author=ai]]:[--editor-suggestion-5:var(--editor-suggestion-7)]',
              // The tile keeps one reply box, on the comment thread.
              compact &&
                '[&_[data-comment-excerpt]]:hidden [&_[data-slot=fixed-toolbar]]:hidden [&_[data-suggestion-review]_.mb-4]:mb-0 [&_[data-suggestion-review]_[data-slot=comment-composer]]:hidden',
              // The tile's margin column is narrow, so the AI card drops its
              // avatar indent and sets its rationale smaller. On short screens
              // the thread drops its reply box so both cards fit the tile.
              compact &&
                '[&_[data-suggestion-review]>div]:ps-0 [&_[data-slot=suggestion-reason]]:py-1.5 [&_[data-slot=suggestion-reason]]:text-[13px] [@media(max-height:1000px)]:[&_[data-comment-thread]>div:has([data-slot=comment-composer])]:hidden'
            )}
            data-compact={compact ? '' : undefined}
          >
            <EditorContainer ref={setContainer}>
              <Editor
                aria-label="Docs editor"
                className={cn(
                  'min-w-0 [&_h1]:mt-0',
                  compact
                    ? 'ps-5 pe-5 pt-4 pb-6 text-sm @min-[560px]:pe-[272px] [&_h1]:text-[1.375rem] [&_h1]:leading-7 [&_h2]:mt-4 [&_h2]:text-base'
                    : 'ps-[max(1.5rem,calc(50%-470px))] pe-6 pt-8 pb-16 @min-[720px]:pe-[max(324px,calc(50%-170px))]'
                )}
                variant="none"
              />
            </EditorContainer>
            <MayaPresence container={container} />
            <OpenThread container={container} />
          </EditorFrame>
        </EditorRoot>
      </UserDirectoryProvider>
    </TooltipProvider>
  );
}
