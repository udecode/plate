'use client';

import { ArrowRightIcon } from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseCommentsPlugin } from 'platejs/comments';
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
import { readFloatingDiscussionItems } from '@/registry/components/editor/floating-discussion-layout';
import { LockKit } from '@/registry/components/editor/lock';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { EditorKit } from '@/registry/components/editor/plugins';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { HOME_MAYA_COLOR } from './home-apps';
import {
  HOME_DOCS_LINT_CANDIDATES,
  HOME_DOCS_PRESENCE,
  HOME_DOCS_THREAD,
  HOME_USERS,
  homeDocsComments,
  homeDocsValue,
} from './home-content';

const MAYA_DWELL_MS = 3600;

// The margin column for discussion cards appears from this container width.
const MARGIN_COLUMN_MIN = 560;
const MAYA_LABEL_WIDTH = 44;
// Minimum empty space to the right of a sentence end for the inline lint pill.
const LINT_INLINE_MIN_ROOM = 152;

// One lint pass: hidden, caret lands, caret selects the finding, the fix card
// holds long enough to read, then everything fades out.
const LINT_STEPS = [
  ['rest', 2600],
  ['land', 700],
  ['scan', 900],
  ['flag', 4200],
  ['fade', 500],
] as const;

type LintPhase = (typeof LINT_STEPS)[number][0];

type Box = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

const findText = (container: HTMLElement, text: string) => {
  const editable = container.querySelector<HTMLElement>('[data-editor="true"]');

  if (!editable) return null;

  const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.nodeValue?.indexOf(text) ?? -1;

    if (index === -1) continue;

    const range = document.createRange();

    range.setStart(node, index);
    range.setEnd(node, index + text.length);

    return range;
  }

  return null;
};

/** The range's first line box, in the scrolling container's coordinates. */
const boxOf = (container: HTMLElement, range: Range): Box | null => {
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();

  if (rect.height === 0) return null;

  const frame = container.getBoundingClientRect();

  return {
    height: rect.height,
    left: rect.left - frame.left + container.scrollLeft,
    top: rect.top - frame.top + container.scrollTop,
    width: rect.width,
  };
};

const sameRecord = <T extends Record<string, unknown>>(left: T, right: T) =>
  Object.keys(left).every((key) => left[key] === right[key]);

/**
 * Reads a position from the live DOM again after any reflow or edit in the
 * container, so overlays follow the text they point at.
 */
