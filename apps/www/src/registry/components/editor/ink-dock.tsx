'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  HandIcon,
  PipetteIcon,
  RotateCcw,
  SlidersHorizontalIcon,
  X,
  ZapIcon,
} from 'lucide-react';
import { type Editor, getPluginViewStore, hasPlugin } from 'platejs';
import {
  AuthoredPlugin,
  authoredView as plateAuthoredView,
} from 'platejs/authored';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isEditorFocused,
} from 'platejs/dom';
import {
  type InkBrush,
  inkCanRemoveMark,
  type InkDigitizedMode,
  inkDuplicateMarks,
  inkLiveMarks,
  inkMark,
  inkMarks,
  inkRemove,
  inkSetDigitized,
  inkShownMarks,
  inkSubmitRound,
  type InkTool,
  inkUpdateMarks,
} from 'platejs/labs/ink';
import {
  InkPlugin,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetPicked,
  inkSetRuler,
  inkSetTool,
} from 'platejs/labs/ink/react';
import { useEditor, useEditorSelector, useViewStore } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  classifyInkToolKind,
  getInkBrushPrefs,
  INK_ERASER_SIZES,
  INK_HIGHLIGHT_COLORS,
  INK_HIGHLIGHT_SIZES,
  INK_PEN_COLORS,
  INK_PEN_SIZES,
  INK_PEN_STYLES,
  type InkToolKind,
  toolForInkKind,
  useInkBrushPrefs,
} from '@/registry/components/editor/draw-toolbar-button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

/** Request payload passed when the user triggers Send on `InkDock`. */
export type InkSendRequest = Readonly<{
  markIds?: readonly string[];
  /** The pending review round Send submitted for `markIds`. */
  roundId?: string;
}>;

/** Host handler invoked when the user sends ink marks to an agent. */
export type InkSendHandler = (request: InkSendRequest) => void | Promise<void>;

/** Request payload passed when the user triggers Approve on `InkDock`. */
export type InkApproveRequest = Readonly<{
  /** The approved review round Approve submitted. */
  roundId?: string;
}>;

/** Host handler invoked when the user approves the agent's answers. */
export type InkApproveHandler = (
  request: InkApproveRequest
) => void | Promise<void>;

type HandlerSlot<Handler> = {
  handler: Handler | null;
  listeners: Set<() => void>;
};

type HandlerSlots<Handler> = WeakMap<object, HandlerSlot<Handler>>;

const inkSendSlots: HandlerSlots<InkSendHandler> = new WeakMap();
const inkApproveSlots: HandlerSlots<InkApproveHandler> = new WeakMap();

const resolveOwner = (editor: Editor): Editor => {
  let current = editor;
  const seen = new Set<Editor>([current]);

  while (true) {
    const parent = (current as { readonly editor?: Editor }).editor;

    if (!parent || seen.has(parent)) break;

    seen.add(parent);
    current = parent;
  }

  return current;
};

const getHandlerSlot = <Handler,>(
  slots: HandlerSlots<Handler>,
  owner: object
): HandlerSlot<Handler> => {
  let slot = slots.get(owner);

  if (!slot) {
    slot = { handler: null, listeners: new Set() };
    slots.set(owner, slot);
  }

  return slot;
};

const registerHandler = <Handler,>(
  slots: HandlerSlots<Handler>,
  editor: Editor,
  handler: Handler
): (() => void) => {
  const slot = getHandlerSlot(slots, resolveOwner(editor));

  slot.handler = handler;
  for (const listener of slot.listeners) listener();

  return () => {
    if (slot.handler !== handler) return;
    slot.handler = null;
    for (const listener of slot.listeners) listener();
  };
};

/**
 * Register a reactive Send handler for an editor's `InkDock` without coupling
 * `InkDock` to a specific chat or agent component. Returns a cleanup callback.
 */
export const registerInkSendHandler = (
  editor: Editor,
  handler: InkSendHandler
): (() => void) => registerHandler(inkSendSlots, editor, handler);

/**
 * Register a reactive Approve handler for an editor's `InkDock`. The Approve
 * button stays hidden until a host registers one. Returns a cleanup callback.
 */
export const registerInkApproveHandler = (
  editor: Editor,
  handler: InkApproveHandler
): (() => void) => registerHandler(inkApproveSlots, editor, handler);

const useHasHandler = <Handler,>(
  slots: HandlerSlots<Handler>,
  owner: object
): boolean => {
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const slot = getHandlerSlot(slots, owner);

      slot.listeners.add(listener);

      return () => {
        slot.listeners.delete(listener);
      };
    },
    [owner, slots]
  );
  const getSnapshot = React.useCallback(
    () => getHandlerSlot(slots, owner).handler !== null,
    [owner, slots]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

const NEXT_DIGITIZED_MODE: Record<InkDigitizedMode, InkDigitizedMode> = {
  dim: 'hide',
  hide: 'show',
  show: 'dim',
};

const DIGITIZED_MODE_LABELS: Record<InkDigitizedMode, string> = {
  dim: 'Dim',
  hide: 'Hide',
  show: 'Show',
};

const DIGITIZED_MODE_TOOLTIPS: Record<InkDigitizedMode, string> = {
  dim: 'Addressed ink is dimmed. Click to hide it',
  hide: 'Addressed ink is hidden. Click to show it',
  show: 'Addressed ink is shown. Click to dim it',
};

const SENT_FLASH_MS = 1600;

const HEX_COLOR = /^#[\da-f]{6}$/i;
const SHORT_HEX_COLOR = /^#?([\da-f]{3})$/i;
const FULL_HEX_COLOR = /^#?([\da-f]{6})$/i;

const normalizeHex = (raw: string): string | null => {
  const trimmed = raw.trim();
  const full = FULL_HEX_COLOR.exec(trimmed);

  if (full) return `#${full[1].toLowerCase()}`;

  const short = SHORT_HEX_COLOR.exec(trimmed);

  if (short) {
    const [r, g, b] = short[1];

    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }

  return null;
};

const SIZE_RANGES: Readonly<
  Record<
    Exclude<InkToolKind, 'laser' | 'lasso'>,
    Readonly<{ max: number; min: number; step: number }>
  >
> = {
  eraser: { max: 40, min: 8, step: 2 },
  highlighter: { max: 32, min: 8, step: 1 },
  pen: { max: 10, min: 1, step: 0.5 },
};

const TOOL_SHORTCUTS: Readonly<Record<string, InkToolKind>> = {
  e: 'eraser',
  h: 'highlighter',
  k: 'laser',
  l: 'lasso',
  p: 'pen',
};

const SIZE_NAMES = [
  ['Small', 'S'],
  ['Medium', 'M'],
  ['Large', 'L'],
] as const;

type FlyoutClose = 'escape' | 'layer' | 'outside' | 'pick';

const keepFocus = (event: React.MouseEvent) => event.preventDefault();

const editorContainerOf = (editable: HTMLElement | null) =>
  editable?.closest<HTMLElement>('[data-slot="editor-container"]') ?? null;

const isScrollableOverflow = (overflowY: string) =>
  overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';

const dockScrollHostOf = (editable: HTMLElement | null): HTMLElement | null => {
  let node: HTMLElement | null =
    editorContainerOf(editable) ?? editable?.parentElement ?? null;

  while (node && node !== document.documentElement && node !== document.body) {
    const { overflowY } = getComputedStyle(node);

    if (isScrollableOverflow(overflowY)) return node;
    if (overflowY === 'hidden' || overflowY === 'clip') return null;
    node = node.parentElement;
  }

  const root = document.scrollingElement;

  return root instanceof HTMLElement ? root : null;
};

const isEditableEventTarget = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;

  const tag = target.tagName;

  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.getAttribute('contenteditable') === 'true'
  );
};

function PenNib({ color }: { color: string }) {
  const uid = React.useId().replaceAll(':', '');
  const barrelId = `pb-${uid}`;
  const shadeId = `ps-${uid}`;
  const tipId = `pt-${uid}`;

  return (
    <svg aria-hidden fill="none" viewBox="0 0 30 64">
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={barrelId}
          x1="5"
          x2="25"
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="var(--ink-barrel-1)" />
          <stop offset="0.22" stopColor="var(--ink-barrel-3)" />
          <stop offset="0.58" stopColor="var(--ink-barrel-2)" />
          <stop offset="0.82" stopColor="var(--ink-barrel-4)" />
          <stop offset="0.92" stopColor="var(--ink-barrel-2)" />
          <stop offset="1" stopColor="var(--ink-barrel-5)" />
        </linearGradient>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={shadeId}
          x1="5"
          x2="25"
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="#000" stopOpacity="0.22" />
          <stop offset="0.22" stopColor="#fff" stopOpacity="0.24" />
          <stop offset="0.62" stopColor="#000" stopOpacity="0.04" />
          <stop offset="0.84" stopColor="#000" stopOpacity="0.24" />
          <stop offset="0.93" stopColor="#fff" stopOpacity="0.08" />
          <stop offset="1" stopColor="#000" stopOpacity="0.2" />
        </linearGradient>
        <linearGradient id={tipId} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity="0.22" />
          <stop offset="0.28" stopColor="#fff" stopOpacity="0.26" />
          <stop offset="0.78" stopColor="#000" stopOpacity="0.2" />
          <stop offset="1" stopColor="#000" stopOpacity="0.14" />
        </linearGradient>
      </defs>
      {/* Tapered barrel */}
      <path
        d="M5.5 64V26.5L11.5 11h7L24.5 26.5V64Z"
        fill={`url(#${barrelId})`}
        stroke="rgba(0,0,0,0.12)"
        strokeWidth="0.6"
      />
      {/* Colored tip */}
      <path d="M11.5 11 14.2 3.4a.85.85 0 0 1 1.6 0L18.5 11Z" fill={color} />
      <path
        d="M11.5 11 14.2 3.4a.85.85 0 0 1 1.6 0L18.5 11Z"
        fill={`url(#${tipId})`}
      />
      {/* Ink band */}
      <rect fill={color} height="5.5" width="19" x="5.5" y="28.5" />
      <rect
        fill={`url(#${shadeId})`}
        height="5.5"
        width="19"
        x="5.5"
        y="28.5"
      />
    </svg>
  );
}

