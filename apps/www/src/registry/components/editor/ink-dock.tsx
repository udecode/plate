'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  EyeOffIcon,
  HandIcon,
  RotateCcw,
  Trash2Icon,
  X,
} from 'lucide-react';
import { type Editor, getEditorRuntimeOwner } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { isComposingKeyEvent } from 'platejs/dom';
import type { InkBrush, InkDigitizedMode } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import {
  useEditableRef,
  useEditor,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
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

const resolveOwner = (editor: Editor): object => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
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

/** `<input type="color">` only accepts `#rrggbb`. */
const colorInputValue = (color: string) =>
  HEX_COLOR.test(color) ? color : '#1a1a1a';

const SIZE_NAMES = [
  ['Small', 'S'],
  ['Medium', 'M'],
  ['Large', 'L'],
] as const;

type FlyoutClose = 'escape' | 'layer' | 'outside' | 'pick';

const keepFocus = (event: React.MouseEvent) => event.preventDefault();

const editorContainerOf = (editable: HTMLElement | null) =>
  editable?.closest('[data-slot="editor-container"]') ?? null;

function PenNib({ color }: { color: string }) {
  return (
    <svg aria-hidden fill="none" viewBox="0 0 24 24">
      <path
        d="M8.5 24V13.5L12 3l3.5 10.5V24"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
      <path d="M10.6 7.2 12 3l1.4 4.2Z" fill={color} />
    </svg>
  );
}

function HighlighterNib({ color }: { color: string }) {
  return (
    <svg aria-hidden fill="none" viewBox="0 0 24 24">
      <path
        d="M6.5 24v-9.5h11V24"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
      <path
        d="M8 14.5V10l8-3v7.5Z"
        fill={color}
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
    </svg>
  );
}

function EraserNib() {
  return (
    <svg aria-hidden fill="none" viewBox="0 0 24 24">
      <path
        d="M7 24V10.5A2.5 2.5 0 0 1 9.5 8h5a2.5 2.5 0 0 1 2.5 2.5V24"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
      <rect
        fill="currentColor"
        fillOpacity={0.28}
        height={5}
        rx={1.75}
        width={8.5}
        x={7.75}
        y={8.75}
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
      strokeWidth={1.5}
      viewBox="0 0 24 24"
    >
      <ellipse
        cx={12}
        cy={9.5}
        rx={7.25}
        ry={4.5}
        strokeDasharray="2 2"
        transform="rotate(-18 12 9.5)"
      />
      <path d="M8.5 14c-1.5 1.3-2 3-1 4.4 1 1.4 3.2 1.4 4.4.3" />
      <circle cx={12.2} cy={18.5} fill="currentColor" r={1.3} stroke="none" />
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

function CustomColorInput({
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
  return (
    <input
      aria-label="Custom color"
      className={cn(
        'size-5 shrink-0 cursor-pointer appearance-none rounded-full border-0 bg-[conic-gradient(#f43f5e,#f59e0b,#22c55e,#06b6d4,#6366f1,#d946ef,#f43f5e)] p-0 data-[custom=true]:ring-2 data-[custom=true]:ring-foreground/80 data-[custom=true]:ring-offset-2 data-[custom=true]:ring-offset-background [&::-moz-color-swatch]:rounded-full [&::-moz-color-swatch]:border-2 [&::-moz-color-swatch]:border-background [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-2 [&::-webkit-color-swatch]:border-background [&::-webkit-color-swatch-wrapper]:p-[3px]',
        className
      )}
      data-custom={
        colors.some((swatch) => swatch.value === brush.color) ? 'false' : 'true'
      }
      onInput={(event) => onPick(event.currentTarget.value)}
      title="Custom color"
      type="color"
      value={colorInputValue(brush.color)}
    />
  );
}

/**
 * The floating ink dock at the bottom of a view: Pen, Highlighter, Eraser and
 * Lasso with remembered brushes, color swatches, a width flyout, lasso actions,
 * an addressed-ink mode cycle, 1-tap non-blocking Send to an agent, and an
 * Approve action when the host registers one.
 */
export function InkDock() {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const owner = React.useMemo(() => resolveOwner(editor), [editor]);
  const hasSendHandler = useHasHandler(inkSendSlots, owner);
  const hasApproveHandler = useHasHandler(inkApproveSlots, owner);
  const prefs = useInkBrushPrefs();
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const digitizedMode = useViewStore(InkPlugin, (state) => state.digitizedMode);
  const fingerDraws = useViewStore(InkPlugin, (state) => state.fingerDraws);
  const picked = useViewStore(InkPlugin, (state) => state.picked);
  const canEdit = useEditorSelector(
    (current) => {
      if (current.read.view.isReadOnly()) return false;

      const authored = current.plugin(AuthoredPlugin);

      return !(authored.installed && 'preview' in authored.read.view());
    },
    { dependsOn: ['readOnly', 'authored'] }
  );

  const {
    hasDigitized,
    ownLiveCount,
    pickedDeletable,
    pickedDigitized,
    pickedLive,
    pickedShown,
  } = useEditorSelector((current) => {
    const ink = current.plugin(InkPlugin);
    const allMarks = ink.read.marks();
    const shownMarks = ink.read.shownMarks();
    const liveMarks = ink.read.liveMarks();
    const shown = new Set(shownMarks.map((mark) => mark.id));
    const live = new Set(liveMarks.map((mark) => mark.id));
    const shownIds: string[] = [];
    const liveIds: string[] = [];
    const deletableIds: string[] = [];
    const digitizedIds: string[] = [];

    for (const id of picked) {
      if (shown.has(id)) {
        shownIds.push(id);
        if (live.has(id)) liveIds.push(id);
        if (ink.read.canRemoveMark(id)) deletableIds.push(id);
      } else if (ink.read.mark(id)) {
        digitizedIds.push(id);
      }
    }

    return {
      hasDigitized: allMarks.length > shownMarks.length,
      ownLiveCount: liveMarks.filter((mark) => mark.author === current.userId)
        .length,
      pickedDeletable: deletableIds,
      pickedDigitized: digitizedIds,
      pickedLive: liveIds,
      pickedShown: shownIds,
    };
  });

  const [collapsed, setCollapsed] = React.useState(false);
  const [flyoutOpen, setFlyoutOpen] = React.useState(false);
  const [sentFlash, setSentFlash] = React.useState(false);
  const sentFlashTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const [pill, setPill] = React.useState<HTMLDivElement | null>(null);
  const [optionsEl, setOptionsEl] = React.useState<HTMLButtonElement | null>(
    null
  );
  const flyoutRef = React.useRef<HTMLDivElement | null>(null);
  const flyoutCloseRef = React.useRef<FlyoutClose | null>(null);
  const flyoutByKeyboardRef = React.useRef(false);
  const donePointerTypeRef = React.useRef('');
  const pendingExitFocusRef = React.useRef(false);
  const userMutedDimRef = React.useRef(false);

  const activeTool = tool && canEdit && !hidden ? tool : null;
  const activeKind = activeTool ? classifyInkToolKind(activeTool) : null;
  const activeBrush = activeTool?.type === 'draw' ? activeTool.brush : null;
  const showTools = activeKind !== null;
  const flyoutAllowed = showTools && !collapsed && activeKind !== 'lasso';
  const showFlyout = flyoutOpen && flyoutAllowed;

  useYieldFloatingToolbar(showTools, { mode: 'all' });

  React.useLayoutEffect(() => {
    if (showTools || !pendingExitFocusRef.current) return;
    pendingExitFocusRef.current = false;
    if (!editor.api.dom.isFocused()) {
      editor.api.dom.focus();
    }
  }, [editor, showTools]);

  const closeFlyout = React.useCallback((reason: FlyoutClose) => {
    flyoutCloseRef.current = reason;
    setFlyoutOpen(false);
  }, []);

  const openFlyout = (byKeyboard: boolean) => {
    flyoutCloseRef.current = null;
    flyoutByKeyboardRef.current = byKeyboard;
    setFlyoutOpen(true);
  };

  React.useEffect(
    () => () => {
      if (sentFlashTimerRef.current) clearTimeout(sentFlashTimerRef.current);
    },
    []
  );

  // Forget an open flyout when Draw turns off, hides or switches to the lasso
  // from anywhere, so it does not pop back open when a brush returns.
  React.useEffect(
    () =>
      editor.plugin(InkPlugin).viewStore.subscribe((state) => {
        if (!state.tool || state.hidden || state.tool.type === 'lasso') {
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
        event.key !== 'Escape' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKeyEvent(event)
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

      const ink = editor.plugin(InkPlugin);

      event.preventDefault();
      if (ink.viewStore.get('picked').length > 0) {
        ink.api.setPicked([]);
      } else {
        pendingExitFocusRef.current = true;
        ink.api.setTool(null);
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [editableRef, editor, pill, showFlyout, showTools]);

  const flashSent = () => {
    if (sentFlashTimerRef.current) clearTimeout(sentFlashTimerRef.current);
    setSentFlash(true);
    sentFlashTimerRef.current = setTimeout(() => {
      sentFlashTimerRef.current = null;
      setSentFlash(false);
    }, SENT_FLASH_MS);
  };

  const sendToAgent = (markIds: readonly string[]) => {
    if (!canEdit || markIds.length === 0) return;

    const { handler } = getHandlerSlot(inkSendSlots, owner);

    if (!handler) return;
    if (digitizedMode === 'hide' && !userMutedDimRef.current) {
      editor.plugin(InkPlugin).api.setDigitizedMode('dim');
    }

    const round = editor.update((tx) =>
      tx.plugin(InkPlugin).submitRound(markIds, { status: 'pending' })
    );

    flashSent();
    void handler({ markIds, ...(round ? { roundId: round.id } : {}) });
  };

  const handleSendOwn = () => {
    const { userId } = editor;
    const markIds = editor
      .plugin(InkPlugin)
      .read.liveMarks()
      .filter((mark) => mark.author === userId)
      .map((mark) => mark.id);

    sendToAgent(markIds);
  };

  const handleApprove = () => {
    if (!canEdit) return;

    const { handler } = getHandlerSlot(inkApproveSlots, owner);

    if (!handler) return;

    const round = editor.update((tx) =>
      tx.plugin(InkPlugin).submitRound([], { status: 'approved' })
    );

    void handler(round ? { roundId: round.id } : {});
  };

  const handleCycleDigitizedMode = () => {
    const next = NEXT_DIGITIZED_MODE[digitizedMode];

    userMutedDimRef.current = next === 'hide';
    editor.plugin(InkPlugin).api.setDigitizedMode(next);
  };

  const handleBringBack = () => {
    if (pickedDigitized.length === 0 || !canEdit) return;
    editor.update((tx) => {
      tx.plugin(InkPlugin).setDigitized(pickedDigitized, false);
    });
    editor.plugin(InkPlugin).api.setPicked([]);
  };

  const handleDelete = () => {
    if (!canEdit) return;

    const ink = editor.plugin(InkPlugin);
    const shown = new Set(ink.read.shownMarks().map((mark) => mark.id));
    const ids = ink.viewStore
      .get('picked')
      .filter((id) => shown.has(id) && ink.read.canRemoveMark(id));

    if (ids.length === 0) return;
    editor.update((tx) => {
      tx.plugin(InkPlugin).remove(ids);
      ink.api.setPicked([]);
    });
  };

  const setKind = (kind: InkToolKind, byKeyboard: boolean) => {
    if (kind === activeKind && kind !== 'lasso') {
      if (showFlyout) closeFlyout('pick');
      else openFlyout(byKeyboard);

      return;
    }
    editor
      .plugin(InkPlugin)
      .api.setTool(toolForInkKind(getInkBrushPrefs(editor), kind));
    if (kind === 'lasso' && showFlyout) closeFlyout('pick');
  };

  const setBrush = (patch: Partial<InkBrush>) => {
    const ink = editor.plugin(InkPlugin);
    const current = ink.viewStore.get('tool');

    if (current?.type !== 'draw') return;
    ink.api.setTool({ brush: { ...current.brush, ...patch }, type: 'draw' });
  };

  const setSize = (size: number) => {
    const ink = editor.plugin(InkPlugin);
    const current = ink.viewStore.get('tool');

    if (current?.type === 'erase') ink.api.setTool({ size, type: 'erase' });
    else setBrush({ size });
  };

  const showLasso = pickedShown.length > 0 || pickedDigitized.length > 0;

  if (!showTools && !showLasso) return null;

  const colors =
    activeKind === 'highlighter' ? INK_HIGHLIGHT_COLORS : INK_PEN_COLORS;
  const sizes =
    activeKind === 'eraser'
      ? INK_ERASER_SIZES
      : activeKind === 'highlighter'
        ? INK_HIGHLIGHT_SIZES
        : INK_PEN_SIZES;
  const currentSize =
    activeTool?.type === 'erase' ? activeTool.size : activeBrush?.size;
  const tools = [
    {
      icon: <PenNib color={prefs.pen.color} />,
      kind: 'pen',
      label: 'Pen',
    },
    {
      icon: <HighlighterNib color={prefs.highlighter.color} />,
      kind: 'highlighter',
      label: 'Highlighter',
    },
    { icon: <EraserNib />, kind: 'eraser', label: 'Eraser' },
    { icon: <LassoNib />, kind: 'lasso', label: 'Lasso' },
  ] as const;
  const activeIcon = tools.find((item) => item.kind === activeKind)?.icon;

  return (
    <div
      className="pointer-events-none sticky top-[calc(100%-1rem)] bottom-4 z-50 flex h-0 items-end justify-center overflow-visible px-2 sm:px-4"
      data-ink-ui=""
    >
      <div className="relative flex max-w-full min-w-0 flex-col items-center gap-2">
        {showLasso && (
          <div
            className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border bg-background/95 p-1 ps-2.5 shadow-md backdrop-blur-md"
            data-ink-lasso-actions=""
          >
            <span
              aria-live="polite"
              className="pe-1 text-xs font-medium text-muted-foreground tabular-nums"
            >
              {pickedShown.length + pickedDigitized.length} selected
            </span>
            {pickedShown.length > 0 && (
              <>
                {hasSendHandler && pickedLive.length > 0 && (
                  <Button
                    disabled={!canEdit}
                    onClick={() => sendToAgent(pickedLive)}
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
                {pickedDeletable.length > 0 && (
                  <Button
                    disabled={!canEdit}
                    onClick={handleDelete}
                    onMouseDown={keepFocus}
                    size="sm"
                    variant="ghost"
                  >
                    <Trash2Icon className="me-1.5 size-3.5" />
                    Delete
                  </Button>
                )}
              </>
            )}
            {pickedDigitized.length > 0 && (
              <Button
                disabled={!canEdit}
                onClick={handleBringBack}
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
              onClick={() => editor.plugin(InkPlugin).api.setPicked([])}
              onMouseDown={keepFocus}
              size="icon-sm"
              title="Clear pick"
              variant="ghost"
            >
              <X className="size-3.5" />
            </Button>
          </div>
        )}

        {showTools && (
          <Toolbar
            aria-label="Ink tools"
            className="pointer-events-auto max-w-full min-w-0 gap-0.5 overflow-x-auto rounded-2xl border bg-background/95 px-1.5 py-1 shadow-lg backdrop-blur-md sm:gap-1 sm:px-2 sm:py-1.5"
            data-ink-dock=""
            data-state={collapsed ? 'collapsed' : 'expanded'}
            ref={setPill}
          >
            {collapsed ? (
              <ToolbarButton
                aria-label="Expand ink tools"
                className="h-8 gap-1 px-1.5 [&_svg:first-child]:size-6"
                onClick={() => setCollapsed(false)}
                tooltip="Expand ink tools"
              >
                {activeIcon}
                <ChevronUpIcon className="size-3.5 text-muted-foreground" />
              </ToolbarButton>
            ) : (
              <>
                {tools.map((item) => (
                  <ToolbarButton
                    className={
                      item.kind === 'lasso'
                        ? 'size-8 p-0 aria-pressed:bg-muted [&_svg]:size-5!'
                        : 'size-8 items-end overflow-hidden p-0 aria-pressed:bg-muted [&_svg]:size-7! [&_svg]:translate-y-1.5 [&_svg]:transition-transform aria-pressed:[&_svg]:translate-y-0'
                    }
                    key={item.kind}
                    onClick={(event) => setKind(item.kind, event.detail === 0)}
                    pressed={activeKind === item.kind}
                    tooltip={item.label}
                  >
                    {item.icon}
                  </ToolbarButton>
                ))}

                <div
                  aria-hidden
                  className={cn(
                    'h-5 w-px shrink-0 bg-border sm:mx-0.5',
                    activeKind === 'lasso' && 'hidden sm:block'
                  )}
                />
                <div
                  className={cn(
                    'flex items-center justify-between gap-1.5 sm:w-[13.5rem]',
                    activeKind === 'lasso' && 'hidden sm:flex'
                  )}
                >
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
                          onPick={(color) => setBrush({ color })}
                        />
                      </div>
                      <CustomColorInput
                        brush={activeBrush}
                        colors={colors}
                        onPick={(color) => setBrush({ color })}
                      />
                    </div>
                  ) : (
                    <span className="hidden px-1.5 text-xs text-muted-foreground sm:inline">
                      {activeKind === 'eraser'
                        ? 'Drag over ink to erase'
                        : 'Circle ink to select'}
                    </span>
                  )}
                  {activeKind !== 'lasso' && (
                    <ToolbarButton
                      aria-expanded={showFlyout}
                      className="size-8 p-0 [&_svg]:size-5!"
                      onClick={(event) => {
                        if (showFlyout) closeFlyout('pick');
                        else openFlyout(event.detail === 0);
                      }}
                      pressed={showFlyout}
                      ref={setOptionsEl}
                      tooltip="Brush options"
                    >
                      <BrushSizeDot
                        color={activeBrush?.color ?? 'currentColor'}
                        kind={activeKind}
                        size={currentSize ?? sizes[1]}
                      />
                    </ToolbarButton>
                  )}
                </div>
              </>
            )}

            <div
              aria-hidden
              className="h-5 w-px shrink-0 bg-border sm:mx-0.5"
            />
            {hasDigitized && (
              <ToolbarButton
                aria-label={`Addressed ink: ${DIGITIZED_MODE_LABELS[digitizedMode]}`}
                className="h-8 gap-1 px-2 max-sm:size-8 max-sm:gap-0 max-sm:p-0"
                data-digitized-mode={digitizedMode}
                data-slot="ink-dim-toggle"
                onClick={handleCycleDigitizedMode}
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
                className="h-8 gap-1 px-2 max-sm:size-8 max-sm:gap-0 max-sm:p-0"
                data-slot="ink-approve-button"
                disabled={!canEdit}
                onClick={handleApprove}
                tooltip="Approve answers"
              >
                <CheckCheckIcon />
                <span className="text-xs font-medium max-sm:sr-only">
                  Approve
                </span>
              </ToolbarButton>
            )}
            {hasSendHandler && (
              <ToolbarButton
                aria-label={
                  sentFlash ? 'Ink sent to agent' : 'Send ink to agent'
                }
                className="h-8 gap-1 px-2 max-sm:size-8 max-sm:gap-0 max-sm:p-0"
                data-slot="ink-send-button"
                data-state={sentFlash ? 'sent' : undefined}
                disabled={!canEdit || ownLiveCount === 0}
                onClick={handleSendOwn}
                tooltip="Send your ink to agent"
              >
                {sentFlash ? <CheckIcon /> : <PlateAiIcon />}
                <span className="text-xs font-medium max-sm:sr-only">
                  {sentFlash ? 'Sent' : 'Send'}
                </span>
              </ToolbarButton>
            )}
            {!collapsed && (
              <ToolbarButton
                className="size-8 p-0"
                onClick={() => {
                  setFlyoutOpen(false);
                  setCollapsed(true);
                }}
                tooltip="Collapse ink tools"
              >
                <ChevronDownIcon />
              </ToolbarButton>
            )}
            <ToolbarButton
              className="h-8 gap-1 px-2 max-sm:size-8 max-sm:gap-0 max-sm:p-0"
              onClick={(event) => {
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
                editor.plugin(InkPlugin).api.setTool(null);
              }}
              onPointerDown={(event) => {
                donePointerTypeRef.current = event.pointerType;
              }}
              tooltip="Done"
            >
              <CheckIcon />
              <span className="text-xs font-medium max-sm:sr-only">Done</span>
            </ToolbarButton>
          </Toolbar>
        )}

        <FloatingPopover
          insideElement={pill}
          onOpenChange={(open) => {
            if (!open) setFlyoutOpen(false);
          }}
          open={showFlyout}
        >
          <FloatingPopoverAnchor element={optionsEl ?? pill} />
          <FloatingPopoverContent
            className="w-auto p-2"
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
            sideOffset={8}
          >
            {activeKind && activeKind !== 'lasso' && (
              <div className="flex flex-col gap-2">
                <div
                  aria-label={activeKind === 'eraser' ? 'Eraser size' : 'Width'}
                  className="flex items-center gap-1"
                  role="group"
                >
                  {sizes.map((size, index) => (
                    <button
                      aria-label={SIZE_NAMES[index][0]}
                      aria-pressed={currentSize === size}
                      className="flex h-8 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:size-4"
                      key={size}
                      onClick={() => {
                        setSize(size);
                        closeFlyout('pick');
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
                {activeBrush && (
                  <div
                    aria-label="Colors"
                    className="flex items-center gap-2 px-1 pb-0.5 sm:hidden"
                    role="group"
                  >
                    <SwatchRow
                      brush={activeBrush}
                      className="size-7"
                      colors={colors}
                      onPick={(color) => setBrush({ color })}
                    />
                    <CustomColorInput
                      brush={activeBrush}
                      className="size-7"
                      colors={colors}
                      onPick={(color) => setBrush({ color })}
                    />
                  </div>
                )}
                <button
                  aria-pressed={fingerDraws}
                  className="flex h-8 items-center justify-between gap-3 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:text-accent-foreground"
                  data-slot="ink-finger-draws-toggle"
                  onClick={() =>
                    editor.plugin(InkPlugin).api.setFingerDraws(!fingerDraws)
                  }
                  onMouseDown={keepFocus}
                  title="Let finger touches draw instead of scrolling"
                  type="button"
                >
                  <span className="flex items-center gap-1.5">
                    <HandIcon className="size-4" />
                    Finger draws
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      'flex h-4 w-7 shrink-0 items-center rounded-full bg-input p-0.5 transition-colors',
                      fingerDraws && 'bg-primary'
                    )}
                  >
                    <span
                      className={cn(
                        'size-3 rounded-full bg-background shadow-sm transition-transform',
                        fingerDraws && 'translate-x-3'
                      )}
                    />
                  </span>
                </button>
              </div>
            )}
          </FloatingPopoverContent>
        </FloatingPopover>
      </div>
    </div>
  );
}
