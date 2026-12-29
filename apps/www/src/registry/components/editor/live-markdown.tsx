'use client';

import { cn } from 'cn';
import {
  blockAt,
  type ElementNode,
  isElementNode,
  nodeGet,
  nodeText,
  nodeTexts,
  type Path,
  pathIsBefore,
  pluginShortcuts,
  type Point,
  rangeEdges,
  rangeIsBackward,
  rangeIsCollapsed,
  selectionGet,
  selectionSet,
  textDeleteAt,
  textInsertAt,
  toPath,
  provide,
  keymap,
  slotFacet,
} from 'platejs';
import {
  liveMarkdownGetMode,
  type LiveMarkdownMode,
  liveMarkdownSetMode,
} from 'platejs/markdown';
import { LiveMarkdownPlugin } from 'platejs/markdown/react';
import {
  type EditableSiblingProps,
  type Editor,
  useEditor,
  useViewStore,
  reactRenderFacet,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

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

/** Converts an offset in a block's whole text, as the plugin counts it, to a point. */
function toBlockPoint(
  block: ElementNode,
  blockPath: Path,
  blockOffset: number
): Point {
  let offset = blockOffset;
  let path: Path = [0];

  for (const [node, textPath] of nodeTexts(block)) {
    path = textPath;
    if (offset <= node.text.length) break;
    offset -= node.text.length;
  }

  return { offset, path: [...blockPath, ...path] };
}

/** Converts a point to an offset in its block's whole text. */
function toBlockOffset(block: ElementNode, point: Point) {
  let { offset } = point;

  for (const [node, textPath] of nodeTexts(block)) {
    if (!pathIsBefore(textPath, point.path.slice(1))) break;
    offset += node.text.length;
  }

  return offset;
}

function toggleTask(editor: Editor, marker: Element) {
  if (editor.state.readOnly || liveMarkdownGetMode(editor) === 'read') {
    return;
  }

  const path = toPath(
    editor,
    marker.closest('[data-editor-node=element]')
  )?.slice(0, 1);
  const block = path && nodeGet(editor, path);
  const boxOffset = Number(
    marker.getAttribute('data-live-markdown-task-offset')
  );

  if (!block || !isElementNode(block)) return;

  const box = nodeText(block).slice(boxOffset, boxOffset + 3);

  if (!/^\[[ x]\]$/i.test(box)) return;

  editor.tx(
    (tx) => {
      const point = toBlockPoint(block, path, boxOffset + 1);

      textDeleteAt(tx, point, 1);
      textInsertAt(tx, point, box === '[ ]' ? 'x' : ' ');
    },
    { merge: false }
  );
}

const LINE_PREFIX_RE =
  /^\s*(?:>\s?)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)?/i;

type Delimiter = '**' | '_' | '`';
type SpanKey = Delimiter | '~~' | '==';

type InlineSpan = {
  close: number;
  contentEnd: number;
  contentStart: number;
  end: number;
  key: SpanKey;
  open: number;
  removeLen: number;
  start: number;
};

type Segment = {
  blockIndex: number;
  /** Preserved caret offset for collapsed word-wrap or inside-span unwrap. */
  caret?: number;
  /** Offsets of the delimiters to remove when the text is already wrapped. */
  close?: number;
  end: number;
  marker: string;
  open?: number;
  removeLen?: number;
  start: number;
};

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SPACE_CHAR_RE = /\s/u;
const PUNCT_CHAR_RE = /[\p{P}\p{S}]/u;

const isSpaceOrEdge = (ch: string | undefined) =>
  ch === undefined || SPACE_CHAR_RE.test(ch);

const isPunctChar = (ch: string | undefined) =>
  Boolean(ch && PUNCT_CHAR_RE.test(ch));

const isWordChar = (ch: string | undefined) =>
  Boolean(ch && WORD_CHAR_RE.test(ch));

const isInlineWordNeighbor = (ch: string | undefined) =>
  isWordChar(ch) || ch === '_';

function canOpenFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
) {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;

  if (isSpaceOrEdge(after)) return false;

  const leftFlanking =
    !isPunctChar(after) || isSpaceOrEdge(before) || isPunctChar(before);

  if (!leftFlanking) return false;

  return !(isUnderscore && isWordChar(before));
}

function canCloseFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
) {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;

  if (isSpaceOrEdge(before)) return false;

  const rightFlanking =
    !isPunctChar(before) || isSpaceOrEdge(after) || isPunctChar(after);

  if (!rightFlanking) return false;

  return !(isUnderscore && isWordChar(after));
}

