'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  CheckIcon,
  PencilLineIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import type { Editor } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import type { InkLine, InkMark } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import { useEditor, useEditorScrollElement } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import {
  applyCircleBold,
  applyCircleDelete,
  applyCircleReplace,
  applyScratchOutGesture,
  applySplitGesture,
  classifyInkGesture,
  consumeGestureMark,
  extractInkWords,
  type InkGestureBox,
  type InkGestureKind,
  type InkGestureMatch,
  type InkGestureWord,
  pickDominantInkBlock,
  suggestInlineEdits,
} from './ink-gestures-engine';

/** Notification emitted whenever a pen stroke fires an ink-to-action gesture. */
export type InkGestureEvent = Readonly<{
  id: number;
  kind: InkGestureKind;
  label: string;
}>;

type ActiveCircleTarget = Readonly<{
  blockId: string;
  end: number;
  rect: InkGestureBox;
  start: number;
  strokePath: string;
  strokeWidth: number;
  text: string;
}>;

type DissolveGhost = Readonly<{
  color: string;
  d: string;
  id: number;
  strokeWidth: number;
}>;

type TextPiece =
  | Element
  | Readonly<{
      length: number;
      node: Text;
    }>;

const INK_VOID = '\uFFFC';
const STROKE_GHOST_DURATION_MS = 280;
const STROKE_GHOST_FADE_DELAY_MS = 60;
const POPOVER_WIDTH = 304;
const POPOVER_GUTTER = 12;

const isProposing = (editor: Editor): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;
  const view = authored.read.view();

  return 'intent' in view && view.intent === 'propose';
};

const GESTURE_COLORS: Record<InkGestureKind, string> = {
  circle: '#7c3aed',
  'scratch-out': '#d55e00',
  split: '#0072b2',
};

const isInlineVoidElement = (element: Element) =>
  element.getAttribute('data-editor-void') === 'true' &&
  element.getAttribute('data-editor-inline') === 'true';

const collectBlockPieces = (block: HTMLElement): TextPiece[] => {
  const pieces: TextPiece[] = [];
  const rest = new Map<Element, number>();

  const visit = (node: Element, inText: boolean) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        if (!inText) continue;

        const owner = node.closest('[data-editor-length]');
        const left =
          owner === null
            ? child.length
            : (rest.get(owner) ??
              Number(owner.getAttribute('data-editor-length')));
        const length = Math.min(child.length, left);

        if (owner) rest.set(owner, left - length);
        pieces.push({ length, node: child });
      } else if (!(child instanceof Element)) {
        continue;
      } else if (isInlineVoidElement(child)) {
        pieces.push(child);
      } else if (
        !child.hasAttribute('data-editor-zero-width') &&
        child.getAttribute('contenteditable') !== 'false'
      ) {
        visit(
          child,
          inText || child.getAttribute('data-editor-node') === 'text'
        );
      }
    }
  };

  visit(block, false);

  return pieces;
};

/**
 * Measure every word's live bounding box in block-local coordinates using the
 * same DOM text-piece alignment `platejs/ink` uses when capturing strokes.
 */