function HighlighterNib({ color }: { color: string }) {
  const uid = React.useId().replaceAll(':', '');
  const barrelId = `hb-${uid}`;
  const shadeId = `hs-${uid}`;
  const tipId = `ht-${uid}`;

  return (
    <svg aria-hidden fill="none" viewBox="0 0 30 64">
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={barrelId}
          x1="4"
          x2="26"
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="var(--ink-barrel-1)" />
          <stop offset="0.22" stopColor="var(--ink-barrel-3)" />
          <stop offset="0.58" stopColor="var(--ink-barrel-2)" />
          <stop offset="0.82" stopColor="var(--ink-barrel-4)" />
          <stop offset="0.92" stopColor="var(--ink-barrel-2)" />
          <stop offset="1" stopColor="var(--ink-barrel-5)" />
        </linearGradient>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={shadeId}
          x1="4"
          x2="26"
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="#000" stopOpacity="0.2" />
          <stop offset="0.22" stopColor="#fff" stopOpacity="0.24" />
          <stop offset="0.62" stopColor="#000" stopOpacity="0.04" />
          <stop offset="0.84" stopColor="#000" stopOpacity="0.22" />
          <stop offset="1" stopColor="#000" stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id={tipId} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity="0.16" />
          <stop offset="0.28" stopColor="#fff" stopOpacity="0.28" />
          <stop offset="0.8" stopColor="#000" stopOpacity="0.18" />
          <stop offset="1" stopColor="#000" stopOpacity="0.1" />
        </linearGradient>
      </defs>
      {/* Angled chisel felt tip */}
      <path d="M9.5 16.5V9.2L20.5 4.8v11.7Z" fill={color} />
      <path d="M9.5 16.5V9.2L20.5 4.8v11.7Z" fill={`url(#${tipId})`} />
      {/* Broad barrel */}
      <path
        d="M4.5 64V24l3.5-7.5h14l3.5 7.5V64Z"
        fill={`url(#${barrelId})`}
        stroke="rgba(0,0,0,0.12)"
        strokeWidth="0.6"
      />
      {/* Ink band */}
      <rect fill={color} height="6" width="21" x="4.5" y="27.5" />
      <rect fill={`url(#${shadeId})`} height="6" width="21" x="4.5" y="27.5" />
    </svg>
  );
}

function EraserNib() {
  const uid = React.useId().replaceAll(':', '');
  const barrelId = `eb-${uid}`;
  const rubberId = `er-${uid}`;
  const metalId = `em-${uid}`;

  return (
    <svg aria-hidden fill="none" viewBox="0 0 30 64">
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={barrelId}
          x1="5"
          x2="25"
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="var(--ink-barrel-1)" />
          <stop offset="0.24" stopColor="var(--ink-barrel-3)" />
          <stop offset="0.65" stopColor="var(--ink-barrel-2)" />
          <stop offset="0.88" stopColor="var(--ink-barrel-4)" />
          <stop offset="1" stopColor="var(--ink-barrel-5)" />
        </linearGradient>
        <linearGradient id={rubberId} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#e39ba6" />
          <stop offset="0.28" stopColor="#fbc7cf" />
          <stop offset="0.72" stopColor="#ee9eab" />
          <stop offset="1" stopColor="#d4818e" />
        </linearGradient>
        <linearGradient id={metalId} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#8e9198" />
          <stop offset="0.3" stopColor="#d9dbe0" />
          <stop offset="0.68" stopColor="#a7aab2" />
          <stop offset="1" stopColor="#777a82" />
        </linearGradient>
      </defs>
      {/* Rubber eraser tip */}
      <rect
        fill={`url(#${rubberId})`}
        height="17"
        rx="4"
        width="17"
        x="6.5"
        y="6.5"
      />
      {/* Metal ferrule */}
      <rect fill={`url(#${metalId})`} height="5" width="18.5" x="5.75" y="21" />
      {/* Sleeve */}
      <path
        d="M5.5 64V26h19v38Z"
        fill={`url(#${barrelId})`}
        stroke="rgba(0,0,0,0.12)"
        strokeWidth="0.6"
      />
    </svg>
  );
}

function LassoNib() {
  return (
    <svg
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth={1.6}
      viewBox="0 0 24 24"
    >
      <ellipse
        cx={12}
        cy={9.5}
        rx={7.25}
        ry={4.5}
        strokeDasharray="2.2 2.2"
        transform="rotate(-18 12 9.5)"
      />
      <path d="M8.5 14c-1.5 1.3-2 3-1 4.4 1 1.4 3.2 1.4 4.4.3" />
      <circle cx={12.2} cy={18.5} fill="currentColor" r={1.4} stroke="none" />
    </svg>
  );
}

function RulerGlyph({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.6}
      viewBox="0 0 24 24"
    >
      <rect
        height="8"
        rx="1.5"
        transform="rotate(-35 12 12)"
        width="20"
        x="2"
        y="8"
      />
      <path d="M7.5 13.5 9 15.5M11.5 10.5 13 12.5M15.5 7.5 17 9.5" />
    </svg>
  );
}

const previewRadius = (kind: InkToolKind, size: number) => {
  if (kind === 'eraser') return Math.min(6.5, Math.max(3, size / 4));
  if (kind === 'highlighter') return Math.min(6.5, Math.max(3, size / 3.6));

  return Math.min(5.5, Math.max(1.75, size * 1.15));
};

function BrushSizeDot({
  color,
  kind,
  size,
}: {
  color: string;
  kind: InkToolKind;
  size: number;
}) {
  const r = previewRadius(kind, size);

  if (kind === 'eraser') {
    return (
      <svg aria-hidden viewBox="0 0 16 16">
        <circle
          cx={8}
          cy={8}
          fill="none"
          r={r}
          stroke="currentColor"
          strokeWidth={1.4}
        />
      </svg>
    );
  }

  return (
    <svg aria-hidden viewBox="0 0 16 16">
      <circle
        cx={8}
        cy={8}
        fill={color}
        fillOpacity={kind === 'highlighter' ? 0.8 : 1}
        r={r}
      />
    </svg>
  );
}

function SwatchRow({
  brush,
  className,
  colors,
  onPick,
}: {
  brush: InkBrush;
  className?: string;
  colors: typeof INK_HIGHLIGHT_COLORS | typeof INK_PEN_COLORS;
  onPick: (color: string) => void;
}) {
  return colors.map((swatch) => (
    <button
      aria-label={swatch.label}
      aria-pressed={brush.color === swatch.value}
      className={cn(
        'size-5 shrink-0 rounded-full border border-black/10 transition-transform outline-none hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:ring-2 aria-pressed:ring-foreground/80 aria-pressed:ring-offset-2 aria-pressed:ring-offset-background dark:border-white/15',
        swatch.value === 'currentColor' && 'bg-foreground',
        className
      )}
      key={swatch.value}
      onClick={() => onPick(swatch.value)}
      onMouseDown={keepFocus}
      style={
        swatch.value === 'currentColor'
          ? undefined
          : { backgroundColor: swatch.value }
      }
      title={swatch.label}
      type="button"
    />
  ));
}

