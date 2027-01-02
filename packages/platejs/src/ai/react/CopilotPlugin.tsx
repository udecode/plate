'use client';

import React, {
  type ComponentType,
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  blockOf,
  definePlugin,
  type Editor,
  editorOf,
  facet,
  keymap,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  provide,
  slotFacet,
  type Transaction,
} from '../../core';
import { aimFacet } from '../../core/facets';
import { domEvents, type Mounted } from '../../dom';
import { caretBox } from '../../dom/focus';
import type { SlotProps } from '../../react';
import {
  COPILOT,
  type CopilotCaret,
  copilotIn,
  type CopilotOptions,
  type CopilotState,
  copilotState,
  mountCopilot,
  storeOf,
  takesInput,
} from './copilot';

type Target = Editor | Transaction;
type Copilot = NonNullable<ReturnType<typeof copilotIn>>;

/** Runs a command in a transaction, or in one of its own. False without Copilot. */
function change(
  target: Target,
  run: (copilot: Copilot, tx: Transaction) => boolean,
  options?: Parameters<Editor['update']>[1]
): boolean {
  const copilot = copilotIn(editorOf(target));
  if (!copilot) return false;
  if ('step' in target) return run(copilot, target);
  let isDone = false;
  const receipt = target.update((tx) => {
    isDone = run(copilot, tx);
  }, options);
  return isDone && receipt !== null;
}

/** Puts the whole completion into the document. False when there is none. */
export const copilotAccept = (target: Target): boolean =>
  change(target, (copilot, tx) => copilot.accept(tx), { merge: false });
/** Puts the next word of the completion into the document. False when there is none yet. */
export const copilotAcceptNextWord = (target: Target): boolean =>
  change(target, (copilot, tx) => copilot.accept(tx, true), { merge: false });
/** Drops the completion and what is still coming in of it. False when there is none. */
export const copilotReject = (target: Target): boolean =>
  change(target, (copilot, tx) => copilot.reject(tx), { save: false });
/** Shows a line of Markdown as a completion: at the caret, at `at`, or at the end of the block with the key. */
export const copilotSetBlockSuggestion = (
  target: Target,
  options: Readonly<{ at?: CopilotCaret; key?: NodeKey | null; text: string }>
): boolean =>
  change(target, (copilot, tx) => copilot.set(tx, options), { save: false });
/** Ends the request that is out or about to go out, and drops the completion. */
export const copilotStop = (editor: Editor): void => copilotIn(editor)?.stop();
/** Asks for a completion at the caret or at `at`. False when none came or something ended it. */
export const copilotTriggerSuggestion = (
  editor: Editor,
  at?: CopilotCaret
): Promise<boolean> => copilotIn(editor)?.trigger(at) ?? Promise.resolve(false);

const GHOST =
  'position:absolute;z-index:2;overflow:hidden;overflow-wrap:anywhere;pointer-events:none;white-space:pre-wrap;text-align:start;left:0;top:0;max-height:0';
/**
 * Puts the overlay where the text would go on: its first line at the caret, or below it when more text follows there, and
 * the others in the column of the block. It lies over the page, so no line of the document moves for it.
 */
function placeGhost(box: HTMLElement, mounted: Mounted): void {
  box.style.cssText = GHOST;
  const { editor, host, view } = mounted;
  const at = copilotIn(editor)?.at(editor.state);
  const place = at && view.toDOM(at);
  if (!place) return;
  const caret = caretBox(mounted, at.pos, true);
  // Text that lies on pages goes on inside of the page that it is drawn on.
  const page = facet(editor, aimFacet)?.(host)?.area?.(at) ?? {
    top: -1e9,
    bottom: 1e9,
    aside: 0,
  };
  let { top, bottom } = page;
  // Only what the view and the scrollers around it show counts. The browser's page itself scrolls as a whole.
  let { left, right } = host.getBoundingClientRect();
  for (
    let around: HTMLElement | null = host;
    around && around !== host.ownerDocument.body;
    around = around.parentElement
  ) {
    if (getComputedStyle(around).overflow === 'visible') continue;
    const area = around.getBoundingClientRect();
    left = Math.max(left, area.left);
    right = Math.min(right, area.right);
    top = Math.max(top, area.top);
    bottom = Math.min(bottom, area.bottom);
  }
  if (!caret || caret.left < left || caret.left > right) return;
  const [text, offset] = place;
  let block = text as HTMLElement;
  let type: CSSStyleDeclaration;
  do {
    block = block.parentElement as HTMLElement;
    type = getComputedStyle(block);
  } while (block !== host && /^(inline|contents)$/.test(type.display));
  const area = block.getBoundingClientRect();
  const origin = box.getBoundingClientRect();
  /** How much larger the block is on the screen than in its own pixels. */
  const scale = area.width / block.offsetWidth || 1;
  const read = (name: 'lineHeight' | 'paddingLeft' | 'paddingRight') =>
    Number.parseFloat(type[name]) * scale;
  const px = (size: number) => `${size / scale}px`;
  const inside = area.left + block.clientLeft * scale + page.aside;
  left = Math.max(left, inside + read('paddingLeft'));
  right = Math.min(
    right,
    inside + block.clientWidth * scale - read('paddingRight')
  );
  const line = read('lineHeight') || caret.height;
  const { direction, font, letterSpacing, textTransform } = type;
  const first = (caret.top + caret.bottom - line) / 2;
  // Text after the caret takes the rest of its line, and a line break leaves it free.
  const taken =
    at.pos === blockOf(editor, at)?.end || text.nodeValue?.[offset] === '\n'
      ? px(direction === 'rtl' ? right - caret.left : caret.left - left)
      : '100%';
  Object.assign(box.style, {
    direction,
    font,
    letterSpacing,
    textTransform,
    background: `linear-gradient(transparent ${px(line)},var(--background,Canvas) 0)`,
    clipPath: `inset(${px(top - first)} 0 0)`,
    left: px(left - origin.left),
    lineHeight: px(line),
    maxHeight: px(bottom - first),
    top: px(first - origin.top),
    width: px(right - left),
  });
  (box.firstElementChild as HTMLElement).style.width = taken;
}