const useLiveMeasure = <T extends Record<string, unknown>>(
  container: HTMLElement | null,
  read: (container: HTMLElement) => T | null
) => {
  const [value, setValue] = React.useState<T | null>(null);

  React.useEffect(() => {
    if (!container) return undefined;

    let frame = 0;
    let animating = false;
    const measure = () => {
      frame = 0;
      const next = read(container);

      setValue((current) =>
        current && next && sameRecord(current, next) ? current : next
      );

      if (animating) frame = requestAnimationFrame(measure);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onTransitionStart = (event: TransitionEvent) => {
      if (event.target !== container.querySelector('[data-editor="true"]')) {
        return;
      }

      animating = true;
      schedule();
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== container.querySelector('[data-editor="true"]')) {
        return;
      }

      animating = false;
      schedule();
    };
    const resize = new ResizeObserver(schedule);
    const mutation = new MutationObserver(schedule);

    resize.observe(container);
    mutation.observe(container, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    container.addEventListener('transitionrun', onTransitionStart);
    container.addEventListener('transitionend', onTransitionEnd);
    container.addEventListener('transitioncancel', onTransitionEnd);
    schedule();

    return () => {
      animating = false;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      container.removeEventListener('transitionrun', onTransitionStart);
      container.removeEventListener('transitionend', onTransitionEnd);
      container.removeEventListener('transitioncancel', onTransitionEnd);
    };
  }, [container, read]);

  return value;
};

/**
 * A scripted teammate caret. It reads its position from the live DOM, so it
 * follows reflow and edits, and steps through the review stops on a timer.
 */
function MayaPresence({
  compact,
  container,
}: {
  compact: boolean;
  container: HTMLElement | null;
}) {
  const [stop, setStop] = React.useState(0);

  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStop((current) => (current + 1) % HOME_DOCS_PRESENCE.length),
      MAYA_DWELL_MS
    );

    return () => window.clearInterval(timer);
  }, []);

  const read = React.useCallback(
    (root: HTMLElement) => {
      // Fall through the stops when the reader edited the current one away.
      for (let step = 0; step < HOME_DOCS_PRESENCE.length; step += 1) {
        const range = findText(
          root,
          HOME_DOCS_PRESENCE[(stop + step) % HOME_DOCS_PRESENCE.length]
        );
        const block =
          range?.startContainer.parentElement?.closest<HTMLElement>(
            '[data-slate-node="element"], h1, h2, p'
          ) ?? null;

        range?.collapse(false);

        const box = range && boxOf(root, range);

        if (box) {
          if (compact && box.top + box.height > root.clientHeight - 28) {
            continue;
          }

          const frame = root.getBoundingClientRect();
          const blockTop = block
            ? block.getBoundingClientRect().top - frame.top + root.scrollTop
            : box.top;

          return {
            below: box.top - blockTop > 6,
            flip: box.left > root.clientWidth - MAYA_LABEL_WIDTH,
            height: box.height,
            left: box.left,
            top: box.top,
          };
        }
      }

      return null;
    },
    [compact, stop]
  );
  const caret = useLiveMeasure(container, read);

  if (!container || !caret) return null;

  return createPortal(
    <span
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 z-10 w-0.5 rounded-full transition-transform duration-500 ease-out motion-reduce:transition-none"
      contentEditable={false}
      data-slot="home-presence-caret"
      style={{
        backgroundColor: HOME_MAYA_COLOR,
        height: caret.height,
        transform: `translate(${caret.left}px, ${caret.top}px)`,
      }}
    >
      <span
        className={cn(
          'absolute rounded-sm px-1 text-xs leading-4 font-semibold whitespace-nowrap text-white',
          caret.below ? 'top-full' : 'bottom-full',
          caret.flip
            ? caret.below
              ? 'right-0 rounded-tr-none'
              : 'right-0 rounded-br-none'
            : caret.below
              ? 'left-0 rounded-tl-none'
              : 'left-0 rounded-bl-none'
        )}
        style={{ backgroundColor: HOME_MAYA_COLOR }}
      >
        Maya
      </span>
    </span>,
    container
  );
}

const readLintTarget = (root: HTMLElement) => {
  const editable = root.querySelector<HTMLElement>('[data-editor="true"]');

  if (!editable) return null;

  const style = getComputedStyle(editable);
  const frame = root.getBoundingClientRect();
  const contentRight =
    editable.getBoundingClientRect().right -
    Number.parseFloat(style.paddingRight) -
    frame.left +
    root.scrollLeft;

  for (const candidate of HOME_DOCS_LINT_CANDIDATES) {
    const phraseRange = findText(root, candidate.phrase);
    const tailRange = findText(root, candidate.tail);

    if (!phraseRange || !tailRange) continue;
    // Skip wrapped phrases so the inline sweep stays on one crisp line.
    if (phraseRange.getClientRects().length !== 1) continue;

    const box = boxOf(root, phraseRange);
    const tailBox = boxOf(root, tailRange);

    if (!box || !tailBox) continue;

    const tailRight = tailBox.left + tailBox.width;
    const room = contentRight - tailRight;

    if (room < LINT_INLINE_MIN_ROOM) continue;

    return {
      fix: candidate.fix,
      height: box.height,
      left: box.left,
      pillLeft: tailRight - box.left + 8,
      rule: candidate.rule,
      top: box.top,
      width: box.width,
    };
  }

  return null;
};

/**
 * Replays one seeded Plate AI lint finding over the text while the tile is on
 * screen. It runs on timers only: no model call, no document edit. The first
 * pointer, key or focus in the editor ends it for good, so it never competes
 * with the reader.
 */
