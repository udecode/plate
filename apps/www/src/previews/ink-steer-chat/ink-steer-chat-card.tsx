'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  CheckIcon,
  type LucideIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import { provide, slotFacet } from 'platejs';
import { InkContent, InkPlugin } from 'platejs/labs/ink/react';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
} from 'platejs/react';

import { plural } from '../preview-utils';
import {
  BaseInkSteerCardPlugin,
  decideSteer,
  type InkSteerCardData,
  inkSteerMonthlyRate,
  updateInkSteerCard,
} from './ink-steer-chat-model';

const CTA =
  'inline-flex h-8 items-center gap-1 rounded-md px-3 text-xs font-medium';
const CTA_TONE = {
  blue: 'bg-blue-600 text-white shadow-xs',
  'muted-rect': 'border bg-muted text-foreground/80 dark:bg-white/10',
  pending:
    'pointer-events-none border border-emerald-500/30 bg-emerald-500/12 text-emerald-800 no-underline dark:text-emerald-300',
  primary: 'bg-primary text-primary-foreground shadow-xs',
  removed:
    'border border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300',
};

const usd = (amount: number) => `$${amount.toLocaleString('en-US')}`;

function Redline({ after, before }: { after: string; before: string }) {
  if (before === after) return after;

  return (
    <span>
      {before && (
        <del className="text-rose-700 dark:text-rose-300">{before}</del>
      )}
      {before && after ? ' ' : null}
      {after && (
        <ins className="rounded-sm bg-emerald-500/12 px-0.5 text-emerald-700 no-underline dark:text-emerald-300">
          {after}
        </ins>
      )}
    </span>
  );
}

function InkSteerCardElement(
  props: EditorElementProps<typeof BaseInkSteerCardPlugin>
) {
  const editor = useEditor();
  const card: InkSteerCardData = props.element.card;
  const pending: InkSteerCardData | null = props.element.pendingSteer;
  const shown = pending ?? card;
  const [rate, draftRate] = [shown, card].map(inkSteerMonthlyRate);
  const locked = Boolean(pending);
  const update = (patch: Partial<InkSteerCardData>) =>
    updateInkSteerCard(editor, patch);
  const seatButton = (label: string, delta: number, Icon: LucideIcon) => (
    <button
      aria-label={label}
      className="extend-touch-target grid size-6 place-items-center rounded-full text-muted-foreground group-data-[state=draft]/card:hidden hover:text-foreground disabled:opacity-40"
      disabled={locked || card.seats + delta < 1}
      type="button"
      onClick={() => update({ seats: card.seats + delta })}
    >
      <Icon className="size-3" />
    </button>
  );

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="my-4"
    >
      <div
        className="group/card relative overflow-hidden rounded-xl border bg-background p-3.5 shadow-xs select-none data-[state=pending]:border-emerald-400/70 data-[state=pending]:text-emerald-700 data-[state=pending]:ring-3 data-[state=pending]:ring-emerald-500/12 sm:p-4 dark:bg-muted/30 dark:data-[state=pending]:border-emerald-500/40 dark:data-[state=pending]:text-emerald-300"
        data-ink-box=""
        data-slot="ink-steer-card"
        data-state={pending ? 'pending' : card.variant}
      >
        {pending && (
          <div className="-mx-3.5 -mt-3.5 mb-3 flex items-center gap-1 border-b border-emerald-500/20 bg-emerald-500/5 px-3.5 py-1.5 text-xs *:relative *:z-10 sm:-mx-4 sm:-mt-4 sm:px-4">
            <span className="me-auto font-medium">Proposed card update</span>
            <button
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground hover:bg-muted"
              data-slot="ink-steer-card-reject"
              type="button"
              onClick={() => decideSteer(editor, 'reject', 'card')}
            >
              <XIcon className="size-3" /> Reject
            </button>
            <button
              className="inline-flex h-6 items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-600/10 px-2.5 text-xs font-medium text-emerald-800 hover:bg-emerald-600/15 dark:text-emerald-300"
              data-slot="ink-steer-card-accept"
              type="button"
              onClick={() => decideSteer(editor, 'accept', 'card')}
            >
              <CheckIcon className="size-3" /> Accept
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                {shown.planName}
              </span>
              <span className="hidden rounded-full border px-1.5 text-xs text-muted-foreground group-data-[state=draft]/card:block">
                Monthly
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              <Redline after={shown.subtitle} before={card.subtitle} />
            </p>
          </div>
          {shown.variant === 'steered' && (
            <div
              aria-label="Billing interval"
              className="relative z-10 inline-flex rounded-full border bg-muted/60 p-0.5 group-data-[state=pending]/card:border-emerald-500/30"
              role="group"
            >
              {(['monthly', 'annual'] as const).map((interval) => (
                <button
                  key={interval}
                  aria-pressed={shown.interval === interval}
                  className="h-6 rounded-full px-2 text-xs font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs not-aria-pressed:data-current:line-through group-data-[state=pending]/card:not-aria-pressed:data-current:text-rose-700 dark:group-data-[state=pending]/card:not-aria-pressed:data-current:text-rose-300"
                  data-current={card.interval === interval || undefined}
                  disabled={locked}
                  type="button"
                  onClick={() => update({ interval })}
                >
                  {interval === 'annual' ? 'Annual · Save 20%' : 'Monthly'}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-1.5">
            {rate !== draftRate && (
              <del className="text-sm text-rose-700 tabular-nums dark:text-rose-300">
                ${draftRate}
              </del>
            )}
            <span className="text-2xl font-semibold tabular-nums">${rate}</span>
            <span className="text-xs text-muted-foreground">/mo per seat</span>
          </div>
          <div className="relative z-10 flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <div className="inline-flex items-center rounded-full border font-medium text-foreground group-data-[state=draft]/card:border-transparent group-data-[state=pending]/card:border-emerald-500/30 group-data-[state=pending]/card:bg-emerald-500/5">
              {seatButton('Remove seat', -1, MinusIcon)}
              <span className="min-w-14 text-center">
                {plural(shown.seats, 'seat')}
              </span>
              {seatButton('Add seat', 1, PlusIcon)}
            </div>
            <Redline
              after={`${usd(rate * shown.seats)}/mo`}
              before={`${usd(draftRate * card.seats)}/mo`}
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          {shown.ctaLabel !== card.ctaLabel && (
            <del className={cn(CTA, CTA_TONE.removed)}>{card.ctaLabel}</del>
          )}
          {pending ? (
            <ins className={cn(CTA, CTA_TONE.pending)}>
              {shown.ctaLabel}
              <ArrowRightIcon className="size-3.5" />
            </ins>
          ) : (
            <span className={cn(CTA, CTA_TONE[shown.ctaStyle])}>
              {shown.ctaLabel}
              <ArrowRightIcon className="size-3.5 group-data-[state=draft]/card:hidden" />
            </span>
          )}
          {(shown.interval === 'annual' || card.interval === 'annual') && (
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              <Redline
                after={
                  shown.interval === 'annual'
                    ? `Billed ${usd(rate * shown.seats * 12)}/yr`
                    : ''
                }
                before={
                  card.interval === 'annual'
                    ? `Billed ${usd(draftRate * card.seats * 12)}/yr`
                    : ''
                }
              />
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
    component: InkContent,
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  BaseInkSteerCardPlugin,
  nodeView({
    component: InkSteerCardElement,
    hydrate: 'eager',
    type: BaseInkSteerCardPlugin.key,
  }),
];