function InkSizeSlider({
  color,
  label,
  max,
  min,
  step,
  value,
  onChange,
}: {
  color: string;
  label: string;
  max: number;
  min: number;
  step: number;
  value: number;
  onChange: (size: number) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);
  const draggingRef = React.useRef(false);
  const pressedXRef = React.useRef(0);
  const [tracking, setTracking] = React.useState(false);
  const clamped = Math.min(max, Math.max(min, value));
  // Quadratic curve gives fine control at narrow editorial pen widths.
  const pct = Math.sqrt((clamped - min) / (max - min));
  const at = `calc(7px + ${pct} * (100% - 14px))`;
  const display = `${Number.isInteger(clamped) ? clamped : clamped.toFixed(1)}px`;

  const snap = (raw: number) => {
    const snapped = Math.round(raw / step) * step;

    return Math.min(max, Math.max(min, Math.round(snapped * 10) / 10));
  };

  const valueAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();

    if (!rect) return clamped;

    const usable = Math.max(1, rect.width - 14);
    const t = Math.min(1, Math.max(0, (clientX - rect.left - 7) / usable));

    return snap(min + (max - min) * t * t);
  };

  return (
    <div className="flex flex-col gap-1 px-0.5">
      <div className="flex items-center justify-between text-xs leading-none text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{display}</span>
      </div>
      <div
        ref={trackRef}
        aria-label={label}
        aria-valuemax={max}
        aria-valuemin={min}
        aria-valuenow={clamped}
        aria-valuetext={display}
        className="relative flex h-6 cursor-pointer touch-none items-center outline-none select-none before:absolute before:inset-x-0 before:-inset-y-1.5 focus-visible:[&_[data-slider-knob]]:ring-[3px] focus-visible:[&_[data-slider-knob]]:ring-ring/50"
        data-dragging={tracking || undefined}
        role="slider"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            event.preventDefault();
            onChange(snap(clamped + step));
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            event.preventDefault();
            onChange(snap(clamped - step));
          } else if (event.key === 'Home') {
            event.preventDefault();
            onChange(min);
          } else if (event.key === 'End') {
            event.preventDefault();
            onChange(max);
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setTracking(false);
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Pointer capture can throw on synthetic events.
          }
          draggingRef.current = true;
          pressedXRef.current = event.clientX;
          setTracking(false);
          onChange(valueAt(event.clientX));
        }}
        onPointerMove={(event) => {
          if (!draggingRef.current) return;
          if (Math.abs(event.clientX - pressedXRef.current) > 4) {
            setTracking(true);
          }
          onChange(valueAt(event.clientX));
        }}
        onPointerUp={() => {
          draggingRef.current = false;
          setTracking(false);
        }}
      >
        <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span
            className={cn(
              'absolute inset-y-0 left-0 rounded-full',
              !tracking && 'transition-[width] duration-200 ease-out'
            )}
            style={{
              backgroundColor: color === 'currentColor' ? undefined : color,
              width: at,
            }}
            data-adaptive={color === 'currentColor' ? 'true' : undefined}
          />
          {color === 'currentColor' && (
            <span
              className={cn(
                'absolute inset-y-0 left-0 rounded-full bg-foreground/80',
                !tracking && 'transition-[width] duration-200 ease-out'
              )}
              style={{ width: at }}
            />
          )}
        </span>
        <span
          className={cn(
            'pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-foreground/20 bg-background shadow-sm',
            !tracking && 'transition-[left] duration-200 ease-out'
          )}
          data-slider-knob=""
          style={{ left: at }}
        />
      </div>
    </div>
  );
}

type EyeDropperCtor = new () => {
  open: (options?: { signal?: AbortSignal }) => Promise<{ sRGBHex: string }>;
};

function InkTrashIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={cn('overflow-visible', className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.5}
      viewBox="0 0 16 16"
    >
      <path d="M4.9 7.5v3.9a2.3 2.3 0 0 0 2.3 2.3h1.6a2.3 2.3 0 0 0 2.3-2.3V7.5" />
      <g className="origin-[3.6px_5.6px] transition-transform duration-300 ease-[cubic-bezier(0.2,0.9,0.2,1.15)] [transform-box:view-box] group-hover:group-enabled:translate-x-[0.6px] group-hover:group-enabled:-translate-y-[1.1px] group-hover:group-enabled:-rotate-24 group-active:group-enabled:translate-x-[0.3px] group-active:group-enabled:-translate-y-[0.5px] group-active:group-enabled:-rotate-12 motion-reduce:transition-none">
        <path d="M3.5 5.6h9" />
        <path d="M6.8 5.6V4.5a1.2 1.2 0 0 1 1.2-1.2 1.2 1.2 0 0 1 1.2 1.2v1.1" />
      </g>
    </svg>
  );
}

