'use client';

import { cn } from 'cn';
import {
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  GitForkIcon,
  Loader2Icon,
  LockIcon,
  MapPinIcon,
  MousePointer2Icon,
  PaletteIcon,
  RotateCcwIcon,
  Share2Icon,
  Undo2Icon,
} from 'lucide-react';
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
  ARTIFACT_DESIGN_ACCENTS,
  ARTIFACT_DESIGN_PADDINGS,
  ARTIFACT_DESIGN_SURFACES,
  ARTIFACT_DESIGN_TOKEN_KEYS,
  ARTIFACT_DESIGN_TONES,
  type ArtifactDesignTokenKey,
  type ArtifactDesignTokenValues,
  type ArtifactReviewComment,
  DEFAULT_MAX_PREVIEW_PINS,
  normalizePreviewPinCoords,
  validateArtifactDesignRecord,
} from '@/registry/components/editor/agent-workspace-engine';
import {
  ArtifactDesignInspector,
  type ArtifactDesignOptions,
  ArtifactPinOverlay,
  ArtifactVersionPills,
} from '@/registry/components/editor/artifact-ux';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  applyElementPatch,
  type ElementAccent,
  type ElementPatch,
  type ElementPickByokConfig,
  type ElementPickComponentSpec,
  type ElementPropDiff,
  type ElementTone,
  formatElementTokens,
  getInspectElement,
  INITIAL_ELEMENT_PICK_SPEC,
  INSPECT_ELEMENTS,
  type InspectElementId,
  parseElementPrompt,
  readDraftTargets,
  readElementProps,
  readInspectElementRef,
  requestByokElementPatch,
  suggestElementPrompts,
  validateElementPatch,
} from '@/registry/components/editor/element-pick-composer-engine';
import { Marker, MarkerContent } from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

type ElementPickByokState = ElementPickByokConfig &
  Readonly<{ enabled: boolean }>;

const DEFAULT_BYOK: ElementPickByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

/**
 * Sparkles button and popover for an optional OpenAI-compatible endpoint. Off
 * by default: the offline compiler answers every prompt, and a model patch
 * passes the same closed-props validator.
 */
export function ElementPickByokPopover({
  byok,
  onChange,
}: {
  byok: ElementPickByokState;
  onChange: (patch: Partial<ElementPickByokState>) => void;
}) {
  const id = React.useId();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="Model settings"
          className={cn(
            'relative size-7 rounded-full text-muted-foreground',
            byok.enabled && 'text-violet-700 dark:text-violet-300'
          )}
          data-slot="element-pick-byok-trigger"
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
              Off: the offline compiler answers. Model patches pass the same
              closed-props validator before the card changes.
            </p>
          </div>
          <Switch
            aria-label="Use your model"
            checked={byok.enabled}
            onCheckedChange={(enabled) => onChange({ enabled })}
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
            onChange={(event) => onChange({ endpoint: event.target.value })}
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
              onChange={(event) => onChange({ model: event.target.value })}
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
              onChange={(event) => onChange({ apiKey: event.target.value })}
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

// Every prop token maps to a fixed class string, so a patch can only pick
// styles this file already ships.
const BUTTON_TONE: Record<ElementTone, string> = {
  amber: 'bg-amber-500 text-amber-950 hover:bg-amber-400',
  blue: 'bg-blue-600 text-white hover:bg-blue-500',
  emerald: 'bg-emerald-600 text-white hover:bg-emerald-500',
  rose: 'bg-rose-600 text-white hover:bg-rose-500',
  violet: 'bg-violet-600 text-white hover:bg-violet-500',
  zinc: 'bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white',
};

const BUTTON_GLOW: Record<ElementTone, string> = {
  amber: 'shadow-lg shadow-amber-500/40',
  blue: 'shadow-lg shadow-blue-500/40',
  emerald: 'shadow-lg shadow-emerald-500/40',
  rose: 'shadow-lg shadow-rose-500/40',
  violet: 'shadow-lg shadow-violet-500/40',
  zinc: 'shadow-lg shadow-zinc-900/30 dark:shadow-white/20',
};

const BADGE_TONE: Record<ElementTone, string> = {
  amber:
    'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  blue: 'border-blue-500/30 bg-blue-500/15 text-blue-700 dark:text-blue-300',
  emerald:
    'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  rose: 'border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  violet:
    'border-violet-500/30 bg-violet-500/15 text-violet-700 dark:text-violet-300',
  zinc: 'border-border bg-muted text-foreground',
};

const ACCENT_TEXT: Record<ElementAccent, string> = {
  blue: 'text-blue-600 dark:text-blue-400',
  default: 'text-foreground',
  emerald: 'text-emerald-600 dark:text-emerald-400',
  violet: 'text-violet-600 dark:text-violet-400',
};

const CHECK_TONE: Record<
  ElementPickComponentSpec['features']['checkTone'],
  string
> = {
  blue: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  emerald: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  violet: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  zinc: 'bg-muted text-foreground',
};

const SURFACE: Record<ElementPickComponentSpec['pricing']['surface'], string> =
  {
    dark: 'dark border-white/10 bg-zinc-950/90 text-foreground shadow-2xl shadow-black/30 backdrop-blur-xl',
    default: 'border-border bg-card shadow-xs',
    elevated:
      'border-border bg-card shadow-xl shadow-black/10 dark:shadow-black/50',
    subtle: 'border-transparent bg-muted/60',
  };

const RING_TONE: Record<
  ElementPickComponentSpec['pricing']['ringTone'],
  string
> = {
  amber: 'ring-2 ring-amber-500/60',
  blue: 'ring-2 ring-blue-500/60',
  emerald: 'ring-2 ring-emerald-500/60',
  none: 'ring-0',
  violet: 'ring-2 ring-violet-500/60',
};

const CARD_RADIUS = {
  '2xl': 'rounded-3xl',
  lg: 'rounded-lg',
  md: 'rounded-md',
  xl: 'rounded-2xl',
};
const CARD_PADDING = { comfortable: 'p-6', compact: 'p-4', spacious: 'p-8' };
const BUTTON_RADIUS = {
  full: 'rounded-full',
  lg: 'rounded-xl',
  md: 'rounded-lg',
  sm: 'rounded-sm',
};
const BUTTON_SIZE = {
  lg: 'h-12 px-6 text-base',
  md: 'h-10 px-5 text-sm',
  sm: 'h-8 px-3.5 text-xs',
};
const TITLE_SIZE = { lg: 'text-2xl', md: 'text-xl', xl: 'text-3xl' };
const renderButtonIcon = (
  icon: ElementPickComponentSpec['upgrade']['icon']
) => {
  switch (icon) {
    case 'arrow': {
      return <ArrowRightIcon className="size-4" />;
    }
    case 'sparkles': {
      return <PlateAiIcon className="size-4" />;
    }
    case 'zap': {
      return <PlateAiIcon className="size-4" />;
    }
    default: {
      return null;
    }
  }
};
const NOTE_TONE = {
  blue: 'text-blue-600 dark:text-blue-400',
  emerald: 'text-emerald-600 dark:text-emerald-400',
  muted: 'text-muted-foreground',
};

type Pulse = Readonly<{
  fading: boolean;
  key: number;
  kind: 'patch' | 'revert';
  tags: Partial<Record<InspectElementId, string>>;
}>;

type InspectLook = Readonly<{
  flashed: boolean;
  hovered: boolean;
  pulse: Pulse | null;
  tag: string | undefined;
  targeted: boolean;
  tokens: string;
}>;

/** DevTools-style overlay painted inside one `data-inspect-id` element. */
function InspectOverlay({
  id,
  look,
}: {
  id: InspectElementId;
  look: InspectLook;
}) {
  const revert = look.pulse?.kind === 'revert';

  return (
    <>
      {look.targeted && (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-1 z-10 rounded-[inherit] border border-dashed border-violet-500/70"
          data-slot="element-pick-target"
        >
          <span className="absolute -top-1 -right-1 size-2 rounded-full bg-violet-500 ring-2 ring-background" />
        </span>
      )}
      {look.pulse && look.tag && (
        <span
          key={look.pulse.key}
          aria-hidden
          className={cn(
            'pointer-events-none absolute -inset-1 z-10 animate-in rounded-[inherit] ring-2 transition-opacity duration-500 fade-in-0 zoom-in-95',
            revert
              ? 'shadow-lg shadow-amber-500/30 ring-amber-500'
              : 'shadow-lg shadow-emerald-500/40 ring-emerald-500',
            look.pulse.fading && 'opacity-0'
          )}
          data-slot="element-pick-pulse"
          data-state={look.pulse.kind}
        >
          <span
            className={cn(
              'absolute -top-2.5 right-1 animate-in rounded-full px-1.5 py-px font-mono text-xs font-medium whitespace-nowrap text-white shadow-sm slide-in-from-bottom-1',
              revert ? 'bg-amber-600' : 'bg-emerald-600'
            )}
          >
            {look.tag}
          </span>
        </span>
      )}
      {(look.hovered || look.flashed) && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute -inset-1 z-20 rounded-[inherit] ring-2 ring-blue-500',
            look.flashed && 'bg-blue-500/10 ring-4'
          )}
          data-slot="element-pick-highlight"
        />
      )}
      {look.hovered && (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 rounded-md bg-blue-600 px-1.5 py-0.5 font-mono text-xs leading-none whitespace-nowrap text-white shadow-md"
          data-slot="element-pick-tag"
        >
          {getInspectElement(id).tag} · {look.tokens}
        </span>
      )}
    </>
  );
}

