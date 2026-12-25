'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  CheckIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import { nodeText, nodesById, provide, slotFacet } from 'platejs';
import { type InkTool, inkMarks, inkShownMarks } from 'platejs/ink';
import {
  InkContent,
  InkPlugin,
  inkAddAnchoredMark,
  inkMeasureAnchor,
} from 'platejs/ink/react';
import {
  EditorElement,
  type EditorElementProps,
  type Editor as PlateEditor,
  useEditor,
  useEditorReadOnly,
  nodeView,
} from 'platejs/react';
import type * as React from 'react';

import {
  BaseInkSteerCardPlugin,
  decideCardSteer,
  INK_STEER_CARD_ID,
  type InkSteerCardData,
  inkSteerMonthlyRate,
  updateInkSteerCard,
} from './ink-steer-chat-engine';

export const STEER_BRUSH = { color: '#dc2626', opacity: 1, size: 3 };
export const STEER_PEN: InkTool = { brush: STEER_BRUSH, type: 'draw' };
export const STEER_ERASER: InkTool = { size: 18, type: 'erase' };

const CUT_ID = 'plan-s2-body';
const STEP_BTN =
  'extend-touch-target grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40';
const CARD_BTN = 'inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs';
const CTA_CLS = 'inline-flex h-8 items-center gap-1 text-xs font-medium';
const CTA_TONE: Readonly<Record<InkSteerCardData['ctaStyle'], string>> = {
  'blue-pill': 'rounded-full bg-blue-600 px-3.5 text-white shadow-sm',
  'emerald-pill': 'rounded-full bg-emerald-700 px-3.5 text-white shadow-sm',
  'muted-rect':
    'rounded-md border bg-muted px-3 text-foreground/80 dark:bg-white/10',
};
const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

type Sample = readonly [number, number, number];

const strikeSamples = (w: number, h: number, idx: number): Sample[] => {
  const n = Math.max(18, Math.round(w / 14));
  const tilt = (idx % 2 === 0 ? -1 : 1) * Math.min(1.4, h * 0.06);

  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const p = idx % 2 === 1 ? 1 - t : t;
    const y =
      h * 0.57 +
      tilt * (p - 0.5) -
      Math.min(1.2, h * 0.05) * 0.65 * Math.sin(Math.PI * p) +
      Math.sin(p * Math.PI * 3 + idx * 1.7) * 0.45;

    return [0.005 + 0.99 * p, y / h, 0.5 + 0.14 * Math.sin(Math.PI * t)];
  });
};

const loopSamples = (w: number, h: number): Sample[] =>
  Array.from({ length: 73 }, (_, i) => {
    const s = i / 72;
    const a = -Math.PI * 0.62 + s * Math.PI * 2.06;
    const [px, py] = [
      Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.2 * (w / 2 + 9),
      Math.sign(Math.sin(a)) * Math.abs(Math.sin(a)) ** 0.2 * (h / 2 + 9),
    ];
    const d = Math.max(1, Math.hypot(px, py));
    const wob = 1.6 * s * s + Math.sin(s * Math.PI * 6 + 0.7);

    return [
      (w / 2 + px + (px / d) * wob) / w,
      (h / 2 + py + (py / d) * wob) / h,
      0.52 + 0.1 * Math.sin(Math.PI * s),
    ];
  });

export const markIdsOf = (editor: PlateEditor, all = false) =>
  (all ? inkMarks(editor) : inkShownMarks(editor)).map((m) => m.id);