function PlateAiLint({
  container,
  frame,
}: {
  container: HTMLElement | null;
  frame: HTMLElement | null;
}) {
  const [step, setStep] = React.useState(0);
  const [visible, setVisible] = React.useState(false);
  const [stopped, setStopped] = React.useState(false);
  const [reduced, setReduced] = React.useState(true);
  const target = useLiveMeasure(container, readLintTarget);
  const running = visible && !stopped && !reduced;

  React.useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);

    update();
    query.addEventListener('change', update);

    return () => query.removeEventListener('change', update);
  }, []);

  React.useEffect(() => {
    if (!container) return undefined;

    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
      if (!entry.isIntersecting) setStep(0);
    });

    observer.observe(container);

    return () => observer.disconnect();
  }, [container]);

  React.useEffect(() => {
    if (!frame || stopped) return undefined;

    const stop = () => setStopped(true);
    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal };

    frame.addEventListener('focusin', stop, options);
    frame.addEventListener('keydown', stop, options);
    frame.addEventListener('pointerdown', stop, options);

    return () => listening.abort();
  }, [frame, stopped]);

  React.useEffect(() => {
    if (!running) return undefined;

    const timer = window.setTimeout(
      () => setStep((current) => (current + 1) % LINT_STEPS.length),
      LINT_STEPS[step][1]
    );

    return () => window.clearTimeout(timer);
  }, [running, step]);

  if (!container || !target || !running) return null;

  const phase: LintPhase = LINT_STEPS[step][0];
  const shown = phase === 'land' || phase === 'scan' || phase === 'flag';
  const selected = phase === 'scan' || phase === 'flag';

  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 z-10"
      contentEditable={false}
      data-phase={phase}
      data-slot="home-ai-lint"
      style={{
        height: target.height,
        transform: `translate(${target.left}px, ${target.top}px)`,
        width: target.width,
      }}
    >
      <span
        className={cn(
          'absolute inset-0 origin-left rounded-[3px] bg-editor-suggestion-7/12 shadow-[inset_0_-2px_0_var(--editor-suggestion-7)] transition-[opacity,transform] duration-700 ease-out',
          shown ? 'opacity-100' : 'opacity-0',
          selected ? 'scale-x-100' : 'scale-x-0'
        )}
      />
      <span
        className={cn(
          'absolute top-0 left-0 h-full w-0.5 rounded-full bg-foreground transition-[opacity,transform] duration-700 ease-in-out',
          shown ? 'opacity-100' : 'opacity-0'
        )}
        style={{
          transform: `translateX(${selected ? target.width : 0}px)`,
        }}
      />
      <span
        className={cn(
          'absolute top-1/2 inline-flex -translate-y-1/2 items-center gap-1 rounded-md border bg-popover/95 px-1.5 py-0.5 text-xs leading-4 whitespace-nowrap text-popover-foreground shadow-xs transition-[opacity,transform] duration-200 ease-out',
          shown ? 'opacity-100' : '-translate-x-1 opacity-0'
        )}
        style={{ left: target.pillLeft }}
      >
        <span className="inline-flex items-center gap-0.5 font-semibold text-foreground">
          <PlateAiIcon
            className="size-3"
            state={phase === 'flag' ? 'serious' : 'thinking'}
          />
          {phase === 'flag' ? null : 'Plate AI'}
        </span>
        {phase === 'flag' && (
          <>
            <ArrowRightIcon className="size-2.5 text-muted-foreground" />
            <span className="font-medium text-editor-suggestion-7 underline underline-offset-2">
              {target.fix}
            </span>
          </>
        )}
      </span>
    </div>,
    container
  );
}

/**
 * Opens the seeded thread with its reply box, without taking page focus. A
 * narrow editor shows the open thread as a sheet over the text, so it stays
 * closed there.
 */