const readInspectTarget = (target: EventTarget) => {
  const ref =
    target instanceof Element
      ? target.closest('[data-inspect-id]')?.getAttribute('data-inspect-id')
      : null;

  return ref ? readInspectElementRef(`el:${ref}`) : null;
};

const formatMoney = (value: number) =>
  Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;

/**
 * The live Pro Plan card in a dot-grid canvas. With Inspect on, hovering
 * outlines the innermost `data-inspect-id` element and a click hands it to
 * `onPick` instead of running its own action.
 */
export function ElementPickPreview({
  children,
  frameRef,
  inspect,
  pinning = false,
  pulse,
  spec,
  status,
  targets,
  onBillingChange,
  onPick,
}: {
  /** Overlays drawn over the canvas, such as pins or an inspector. */
  children?: React.ReactNode;
  /** The scrolling canvas that holds every `data-inspect-id` element. */
  frameRef?: React.RefObject<HTMLDivElement | null>;
  inspect: boolean;
  pinning?: boolean;
  pulse: Pulse | null;
  spec: ElementPickComponentSpec;
  /** Toolbar content shown while neither Inspect nor Pin is on. */
  status?: React.ReactNode;
  targets: readonly InspectElementId[];
  onBillingChange: (
    billing: ElementPickComponentSpec['amount']['billing']
  ) => void;
  onPick: (id: InspectElementId) => void;
}) {
  const [hovered, setHovered] = React.useState<InspectElementId | null>(null);
  const [flash, setFlash] = React.useState<{
    id: InspectElementId;
    key: number;
  } | null>(null);
  const [selected, setSelected] = React.useState(false);
  const [viewport, setViewport] = React.useState<'desktop' | 'mobile'>(
    'desktop'
  );
  const activeHover = inspect ? hovered : null;
  const { amount, features, guarantee, popular, pricing, title, upgrade } =
    spec;
  const price =
    amount.billing === 'annual'
      ? (amount.monthlyPrice * (100 - amount.annualDiscountPercent)) / 100
      : amount.monthlyPrice;

  React.useEffect(() => {
    if (!flash) return undefined;

    const timer = window.setTimeout(() => setFlash(null), 650);

    return () => window.clearTimeout(timer);
  }, [flash]);

  React.useEffect(() => {
    if (!selected) return undefined;

    const timer = window.setTimeout(() => setSelected(false), 1800);

    return () => window.clearTimeout(timer);
  }, [selected]);

  const look = (id: InspectElementId): InspectLook => ({
    flashed: flash?.id === id,
    hovered: activeHover === id,
    pulse,
    tag: pulse?.tags[id],
    targeted: targets.includes(id),
    tokens: formatElementTokens(spec, id),
  });

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-muted/25"
      data-slot="element-pick-preview"
      data-state={inspect ? 'inspect' : 'live'}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-background/70 px-3 backdrop-blur-xs">
        {!inspect && !pinning && status ? (
          <div className="flex min-w-0 items-center">{status}</div>
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                inspect && 'animate-pulse bg-blue-500',
                pinning && 'animate-pulse bg-amber-500',
                !inspect && !pinning && 'bg-emerald-500'
              )}
            />
            <span
              className={cn(
                'truncate font-medium',
                inspect
                  ? 'text-blue-700 dark:text-blue-300'
                  : 'text-muted-foreground'
              )}
            >
              {inspect
                ? 'Inspect active · click any element'
                : pinning
                  ? 'Pin mode · click an element to leave a note'
                  : 'Live preview · interactive'}
            </span>
            {activeHover && (
              <code className="hidden truncate font-mono text-muted-foreground lg:inline">
                {getInspectElement(activeHover).tag}
              </code>
            )}
          </div>
        )}
        <div
          aria-label="Preview width"
          className="inline-flex shrink-0 rounded-full border bg-muted/60 p-0.5"
          role="group"
        >
          {(
            [
              ['desktop', 'Desktop'],
              ['mobile', 'Mobile'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              aria-label={label}
              aria-pressed={viewport === value}
              className="inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              type="button"
              onClick={() => setViewport(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={frameRef}
          className="min-h-0 flex-1 overflow-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]"
          data-slot="element-pick-canvas"
        >
          <div className="flex min-h-full items-center justify-center px-4 pt-10 pb-8 sm:px-8">
            <div
              className={cn(
                'w-full transition-[max-width] duration-300 ease-out',
                viewport === 'mobile' ? 'max-w-[340px]' : 'max-w-[420px]',
                (inspect || pinning) && '**:cursor-crosshair'
              )}
              onClickCapture={(event) => {
                if (!inspect) return;

                const id = readInspectTarget(event.target);

                event.preventDefault();
                event.stopPropagation();
                if (!id) return;
                setFlash({ id, key: Date.now() });
                onPick(id);
              }}
              onMouseDownCapture={(event) => {
                // Keeps the composer focused so its caret stays put.
                if (inspect) event.preventDefault();
              }}
              onPointerLeave={() => setHovered(null)}
              onPointerMove={(event) => {
                if (inspect) setHovered(readInspectTarget(event.target));
              }}
            >
              <div
                className={cn(
                  'relative border transition-all duration-300',
                  SURFACE[pricing.surface],
                  RING_TONE[pricing.ringTone],
                  CARD_RADIUS[pricing.radius],
                  CARD_PADDING[pricing.padding]
                )}
                data-inspect-id="pricing"
                data-slot="element-pick-card"
              >
                <InspectOverlay id="pricing" look={look('pricing')} />
                <div className="flex items-start justify-between gap-3">
                  <div
                    className="relative min-w-0 rounded-md"
                    data-inspect-id="title"
                  >
                    <InspectOverlay id="title" look={look('title')} />
                    <p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                      Acme Studio
                    </p>
                    <h3
                      className={cn(
                        'mt-1 font-semibold tracking-tight transition-all duration-300',
                        TITLE_SIZE[title.size],
                        ACCENT_TEXT[title.accent]
                      )}
                    >
                      {title.text}
                    </h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {title.subtitle}
                    </p>
                  </div>
                  {popular.visible && (
                    <div
                      className={cn(
                        'relative shrink-0',
                        popular.shape === 'pill' ? 'rounded-full' : 'rounded-md'
                      )}
                      data-inspect-id="popular"
                    >
                      <InspectOverlay id="popular" look={look('popular')} />
                      <span
                        className={cn(
                          'inline-flex items-center border px-2.5 py-0.5 text-xs font-semibold transition-all duration-300',
                          popular.shape === 'pill'
                            ? 'rounded-full'
                            : 'rounded-md',
                          BADGE_TONE[popular.tone]
                        )}
                      >
                        {popular.text}
                      </span>
                    </div>
                  )}
                </div>

                <div
                  className="relative mt-5 rounded-md"
                  data-inspect-id="amount"
                >
                  <InspectOverlay id="amount" look={look('amount')} />
                  <div className="flex items-end gap-1">
                    <span
                      className={cn(
                        'text-4xl font-semibold tracking-tight tabular-nums transition-colors duration-300',
                        ACCENT_TEXT[amount.accent]
                      )}
                    >
                      {formatMoney(price)}
                    </span>
                    <span className="pb-1 text-sm text-muted-foreground">
                      /mo
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <div
                      aria-label="Billing period"
                      className="inline-flex rounded-full border bg-muted/60 p-0.5"
                      role="group"
                    >
                      {(['monthly', 'annual'] as const).map((billing) => (
                        <button
                          key={billing}
                          aria-pressed={amount.billing === billing}
                          className="h-6 rounded-full px-2.5 text-xs font-medium text-muted-foreground capitalize transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                          type="button"
                          onClick={() => onBillingChange(billing)}
                        >
                          {billing}
                        </button>
                      ))}
                    </div>
                    {amount.showSavings && amount.annualDiscountPercent > 0 && (
                      <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        {amount.billing === 'annual'
                          ? `Billed ${formatMoney(price * 12)} yearly`
                          : `Save ${amount.annualDiscountPercent}% yearly`}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="relative mt-5 rounded-md"
                  data-inspect-id="features"
                >
                  <InspectOverlay id="features" look={look('features')} />
                  <ul
                    className={cn(
                      'text-sm transition-all duration-300',
                      features.density === 'compact'
                        ? 'space-y-1.5'
                        : 'space-y-2.5'
                    )}
                  >
                    {features.items.map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <span
                          className={cn(
                            'grid size-5 shrink-0 place-items-center rounded-full transition-colors duration-300',
                            CHECK_TONE[features.checkTone]
                          )}
                        >
                          <CheckIcon className="size-3" />
                        </span>
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>

                <div
                  className={cn(
                    'relative mt-6',
                    upgrade.fullWidth ? 'w-full' : 'w-fit',
                    BUTTON_RADIUS[upgrade.radius]
                  )}
                  data-inspect-id="upgrade"
                >
                  <InspectOverlay id="upgrade" look={look('upgrade')} />
                  <button
                    className={cn(
                      'inline-flex w-full items-center justify-center gap-2 font-semibold transition-all duration-300 active:scale-[0.98]',
                      BUTTON_TONE[upgrade.tone],
                      BUTTON_RADIUS[upgrade.radius],
                      BUTTON_SIZE[upgrade.size],
                      upgrade.glow && BUTTON_GLOW[upgrade.tone]
                    )}
                    data-slot="element-pick-upgrade"
                    data-state={selected ? 'selected' : 'idle'}
                    type="button"
                    onClick={() => setSelected(true)}
                  >
                    {selected ? (
                      <>
                        <CheckIcon className="size-4" />
                        Selected Pro · {formatMoney(price)}/mo
                      </>
                    ) : (
                      <>
                        {upgrade.label}
                        {renderButtonIcon(upgrade.icon)}
                      </>
                    )}
                  </button>
                </div>

                {guarantee.visible && (
                  <p
                    className={cn(
                      'relative mt-3 rounded-md text-xs transition-colors duration-300',
                      guarantee.align === 'center'
                        ? 'text-center'
                        : 'text-left',
                      NOTE_TONE[guarantee.tone]
                    )}
                    data-inspect-id="guarantee"
                  >
                    <InspectOverlay id="guarantee" look={look('guarantee')} />
                    {guarantee.text}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A sent prompt with each element chip shown as a tinted monospace tag. */
function PromptText({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-wrap">
      {parsePromptMessage(text).map((part, index) =>
        part.type === 'mention' ? (
          <span
            key={`${index}-${part.ref}`}
            className="mx-0.5 inline-flex items-center rounded-md border border-violet-500/30 bg-violet-500/10 px-1 font-mono text-xs text-violet-700 dark:text-violet-300"
            data-slot="element-pick-chip"
          >
            {part.label}
          </span>
        ) : part.type === 'cite' ? (
          <React.Fragment key={`${index}-cite`}>
            {part.cite.comment ?? part.cite.text}
          </React.Fragment>
        ) : (
          <React.Fragment key={`${index}-text`}>{part.text}</React.Fragment>
        )
      )}
    </p>
  );
}

type PatchReceipt = Readonly<{
  diffs: readonly ElementPropDiff[];
  summary: string;
}>;

/** Expandable `Patched <Button#upgrade> · 2 props` pill with before/after tokens. */
function PropDiffPill({
  canUndo,
  defaultOpen = true,
  receipt,
  undone,
  onUndo,
}: {
  canUndo: boolean;
  defaultOpen?: boolean;
  receipt: PatchReceipt;
  undone: boolean;
  onUndo: () => void;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  const multi = new Set(receipt.diffs.map((diff) => diff.elementId)).size > 1;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          aria-expanded={open}
          className={cn(
            'inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-xs font-medium shadow-xs transition-colors hover:bg-muted',
            undone &&
              'text-muted-foreground line-through decoration-muted-foreground/50'
          )}
          data-slot="element-pick-diff-pill"
          data-state={undone ? 'undone' : 'applied'}
          type="button"
          onClick={() => setOpen(!open)}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              undone ? 'bg-muted-foreground/50' : 'bg-emerald-500'
            )}
          />
          <span className="font-mono">{receipt.summary}</span>
          <ChevronDownIcon
            className={cn('size-3 transition-transform', open && 'rotate-180')}
          />
        </button>
        {canUndo && (
          <Button
            className="h-6 gap-1 rounded-full px-2 text-xs text-muted-foreground"
            data-slot="element-pick-turn-undo"
            size="xs"
            type="button"
            variant="ghost"
            onClick={onUndo}
          >
            <Undo2Icon className="size-3" />
            Undo
          </Button>
        )}
      </div>
      {open && (
        <ul className="animate-in space-y-0.5 rounded-xl border bg-muted/30 p-1 text-xs fade-in-0 slide-in-from-top-1">
          {receipt.diffs.map((diff) => (
            <li
              key={`${diff.elementId}-${diff.prop}`}
              className="flex min-w-0 flex-wrap items-center gap-1.5 px-1.5 py-1"
            >
              <span className="font-mono text-muted-foreground">
                {multi && `${getInspectElement(diff.elementId).tag} `}
                {diff.prop}:
              </span>
              <span className="max-w-32 truncate rounded-md bg-muted px-1.5 py-px font-mono text-muted-foreground line-through">
                {diff.before}
              </span>
              <ArrowRightIcon className="size-3 text-muted-foreground" />
              <span className="max-w-40 truncate rounded-md bg-emerald-500/15 px-1.5 py-px font-mono font-medium text-emerald-700 dark:text-emerald-300">
                {diff.after}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type ChatTurn =
  | Readonly<{
      id: number;
      kind: 'direct';
      label: string;
      receipt: PatchReceipt;
      undone: boolean;
    }>
  | Readonly<{ id: number; kind: 'marker'; text: string }>
  | Readonly<{ id: number; kind: 'user'; text: string }>
  | Readonly<{
      id: number;
      kind: 'assistant';
      pending: string | null;
      receipt: PatchReceipt | null;
      text: string;
      undone: boolean;
    }>;

/** One scrubbable card version; undo drops the newest. */
type SpecVersion = Readonly<{
  bookmarked?: boolean;
  id: string;
  label: string;
  spec: ElementPickComponentSpec;
  version: number;
}>;

type WorkspaceState = Readonly<{
  history: ReadonlyArray<
    Readonly<{
      inverse: ElementPatch;
      summary: string;
      turnId: number;
    }>
  >;
  nextId: number;
  pulse: Pulse | null;
  remixed: boolean;
  spec: ElementPickComponentSpec;
  turns: readonly ChatTurn[];
  versions: readonly SpecVersion[];
}>;

type WorkspaceAction =
  | Readonly<{
      type: 'billing';
      billing: ElementPickComponentSpec['amount']['billing'];
    }>
  | Readonly<{ type: 'bookmark'; id: string }>
  | Readonly<{ type: 'direct'; label: string; patch: ElementPatch }>
  | Readonly<{ type: 'fade' | 'settle'; key: number }>
  | Readonly<{ type: 'remix' }>
  | Readonly<{ type: 'resolve'; patch: ElementPatch; reply: string }>
  | Readonly<{ type: 'send'; pending: string; text: string }>
  | Readonly<{ type: 'undo' }>;

const appendVersion = (
  state: WorkspaceState,
  spec: ElementPickComponentSpec,
  label: string
): readonly SpecVersion[] => [
  ...state.versions,
  {
    id: `version-${state.nextId}`,
    label,
    spec,
    version: (state.versions.at(-1)?.version ?? 0) + 1,
  },
];

const pulseTags = (diffs: readonly ElementPropDiff[]) => {
  const tags: Partial<Record<InspectElementId, string>> = {};

  for (const diff of diffs) {
    tags[diff.elementId] = tags[diff.elementId]
      ? `${tags[diff.elementId]} ${diff.tag}`
      : diff.tag;
  }

  return tags;
};

const INITIAL_STATE: WorkspaceState = {
  history: [],
  nextId: 2,
  pulse: null,
  remixed: false,
  spec: INITIAL_ELEMENT_PICK_SPEC,
  versions: [
    {
      id: 'version-1',
      label: 'Original card',
      spec: INITIAL_ELEMENT_PICK_SPEC,
      version: 1,
    },
  ],
  turns: [
    {
      id: 1,
      kind: 'assistant',
      pending: null,
      receipt: null,
      text: 'Ready to tweak the Pro Plan card. Turn on Inspect to click any element into the composer, or type @ to target one.',
      undone: false,
    },
  ],
};

function workspaceReducer(
  state: WorkspaceState,
  action: WorkspaceAction
): WorkspaceState {
  switch (action.type) {
    case 'billing': {
      return {
        ...state,
        spec: applyElementPatch(state.spec, {
          amount: { billing: action.billing },
        }).nextSpec,
      };
    }
    case 'bookmark': {
      return {
        ...state,
        versions: state.versions.map((version) =>
          version.id === action.id
            ? { ...version, bookmarked: !version.bookmarked }
            : version
        ),
      };
    }
    case 'direct': {
      const result = applyElementPatch(state.spec, action.patch);

      if (result.diffs.length === 0) return state;

      return {
        ...state,
        history: [
          ...state.history,
          {
            inverse: result.inverse,
            summary: result.summary,
            turnId: state.nextId,
          },
        ],
        nextId: state.nextId + 1,
        pulse: {
          fading: false,
          key: state.nextId,
          kind: 'patch',
          tags: pulseTags(result.diffs),
        },
        spec: result.nextSpec,
        turns: [
          ...state.turns,
          {
            id: state.nextId,
            kind: 'direct',
            label: action.label,
            receipt: { diffs: result.diffs, summary: result.summary },
            undone: false,
          },
        ],
        versions: appendVersion(state, result.nextSpec, action.label),
      };
    }
    case 'fade': {
      return state.pulse?.key === action.key
        ? { ...state, pulse: { ...state.pulse, fading: true } }
        : state;
    }
    case 'resolve': {
      const pending = state.turns.find(
        (turn) => turn.kind === 'assistant' && turn.pending !== null
      );

      if (!pending) return state;

      const result = applyElementPatch(state.spec, action.patch);
      const applied = result.diffs.length > 0;
      const text =
        applied || Object.keys(action.patch).length === 0
          ? action.reply
          : 'Already set, so nothing changed.';

      return {
        ...state,
        history: applied
          ? [
              ...state.history,
              {
                inverse: result.inverse,
                summary: result.summary,
                turnId: pending.id,
              },
            ]
          : state.history,
        nextId: state.nextId + 1,
        pulse: applied
          ? {
              fading: false,
              key: state.nextId,
              kind: 'patch',
              tags: pulseTags(result.diffs),
            }
          : state.pulse,
        spec: result.nextSpec,
        versions: applied
          ? appendVersion(state, result.nextSpec, result.summary)
          : state.versions,
        turns: state.turns.map((turn) =>
          turn.id === pending.id
            ? {
                id: turn.id,
                kind: 'assistant',
                pending: null,
                receipt: applied
                  ? { diffs: result.diffs, summary: result.summary }
                  : null,
                text,
                undone: false,
              }
            : turn
        ),
      };
    }
    case 'remix': {
      return {
        history: [],
        nextId: state.nextId + 1,
        pulse: null,
        remixed: true,
        spec: state.spec,
        turns: [
          {
            id: state.nextId,
            kind: 'assistant',
            pending: null,
            receipt: null,
            text: 'Remixed into your own copy. The original chat, pins and undo history stay with their author.',
            undone: false,
          },
        ],
        versions: [
          {
            bookmarked: true,
            id: `version-${state.nextId}`,
            label: 'Remixed snapshot',
            spec: state.spec,
            version: 1,
          },
        ],
      };
    }
    case 'send': {
      return {
        ...state,
        nextId: state.nextId + 2,
        turns: [
          ...state.turns,
          { id: state.nextId, kind: 'user', text: action.text },
          {
            id: state.nextId + 1,
            kind: 'assistant',
            pending: action.pending,
            receipt: null,
            text: '',
            undone: false,
          },
        ],
      };
    }
    case 'settle': {
      return state.pulse?.key === action.key
        ? { ...state, pulse: null }
        : state;
    }
    default: {
      const last = state.history.at(-1);

      if (!last) return state;

      const result = applyElementPatch(state.spec, last.inverse);

      return {
        ...state,
        history: state.history.slice(0, -1),
        nextId: state.nextId + 1,
        pulse: {
          fading: false,
          key: state.nextId,
          kind: 'revert',
          tags: pulseTags(result.diffs),
        },
        spec: result.nextSpec,
        versions:
          state.versions.length > 1
            ? state.versions.slice(0, -1)
            : state.versions,
        turns: [
          ...state.turns.map((turn) =>
            turn.id === last.turnId &&
            (turn.kind === 'assistant' || turn.kind === 'direct')
              ? { ...turn, undone: true }
              : turn
          ),
          {
            id: state.nextId,
            kind: 'marker',
            text: `Undid ${last.summary.replace(/^Patched /u, '')}`,
          },
        ],
      };
    }
  }
}

// Which card props each inspector control edits. Every write still goes
// through `validateElementPatch`, so the closed schema stays the authority.
const DESIGN_BINDINGS: Readonly<
  Record<
    InspectElementId,
    Readonly<{
      copy?: Readonly<{ label: string; maxLength: number; prop: string }>;
      options: ArtifactDesignOptions;
      props: Partial<Record<ArtifactDesignTokenKey, string>>;
    }>
  >
> = {
  amount: {
    options: { accent: ARTIFACT_DESIGN_ACCENTS },
    props: { accent: 'accent' },
  },
  features: {
    options: { tone: ['blue', 'emerald', 'violet', 'zinc'] },
    props: { tone: 'checkTone' },
  },
  guarantee: {
    copy: { label: 'Note', maxLength: 60, prop: 'text' },
    options: {},
    props: {},
  },
  popular: {
    copy: { label: 'Badge', maxLength: 24, prop: 'text' },
    options: { tone: ARTIFACT_DESIGN_TONES },
    props: { tone: 'tone' },
  },
  pricing: {
    options: {
      padding: ARTIFACT_DESIGN_PADDINGS,
      radius: ['md', 'lg', 'xl', '2xl'],
      surface: ARTIFACT_DESIGN_SURFACES,
    },
    props: { padding: 'padding', radius: 'radius', surface: 'surface' },
  },
  title: {
    copy: { label: 'Title', maxLength: 32, prop: 'text' },
    options: { accent: ARTIFACT_DESIGN_ACCENTS },
    props: { accent: 'accent' },
  },
  upgrade: {
    copy: { label: 'Label', maxLength: 28, prop: 'label' },
    options: {
      radius: ['sm', 'md', 'lg', 'full'],
      tone: ARTIFACT_DESIGN_TONES,
    },
    props: { radius: 'radius', tone: 'tone' },
  },
};

const readDesignValue = (
  spec: ElementPickComponentSpec,
  id: InspectElementId
): ArtifactDesignTokenValues => {
  const props: Readonly<Record<string, unknown>> = spec[id];
  const raw: Record<string, unknown> = { targetId: id };

  for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
    const prop = DESIGN_BINDINGS[id].props[token];

    if (prop) raw[token] = props[prop];
  }

  const validation = validateArtifactDesignRecord(raw, id);

  return validation.ok ? validation.record : {};
};

const readCopyValue = (
  spec: ElementPickComponentSpec,
  id: InspectElementId
) => {
  const props: Readonly<Record<string, unknown>> = spec[id];
  const { copy } = DESIGN_BINDINGS[id];
  const value = copy ? props[copy.prop] : undefined;

  return copy && typeof value === 'string' ? { ...copy, value } : undefined;
};

// Every prop of one element that differs from the first version.
const readInspectorDiffs = (
  base: ElementPickComponentSpec,
  spec: ElementPickComponentSpec,
  id: InspectElementId
) => {
  const check = validateElementPatch({ [id]: spec[id] }, base);

  return check.ok
    ? applyElementPatch(base, check.patch).diffs.map((diff) => ({
        after: diff.after,
        before: diff.before,
        token: diff.prop,
      }))
    : [];
};

const readInspectId = (targetId: string | undefined) =>
  targetId ? readInspectElementRef(`el:${targetId}`) : null;

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    Boolean(
      target.closest('input, textarea, select, [contenteditable="true"]')
    ));

/**
 * Split workbench: an agent chat with `PromptEditor` on the left and a live
 * component preview on the right. Inspect turns any card element into a
 * composer chip, prompts compile into validated prop patches, and each patch
 * pulses on the card with a one-step undo.
 */
export function ElementPickComposerWorkspace({
  onReset,
}: {
  onReset: () => void;
}) {
  const [state, dispatch] = React.useReducer(workspaceReducer, INITIAL_STATE);
  const [draft, setDraft] = React.useState('');
  const [inspect, setInspect] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const [designTarget, setDesignTarget] =
    React.useState<InspectElementId | null>(null);
  const [pinning, setPinning] = React.useState(false);
  const [pins, setPins] = React.useState<readonly ArtifactReviewComment[]>([]);
  const [draftPinId, setDraftPinId] = React.useState<string | null>(null);
  const [previewId, setPreviewId] = React.useState<string | null>(null);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const composerRef = React.useRef<{ focus: () => void }>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const pinSeqRef = React.useRef(0);
  const { history, pulse, remixed, spec, turns, versions } = state;
  const liveVersion = versions.at(-1);
  const previewVersion =
    previewId && previewId !== liveVersion?.id
      ? versions.find((item) => item.id === previewId)
      : undefined;
  const busy = turns.some(
    (turn) => turn.kind === 'assistant' && turn.pending !== null
  );
  const targets = readDraftTargets(draft);
  const suggestions = suggestElementPrompts(targets);
  const lastPatchTurnId = history.at(-1)?.turnId;

  const items = React.useMemo(
    () =>
      INSPECT_ELEMENTS.map((item) => ({
        description: `${item.name} · ${formatElementTokens(spec, item.id)}`,
        group: 'Elements',
        keywords: item.keywords,
        label: item.tag,
        preview: formatElementTokens(spec, item.id),
        ref: item.ref,
      })),
    [spec]
  );

  const loadChipPreview = React.useCallback(
    (element: { ref: string }) => {
      const id = readInspectElementRef(element.ref);

      return Promise.resolve(
        id ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs">
            {readElementProps(spec, id).map(([prop, value]) => (
              <React.Fragment key={prop}>
                <dt className="text-muted-foreground">{prop}</dt>
                <dd className="truncate">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        ) : null
      );
    },
    [spec]
  );

  React.useEffect(() => () => abortRef.current?.abort(), []);

  // Keyed on the pulse id: the fade step replaces the pulse object, and
  // restarting the timers then would hold the glow twice as long.
  const pulseKey = pulse?.key;

  React.useEffect(() => {
    if (pulseKey === undefined) return undefined;

    const fade = window.setTimeout(
      () => dispatch({ key: pulseKey, type: 'fade' }),
      1300
    );
    const settle = window.setTimeout(
      () => dispatch({ key: pulseKey, type: 'settle' }),
      1800
    );

    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(settle);
    };
  }, [pulseKey]);

  React.useEffect(() => {
    if (turns.length < 2) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [turns.length, busy]);

  const onWindowKey = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTypingTarget(event.target)) return;
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z'
    ) {
      if (history.length === 0) return;
      event.preventDefault();
      dispatch({ type: 'undo' });
    } else if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'i'
    ) {
      event.preventDefault();
      setPinning(false);
      setInspect((current) => !current);
    }
  });

  React.useEffect(() => {
    const listener = (event: KeyboardEvent) => onWindowKey(event);

    window.addEventListener('keydown', listener);

    return () => window.removeEventListener('keydown', listener);
  }, []);

  const pick = (id: InspectElementId) => {
    const item = getInspectElement(id);

    setDesignTarget(id);
    // Focus first so the composer holds a selection when the new value lands
    // and puts the caret after the chip.
    composerRef.current?.focus();
    if (targets.includes(id)) return;

    const mention = formatPromptMention({ label: item.tag, ref: item.ref });

    setDraft(
      !draft || /\s$/u.test(draft)
        ? `${draft}${mention} `
        : `${draft} ${mention} `
    );
  };

  const editDirect = (
    id: InspectElementId,
    props: Readonly<Record<string, unknown>>,
    label = `Direct edit · ${getInspectElement(id).tag}`
  ) => {
    const validation = validateElementPatch({ [id]: props }, spec);

    if (!validation.ok) {
      setFailure(validation.error);
      return;
    }
    setFailure(null);
    dispatch({ label, patch: validation.patch, type: 'direct' });
  };

  const editTokens = (
    id: InspectElementId,
    patch: ArtifactDesignTokenValues
  ) => {
    const props: Record<string, unknown> = {};

    for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
      const prop = DESIGN_BINDINGS[id].props[token];
      const value = patch[token];

      if (prop && value !== undefined) props[prop] = value;
    }
    editDirect(id, props);
  };

  const restoreVersion = (version: SpecVersion) => {
    const validation = validateElementPatch(version.spec, spec);

    setPreviewId(null);
    if (validation.ok) {
      dispatch({
        label: `Restored v${version.version}`,
        patch: validation.patch,
        type: 'direct',
      });
    }
  };

  const placePin = ({
    pinX,
    pinY,
    targetId,
  }: Readonly<{ pinX: number; pinY: number; targetId: string }>) => {
    const id = readInspectId(targetId);

    if (!id || pins.length >= DEFAULT_MAX_PREVIEW_PINS) return;
    pinSeqRef.current += 1;

    const pin: ArtifactReviewComment = {
      artifactId: 'pricing-card',
      authorId: 'you',
      blockId: id,
      body: '',
      createdAt: Date.now(),
      id: `pin-${pinSeqRef.current}`,
      pinLabel: getInspectElement(id).tag,
      ...normalizePreviewPinCoords(pinX, pinY),
      quote: formatElementTokens(spec, id),
      targetId: id,
    };

    setPins((current) => [
      ...current.filter((item) => item.id !== draftPinId || item.body.trim()),
      pin,
    ]);
    setDraftPinId(pin.id);
  };

  const sendPins = (sent: readonly ArtifactReviewComment[]) => {
    const text = sent
      .flatMap((pin) => {
        const id = readInspectId(pin.targetId);

        return id
          ? `${formatPromptMention({ label: getInspectElement(id).tag, ref: `el:${id}` })} ${pin.body.trim()}`
          : [];
      })
      .join(' ');

    setDraft((current) =>
      current.trim() ? `${current.trimEnd()} ${text} ` : `${text} `
    );
    setPins((current) =>
      current.filter((pin) => !sent.some((item) => item.id === pin.id))
    );
    setDraftPinId(null);
    setPinning(false);
    composerRef.current?.focus();
  };

  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}${window.location.pathname}#share-v${liveVersion?.version ?? 1}`
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setFailure('Copy failed. Your browser blocked clipboard access.');
    }
  };

  const remix = () => {
    dispatch({ type: 'remix' });
    setPins([]);
    setDraftPinId(null);
    setPreviewId(null);
    setDesignTarget(null);
    setDraft('');
    setShareOpen(false);
  };

  const send = async (text: string) => {
    const message = text.trim();

    if (busy || !message) return;

    const plan = parseElementPrompt(message, spec);
    const pendingTargets = plan.targets.map((id) => getInspectElement(id).tag);

    setDraft('');
    setFailure(null);
    dispatch({
      pending:
        pendingTargets.length > 0
          ? `Patching ${pendingTargets.join(', ')}`
          : 'Reading the card',
      text: message,
      type: 'send',
    });

    const controller = new AbortController();

    abortRef.current = controller;

    if (byok.enabled && byok.apiKey.trim()) {
      try {
        const result = await requestByokElementPatch(
          byok,
          message,
          spec,
          controller.signal
        );

        if (controller.signal.aborted) return;
        if (result.ok) {
          dispatch({
            patch: result.patch,
            reply: 'Done. Applied the model patch.',
            type: 'resolve',
          });

          return;
        }
        setFailure(
          `Model patch rejected: ${result.error}. Used the offline compiler.`
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailure(
          `${error instanceof Error ? error.message : 'Model request failed'}. Used the offline compiler.`
        );
      }
    } else {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 450);
      });
      if (controller.signal.aborted) return;
    }

    dispatch({ patch: plan.patch, reply: plan.reply, type: 'resolve' });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="element-pick-composer"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold tracking-tight">
            Inspect Composer
          </span>
          {remixed && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-muted/50 px-2 py-px text-xs font-medium text-muted-foreground"
              data-slot="element-pick-remix-badge"
            >
              <GitForkIcon className="size-3" />
              Remix
            </span>
          )}
          <span className="hidden items-center gap-1 rounded-full border bg-muted/50 px-2 py-px text-xs font-medium text-muted-foreground min-[460px]:inline-flex">
            <LockIcon className="size-3" />
            CSP-safe preview
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            aria-pressed={inspect}
            className={cn(
              'h-7 gap-1.5 rounded-full px-3 text-xs',
              inspect &&
                'border-blue-600! bg-blue-600! text-white! hover:bg-blue-600/90! hover:text-white!'
            )}
            data-slot="element-pick-inspect"
            data-state={inspect ? 'on' : 'off'}
            size="sm"
            type="button"
            variant={inspect ? 'default' : 'outline'}
            onClick={() => {
              setPinning(false);
              setInspect(!inspect);
            }}
          >
            <MousePointer2Icon className="size-3.5" />
            Inspect
            <kbd
              className={cn(
                'hidden rounded border px-1 font-mono text-xs leading-4 sm:inline',
                inspect ? 'border-white/40' : 'text-muted-foreground'
              )}
            >
              I
            </kbd>
          </Button>
          <Button
            aria-pressed={pinning}
            className={cn(
              'h-7 gap-1 rounded-full px-2.5 text-xs',
              pinning &&
                'bg-amber-500/15 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
            )}
            data-slot="element-pick-pin"
            data-state={pinning ? 'on' : 'off'}
            disabled={previewVersion !== undefined}
            size="sm"
            title="Drop numbered notes on the card"
            type="button"
            variant="ghost"
            onClick={() => {
              setInspect(false);
              setPinning(!pinning);
            }}
          >
            <MapPinIcon className="size-3.5" />
            <span className="hidden sm:inline">Pin</span>
          </Button>
          <Button
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
            data-slot="element-pick-undo"
            disabled={history.length === 0}
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => dispatch({ type: 'undo' })}
          >
            <Undo2Icon className="size-3.5" />
            <span className="hidden sm:inline">Undo</span>
          </Button>
          <Popover open={shareOpen} onOpenChange={setShareOpen}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Share"
                className="size-7 rounded-full text-muted-foreground"
                data-slot="artifact-share-trigger"
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Share2Icon className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-72 space-y-3 p-3.5"
              data-slot="artifact-share-popover"
            >
              <div className="space-y-0.5">
                <p className="text-sm font-medium">
                  Share v{liveVersion?.version ?? 1} as a snapshot
                </p>
                <p className="text-xs text-muted-foreground">
                  Read-only. Chat, pins and undo history stay with you.
                </p>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border bg-muted/30 p-2 font-mono text-xs">
                {INSPECT_ELEMENTS.map((item) => (
                  <React.Fragment key={item.id}>
                    <dt className="text-muted-foreground">{item.tag}</dt>
                    <dd className="truncate">
                      {formatElementTokens(spec, item.id)}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
              <div className="flex gap-2">
                <Button
                  className="h-8 flex-1 gap-1.5 text-xs"
                  data-slot="artifact-share-copy"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void copyShareLink()}
                >
                  {copied ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                  {copied ? 'Copied' : 'Copy link'}
                </Button>
                <Button
                  className="h-8 flex-1 gap-1.5 text-xs"
                  data-slot="artifact-remix-trigger"
                  size="sm"
                  type="button"
                  onClick={remix}
                >
                  <GitForkIcon className="size-3.5" />
                  Remix
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          <ElementPickByokPopover
            byok={byok}
            onChange={(patch) =>
              setByok((current) => ({ ...current, ...patch }))
            }
          />
          <Button
            aria-label="Reset"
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

      <div className="flex min-h-0 flex-1 flex-col-reverse md:flex-row">
        <section
          aria-label="Agent chat"
          className="flex h-[52%] w-full shrink-0 flex-col border-t md:h-auto md:w-[390px] md:border-t-0 md:border-r lg:w-[420px]"
        >
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
            <div
              className="flex flex-col gap-3 px-3 py-3 sm:px-4"
              ref={streamRef}
            >
              {turns.map((turn) => {
                if (turn.kind === 'marker') {
                  return (
                    <Marker key={turn.id} variant="separator">
                      <MarkerContent className="font-mono text-xs">
                        {turn.text}
                      </MarkerContent>
                    </Marker>
                  );
                }
                if (turn.kind === 'direct') {
                  return (
                    <div
                      key={turn.id}
                      className="flex flex-col gap-1.5"
                      data-slot="element-pick-direct-edit"
                      data-state={turn.undone ? 'undone' : 'applied'}
                    >
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <PaletteIcon className="size-3" />
                        {turn.label}
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 font-medium text-emerald-700 tabular-nums dark:text-emerald-300">
                          0 tokens
                        </span>
                      </span>
                      <PropDiffPill
                        canUndo={turn.id === lastPatchTurnId}
                        defaultOpen={false}
                        receipt={turn.receipt}
                        undone={turn.undone}
                        onUndo={() => dispatch({ type: 'undo' })}
                      />
                    </div>
                  );
                }
                if (turn.kind === 'user') {
                  return (
                    <Message key={turn.id} align="end">
                      <MessageContent className="items-end">
                        <Bubble align="end" variant="secondary">
                          <BubbleContent className="text-sm">
                            <PromptText text={turn.text} />
                          </BubbleContent>
                        </Bubble>
                      </MessageContent>
                    </Message>
                  );
                }

                return (
                  <Message key={turn.id}>
                    <MessageContent className="w-full gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <span className="grid size-4 place-items-center rounded-full bg-foreground text-background">
                          <PlateAiIcon className="size-2.5" />
                        </span>
                        Plate AI
                      </span>
                      {turn.pending === null ? (
                        <p className="animate-in text-sm leading-relaxed fade-in-0">
                          {turn.text}
                        </p>
                      ) : (
                        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Loader2Icon className="size-3.5 animate-spin" />
                          <span className="font-mono text-xs">
                            {turn.pending}…
                          </span>
                        </p>
                      )}
                      {turn.receipt && (
                        <PropDiffPill
                          canUndo={turn.id === lastPatchTurnId}
                          receipt={turn.receipt}
                          undone={turn.undone}
                          onUndo={() => dispatch({ type: 'undo' })}
                        />
                      )}
                    </MessageContent>
                  </Message>
                );
              })}
            </div>
          </div>

          <form
            className="shrink-0 border-t bg-background/95 px-3 py-2 backdrop-blur-xs sm:px-4"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            {failure && (
              <p className="mb-1.5 text-xs text-destructive" role="status">
                {failure}
              </p>
            )}
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion.prompt}
                  className="inline-flex h-6 shrink-0 items-center rounded-full border bg-background px-2.5 text-xs whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  data-slot="element-pick-suggestion"
                  disabled={busy}
                  type="button"
                  onClick={() =>
                    void send(
                      targets.length > 0
                        ? `${draft.trimEnd()} ${suggestion.prompt}`
                        : suggestion.prompt
                    )
                  }
                >
                  {suggestion.label}
                </button>
              ))}
            </div>
            {/* PromptEditor's min height overflows InputGroup's fixed h-9 and
                clips the placeholder, so the group grows with the editor. */}
            <InputGroup className="h-auto">
              <PromptEditor
                ref={composerRef}
                aria-label="Message"
                className="max-h-24 min-h-10 overflow-y-auto px-3 py-2.5 text-sm"
                items={items}
                loadChipPreview={loadChipPreview}
                placeholder="Describe a change, or type @ to target an element…"
                value={draft}
                onChange={setDraft}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label="Send"
                  className="rounded-full"
                  data-slot="element-pick-submit"
                  disabled={busy || !draft.trim()}
                  size="icon-sm"
                  type="submit"
                  variant="default"
                >
                  <ArrowUpIcon className="size-3.5" />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </section>

        <ElementPickPreview
          frameRef={frameRef}
          inspect={inspect && !previewVersion}
          pinning={pinning && !previewVersion}
          pulse={previewVersion ? null : pulse}
          spec={previewVersion?.spec ?? spec}
          status={
            <ArtifactVersionPills
              previewId={previewVersion?.id ?? null}
              versions={versions}
              onSelect={(id) =>
                setPreviewId(id === liveVersion?.id ? null : id)
              }
              onToggleBookmark={(id) => dispatch({ id, type: 'bookmark' })}
            />
          }
          targets={previewVersion ? [] : targets}
          onBillingChange={(billing) => {
            if (!previewVersion) dispatch({ billing, type: 'billing' });
          }}
          onPick={pick}
        >
          {previewVersion ? (
            <div
              className="absolute inset-x-3 top-3 z-40 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-background/95 px-3 py-1.5 shadow-sm backdrop-blur-sm"
              data-slot="artifact-preview-banner"
              role="status"
            >
              <EyeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium">
                Previewing v{previewVersion.version} · read-only
              </span>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  className="h-7 px-2 text-xs"
                  data-slot="artifact-preview-exit"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setPreviewId(null)}
                >
                  Return to live
                </Button>
                <Button
                  className="h-7 gap-1 px-2 text-xs"
                  data-slot="artifact-preview-restore"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => restoreVersion(previewVersion)}
                >
                  <RotateCcwIcon className="size-3" />
                  Restore
                </Button>
              </div>
            </div>
          ) : (
            <>
              <ArtifactPinOverlay
                active={pinning}
                draftId={draftPinId}
                frameRef={frameRef}
                getTargetLabel={(targetId) => {
                  const id = readInspectId(targetId);

                  return id ? getInspectElement(id).tag : targetId;
                }}
                pins={pins}
                onBodyChange={(id, body) =>
                  setPins((current) =>
                    current.map((pin) =>
                      pin.id === id ? { ...pin, body } : pin
                    )
                  )
                }
                onDraftDone={() => setDraftPinId(null)}
                onPlace={placePin}
                onRemove={(id) => {
                  setPins((current) => current.filter((pin) => pin.id !== id));
                  if (id === draftPinId) setDraftPinId(null);
                }}
                onSend={sendPins}
              />
              {designTarget && (
                <ArtifactDesignInspector
                  canUndo={history.length > 0}
                  className="absolute end-3 top-3 z-40 max-h-[calc(100%-1.5rem)] overflow-y-auto"
                  copy={readCopyValue(spec, designTarget)}
                  diffs={readInspectorDiffs(
                    versions[0]?.spec ?? spec,
                    spec,
                    designTarget
                  )}
                  options={DESIGN_BINDINGS[designTarget].options}
                  target={getInspectElement(designTarget).tag}
                  value={readDesignValue(spec, designTarget)}
                  onChange={(patch) => editTokens(designTarget, patch)}
                  onClose={() => setDesignTarget(null)}
                  onCopyChange={(value) => {
                    const { copy } = DESIGN_BINDINGS[designTarget];

                    if (copy) editDirect(designTarget, { [copy.prop]: value });
                  }}
                  onUndo={() => dispatch({ type: 'undo' })}
                />
              )}
            </>
          )}
        </ElementPickPreview>
      </div>
    </div>
  );
}
