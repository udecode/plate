'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  EraserIcon,
  Loader2Icon,
  MinusIcon,
  MousePointer2Icon,
  PlusIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { BaseInkPlugin, type InkTool } from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  type Editor as PlateEditor,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  toReactPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorReadOnly,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
  acceptAllSteerChanges,
  applyScopedInkSteer,
  BaseInkSteerCardPlugin,
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  countPendingSteer,
  createInitialInkSteerPlanValue,
  decideCardSteer,
  INK_STEER_CARD_ID,
  type InkSteerByokConfig,
  type InkSteerCardData,
  inkSteerMonthlyRate,
  type InkSteerTarget,
  type InkSteerTurn,
  rejectAllSteerChanges,
  requestByokInkSteer,
  updateInkSteerCard,
} from '@/previews/ink-steer-chat/ink-steer-chat-engine';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const STEER_BRUSH = { color: '#dc2626', opacity: 1, size: 3 };

const STEER_PEN: InkTool = { brush: STEER_BRUSH, type: 'draw' };

const STEER_ERASER: InkTool = { size: 18, type: 'erase' };

const CUT_BLOCK_ID = 'plan-s2-body';

const GESTURE_TONE: Readonly<Record<InkSteerTarget['gesture'], string>> = {
  circle:
    'border-violet-300/70 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300',
  mark: 'border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
  scratch:
    'border-rose-300/70 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
};

const CTA_TONE: Readonly<Record<InkSteerCardData['ctaStyle'], string>> = {
  'blue-pill':
    'rounded-full bg-blue-600 px-3.5 text-white shadow-sm shadow-blue-600/25',
  'emerald-pill':
    'rounded-full bg-emerald-600 px-3.5 text-white shadow-sm shadow-emerald-600/25',
  'muted-rect':
    'rounded-md border bg-muted px-3 text-muted-foreground dark:border-white/15 dark:bg-white/10 dark:text-foreground/85',
};

// Strokes of the same pen used to annotate the response; diffs read as an
// editor's redline rather than per-author suggestion tints.
const REDLINE = cn(
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!'
);

const nextFrame = () => new Promise(requestAnimationFrame);

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

