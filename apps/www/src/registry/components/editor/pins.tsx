'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  PencilIcon,
  PinIcon,
  RefreshCwIcon,
  Trash2Icon,
  UserIcon,
  XIcon,
} from 'lucide-react';
import {
  type Anchor,
  captureTextQuoteAnchor,
  type Descendant,
  domEventFacet,
  type Path,
  type Range,
  relocateTextQuoteAnchor,
  type StateStore,
  type TextQuoteAnchor,
  isTextNode,
  nodeText,
  pointCompare,
  rangeEdges,
  rangeIntersection,
  rangeIsCollapsed,
  nodesBlocks,
  rangesGet,
  resolveRange,
  resolveWindow,
  revealEditorTarget,
  rootEditor,
  scrollEditorIntoView,
  selectionGet,
  selectionRoot,
  decorationFacet,
  hasPlugin,
  pluginStoreFacet,
  provide,
  getPluginStore,
} from 'platejs';
import {
  definePlugin,
  type Editor,
  NavigationFeedbackPlugin,
  type ReactDecoration,
  useEditor,
  useOptionalEditor,
  navigationFeedbackFlashTarget,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export type PinColor = 'amber' | 'blue' | 'emerald' | 'rose';
export type PinSource = 'agent' | 'reader';
export type PinResolutionStatus = 'exact' | 'fuzzy' | 'orphaned';

export type DocumentPin = Readonly<{
  anchor: TextQuoteAnchor;
  color: PinColor;
  createdAt: number;
  id: string;
  label?: string;
  note?: string;
  source: PinSource;
}>;

export type ResolvedDocumentPin = Readonly<{
  pin: DocumentPin;
  range: Range | null;
  status: PinResolutionStatus;
}>;

export type PinQuoteInput = Readonly<{
  color?: PinColor;
  exact: string;
  id?: string;
  label?: string;
  maxErrorRatio?: number;
  note?: string;
  prefix?: string;
  source?: PinSource;
  suffix?: string;
}>;

export type CapturePinOptions = Readonly<{
  color?: PinColor;
  id?: string;
  label?: string;
  note?: string;
  range?: Range;
  source?: PinSource;
}>;

export type PinsPluginState = {
  activePinId: string | null;
  initialPins: readonly DocumentPin[];
  onPinsChange: ((pins: readonly DocumentPin[]) => void) | null;
  onSelectPin?: ((pinId: string) => void) | null;
};

const PIN_COLOR_META: Record<
  PinColor,
  {
    badge: string;
    dot: string;
    highlight: string;
    label: string;
    rail: string;
  }
> = {
  amber: {
    badge:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
    dot: 'bg-amber-500',
    highlight:
      'cursor-pointer rounded-xs bg-amber-400/25 decoration-amber-500/70 data-[pin-active=true]:bg-amber-400/40 data-[pin-active=true]:underline data-[pin-active=true]:decoration-2 dark:bg-amber-400/20 dark:data-[pin-active=true]:bg-amber-400/35',
    label: 'Amber',
    rail: 'bg-amber-500',
  },
  blue: {
    badge:
      'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300',
    dot: 'bg-blue-500',
    highlight:
      'cursor-pointer rounded-xs bg-blue-500/15 decoration-blue-500/70 data-[pin-active=true]:bg-blue-500/30 data-[pin-active=true]:underline data-[pin-active=true]:decoration-2 dark:bg-blue-400/20 dark:data-[pin-active=true]:bg-blue-400/35',
    label: 'Blue',
    rail: 'bg-blue-500',
  },
  emerald: {
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
    dot: 'bg-emerald-500',
    highlight:
      'cursor-pointer rounded-xs bg-emerald-500/15 decoration-emerald-500/70 data-[pin-active=true]:bg-emerald-500/30 data-[pin-active=true]:underline data-[pin-active=true]:decoration-2 dark:bg-emerald-400/20 dark:data-[pin-active=true]:bg-emerald-400/35',
    label: 'Green',
    rail: 'bg-emerald-500',
  },
  rose: {
    badge:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
    dot: 'bg-rose-500',
    highlight:
      'cursor-pointer rounded-xs bg-rose-500/15 decoration-rose-500/70 data-[pin-active=true]:bg-rose-500/30 data-[pin-active=true]:underline data-[pin-active=true]:decoration-2 dark:bg-rose-400/20 dark:data-[pin-active=true]:bg-rose-400/35',
    label: 'Rose',
    rail: 'bg-rose-500',
  },
};

export const PIN_COLORS: readonly PinColor[] = [
  'amber',
  'blue',
  'emerald',
  'rose',
];

type TrackedPin = {
  anchor: Anchor<Range> | null;
  lastRangeKey: string;
  pin: DocumentPin;
  status: PinResolutionStatus;
};

type DraftPinTarget = Readonly<{
  color: PinColor;
  range: Range;
}>;

type PinStoreRuntime = {
  activePinId: string | null;
  commitUnsubscribe: (() => void) | null;
  draftPin: DraftPinTarget | null;
  entries: TrackedPin[];
  hydrated: boolean;
  listeners: Set<() => void>;
  onPinsChange: ((pins: readonly DocumentPin[]) => void) | null;
  onSelectPin: ((pinId: string) => void) | null;
  paintRefreshers: Set<() => void>;
  root: Editor;
  snapshot: readonly ResolvedDocumentPin[];
};

const EMPTY_DECORATIONS: readonly ReactDecoration[] = Object.freeze([]);
const pinRuntimesByRoot = new WeakMap<Editor, PinStoreRuntime>();
let pinSequence = 0;

const rangeKeyOf = (range: Range | null): string =>
  range
    ? `${selectionRoot(range) ?? ''}:${range.anchor.path.join('.')}:${range.anchor.offset}-${range.focus.path.join('.')}:${range.focus.offset}`
    : '';

const nextPinId = (prefix = 'pin') => {
  pinSequence += 1;

  return `${prefix}-${Date.now().toString(36)}-${pinSequence}`;
};

const buildSnapshot = (
  runtime: PinStoreRuntime
): readonly ResolvedDocumentPin[] =>
  runtime.entries.map((entry) => {
    const resolved = entry.anchor?.resolve(runtime.root) ?? null;
    const validRange =
      resolved && !rangeIsCollapsed(resolved) ? resolved : null;

    return {
      pin: entry.pin,
      range: validRange,
      status: validRange ? entry.status : 'orphaned',
    };
  });

const emitRuntimeChange = (
  runtime: PinStoreRuntime,
  options?: Readonly<{ notifyOwner?: boolean; repaint?: boolean }>
) => {
  runtime.snapshot = buildSnapshot(runtime);

  if (options?.repaint !== false) {
    for (const refresh of runtime.paintRefreshers) {
      refresh();
    }
  }
  for (const listener of runtime.listeners) {
    listener();
  }
  if (options?.notifyOwner) {
    runtime.onPinsChange?.(runtime.entries.map((entry) => entry.pin));
  }
};

const ensureCommitSubscription = (runtime: PinStoreRuntime) => {
  if (runtime.commitUnsubscribe || runtime.entries.length === 0) return;

  runtime.commitUnsubscribe = runtime.root.subscribeCommit((commit) => {
    if (!commit.docChanged) return;

    let statusChanged = false;
    let rangeChanged = false;

    for (const entry of runtime.entries) {
      if (!entry.anchor) continue;

      const live = entry.anchor.resolve(runtime.root);

      if (!live || rangeIsCollapsed(live)) {
        // Terminal drop: mark orphaned without silently jumping onto another match.
        entry.anchor.release();
        entry.anchor = null;
        entry.lastRangeKey = '';
        entry.status = 'orphaned';
        statusChanged = true;
      } else {
        const nextKey = rangeKeyOf(live);
        if (nextKey !== entry.lastRangeKey) {
          entry.lastRangeKey = nextKey;
          rangeChanged = true;
        }
      }
    }

    if (statusChanged) {
      emitRuntimeChange(runtime);
    } else if (rangeChanged) {
      emitRuntimeChange(runtime, { repaint: false });
    }
  });
};

const detachIdleCommitSubscription = (runtime: PinStoreRuntime) => {
  if (runtime.paintRefreshers.size === 0 && runtime.listeners.size === 0) {
    runtime.commitUnsubscribe?.();
    runtime.commitUnsubscribe = null;
  }
};

const createTrackedPin = (
  editor: Editor,
  pin: DocumentPin,
  options?: Readonly<{
    liveRange?: Range;
    maxErrorRatio?: number;
    status?: PinResolutionStatus;
  }>
): TrackedPin => {
  const root = rootEditor(editor);

  if (options?.liveRange && !rangeIsCollapsed(options.liveRange)) {
    const anchor = root.anchor(options.liveRange, {
      association: 'inward',
      deletion: 'drop',
    });
    const resolved = anchor.resolve(root);

    if (resolved && !rangeIsCollapsed(resolved)) {
      return {
        anchor,
        lastRangeKey: rangeKeyOf(resolved),
        pin,
        status: options.status ?? 'exact',
      };
    }
    anchor.release();
  }

  const relocated = relocateTextQuoteAnchor(root, pin.anchor, {
    maxErrorRatio:
      options?.maxErrorRatio ?? (pin.source === 'agent' ? 0 : undefined),
  });

  if (relocated.status === 'orphaned' || rangeIsCollapsed(relocated.range)) {
    return { anchor: null, lastRangeKey: '', pin, status: 'orphaned' };
  }

  const anchor = root.anchor(relocated.range, {
    association: 'inward',
    deletion: 'drop',
  });

  return {
    anchor,
    lastRangeKey: rangeKeyOf(relocated.range),
    pin,
    status: relocated.status,
  };
};

const getOrCreatePinRuntime = (
  editor: Editor,
  initialState?: PinsPluginState
): PinStoreRuntime => {
  const root = rootEditor(editor);
  let runtime = pinRuntimesByRoot.get(root);

  if (!runtime) {
    runtime = {
      activePinId: initialState?.activePinId ?? null,
      commitUnsubscribe: null,
      draftPin: null,
      entries: [],
      hydrated: false,
      listeners: new Set(),
      onPinsChange: initialState?.onPinsChange ?? null,
      onSelectPin: initialState?.onSelectPin ?? null,
      paintRefreshers: new Set(),
      root,
      snapshot: [],
    };
    pinRuntimesByRoot.set(root, runtime);
  }

  if (initialState?.onPinsChange) {
    runtime.onPinsChange = initialState.onPinsChange;
  }
  if (initialState?.onSelectPin) {
    runtime.onSelectPin = initialState.onSelectPin;
  }

  if (!runtime.hydrated && initialState) {
    runtime.hydrated = true;
    runtime.entries = initialState.initialPins.map((pin) =>
      createTrackedPin(root, pin)
    );
    if (runtime.entries.length > 0) {
      ensureCommitSubscription(runtime);
    }
    runtime.snapshot = buildSnapshot(runtime);
  }

  return runtime;
};

/** Parse `?pin=<id>` from a URL search string. */
export const parsePinParam = (search: string): string | null => {
  const params = new URLSearchParams(search);
  const value = params.get('pin')?.trim();

  return value ? value : null;
};

/** Build a shareable URL carrying `?pin=<id>` while preserving existing query parameters. */
export const buildPinUrl = (currentHref: string, pinId: string): string => {
  try {
    const url = new URL(currentHref);

    url.searchParams.set('pin', pinId);

    return url.toString();
  } catch {
    return `?pin=${encodeURIComponent(pinId)}`;
  }
};

/** Load persisted pins from browser `localStorage`, returning `fallback` when empty or unavailable. */
export const loadStoredPins = (
  storageKey: string,
  fallback: readonly DocumentPin[] = []
): readonly DocumentPin[] => {
  if (typeof window === 'undefined') return fallback;

  try {
    const raw = window.localStorage.getItem(storageKey);

    if (!raw) return fallback;

    const parsed = JSON.parse(raw) as unknown;

    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as readonly DocumentPin[])
      : fallback;
  } catch {
    return fallback;
  }
};

