'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CircleIcon,
  MessageSquareIcon,
  MinusIcon,
  PenLineIcon,
  XIcon,
} from 'lucide-react';
import { type Editor, nodesById, toDOMNode } from 'platejs';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  Editor as EditorContent,
  EditorContainer,
} from '@/registry/components/editor/editor';

import {
  type applyScopedInkSteer,
  type InkSteerSectionKey,
  type InkSteerTarget,
  sectionBlockIds,
  SECTIONS,
} from './ink-steer-chat-model';
import type { buildInkPreviewSvg } from './ink-steer-chat-strokes';

const REDLINE =
  "[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:after:inline-block [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:after:w-0 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:after:content-[''] dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!";

export type CanvasMode = 'comment' | 'draw' | 'select';

export const blockElement = (editor: Editor, id: string) => {
  const entry = nodesById(editor, id);

  return entry ? toDOMNode(editor, entry.node) : null;
};

function SectionHighlight({ section }: { section: InkSteerSectionKey }) {
  const editor = useEditor();
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const box = ref.current;
    const surface = box?.parentElement;
    if (!box || !surface) return undefined;

    const observer = new ResizeObserver(() => {
      const [first, last = first] = sectionBlockIds(section).map((id) =>
        blockElement(editor, id)
      );
      if (!first || !last) return;

      const range = document.createRange();
      range.setStartBefore(first);
      range.setEndAfter(last);
      const target = range.getBoundingClientRect();
      const origin = surface.getBoundingClientRect();

      box.style.inset = `${target.top - origin.top - 6}px auto auto ${target.left - origin.left - 6}px`;
      box.style.width = `${target.width + 12}px`;
      box.style.height = `${target.height + 12}px`;
    });

    observer.observe(surface);

    return () => observer.disconnect();
  }, [editor, section]);

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-10 rounded-lg border border-dashed border-emerald-500/70 bg-emerald-500/[0.04]"
      data-slot="ink-steer-section-highlight"
      ref={ref}
    />
  );
}

export function InkSteerResponse({
  commented,
  mode,
  ref,
  onComment,
}: {
  commented: readonly InkSteerSectionKey[];
  mode: CanvasMode;
  ref: React.Ref<HTMLDivElement>;
  onComment: (section: InkSteerSectionKey) => void;
}) {
  const editor = useEditor();
  const [hovered, setHovered] = React.useState<InkSteerSectionKey>();
  const commenting = mode === 'comment';
  const highlighted = new Set(commented);
  if (commenting && hovered) highlighted.add(hovered);

  const sectionAt = ({ target }: React.SyntheticEvent) =>
    commenting && target instanceof Node
      ? SECTIONS.find((section) =>
          sectionBlockIds(section).some((id) =>
            blockElement(editor, id)?.contains(target)
          )
        )
      : undefined;

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-2xl border bg-card shadow-xs [--ink-cursor:none] data-[mode=comment]:cursor-crosshair data-[mode=comment]:select-none data-[mode=comment]:[&_[data-ink-hover-card]]:hidden!',
        REDLINE
      )}
      data-mode={mode}
      data-slot="ink-steer-response"
      ref={ref}
      onClickCapture={(event) => {
        const section = sectionAt(event);

        if (!section) return;
        event.preventDefault();
        event.stopPropagation();
        onComment(section);
      }}
      onPointerLeave={() => setHovered(undefined)}
      onPointerMove={(event) => setHovered(sectionAt(event))}
    >
      {[...highlighted].map((section) => (
        <SectionHighlight key={section} section={section} />
      ))}
      <EditorContainer className="overflow-visible">
        <EditorContent
          aria-label="AI response"
          className="px-4 pt-3.5 pb-2 text-sm leading-relaxed sm:px-5 [&_.editor-paragraph]:mb-1.5 [&_h3]:mt-0 [&_h3]:mb-2.5 [&_h3]:text-base [&_h3]:font-semibold"
          variant="none"
        />
      </EditorContainer>
    </div>
  );
}

export type InkSteerTurn = Readonly<{
  id: string;
  note: string;
  outcome: ReturnType<typeof applyScopedInkSteer>;
  preview: ReturnType<typeof buildInkPreviewSvg>;
  resolution?: 'accepted' | 'rejected';
  targets: readonly InkSteerTarget[];
  undoEntryId?: number;
}>;

const GESTURE_ICONS = {
  circle: CircleIcon,
  comment: MessageSquareIcon,
  mark: PenLineIcon,
  scratch: MinusIcon,
};

export function TargetChip({
  target,
  onClear,
}: {
  target: InkSteerTarget;
  onClear?: () => void;
}) {
  const Icon = GESTURE_ICONS[target.gesture];

  return (
    <span
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border bg-background px-2 text-xs font-medium whitespace-nowrap has-[button]:pe-0.5"
      data-gesture={target.gesture}
      data-slot="ink-steer-target"
    >
      <Icon className="size-3 text-red-600 in-data-[gesture=comment]:text-emerald-600 max-sm:hidden dark:text-red-400 dark:in-data-[gesture=comment]:text-emerald-400" />
      {target.label}
      {onClear && (
        <button
          aria-label={`Clear ${target.label}`}
          className="extend-touch-target grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          type="button"
          onClick={onClear}
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

export function SteerTurn({
  status = 'pending',
  turn: { note, outcome, preview, targets },
}: {
  turn: InkSteerTurn;
  status?: 'accepted' | 'pending' | 'rejected' | 'undone';
}) {
  const edited = outcome.editedBlockIds.length > 0;

  return (
    <>
      <Bubble align="end" variant="secondary">
        <BubbleContent className="flex flex-col items-end gap-1.5">
          {preview && (
            <svg
              aria-hidden
              className="h-11 w-auto max-w-40 rounded-md border bg-background fill-none stroke-[1.75] p-1 [stroke-linecap:round] [stroke-linejoin:round] dark:bg-white/5 [&_path]:[vector-effect:non-scaling-stroke] dark:[&_path]:stroke-red-400"
              data-slot="ink-steer-preview"
              viewBox={preview.viewBox}
            >
              {preview.paths.map(({ color, d, id }) => (
                <path key={id} d={d} stroke={color} />
              ))}
            </svg>
          )}
          <div className="flex flex-wrap justify-end gap-1 empty:hidden">
            {targets.map((target) => (
              <TargetChip key={target.label} target={target} />
            ))}
          </div>
          {note || 'Steer marked sections'}
        </BubbleContent>
      </Bubble>
      <div
        className="group/receipt flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2.5 shadow-2xs data-[state=undone]:opacity-70"
        data-slot={edited ? 'ink-steer-receipt' : undefined}
        data-state={edited ? status : undefined}
      >
        <p className="min-w-0 flex-1 text-sm leading-snug decoration-muted-foreground/60 group-data-[state=undone]/receipt:line-through">
          {outcome.summary}
        </p>
        {edited && status !== 'pending' && (
          <span
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border bg-muted/60 px-2 text-xs font-medium text-muted-foreground capitalize group-data-[state=accepted]/receipt:border-emerald-500/30 group-data-[state=accepted]/receipt:bg-emerald-500/10 group-data-[state=accepted]/receipt:text-emerald-700 dark:group-data-[state=accepted]/receipt:text-emerald-300"
            data-slot="ink-steer-turn-status"
          >
            {status === 'accepted' && <CheckIcon className="size-3" />}
            {status}
          </span>
        )}
      </div>
    </>
  );
}