const targetsKey = (targets: readonly InkSteerTarget[]) =>
  targets
    .map((target) => `${target.label}:${target.markIds.join(',')}`)
    .join('|');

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
          'relative rounded-xl border border-border/80 bg-background p-3.5 shadow-xs transition-[border-color,box-shadow] select-none sm:p-4 dark:bg-muted/30',
          pending &&
            'border-emerald-400/70 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-emerald-500)_12%,transparent)] dark:border-emerald-500/40'
        )}
        data-ink-box=""
        data-slot="ink-steer-card"
        data-state={pending ? 'pending' : card.variant}
      >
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
              {pending && intervalLabel(pending) !== intervalLabel(card) ? (
                <span className="inline-flex shrink-0 flex-wrap items-center gap-1 text-[11px] font-medium">
                  <span className="shrink-0 rounded-full border px-1.5 py-px whitespace-nowrap text-muted-foreground line-through decoration-rose-500/80">
                    {intervalLabel(card)}
                  </span>
                  <span className="shrink-0 rounded-full bg-emerald-600 px-1.5 py-px whitespace-nowrap text-white">
                    {intervalLabel(pending)}
                  </span>
                </span>
              ) : (
                <span
                  className={cn(
                    'shrink-0 rounded-full border px-1.5 py-px text-[11px] font-medium whitespace-nowrap text-muted-foreground',
                    shown.variant === 'steered' &&
                      'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  {intervalLabel(shown)}
                </span>
              )}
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
                className="h-6 gap-1 rounded-full bg-emerald-600 px-2 text-[11px] text-white hover:bg-emerald-600/90"
                data-slot="ink-steer-card-accept"
                size="xs"
                type="button"
                onClick={() => decideCardSteer(editor, 'accept')}
              >
                <CheckIcon className="size-3" />
                Accept
              </Button>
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
                  {interval === 'annual' ? 'Annual −20%' : 'Monthly'}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-baseline gap-1.5">
            {pending && rate !== card.monthlyPrice && (
              <span className="text-sm text-muted-foreground tabular-nums line-through decoration-rose-500/80">
                ${inkSteerMonthlyRate(card)}
              </span>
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

          {live ? (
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

        <div className="mt-3 flex items-center gap-2 border-t pt-3">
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
          {live && card.interval === 'annual' && (
            <span className="ms-auto text-[11px] text-muted-foreground tabular-nums">
              Billed ${(rate * card.seats * 12).toLocaleString('en-US')}/yr
            </span>
          )}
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

type InkSteerByokState = InkSteerByokConfig & Readonly<{ enabled: boolean }>;

const DEFAULT_BYOK: InkSteerByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

const InkSteerByokContext = React.createContext<
  Readonly<{
    byok: InkSteerByokState;
    setByok: React.Dispatch<React.SetStateAction<InkSteerByokState>>;
  }>
>({ byok: DEFAULT_BYOK, setByok: () => {} });

/**
 * Sparkles button and popover for an optional OpenAI-compatible endpoint. Off
 * by default: offline rewrites answer the steer, and a model reply passes the
 * same validator.
 */
export function InkSteerByokPopover() {
  const { byok, setByok } = React.useContext(InkSteerByokContext);
  const id = React.useId();
  const set = (patch: Partial<InkSteerByokState>) =>
    setByok((current) => ({ ...current, ...patch }));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="Model settings"
          className={cn(
            'relative size-7 rounded-full text-muted-foreground extend-touch-target',
            byok.enabled && 'text-violet-700 dark:text-violet-300'
          )}
          data-slot="ink-steer-byok-trigger"
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <PlateAiIcon className="size-3.5" />
          {byok.enabled && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-violet-500" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Bring your own model</p>
            <p className="text-xs text-muted-foreground">
              Off: offline rewrites answer your ink. Replies pass the same
              validator either way.
            </p>
          </div>
          <Switch
            aria-label="Use your model"
            checked={byok.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor={`${id}-endpoint`}>
            Endpoint
          </Label>
          <Input
            className="h-8 text-xs"
            id={`${id}-endpoint`}
            value={byok.endpoint}
            onChange={(event) => set({ endpoint: event.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-model`}>
              Model
            </Label>
            <Input
              className="h-8 text-xs"
              id={`${id}-model`}
              value={byok.model}
              onChange={(event) => set({ model: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-key`}>
              API key
            </Label>
            <Input
              autoComplete="off"
              className="h-8 text-xs"
              id={`${id}-key`}
              placeholder="sk-…"
              type="password"
              value={byok.apiKey}
              onChange={(event) => set({ apiKey: event.target.value })}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The key stays in this tab and is sent only to your endpoint.
        </p>
      </PopoverContent>
    </Popover>
  );
}

const PEN_POINTER = {
  bubbles: true,
  buttons: 1,
  isPrimary: true,
  pointerId: 71,
  pointerType: 'pen',
  pressure: 0.6,
} as const;

type InkPoint = readonly [x: number, y: number, pressure: number];

const jitter = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43_758.5453;

  return value - Math.floor(value);
};

// Felt-tip scratch-out in box pixels: an odd number of eased, slightly
// slanted passes, so it ends on the far side and never reads as a loop.
const scratchOutStroke = (width: number, height: number) => {
  const passes = Math.min(3, Math.max(1, Math.round(height / 36))) * 2 + 1;
  const slant = Math.min(7, height * 0.1);
  const points: InkPoint[] = [];
  let from = width * (0.02 + 0.03 * jitter(0));

  for (let pass = 0; pass < passes; pass += 1) {
    const to =
      pass % 2 === 0
        ? width * (0.95 - 0.05 * jitter(pass + 1))
        : width * (0.02 + 0.05 * jitter(pass + 1));

    for (let i = pass === 0 ? 0 : 1; i <= 12; i += 1) {
      const q = i / 12;
      const s = (pass + q) / passes;
      const x = from + (to - from) * ((1 - Math.cos(Math.PI * q)) / 2);

      points.push([
        x,
        height * (0.2 + 0.62 * s) -
          slant * (x / width - 0.5) +
          Math.sin(s * 9 + pass) * height * 0.015,
        0.5 + 0.14 * Math.sin(Math.PI * q),
      ]);
    }

    from = to;
  }

  return points;
};

// Hand loop in box pixels hugging a rounded rect just outside the box, so it
// frames the card without crossing its text, overshooting a little past where
// the pen started. The pen lands inside the card's top padding because a live
// stroke binds to a void block only when it starts on its `data-ink-box`.
const enclosingLoopStroke = (width: number, height: number) => {
  const outset = 7;
  const radius = Math.min(20, height * 0.3) + outset;
  const w = width + outset * 2;
  const h = height + outset * 2;
  const spanX = w - radius * 2;
  const spanY = h - radius * 2;
  const corner = (cx: number, cy: number, from: number) => (t: number) => {
    const angle = from + t / radius;

    return [
      cx + radius * Math.cos(angle),
      cy + radius * Math.sin(angle),
      Math.cos(angle),
      Math.sin(angle),
    ] as const;
  };
  const segments = [
    [spanX, (t: number) => [radius + t, 0, 0, -1] as const],
    [(Math.PI * radius) / 2, corner(w - radius, radius, -Math.PI / 2)],
    [spanY, (t: number) => [w, radius + t, 1, 0] as const],
    [(Math.PI * radius) / 2, corner(w - radius, h - radius, 0)],
    [spanX, (t: number) => [w - radius - t, h, 0, 1] as const],
    [(Math.PI * radius) / 2, corner(radius, h - radius, Math.PI / 2)],
    [spanY, (t: number) => [0, h - radius - t, -1, 0] as const],
    [(Math.PI * radius) / 2, corner(radius, radius, Math.PI)],
  ] as const;
  const perimeter = segments.reduce((sum, [length]) => sum + length, 0);
  const at = (distance: number) => {
    let rest = distance % perimeter;

    for (const [length, point] of segments) {
      if (rest <= length) return point(rest);
      rest -= length;
    }

    return segments[0][1](0);
  };

  const count = Math.max(72, Math.round(perimeter / 8));

  return Array.from({ length: count + 1 }, (_, index): InkPoint => {
    const s = index / count;
    const [x, y, nx, ny] = at(spanX * 0.12 + s * perimeter * 1.08);
    const landing = Math.min(1, s / 0.06);
    const drift =
      4.5 * s * s +
      1.5 * Math.sin(s * Math.PI * 6 + 0.7) -
      (outset + 3) * (1 - landing * (2 - landing));

    return [
      x - outset + nx * drift,
      y - outset + ny * drift,
      0.52 + 0.1 * Math.sin(Math.PI * s),
    ];
  });
};

const shownMarksKey = (editor: PlateEditor) =>
  editor
    .plugin(BaseInkPlugin)
    .read.shownMarks()
    .map((mark) => mark.id)
    .join(',');

/** Seeds the opening markup as layout-relative anchors, outside undo history. */
const seedSteerMarkup = (editor: PlateEditor): boolean => {
  const ink = editor.plugin(InkPlugin);

  if (ink.read.marks().length > 0) return true;

  const marks = [
    { blockId: CUT_BLOCK_ID, stroke: scratchOutStroke },
    { blockId: INK_STEER_CARD_ID, stroke: enclosingLoopStroke },
  ].map(({ blockId, stroke }) => ({
    blockId,
    layout: ink.api.measureAnchor({ blockId, kind: 'block' }),
    stroke,
  }));

  if (
    marks.some(
      ({ layout }) => !layout || layout.box.width < 120 || layout.box.height < 8
    )
  ) {
    return false;
  }

  const now = Date.now();

  for (const [index, { blockId, layout, stroke }] of marks.entries()) {
    if (!layout) continue;

    const { height, width } = layout.box;

    ink.api.addAnchoredMark({
      at: now + index * 40,
      brush: STEER_BRUSH,
      history: 'skip',
      samples: stroke(width, height).map(
        ([x, y, pressure]) => [x / width, y / height, pressure] as const
      ),
      target: { blockId, kind: 'block' },
    });
  }

  return ink.read.marks().length > 0;
};

const playStroke = async (
  layer: Element,
  box: Readonly<{ left: number; top: number }>,
  points: readonly InkPoint[]
) => {
  const perFrame = Math.ceil(points.length / 60);

  for (const [index, [x, y, pressure]] of points.entries()) {
    if (index > 0 && index % perFrame === 0) await nextFrame();
    layer.dispatchEvent(
      new PointerEvent(index === 0 ? 'pointerdown' : 'pointermove', {
        ...PEN_POINTER,
        clientX: box.left + x,
        clientY: box.top + y,
        pressure,
      })
    );
  }
  layer.dispatchEvent(new PointerEvent('pointerup', PEN_POINTER));
  // The brush cursor follows pointer events, so a synthetic stroke would
  // otherwise leave it parked at the last sample.
  layer.dispatchEvent(new PointerEvent('pointerleave', PEN_POINTER));
};

// Scratch out Section 2's body, then loop around the upgrade card.
const playMarkPlan = async (
  editor: PlateEditor,
  surface: HTMLElement | null
) => {
  const layer = surface?.querySelector<HTMLElement>('[data-ink-layer]');
  const card = surface?.querySelector('[data-slot=ink-steer-card]');

  if (!surface || !layer || !card) return;

  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  await wait(280);

  const body = editor
    .plugin(InkPlugin)
    .api.measureAnchor(
      { blockId: CUT_BLOCK_ID, kind: 'block' },
      { container: layer }
    )?.box;

  if (body) {
    const origin = layer.getBoundingClientRect();

    await playStroke(
      layer,
      { left: origin.left + body.left, top: origin.top + body.top },
      scratchOutStroke(body.width, body.height)
    );
    await wait(140);
  }

  const box = card.getBoundingClientRect();

  await playStroke(layer, box, enclosingLoopStroke(box.width, box.height));
};

function InkPreviewThumb({ preview }: { preview: InkSteerTurn['preview'] }) {
  if (!preview) return null;

  return (
    <svg
      aria-hidden
      className="h-12 w-auto max-w-44 rounded-md border bg-background p-1 dark:border-white/10 dark:bg-white/5 dark:[&_path]:stroke-red-400"
      data-slot="ink-steer-preview"
      viewBox={preview.viewBox}
    >
      {preview.paths.map((path) => (
        <path
          key={path.id}
          d={path.d}
          fill="none"
          stroke={path.color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.75}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

function TargetChip({
  onClear,
  target,
}: {
  onClear?: () => void;
  target: InkSteerTarget;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full border ps-2 text-[11px] font-medium whitespace-nowrap',
        onClear ? 'pe-0.5' : 'pe-2',
        GESTURE_TONE[target.gesture]
      )}
      data-gesture={target.gesture}
      data-slot="ink-steer-target"
    >
      {target.label}
      {onClear && (
        <button
          aria-label={`Clear ${target.label}`}
          className="extend-touch-target grid size-5 place-items-center rounded-full opacity-70 hover:bg-current/10 hover:opacity-100"
          type="button"
          onClick={onClear}
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

function SteerTurn({ turn }: { turn: InkSteerTurn }) {
  const [open, setOpen] = React.useState(false);
  const { outcome } = turn;

  return (
    <>
      <Message align="end">
        <MessageContent className="items-end">
          <Bubble align="end" variant="secondary">
            <BubbleContent className="flex flex-col items-end gap-1.5">
              <InkPreviewThumb preview={turn.preview} />
              {turn.targets.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1">
                  {turn.targets.map((target) => (
                    <TargetChip key={target.label} target={target} />
                  ))}
                </div>
              )}
              <span className="text-sm">
                {turn.note || 'Steer marked sections'}
              </span>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
      <Message>
        <MessageContent className="gap-1.5">
          {outcome.editedBlockIds.length > 0 && (
            <Marker data-slot="ink-steer-trace">
              <MarkerIcon>
                <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
              </MarkerIcon>
              <MarkerContent className="flex flex-col items-start gap-1">
                <button
                  aria-expanded={open}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  type="button"
                  onClick={() => setOpen(!open)}
                >
                  Scoped to {outcome.editedBlockIds.length} inked blocks ·{' '}
                  {outcome.untouchedSections} untouched
                  <ChevronRightIcon
                    className={cn(
                      'size-3 transition-transform',
                      open && 'rotate-90'
                    )}
                  />
                </button>
                {open && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {outcome.editedBlockIds.join(' · ')}
                  </span>
                )}
              </MarkerContent>
            </Marker>
          )}
          <Bubble variant="ghost">
            <BubbleContent className="text-sm leading-relaxed">
              {outcome.summary}
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    </>
  );
}

function ReviewDock({
  scoped,
  untouched,
}: {
  scoped: number;
  untouched: number;
}) {
  const editor = useEditor();
  const pending = useEditorSelector((current) => countPendingSteer(current));

  if (pending === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 sm:px-4"
      data-slot="ink-steer-review"
    >
      <span className="text-xs text-muted-foreground tabular-nums">
        <span className="font-medium text-foreground">
          {scoped} scoped {scoped === 1 ? 'edit' : 'edits'}
        </span>{' '}
        · {untouched} untouched
      </span>
      <div className="flex items-center gap-1">
        <Button
          className="h-7 rounded-full px-3 text-xs"
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => {
            rejectAllSteerChanges(editor);
            editor.plugin(InkPlugin).api.setDigitizedMode('hide');
          }}
        >
          Reject all
        </Button>
        <Button
          className="h-7 gap-1 rounded-full px-3 text-xs"
          data-slot="ink-steer-accept-all"
          size="sm"
          type="button"
          onClick={() => {
            acceptAllSteerChanges(editor);
            editor.plugin(InkPlugin).api.setDigitizedMode('hide');
          }}
        >
          <CheckIcon className="size-3.5" />
          Accept all
        </Button>
      </div>
    </div>
  );
}

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { byok } = React.useContext(InkSteerByokContext);
  const { canUndo } = useEditorHistory({ editor });
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const targets = useEditorSelector(
    (current) => classifyInkSteerMarks(current),
    { equalityFn: (a, b) => targetsKey(a) === targetsKey(b) }
  );
  const shownKey = useEditorSelector(shownMarksKey);
  const [seededKey, setSeededKey] = React.useState<string | null>(null);
  const canSteer = !busy && (targets.length > 0 || note.trim() !== '');
  const lastOutcome = turns.at(-1)?.outcome;
  const showHint =
    turns.length === 0 && (seededKey === null || seededKey === shownKey);

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;

    ink.setTool(STEER_PEN);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('dim');
  }, [editor]);

  React.useEffect(() => {
    let attempts = 0;
    let rafId = 0;

    const trySeed = () => {
      if (seedSteerMarkup(editor) || attempts >= 30) {
        setSeededKey(shownMarksKey(editor));

        return;
      }
      attempts += 1;
      rafId = requestAnimationFrame(trySeed);
    };

    rafId = requestAnimationFrame(trySeed);

    return () => cancelAnimationFrame(rafId);
  }, [editor]);

  React.useEffect(() => {
    if (turns.length === 0) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [turns.length]);

  const clearMarks = (markIds: readonly string[]) => {
    if (markIds.length === 0) return;
    editor.update((tx) => {
      tx.plugin(BaseInkPlugin).remove(markIds);
    });
  };

  const markPlan = async () => {
    setPlaying(true);
    clearMarks(
      editor
        .plugin(BaseInkPlugin)
        .read.shownMarks()
        .map((mark) => mark.id)
    );
    editor.plugin(InkPlugin).api.setTool(STEER_PEN);
    await nextFrame();
    await playMarkPlan(editor, surfaceRef.current);
    setPlaying(false);
  };

  const steer = async () => {
    if (!canSteer) return;

    const sent = targets;
    const text = note.trim();
    const ink = editor.plugin(BaseInkPlugin).read;
    const preview = buildInkPreviewSvg(
      [...new Set(sent.flatMap((target) => target.markIds))].flatMap((id) => {
        const mark = ink.mark(id);

        return mark ? [mark] : [];
      })
    );

    setBusy(true);
    setFailure(null);
    setNote('');

    let override = null;

    if (byok.enabled && byok.apiKey && sent.length > 0) {
      try {
        override = await requestByokInkSteer(byok, editor, sent, text);
      } catch (error) {
        setFailure(
          `${error instanceof Error ? error.message : 'Model request failed'}. Used offline rewrites instead.`
        );
      }
    } else {
      await wait(420);
    }

    const outcome =
      sent.length > 0
        ? applyScopedInkSteer(editor, sent, text, override)
        : {
            cardChanged: false,
            editedBlockIds: [],
            summary:
              'Circle or scratch out what should change and send it. I only touch what you mark.',
            untouchedSections: 4,
          };

    if (outcome.editedBlockIds.length > 0) {
      editor.plugin(InkPlugin).api.setDigitizedMode('dim');
      editor.plugin(InkPlugin).api.setTool(null);
    }

    setTurns((current) => [
      ...current,
      {
        id: `turn-${current.length + 2}`,
        note: text,
        outcome,
        preview,
        targets: sent,
      },
    ]);
    setBusy(false);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden truncate text-sm font-semibold tracking-tight min-[420px]:inline">
            Ink Steer Chat
          </span>
          <div
            aria-label="Tool"
            className="inline-flex shrink-0 rounded-full border bg-muted/60 p-0.5"
            role="group"
          >
            {[
              {
                icon: <PenNibIcon />,
                label: 'Pen',
                slot: 'ink-steer-pen',
                tool: STEER_PEN,
              },
              {
                icon: <EraserIcon className="size-3.5" />,
                label: 'Eraser',
                slot: 'ink-steer-eraser',
                tool: STEER_ERASER,
              },
              {
                icon: <MousePointer2Icon className="size-3" />,
                label: 'Select',
                slot: undefined,
                tool: null,
              },
            ].map((option) => (
              <button
                key={option.label}
                aria-label={option.label}
                aria-pressed={
                  (tool?.type ?? null) === (option.tool?.type ?? null)
                }
                className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow] hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs min-[420px]:px-2.5 dark:aria-pressed:bg-white/10 pointer-coarse:h-7"
                data-slot={option.slot}
                type="button"
                onClick={() =>
                  editor.plugin(InkPlugin).api.setTool(option.tool)
                }
              >
                {option.icon}
                <span className="hidden min-[420px]:inline">
                  {option.label}
                </span>
              </button>
            ))}
          </div>
          <Button
            aria-label="Undo"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            disabled={!canUndo}
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={() => editor.api.history.undo()}
          >
            <Undo2Icon className="size-3.5" />
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            data-slot="ink-steer-mark-plan"
            disabled={playing || busy}
            size="sm"
            type="button"
            onClick={markPlan}
          >
            <span className="size-1.5 rounded-full bg-red-500" />
            Mark plan
          </Button>
          <InkSteerByokPopover />
          <Button
            aria-label="Reset conversation"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={onReset}
          >
            <RotateCcwIcon className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div
          className="mx-auto flex max-w-2xl flex-col gap-3 px-3 py-3 sm:px-5"
          ref={streamRef}
        >
          <Message align="end">
            <MessageContent className="items-end">
              <Bubble align="end" variant="secondary">
                <BubbleContent className="text-sm">
                  Draft the Q2 self-serve billing launch plan with an inline
                  upgrade card.
                </BubbleContent>
              </Bubble>
            </MessageContent>
          </Message>

          <Message>
            <MessageContent className="w-full gap-1.5">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground text-background">
                  <PlateAiIcon className="size-2.5" />
                </span>
                <span className="shrink-0">Plate AI</span>
                {showHint && (
                  <span
                    className="flex min-w-0 items-center gap-1.5 font-normal text-muted-foreground/80"
                    data-slot="ink-steer-hint"
                  >
                    <span aria-hidden className="shrink-0">
                      ·
                    </span>
                    <span className="truncate">
                      Draw on the plan or tap Steer
                    </span>
                  </span>
                )}
              </span>
              <div
                className="overflow-hidden rounded-2xl border bg-card shadow-xs"
                data-slot="ink-steer-response"
                ref={surfaceRef}
              >
                <EditorContainer className="overflow-visible">
                  <Editor
                    aria-label="AI response"
                    className={cn(
                      'px-4 pt-3.5 pb-2 text-sm leading-relaxed sm:px-5 [&_.editor-paragraph]:mb-1.5 [&_h3]:mt-0 [&_h3]:mb-2.5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight',
                      REDLINE
                    )}
                    variant="none"
                  />
                </EditorContainer>
                <ReviewDock
                  scoped={lastOutcome?.editedBlockIds.length ?? 0}
                  untouched={lastOutcome?.untouchedSections ?? 0}
                />
              </div>
            </MessageContent>
          </Message>

          {turns.map((turn) => (
            <SteerTurn key={turn.id} turn={turn} />
          ))}

          {busy && (
            <Marker data-slot="ink-steer-thinking">
              <MarkerIcon>
                <Loader2Icon className="animate-spin" />
              </MarkerIcon>
              <MarkerContent>
                Reading {targets.length || 'your'} inked{' '}
                {targets.length === 1 ? 'target' : 'targets'}…
              </MarkerContent>
            </Marker>
          )}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-xs sm:px-5"
        onSubmit={(event) => {
          event.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-1.5">
          {failure && (
            <p className="text-xs text-destructive" role="status">
              {failure}
            </p>
          )}
          {targets.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-1.5"
              data-slot="ink-steer-targets"
            >
              {targets.map((target) => (
                <TargetChip
                  key={target.label}
                  target={target}
                  onClear={() => clearMarks(target.markIds)}
                />
              ))}
              <button
                className="ms-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                type="button"
                onClick={() =>
                  clearMarks(targets.flatMap((target) => target.markIds))
                }
              >
                Clear ink
              </button>
            </div>
          )}
          <InputGroup className="h-auto items-end rounded-xl">
            <PromptEditor
              aria-label="Steer note"
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm pointer-coarse:text-base"
              placeholder="Add a steer note, or tap Steer..."
              value={note}
              onChange={setNote}
            />
            <InputGroupAddon
              align="inline-end"
              className="self-end py-1.5 pr-1.5"
            >
              <InputGroupButton
                className="h-7 gap-1 rounded-full px-3"
                data-slot="ink-steer-submit"
                disabled={!canSteer}
                size="sm"
                type="submit"
                variant="default"
              >
                Steer
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

/**
 * AI chat whose response is a live Plate document: draw on it with the red
 * pen, then send. The next turn rewrites only what the ink marked, as tracked
 * word-level diffs plus a pending card proposal.
 */
export function InkSteerChatWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialInkSteerPlanValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...InkSteerChatKit,
    ],
    userId: 'you',
  });
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const byokValue = React.useMemo(() => ({ byok, setByok }), [byok]);

  return (
    <UserDirectoryProvider
      initialUsers={{
        ai: { id: 'ai', name: 'Plate AI' },
        you: { id: 'you', name: 'You' },
      }}
    >
      <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
        <InkSteerByokContext.Provider value={byokValue}>
          <InkSteerChat onReset={onReset} />
        </InkSteerByokContext.Provider>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