/** Save pins to browser `localStorage` under a document-scoped key. */
export const saveStoredPins = (
  storageKey: string,
  pins: readonly DocumentPin[]
): void => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(storageKey, JSON.stringify(pins));
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
};

/** Resolve the current text selection (or live DOM selection in read-only mode) into a pinnable range. */
export const resolvePinnableRange = (
  editor: Editor,
  explicitRange?: Range
): Range | null => {
  const candidate =
    explicitRange ??
    selectionGet(editor) ??
    (() => {
      const ownerWindow = resolveWindow(editor);
      const domSelection = ownerWindow?.getSelection();

      if (!domSelection || domSelection.rangeCount === 0) return null;

      return resolveRange(editor, domSelection);
    })();

  if (!candidate) return null;

  if (!rangeIsCollapsed(candidate)) {
    const [start, end] = rangeEdges(candidate);

    return { anchor: start, focus: end };
  }

  const blockEntry = nodesBlocks(editor, {
    at: candidate,
    mode: 'lowest',
  })[0];

  if (!blockEntry) return null;

  const [blockNode, blockPath] = blockEntry;

  if (!nodeText(blockNode).trim()) return null;

  const blockRange = rangesGet(editor, blockPath);

  if (!blockRange || rangeIsCollapsed(blockRange)) return null;

  return blockRange;
};

