'use client';

import { BookOpenIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import type { ElementNode } from 'platejs';
import { type InkBox, inkRemove } from 'platejs/labs/ink';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { observeResize } from '@/registry/lib/resize-observer';

import * as M from './spaceink-model';
import { Btn, MINI_ICON, SpaceInkContext } from './spaceink-ui';

// Narrowest margin that still holds a card; below it, cards go inline.
const CARD_LANE = 248;
const BADGE =
  'inline-flex items-center gap-1 rounded-full bg-emerald-600/12 px-2 py-0.5 text-emerald-800 dark:text-emerald-200';
const NOTE_CLASS = {
  'allocated-row':
    'mt-2 mb-6 flex items-center gap-2 rounded-xl border bg-[#F5F1E8]/85 px-3 py-2 text-[19px] before:size-1.5 before:shrink-0 before:rounded-full before:bg-current dark:bg-zinc-800/60',
  'bare-margin': 'px-1 py-0.5 text-[19px] data-short:text-[22px]',
  'crossing-pill':
    'rounded-xl border bg-card px-2 py-1 text-[17px] shadow-sm data-short:absolute data-short:-top-2 data-short:right-0 data-short:z-20 data-short:rounded-full data-short:py-0.5',
} as const;

function MarginNoteLabel({ note }: { note: M.MarginNote }) {
  const { marginPx } = React.useContext(SpaceInkContext);
  const { color, id, shortLabel, text } = note;
  const stage = M.computeMarginStage(note, marginPx);
  const hugs = shortLabel || stage === 'allocated-row';
  return (
    <div
      className={`pointer-events-auto leading-tight font-medium select-none ${NOTE_CLASS[stage]}`}
      contentEditable={false}
      data-ink-ui=""
      data-margin-note-id={id}
      data-margin-stage={stage}
      data-short={shortLabel || undefined}
      style={{
        color,
        fontFamily: M.HANDWRITING_FONT,
        width: hugs ? undefined : Math.min(marginPx - 22, 224),
      }}
    >
      {text}
    </div>
  );
}

function ProgramCard({ card }: { card: M.SpaceInkProgramCard }) {
  const editor = useEditor();
  const { marginPx } = React.useContext(SpaceInkContext);
  const inMargin = marginPx >= CARD_LANE;
  const isCite = card.kind === 'citation';
  const Icon = isCite ? BookOpenIcon : ShieldCheckIcon;
  return (
    <div
      className="group/card pointer-events-auto relative z-[55] scroll-mb-28 rounded-xl border border-emerald-700/20 bg-emerald-50/85 p-2.5 font-sans text-xs leading-snug shadow-sm select-none data-[program-kind=claim]:border-orange-700/20 data-[program-kind=claim]:bg-[#FCF9F4]/95 data-[program-placement=inline]:mt-2 data-[program-placement=inline]:mb-6 data-[program-placement=inline]:px-3.5 dark:bg-emerald-950/35 dark:data-[program-kind=claim]:bg-zinc-900/95"
      contentEditable={false}
      data-ink-ui=""
      data-program-key={M.programCardKey(card)}
      data-program-kind={card.kind}
      data-program-placement={inMargin ? 'margin' : 'inline'}
      data-slot={isCite ? 'spaceink-source-card' : 'spaceink-factcheck-card'}
      style={{ width: inMargin ? Math.min(264, marginPx - 24) : undefined }}
    >
      <div className="flex items-start gap-1.5 font-semibold text-emerald-900 group-data-[program-kind=claim]/card:text-orange-800 group-data-[program-kind=claim]/card:uppercase dark:text-emerald-200 dark:group-data-[program-kind=claim]/card:text-orange-300">
        <Icon className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">
          {isCite ? card.title : 'Fact check'}
        </span>
        <Btn
          aria-label="Dismiss card"
          className={`${MINI_ICON} relative text-foreground after:absolute after:-inset-2`}
          onClick={() => inkRemove(editor, card.markIds)}
        >
          <XIcon />
        </Btn>
      </div>
      {isCite ? (
        <>
          <p className="mt-0.5 font-medium text-emerald-900/85 dark:text-emerald-300/85">
            {card.authors}
          </p>
          <p className="mt-1 text-foreground/85">{card.summary}</p>
        </>
      ) : (
        <>
          <span className={`${BADGE} mt-1 font-semibold`}>{card.verdict}</span>
          <div className="mt-1.5 grid gap-1 group-data-[program-placement=inline]/card:sm:grid-cols-2 [&_strong]:text-(--quiet)">
            <p>
              <strong>Holds up:</strong> {card.holdsUp}
            </p>
            <p>
              <strong>Qualify:</strong> {card.qualify}
            </p>
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 border-t pt-1.5">
            <span className="text-(--quiet)">Source</span>
            <Btn
              className={`${BADGE} font-medium before:size-1.5 before:rounded-full before:bg-emerald-600 hover:bg-emerald-600/20`}
              data-cite-source={card.sourceId}
              onClick={() => M.highlightProgramTarget(editor, card.sourceId)}
            >
              {card.sourceLabel}
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}

/** Tappable outlines over the prose the armed highlighter knows about. */
export function ProgramTargets({ kind }: { kind: M.ProgramKind }) {
  const editor = useEditor();
  const { cards } = React.useContext(SpaceInkContext);
  const targets = M.PROGRAM_CARDS.filter(
    (t) => t.kind === kind && !cards.some((c) => c.id === t.id)
  );
  const hostRef = React.useRef<HTMLDivElement>(null);
  const [outlines, setOutlines] = React.useState<Array<readonly InkBox[]>>([]);
  React.useEffect(() => {
    const measure = () =>
      setOutlines(targets.map((card) => M.outlineText(editor, card)));
    return observeResize(hostRef.current?.parentElement, measure);
  }, [editor, targets]);
  if (targets.length === 0) return null;
  return (
    <div data-ink-ui="" data-slot="spaceink-targets" ref={hostRef}>
      {targets.map((card, n) =>
        outlines[n]?.map((box, i) => (
          <Btn
            aria-hidden={i > 0 || undefined}
            aria-label={`Highlight ${card.text}`}
            className="absolute z-[52] -m-0.5 box-content cursor-pointer touch-none rounded-sm border border-dashed border-current/55 bg-current/8 p-px hover:bg-current/20"
            data-program-target={card.id}
            key={`${card.id}:${box.left}:${box.top}`}
            onClick={(e) => {
              if (e.detail === 0) M.highlightProgramTarget(editor, card.id);
            }}
            onPointerDown={(e) =>
              e.currentTarget.setPointerCapture(e.pointerId)
            }
            onPointerUp={(e) => {
              if (e.button === 0) M.highlightProgramTarget(editor, card.id);
            }}
            style={{ ...box, color: M.PROGRAM_HIGHLIGHTERS[kind].color }}
            tabIndex={i > 0 ? -1 : 0}
          />
        ))
      )}
    </div>
  );
}

export function SpaceInkBlockSlot({
  children,
  element: { id },
}: {
  children?: React.ReactNode;
  element: ElementNode;
}) {
  const { cards, clean, marginPx } = React.useContext(SpaceInkContext);
  const notes = M.INITIAL_MARGIN_NOTES.filter((n) => n.anchorBlockId === id);
  const blockCards = cards.filter((card) => card.blockId === id);
  if (notes.length + blockCards.length === 0) return <>{children}</>;
  const annotations = [
    ...notes.map((note) => ({
      lane: note.shortLabel ? note.minMarginWidth : M.PILL_LANE,
      view: <MarginNoteLabel key={note.id} note={note} />,
    })),
    ...blockCards.map((card) => ({
      lane: CARD_LANE,
      view: <ProgramCard card={card} key={M.programCardKey(card)} />,
    })),
  ];
  const margin = annotations.filter((a) => marginPx >= a.lane);
  return (
    <div
      className="relative has-[>[data-margin-stage=crossing-pill]]:pt-6"
      data-spaceink-block={id}
    >
      {children}
      {!clean &&
        annotations.filter((a) => marginPx < a.lane).map((a) => a.view)}
      {!clean && margin.length > 0 && (
        <div
          className="pointer-events-none absolute top-0.5 left-[calc(100%+26px)] z-[55] flex flex-col items-start gap-2.5"
          contentEditable={false}
          data-slot="spaceink-margin-stack"
        >
          {margin.map((a) => a.view)}
        </div>
      )}
    </div>
  );
}

const firstLineBottom = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getClientRects()[0]?.bottom ?? 0;
};

/** Sits each margin stack on its paragraph's first line, clear of the stack above it. */
export const alignMarginStacks = (
  stacks: Iterable<HTMLElement>,
  nudge: number
) => {
  let floor = -Infinity;
  for (const stack of stacks) {
    const text = stack.parentElement?.querySelector(
      '[data-editor-node="text"]'
    );
    const lead = stack.firstElementChild;
    if (!text || !lead) continue;
    const blockTop = stack.getBoundingClientRect().top - stack.offsetTop;
    const drop = firstLineBottom(text) - firstLineBottom(lead) + nudge;
    const top = Math.round(Math.max(stack.offsetTop + drop, floor - blockTop));
    stack.style.top = `${top}px`;
    floor = blockTop + top + stack.offsetHeight + 12;
  }
};
