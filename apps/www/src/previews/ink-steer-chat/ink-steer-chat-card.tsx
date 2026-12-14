'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  CheckIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import type * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  BaseInkSteerCardPlugin,
  decideCardSteer,
  type InkSteerCardData,
  inkSteerMonthlyRate,
  updateInkSteerCard,
} from './ink-steer-chat-engine';

const CTA_TONE: Readonly<Record<InkSteerCardData['ctaStyle'], string>> = {
  'blue-pill':
    'rounded-full bg-blue-600 px-3.5 text-white shadow-sm shadow-blue-600/25',
  'emerald-pill':
    'rounded-full bg-emerald-600 px-3.5 text-white shadow-sm shadow-emerald-600/25',
  'muted-rect':
    'rounded-md border bg-muted px-3 text-muted-foreground dark:border-white/15 dark:bg-white/10 dark:text-foreground/85',
};

const intervalLabel = (card: InkSteerCardData) =>
  card.interval === 'annual'
    ? card.badge === 'Monthly'
      ? 'Annual'
      : `Annual · ${card.badge}`
    : card.badge;

function InkSteerLayerContent(props: { children: React.ReactNode }) {
  return (
    <InkContent
      {...props}
      style={{ '--ink-cursor': 'none' } as React.CSSProperties}
    />
  );
}

function Redline({ after, before }: { after: string; before: string }) {
  if (before === after) return <>{after}</>;

  return (
    <>
      <del className="text-rose-600/80 decoration-rose-500/80 dark:text-rose-400/80">
        {before}
      </del>{' '}
      <ins className="rounded-sm bg-emerald-500/12 px-0.5 text-emerald-700 no-underline dark:text-emerald-300">
        {after}
      </ins>
    </>
  );
}

const InkSteerCardPlugin = toReactPlugin(BaseInkSteerCardPlugin);

/**
 * Upgrade card the AI response embeds. Pen strokes anchor to it through
 * `data-ink-box`; a pending steer renders as an inline redline with its own
 * accept and reject, and the committed card is live.
 */