const getPinRuntime = (editor: Editor): PinStoreRuntime | null => {
  if (!hasPlugin(editor, PinsPlugin)) return null;

  return getOrCreatePinRuntime(editor, {
    activePinId: getPluginStore(editor, PinsPlugin).get('activePinId'),
    initialPins: getPluginStore(editor, PinsPlugin).get('initialPins'),
    onPinsChange: getPluginStore(editor, PinsPlugin).get('onPinsChange'),
    onSelectPin: getPluginStore(editor, PinsPlugin).get('onSelectPin'),
  });
};

/** Add an out-of-band pin and track it with a live inward drop anchor. */
export function addDocumentPin(
  editor: Editor,
  pin: DocumentPin,
  options?: Readonly<{ liveRange?: Range; status?: PinResolutionStatus }>
): ResolvedDocumentPin {
  const runtime = getPinRuntime(editor);
  if (!runtime) {
    return { pin, range: null, status: 'orphaned' };
  }

  const existingIndex = runtime.entries.findIndex(
    (item) => item.pin.id === pin.id
  );

  if (existingIndex !== -1) {
    runtime.entries[existingIndex]?.anchor?.release();
    runtime.entries.splice(existingIndex, 1);
  }

  const tracked = createTrackedPin(editor, pin, options);

  runtime.entries.push(tracked);
  runtime.activePinId = pin.id;
  ensureCommitSubscription(runtime);
  emitRuntimeChange(runtime, { notifyOwner: true });

  return (
    runtime.snapshot.find((item) => item.pin.id === pin.id) ?? {
      pin,
      range: null,
      status: 'orphaned',
    }
  );
}

/** Get the currently focused pin ID, if any. */
export function getActiveDocumentPinId(editor: Editor): string | null {
  return getPinRuntime(editor)?.activePinId ?? null;
}

/** Get all pins with their live resolved ranges and statuses. */
export function getDocumentPins(
  editor: Editor
): readonly ResolvedDocumentPin[] {
  return getPinRuntime(editor)?.snapshot ?? [];
}

/** Explicitly attempt to re-locate an orphaned pin using its saved `TextQuoteAnchor`. */
export function relocateDocumentPin(
  editor: Editor,
  pinId: string,
  options?: Readonly<{ maxErrorRatio?: number }>
): ResolvedDocumentPin | null {
  const runtime = getPinRuntime(editor);
  if (!runtime) return null;

  const index = runtime.entries.findIndex((item) => item.pin.id === pinId);

  if (index === -1) return null;

  const current = runtime.entries[index];

  current.anchor?.release();
  runtime.entries[index] = createTrackedPin(editor, current.pin, {
    maxErrorRatio: options?.maxErrorRatio ?? 0.2,
  });
  ensureCommitSubscription(runtime);
  emitRuntimeChange(runtime);

  return runtime.snapshot[index] ?? null;
}