function InkHexField({
  color,
  onPick,
}: {
  color: string;
  onPick: (hex: string) => void;
}) {
  const [draft, setDraft] = React.useState(
    HEX_COLOR.test(color) ? color : '#1a1a1a'
  );
  const [editing, setEditing] = React.useState(false);
  const displayValue = editing
    ? draft
    : HEX_COLOR.test(color)
      ? color
      : '#1a1a1a';
  const hasEyeDropper =
    typeof window !== 'undefined' &&
    typeof (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper ===
      'function';

  const pickWithEyeDropper = async () => {
    const Ctor = (window as unknown as { EyeDropper?: EyeDropperCtor })
      .EyeDropper;

    if (!Ctor) return;

    const controller = new AbortController();
    const cancel = () => controller.abort();

    window.addEventListener('blur', cancel, { once: true });
    try {
      const result = await new Ctor().open({ signal: controller.signal });
      const hex = normalizeHex(result.sRGBHex);

      if (hex) {
        setDraft(hex);
        onPick(hex);
      }
    } catch {
      // Cancelled by user or window blur.
    } finally {
      window.removeEventListener('blur', cancel);
    }
  };

  return (
    <div className="flex items-center gap-1.5 border-t border-border/70 pt-2">
      <span
        aria-hidden
        className="size-4 shrink-0 rounded-full border border-black/15 dark:border-white/15"
        style={{
          backgroundColor: color === 'currentColor' ? undefined : color,
        }}
      />
      <input
        aria-label="Custom hex color"
        className="h-7 w-24 rounded-md border bg-background px-2 font-mono text-xs tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        data-ink-hex-input=""
        maxLength={7}
        placeholder="#1a1a1a"
        spellCheck={false}
        type="text"
        value={displayValue}
        onBlur={() => {
          setEditing(false);
          const hex = normalizeHex(draft);

          if (hex) onPick(hex);
        }}
        onChange={(event) => {
          const next = event.currentTarget.value;

          setDraft(next);
          const hex = normalizeHex(next);

          if (hex) onPick(hex);
        }}
        onFocus={(event) => {
          setEditing(true);
          setDraft(HEX_COLOR.test(color) ? color : '#1a1a1a');
          event.currentTarget.select();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            const hex = normalizeHex(draft);

            if (hex) onPick(hex);
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            setEditing(false);
            event.currentTarget.blur();
          }
        }}
      />
      {hasEyeDropper && (
        <button
          aria-label="Pick color from screen"
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          title="Pick color from screen"
          type="button"
          onClick={() => void pickWithEyeDropper()}
          onMouseDown={keepFocus}
        >
          <PipetteIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function CustomColorTrigger({
  brush,
  className,
  colors,
  onOpen,
}: {
  brush: InkBrush;
  className?: string;
  colors: typeof INK_HIGHLIGHT_COLORS | typeof INK_PEN_COLORS;
  onOpen: () => void;
}) {
  const isCustom = !colors.some((swatch) => swatch.value === brush.color);

  return (
    <button
      aria-label="Custom color"
      className={cn(
        'relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[conic-gradient(#f43f5e,#f59e0b,#22c55e,#06b6d4,#6366f1,#d946ef,#f43f5e)] transition-transform outline-none hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[custom=true]:ring-2 data-[custom=true]:ring-foreground/80 data-[custom=true]:ring-offset-2 data-[custom=true]:ring-offset-background',
        className
      )}
      data-custom={isCustom ? 'true' : 'false'}
      title="Custom color"
      type="button"
      onClick={onOpen}
      onMouseDown={keepFocus}
    >
      {isCustom && (
        <span
          className="size-2.5 rounded-full border border-background"
          style={{ backgroundColor: brush.color }}
        />
      )}
    </button>
  );
}

type EraseTool = Extract<InkTool, { type: 'erase' }>;

const patchEraserTool = (
  editor: Editor,
  patch: Partial<Omit<EraseTool, 'type'>>
) => {
  const current = getPluginViewStore(editor, InkPlugin).get('tool');

  if (current?.type !== 'erase') return;
  inkSetTool(editor, {
    mode: patch.mode ?? current.mode,
    only: patch.only ?? current.only,
    size: patch.size ?? current.size,
    type: 'erase',
  });
};

type PickedMarkKind = 'highlighter' | 'mixed' | 'pen';

type InkDockMarksSnapshot = Readonly<{
  hasDigitized: boolean;
  ownLiveCount: number;
  pickedCommonColor: string | null;
  pickedCommonSizeIndex: number | null;
  pickedDeletable: readonly string[];
  pickedDigitized: readonly string[];
  pickedHighlighterIds: readonly string[];
  pickedKind: PickedMarkKind;
  pickedLive: readonly string[];
  pickedPenIds: readonly string[];
  pickedShown: readonly string[];
}>;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const sameInkDockMarks = (a: InkDockMarksSnapshot, b: InkDockMarksSnapshot) =>
  a.hasDigitized === b.hasDigitized &&
  a.ownLiveCount === b.ownLiveCount &&
  a.pickedCommonColor === b.pickedCommonColor &&
  a.pickedCommonSizeIndex === b.pickedCommonSizeIndex &&
  a.pickedKind === b.pickedKind &&
  sameIds(a.pickedDeletable, b.pickedDeletable) &&
  sameIds(a.pickedDigitized, b.pickedDigitized) &&
  sameIds(a.pickedHighlighterIds, b.pickedHighlighterIds) &&
  sameIds(a.pickedLive, b.pickedLive) &&
  sameIds(a.pickedPenIds, b.pickedPenIds) &&
  sameIds(a.pickedShown, b.pickedShown);

function InkFlyoutSwitchRow({
  checked,
  className,
  dataSlot,
  icon,
  label,
  title,
  onToggle,
}: {
  checked: boolean;
  className?: string;
  dataSlot: string;
  icon: React.ReactNode;
  label: string;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      aria-pressed={checked}
      className={cn(
        'flex h-8 items-center justify-between gap-3 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:text-accent-foreground',
        className
      )}
      data-slot={dataSlot}
      onClick={onToggle}
      onMouseDown={keepFocus}
      title={title}
      type="button"
    >
      <span className="flex items-center gap-1.5">
        {icon}
        {label}
      </span>
      <span
        aria-hidden
        className={cn(
          'flex h-4 w-7 shrink-0 items-center rounded-full bg-input p-0.5 transition-colors',
          checked && 'bg-primary'
        )}
      >
        <span
          className={cn(
            'size-3 rounded-full bg-background shadow-sm transition-transform',
            checked && 'translate-x-3'
          )}
        />
      </span>
    </button>
  );
}

function InkLassoBar({
  canEdit,
  hasSendHandler,
  marks,
  sentFlash,
  onSendLive,
}: {
  canEdit: boolean;
  hasSendHandler: boolean;
  marks: InkDockMarksSnapshot;
  sentFlash: boolean;
  onSendLive: () => void;
}) {
  const editor = useEditor();
  const palette =
    marks.pickedKind === 'highlighter' ? INK_HIGHLIGHT_COLORS : INK_PEN_COLORS;
  const presetSizes =
    marks.pickedKind === 'highlighter' ? INK_HIGHLIGHT_SIZES : INK_PEN_SIZES;

  const recolor = (color: string) => {
    if (!canEdit || marks.pickedDeletable.length === 0) return;
    editor.update((tx) => {
      inkUpdateMarks(tx, marks.pickedDeletable, {
        brush: { color },
      });
    });
  };

  const resize = (index: 0 | 1 | 2) => {
    if (!canEdit || marks.pickedDeletable.length === 0) return;
    editor.update((tx) => {
      if (marks.pickedPenIds.length > 0) {
        inkUpdateMarks(tx, marks.pickedPenIds, {
          brush: { size: INK_PEN_SIZES[index] },
        });
      }
      if (marks.pickedHighlighterIds.length > 0) {
        inkUpdateMarks(tx, marks.pickedHighlighterIds, {
          brush: { size: INK_HIGHLIGHT_SIZES[index] },
        });
      }
    });
  };

  const duplicate = () => {
    if (!canEdit || marks.pickedDeletable.length === 0) return;

    let created: string[] = [];

    editor.update((tx) => {
      created = inkDuplicateMarks(tx, marks.pickedDeletable);
    });
    if (created.length > 0) inkSetPicked(editor, created);
  };

  const remove = () => {
    if (!canEdit) return;
    const shown = new Set(inkShownMarks(editor).map((mark) => mark.id));
    const ids = getPluginViewStore(editor, InkPlugin)
      .get('picked')
      .filter((id) => shown.has(id) && inkCanRemoveMark(editor, id));

    if (ids.length === 0) return;
    editor.update((tx) => {
      inkRemove(tx, ids);
      inkSetPicked(editor, []);
    });
  };

  const bringBack = () => {
    if (marks.pickedDigitized.length === 0 || !canEdit) return;
    editor.update((tx) => {
      inkSetDigitized(tx, marks.pickedDigitized, false);
    });
    inkSetPicked(editor, []);
  };

  return (
    <div
      className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border bg-background/95 p-1 ps-2.5 shadow-md backdrop-blur-md"
      data-ink-lasso-actions=""
    >
      <span
        aria-live="polite"
        className="pe-1 text-xs font-medium text-muted-foreground tabular-nums"
      >
        {marks.pickedShown.length + marks.pickedDigitized.length} selected
      </span>
      {marks.pickedShown.length > 0 && (
        <>
          {hasSendHandler && marks.pickedLive.length > 0 && (
            <Button
              disabled={!canEdit}
              onClick={onSendLive}
              onMouseDown={keepFocus}
              size="sm"
            >
              {sentFlash ? (
                <CheckIcon className="me-1.5 size-3.5" />
              ) : (
                <PlateAiIcon className="me-1.5 size-3.5" />
              )}
              {sentFlash ? 'Sent' : 'Send'}
            </Button>
          )}
          {marks.pickedDeletable.length > 0 && (
            <>
              <div
                aria-label="Recolor selected ink"
                className="flex items-center gap-1 px-1"
                role="group"
              >
                {palette.map((swatch) => (
                  <button
                    aria-label={`Color ${swatch.label}`}
                    aria-pressed={marks.pickedCommonColor === swatch.value}
                    className="extend-touch-target size-4 rounded-full border border-border/80 transition-transform outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:ring-2 aria-pressed:ring-foreground/80 aria-pressed:ring-offset-1 aria-pressed:ring-offset-background [@media(hover:hover)_and_(pointer:fine)]:hover:scale-110"
                    disabled={!canEdit}
                    key={swatch.value}
                    onClick={() => recolor(swatch.value)}
                    onMouseDown={keepFocus}
                    style={{ background: swatch.value }}
                    title={`Recolor ${swatch.label}`}
                    type="button"
                  />
                ))}
              </div>
              <div
                aria-label="Width of selected ink"
                className="flex items-center gap-0.5"
                role="group"
              >
                {([0, 1, 2] as const).map((idx) => (
                  <button
                    aria-label={`Set width ${SIZE_NAMES[idx][0]}`}
                    aria-pressed={marks.pickedCommonSizeIndex === idx}
                    className="extend-touch-target h-6 rounded px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                    disabled={!canEdit}
                    key={presetSizes[idx]}
                    onClick={() => resize(idx)}
                    onMouseDown={keepFocus}
                    title={`Width ${SIZE_NAMES[idx][0]}`}
                    type="button"
                  >
                    {SIZE_NAMES[idx][1]}
                  </button>
                ))}
              </div>
              <Button
                aria-label="Duplicate selected ink"
                disabled={!canEdit}
                onClick={duplicate}
                onMouseDown={keepFocus}
                size="icon-sm"
                title="Duplicate selected ink"
                variant="ghost"
              >
                <CopyIcon className="size-3.5" />
              </Button>
              <Button
                className="group"
                disabled={!canEdit}
                onClick={remove}
                onMouseDown={keepFocus}
                size="sm"
                variant="ghost"
              >
                <InkTrashIcon className="me-1.5 size-3.5" />
                Delete
              </Button>
            </>
          )}
        </>
      )}
      {marks.pickedDigitized.length > 0 && (
        <Button
          disabled={!canEdit}
          onClick={bringBack}
          onMouseDown={keepFocus}
          size="sm"
          variant="outline"
        >
          <RotateCcw className="me-1.5 size-3.5" />
          Bring back
        </Button>
      )}
      <Button
        aria-label="Clear pick"
        onClick={() => inkSetPicked(editor, [])}
        onMouseDown={keepFocus}
        size="icon-sm"
        title="Clear pick"
        variant="ghost"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

const patchDrawBrush = (editor: Editor, patch: Partial<InkBrush>) => {
  const current = getPluginViewStore(editor, InkPlugin).get('tool');

  if (current?.type !== 'draw') return;
  inkSetTool(editor, { brush: { ...current.brush, ...patch }, type: 'draw' });
};

function InkBrushFlyout({
  activeKind,
  anchor,
  editableRef,
  flyoutByKeyboardRef,
  flyoutCloseRef,
  flyoutRef,
  open,
  pill,
  tool,
  onClose,
  onOpenChange,
  onPickLaser,
}: {
  activeKind: InkToolKind | null;
  anchor: HTMLElement | null;
  editableRef: React.RefObject<HTMLElement | null>;
  flyoutByKeyboardRef: React.RefObject<boolean>;
  flyoutCloseRef: React.RefObject<FlyoutClose | null>;
  flyoutRef: React.RefObject<HTMLDivElement | null>;
  open: boolean;
  pill: HTMLDivElement | null;
  tool: InkTool | null;
  onClose: (reason: FlyoutClose) => void;
  onOpenChange: (open: boolean) => void;
  onPickLaser: () => void;
}) {
  const editor = useEditor();
  const fingerDraws = useViewStore(InkPlugin, (state) => state.fingerDraws);
  const rulerVisible = useViewStore(InkPlugin, (state) => state.ruler.visible);
  const activeBrush = tool?.type === 'draw' ? tool.brush : null;
  const hasBrushOptions =
    activeKind === 'pen' ||
    activeKind === 'highlighter' ||
    activeKind === 'eraser';
  const colors =
    activeKind === 'highlighter' ? INK_HIGHLIGHT_COLORS : INK_PEN_COLORS;
  const sizes =
    activeKind === 'eraser'
      ? INK_ERASER_SIZES
      : activeKind === 'highlighter'
        ? INK_HIGHLIGHT_SIZES
        : INK_PEN_SIZES;
  const currentSize = tool?.type === 'erase' ? tool.size : activeBrush?.size;
  const setSize = (size: number) => {
    if (tool?.type === 'erase') patchEraserTool(editor, { size });
    else patchDrawBrush(editor, { size });
  };

  return (
    <FloatingPopover
      insideElement={pill}
      onOpenChange={onOpenChange}
      open={open}
    >
      <FloatingPopoverAnchor element={anchor} />
      <FloatingPopoverContent
        className="w-52 rounded-2xl p-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_2px_6px_rgba(0,0,0,0.08),0_10px_24px_rgba(0,0,0,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_4px_12px_rgba(0,0,0,0.45),0_12px_28px_rgba(0,0,0,0.35)]"
        data-ink-brush-flyout=""
        onFinalFocus={(event) => {
          event.preventDefault();

          const reason = flyoutCloseRef.current;

          flyoutCloseRef.current = null;
          if (reason === 'escape') {
            const layer = editorContainerOf(
              editableRef.current
            )?.querySelector<HTMLElement>('[data-ink-layer]');

            layer?.focus({ preventScroll: true });
          }
        }}
        onInitialFocus={(event) => {
          if (!flyoutByKeyboardRef.current) event.preventDefault();
        }}
        ref={flyoutRef}
        side="top"
        sideOffset={10}
      >
        {activeKind && (
          <div className="flex flex-col gap-2">
            {hasBrushOptions && (
              <>
                <InkSizeSlider
                  color={activeBrush?.color ?? 'currentColor'}
                  label={activeKind === 'eraser' ? 'Eraser size' : 'Size'}
                  max={SIZE_RANGES[activeKind].max}
                  min={SIZE_RANGES[activeKind].min}
                  step={SIZE_RANGES[activeKind].step}
                  value={currentSize ?? sizes[1]}
                  onChange={setSize}
                />
                <div
                  aria-label={activeKind === 'eraser' ? 'Eraser size' : 'Width'}
                  className="grid grid-cols-3 gap-1"
                  role="group"
                >
                  {sizes.map((size, index) => (
                    <button
                      aria-label={SIZE_NAMES[index][0]}
                      aria-pressed={currentSize === size}
                      className="flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:size-3.5"
                      key={size}
                      onClick={() => {
                        setSize(size);
                        onClose('pick');
                      }}
                      onMouseDown={keepFocus}
                      title={`${SIZE_NAMES[index][0]} (${size}px)`}
                      type="button"
                    >
                      <BrushSizeDot
                        color={activeBrush?.color ?? 'currentColor'}
                        kind={activeKind}
                        size={size}
                      />
                      {SIZE_NAMES[index][1]}
                    </button>
                  ))}
                </div>
                {activeKind === 'pen' && activeBrush && (
                  <div
                    aria-label="Pen style"
                    className="grid grid-cols-3 gap-1"
                    data-slot="ink-pen-style-toggle"
                    role="group"
                  >
                    {INK_PEN_STYLES.map((item) => (
                      <button
                        aria-pressed={
                          (activeBrush.style ?? 'solid') === item.value
                        }
                        className="flex h-7 items-center justify-center rounded-md px-1 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                        key={item.value}
                        onClick={() =>
                          patchDrawBrush(editor, { style: item.value })
                        }
                        onMouseDown={keepFocus}
                        type="button"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
                {activeKind === 'eraser' && tool?.type === 'erase' && (
                  <>
                    <div
                      aria-label="Eraser mode"
                      className="grid grid-cols-2 gap-1"
                      data-slot="ink-eraser-mode-toggle"
                      role="group"
                    >
                      {(
                        [
                          ['stroke', 'Whole'],
                          ['partial', 'Partial'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          aria-pressed={(tool.mode ?? 'stroke') === mode}
                          className="flex h-7 items-center justify-center rounded-md px-2 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                          key={mode}
                          onClick={() => patchEraserTool(editor, { mode })}
                          onMouseDown={keepFocus}
                          type="button"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      aria-pressed={tool.only === 'highlighter'}
                      className="flex h-7 items-center justify-between rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                      data-slot="ink-eraser-highlighter-only"
                      onClick={() =>
                        patchEraserTool(editor, {
                          only:
                            tool.only === 'highlighter' ? 'all' : 'highlighter',
                        })
                      }
                      onMouseDown={keepFocus}
                      type="button"
                    >
                      <span>Highlights only</span>
                      <span>{tool.only === 'highlighter' ? 'On' : 'Off'}</span>
                    </button>
                  </>
                )}
                {activeBrush && (
                  <>
                    <div
                      aria-label="Colors"
                      className="flex items-center gap-2 px-0.5 pt-0.5 sm:hidden"
                      role="group"
                    >
                      <SwatchRow
                        brush={activeBrush}
                        className="size-6"
                        colors={colors}
                        onPick={(color) => patchDrawBrush(editor, { color })}
                      />
                    </div>
                    <InkHexField
                      color={activeBrush.color}
                      onPick={(color) => patchDrawBrush(editor, { color })}
                    />
                  </>
                )}
              </>
            )}
            <InkFlyoutSwitchRow
              checked={rulerVisible}
              className="sm:hidden"
              dataSlot="ink-ruler-toggle-mobile"
              icon={<RulerGlyph className="size-4" />}
              label="Ruler"
              title="Ruler (R)"
              onToggle={() => inkSetRuler(editor, { visible: !rulerVisible })}
            />
            <button
              aria-pressed={activeKind === 'laser'}
              className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground sm:hidden"
              data-slot="ink-laser-tool-mobile"
              onClick={onPickLaser}
              onMouseDown={keepFocus}
              title="Laser (K)"
              type="button"
            >
              <ZapIcon className="size-4" />
              Laser pointer
            </button>
            <InkFlyoutSwitchRow
              checked={fingerDraws}
              dataSlot="ink-finger-draws-toggle"
              icon={<HandIcon className="size-4" />}
              label="Finger draws"
              title="Let finger touches draw instead of scrolling"
              onToggle={() => inkSetFingerDraws(editor, !fingerDraws)}
            />
          </div>
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

function InkToolPill({
  activeKind,
  canEdit,
  collapsed,
  digitizedMode,
  expandedRowRef,
  hasApproveHandler,
  hasDigitized,
  hasSendHandler,
  ownLiveCount,
  sentFlash,
  setOptionsEl,
  setPill,
  showFlyout,
  tool,
  onApprove,
  onCollapse,
  onCycleDigitizedMode,
  onDoneClick,
  onDonePointerDown,
  onExpand,
  onOpenCustomColor,
  onSelectTool,
  onSendOwn,
  onToggleFlyout,
}: {
  activeKind: InkToolKind;
  canEdit: boolean;
  collapsed: boolean;
  digitizedMode: InkDigitizedMode;
  expandedRowRef: React.RefObject<HTMLDivElement | null>;
  hasApproveHandler: boolean;
  hasDigitized: boolean;
  hasSendHandler: boolean;
  ownLiveCount: number;
  sentFlash: boolean;
  setOptionsEl: React.Dispatch<React.SetStateAction<HTMLButtonElement | null>>;
  setPill: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
  showFlyout: boolean;
  tool: InkTool;
  onApprove: () => void;
  onCollapse: () => void;
  onCycleDigitizedMode: () => void;
  onDoneClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDonePointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onExpand: () => void;
  onOpenCustomColor: () => void;
  onSelectTool: (
    kind: InkToolKind,
    byKeyboard: boolean,
    anchor: HTMLElement | null
  ) => void;
  onSendOwn: () => void;
  onToggleFlyout: (byKeyboard: boolean, anchor: HTMLElement | null) => void;
}) {
  const editor = useEditor();
  const prefs = useInkBrushPrefs();
  const rulerVisible = useViewStore(InkPlugin, (state) => state.ruler.visible);
  const activeBrush = tool.type === 'draw' ? tool.brush : null;
  const hasBrushOptions = activeKind !== 'lasso' && activeKind !== 'laser';
  const colors =
    activeKind === 'highlighter' ? INK_HIGHLIGHT_COLORS : INK_PEN_COLORS;
  const sizes =
    activeKind === 'eraser'
      ? INK_ERASER_SIZES
      : activeKind === 'highlighter'
        ? INK_HIGHLIGHT_SIZES
        : INK_PEN_SIZES;
  const currentSize = tool.type === 'erase' ? tool.size : activeBrush?.size;
  const tools = [
    {
      icon: <PenNib color={prefs.pen.color} />,
      kind: 'pen',
      label: 'Pen',
      shortcut: 'P',
    },
    {
      icon: <HighlighterNib color={prefs.highlighter.color} />,
      kind: 'highlighter',
      label: 'Highlighter',
      shortcut: 'H',
    },
    { icon: <EraserNib />, kind: 'eraser', label: 'Eraser', shortcut: 'E' },
    { icon: <LassoNib />, kind: 'lasso', label: 'Lasso', shortcut: 'L' },
    { icon: <ZapIcon />, kind: 'laser', label: 'Laser', shortcut: 'K' },
  ] as const;
  const activeIcon = tools.find((item) => item.kind === activeKind)?.icon;

  return (
    <Toolbar
      aria-label="Ink tools"
      className={cn(
        'pointer-events-auto relative h-11 max-w-full min-w-0 items-center overflow-x-auto overflow-y-hidden rounded-full border border-border/80 bg-background bg-linear-to-b from-background to-muted/40 p-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.75),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.09)] transition-[width] duration-[440ms] ease-[cubic-bezier(0.22,0.9,0.16,1)] [scrollbar-width:none] motion-reduce:transition-none [&::-webkit-scrollbar]:hidden dark:bg-card dark:from-card dark:to-background/95 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_2px_8px_rgba(0,0,0,0.4),0_8px_20px_rgba(0,0,0,0.3)]',
        '[--ink-barrel-1:#d4d2ce] [--ink-barrel-2:#f4f3f0] [--ink-barrel-3:#ffffff] [--ink-barrel-4:#dedcd8] [--ink-barrel-5:#c5c3be] dark:[--ink-barrel-1:#323238] dark:[--ink-barrel-2:#4a4a52] dark:[--ink-barrel-3:#5a5a64] dark:[--ink-barrel-4:#3b3b42] dark:[--ink-barrel-5:#28282d]',
        collapsed && 'justify-center'
      )}
      data-ink-dock=""
      data-state={collapsed ? 'collapsed' : 'expanded'}
      ref={setPill}
    >
      <div
        aria-hidden={!collapsed || undefined}
        className={cn(
          'absolute inset-0 z-10 flex items-center justify-center transition-[opacity,filter] duration-200 ease-out motion-reduce:transition-none',
          collapsed
            ? 'pointer-events-auto opacity-100 blur-0'
            : 'pointer-events-none opacity-0 blur-[6px]'
        )}
        inert={!collapsed || undefined}
      >
        <ToolbarButton
          aria-label="Expand ink tools"
          className={cn(
            'size-11 rounded-full p-0 hover:bg-transparent',
            activeKind === 'lasso' || activeKind === 'laser'
              ? 'items-center justify-center [&_svg]:size-5!'
              : 'items-end justify-center overflow-hidden [&_svg]:h-10! [&_svg]:w-6! [&_svg]:translate-y-1.5 [&_svg]:transition-transform [&_svg]:duration-200 hover:[&_svg]:translate-y-0.5'
          )}
          onClick={onExpand}
          tooltip="Expand ink tools"
        >
          {activeIcon}
        </ToolbarButton>
      </div>

      <div
        aria-hidden={collapsed || undefined}
        className={cn(
          'flex h-full w-max shrink-0 items-center gap-0.5 px-1 transition-[opacity,filter,transform] ease-[cubic-bezier(0.22,0.9,0.16,1)] motion-reduce:transition-none sm:gap-1 sm:px-2.5',
          collapsed
            ? 'pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 scale-[0.92] opacity-0 blur-[6px] duration-200'
            : 'relative scale-100 opacity-100 blur-0 delay-75 duration-[340ms]'
        )}
        inert={collapsed || undefined}
        ref={expandedRowRef}
      >
        <div className="flex h-full items-end gap-0 overflow-hidden sm:gap-0.5 sm:px-0.5">
          {tools.map((item) => (
            <ToolbarButton
              aria-label={item.label}
              className={cn(
                item.kind === 'lasso' || item.kind === 'laser'
                  ? 'my-auto size-7 rounded-full p-0 aria-pressed:bg-muted/80 sm:size-8 [&_svg]:size-4.5!'
                  : 'h-11 w-7 items-end justify-center overflow-hidden rounded-none bg-transparent p-0 hover:bg-transparent aria-pressed:bg-transparent sm:w-8 [&_svg]:h-11! [&_svg]:w-6! [&_svg]:translate-y-2.5 [&_svg]:drop-shadow-[0_1px_1px_rgba(0,0,0,0.14)] [&_svg]:transition-[transform,filter] [&_svg]:duration-300 [&_svg]:ease-[cubic-bezier(0.175,0.885,0.32,1.1)] hover:[&_svg]:translate-y-1 aria-pressed:[&_svg]:translate-y-0 aria-pressed:[&_svg]:drop-shadow-[0_4px_6px_rgba(0,0,0,0.22)] motion-reduce:[&_svg]:transition-none sm:[&_svg]:w-6.5!',
                item.kind === 'laser' &&
                  activeKind !== 'laser' &&
                  'max-sm:hidden'
              )}
              key={item.kind}
              onClick={(event) =>
                onSelectTool(item.kind, event.detail === 0, event.currentTarget)
              }
              pressed={activeKind === item.kind}
              tooltip={`${item.label} (${item.shortcut})`}
            >
              {item.icon}
            </ToolbarButton>
          ))}
          <ToolbarButton
            aria-label="Ruler"
            className="my-auto size-8 rounded-full p-0 aria-pressed:bg-muted/80 max-sm:hidden [&_svg]:size-4.5!"
            data-slot="ink-ruler-toggle"
            onClick={() => inkSetRuler(editor, { visible: !rulerVisible })}
            pressed={rulerVisible}
            tooltip="Ruler (R)"
          >
            <RulerGlyph />
          </ToolbarButton>
        </div>

        <div aria-hidden className="h-5 w-px shrink-0 bg-border/80 sm:mx-0.5" />
        <div className="flex items-center justify-between gap-1.5 sm:w-[13.5rem]">
          {activeBrush ? (
            <div className="hidden items-center gap-1.5 px-1 sm:flex">
              <div
                aria-label="Colors"
                className="flex items-center gap-1.5"
                role="group"
              >
                <SwatchRow
                  brush={activeBrush}
                  colors={colors}
                  onPick={(color) => patchDrawBrush(editor, { color })}
                />
              </div>
              <CustomColorTrigger
                brush={activeBrush}
                colors={colors}
                onOpen={onOpenCustomColor}
              />
            </div>
          ) : (
            <span className="hidden px-1.5 text-xs text-muted-foreground sm:inline">
              {activeKind === 'eraser'
                ? 'Drag over ink to erase'
                : activeKind === 'laser'
                  ? 'Drag to point (fades)'
                  : 'Circle ink to select'}
            </span>
          )}
          <ToolbarButton
            aria-expanded={showFlyout}
            aria-label={hasBrushOptions ? 'Brush options' : 'Ink options'}
            className="size-7 rounded-full p-0 sm:size-8 [&_svg]:size-4.5! sm:[&_svg]:size-5!"
            onClick={(event) =>
              onToggleFlyout(event.detail === 0, event.currentTarget)
            }
            pressed={showFlyout}
            ref={setOptionsEl}
            tooltip={hasBrushOptions ? 'Brush options ([ / ])' : 'Ink options'}
          >
            {hasBrushOptions ? (
              <BrushSizeDot
                color={activeBrush?.color ?? 'currentColor'}
                kind={activeKind}
                size={currentSize ?? sizes[1]}
              />
            ) : (
              <SlidersHorizontalIcon className="size-4!" />
            )}
          </ToolbarButton>
        </div>

        <div aria-hidden className="h-5 w-px shrink-0 bg-border/80 sm:mx-0.5" />
        {hasDigitized && (
          <ToolbarButton
            aria-label={`Addressed ink: ${DIGITIZED_MODE_LABELS[digitizedMode]}`}
            className="h-8 gap-1 rounded-full px-2 max-sm:size-7 max-sm:gap-0 max-sm:p-0"
            data-digitized-mode={digitizedMode}
            data-slot="ink-dim-toggle"
            onClick={onCycleDigitizedMode}
            pressed={digitizedMode !== 'hide'}
            tooltip={DIGITIZED_MODE_TOOLTIPS[digitizedMode]}
          >
            {digitizedMode === 'hide' ? (
              <EyeOffIcon />
            ) : (
              <EyeIcon
                className={cn(digitizedMode === 'dim' && 'opacity-50')}
              />
            )}
            <span className="text-xs font-medium max-sm:sr-only">
              {DIGITIZED_MODE_LABELS[digitizedMode]}
            </span>
          </ToolbarButton>
        )}
        {hasApproveHandler && (
          <ToolbarButton
            aria-label="Approve answers"
            className="h-8 gap-1 rounded-full px-2 max-sm:size-7 max-sm:gap-0 max-sm:p-0"
            data-slot="ink-approve-button"
            disabled={!canEdit}
            onClick={onApprove}
            tooltip="Approve answers"
          >
            <CheckCheckIcon />
            <span className="text-xs font-medium max-sm:sr-only">Approve</span>
          </ToolbarButton>
        )}
        {hasSendHandler && (
          <ToolbarButton
            aria-label={sentFlash ? 'Ink sent to agent' : 'Send ink to agent'}
            className="h-8 gap-1 rounded-full bg-primary px-2 text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground disabled:bg-transparent disabled:text-muted-foreground max-[359px]:size-7 max-[359px]:gap-0 max-[359px]:p-0 sm:px-2.5"
            data-slot="ink-send-button"
            data-state={sentFlash ? 'sent' : undefined}
            disabled={!canEdit || ownLiveCount === 0}
            onClick={onSendOwn}
            tooltip="Send your ink to agent"
          >
            {sentFlash ? <CheckIcon /> : <PlateAiIcon />}
            <span className="text-xs font-medium max-[359px]:sr-only">
              {sentFlash ? 'Sent' : 'Send'}
            </span>
          </ToolbarButton>
        )}
        <ToolbarButton
          className="size-7 rounded-full p-0 sm:size-8"
          onClick={onCollapse}
          tooltip="Collapse ink tools"
        >
          <ChevronDownIcon />
        </ToolbarButton>
        <ToolbarButton
          className="h-8 gap-0 rounded-full px-1.5 sm:gap-1 sm:px-2"
          onClick={onDoneClick}
          onPointerDown={onDonePointerDown}
          tooltip="Done"
        >
          <CheckIcon className="hidden sm:block" />
          <span className="text-xs font-medium">Done</span>
        </ToolbarButton>
      </div>
    </Toolbar>
  );
}

/**
 * The floating ink dock at the bottom of a view: Pen, Highlighter, Eraser and
 * Lasso with remembered brushes, color swatches, a width flyout, lasso actions,
 * an addressed-ink mode cycle, 1-tap non-blocking Send to an agent, and an
 * Approve action when the host registers one.
 */
function createEditableRef(
  editor: Editor
): React.RefObject<HTMLDivElement | null> {
  const ref = { current: null } as React.RefObject<HTMLDivElement | null>;
  Object.defineProperty(ref, 'current', {
    configurable: true,
    enumerable: true,
    get() {
      const el = getEditableElement(editor);
      return typeof HTMLDivElement !== 'undefined' &&
        el instanceof HTMLDivElement
        ? el
        : null;
    },
  });
  return ref;
}

export function InkDock() {
  const editor = useEditor();
  const editableRef = React.useMemo(() => createEditableRef(editor), [editor]);
  const owner = editor;
  const hasSendHandler = useHasHandler(inkSendSlots, owner);
  const hasApproveHandler = useHasHandler(inkApproveSlots, owner);
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const digitizedMode = useViewStore(InkPlugin, (state) => state.digitizedMode);
  const picked = useViewStore(InkPlugin, (state) => state.picked);
  const canEdit = useEditorSelector((current) => {
    if (current.readOnly) return false;
    const authoredView = hasPlugin(current, AuthoredPlugin)
      ? plateAuthoredView(current)
      : null;

    return !(
      authoredView !== null &&
      (authoredView.mode === 'accepted' || authoredView.mode === 'original')
    );
  }, {});

  const marks = useEditorSelector(
    (current): InkDockMarksSnapshot => {
      const allMarks = inkMarks(current);
      const shownMarks = inkShownMarks(current);
      const liveMarks = inkLiveMarks(current);
      const shownById = new Map(shownMarks.map((mark) => [mark.id, mark]));
      const live = new Set(liveMarks.map((mark) => mark.id));
      const shownIds: string[] = [];
      const liveIds: string[] = [];
      const deletableIds: string[] = [];
      const digitizedIds: string[] = [];
      const highlighterIds: string[] = [];
      const penIds: string[] = [];
      let commonColor: string | null = null;
      let colorSeen = false;
      let commonSizeIndex: number | null = null;
      let sizeSeen = false;

      for (const id of picked) {
        const shownMark = shownById.get(id);

        if (shownMark) {
          shownIds.push(id);
          if (live.has(id)) liveIds.push(id);
          if (inkCanRemoveMark(current, id)) {
            deletableIds.push(id);
            const isHighlighter = shownMark.brush.opacity < 1;

            if (isHighlighter) highlighterIds.push(id);
            else penIds.push(id);

            if (!colorSeen) {
              colorSeen = true;
              commonColor = shownMark.brush.color;
            } else if (commonColor !== shownMark.brush.color) {
              commonColor = null;
            }

            const tiers: readonly number[] = isHighlighter
              ? INK_HIGHLIGHT_SIZES
              : INK_PEN_SIZES;
            const sizeIdx = tiers.indexOf(shownMark.brush.size);

            if (!sizeSeen) {
              sizeSeen = true;
              commonSizeIndex = sizeIdx === -1 ? null : sizeIdx;
            } else if (commonSizeIndex !== sizeIdx) {
              commonSizeIndex = null;
            }
          }
        } else if (inkMark(current, id)) {
          digitizedIds.push(id);
        }
      }

      const pickedKind: PickedMarkKind =
        highlighterIds.length > 0 && penIds.length > 0
          ? 'mixed'
          : highlighterIds.length > 0
            ? 'highlighter'
            : 'pen';

      return {
        hasDigitized: allMarks.length > shownMarks.length,
        ownLiveCount: liveMarks.filter((mark) => mark.author === current.userId)
          .length,
        pickedCommonColor: commonColor,
        pickedCommonSizeIndex: commonSizeIndex,
        pickedDeletable: deletableIds,
        pickedDigitized: digitizedIds,
        pickedHighlighterIds: highlighterIds,
        pickedKind,
        pickedLive: liveIds,
        pickedPenIds: penIds,
        pickedShown: shownIds,
      };
    },
    {
      equalityFn: sameInkDockMarks,
    }
  );

  const [collapsed, setCollapsed] = React.useState(false);
  const expandedRowRef = React.useRef<HTMLDivElement | null>(null);
  const expandedWidthRef = React.useRef<number | null>(null);
  const morphReadyRef = React.useRef(false);
  const [flyoutOpen, setFlyoutOpen] = React.useState(false);
  const [sentFlash, setSentFlash] = React.useState(false);
  const sentFlashTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const [pill, setPill] = React.useState<HTMLDivElement | null>(null);
  const [optionsEl, setOptionsEl] = React.useState<HTMLButtonElement | null>(
    null
  );
  const [flyoutAnchor, setFlyoutAnchor] = React.useState<HTMLElement | null>(
    null
  );
  const dockWrapperRef = React.useRef<HTMLDivElement | null>(null);
  const flyoutRef = React.useRef<HTMLDivElement | null>(null);
  const flyoutCloseRef = React.useRef<FlyoutClose | null>(null);
  const flyoutByKeyboardRef = React.useRef(false);
  const donePointerTypeRef = React.useRef('');
  const pendingExitFocusRef = React.useRef(false);
  const userMutedDimRef = React.useRef(false);

  const activeTool = tool && canEdit && !hidden ? tool : null;
  const activeKind = activeTool ? classifyInkToolKind(activeTool) : null;
  const showTools = activeKind !== null;
  const showFlyout = flyoutOpen && showTools && !collapsed;

  useYieldFloatingToolbar(showTools, { mode: 'all' });

  React.useLayoutEffect(() => {
    const row = expandedRowRef.current;
    const bar = row?.parentElement;

    if (!showTools || !row || !bar) {
      expandedWidthRef.current = null;
      morphReadyRef.current = false;

      return undefined;
    }

    const applyWidth = () => {
      if (!collapsed) {
        const next = Math.ceil(row.scrollWidth) + 2;

        if (next > 2) expandedWidthRef.current = next;
      }

      bar.style.width = collapsed
        ? '44px'
        : expandedWidthRef.current
          ? `${expandedWidthRef.current}px`
          : '';
    };

    let raf = 0;

    if (morphReadyRef.current) {
      applyWidth();
    } else {
      bar.style.transition = 'none';
      applyWidth();
      raf = requestAnimationFrame(() => {
        morphReadyRef.current = true;
        bar.style.transition = '';
      });
    }

    const stopResize = observeResize(row, applyWidth);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      stopResize();
    };
  }, [collapsed, showTools]);

  React.useLayoutEffect(() => {
    if (showTools || !pendingExitFocusRef.current) return;
    pendingExitFocusRef.current = false;
    if (!isEditorFocused(editor)) {
      focusEditor(editor);
    }
  }, [editor, showTools]);

  const closeFlyout = React.useCallback((reason: FlyoutClose) => {
    flyoutCloseRef.current = reason;
    setFlyoutOpen(false);
  }, []);

  const openFlyout = (byKeyboard: boolean, anchor?: HTMLElement | null) => {
    flyoutCloseRef.current = null;
    flyoutByKeyboardRef.current = byKeyboard;
    setFlyoutAnchor(anchor ?? null);
    setFlyoutOpen(true);
  };

  React.useEffect(
    () => () => {
      if (sentFlashTimerRef.current) clearTimeout(sentFlashTimerRef.current);
    },
    []
  );

  // Forget an open flyout when Draw turns off or hides from anywhere, so it
  // does not pop back open when Draw returns.
  React.useEffect(
    () =>
      getPluginViewStore(editor, InkPlugin).subscribe((state) => {
        if (!state.tool || state.hidden) {
          setFlyoutOpen(false);
        }
      }),
    [editor]
  );

  React.useEffect(() => {
    if (!showFlyout) return undefined;

    const inFlyout = (target: Node) =>
      !!flyoutRef.current?.contains(target) || !!pill?.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;

      if (!(target instanceof Node) || inFlyout(target)) return;

      const layer =
        target instanceof Element ? target.closest('[data-ink-layer]') : null;
      const ownLayer =
        !!layer && !!editorContainerOf(editableRef.current)?.contains(layer);

      closeFlyout(ownLayer ? 'layer' : 'outside');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      const { target } = event;
      const ours =
        target === document.body ||
        (target instanceof Node &&
          (inFlyout(target) ||
            !!editorContainerOf(editableRef.current)?.contains(target)));

      if (!ours) return;
      event.preventDefault();
      event.stopPropagation();
      closeFlyout('escape');
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closeFlyout, editableRef, pill, showFlyout]);

  React.useEffect(() => {
    if (!showTools || showFlyout) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKeyEvent(event) ||
        isEditableEventTarget(event.target)
      ) {
        return;
      }

      const { target } = event;
      const ours =
        target === document.body ||
        (target instanceof Node &&
          (!!pill?.contains(target) ||
            !!editorContainerOf(editableRef.current)?.contains(target)));

      if (!ours) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (getPluginViewStore(editor, InkPlugin).get('picked').length > 0) {
          inkSetPicked(editor, []);
        } else {
          pendingExitFocusRef.current = true;
          inkSetTool(editor, null);
        }

        return;
      }

      if (event.shiftKey || typeof event.key !== 'string') return;

      const shortcutKind = TOOL_SHORTCUTS[event.key.toLowerCase()];

      if (shortcutKind) {
        event.preventDefault();
        inkSetTool(
          editor,
          toolForInkKind(getInkBrushPrefs(editor), shortcutKind)
        );

        return;
      }

      if (event.key.toLowerCase() === 'r') {
        event.preventDefault();
        const current = getPluginViewStore(editor, InkPlugin).get('ruler');

        inkSetRuler(editor, { visible: !current.visible });

        return;
      }

      if (event.key === '[' || event.key === ']') {
        const current = getPluginViewStore(editor, InkPlugin).get('tool');

        if (!current || current.type === 'lasso' || current.type === 'laser') {
          return;
        }

        const kind = classifyInkToolKind(current);

        if (kind === 'lasso' || kind === 'laser') return;

        const range = SIZE_RANGES[kind];
        const delta = event.key === ']' ? range.step : -range.step;
        const sizeNow =
          current.type === 'erase' ? current.size : current.brush.size;
        const nextSize = Math.min(
          range.max,
          Math.max(range.min, Math.round((sizeNow + delta) * 10) / 10)
        );

        event.preventDefault();
        if (nextSize !== sizeNow) {
          if (current.type === 'erase') {
            patchEraserTool(editor, { size: nextSize });
          } else {
            patchDrawBrush(editor, { size: nextSize });
          }
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [editableRef, editor, pill, showFlyout, showTools]);

  const sendToAgent = (markIds: readonly string[]) => {
    if (!canEdit || markIds.length === 0) return;

    const { handler } = getHandlerSlot(inkSendSlots, owner);

    if (!handler) return;
    if (digitizedMode === 'hide' && !userMutedDimRef.current) {
      inkSetDigitizedMode(editor, 'dim');
    }

    let round: ReturnType<typeof inkSubmitRound> = null;
    editor.update((tx) => {
      round = inkSubmitRound(tx, markIds, { status: 'pending' });
    });
    const submittedRound = round as ReturnType<typeof inkSubmitRound>;

    if (sentFlashTimerRef.current) clearTimeout(sentFlashTimerRef.current);
    setSentFlash(true);
    sentFlashTimerRef.current = setTimeout(() => {
      sentFlashTimerRef.current = null;
      setSentFlash(false);
    }, SENT_FLASH_MS);
    void handler({
      markIds,
      ...(submittedRound ? { roundId: submittedRound.id } : {}),
    });
  };

  const handleSendOwn = () => {
    const { userId } = editor;
    const markIds = inkLiveMarks(editor)
      .filter((mark) => mark.author === userId)
      .map((mark) => mark.id);

    sendToAgent(markIds);
  };

  const handleApprove = () => {
    if (!canEdit) return;

    const { handler } = getHandlerSlot(inkApproveSlots, owner);

    if (!handler) return;

    let round: ReturnType<typeof inkSubmitRound> = null;
    editor.update((tx) => {
      round = inkSubmitRound(tx, [], { status: 'approved' });
    });
    const approvedRound = round as ReturnType<typeof inkSubmitRound>;

    void handler(approvedRound ? { roundId: approvedRound.id } : {});
  };

  const handleCycleDigitizedMode = () => {
    const next = NEXT_DIGITIZED_MODE[digitizedMode];

    userMutedDimRef.current = next === 'hide';
    inkSetDigitizedMode(editor, next);
  };

  const setKind = (
    kind: InkToolKind,
    byKeyboard: boolean,
    anchor?: HTMLElement | null
  ) => {
    if (kind === activeKind) {
      if (showFlyout) closeFlyout('pick');
      else openFlyout(byKeyboard, anchor);

      return;
    }
    inkSetTool(editor, toolForInkKind(getInkBrushPrefs(editor), kind));
    if ((kind === 'lasso' || kind === 'laser') && showFlyout) {
      closeFlyout('pick');
    }
  };

  const showLasso =
    marks.pickedShown.length > 0 || marks.pickedDigitized.length > 0;
  const dockVisible = showTools || showLasso;

  React.useLayoutEffect(() => {
    if (!dockVisible) return undefined;

    const wrapper = dockWrapperRef.current;
    const editable = editableRef.current;
    const container = editorContainerOf(editable);
    const scroller = dockScrollHostOf(editable);

    if (!wrapper || !scroller) return undefined;

    const sync = () => {
      const dockHeight = Math.ceil(wrapper.offsetHeight);

      if (wrapper.dataset.inkDockMode === 'sticky') {
        wrapper.style.setProperty('--ink-dock-pull', `${-dockHeight}px`);
      }

      const overflows = scroller.scrollHeight > scroller.clientHeight + 1;

      if (overflows) {
        wrapper.style.setProperty('--ink-dock-pull', `${-dockHeight}px`);
        wrapper.dataset.inkDockMode = 'sticky';
      } else {
        wrapper.style.removeProperty('--ink-dock-pull');
        delete wrapper.dataset.inkDockMode;
      }
    };

    sync();
    const isRootScroller = scroller === document.scrollingElement;

    if (isRootScroller) window.addEventListener('resize', sync);

    const stopResize = observeResize(
      [scroller, container !== scroller ? container : null, wrapper, editable],
      sync
    );

    return () => {
      if (isRootScroller) window.removeEventListener('resize', sync);
      stopResize();
    };
  }, [collapsed, dockVisible, editableRef, showLasso, showTools]);

  if (!dockVisible) return null;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-0 z-50 flex justify-center bg-linear-to-t from-background from-65% via-background/90 to-transparent px-2 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] data-[ink-dock-mode=sticky]:sticky data-[ink-dock-mode=sticky]:inset-x-auto data-[ink-dock-mode=sticky]:mt-[var(--ink-dock-pull,0px)] sm:px-4"
      data-ink-ui=""
      ref={dockWrapperRef}
    >
      <div className="relative flex max-w-full min-w-0 flex-col items-center gap-2">
        {showLasso && (
          <InkLassoBar
            canEdit={canEdit}
            hasSendHandler={hasSendHandler}
            marks={marks}
            sentFlash={sentFlash}
            onSendLive={() => sendToAgent(marks.pickedLive)}
          />
        )}

        {showTools && activeTool && (
          <InkToolPill
            activeKind={activeKind}
            canEdit={canEdit}
            collapsed={collapsed}
            digitizedMode={digitizedMode}
            expandedRowRef={expandedRowRef}
            hasApproveHandler={hasApproveHandler}
            hasDigitized={marks.hasDigitized}
            hasSendHandler={hasSendHandler}
            ownLiveCount={marks.ownLiveCount}
            sentFlash={sentFlash}
            setOptionsEl={setOptionsEl}
            setPill={setPill}
            showFlyout={showFlyout}
            tool={activeTool}
            onApprove={handleApprove}
            onCollapse={() => {
              setFlyoutOpen(false);
              setCollapsed(true);
            }}
            onCycleDigitizedMode={handleCycleDigitizedMode}
            onDoneClick={(event) => {
              const pointerType = donePointerTypeRef.current;

              donePointerTypeRef.current = '';
              const isTouchOrPen =
                pointerType === 'touch' || pointerType === 'pen';
              const active = document.activeElement;
              const focusFromDock =
                !isTouchOrPen &&
                (event.detail === 0 ||
                  active === null ||
                  active === document.body ||
                  !!pill?.contains(active) ||
                  !!editorContainerOf(editableRef.current)?.contains(active));

              if (focusFromDock) {
                pendingExitFocusRef.current = true;
              }
              inkSetTool(editor, null);
            }}
            onDonePointerDown={(event) => {
              donePointerTypeRef.current = event.pointerType;
            }}
            onExpand={() => setCollapsed(false)}
            onOpenCustomColor={() => openFlyout(true, optionsEl)}
            onSelectTool={setKind}
            onSendOwn={handleSendOwn}
            onToggleFlyout={(byKeyboard, anchor) => {
              if (showFlyout) closeFlyout('pick');
              else openFlyout(byKeyboard, anchor);
            }}
          />
        )}

        <InkBrushFlyout
          activeKind={activeKind}
          anchor={flyoutAnchor ?? optionsEl ?? pill}
          editableRef={editableRef}
          flyoutByKeyboardRef={flyoutByKeyboardRef}
          flyoutCloseRef={flyoutCloseRef}
          flyoutRef={flyoutRef}
          open={showFlyout}
          pill={pill}
          tool={activeTool}
          onClose={closeFlyout}
          onOpenChange={(open) => {
            if (!open) setFlyoutOpen(false);
          }}
          onPickLaser={() => setKind('laser', false)}
        />
      </div>
    </div>
  );
}
