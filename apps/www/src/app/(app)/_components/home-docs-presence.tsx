'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';

import { HOME_MAYA_COLOR } from './home-apps';
import { HOME_DOCS_PRESENCE } from './home-content';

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
export function MayaPresence({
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