/** Draws the completion beside a view that can be written in. A view that goes away or is turned off ends it. */
function CopilotOverlay({ editor, mounted }: SlotProps) {
  const box = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    if (box.current && mounted) placeGhost(box.current, mounted);
  }, [mounted]);
  const watch = useCallback(
    (notify: () => void) => {
      if (!mounted) return () => {};
      const { host, view } = mounted;
      const leave = () => copilotIn(editor)?.leave(mounted);
      const switches = new MutationObserver((changes) => {
        // Also when the view is on again by now. Only turning it on ends nothing.
        if (
          changes.some(
            ({ attributeName, oldValue }) =>
              (oldValue === 'true') === (attributeName === 'contenteditable')
          )
        ) {
          leave();
        }
        notify();
      });
      switches.observe(host, {
        attributeFilter: ['aria-disabled', 'contenteditable'],
        attributeOldValue: true,
      });
      const win = host.ownerDocument.defaultView as typeof globalThis;
      const sizes = new win.ResizeObserver(place);
      for (let at: HTMLElement | null = host; at; at = at.parentElement) {
        sizes.observe(at);
      }
      // The view also tells of scrolling.
      const stopView = view.subscribe(place);
      const stopStore = storeOf(editor).subscribe(notify);
      return () => {
        switches.disconnect();
        sizes.disconnect();
        stopView();
        stopStore();
        leave();
      };
    },
    [editor, mounted, place]
  );
  const read = () =>
    mounted && takesInput(mounted) ? storeOf(editor).get() : null;
  const state = useSyncExternalStore(watch, read, read);
  const at = copilotIn(editor)?.at(editor.state);
  const Ghost =
    state && at && mounted?.root === at.root
      ? (state.renderGhostText as ComponentType | null)
      : null;
  useLayoutEffect(place, [place, state]);
  return (
    Ghost && (
      <div
        ref={box}
        aria-hidden
        data-copilot-ghost-host
        data-editor-non-printable
      >
        <style href="copilot-ghost" precedence="default">
          {'@media print{[data-editor-non-printable]{display:none}}'}
        </style>
        <i style={{ display: 'inline-block' }} />
        <Ghost />
      </div>
    )
  );
}

const drop = ({ editor }: Readonly<{ editor: Editor }>): void => {
  copilotReject(editor);
  copilotStop(editor);
};
const compose =
  (isOn: boolean) =>
  ({ editor }: Readonly<{ editor: Editor }>): void =>
    copilotIn(editor)?.compose(isOn);

const stateFrom = (options: CopilotOptions): CopilotState => ({
  ...copilotState,
  // An option that is set to undefined is one that is omitted.
  ...(Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  ) as CopilotOptions),
});

/** Completes what a person writes with a text at the caret, which a key accepts whole or word by word. */
export const CopilotPlugin =
  /*#__PURE__*/
  definePlugin({
    key: COPILOT,
    options: {} as CopilotOptions,
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: stateFrom(options),
        key: COPILOT,
      }),
      keymap(COPILOT, {
        accept: {
          handler: ({ editor }) => copilotAccept(editor),
          keys: 'tab',
          priority: 20,
        },
        acceptNextWord: {
          handler: ({ editor }) => copilotAcceptNextWord(editor),
          keys: [],
        },
        reject: {
          handler: ({ editor }) => copilotReject(editor),
          keys: 'escape',
        },
        triggerSuggestion: {
          handler({ editor }) {
            void copilotTriggerSuggestion(editor);
          },
          keys: [],
        },
      }),
      provide(lifecycleFacet, {
        key: COPILOT,
        mount: ({ editor }) => mountCopilot(editor),
      }),
      provide(slotFacet, ({ children, ...props }: SlotProps) => (
        <>
          {children}
          <CopilotOverlay {...props} />
        </>
      )),
      domEvents({
        blur: drop,
        compositionend: compose(false),
        compositionstart: compose(true),
        mousedown: drop,
      }),
    ],
  });