const measureBlockWords = (
  block: HTMLElement,
  text: string,
  lines: readonly InkLine[]
): readonly InkGestureWord[] => {
  const pieces = collectBlockPieces(block);
  const rendered = pieces
    .map((piece) =>
      piece instanceof Element
        ? INK_VOID
        : piece.node.data.slice(0, piece.length)
    )
    .join('');

  if (rendered !== text) return [];

  const spans: Array<
    Readonly<{ end: number; piece: TextPiece; start: number }>
  > = [];

  for (const piece of pieces) {
    const start = spans.at(-1)?.end ?? 0;
    const end = start + (piece instanceof Element ? 1 : piece.length);

    if (end > start) spans.push({ end, piece, start });
  }

  const blockRect = block.getBoundingClientRect();
  const range = block.ownerDocument.createRange();
  const tokens = extractInkWords(text, lines);
  const measured: InkGestureWord[] = [];

  for (const token of tokens) {
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;

    for (const span of spans) {
      if (span.end <= token.start) continue;
      if (span.start >= token.end) break;

      const from = Math.max(token.start, span.start);
      const to = Math.min(token.end, span.end);

      if (span.piece instanceof Element) {
        const rect = span.piece.getBoundingClientRect();

        if (rect.width > 0 || rect.height > 0) {
          left = Math.min(left, rect.left - blockRect.left);
          top = Math.min(top, rect.top - blockRect.top);
          right = Math.max(right, rect.right - blockRect.left);
          bottom = Math.max(bottom, rect.bottom - blockRect.top);
        }
        continue;
      }

      range.setStart(span.piece.node, from - span.start);
      range.setEnd(span.piece.node, to - span.start);

      for (const rect of range.getClientRects()) {
        if (rect.width === 0 && rect.height === 0) continue;
        left = Math.min(left, rect.left - blockRect.left);
        top = Math.min(top, rect.top - blockRect.top);
        right = Math.max(right, rect.right - blockRect.left);
        bottom = Math.max(bottom, rect.bottom - blockRect.top);
      }
    }

    if (Number.isFinite(left)) {
      measured.push({
        ...token,
        height: bottom - top,
        left,
        top,
        width: right - left,
      });
    }
  }

  return measured;
};

const buildGhostPath = (
  mark: InkMark,
  offsetX: number,
  offsetY: number
): string => {
  const [first, ...rest] = mark.samples;

  if (!first) return '';

  const parts = [
    `M ${(first[0] + offsetX).toFixed(1)} ${(first[1] + offsetY).toFixed(1)}`,
  ];

  for (const [x, y] of rest) {
    parts.push(`L ${(x + offsetX).toFixed(1)} ${(y + offsetY).toFixed(1)}`);
  }

  return parts.join(' ');
};

const toContainerBox = (
  box: InkGestureBox,
  blockEl: HTMLElement,
  containerEl: HTMLElement
): InkGestureBox => {
  const blockRect = blockEl.getBoundingClientRect();
  const containerRect = containerEl.getBoundingClientRect();

  return {
    height: box.height,
    left:
      box.left + blockRect.left - containerRect.left + containerEl.scrollLeft,
    top: box.top + blockRect.top - containerRect.top + containerEl.scrollTop,
    width: box.width,
  };
};