function findClosingBackticks(
  text: string,
  from: number,
  end: number,
  count: number
) {
  let i = from;

  while (i <= end - count) {
    if (text[i] === '`') {
      let run = 1;

      while (i + run < end && text[i + run] === '`') run += 1;
      if (run === count) return i;
      i += run;
      continue;
    }
    i += 1;
  }

  return -1;
}

function findMatchingDelim(
  text: string,
  from: number,
  end: number,
  delim: string,
  isUnderscore: boolean
) {
  const len = delim.length;
  const ch0 = delim[0];
  let i = from;

  while (i <= end - len) {
    const ch = text[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;

      while (i + ticks < end && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, end, ticks);

      i = close !== -1 ? close + ticks : i + ticks;
      continue;
    }
    if (ch === ch0 && text.startsWith(delim, i)) {
      if (ch0 === '*' || ch0 === '_') {
        let run = len;

        while (i + run < end && text[i + run] === ch0) run += 1;
        if (run === len && canCloseFlank(text, i, i + len, isUnderscore)) {
          return i;
        }
        if (
          run === 3 &&
          (len === 2 || len === 1) &&
          canCloseFlank(text, i, i + 3, isUnderscore)
        ) {
          const target = i + (3 - len);

          if (target > from) return target;
        }
        i += run;
        continue;
      }
      if (canCloseFlank(text, i, i + len, isUnderscore)) return i;
    }
    i += 1;
  }

  return -1;
}

