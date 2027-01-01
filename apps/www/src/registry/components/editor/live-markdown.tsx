'use client';

import { cn } from 'cn';
import {
  deleteRange,
  elementOf,
  insertText,
  isCollapsed,
  keymap,
  type NodeKey,
  pluginShortcuts,
  point,
  provide,
  rangeOf,
  select,
  selectionOf,
  span,
} from 'platejs';
import { mountedOf, viewFacet } from 'platejs/dom';
import {
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  liveMarkdownSetMode,
} from 'platejs/markdown';
import { LiveMarkdownPlugin } from 'platejs/markdown/react';
import {
  type Editor,
  type SlotProps,
  slotView,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { nodeText, toggleDelimiter } from './live-markdown-delimiters';

const MODES: ReadonlyArray<{
  hint: string;
  label: string;
  value: LiveMarkdownMode;
}> = [
  { hint: 'Show Markdown at the cursor', label: 'Live', value: 'live' },
  { hint: 'Show all Markdown', label: 'Source', value: 'source' },
  { hint: 'Hide Markdown and lock editing', label: 'Read', value: 'read' },
];

const LIVE_MARKDOWN_CONTENT_CLASS = cn(
  // Delimiters. `!` keeps nested markers plain inside bold, italic, and links.
  '**:data-[live-markdown=hidden]:pointer-events-none **:data-[live-markdown=hidden]:select-none',
  '**:data-[live-markdown=syntax]:font-normal! **:data-[live-markdown=syntax]:text-muted-foreground! **:data-[live-markdown=syntax]:not-italic! **:data-[live-markdown=syntax]:no-underline!',

  // Inline marks
  '**:data-live-markdown-bold:font-semibold **:data-live-markdown-bold:text-foreground',
  '**:data-live-markdown-italic:italic',
  '**:data-live-markdown-highlight:rounded-xs **:data-live-markdown-highlight:bg-amber-200/70 **:data-live-markdown-highlight:px-0.5 dark:**:data-live-markdown-highlight:bg-amber-400/25',
  // Bold inside a highlight splits it into spans that should read as one.
  '[&_[data-live-markdown-highlight]:has(+[data-live-markdown-highlight],+[data-live-markdown=hidden]+[data-live-markdown-highlight])]:rounded-e-none [&_[data-live-markdown-highlight]:has(+[data-live-markdown-highlight],+[data-live-markdown=hidden]+[data-live-markdown-highlight])]:pe-0',
  '[&_:is([data-live-markdown-highlight],[data-live-markdown-highlight]+[data-live-markdown=hidden])+[data-live-markdown-highlight]]:rounded-s-none [&_:is([data-live-markdown-highlight],[data-live-markdown-highlight]+[data-live-markdown=hidden])+[data-live-markdown-highlight]]:ps-0',
  "**:data-live-markdown-math:[font-family:'STIX_Two_Text','Cambria_Math','Times_New_Roman',serif] **:data-live-markdown-math:text-foreground **:data-live-markdown-math:not-italic **:data-live-markdown-math:lining-nums",
  '**:data-live-markdown-math-var:italic!',
  '**:data-live-markdown-image:rounded-xs **:data-live-markdown-image:bg-muted **:data-live-markdown-image:px-1 **:data-live-markdown-image:text-muted-foreground',
  '**:data-live-markdown-link:text-foreground **:data-live-markdown-link:underline **:data-live-markdown-link:decoration-muted-foreground/50 **:data-live-markdown-link:underline-offset-4 **:data-live-markdown-link:not-data-live-markdown-bold:font-medium',
  '**:data-live-markdown-wikilink:text-primary **:data-live-markdown-wikilink:underline **:data-live-markdown-wikilink:decoration-primary/40 **:data-live-markdown-wikilink:underline-offset-4 **:data-live-markdown-wikilink:not-data-live-markdown-bold:font-medium',
  '**:data-live-markdown-href:cursor-pointer',
  '**:data-live-markdown-strike:not-data-[live-markdown=syntax]:text-muted-foreground **:data-live-markdown-strike:not-data-[live-markdown=syntax]:line-through',
  '**:data-live-markdown-task-done:not-data-[live-markdown=syntax]:text-muted-foreground **:data-live-markdown-task-done:not-data-[live-markdown=syntax]:line-through',

  // Inline code, joined with its backticks into one chip while they show.
  '**:data-live-markdown-code:rounded **:data-live-markdown-code:bg-muted **:data-live-markdown-code:px-1 **:data-live-markdown-code:py-0.5 **:data-live-markdown-code:font-mono **:data-live-markdown-code:text-[0.875em] **:data-live-markdown-code:tracking-normal **:data-live-markdown-code:whitespace-nowrap **:data-live-markdown-code:[box-decoration-break:clone]',
  '[&_[data-live-markdown=syntax]+[data-live-markdown-code]]:rounded-none [&_[data-live-markdown=syntax]+[data-live-markdown-code]]:px-0',
  '[&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:rounded-s [&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:bg-muted [&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:py-0.5 [&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:ps-1 [&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:font-mono [&_[data-live-markdown=syntax]:has(+[data-live-markdown-code])]:text-[0.875em]',
  '[&_[data-live-markdown-code]+[data-live-markdown=syntax]]:rounded-e [&_[data-live-markdown-code]+[data-live-markdown=syntax]]:bg-muted [&_[data-live-markdown-code]+[data-live-markdown=syntax]]:py-0.5 [&_[data-live-markdown-code]+[data-live-markdown=syntax]]:pe-1 [&_[data-live-markdown-code]+[data-live-markdown=syntax]]:font-mono [&_[data-live-markdown-code]+[data-live-markdown=syntax]]:text-[0.875em]',

  // Headings
  '**:data-[live-markdown-block=heading]:mt-4 **:data-[live-markdown-block=heading]:mb-0.5 **:data-[live-markdown-block=heading]:font-semibold',
  '**:data-[live-markdown-level=1]:mt-2! **:data-[live-markdown-level=1]:mb-1.5! **:data-[live-markdown-level=1]:text-2xl **:data-[live-markdown-level=1]:font-bold! **:data-[live-markdown-level=1]:tracking-tight',
  '**:data-[live-markdown-level=2]:mt-5! **:data-[live-markdown-level=2]:mb-1! **:data-[live-markdown-level=2]:text-lg **:data-[live-markdown-level=2]:tracking-tight',
  '**:data-[live-markdown-level=3]:text-base',
  '**:data-[live-markdown-level=4]:text-sm',
  '**:data-[live-markdown-level=5]:text-sm **:data-[live-markdown-level=5]:text-muted-foreground',
  '**:data-[live-markdown-level=6]:text-xs **:data-[live-markdown-level=6]:text-muted-foreground',
  // Bold and links keep the heading's own weight; a heading after a soft break has no heading block.
  '[&_[data-live-markdown-block=heading]_[data-live-markdown-heading]]:[font-weight:inherit]',
  '**:data-live-markdown-heading:font-semibold',

  // Lists and tasks hang wrapped lines under the text, not the marker.
  '**:data-[live-markdown-block=list-item]:ps-6 **:data-[live-markdown-block=list-item]:-indent-6 **:data-[live-markdown-block=list-item]:[tab-size:2] **:data-[live-markdown-block=task]:ps-6 **:data-[live-markdown-block=task]:-indent-6 **:data-[live-markdown-block=task]:[tab-size:2]',
  '**:data-[live-markdown-indent=1]:ps-12! **:data-[live-markdown-indent=2]:ps-18! **:data-[live-markdown-indent=3]:ps-24! **:data-[live-markdown-indent=4]:ps-30!',
  // A nested line keeps its two raw spaces per level, so the first line starts that much earlier.
  '**:data-[live-markdown-indent=1]:indent-[calc(-1.5rem-0.56em)]! **:data-[live-markdown-indent=2]:indent-[calc(-1.5rem-1.12em)]! **:data-[live-markdown-indent=3]:indent-[calc(-1.5rem-1.68em)]! **:data-[live-markdown-indent=4]:indent-[calc(-1.5rem-2.24em)]!',
  '**:data-[live-markdown=list-bullet]:inline-block **:data-[live-markdown=list-bullet]:w-6 **:data-[live-markdown=list-bullet]:indent-0 **:data-[live-markdown=list-bullet]:text-muted-foreground',
  "**:data-[live-markdown=list-bullet]:before:inline-block **:data-[live-markdown=list-bullet]:before:w-[15px] **:data-[live-markdown=list-bullet]:before:text-center **:data-[live-markdown=list-bullet]:before:content-['•']",
  '**:data-[live-markdown=list-number]:inline-block **:data-[live-markdown=list-number]:min-w-5 **:data-[live-markdown=list-number]:indent-0 **:data-[live-markdown=list-number]:text-muted-foreground **:data-[live-markdown=list-number]:tabular-nums',
  '**:data-[live-markdown=task-marker]:relative **:data-[live-markdown=task-marker]:inline-flex **:data-[live-markdown=task-marker]:h-[1lh] **:data-[live-markdown=task-marker]:w-6 **:data-[live-markdown=task-marker]:cursor-pointer **:data-[live-markdown=task-marker]:items-center **:data-[live-markdown=task-marker]:align-top **:data-[live-markdown=task-marker]:select-none',
  "**:data-[live-markdown=task-marker]:before:size-[15px] **:data-[live-markdown=task-marker]:before:rounded-xs **:data-[live-markdown=task-marker]:before:border **:data-[live-markdown=task-marker]:before:border-muted-foreground/50 **:data-[live-markdown=task-marker]:before:bg-background **:data-[live-markdown=task-marker]:before:content-['']",
  '**:data-[live-markdown=task-marker]:data-[checked=true]:before:border-primary **:data-[live-markdown=task-marker]:data-[checked=true]:before:bg-primary',
  `**:data-[live-markdown=task-marker]:data-[checked=true]:after:absolute **:data-[live-markdown=task-marker]:data-[checked=true]:after:start-0.5 **:data-[live-markdown=task-marker]:data-[checked=true]:after:size-[11px] **:data-[live-markdown=task-marker]:data-[checked=true]:after:bg-primary-foreground **:data-[live-markdown=task-marker]:data-[checked=true]:after:content-[''] **:data-[live-markdown=task-marker]:data-[checked=true]:after:[mask:url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='black'%20stroke-width='3.5'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Cpath%20d='M20%206%209%2017l-5-5'/%3E%3C/svg%3E")_center/contain_no-repeat]`,
  '[&_[data-live-markdown-mode=read]_[data-live-markdown=task-marker]]:pointer-events-none [&_[data-live-markdown-mode=read]_[data-live-markdown=task-marker]]:opacity-80',

  // Quotes draw one bar per depth, flush with the quote lines around them.
  '**:data-[live-markdown-block=blockquote]:relative **:data-[live-markdown-block=blockquote]:border-s-2 **:data-[live-markdown-block=blockquote]:border-border **:data-[live-markdown-block=blockquote]:ps-3.5 **:data-[live-markdown-block=blockquote]:text-muted-foreground',
  '**:data-[live-markdown-quote-depth=2]:ps-7! **:data-[live-markdown-quote-depth=3]:ps-10.5! **:data-[live-markdown-quote-depth=4]:ps-14!',
  "**:data-[live-markdown-block=blockquote]:before:pointer-events-none **:data-[live-markdown-block=blockquote]:before:absolute **:data-[live-markdown-block=blockquote]:before:inset-y-0 **:data-[live-markdown-block=blockquote]:before:start-3 **:data-[live-markdown-block=blockquote]:before:border-border **:data-[live-markdown-block=blockquote]:before:content-['']",
  '**:data-[live-markdown-quote-depth=2]:before:border-s-2',
  '**:data-[live-markdown-quote-depth=3]:before:w-4 **:data-[live-markdown-quote-depth=3]:before:border-x-2 **:data-[live-markdown-quote-depth=4]:before:w-4 **:data-[live-markdown-quote-depth=4]:before:border-x-2',
  "**:data-[live-markdown-quote-depth=4]:after:pointer-events-none **:data-[live-markdown-quote-depth=4]:after:absolute **:data-[live-markdown-quote-depth=4]:after:inset-y-0 **:data-[live-markdown-quote-depth=4]:after:start-10 **:data-[live-markdown-quote-depth=4]:after:border-s-2 **:data-[live-markdown-quote-depth=4]:after:border-border **:data-[live-markdown-quote-depth=4]:after:content-['']",

  // The rule fills whatever width its `---` leaves on the line.
  "**:data-[live-markdown-block=hr]:my-1 **:data-[live-markdown-block=hr]:overflow-x-clip **:data-[live-markdown-block=hr]:after:-me-[100%] **:data-[live-markdown-block=hr]:after:inline-block **:data-[live-markdown-block=hr]:after:h-px **:data-[live-markdown-block=hr]:after:w-full **:data-[live-markdown-block=hr]:after:bg-border **:data-[live-markdown-block=hr]:after:align-middle **:data-[live-markdown-block=hr]:after:content-[''] **:data-[live-markdown-block=hr]:data-live-markdown-active:after:ms-3",

  // Code and math blocks
  '**:data-[live-markdown-block=code-block]:bg-muted/60 **:data-[live-markdown-block=code-block]:px-3.5 **:data-[live-markdown-block=code-block]:py-0 **:data-[live-markdown-block=code-block]:font-mono **:data-[live-markdown-block=code-block]:text-[0.875em] **:data-[live-markdown-block=code-block]:leading-6 **:data-[live-markdown-block=code-block]:[font-variant-ligatures:none]',
  '**:data-[live-markdown-block=code-fence]:bg-muted/60 **:data-[live-markdown-block=code-fence]:px-3.5 **:data-[live-markdown-block=code-fence]:font-mono **:data-[live-markdown-block=code-fence]:text-[0.875em] **:data-[live-markdown-block=code-fence]:leading-6 **:data-[live-markdown-block=code-fence]:[font-variant-ligatures:none]',
  "**:data-[live-markdown-block=math-block]:bg-muted/40 **:data-[live-markdown-block=math-block]:px-3.5 **:data-[live-markdown-block=math-block]:text-center **:data-[live-markdown-block=math-block]:[font-family:'STIX_Two_Text','Cambria_Math','Times_New_Roman',serif] **:data-[live-markdown-block=math-block]:lining-nums",
  '**:data-[live-markdown-block=math-fence]:bg-muted/40 **:data-[live-markdown-block=math-fence]:px-3.5 **:data-[live-markdown-block=math-fence]:text-center **:data-[live-markdown-block=math-fence]:font-mono **:data-[live-markdown-block=math-fence]:text-xs',
  '**:data-[live-markdown-fence=open]:mt-3 **:data-[live-markdown-fence=open]:rounded-t-md **:data-[live-markdown-fence=close]:mb-2 **:data-[live-markdown-fence=close]:rounded-b-md',
  // At rest (inactive Live or Read), code/math fences collapse into a quiet cap with an optional language label.
  '[&_[data-live-markdown-fence=open]:not([data-live-markdown-active=true])]:pt-1.5 [&_[data-live-markdown-fence=open]:not([data-live-markdown-active=true])]:pb-0.5 [&_[data-live-markdown-fence=open]:not([data-live-markdown-active=true]):not([data-live-markdown-lang])]:h-3 [&_[data-live-markdown-fence=open]:not([data-live-markdown-active=true]):not([data-live-markdown-lang])]:py-0',
  '[&_[data-live-markdown-fence=open][data-live-markdown-lang]:not([data-live-markdown-active=true])]:before:inline-block [&_[data-live-markdown-fence=open][data-live-markdown-lang]:not([data-live-markdown-active=true])]:before:text-xs [&_[data-live-markdown-fence=open][data-live-markdown-lang]:not([data-live-markdown-active=true])]:before:leading-5 [&_[data-live-markdown-fence=open][data-live-markdown-lang]:not([data-live-markdown-active=true])]:before:text-muted-foreground [&_[data-live-markdown-fence=open][data-live-markdown-lang]:not([data-live-markdown-active=true])]:before:content-[attr(data-live-markdown-lang)]',
  '[&_[data-live-markdown-fence=close]:not([data-live-markdown-active=true])]:h-3 [&_[data-live-markdown-fence=close]:not([data-live-markdown-active=true])]:overflow-hidden [&_[data-live-markdown-fence=close]:not([data-live-markdown-active=true])]:py-0',

  // Tables: aligned cells in Live and Read; active rows keep the column grid and show muted pipes at cell edges.
  '**:data-[live-markdown-block=table-header]:mt-3 **:data-[live-markdown-block=table-header]:border-b **:data-[live-markdown-block=table-header]:border-border **:data-[live-markdown-block=table-header]:py-1.5 **:data-[live-markdown-block=table-header]:text-sm **:data-[live-markdown-block=table-header]:font-medium **:data-[live-markdown-block=table-header]:text-muted-foreground',
  '**:data-[live-markdown-block=table-row]:border-b **:data-[live-markdown-block=table-row]:border-border/60 **:data-[live-markdown-block=table-row]:py-1.5 **:data-[live-markdown-block=table-row]:text-sm **:data-[live-markdown-block=table-row]:tabular-nums',
  '[&_[data-live-markdown-block=table-header]_[data-editor-node=text]]:flex [&_[data-live-markdown-block=table-header]_[data-editor-node=text]]:items-baseline',
  '[&_[data-live-markdown-block=table-row]_[data-editor-node=text]]:flex [&_[data-live-markdown-block=table-row]_[data-editor-node=text]]:items-baseline',
  '[&_[data-live-markdown-block=table-header]:not([data-live-markdown-active=true])_[data-editor-node=text]]:gap-x-3 sm:[&_[data-live-markdown-block=table-header]:not([data-live-markdown-active=true])_[data-editor-node=text]]:gap-x-4',
  '[&_[data-live-markdown-block=table-row]:not([data-live-markdown-active=true])_[data-editor-node=text]]:gap-x-3 sm:[&_[data-live-markdown-block=table-row]:not([data-live-markdown-active=true])_[data-editor-node=text]]:gap-x-4',
  '[&_[data-live-markdown-block=table-header]:not([data-live-markdown-active=true])_:is([data-live-markdown=hidden],[data-editor-deco-buffer])]:hidden!',
  '[&_[data-live-markdown-block=table-row]:not([data-live-markdown-active=true])_:is([data-live-markdown=hidden],[data-editor-deco-buffer])]:hidden!',
  '**:data-[live-markdown=table-cell]:min-w-0 **:data-[live-markdown=table-cell]:flex-1',
  '**:data-[live-markdown-align=center]:text-center **:data-[live-markdown-align=right]:text-end',
  '**:data-[live-markdown-table-pipe]:inline-block **:data-[live-markdown-table-pipe]:w-3 **:data-[live-markdown-table-pipe]:shrink-0 **:data-[live-markdown-table-pipe]:text-center sm:**:data-[live-markdown-table-pipe]:w-4',
  '**:data-[live-markdown-table-pipe=start]:-ms-3 sm:**:data-[live-markdown-table-pipe=start]:-ms-4',
  '**:data-[live-markdown-table-pipe=end]:-me-3 sm:**:data-[live-markdown-table-pipe=end]:-me-4',
  '[&_[data-live-markdown-block=table-delimiter]:not([data-live-markdown-active=true])]:h-0 [&_[data-live-markdown-block=table-delimiter]:not([data-live-markdown-active=true])]:overflow-hidden [&_[data-live-markdown-block=table-delimiter]:not([data-live-markdown-active=true])]:py-0',
  '[&_[data-live-markdown-block=table-delimiter][data-live-markdown-active=true]]:py-0.5 [&_[data-live-markdown-block=table-delimiter][data-live-markdown-active=true]]:font-mono [&_[data-live-markdown-block=table-delimiter][data-live-markdown-active=true]]:text-[0.875em] [&_[data-live-markdown-block=table-delimiter][data-live-markdown-active=true]]:[font-variant-ligatures:none]',

  // Source mode
  '**:data-[live-markdown-mode=source]:py-0.5 **:data-[live-markdown-mode=source]:font-mono **:data-[live-markdown-mode=source]:text-sm **:data-[live-markdown-mode=source]:leading-relaxed **:data-[live-markdown-mode=source]:[font-variant-ligatures:none]'
);

function toggleTask(editor: Editor, marker: Element) {
  if (editor.readOnly || liveMarkdownGetMode(editor) === 'read') {
    return;
  }

  const blockEl = marker.closest<HTMLElement>('[data-editor-node=element]');
  const key = blockEl?.dataset.editorNodeKey as NodeKey | undefined;
  const blk = key ? elementOf(editor, key) : null;
  const boxOffset = Number(
    marker.getAttribute('data-live-markdown-task-offset')
  );

  if (!blk) return;

  const box = nodeText(blk.node).slice(boxOffset, boxOffset + 3);

  if (!/^\[[ x]\]$/i.test(box)) return;

  editor.update(
    (tx) => {
      const live = elementOf(tx, blk.key);
      if (!live) return;
      const prevSelection = selectionOf(tx);
      const pos = live.start + boxOffset + 1;
      deleteRange(tx, span(pos, pos + 1, live.root));
      insertText(tx, box === '[ ]' ? 'x' : ' ', span(pos, pos, live.root));
      select(tx, prevSelection);
    },
    { merge: false }
  );
}

function cycleMode(editor: Editor) {
  const mode = liveMarkdownGetMode(editor);
  const index = MODES.findIndex(({ value }) => value === mode);

  liveMarkdownSetMode(editor, MODES[(index + 1) % MODES.length].value);
}

const TOUCH_TAP_SLOP_PX = 10;
const TOUCH_SNAP_FALLBACK_MS = 80;

const INLINE_MARK_SELECTOR = [
  '[data-live-markdown-bold]',
  '[data-live-markdown-italic]',
  '[data-live-markdown-strike]',
  '[data-live-markdown-code]',
  '[data-live-markdown-highlight]',
  '[data-live-markdown-link]',
  '[data-live-markdown-wikilink]',
  '[data-live-markdown-math]',
  '[data-live-markdown-image]',
].join(',');

const closest = ({ target }: Event, selector: string) => {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  return element?.closest(selector) ?? null;
};

type TouchMarkSpan = {
  blockKey: NodeKey;
  end: number;
  start: number;
};

const hasHiddenDelimiter = (el: Element): boolean => {
  let cur: Element | null = el;
  while (cur && !cur.matches('[data-editor-node="element"]')) {
    if (
      cur.previousElementSibling?.getAttribute('data-live-markdown') ===
        'hidden' ||
      cur.nextElementSibling?.getAttribute('data-live-markdown') === 'hidden'
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
};

function readTouchMarkSpan(
  editor: Editor,
  mark: Element
): TouchMarkSpan | null {
  if (!hasHiddenDelimiter(mark)) return null;

  const blockEl = mark.closest<HTMLElement>('[data-editor-node="element"]');
  const blockKey = blockEl?.dataset.editorNodeKey as NodeKey | undefined;
  const blk = blockKey ? elementOf(editor, blockKey) : null;
  const mounted = mountedOf(editor);

  if (!blockEl || !blk || !mounted) return null;

  const startPt = mounted.view.fromDOM(mark, 0, 1);
  const endPt = mounted.view.fromDOM(mark, mark.childNodes.length, -1);

  if (!startPt || !endPt || startPt.pos >= endPt.pos) return null;

  return {
    blockKey: blk.key,
    end: Math.max(0, endPt.pos - blk.start),
    start: Math.max(0, startPt.pos - blk.start),
  };
}

function snapTouchMarkSelection(editor: Editor, target: TouchMarkSpan): void {
  if (editor.readOnly || liveMarkdownGetMode(editor) !== 'live') {
    return;
  }

  const selRange = rangeOf(selectionOf(editor));

  if (!selRange || !isCollapsed(selRange)) return;

  const blk = elementOf(editor, target.blockKey);

  if (!blk) return;

  const { pos } = selRange.anchor;
  let clampedOffset: number;

  if (pos >= blk.at && pos <= blk.end + 1) {
    const offset = Math.max(0, pos - blk.start);

    if (offset >= target.start && offset <= target.end) return;
    clampedOffset = offset < target.start ? target.start : target.end;
  } else {
    clampedOffset = pos < blk.at ? target.start : target.end;
  }

  const pt = point(Math.min(blk.end, blk.start + clampedOffset), blk.root);

  editor.update(
    (tx) => {
      select(tx, pt);
    },
    { save: false }
  );
}

const findTouchById = (touches: TouchList, id: number): Touch | null =>
  Array.from(touches).find((touch) => touch.identifier === id) ?? null;

function LiveMarkdownPointer({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const editor = useEditor();

  React.useEffect(() => {
    const host = editableRef.current;

    if (!host) return undefined;

    const doc = host.ownerDocument;
    let isHandledOnPress = false;
    let snapToken = 0;
    let snapTimerId: ReturnType<typeof globalThis.setTimeout> | undefined;
    let stopSnapSelectionListener: (() => void) | null = null;
    let pendingTouchTask: {
      id: number;
      marker: Element;
      moved: boolean;
      x: number;
      y: number;
    } | null = null;
    let pendingTouchMark:
      | (TouchMarkSpan & {
          id: number;
          moved: boolean;
          startSelection: ReturnType<typeof selectionOf>;
          x: number;
          y: number;
        })
      | null = null;

    const cancelPendingSnap = () => {
      snapToken += 1;
      if (snapTimerId !== undefined) {
        globalThis.clearTimeout(snapTimerId);
        snapTimerId = undefined;
      }
      stopSnapSelectionListener?.();
      stopSnapSelectionListener = null;
    };

    const waitForTouchMarkSnap = (target: TouchMarkSpan) => {
      snapToken += 1;
      const token = snapToken;
      const finish = () => {
        if (token !== snapToken) return;
        cancelPendingSnap();
        snapTouchMarkSelection(editor, target);
      };
      const onSelectionChange = () => {
        stopSnapSelectionListener?.();
        stopSnapSelectionListener = null;
        if (snapTimerId !== undefined) {
          globalThis.clearTimeout(snapTimerId);
          snapTimerId = undefined;
        }
        queueMicrotask(finish);
      };

      doc.addEventListener('selectionchange', onSelectionChange);
      stopSnapSelectionListener = () => {
        doc.removeEventListener('selectionchange', onSelectionChange);
      };
      snapTimerId = globalThis.setTimeout(finish, TOUCH_SNAP_FALLBACK_MS);
    };

    const onTouchStart = (event: TouchEvent) => {
      cancelPendingSnap();
      if (event.touches.length !== 1) {
        pendingTouchTask = null;
        return;
      }
      const marker = closest(event, '[data-live-markdown=task-marker]');
      const touch = event.changedTouches[0];

      if (
        !marker ||
        !touch ||
        editor.readOnly ||
        liveMarkdownGetMode(editor) === 'read'
      ) {
        pendingTouchTask = null;
        return;
      }
      pendingTouchTask = {
        id: touch.identifier,
        marker,
        moved: false,
        x: touch.clientX,
        y: touch.clientY,
      };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pendingTouchTask) return;
      if (event.touches.length > 1) {
        pendingTouchTask.moved = true;
        return;
      }
      const touch = findTouchById(event.changedTouches, pendingTouchTask.id);

      if (
        touch &&
        Math.hypot(
          touch.clientX - pendingTouchTask.x,
          touch.clientY - pendingTouchTask.y
        ) > TOUCH_TAP_SLOP_PX
      ) {
        pendingTouchTask.moved = true;
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      const pending = pendingTouchTask;

      pendingTouchTask = null;
      if (!pending || pending.moved) return;

      const touch = findTouchById(event.changedTouches, pending.id);

      if (
        touch &&
        Math.hypot(touch.clientX - pending.x, touch.clientY - pending.y) >
          TOUCH_TAP_SLOP_PX
      ) {
        return;
      }

      if (event.cancelable) event.preventDefault();
      isHandledOnPress = true;
      toggleTask(editor, pending.marker);
    };
    const onTouchCancel = () => {
      pendingTouchTask = null;
    };

    const onPointerDown = (event: PointerEvent) => {
      cancelPendingSnap();
      pendingTouchMark = null;
      const marker = closest(event, '[data-live-markdown=task-marker]');

      isHandledOnPress = false;
      if (marker && event.button === 0) {
        // A touch may be the start of a scroll, so it waits for touchend/click.
        if (event.pointerType === 'touch') return;
        event.preventDefault();
        isHandledOnPress = true;
        toggleTask(editor, marker);
        return;
      }
      if (
        event.pointerType === 'touch' &&
        event.button === 0 &&
        !editor.readOnly &&
        liveMarkdownGetMode(editor) === 'live'
      ) {
        const mark = closest(event, INLINE_MARK_SELECTOR);

        if (mark && !mark.closest('[data-live-markdown="syntax"]')) {
          const touchSpan = readTouchMarkSpan(editor, mark);

          if (touchSpan) {
            pendingTouchMark = {
              ...touchSpan,
              id: event.pointerId,
              moved: false,
              startSelection: selectionOf(editor),
              x: event.clientX,
              y: event.clientY,
            };
          }
        }
      }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pendingTouchMark || event.pointerId !== pendingTouchMark.id) return;
      if (
        Math.hypot(
          event.clientX - pendingTouchMark.x,
          event.clientY - pendingTouchMark.y
        ) > TOUCH_TAP_SLOP_PX
      ) {
        pendingTouchMark.moved = true;
      }
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (pendingTouchMark && event.pointerId === pendingTouchMark.id) {
        pendingTouchMark = null;
      }
    };
    const onClick = (event: MouseEvent) => {
      const marker = closest(event, '[data-live-markdown=task-marker]');

      if (marker) {
        if (!isHandledOnPress) toggleTask(editor, marker);
        isHandledOnPress = false;
        return;
      }

      if (pendingTouchMark) {
        const target = pendingTouchMark;
        const clickBlockKey = closest(
          event,
          '[data-editor-node="element"]'
        )?.getAttribute('data-editor-node-key');

        pendingTouchMark = null;
        if (!target.moved && clickBlockKey === String(target.blockKey)) {
          if (selectionOf(editor) !== target.startSelection) {
            snapTouchMarkSelection(editor, target);
          } else {
            waitForTouchMarkSnap(target);
          }
        }
      }

      const href = closest(event, '[data-live-markdown-href]')?.getAttribute(
        'data-live-markdown-href'
      );
      const isReadMode = liveMarkdownGetMode(editor) === 'read';

      if (!href || (!isReadMode && !(event.metaKey || event.ctrlKey))) return;
      event.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
    };

    host.addEventListener('touchstart', onTouchStart, { passive: true });
    host.addEventListener('touchmove', onTouchMove, { passive: true });
    host.addEventListener('touchend', onTouchEnd, { passive: false });
    host.addEventListener('touchcancel', onTouchCancel);
    host.addEventListener('pointerdown', onPointerDown, true);
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointercancel', onPointerCancel);
    host.addEventListener('click', onClick);

    return () => {
      cancelPendingSnap();
      host.removeEventListener('touchstart', onTouchStart);
      host.removeEventListener('touchmove', onTouchMove);
      host.removeEventListener('touchend', onTouchEnd);
      host.removeEventListener('touchcancel', onTouchCancel);
      host.removeEventListener('pointerdown', onPointerDown, true);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointercancel', onPointerCancel);
      host.removeEventListener('click', onClick);
    };
  }, [editableRef, editor]);

  return null;
}

export const LiveMarkdownKit = [
  LiveMarkdownPlugin,
  provide(viewFacet, ({ host }) => {
    const classes = LIVE_MARKDOWN_CONTENT_CLASS.split(/\s+/).filter(Boolean);
    host.classList.add(...classes);
    const prevTabIndex = host.getAttribute('tabindex');
    host.tabIndex = 0;
    return () => {
      host.classList.remove(...classes);
      if (prevTabIndex === null) {
        host.removeAttribute('tabindex');
      } else {
        host.setAttribute('tabindex', prevTabIndex);
      }
    };
  }),
  keymap(LiveMarkdownPlugin.key, {
    bold: {
      handler: ({ editor }: { editor: Editor }) =>
        toggleDelimiter(editor, '**'),
      keys: 'mod+b',
    },
    code: {
      handler: ({ editor }: { editor: Editor }) => toggleDelimiter(editor, '`'),
      keys: 'mod+e',
    },
    cycleMode: {
      handler: ({ editor }: { editor: Editor }) => cycleMode(editor),
      keys: 'mod+shift+e',
      readOnly: true,
    },
    italic: {
      handler: ({ editor }: { editor: Editor }) => toggleDelimiter(editor, '_'),
      keys: 'mod+i',
    },
  }),
  slotView('beforeEditable', LiveMarkdownPointer),
] as const;

export function LiveMarkdownModeToolbarButton({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  const editor = useEditor();
  const mode = useViewStore(LiveMarkdownPlugin, 'mode');
  const shortcut = useFormatShortcut()(
    pluginShortcuts(editor, LiveMarkdownPlugin).find(
      (entry) => entry.name === 'cycleMode'
    )?.keys
  );

  return (
    <div
      aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
      aria-label="Markdown view"
      className={cn(
        'flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5',
        className
      )}
      data-slot="live-markdown-mode-toolbar-button"
      role="group"
      {...props}
    >
      {MODES.map(({ hint, label, value }) => (
        <ToolbarButton
          key={value}
          className="h-6 rounded-md px-2.5 text-xs font-medium text-foreground/75 hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-input/60 pointer-coarse:h-8"
          pressed={mode === value}
          tooltip={
            <>
              {hint}
              {shortcut && ` (${shortcut.label} to switch)`}
            </>
          }
          onClick={() => liveMarkdownSetMode(editor, value)}
          onMouseDown={(event) => event.preventDefault()}
        >
          {label}
        </ToolbarButton>
      ))}
    </div>
  );
}