function OpenThread({
  compact,
  container,
}: {
  compact: boolean;
  container: HTMLElement | null;
}) {
  const editor = useEditor();

  React.useEffect(() => {
    const minWidth = compact ? MARGIN_COLUMN_MIN : 860;

    if (!container || container.clientWidth < minWidth) return;

    editor.plugin(CommentsPlugin).api.setActive([HOME_DOCS_THREAD]);
  }, [compact, container, editor]);

  return null;
}

const hasMarginCards = (editor: ReturnType<typeof useCreateEditor>) =>
  readFloatingDiscussionItems(editor, {
    authoredPlugin: AuthoredPlugin,
    commentsPlugin: BaseCommentsPlugin,
    includeSuggestions: true,
  }).length > 0;

/**
 * Whether any open comment, pending suggestion or draft comment needs the
 * margin column, read from the same stores the column reads.
 */
const useHasMarginCards = (editor: ReturnType<typeof useCreateEditor>) => {
  const [cards, setCards] = React.useState(() => hasMarginCards(editor));

  React.useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;

      frame = requestAnimationFrame(() => {
        frame = 0;
        setCards(hasMarginCards(editor));
      });
    };
    const { api: comments } = editor.plugin(CommentsPlugin);
    const unsubscribes = [
      comments.subscribeThreads(schedule),
      comments.subscribeAttachments(schedule),
      comments.subscribeSnapshot(schedule),
      editor.subscribeCommit((commit) => {
        if (commit.changed.hasAny('document')) schedule();
      }),
      editor.plugin(AuthoredPlugin).api.subscribeChanges(schedule),
    ];

    schedule();

    return () => {
      cancelAnimationFrame(frame);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [editor]);

  return cards;
};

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
  const [frame, setFrame] = React.useState<HTMLDivElement | null>(null);
  const editor = useCreateEditor({
    initialValue: homeDocsValue,
    plugins: DOCS_PLUGINS,
    userId: 'user',
  });
  const cards = useHasMarginCards(editor);

  return (
    <TooltipProvider>
      <UserDirectoryProvider initialUsers={HOME_USERS}>
        <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
          <EditorFrame
            ref={setFrame}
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
                '[&_[data-suggestion-review]>div]:ps-0 [&_[data-slot=suggestion-reason]]:py-1.5 [&_[data-slot=suggestion-reason]]:text-[13px] [@media(max-height:1000px)]:[&_[data-comment-thread]>div:nth-of-type(n+2)]:hidden'
            )}
            data-compact={compact ? '' : undefined}
          >
            <EditorContainer ref={setContainer}>
              <Editor
                aria-label="Docs editor"
                className={cn(
                  'min-w-0 [&_h1]:mt-0',
                  // The start padding clears the block gutter, which hangs
                  // 22px left of each block and holds the lock on §8.4.
                  compact
                    ? 'ps-9 pe-5 pt-4 pb-6 text-sm [&_h1]:text-[1.25rem] [&_h1]:leading-7 [&_h2]:mt-4 [&_h2]:text-base'
                    : 'ps-5 pe-4 pt-6 pb-16 sm:ps-[max(2.25rem,calc(50%-470px))] sm:pe-6 sm:pt-8',
                  // The margin column is reserved only while it has cards.
                  // Clearing the last one eases the text back to full width;
                  // a new card reserves the column at once so it never opens
                  // as a popover first.
                  cards
                    ? compact
                      ? '@min-[560px]:pe-[264px]'
                      : '@min-[860px]:pe-[max(324px,calc(50%-170px))]'
                    : [
                        'transition-[padding] duration-300 ease-out motion-reduce:transition-none',
                        compact
                          ? '@min-[560px]:pe-9'
                          : '@min-[860px]:ps-[max(2.25rem,calc(50%-340px))] @min-[860px]:pe-[max(2.25rem,calc(50%-340px))]',
                      ]
                )}
                variant="none"
              />
            </EditorContainer>
            <MayaPresence compact={compact} container={container} />
            <PlateAiLint container={container} frame={frame} />
            <OpenThread compact={compact} container={container} />
          </EditorFrame>
        </EditorRoot>
      </UserDirectoryProvider>
    </TooltipProvider>
  );
}