/** Remove a pin and release its live anchor. */
export function removeDocumentPin(editor: Editor, pinId: string): boolean {
  const runtime = getPinRuntime(editor);
  if (!runtime) return false;
  const index = runtime.entries.findIndex((item) => item.pin.id === pinId);

  if (index === -1) return false;

  runtime.entries[index]?.anchor?.release();
  runtime.entries.splice(index, 1);
  if (runtime.activePinId === pinId) {
    runtime.activePinId = null;
  }
  emitRuntimeChange(runtime, { notifyOwner: true });

  return true;
}

/** Replace all pins from external storage without mutating the document. */
export function replaceDocumentPins(
  editor: Editor,
  pins: readonly DocumentPin[],
  options?: Readonly<{ notifyOwner?: boolean }>
): void {
  const runtime = getPinRuntime(editor);
  if (!runtime) return;

  for (const entry of runtime.entries) {
    entry.anchor?.release();
  }
  runtime.hydrated = true;
  runtime.entries = pins.map((pin) => createTrackedPin(editor, pin));
  if (runtime.entries.length > 0) {
    ensureCommitSubscription(runtime);
  }
  if (
    runtime.activePinId &&
    !runtime.entries.some((item) => item.pin.id === runtime.activePinId)
  ) {
    runtime.activePinId = null;
  }
  emitRuntimeChange(runtime, {
    notifyOwner: options?.notifyOwner ?? true,
  });
}

/** Mark one pin active (or `null` to clear active state). */
export function setActiveDocumentPin(
  editor: Editor,
  pinId: string | null
): void {
  const runtime = getPinRuntime(editor);
  if (!runtime || runtime.activePinId === pinId) return;

  runtime.activePinId = pinId;
  emitRuntimeChange(runtime);
}

/** Highlight a pending quote or block while the Pin composer is open. */
export function setDraftDocumentPin(
  editor: Editor,
  draft: DraftPinTarget | null
): void {
  const runtime = getPinRuntime(editor);
  if (!runtime) return;

  runtime.draftPin = draft;
  emitRuntimeChange(runtime);
}

/** Subscribe to pin list, status, or active-pin changes. */
export function subscribeDocumentPins(
  editor: Editor,
  listener: () => void
): () => void {
  const runtime = getPinRuntime(editor);
  if (!runtime) return () => {};

  runtime.listeners.add(listener);
  ensureCommitSubscription(runtime);

  return () => {
    runtime.listeners.delete(listener);
    detachIdleCommitSubscription(runtime);
  };
}

/** Update a pin's color, label, or note without changing its anchor. */
export function updateDocumentPin(
  editor: Editor,
  pinId: string,
  patch: Readonly<{ color?: PinColor; label?: string; note?: string }>
): boolean {
  const runtime = getPinRuntime(editor);
  if (!runtime) return false;

  const entry = runtime.entries.find((item) => item.pin.id === pinId);

  if (!entry) return false;

  const nextLabel =
    patch.label !== undefined
      ? patch.label.trim() || undefined
      : entry.pin.label;
  const nextNote =
    patch.note !== undefined ? patch.note.trim() || undefined : entry.pin.note;

  entry.pin = {
    anchor: entry.pin.anchor,
    color: patch.color ?? entry.pin.color,
    createdAt: entry.pin.createdAt,
    id: entry.pin.id,
    ...(nextLabel ? { label: nextLabel } : {}),
    ...(nextNote ? { note: nextNote } : {}),
    source: entry.pin.source,
  };
  emitRuntimeChange(runtime, { notifyOwner: true });

  return true;
}

/**
 * Out-of-band Pins plugin backed by Plate `TextQuoteAnchor`, live `editor.anchor`,
 * and view-aware `DecorationSource`. Never mutates the document AST or undo history.
 */