export function InkSteerCardElement(
  props: EditorElementProps<typeof InkSteerCardPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { card, pendingSteer } = props.element;
  const pending = pendingSteer ?? null;
  const shown = pending ?? card;
  const rate = inkSteerMonthlyRate(shown);
  const live = !pending && card.variant === 'steered' && !readOnly;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="my-4"
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-xl border border-border/80 bg-background p-3.5 shadow-xs transition-[border-color,box-shadow] select-none sm:p-4 dark:bg-muted/30',
          pending &&
            'border-emerald-400/70 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-emerald-500)_12%,transparent)] dark:border-emerald-500/40'
        )}
        data-ink-box=""
        data-slot="ink-steer-card"
        data-state={pending ? 'pending' : card.variant}
      >
        {pending && (
          <div className="-mx-3.5 -mt-3.5 mb-3 flex items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/5 px-3.5 py-1.5 sm:-mx-4 sm:-mt-4 sm:px-4">
            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              Proposed card update
            </span>
            <div className="relative z-10 flex shrink-0 items-center gap-1">
              <Button
                className="h-6 gap-1 rounded-full px-2 text-[11px] text-muted-foreground"
                data-slot="ink-steer-card-reject"
                size="xs"
                type="button"
                variant="ghost"
                onClick={() => decideCardSteer(editor, 'reject')}
              >
                <XIcon className="size-3" />
                Reject
              </Button>
              <Button
                className="h-6 gap-1 rounded-full border-emerald-500/40 bg-background px-2 text-[11px] text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300 dark:hover:bg-emerald-500/10"
                data-slot="ink-steer-card-accept"
                size="xs"
                type="button"
                variant="outline"
                onClick={() => decideCardSteer(editor, 'accept')}
              >
                <CheckIcon className="size-3" />
                Accept
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-semibold tracking-tight">
                {pending ? (
                  <Redline after={pending.planName} before={card.planName} />
                ) : (
                  card.planName
                )}
              </span>
              {!pending && !live ? (
                <span
                  className={cn(
                    'shrink-0 rounded-full border px-1.5 py-px text-[11px] font-medium whitespace-nowrap text-muted-foreground',
                    shown.variant === 'steered' &&
                      'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  {intervalLabel(shown)}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
              {pending ? (
                <Redline after={pending.subtitle} before={card.subtitle} />
              ) : (
                card.subtitle
              )}
            </p>
          </div>

          {pending ? (
            <div
              aria-label="Billing interval"
              className="inline-flex shrink-0 rounded-full border border-emerald-500/30 bg-muted/60 p-0.5"
              role="group"
            >
              {(['monthly', 'annual'] as const).map((interval) => {
                const selected = pending.interval === interval;
                const wasSelected =
                  card.interval === interval && pending.interval !== interval;

                return (
                  <span
                    key={interval}
                    className={cn(
                      'inline-flex h-6 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                      selected
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : wasSelected
                          ? 'text-rose-600/80 line-through decoration-rose-500/80 dark:text-rose-400/80'
                          : 'text-muted-foreground'
                    )}
                  >
                    {interval === 'annual' ? 'Annual · Save 20%' : 'Monthly'}
                  </span>
                );
              })}
            </div>
          ) : live ? (
            <div
              aria-label="Billing interval"
              className="relative z-10 inline-flex shrink-0 rounded-full border bg-muted/60 p-0.5"
              role="group"
            >
              {(['monthly', 'annual'] as const).map((interval) => (
                <button
                  key={interval}
                  aria-pressed={card.interval === interval}
                  className="h-6 rounded-full px-2 text-[11px] font-medium text-muted-foreground transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                  type="button"
                  onClick={() => updateInkSteerCard(editor, { interval })}
                >
                  {interval === 'annual' ? 'Annual · Save 20%' : 'Monthly'}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div
          className={cn(
            'mt-3 flex flex-wrap justify-between gap-3',
            live || pending ? 'items-center' : 'items-baseline'
          )}
        >
          <div className="flex items-baseline gap-1.5">
            {pending && rate !== card.monthlyPrice && (
              <del className="text-sm text-rose-600/80 tabular-nums decoration-rose-500/80 dark:text-rose-400/80">
                ${inkSteerMonthlyRate(card)}
              </del>
            )}
            <span
              className={cn(
                'text-2xl font-semibold tracking-tight tabular-nums',
                pending && 'text-emerald-700 dark:text-emerald-300'
              )}
            >
              ${rate}
            </span>
            <span className="text-xs text-muted-foreground">/mo per seat</span>
          </div>

          {pending ? (
            <div className="flex items-center gap-2">
              <div
                aria-hidden
                className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
              >
                <span className="grid size-6 place-items-center opacity-70">
                  <MinusIcon className="size-3" />
                </span>
                <span className="min-w-14 text-center text-xs font-medium tabular-nums">
                  {pending.seats} seats
                </span>
                <span className="grid size-6 place-items-center opacity-70">
                  <PlusIcon className="size-3" />
                </span>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                {rate * pending.seats !==
                inkSteerMonthlyRate(card) * card.seats ? (
                  <Redline
                    after={`$${(rate * pending.seats).toLocaleString('en-US')}/mo`}
                    before={`$${(inkSteerMonthlyRate(card) * card.seats).toLocaleString('en-US')}/mo`}
                  />
                ) : (
                  `$${(rate * pending.seats).toLocaleString('en-US')}/mo`
                )}
              </span>
            </div>
          ) : live ? (
            <div className="relative z-10 flex items-center gap-2">
              <div className="inline-flex items-center rounded-full border">
                <button
                  aria-label="Remove seat"
                  className="extend-touch-target grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40"
                  disabled={card.seats <= 1}
                  type="button"
                  onClick={() =>
                    updateInkSteerCard(editor, { seats: card.seats - 1 })
                  }
                >
                  <MinusIcon className="size-3" />
                </button>
                <span className="min-w-14 text-center text-xs font-medium tabular-nums">
                  {card.seats} seats
                </span>
                <button
                  aria-label="Add seat"
                  className="extend-touch-target grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground"
                  type="button"
                  onClick={() =>
                    updateInkSteerCard(editor, { seats: card.seats + 1 })
                  }
                >
                  <PlusIcon className="size-3" />
                </button>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                ${(rate * card.seats).toLocaleString('en-US')}/mo
              </span>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">
              {shown.seats} seats · $
              {(rate * shown.seats).toLocaleString('en-US')}/mo
            </span>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          {pending && pending.ctaLabel !== card.ctaLabel && (
            <span
              className={cn(
                'inline-flex h-8 items-center text-xs font-medium line-through decoration-rose-500/80 opacity-60',
                CTA_TONE[card.ctaStyle]
              )}
            >
              {card.ctaLabel}
            </span>
          )}
          <span
            className={cn(
              'inline-flex h-8 items-center gap-1 text-xs font-medium',
              CTA_TONE[shown.ctaStyle]
            )}
          >
            {shown.ctaLabel}
            {shown.ctaStyle !== 'muted-rect' && (
              <ArrowRightIcon className="size-3.5" />
            )}
          </span>
          {pending &&
          pending.interval === 'annual' &&
          card.interval !== 'annual' ? (
            <ins className="ms-auto rounded-sm bg-emerald-500/12 px-1 text-[11px] text-emerald-700 tabular-nums no-underline dark:text-emerald-300">
              Billed ${(rate * pending.seats * 12).toLocaleString('en-US')}/yr
            </ins>
          ) : live && card.interval === 'annual' ? (
            <span className="ms-auto text-[11px] text-muted-foreground tabular-nums">
              Billed ${(rate * card.seats * 12).toLocaleString('en-US')}/yr
            </span>
          ) : null}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

/** Ink layer with a red-pen cursor plus the embedded upgrade card. */
export const InkSteerChatKit = [
  InkPlugin.configure({ slots: { wrapContent: InkSteerLayerContent } }),
  InkSteerCardPlugin.configure({ component: InkSteerCardElement }),
];
