'use client';

import type { LintRule } from 'platejs/lint';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import { RichTextEditor } from '@/registry/blocks/editor-ai/components/editor/rich-text-editor';
import {
  commaSpacing,
  fillerWords,
  isProse,
} from '@/registry/components/editor/lint';

import { HOME_MAYA_COLOR } from './home-apps';
import {
  HOME_DOCS_PRESENCE,
  HOME_USERS,
  homeDocsComments,
  homeDocsValue,
} from './home-content';

const MAYA_DWELL_MS = 6000;
const MAYA_LABEL_HEIGHT = 18;
const MAYA_LABEL_WIDTH = 48;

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
    const editable = container.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );

    resize.observe(container);
    if (editable) resize.observe(editable);
    mutation.observe(container, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    container.addEventListener('scroll', schedule, { passive: true });
    container.addEventListener('transitionrun', onTransitionStart);
    container.addEventListener('transitionend', onTransitionEnd);
    container.addEventListener('transitioncancel', onTransitionEnd);
    schedule();

    return () => {
      animating = false;
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      container.removeEventListener('scroll', schedule);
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
          const visibleTop = box.top - root.scrollTop;
          const visibleBottom = visibleTop + box.height;

          if (
            visibleTop < 2 ||
            visibleBottom > root.clientHeight - (compact ? 28 : 4)
          ) {
            continue;
          }

          const frame = root.getBoundingClientRect();
          const blockTop = block
            ? block.getBoundingClientRect().top - frame.top + root.scrollTop
            : box.top;

          const wrapped = box.top - blockTop > 6;
          const flip = box.left > root.clientWidth - MAYA_LABEL_WIDTH;
          let placement: 'above' | 'below' | 'beside' = wrapped
            ? flip
              ? 'below'
              : 'beside'
            : 'above';

          // When scroll pulls the heading close to the top edge, an "above"
          // badge would clip to a sliver. Move it beside the caret or skip.
          if (placement === 'above' && visibleTop < MAYA_LABEL_HEIGHT) {
            if (flip) continue;
            placement = 'beside';
          }
          if (
            placement === 'below' &&
            visibleBottom + MAYA_LABEL_HEIGHT > root.clientHeight
          ) {
            continue;
          }

          return {
            flip,
            height: box.height,
            left: box.left,
            placement,
            top: box.top,
          } as const;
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
      className="pointer-events-none absolute top-0 left-0 z-10 w-0.5 rounded-full"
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
          caret.placement === 'beside' && 'top-0 left-full rounded-tl-none',
          caret.placement === 'above' &&
            (caret.flip
              ? 'right-0 bottom-full rounded-br-none'
              : 'bottom-full left-0 rounded-bl-none'),
          caret.placement === 'below' &&
            (caret.flip
              ? 'top-full right-0 rounded-tr-none'
              : 'top-full left-0 rounded-tl-none')
        )}
        style={{ backgroundColor: HOME_MAYA_COLOR }}
      >
        Maya
      </span>
    </span>,
    container
  );
}

const HOME_DOCS_LINT_RULES: readonly LintRule[] = [
  {
    check: (text, { block, editor }) =>
      isProse(editor, block)
        ? Array.from(text.matchAll(/\baudit ledger\b/gi), (match) => ({
            end: match.index + match[0].length,
            fixes: [{ label: 'immutable ledger', text: 'immutable ledger' }],
            message:
              'SOC 2 CC7.2 requires an immutable ledger for approval logs.',
            start: match.index,
          }))
        : [],
    id: 'compliance/immutable-ledger',
    severity: 'error',
  },
  {
    check: (text, { block, editor }) => {
      if (!isProse(editor, block)) return [];

      const findings = [];

      for (const match of text.matchAll(/\b(encrypted\s+)?backup stores\b/gi)) {
        if (match[1]) continue;

        findings.push({
          end: match.index + match[0].length,
          fixes: [
            {
              label: 'encrypted backup stores',
              text: 'encrypted backup stores',
            },
          ],
          message: 'DPA §4.2 requires specifying encrypted backup stores.',
          start: match.index,
        });
      }

      return findings;
    },
    id: 'compliance/backup-encryption',
    severity: 'warning',
  },
  {
    check: (text, { block, editor }) =>
      isProse(editor, block)
        ? Array.from(
            text.matchAll(/\bSection\s+(\d+(?:\.\d+)*)\b/g),
            (match) => ({
              end: match.index + match[0].length,
              fixes: [{ label: `§${match[1]}`, text: `§${match[1]}` }],
              message: `Use § for clause references (§${match[1]}).`,
              start: match.index,
            })
          )
        : [],
    id: 'style/section-symbol',
    severity: 'info',
  },
  fillerWords,
  commaSpacing,
];

/**
 * The one live editor on the home page. `compact` is the bento tile: no fixed
 * toolbar and tighter type. The same instance grows into the full stage.
 */
export function HomeDocsEditor({ compact }: { compact: boolean }) {
  return (
    <RichTextEditor
      compact={compact}
      editorAriaLabel="Docs editor"
      editorClassName={cn(
        '[&_h1]:mt-0',
        // The start padding clears the block gutter, which hangs 22px left of
        // each block and holds the lock on §8.4.
        compact
          ? 'ps-6 pe-5 pt-4 pb-12 text-base sm:text-sm [&_h1]:text-[1.25rem] [&_h1]:leading-7 [&_h2]:mt-4 [&_h2]:text-base'
          : 'ps-5 pe-4 pt-6 pb-16 sm:ps-[max(2.25rem,calc(50%-470px))] sm:pe-6 sm:pt-8'
      )}
      editorVariant="none"
      enableBlockLock
      floatingDiscussion
      frameClassName={cn(
        // Keep scrolled-to lines clear of the resting bottom fade.
        '[&_[data-slot=editor-container]]:scroll-pb-14',
        // Phones have no room for the font picker's fixed width.
        'max-sm:[&_[data-slot=fixed-toolbar]_[aria-label^="Font:"]]:w-auto',
        // The tile keeps one reply box, on the comment thread.
        compact &&
          '[&_[data-comment-excerpt]]:hidden [&_[data-slot=fixed-toolbar]]:hidden [&_[data-suggestion-review]_.mb-4]:mb-0 [&_[data-suggestion-review]_[data-slot=comment-composer]]:hidden',
        // The tile's margin column is narrow, so the AI card drops its avatar
        // indent and sets its rationale smaller. On short screens the thread
        // drops its reply box so both cards fit the tile.
        compact &&
          '[&_[data-suggestion-review]>div]:ps-0 [&_[data-slot=suggestion-reason]]:py-1.5 [&_[data-slot=suggestion-reason]]:text-[13px] [@media(max-height:1000px)]:[&_[data-comment-thread]>div:nth-of-type(n+2)]:hidden',
        // Keep compact tile tables readable without splitting words mid-word
        // beside the margin column; narrower panes scroll inside the table.
        compact &&
          '[&_:is(td,th)]:px-2 [&_:is(td,th)]:py-1.5 [&_:is(td,th)]:text-[13px] [&_table]:min-w-[252px]'
      )}
      initialComments={homeDocsComments}
      initialUsers={HOME_USERS}
      initialValue={homeDocsValue}
      lintRules={HOME_DOCS_LINT_RULES}
      presenceSlot={({ container }) => (
        <MayaPresence compact={compact} container={container} />
      )}
      showSettings={false}
    />
  );
}