export const PinsPlugin = definePlugin({
  key: 'pins',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'pins',
        initialState: {
          activePinId: null as string | null,
          initialPins: [] as readonly DocumentPin[],
          onPinsChange: null as ((pins: readonly DocumentPin[]) => void) | null,
          onSelectPin: null as ((pinId: string) => void) | null,
        },
      }),
      provide(domEventFacet, {
        on: {
          click: ({
            editor: view,
            event,
          }: {
            editor: Editor;
            event: MouseEvent;
          }) => {
            const domSelection = resolveWindow(view)?.getSelection();
            if (domSelection && !domSelection.isCollapsed) return;

            const target =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>('[data-pin-id]')
                : null;
            const pinId = target?.dataset.pinId;
            if (!pinId) return;

            setActiveDocumentPin(view, pinId);
            getPinRuntime(view)?.onSelectPin?.(pinId);
          },
        },
        pluginKey: 'pins',
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor: view,
            refresh,
            store,
          }: {
            readonly editor: Editor;
            readonly refresh: (opts?: {
              readonly clear?: boolean;
              readonly nodeKeys?: readonly string[] | 'all';
            }) => void;
            readonly store: StateStore<{
              activePinId: string | null;
              initialPins: readonly DocumentPin[];
              onPinsChange: ((pins: readonly DocumentPin[]) => void) | null;
              onSelectPin?: ((pinId: string) => void) | null;
            }>;
          }) => {
            const runtime = getOrCreatePinRuntime(view, {
              activePinId: store.get('activePinId'),
              initialPins: store.get('initialPins'),
              onPinsChange: store.get('onPinsChange'),
              onSelectPin: store.get('onSelectPin'),
            });
            const triggerRefresh = () => {
              if (runtime.entries.length > 0 || runtime.draftPin) {
                refresh({ nodeKeys: 'all' });
              } else {
                refresh({ clear: true, nodeKeys: [] });
              }
            };

            runtime.paintRefreshers.add(triggerRefresh);
            ensureCommitSubscription(runtime);
            triggerRefresh();

            return () => {
              runtime.paintRefreshers.delete(triggerRefresh);
              detachIdleCommitSubscription(runtime);
            };
          },
          read: ({
            editor: view,
            entry: [node, path],
          }: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }) => {
            if (!isTextNode(node)) return EMPTY_DECORATIONS;

            const runtime = pinRuntimesByRoot.get(rootEditor(view));

            if (
              !runtime ||
              (runtime.entries.length === 0 && !runtime.draftPin)
            ) {
              return EMPTY_DECORATIONS;
            }

            const textRange = rangesGet(view, path);

            if (!textRange) return EMPTY_DECORATIONS;

            const leafKey = view.key(path) ?? path.join('.');
            const decorations: ReactDecoration[] = [];

            for (const entry of runtime.entries) {
              if (!entry.anchor) continue;

              const resolved = entry.anchor.resolve(view);

              if (!resolved || rangeIsCollapsed(resolved)) continue;

              const intersection = rangeIntersection(resolved, textRange);

              if (!intersection || rangeIsCollapsed(intersection)) continue;

              const isActive = runtime.activePinId === entry.pin.id;
              const meta = PIN_COLOR_META[entry.pin.color];

              decorations.push({
                attributes: {
                  className: meta.highlight,
                  'data-pin-active': isActive ? 'true' : undefined,
                  'data-pin-color': entry.pin.color,
                  'data-pin-id': entry.pin.id,
                  'data-pin-source': entry.pin.source,
                },
                key: `pin:${entry.pin.id}:${leafKey}`,
                range: intersection,
              });
            }

            if (runtime.draftPin && !rangeIsCollapsed(runtime.draftPin.range)) {
              const intersection = rangeIntersection(
                runtime.draftPin.range,
                textRange
              );

              if (intersection && !rangeIsCollapsed(intersection)) {
                const meta = PIN_COLOR_META[runtime.draftPin.color];

                decorations.push({
                  attributes: {
                    className: meta.highlight,
                    'data-pin-active': 'true',
                    'data-pin-color': runtime.draftPin.color,
                    'data-pin-draft': 'true',
                  },
                  key: `pin:draft:${leafKey}`,
                  range: intersection,
                });
              }
            }

            return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
          },
          static: false,
        },
        pluginKey: 'pins',
      }),
    ];
  },
});

/** Capture the active selection (or enclosing non-empty block) as an out-of-band pin. */
export const capturePinAtSelection = (
  editor: Editor,
  options?: CapturePinOptions
): DocumentPin | null => {
  if (!hasPlugin(editor, PinsPlugin)) return null;

  const targetRange = resolvePinnableRange(editor, options?.range);

  if (!targetRange) return null;

  const anchor = captureTextQuoteAnchor(editor, targetRange);

  if (!anchor) return null;

  const pin: DocumentPin = {
    anchor,
    color: options?.color ?? 'amber',
    createdAt: Date.now(),
    id: options?.id ?? nextPinId(options?.source ?? 'pin'),
    ...(options?.label?.trim() ? { label: options.label.trim() } : {}),
    ...(options?.note?.trim() ? { note: options.note.trim() } : {}),
    source: options?.source ?? 'reader',
  };

  addDocumentPin(editor, pin, { liveRange: targetRange, status: 'exact' });

  return pin;
};

/**
 * Relocate an agent or external quote fail-closed (`maxErrorRatio: 0` by default)
 * and pin it with full captured 32-char prefix/suffix context.
 */
export const pinQuoteFromText = (
  editor: Editor,
  input: PinQuoteInput
): DocumentPin | null => {
  if (!hasPlugin(editor, PinsPlugin) || !input.exact.trim()) return null;

  const relocated = relocateTextQuoteAnchor(
    editor,
    {
      quote: {
        exact: input.exact,
        ...(input.prefix ? { prefix: input.prefix } : {}),
        ...(input.suffix ? { suffix: input.suffix } : {}),
      },
    },
    { maxErrorRatio: input.maxErrorRatio ?? 0 }
  );

  if (relocated.status === 'orphaned' || rangeIsCollapsed(relocated.range)) {
    return null;
  }

  const capturedAnchor = captureTextQuoteAnchor(editor, relocated.range);

  if (!capturedAnchor) return null;

  const pin: DocumentPin = {
    anchor: capturedAnchor,
    color: input.color ?? 'blue',
    createdAt: Date.now(),
    id: input.id ?? nextPinId(input.source ?? 'agent'),
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    source: input.source ?? 'agent',
  };

  addDocumentPin(editor, pin, {
    liveRange: relocated.range,
    status: relocated.status,
  });

  return pin;
};

/**
 * Reveal, scroll to, and pulse the exact inline quote of a resolved pin using
 * `navigationFeedbackFlashTarget(editor, { range })`.
 */
