'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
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

const STEER_PEN: InkTool = {
  brush: { color: '#dc2626', opacity: 1, size: 3 },
  type: 'draw',
};

// Felt-tip nib with its hotspot on the tip, white-edged so it reads on dark.
const PEN_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><path d="M2 20l2.2-6.4L15.6 2.2a2 2 0 0 1 2.8 0l1.4 1.4a2 2 0 0 1 0 2.8L8.4 17.8z" fill="#dc2626" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 20l2.2-6.4 4.2 4.2z" fill="#7f1d1d"/></svg>'
)}") 2 20, crosshair`;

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
  'muted-rect': 'rounded-md border bg-muted px-3 text-muted-foreground',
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
      style={{ '--ink-cursor': PEN_CURSOR } as React.CSSProperties}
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
          'relative rounded-xl border bg-background p-3.5 shadow-xs transition-[border-color,box-shadow] select-none sm:p-4',
          pending &&
            'border-emerald-400/70 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-emerald-500)_12%,transparent)] dark:border-emerald-500/40'
        )}
        data-ink-box=""
        data-slot="ink-steer-card"
        data-state={pending ? 'pending' : card.variant}
      >
        <div className="flex items-start justify-between gap-3">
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
                <span className="inline-flex items-center gap-1 text-[11px] font-medium">
                  <span className="rounded-full border px-1.5 py-px text-muted-foreground line-through decoration-rose-500/80">
                    {intervalLabel(card)}
                  </span>
                  <span className="rounded-full bg-emerald-600 px-1.5 py-px text-white">
                    {intervalLabel(pending)}
                  </span>
                </span>
              ) : (
                <span
                  className={cn(
                    'rounded-full border px-1.5 py-px text-[11px] font-medium text-muted-foreground',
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
                  className="grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40"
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
                  className="grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground"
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
            'relative size-7 rounded-full text-muted-foreground',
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

const playStroke = async (
  layer: Element,
  point: (t: number) => readonly [number, number],
  steps = 44
) => {
  for (let i = 0; i <= steps; i += 1) {
    const [clientX, clientY] = point(i / steps);

    if (i > 0) await nextFrame();
    layer.dispatchEvent(
      new PointerEvent(i === 0 ? 'pointerdown' : 'pointermove', {
        ...PEN_POINTER,
        clientX,
        clientY,
      })
    );
  }
  layer.dispatchEvent(new PointerEvent('pointerup', PEN_POINTER));
};

const blockRect = (root: Element, phrase: string) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.includes(phrase)) {
      return (
        node.parentElement
          ?.closest('[data-editor-node=element]')
          ?.getBoundingClientRect() ?? null
      );
    }
  }

  return null;
};

// Scratch out Section 2's body, then loop around the upgrade card.
const playMarkPlan = async (surface: HTMLElement | null) => {
  const layer = surface?.querySelector('[data-ink-layer]');
  const card = surface?.querySelector('[data-slot=ink-steer-card]');

  if (!surface || !layer || !card) return;

  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  await wait(280);

  const body = blockRect(surface, 'Provision redundant');

  if (body) {
    await playStroke(layer, (t) => [
      body.left + 6 + (body.width - 12) * (1 - Math.abs(((t * 5) % 2) - 1)),
      body.top + body.height * 0.22 + t * body.height * 0.56,
    ]);
    await wait(140);
  }

  const box = card.getBoundingClientRect();

  await playStroke(
    layer,
    (t) => {
      const angle = -2.2 + t * 6.5;

      return [
        box.left + box.width / 2 + (box.width / 2 + 6) * Math.cos(angle),
        box.top + box.height / 2 + (box.height / 2 + 7) * Math.sin(angle),
      ];
    },
    56
  );
};

function InkPreviewThumb({ preview }: { preview: InkSteerTurn['preview'] }) {
  if (!preview) return null;

  return (
    <svg
      aria-hidden
      className="h-12 w-auto max-w-44 rounded-md border bg-background p-1"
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
          className="grid size-5 place-items-center rounded-full opacity-70 hover:bg-current/10 hover:opacity-100"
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
  const penOn = tool?.type === 'draw';
  const canSteer = !busy && (targets.length > 0 || note.trim() !== '');
  const lastOutcome = turns.at(-1)?.outcome;

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;

    ink.setTool(STEER_PEN);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('dim');
  }, [editor]);

  React.useEffect(() => {
    if (turns.length === 0) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [turns.length]);

  const clearMarks = (markIds: readonly string[]) => {
    editor.update((tx) => {
      tx.plugin(BaseInkPlugin).remove(markIds);
    });
  };

  const markPlan = async () => {
    setPlaying(true);
    editor.plugin(InkPlugin).api.setTool(STEER_PEN);
    await nextFrame();
    await playMarkPlan(surfaceRef.current);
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
            <button
              aria-pressed={penOn}
              className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              data-slot="ink-steer-pen"
              type="button"
              onClick={() => editor.plugin(InkPlugin).api.setTool(STEER_PEN)}
            >
              <span className="size-2 rounded-full bg-red-600 ring-2 ring-red-600/20" />
              Pen
            </button>
            <button
              aria-pressed={!penOn}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              type="button"
              onClick={() => editor.plugin(InkPlugin).api.setTool(null)}
            >
              <MousePointer2Icon className="size-3" />
              Select
            </button>
          </div>
          <Button
            aria-label="Undo"
            className="size-7 rounded-full text-muted-foreground"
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
            className="size-7 rounded-full text-muted-foreground"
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
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span className="grid size-4 place-items-center rounded-full bg-foreground text-background">
                  <PlateAiIcon className="size-2.5" />
                </span>
                Plate AI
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
        className="shrink-0 border-t bg-background/95 px-3 py-2 backdrop-blur-xs sm:px-5"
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
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm"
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