/** Scans CommonMark-flanking inline spans (including adjacent nested emphasis and multi-backtick code). */
function scanInlineSpans(
  text: string,
  from = 0,
  to = text.length,
  spans: InlineSpan[] = []
): InlineSpan[] {
  let i = from;

  while (i < to) {
    const ch = text[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;

      while (i + ticks < to && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, to, ticks);

      if (close !== -1 && close > i + ticks) {
        spans.push({
          close,
          contentEnd: close,
          contentStart: i + ticks,
          end: close + ticks,
          key: '`',
          open: i,
          removeLen: ticks,
          start: i,
        });
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    if ((ch === '~' || ch === '=') && text[i + 1] === ch) {
      const delim = ch === '~' ? '~~' : '==';

      if (canOpenFlank(text, i, i + 2, false)) {
        const close = findMatchingDelim(text, i + 2, to, delim, false);

        if (close !== -1 && close > i + 2) {
          spans.push({
            close,
            contentEnd: close,
            contentStart: i + 2,
            end: close + 2,
            key: delim,
            open: i,
            removeLen: 2,
            start: i,
          });
          scanInlineSpans(text, i + 2, close, spans);
          i = close + 2;
          continue;
        }
      }
    }

    if (ch === '*' || ch === '_') {
      const isUnderscore = ch === '_';
      let run = 1;

      while (i + run < to && text[i + run] === ch) run += 1;
      if (run > 3) {
        i += run;
        continue;
      }
      let matched = false;

      for (const tryLen of run === 3 ? [3, 2, 1] : run === 2 ? [2, 1] : [1]) {
        const delim = ch.repeat(tryLen);

        if (!canOpenFlank(text, i, i + tryLen, isUnderscore)) continue;
        const close = findMatchingDelim(
          text,
          i + tryLen,
          to,
          delim,
          isUnderscore
        );

        if (
          close !== -1 &&
          close > i + tryLen &&
          (run !== 3 ||
            tryLen !== 2 ||
            findMatchingDelim(text, i + 3, close, ch, isUnderscore) !== -1)
        ) {
          if (tryLen === 3) {
            spans.push(
              {
                close,
                contentEnd: close,
                contentStart: i + 3,
                end: close + 3,
                key: '**',
                open: i + 1,
                removeLen: 2,
                start: i,
              },
              {
                close,
                contentEnd: close,
                contentStart: i + 3,
                end: close + 3,
                key: '_',
                open: i + 2,
                removeLen: 1,
                start: i,
              }
            );
          } else {
            spans.push({
              close,
              contentEnd: close,
              contentStart: i + tryLen,
              end: close + tryLen,
              key: tryLen === 2 ? '**' : '_',
              open: i,
              removeLen: tryLen,
              start: i,
            });
          }
          scanInlineSpans(text, i + tryLen, close, spans);
          i = close + tryLen;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }

    i += 1;
  }

  return spans;
}

function findEnclosingSpan(
  spans: readonly InlineSpan[],
  delimiter: Delimiter,
  start: number,
  end: number,
  strict: boolean
) {
  let best: InlineSpan | undefined;

  for (const candidate of spans) {
    if (candidate.key !== delimiter) continue;
    const inside = strict
      ? candidate.start < start && end < candidate.end
      : candidate.start <= start && end <= candidate.end;

    if (!inside) continue;
    if (!best || candidate.end - candidate.start < best.end - best.start) {
      best = candidate;
    }
  }

  return best;
}

/** Fits a selection in one line to the text a delimiter can wrap. */
function getLineSegment(
  line: string,
  from: number,
  to: number,
  delimiter: Delimiter
): Omit<Segment, 'blockIndex'> | null {
  const isCollapsed = from === to;
  const allSpans = scanInlineSpans(line);
  let start = from;
  let end = to;

  if (isCollapsed) {
    const countRun = (index: number, ch: string, step: -1 | 1) => {
      let n = 0;
      let i = index;

      while (i >= 0 && i < line.length && line[i] === ch) {
        n += 1;
        i += step;
      }

      return n;
    };
    let emptyPairLen = 0;

    if (delimiter === '**') {
      if (
        (countRun(start - 1, '*', -1) >= 2 && countRun(end, '*', 1) >= 2) ||
        (countRun(start - 1, '_', -1) >= 2 && countRun(end, '_', 1) >= 2)
      ) {
        emptyPairLen = 2;
      }
    } else if (delimiter === '_') {
      for (const ch of ['_', '*']) {
        const leftRun = countRun(start - 1, ch, -1);
        const rightRun = countRun(end, ch, 1);

        if (leftRun === rightRun && (leftRun === 1 || leftRun === 3)) {
          emptyPairLen = 1;
          break;
        }
      }
    } else {
      const leftRun = countRun(start - 1, '`', -1);
      const rightRun = countRun(end, '`', 1);

      if (leftRun >= 1 && leftRun === rightRun) {
        emptyPairLen = leftRun;
      }
    }

    if (emptyPairLen > 0) {
      return {
        close: end,
        end,
        marker: delimiter,
        open: start - emptyPairLen,
        removeLen: emptyPairLen,
        start,
      };
    }

    const activeSpan = findEnclosingSpan(
      allSpans,
      delimiter,
      start,
      start,
      true
    );

    if (activeSpan) {
      return {
        caret: Math.max(
          activeSpan.contentStart,
          Math.min(start, activeSpan.contentEnd)
        ),
        close: activeSpan.close,
        end: activeSpan.contentEnd,
        marker: delimiter,
        open: activeSpan.open,
        removeLen: activeSpan.removeLen,
        start: activeSpan.contentStart,
      };
    }

    const prefixLen = LINE_PREFIX_RE.exec(line)?.[0].length ?? 0;

    if (start >= prefixLen) {
      let wordStart = start;
      let wordEnd = start;

      while (
        wordStart > prefixLen &&
        WORD_CHAR_RE.test(line[wordStart - 1] ?? '')
      ) {
        wordStart -= 1;
      }
      while (wordEnd < line.length && WORD_CHAR_RE.test(line[wordEnd] ?? '')) {
        wordEnd += 1;
      }
      if (wordEnd > wordStart) {
        const span = findEnclosingSpan(
          allSpans,
          delimiter,
          wordStart,
          wordEnd,
          false
        );
        const isInsideWord =
          isInlineWordNeighbor(line[wordStart - 1]) ||
          isInlineWordNeighbor(line[wordEnd]);

        return {
          caret: start,
          close: span?.close,
          end: Math.min(wordEnd, span?.contentEnd ?? wordEnd),
          marker: delimiter === '_' && isInsideWord ? '*' : delimiter,
          open: span?.open,
          removeLen: span?.removeLen,
          start: Math.max(wordStart, span?.contentStart ?? wordStart),
        };
      }
    }

    return {
      end,
      marker: delimiter,
      start,
    };
  }

  start = Math.max(start, LINE_PREFIX_RE.exec(line)?.[0].length ?? 0);
  while (start < end && /\s/.test(line[start])) start += 1;
  while (start < end && /\s/.test(line[end - 1])) end -= 1;

  // Double-clicking a word can catch one delimiter of the span around it.
  for (const span of allSpans) {
    if (start > span.start && end > span.contentEnd && end <= span.end) {
      end = span.contentEnd;
    }
    if (end < span.end && start >= span.start && start < span.contentStart) {
      start = span.contentStart;
    }
  }

  if (start >= end) return null;

  const span = findEnclosingSpan(allSpans, delimiter, start, end, false);
  const isInsideWord =
    isInlineWordNeighbor(line[start - 1]) || isInlineWordNeighbor(line[end]);

  return {
    close: span?.close,
    end: Math.min(end, span?.contentEnd ?? end),
    // `_` is literal inside a word.
    marker: delimiter === '_' && isInsideWord ? '*' : delimiter,
    open: span?.open,
    removeLen: span?.removeLen,
    start: Math.max(start, span?.contentStart ?? start),
  };
}

function toggleDelimiter(editor: Editor, delimiter: Delimiter) {
  const selection = selectionGet(editor);

  if (selection?.kind !== 'text' || liveMarkdownGetMode(editor) === 'read') {
    return false;
  }

  const { root } = selection;
  const [from, to] = rangeEdges(selection);
  const segments: Segment[] = [];

  for (let index = from.path[0]; index <= to.path[0]; index += 1) {
    const block = blockAt(editor, index, root);

    if (!block || !isElementNode(block)) continue;

    const text = nodeText(block);
    const selectedStart =
      index === from.path[0] ? toBlockOffset(block, from) : 0;
    const selectedEnd =
      index === to.path[0] ? toBlockOffset(block, to) : text.length;
    let lineStart = 0;

    for (const line of text.split('\n')) {
      const lineFrom = Math.max(selectedStart - lineStart, 0);
      const lineTo = Math.min(selectedEnd - lineStart, line.length);
      const isSelected = rangeIsCollapsed(selection)
        ? lineFrom === lineTo && selectedStart >= lineStart
        : lineFrom < lineTo;
      const segment =
        isSelected && getLineSegment(line, lineFrom, lineTo, delimiter);

      if (segment) {
        segments.push({
          blockIndex: index,
          caret:
            segment.caret === undefined ? undefined : segment.caret + lineStart,
          close:
            segment.close === undefined ? undefined : segment.close + lineStart,
          end: segment.end + lineStart,
          marker: segment.marker,
          open:
            segment.open === undefined ? undefined : segment.open + lineStart,
          removeLen: segment.removeLen,
          start: segment.start + lineStart,
        });
      }

      lineStart += line.length + 1;
    }
  }

  if (segments.length === 0) return false;

  const isWrapped = segments.every(({ open }) => open !== undefined);

  editor.tx(
    (tx) => {
      const pointAt = (index: number, offset: number) => {
        const block = blockAt(tx, index, root);

        return block && isElementNode(block)
          ? toBlockPoint(block, [index], offset)
          : { offset, path: [index, 0] };
      };
      const points: Point[] = [];
      let currentBlock = -1;
      let shift = 0;

      for (const {
        blockIndex,
        caret,
        close,
        end,
        marker,
        open,
        removeLen,
        start,
      } of segments) {
        if (blockIndex !== currentBlock) {
          currentBlock = blockIndex;
          shift = 0;
        }

        const isUnwrapping =
          isWrapped && open !== undefined && close !== undefined;
        let nextStart = start + shift;
        let nextEnd = end + shift;
        let nextCaret = caret === undefined ? undefined : caret + shift;

        if (isUnwrapping) {
          const delLen = removeLen ?? marker.length;

          textDeleteAt(tx, pointAt(blockIndex, close + shift), delLen, root);
          textDeleteAt(tx, pointAt(blockIndex, open + shift), delLen, root);
          nextStart -= delLen;
          nextEnd -= delLen;
          if (nextCaret !== undefined) nextCaret -= delLen;
          shift -= delLen * 2;
        } else if (open === undefined) {
          const insLen = marker.length;

          textInsertAt(tx, pointAt(blockIndex, nextEnd), marker, root);
          textInsertAt(tx, pointAt(blockIndex, nextStart), marker, root);
          nextStart += insLen;
          nextEnd += insLen;
          if (nextCaret !== undefined) nextCaret += insLen;
          shift += insLen * 2;
        }

        if (nextCaret !== undefined && rangeIsCollapsed(selection)) {
          const pt = pointAt(blockIndex, nextCaret);
          points.push(pt, pt);
        } else {
          points.push(
            pointAt(blockIndex, nextStart),
            pointAt(blockIndex, nextEnd)
          );
        }
      }

      const anchor = points[0];
      const focus = points.at(-1) ?? anchor;

      selectionSet(
        tx,
        rangeIsBackward(selection)
          ? { anchor: focus, focus: anchor, root }
          : { anchor, focus, root }
      );
    },
    { merge: false }
  );

  return true;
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
  blockPath: Path;
  end: number;
  start: number;
};

const hasHiddenDelimiter = (slice: Element) =>
  slice.previousElementSibling?.getAttribute('data-live-markdown') ===
    'hidden' ||
  slice.nextElementSibling?.getAttribute('data-live-markdown') === 'hidden';

function readTouchMarkSpan(
  editor: Editor,
  mark: Element
): TouchMarkSpan | null {
  const slice = mark.closest('[data-editor-leaf-slice="true"]');

  if (!slice || !hasHiddenDelimiter(slice)) return null;

  const sliceStart = Number(slice.getAttribute('data-editor-slice-start'));
  const sliceEnd = Number(slice.getAttribute('data-editor-slice-end'));

  if (
    !Number.isFinite(sliceStart) ||
    !Number.isFinite(sliceEnd) ||
    sliceStart >= sliceEnd
  ) {
    return null;
  }

  const blockEl = mark.closest('[data-editor-node="element"]');
  const blockPath = toPath(editor, blockEl)?.slice(0, 1);
  const block = blockPath && nodeGet(editor, blockPath);

  if (!blockEl || !blockPath || !block || !isElementNode(block)) return null;

  const textEl = mark.closest('[data-editor-node="text"]');
  let leafBaseOffset = 0;

  if (textEl) {
    const textEls = blockEl.querySelectorAll('[data-editor-node="text"]');
    let leafIndex = 0;

    for (const [node] of nodeTexts(block)) {
      if (textEls[leafIndex] === textEl) break;
      leafBaseOffset += node.text.length;
      leafIndex += 1;
    }
  }

  return {
    blockPath,
    end: leafBaseOffset + sliceEnd,
    start: leafBaseOffset + sliceStart,
  };
}

function snapTouchMarkSelection(editor: Editor, target: TouchMarkSpan): void {
  if (editor.state.readOnly || liveMarkdownGetMode(editor) !== 'live') {
    return;
  }

  const selection = selectionGet(editor);

  if (!selection || selection.kind !== 'text') return;
  if (!rangeIsCollapsed(selection)) return;

  const block = nodeGet(editor, target.blockPath);

  if (!block || !isElementNode(block)) return;

  const selectionBlockIndex = selection.anchor.path[0];
  let clampedOffset: number;

  if (selectionBlockIndex === target.blockPath[0]) {
    const offset = toBlockOffset(block, selection.anchor);

    if (offset >= target.start && offset <= target.end) return;
    clampedOffset = offset < target.start ? target.start : target.end;
  } else {
    clampedOffset =
      selectionBlockIndex < target.blockPath[0] ? target.start : target.end;
  }

  const point = toBlockPoint(block, target.blockPath, clampedOffset);

  editor.tx(
    (tx) => {
      selectionSet(tx, {
        anchor: point,
        focus: point,
        root: selection.root,
      });
    },
    { save: false }
  );
}

const findTouchById = (touches: TouchList, id: number): Touch | null =>
  Array.from(touches).find((touch) => touch.identifier === id) ?? null;

function LiveMarkdownPointer({ editableRef }: EditableSiblingProps) {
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
          startSelection: ReturnType<typeof selectionGet>;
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
        editor.state.readOnly ||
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
        !editor.state.readOnly &&
        liveMarkdownGetMode(editor) === 'live'
      ) {
        const mark = closest(event, INLINE_MARK_SELECTOR);

        if (mark && !mark.closest('[data-live-markdown="syntax"]')) {
          const span = readTouchMarkSpan(editor, mark);

          if (span) {
            pendingTouchMark = {
              ...span,
              id: event.pointerId,
              moved: false,
              startSelection: selectionGet(editor),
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
        const clickBlockIndex = toPath(
          editor,
          closest(event, '[data-editor-node="element"]')
        )?.[0];

        pendingTouchMark = null;
        if (!target.moved && clickBlockIndex === target.blockPath[0]) {
          if (selectionGet(editor) !== target.startSelection) {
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
  provide(reactRenderFacet, {
    pluginKey: LiveMarkdownPlugin.key,
    render: {
      contentAttributes: {
        className: LIVE_MARKDOWN_CONTENT_CLASS,
        // Keeps focus in Read mode, so the shortcut can leave it again.
        tabIndex: 0,
      },
    },
    type: LiveMarkdownPlugin.key,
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
  provide(slotFacet, {
    component: LiveMarkdownPointer,
    name: 'beforeEditable',
    pluginKey: LiveMarkdownPlugin.key,
  }),
] as const;

export function LiveMarkdownModeToolbarButton({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  const editor = useEditor();
  const mode = useViewStore(LiveMarkdownPlugin, 'mode');
  const shortcut = useFormatShortcut()(
    pluginShortcuts(editor, LiveMarkdownPlugin).cycleMode?.keys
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
