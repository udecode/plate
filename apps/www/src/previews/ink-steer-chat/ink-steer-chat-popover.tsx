'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  EraserIcon,
  MessageSquareIcon,
  MousePointer2Icon,
  XIcon,
} from 'lucide-react';
import { BaseInkPlugin, type InkTool } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import type { Editor as PlateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  INK_STEER_CARD_ID,
  type InkSteerSectionKey,
  type InkSteerTarget,
  SECTION_LABELS,
  SECTION_OF_BLOCK,
} from './ink-steer-chat-engine';
import { STEER_BRUSH } from './ink-steer-chat-playback';

export type CanvasMode = 'comment' | 'draw' | 'select';

export type AnchorRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

export type CommentHit = Readonly<{
  anchor: AnchorRect;
  blockId: string;
  quote: string | null;
  section: InkSteerSectionKey;
}>;

export type AnchoredComposer =
  | Readonly<{
      anchor: AnchorRect;
      kind: 'ink';
    }>
  | (CommentHit & Readonly<{ kind: 'comment' }>);

type CaretPoint = Readonly<{ node: Node; offset: number }>;

const readCaretPoint = (
  clientX: number,
  clientY: number
): CaretPoint | null => {
  const fromPosition = Reflect.get(document, 'caretPositionFromPoint');

  if (typeof fromPosition === 'function') {
    const position: unknown = Reflect.apply(fromPosition, document, [
      clientX,
      clientY,
    ]);

    if (
      typeof position === 'object' &&
      position !== null &&
      'offsetNode' in position &&
      'offset' in position &&
      position.offsetNode instanceof Node &&
      typeof position.offset === 'number'
    ) {
      return { node: position.offsetNode, offset: position.offset };
    }
  }

  const fromRange = Reflect.get(document, 'caretRangeFromPoint');

  if (typeof fromRange === 'function') {
    const range: unknown = Reflect.apply(fromRange, document, [
      clientX,
      clientY,
    ]);

    if (range instanceof Range) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }

  return null;
};

const WORD_CHAR = /[\p{L}\p{N}$%'-]/u;
const TARGET_BLOCK_ENTRIES = Object.entries(SECTION_OF_BLOCK);

export const MODE_HINT: Readonly<Record<CanvasMode, string>> = {
  comment: 'Click any word or card to comment',
  draw: 'Draw on the plan or tap Steer',
  select: 'Select text or switch to Draw / Comment',
};

function PenNibIcon() {
  return (
    <svg aria-hidden className="size-3.5" fill="none" viewBox="0 0 16 16">
      <g transform="rotate(45 8 8)">
        <rect
          fill="currentColor"
          fillOpacity="0.22"
          height="9"
          rx="1"
          stroke="currentColor"
          strokeOpacity="0.55"
          strokeWidth="0.8"
          width="4.4"
          x="5.8"
          y="-1.6"
        />
        <rect
          fill={STEER_BRUSH.color}
          height="1.6"
          width="4.4"
          x="5.8"
          y="4.6"
        />
        <path
          d="M5.8 7.4h4.4l-1.5 4.6a.75.75 0 0 1-1.4 0Z"
          fill={STEER_BRUSH.color}
        />
      </g>
    </svg>
  );
}

export const measureMarkAnchor = (
  editor: PlateEditor,
  markId: string,
  wrap: HTMLElement | null,
  surface: HTMLElement | null
): AnchorRect | null => {
  if (!wrap) return null;

  const mark = editor.plugin(BaseInkPlugin).read.mark(markId);

  if (!mark) return null;

  const layer = surface?.querySelector<HTMLElement>('[data-ink-layer]');

  if (layer && mark.samples.length > 0) {
    const xs = mark.samples.map(([x]) => x);
    const ys = mark.samples.map(([, y]) => y);
    const layerRect = layer.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);

    return {
      height: Math.max(20, Math.max(...ys) - minY),
      left: minX + (layerRect.left - wrapRect.left),
      top: minY + (layerRect.top - wrapRect.top),
      width: Math.max(28, Math.max(...xs) - minX),
    };
  }

  const firstBlock = mark.blocks[0];
  const copy = firstBlock
    ? editor.plugin(BaseInkPlugin).read.copy(firstBlock.copy)
    : undefined;

  if (!copy) return null;

  return (
    editor
      .plugin(InkPlugin)
      .api.measureAnchor(
        { blockId: copy.block, kind: 'block' },
        { container: wrap }
      )?.box ?? null
  );
};