const shortenLabel = (text: string, max = 28) => {
  const clean = text.trim();

  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/**
 * Listens for committed `platejs/ink` pen marks and converts three tablet
 * editing gestures (scratch-out, vertical paragraph split, circle-to-edit)
 * directly into tracked `AuthoredPlugin` suggestions and inline edits.
 */
export function InkGesturesController({
  enabled = true,
  onCircleDismiss,
  onGesture,
}: {
  enabled?: boolean;
  onCircleDismiss?: () => void;
  onGesture?: (event: InkGestureEvent) => void;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const { setActiveId } = useActiveAuthored();
  const [circleTarget, setCircleTarget] =
    React.useState<ActiveCircleTarget | null>(null);
  const [draftText, setDraftText] = React.useState('');
  const [ghosts, setGhosts] = React.useState<readonly DissolveGhost[]>([]);

  const seenEditorRef = React.useRef<Editor | null>(null);
  const seenIdsRef = React.useRef<Set<string>>(new Set());
  const nextIdRef = React.useRef(1);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const emitGesture = (kind: InkGestureKind, label: string) => {
    const id = nextIdRef.current;

    nextIdRef.current += 1;
    onGesture?.({ id, kind, label });
  };

  const spawnGhost = React.useEffectEvent(
    (
      mark: InkMark,
      kind: InkGestureKind,
      blockEl: HTMLElement,
      markBlock: InkMark['blocks'][number]
    ) => {
      const container = scrollElement;

      if (!container) return;

      const blockRect = blockEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

      const offsetX =
        blockRect.left -
        containerRect.left +
        container.scrollLeft -
        markBlock.left;
      const offsetY =
        blockRect.top - containerRect.top + container.scrollTop - markBlock.top;
      const d = buildGhostPath(mark, offsetX, offsetY);

      if (!d) return;

      const id = nextIdRef.current;

      nextIdRef.current += 1;
      setGhosts((current) => [
        ...current,
        {
          color: GESTURE_COLORS[kind],
          d,
          id,
          strokeWidth: Math.max(2.5, mark.brush.size),
        },
      ]);

      window.setTimeout(() => {
        setGhosts((current) => current.filter((ghost) => ghost.id !== id));
      }, STROKE_GHOST_DURATION_MS);
    }
  );

  const focusNewestSuggestion = (previousIds: ReadonlySet<string>) => {
    const authored = editor.plugin(AuthoredPlugin);

    if (!authored.installed) return;
    const groups = authored.read.groups();
    const created =
      groups.find((group) => !previousIds.has(group.id)) ?? groups.at(-1);

    if (created) setActiveId(created.id);
  };

  const snapshotSuggestionIds = () => {
    const authored = editor.plugin(AuthoredPlugin);

    return new Set(
      authored.installed ? authored.read.groups().map((group) => group.id) : []
    );
  };

  const applyGesture = React.useEffectEvent(
    (
      match: InkGestureMatch,
      mark: InkMark,
      blockEl: HTMLElement,
      markBlock: InkMark['blocks'][number]
    ) => {
      if (match.kind !== 'circle') {
        spawnGhost(mark, match.kind, blockEl, markBlock);
      }
      const proposing = isProposing(editor);

      if (match.kind === 'scratch-out') {
        const previousIds = snapshotSuggestionIds();

        if (applyScratchOutGesture(editor, match)) {
          setCircleTarget(null);
          focusNewestSuggestion(previousIds);
          emitGesture(
            'scratch-out',
            proposing
              ? `Suggested cut: \u201C${shortenLabel(match.text)}\u201D`
              : `Deleted \u201C${shortenLabel(match.text)}\u201D`
          );
        }

        return;
      }

      if (match.kind === 'split') {
        const previousIds = snapshotSuggestionIds();

        if (applySplitGesture(editor, match)) {
          setCircleTarget(null);
          focusNewestSuggestion(previousIds);
          emitGesture(
            'split',
            proposing ? 'Suggested paragraph split' : 'Split paragraph'
          );
        }

        return;
      }

      const container = scrollElement;

      consumeGestureMark(editor, match.markId);

      if (!container) return;

      const blockRect = blockEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const offsetX =
        blockRect.left -
        containerRect.left +
        container.scrollLeft -
        markBlock.left;
      const offsetY =
        blockRect.top - containerRect.top + container.scrollTop - markBlock.top;
      const rect = toContainerBox(match.rect, blockEl, container);

      setCircleTarget({
        blockId: match.blockId,
        end: match.end,
        rect,
        start: match.start,
        strokePath: buildGhostPath(mark, offsetX, offsetY),
        strokeWidth: Math.max(2.5, mark.brush.size),
        text: match.text,
      });
      setDraftText(match.text);
      emitGesture('circle', `Circled \u201C${shortenLabel(match.text)}\u201D`);
    }
  );

  const handleCommit = React.useEffectEvent(() => {
    const ink = editor.plugin(InkPlugin);
    const marks = ink.read.marks();
    const added: InkMark[] = [];

    for (const mark of marks) {
      if (!seenIdsRef.current.has(mark.id)) {
        seenIdsRef.current.add(mark.id);
        added.push(mark);
      }
    }

    if (!enabled || added.length !== 1) return;

    const [mark] = added;

    if (
      mark.brush.opacity < 1 ||
      mark.margin !== undefined ||
      mark.blocks.length === 0 ||
      mark.blocks.length > 2
    ) {
      return;
    }

    const dominant = pickDominantInkBlock(mark, (copyId) =>
      ink.read.copy(copyId)
    );

    if (!dominant) return;

    const { block: markBlock, copy } = dominant;

    const blockEntry = editor.read.nodes.byId(copy.block);

    if (!blockEntry) return;

    const blockEl = editor.api.dom.resolveDOMNode(blockEntry.key);

    if (!(blockEl instanceof HTMLElement)) return;

    const words = measureBlockWords(blockEl, copy.text, copy.lines);
    const match = classifyInkGesture({
      blockId: copy.block,
      blockLeft: markBlock.left,
      blockTop: markBlock.top,
      copy,
      mark,
      words,
    });

    if (!match) return;

    queueMicrotask(() => {
      applyGesture(match, mark, blockEl, markBlock);
    });
  });

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin);

    if (seenEditorRef.current !== editor) {
      seenEditorRef.current = editor;
      seenIdsRef.current = new Set(ink.read.marks().map((mark) => mark.id));
    }

    return editor.subscribeCommit(handleCommit);
  }, [editor]);

  const handleDismissCircle = () => {
    setCircleTarget(null);
    onCircleDismiss?.();
  };

  const dismissCircle = React.useEffectEvent(handleDismissCircle);

  React.useEffect(() => {
    if (!circleTarget) return undefined;

    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissCircle();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;

      if (target instanceof Node && popoverRef.current?.contains(target)) {
        return;
      }
      dismissCircle();
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [circleTarget]);

  const commitReplacement = (nextValue: string, reason: string) => {
    if (!circleTarget) return;

    const trimmed = nextValue.trim();

    if (!trimmed || trimmed === circleTarget.text) {
      setCircleTarget(null);

      return;
    }

    const previousIds = snapshotSuggestionIds();

    if (applyCircleReplace(editor, circleTarget, trimmed, reason)) {
      focusNewestSuggestion(previousIds);
      emitGesture(
        'circle',
        isProposing(editor)
          ? `Suggested \u201C${shortenLabel(trimmed)}\u201D`
          : `Replaced with \u201C${shortenLabel(trimmed)}\u201D`
      );
    }
    setCircleTarget(null);
  };

  const commitBold = () => {
    if (!circleTarget) return;

    const previousIds = snapshotSuggestionIds();

    if (applyCircleBold(editor, circleTarget)) {
      focusNewestSuggestion(previousIds);
      emitGesture(
        'circle',
        isProposing(editor)
          ? `Suggested bold: \u201C${shortenLabel(circleTarget.text)}\u201D`
          : `Bolded \u201C${shortenLabel(circleTarget.text)}\u201D`
      );
    }
    setCircleTarget(null);
  };

  const commitDelete = () => {
    if (!circleTarget) return;

    const previousIds = snapshotSuggestionIds();

    if (applyCircleDelete(editor, circleTarget)) {
      focusNewestSuggestion(previousIds);
      emitGesture(
        'circle',
        isProposing(editor)
          ? `Suggested cut: \u201C${shortenLabel(circleTarget.text)}\u201D`
          : `Deleted \u201C${shortenLabel(circleTarget.text)}\u201D`
      );
    }
    setCircleTarget(null);
  };

  const suggestions = React.useMemo(
    () => (circleTarget ? suggestInlineEdits(circleTarget.text) : []),
    [circleTarget]
  );

  const containerWidth = scrollElement?.clientWidth ?? 600;
  const containerHeight = scrollElement?.clientHeight ?? 500;
  const popoverWidth = Math.min(
    POPOVER_WIDTH,
    Math.max(240, containerWidth - POPOVER_GUTTER * 2)
  );
  const popoverLeft = circleTarget
    ? Math.max(
        POPOVER_GUTTER,
        Math.min(
          circleTarget.rect.left +
            circleTarget.rect.width / 2 -
            popoverWidth / 2,
          containerWidth - popoverWidth - POPOVER_GUTTER
        )
      )
    : POPOVER_GUTTER;
  const showAbove =
    circleTarget !== null &&
    circleTarget.rect.top + circleTarget.rect.height + 170 >
      (scrollElement?.scrollTop ?? 0) + containerHeight &&
    circleTarget.rect.top > 180;
  const popoverTop = circleTarget
    ? showAbove
      ? Math.max(POPOVER_GUTTER, circleTarget.rect.top - 154)
      : circleTarget.rect.top + circleTarget.rect.height + 10
    : 0;

  return (
    <>
      {ghosts.length > 0 && (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[55] size-full overflow-visible"
          data-slot="ink-gesture-ghost"
        >
          {ghosts.map((ghost) => (
            <path
              className="animate-out opacity-80 fade-out-0 fill-mode-forwards"
              d={ghost.d}
              fill="none"
              key={ghost.id}
              stroke={ghost.color}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={ghost.strokeWidth}
              style={{
                animationDelay: `${STROKE_GHOST_FADE_DELAY_MS}ms`,
                animationDuration: `${STROKE_GHOST_DURATION_MS - STROKE_GHOST_FADE_DELAY_MS}ms`,
              }}
            />
          ))}
        </svg>
      )}

      {circleTarget && (
        <>
          <div
            aria-hidden
            className="pointer-events-none absolute z-[55] rounded-sm bg-violet-500/10"
            data-slot="ink-gesture-target"
            style={{
              height: circleTarget.rect.height + 2,
              left: circleTarget.rect.left - 2,
              top: circleTarget.rect.top - 1,
              width: circleTarget.rect.width + 4,
            }}
          />

          {circleTarget.strokePath && (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 z-[56] size-full overflow-visible"
              data-slot="ink-gesture-circle-stroke"
            >
              <path
                d={circleTarget.strokePath}
                fill="none"
                stroke={GESTURE_COLORS.circle}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity={0.85}
                strokeWidth={circleTarget.strokeWidth}
              />
            </svg>
          )}

          <div
            className="pointer-events-auto absolute z-[60] rounded-xl border bg-popover/98 p-2.5 text-popover-foreground shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:ring-white/10"
            data-ink-ui=""
            data-slot="ink-gesture-popover"
            ref={popoverRef}
            style={{
              left: popoverLeft,
              top: popoverTop,
              width: popoverWidth,
            }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <PencilLineIcon className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
                <span className="truncate">
                  Edit &ldquo;{shortenLabel(circleTarget.text, 22)}&rdquo;
                </span>
              </div>
              <Button
                aria-label="Close inline edit"
                className="size-6 shrink-0"
                onClick={handleDismissCircle}
                size="icon-sm"
                variant="ghost"
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>

            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                commitReplacement(
                  draftText,
                  'Edited circled span with ink gesture'
                );
              }}
            >
              <Input
                aria-label="Replacement text"
                className="h-8 text-xs"
                onChange={(event) => setDraftText(event.target.value)}
                placeholder="Replace circled text..."
                ref={inputRef}
                value={draftText}
              />
              <Button
                aria-label="Apply edit"
                className="h-8 shrink-0 px-2.5 text-xs"
                disabled={
                  !draftText.trim() || draftText.trim() === circleTarget.text
                }
                size="sm"
                type="submit"
              >
                <CheckIcon className="me-1 size-3.5" />
                Apply
              </Button>
            </form>

            {suggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {suggestions.map((item) => (
                  <button
                    className={cn(
                      'inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/50 px-2 py-1 text-left text-xs transition-colors hover:border-violet-500/50 hover:bg-violet-500/10'
                    )}
                    key={item.label}
                    onClick={() =>
                      commitReplacement(
                        item.replacement,
                        `${item.label} circled span with ink gesture`
                      )
                    }
                    title={item.description}
                    type="button"
                  >
                    <span className="shrink-0 font-medium text-violet-700 dark:text-violet-300">
                      {item.label}:
                    </span>
                    <span className="truncate text-foreground">
                      {item.replacement}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="mt-2 flex items-center justify-between border-t pt-1.5">
              <div className="flex items-center gap-1">
                <Button
                  className="h-7 px-2 text-xs"
                  onClick={commitBold}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <BoldIcon className="me-1 size-3.5" />
                  Bold
                </Button>
                <Button
                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                  onClick={commitDelete}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon className="me-1 size-3.5" />
                  Delete
                </Button>
              </div>
              <span className="text-xs text-muted-foreground">
                Tracked edit
              </span>
            </div>
          </div>
        </>
      )}
    </>
  );
}