export const jumpToPin = (editor: Editor, pinId: string): boolean => {
  if (!hasPlugin(editor, PinsPlugin)) return false;

  const resolved = getDocumentPins(editor).find(
    (item) => item.pin.id === pinId
  );

  if (!resolved || !resolved.range || rangeIsCollapsed(resolved.range)) {
    return false;
  }

  const targetRange = resolved.range;

  setActiveDocumentPin(editor, pinId);

  const scrollAndFlash = () => {
    const latest = getDocumentPins(editor).find(
      (item) => item.pin.id === pinId
    );
    const liveRange = latest?.range ?? targetRange;

    scrollEditorIntoView(editor, liveRange, {
      block: 'center',
      scrollMode: 'always',
    });
    if (hasPlugin(editor, NavigationFeedbackPlugin)) {
      navigationFeedbackFlashTarget(editor, { range: liveRange });
    }
  };

  const ownerWindow = resolveWindow(editor);

  if (
    revealEditorTarget(editor, targetRange) &&
    typeof ownerWindow?.requestAnimationFrame === 'function'
  ) {
    ownerWindow.requestAnimationFrame(scrollAndFlash);
  } else {
    scrollAndFlash();
  }

  return true;
};

/** Subscribe a React component to live resolved pins and active pin ID. */
export const useDocumentPins = () => {
  const editor = useEditor();

  const subscribe = React.useCallback(
    (listener: () => void) => subscribeDocumentPins(editor, listener),
    [editor]
  );
  const getPins = React.useCallback(() => getDocumentPins(editor), [editor]);
  const getActiveId = React.useCallback(
    () => getActiveDocumentPinId(editor),
    [editor]
  );

  const pins = React.useSyncExternalStore(subscribe, getPins, getPins);
  const activePinId = React.useSyncExternalStore(
    subscribe,
    getActiveId,
    getActiveId
  );

  return { activePinId, pins };
};

export const PinsKit = [PinsPlugin] as const;

export function PinToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="Pin quote or block" {...props} disabled>
        <PinIcon />
      </ToolbarButton>
    );
  }

  return <MountedPinToolbarButton {...props} />;
}

function MountedPinToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const [color, setColor] = React.useState<PinColor>('amber');
  const [label, setLabel] = React.useState('');
  const [note, setNote] = React.useState('');
  const capturedRangeRef = React.useRef<Range | null>(null);
  const suppressTooltipUntilRef = React.useRef(0);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const [previewText, setPreviewText] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const pinsInstalled = hasPlugin(editor, PinsPlugin);

  React.useEffect(() => {
    if (!pinsInstalled) return undefined;

    if (open && capturedRangeRef.current && previewText) {
      setDraftDocumentPin(editor, {
        color,
        range: capturedRangeRef.current,
      });
    } else {
      setDraftDocumentPin(editor, null);
    }

    return () => {
      setDraftDocumentPin(editor, null);
    };
  }, [color, editor, open, pinsInstalled, previewText]);

  if (!pinsInstalled) return null;

  const captureCurrentSelection = () => {
    const range = resolvePinnableRange(editor);

    capturedRangeRef.current = range;
    setError(null);
    if (range) {
      const quote = captureTextQuoteAnchor(editor, range)?.quote.exact ?? '';

      setPreviewText(quote);
    } else {
      setPreviewText('');
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setTooltipOpen(false);
      captureCurrentSelection();
    } else {
      suppressTooltipUntilRef.current = Date.now() + 400;
      setTooltipOpen(false);
      setLabel('');
      setNote('');
      setError(null);
    }
    setOpen(nextOpen);
  };

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    const targetRange =
      capturedRangeRef.current ?? resolvePinnableRange(editor);

    if (!targetRange) {
      setError('Select a phrase or place the cursor in a non-empty block.');

      return;
    }

    const created = capturePinAtSelection(editor, {
      color,
      label,
      note,
      range: targetRange,
      source: 'reader',
    });

    if (!created) {
      setError('Unable to pin this location.');

      return;
    }

    suppressTooltipUntilRef.current = Date.now() + 400;
    setTooltipOpen(false);
    setOpen(false);
    setLabel('');
    setNote('');
    setError(null);
    jumpToPin(editor, created.id);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <ToolbarButton
          tooltip="Pin quote or block"
          {...props}
          data-slot="pin-toolbar-button"
          pressed={open}
          tooltipProps={{
            onOpenChange: (next) => {
              setTooltipOpen(
                next && !open && Date.now() >= suppressTooltipUntilRef.current
              );
            },
            open: !open && tooltipOpen,
          }}
          onMouseDown={(event) => {
            // Keep read-only and editable selections intact before popover focus shifts.
            event.preventDefault();
            captureCurrentSelection();
            props.onMouseDown?.(event);
          }}
        >
          <PinIcon />
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn(previewText ? 'w-80 p-3' : 'w-auto max-w-64 px-3 py-2')}
        data-editor-keep-selection-visible=""
        data-slot="pin-popover"
      >
        {previewText ? (
          <form className="flex flex-col gap-2.5" onSubmit={handleSubmit}>
            <blockquote className="rounded-s-none rounded-e-md border-s-2 border-border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/90">
              <span className="line-clamp-2">{previewText}</span>
            </blockquote>

            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                Highlight color
              </span>
              <div className="flex items-center gap-1" role="radiogroup">
                {PIN_COLORS.map((swatch) => (
                  <button
                    key={swatch}
                    aria-checked={color === swatch}
                    aria-label={PIN_COLOR_META[swatch].label}
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full border outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 active:scale-[0.95]',
                      color === swatch
                        ? 'border-foreground ring-2 ring-ring/40'
                        : 'border-transparent hover:scale-105'
                    )}
                    role="radio"
                    type="button"
                    onClick={() => setColor(swatch)}
                  >
                    <span
                      className={cn(
                        'size-3 rounded-full',
                        PIN_COLOR_META[swatch].dot
                      )}
                    />
                  </button>
                ))}
              </div>
            </div>

            <Input
              autoFocus
              className="h-8 text-xs"
              placeholder="Label (optional)"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
            <Input
              className="h-8 text-xs"
              placeholder="Note for later (optional)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />

            {error && (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-1.5">
              <Button
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => {
                  suppressTooltipUntilRef.current = Date.now() + 400;
                  setTooltipOpen(false);
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button size="sm" type="submit">
                <PinIcon className="size-3.5" />
                Save pin
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            Select text or click a paragraph, then click Pin.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

const comparePinsByDocumentOrder = (
  a: ResolvedDocumentPin,
  b: ResolvedDocumentPin
): number => {
  if (a.range && b.range) {
    const [aStart, aEnd] = rangeEdges(a.range);
    const [bStart, bEnd] = rangeEdges(b.range);
    const startDiff = pointCompare(aStart, bStart);

    if (startDiff !== 0) return startDiff;

    const endDiff = pointCompare(aEnd, bEnd);

    if (endDiff !== 0) return endDiff;
  } else if (a.range) {
    return -1;
  } else if (b.range) {
    return 1;
  }

  return a.pin.createdAt - b.pin.createdAt;
};

export function PinsDrawer({
  className,
  onClose,
}: Readonly<{
  className?: string;
  onClose?: () => void;
}>) {
  const editor = useEditor();
  const { activePinId, pins } = useDocumentPins();
  const [filter, setFilter] = React.useState<'all' | PinSource>('all');
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editColor, setEditColor] = React.useState<PinColor>('amber');
  const [editLabel, setEditLabel] = React.useState('');
  const [editNote, setEditNote] = React.useState('');
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const startEditing = (pin: DocumentPin) => {
    setEditingId(pin.id);
    setEditColor(pin.color);
    setEditLabel(pin.label ?? '');
    setEditNote(pin.note ?? '');
  };

  const cancelEditing = () => {
    setEditingId(null);
  };

  const saveEditing = (
    event: React.SyntheticEvent<HTMLFormElement>,
    pinId: string
  ) => {
    event.preventDefault();
    updateDocumentPin(editor, pinId, {
      color: editColor,
      label: editLabel,
      note: editNote,
    });
    setEditingId(null);
  };

  React.useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  const sortedPins = [...pins].sort(comparePinsByDocumentOrder);
  const readerCount = sortedPins.filter(
    (item) => item.pin.source === 'reader'
  ).length;
  const agentCount = sortedPins.filter(
    (item) => item.pin.source === 'agent'
  ).length;
  const visiblePins =
    filter === 'all'
      ? sortedPins
      : sortedPins.filter((item) => item.pin.source === filter);

  React.useEffect(() => {
    if (!activePinId) return;

    const container = listRef.current;

    if (!container) return;

    const card = Array.from(
      container.querySelectorAll<HTMLElement>('[data-pin-card]')
    ).find((el) => el.dataset.pinCard === activePinId);

    if (!card) return;

    const containerRect = container.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const padding = 6;

    if (
      cardRect.top < containerRect.top + padding ||
      cardRect.bottom > containerRect.bottom - padding
    ) {
      const targetTop =
        container.scrollTop + (cardRect.top - containerRect.top) - padding;

      container.scrollTop = Math.max(0, targetTop);
    }
  }, [activePinId, visiblePins.length]);

  const handleCopyLink = async (pinId: string) => {
    const ownerWindow = resolveWindow(editor);
    const href = ownerWindow?.location?.href ?? '';
    const link = buildPinUrl(href, pinId);

    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }

    try {
      await navigator.clipboard.writeText(link);
      setCopiedId(pinId);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  return (
    <aside
      aria-label="Saved pins"
      className={cn(
        'flex h-full min-h-0 flex-col border-t bg-muted/15 md:border-t-0 md:border-l',
        className
      )}
      data-slot="pins-drawer"
    >
      <div className="flex items-center gap-1 border-b px-3 py-1.5">
        <div
          aria-label="Filter pins"
          className="flex items-center gap-1"
          role="tablist"
        >
          {(
            [
              ['all', `All (${sortedPins.length})`],
              ['reader', `Reader (${readerCount})`],
              ['agent', `Agent (${agentCount})`],
            ] as const
          ).map(([value, text]) => (
            <button
              key={value}
              aria-selected={filter === value}
              className={cn(
                'rounded-md px-2 py-1 text-xs font-medium transition-colors',
                filter === value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              role="tab"
              type="button"
              onClick={() => setFilter(value)}
            >
              {text}
            </button>
          ))}
        </div>
        {onClose && (
          <Button
            aria-label="Close pins drawer"
            className="ms-auto size-6 shrink-0"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        )}
      </div>

      <div
        ref={listRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
      >
        {visiblePins.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No pins here yet. Select any phrase and click Pin to save a quote
            without modifying the document.
          </p>
        ) : (
          visiblePins.map(({ pin, status }) => {
            const isActive = activePinId === pin.id;
            const meta = PIN_COLOR_META[pin.color];
            const isOrphaned = status === 'orphaned';

            return (
              <div
                key={pin.id}
                className={cn(
                  'group relative flex shrink-0 flex-col gap-1.5 overflow-hidden rounded-lg border bg-background p-2.5 pl-3.5 text-left transition-colors',
                  isActive
                    ? 'border-blue-500/60 ring-1 ring-blue-500/30'
                    : 'border-border/80 hover:border-border'
                )}
                data-pin-card={pin.id}
                data-pin-status={status}
                data-slot="pin-card"
                data-state={isActive ? 'active' : 'inactive'}
              >
                <span
                  aria-hidden="true"
                  className={cn('absolute inset-y-0 left-0 w-1', meta.rail)}
                />

                <button
                  className="flex flex-col gap-1 text-left outline-none disabled:cursor-default"
                  disabled={isOrphaned}
                  type="button"
                  onClick={() => {
                    jumpToPin(editor, pin.id);
                  }}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
                        meta.badge
                      )}
                    >
                      {pin.source === 'agent' ? (
                        <PlateAiIcon className="size-2.5" still />
                      ) : (
                        <UserIcon className="size-2.5" />
                      )}
                      {pin.source === 'agent' ? 'Agent' : 'Reader'}
                    </span>

                    {pin.label && (
                      <span className="truncate text-xs font-medium text-foreground">
                        {pin.label}
                      </span>
                    )}

                    {status !== 'exact' && (
                      <span
                        className={cn(
                          'ms-auto rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                          status === 'orphaned'
                            ? 'bg-destructive/10 text-destructive'
                            : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        )}
                        data-slot="pin-status-badge"
                      >
                        {status === 'orphaned' ? 'Orphaned' : 'Fuzzy'}
                      </span>
                    )}
                  </div>

                  <p className="line-clamp-3 text-xs leading-relaxed text-foreground/85">
                    &ldquo;{pin.anchor.quote.exact}&rdquo;
                  </p>

                  {editingId !== pin.id && pin.note && (
                    <p className="text-[11px] text-muted-foreground">
                      {pin.note}
                    </p>
                  )}
                </button>

                {editingId === pin.id ? (
                  <form
                    className="flex flex-col gap-2 pt-1"
                    data-slot="pin-edit-form"
                    onSubmit={(event) => saveEditing(event, pin.id)}
                  >
                    <div className="flex items-center gap-1" role="radiogroup">
                      {PIN_COLORS.map((swatch) => (
                        <button
                          key={swatch}
                          aria-checked={editColor === swatch}
                          aria-label={PIN_COLOR_META[swatch].label}
                          className={cn(
                            'flex size-5 items-center justify-center rounded-full border outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 active:scale-[0.95]',
                            editColor === swatch
                              ? 'border-foreground ring-2 ring-ring/40'
                              : 'border-transparent hover:scale-105'
                          )}
                          role="radio"
                          type="button"
                          onClick={() => setEditColor(swatch)}
                        >
                          <span
                            className={cn(
                              'size-3 rounded-full',
                              PIN_COLOR_META[swatch].dot
                            )}
                          />
                        </button>
                      ))}
                    </div>
                    <Input
                      autoFocus
                      className="h-7 text-xs"
                      placeholder="Label (optional)"
                      value={editLabel}
                      onChange={(event) => setEditLabel(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.stopPropagation();
                          cancelEditing();
                        }
                      }}
                    />
                    <Input
                      className="h-7 text-xs"
                      placeholder="Note for later (optional)"
                      value={editNote}
                      onChange={(event) => setEditNote(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.stopPropagation();
                          cancelEditing();
                        }
                      }}
                    />
                    <div className="flex justify-end gap-1">
                      <Button
                        className="h-6 px-2 text-[11px]"
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={cancelEditing}
                      >
                        Cancel
                      </Button>
                      <Button
                        className="h-6 px-2 text-[11px]"
                        size="xs"
                        type="submit"
                      >
                        Save
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="flex items-center justify-end gap-1 pt-0.5">
                    {isOrphaned && (
                      <Button
                        className="h-6 px-2 text-[11px]"
                        size="xs"
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          const relocated = relocateDocumentPin(editor, pin.id);

                          if (relocated?.range) {
                            jumpToPin(editor, pin.id);
                          }
                        }}
                      >
                        <RefreshCwIcon className="size-3" />
                        Re-locate
                      </Button>
                    )}
                    <Button
                      aria-label="Edit pin"
                      className="size-6 text-muted-foreground hover:text-foreground"
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                      onClick={() => startEditing(pin)}
                    >
                      <PencilIcon className="size-3" />
                    </Button>
                    <Button
                      aria-label="Copy pin link"
                      className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      size="xs"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        void handleCopyLink(pin.id);
                      }}
                    >
                      {copiedId === pin.id ? (
                        <CheckIcon className="size-3" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      {copiedId === pin.id ? 'Copied' : 'Copy link'}
                    </Button>
                    <Button
                      aria-label="Remove pin"
                      className="size-6 text-muted-foreground hover:text-destructive"
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        if (editingId === pin.id) setEditingId(null);
                        removeDocumentPin(editor, pin.id);
                      }}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