export const hitTestCommentBlock = (
  editor: PlateEditor,
  wrap: HTMLElement,
  clientX: number,
  clientY: number
): Omit<CommentHit, 'quote'> | null => {
  const wrapRect = wrap.getBoundingClientRect();
  const x = clientX - wrapRect.left;
  const y = clientY - wrapRect.top;
  const ink = editor.plugin(InkPlugin).api;

  for (const [blockId, section] of TARGET_BLOCK_ENTRIES) {
    const box = ink.measureAnchor(
      { blockId, kind: 'block' },
      { container: wrap }
    )?.box;

    if (!box) continue;

    const padY = blockId === INK_STEER_CARD_ID ? 0 : 4;

    if (
      x >= box.left - 4 &&
      x <= box.left + box.width + 4 &&
      y >= box.top - padY &&
      y <= box.top + box.height + padY
    ) {
      return { anchor: box, blockId, section };
    }
  }

  return null;
};

export const snapCommentWord = (
  wrap: HTMLElement,
  clientX: number,
  clientY: number,
  fallback: AnchorRect
): Readonly<{ anchor: AnchorRect; quote: string | null }> => {
  const caret = readCaretPoint(clientX, clientY);

  if (!caret) return { anchor: fallback, quote: null };

  const { node, offset } = caret;

  if (node.nodeType !== Node.TEXT_NODE || !wrap.contains(node)) {
    return { anchor: fallback, quote: null };
  }

  const text = node.textContent ?? '';
  let start = Math.min(offset, text.length);
  let end = start;

  if (start > 0 && !WORD_CHAR.test(text[start] ?? '')) {
    start -= 1;
    end = start;
  }

  while (start > 0 && WORD_CHAR.test(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && WORD_CHAR.test(text[end] ?? '')) end += 1;

  const word = text.slice(start, end).trim();

  if (!word || word.length > 32) return { anchor: fallback, quote: null };

  const wordRange = document.createRange();

  wordRange.setStart(node, start);
  wordRange.setEnd(node, end);

  const wordRect = wordRange.getBoundingClientRect();

  if (wordRect.width < 4 || wordRect.height < 8) {
    return { anchor: fallback, quote: null };
  }

  const wrapRect = wrap.getBoundingClientRect();

  return {
    anchor: {
      height: wordRect.height + 4,
      left: wordRect.left - wrapRect.left - 3,
      top: wordRect.top - wrapRect.top - 2,
      width: wordRect.width + 6,
    },
    quote: word,
  };
};

export function CanvasModePill({
  mode,
  onModeChange,
  onToggleEraser,
  tool,
}: {
  mode: CanvasMode;
  onModeChange: (mode: CanvasMode) => void;
  onToggleEraser: () => void;
  tool: InkTool | null;
}) {
  return (
    <div className="sticky top-2 z-20 mx-auto mb-2 flex w-fit items-center gap-1.5">
      <div
        aria-label="Canvas mode"
        className="inline-flex shrink-0 items-center rounded-full border border-zinc-800 bg-zinc-950/92 p-0.5 text-zinc-300 shadow-md backdrop-blur-sm dark:border-white/15 dark:bg-zinc-900/95"
        data-slot="ink-steer-mode-pill"
        role="group"
      >
        {[
          {
            icon: <MousePointer2Icon className="size-3" />,
            id: 'select' as const,
            label: 'Select',
            slot: 'ink-steer-select',
          },
          {
            icon: <PenNibIcon />,
            id: 'draw' as const,
            label: 'Draw',
            slot: 'ink-steer-pen',
          },
          {
            icon: <MessageSquareIcon className="size-3" />,
            id: 'comment' as const,
            label: 'Comment',
            slot: 'ink-steer-comment',
          },
        ].map((option) => (
          <button
            key={option.id}
            aria-label={option.label}
            aria-pressed={mode === option.id}
            className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-zinc-300 transition-[color,background-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-white active:scale-[0.97] aria-pressed:bg-white aria-pressed:text-zinc-950 aria-pressed:shadow-xs pointer-coarse:h-8"
            data-slot={option.slot}
            type="button"
            onClick={() => onModeChange(option.id)}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        ))}
      </div>
      {mode === 'draw' && (
        <button
          aria-label="Eraser"
          aria-pressed={tool?.type === 'erase'}
          className="inline-flex size-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/92 text-zinc-300 shadow-md backdrop-blur-sm transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-white active:scale-[0.97] aria-pressed:bg-white aria-pressed:text-zinc-950 dark:border-white/15 dark:bg-zinc-900/95"
          data-slot="ink-steer-eraser"
          title="Toggle eraser"
          type="button"
          onClick={onToggleEraser}
        >
          <EraserIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function AnchoredPromptPopover({
  busy,
  composer,
  containerSize,
  markCount,
  note,
  onCancel,
  onClose,
  onNoteChange,
  onSubmit,
  targets,
}: {
  busy: boolean;
  composer: AnchoredComposer;
  containerSize: Readonly<{ height: number; width: number }>;
  markCount: number;
  note: string;
  onCancel: () => void;
  onClose: () => void;
  onNoteChange: (value: string) => void;
  onSubmit: () => void;
  targets: readonly InkSteerTarget[];
}) {
  const formRef = React.useRef<HTMLFormElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const id = requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ block: 'nearest' });
      inputRef.current?.focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(id);
  }, [composer]);

  const width = Math.min(300, Math.max(220, containerSize.width - 16));
  const left = Math.min(
    Math.max(8, composer.anchor.left),
    Math.max(8, containerSize.width - width - 8)
  );
  const belowTop = composer.anchor.top + composer.anchor.height + 10;
  const flipAbove =
    containerSize.height > 0 &&
    belowTop + 140 > containerSize.height &&
    composer.anchor.top > 144;
  const canSend =
    !busy &&
    (composer.kind === 'ink' ? targets.length > 0 : note.trim() !== '');
  const sectionTags =
    composer.kind === 'ink'
      ? [...new Set(targets.map((target) => SECTION_LABELS[target.section]))]
      : [SECTION_LABELS[composer.section]];

  return (
    <form
      className={cn(
        'absolute z-40 flex flex-col gap-2 rounded-xl border border-border/90 bg-popover p-2.5 text-popover-foreground shadow-xl ring-1 ring-black/5 animate-in duration-150 fade-in-0 zoom-in-[0.98] motion-reduce:animate-none dark:border-white/15 dark:bg-zinc-900 dark:ring-white/10',
        flipAbove ? 'origin-bottom-left' : 'origin-top-left'
      )}
      data-kind={composer.kind}
      data-slot="ink-steer-anchored-popover"
      ref={formRef}
      style={
        flipAbove
          ? {
              bottom: Math.max(
                8,
                containerSize.height - composer.anchor.top + 10
              ),
              left,
              width,
            }
          : {
              left,
              top: belowTop,
              width,
            }
      }
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSubmit();
      }}
    >
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {composer.kind === 'ink' ? (
            <span
              className="inline-flex h-5 items-center gap-1 rounded-full bg-red-500/10 px-2 text-[11px] font-medium text-red-700 tabular-nums dark:text-red-300"
              data-slot="ink-steer-popover-count"
            >
              <span className="size-1.5 rounded-full bg-red-500" />
              {markCount} {markCount === 1 ? 'mark' : 'marks'}
            </span>
          ) : null}
          {sectionTags.map((label) => (
            <span
              key={label}
              className="inline-flex h-5 items-center rounded-full border bg-muted/60 px-2 text-[11px] font-medium text-muted-foreground"
            >
              {label}
            </span>
          ))}
          {composer.kind === 'comment' && composer.quote && (
            <span
              className="inline-flex h-5 max-w-36 items-center truncate rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 font-mono text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
              data-slot="ink-steer-popover-quote"
            >
              {composer.quote}
            </span>
          )}
        </div>
        <button
          aria-label="Close popover"
          className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          type="button"
          onClick={onClose}
        >
          <XIcon className="size-3" />
        </button>
      </div>

      <input
        aria-label={
          composer.kind === 'ink'
            ? 'Prompt for inked marks'
            : 'Comment for selected element'
        }
        className="h-8 w-full rounded-lg border bg-background px-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        data-slot="ink-steer-popover-input"
        placeholder={
          composer.kind === 'ink'
            ? 'Make this tighter, switch to annual...'
            : composer.quote
              ? `Change “${composer.quote}”...`
              : `Edit ${SECTION_LABELS[composer.section]}...`
        }
        ref={inputRef}
        type="text"
        value={note}
        onChange={(event) => onNoteChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />

      <div className="flex items-center justify-between gap-2">
        <button
          className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          data-slot="ink-steer-popover-cancel"
          type="button"
          onClick={onCancel}
        >
          {composer.kind === 'ink' ? 'Cancel drawing' : 'Cancel'}
        </button>
        <Button
          className="h-7 gap-1 rounded-full px-3 text-xs transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
          data-slot="ink-steer-popover-send"
          disabled={!canSend}
          size="sm"
          type="submit"
          variant="default"
        >
          Send to agent
          <ArrowUpIcon className="size-3.5" />
        </Button>
      </div>
    </form>
  );
}