export const seedSteerMarkup = (
  editor: PlateEditor,
  options?: Readonly<{ force?: boolean; history?: 'push' | 'skip' }>
) => {
  if (!options?.force && inkMarks(editor).length > 0) return true;
  const cut = inkMeasureAnchor(editor, { blockId: CUT_ID, kind: 'block' });
  const card = inkMeasureAnchor(editor, {
    blockId: INK_STEER_CARD_ID,
    kind: 'block',
  });

  if (!cut || !card || cut.box.width < 120 || card.box.width < 120) {
    return false;
  }
  const [history, now] = [options?.history ?? 'skip', Date.now()];
  const text = nodeText(nodesById(editor, CUT_ID)?.node ?? { text: '' });
  const lines = (cut.lineBoxes ?? []).flatMap((line) => {
    const raw = text.slice(line.startOffset ?? 0, line.endOffset ?? 0);
    const start =
      (line.startOffset ?? 0) + (raw.length - raw.trimStart().length);
    const end = (line.endOffset ?? 0) - (raw.length - raw.trimEnd().length);
    const target =
      end > start
        ? ({ blockId: CUT_ID, end, kind: 'range', start } as const)
        : null;
    const box = target ? inkMeasureAnchor(editor, target)?.box : null;

    return target && box && box.width >= 8 && box.height >= 4
      ? [{ box, target }]
      : [];
  });
  const nextHist = (idx: number) =>
    history === 'push' && idx > 0 ? 'merge' : history;

  for (const [idx, { box, target }] of lines.entries()) {
    inkAddAnchoredMark(editor, {
      at: now + idx * 25,
      brush: STEER_BRUSH,
      history: nextHist(idx),
      samples: strikeSamples(box.width, box.height, idx),
      target,
    });
  }
  inkAddAnchoredMark(editor, {
    at: now + (lines.length + 1) * 40,
    brush: STEER_BRUSH,
    history: nextHist(lines.length),
    samples: loopSamples(card.box.width, card.box.height),
    target: { blockId: INK_STEER_CARD_ID, kind: 'block' },
  });

  return inkMarks(editor).length > 0;
};

const Redline = ({ after, before }: { after: string; before: string }) =>
  before === after ? (
    after
  ) : (
    <>
      <del className="text-rose-700 dark:text-rose-300">{before}</del>{' '}
      <ins className="rounded-sm bg-emerald-500/12 px-0.5 text-emerald-700 no-underline dark:text-emerald-300">
        {after}
      </ins>
    </>
  );

const InkSteerCardPlugin = BaseInkSteerCardPlugin;

export function InkSteerCardElement(
  props: EditorElementProps<typeof InkSteerCardPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { card, pendingSteer } = props.element as unknown as {
    card: InkSteerCardData;
    pendingSteer?: InkSteerCardData | null;
  };
  const pending = pendingSteer ?? null;
  const isPending = Boolean(pending);
  const shown = pending ?? card;
  const [rate, prevRate] = [
    inkSteerMonthlyRate(shown),
    inkSteerMonthlyRate(card),
  ];
  const interactive = isPending || (card.variant === 'steered' && !readOnly);
  const stepSeats = (delta: number) =>
    updateInkSteerCard(editor, { seats: card.seats + delta });

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="my-4"
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-xl border bg-background p-3.5 shadow-xs select-none sm:p-4 dark:bg-muted/30',
          pending &&
            'border-emerald-400/70 ring-3 ring-emerald-500/12 dark:border-emerald-500/40'
        )}
        data-ink-box=""
        data-slot="ink-steer-card"
        data-state={pending ? 'pending' : card.variant}
      >
        {pending && (
          <div className="-mx-3.5 -mt-3.5 mb-3 flex items-center justify-between border-b border-emerald-500/20 bg-emerald-500/5 px-3.5 py-1.5 sm:-mx-4 sm:-mt-4 sm:px-4">
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
              Proposed card update
            </span>
            <div className="relative z-10 flex gap-1">
              <button
                className={cn(CARD_BTN, 'text-muted-foreground hover:bg-muted')}
                data-slot="ink-steer-card-reject"
                type="button"
                onClick={() => decideCardSteer(editor, 'reject')}
              >
                <XIcon className="size-3" /> Reject
              </button>
              <button
                className={cn(
                  CARD_BTN,
                  'border border-emerald-500/40 bg-background font-medium text-emerald-700 dark:text-emerald-300'
                )}
                data-slot="ink-steer-card-accept"
                type="button"
                onClick={() => decideCardSteer(editor, 'accept')}
              >
                <CheckIcon className="size-3" /> Accept
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">
                <Redline after={shown.planName} before={card.planName} />
              </span>
              {!interactive && (
                <span className="rounded-full border px-1.5 text-xs text-muted-foreground">
                  {shown.badge}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              <Redline after={shown.subtitle} before={card.subtitle} />
            </p>
          </div>
          {interactive && (
            <div
              aria-label="Billing interval"
              className={cn(
                'relative z-10 inline-flex rounded-full border bg-muted/60 p-0.5',
                pending && 'border-emerald-500/30'
              )}
              role="group"
            >
              {(['monthly', 'annual'] as const).map((interval) => (
                <button
                  key={interval}
                  aria-pressed={shown.interval === interval}
                  className={cn(
                    'h-6 rounded-full px-2 text-xs font-medium',
                    !pending
                      ? 'text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs'
                      : shown.interval === interval
                        ? 'bg-emerald-700 text-white'
                        : card.interval === interval
                          ? 'text-rose-700 line-through dark:text-rose-300'
                          : 'text-muted-foreground'
                  )}
                  disabled={isPending}
                  type="button"
                  onClick={() => updateInkSteerCard(editor, { interval })}
                >
                  {interval === 'annual' ? 'Annual · Save 20%' : 'Monthly'}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-1.5">
            {pending && rate !== prevRate && (
              <del className="text-sm text-rose-700 tabular-nums dark:text-rose-300">
                ${prevRate}
              </del>
            )}
            <span
              className={cn(
                'text-2xl font-semibold tabular-nums',
                pending && 'text-emerald-700 dark:text-emerald-300'
              )}
            >
              ${rate}
            </span>
            <span className="text-xs text-muted-foreground">/mo per seat</span>
          </div>
          {interactive ? (
            <div className="relative z-10 flex items-center gap-2">
              <div
                className={cn(
                  'inline-flex items-center rounded-full border',
                  pending &&
                    'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                )}
              >
                <button
                  aria-label="Remove seat"
                  className={STEP_BTN}
                  disabled={isPending || card.seats <= 1}
                  type="button"
                  onClick={() => stepSeats(-1)}
                >
                  <MinusIcon className="size-3" />
                </button>
                <span className="min-w-14 text-center text-xs font-medium tabular-nums">
                  {shown.seats} seats
                </span>
                <button
                  aria-label="Add seat"
                  className={STEP_BTN}
                  disabled={isPending}
                  type="button"
                  onClick={() => stepSeats(1)}
                >
                  <PlusIcon className="size-3" />
                </button>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                <Redline
                  after={`${usd(rate * shown.seats)}/mo`}
                  before={`${usd(prevRate * card.seats)}/mo`}
                />
              </span>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">
              {shown.seats} seats · {usd(rate * shown.seats)}/mo
            </span>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          {pending && pending.ctaLabel !== card.ctaLabel && (
            <span
              className={cn(
                CTA_CLS,
                'rounded-md border border-rose-500/25 bg-rose-500/10 px-3 text-rose-700 line-through dark:text-rose-300'
              )}
            >
              {card.ctaLabel}
            </span>
          )}
          <span className={cn(CTA_CLS, CTA_TONE[shown.ctaStyle])}>
            {shown.ctaLabel}
            {shown.ctaStyle !== 'muted-rect' && (
              <ArrowRightIcon className="size-3.5" />
            )}
          </span>
          {shown.interval === 'annual' && interactive && (
            <span
              className={cn(
                'ms-auto text-xs tabular-nums',
                pending && card.interval !== 'annual'
                  ? 'rounded-sm bg-emerald-500/12 px-1 text-emerald-700 dark:text-emerald-300'
                  : 'text-muted-foreground'
              )}
            >
              Billed {usd(rate * shown.seats * 12)}/yr
            </span>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export const InkSteerChatKit = [
  InkPlugin,
  provide(slotFacet, {
    component: (p: { children: React.ReactNode }) => (
      <InkContent
        {...p}
        style={{ '--ink-cursor': 'none' } as React.CSSProperties}
      />
    ),
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  InkSteerCardPlugin,
  nodeView({
    component: InkSteerCardElement,
    hydrate: 'eager',
    type: InkSteerCardPlugin.key,
  }),
];
