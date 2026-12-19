import type { Descendant, Editor, NodeKey, Path } from '../core';
import { getRawSession } from '../core/commit-pipeline';
import type { DOMSyncTrack } from './types';

export const DRAG_SESSION_MIME = 'application/x-editor-drag-session';
export const DRAG_INDEX_MIME = 'application/x-editor-block-index';
export const DRAGGING_ATTR = 'data-editor-dragging';
export const AUTOSCROLL_BAND_PX = 48;

const MOUNTED_VIEWS_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.mountedViews');
const DROP_INDICATOR_BUS_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.dropIndicatorBus');
const DRAG_SESSION_CHECK_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.dragSessionState');

export function hasActiveDragSession(doc: Document): boolean {
  const store = (globalThis as Record<symbol, unknown>)[
    DRAG_SESSION_CHECK_SYMBOL
  ] as
    | {
        readonly activeGlobal?: { readonly cancelled?: boolean } | null;
        readonly byDoc?: WeakMap<
          Document,
          { readonly active?: { readonly cancelled?: boolean } | null }
        >;
      }
    | undefined;
  const session = store?.byDoc?.get(doc)?.active ?? store?.activeGlobal ?? null;
  return Boolean(session && !session.cancelled);
}

/** Registry entry describing a mounted editor view and its DOM helpers. */
export interface MountedViewEntry {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly host: HTMLElement;
  readonly isReadOnly: () => boolean;
  readonly resolveDOMPoint?: (
    point: unknown,
    preferAfterBoundary?: boolean
  ) => { readonly node: Node; readonly offset: number } | null;
  readonly resolveDOMRange?: (range: unknown) => Range | null;
  readonly reveal?: (target?: unknown, scrollOpts?: unknown) => boolean;
  readonly root: string | undefined;
  readonly scrollContainer?: HTMLElement | null;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean
  ) => void;
}

interface MountedViewsRegistry {
  readonly lastFocusedByEditor: WeakMap<object, MountedViewEntry>;
  readonly views: Set<MountedViewEntry>;
}

function getMountedViewsRegistry(): MountedViewsRegistry {
  const g = globalThis as Record<symbol, unknown>;
  let reg = g[MOUNTED_VIEWS_SYMBOL] as MountedViewsRegistry | undefined;
  if (!reg) {
    reg = {
      lastFocusedByEditor: new WeakMap<object, MountedViewEntry>(),
      views: new Set<MountedViewEntry>(),
    };
    g[MOUNTED_VIEWS_SYMBOL] = reg;
  }
  return reg;
}

export function registerMountedView(entry: MountedViewEntry): () => void {
  const reg = getMountedViewsRegistry();
  reg.views.add(entry);
  const initialSessionKey = getRawSession(entry.editor);
  return () => {
    reg.views.delete(entry);
    const currentSessionKey = getRawSession(entry.editor);
    if (reg.lastFocusedByEditor.get(currentSessionKey) === entry) {
      reg.lastFocusedByEditor.delete(currentSessionKey);
    }
    if (
      initialSessionKey !== currentSessionKey &&
      reg.lastFocusedByEditor.get(initialSessionKey) === entry
    ) {
      reg.lastFocusedByEditor.delete(initialSessionKey);
    }
    publishDropIndicator(entry.editable, null);
  };
}

export function setLastFocusedMountedView(entry: MountedViewEntry): void {
  getMountedViewsRegistry().lastFocusedByEditor.set(
    getRawSession(entry.editor),
    entry
  );
}

/** Returns the most recently focused connected view entry for an editor. */
export function getLastFocusedViewForEditor(
  editor: Editor
): MountedViewEntry | null {
  const entry = getMountedViewsRegistry().lastFocusedByEditor.get(
    getRawSession(editor)
  );
  if (!entry || !entry.editable.isConnected) return null;
  return entry;
}

/** Returns all connected mounted view entries associated with an editor session. */
export function getMountedViewsForEditor(
  editor: Editor
): readonly MountedViewEntry[] {
  const targetSession = getRawSession(editor);
  const out: MountedViewEntry[] = [];
  for (const v of getMountedViewsRegistry().views) {
    if (getRawSession(v.editor) === targetSession && v.editable.isConnected) {
      out.push(v);
    }
  }
  return out;
}

/** Returns all connected mounted editor view entries across the document. */
export function getAllMountedViews(): readonly MountedViewEntry[] {
  const out: MountedViewEntry[] = [];
  for (const v of getMountedViewsRegistry().views) {
    if (v.editable.isConnected) {
      out.push(v);
    }
  }
  return out;
}

/** Where a block drop would land in one view, with the viewport line to paint. */
export interface DropIndicator {
  readonly axis: 'x' | 'y';
  readonly edge: 'after' | 'before';
  readonly key: NodeKey;
  readonly line: Readonly<{
    readonly height: number;
    readonly width: number;
    readonly x: number;
    readonly y: number;
  }>;
}

export interface ResolvedBlockDropTarget extends DropIndicator {
  readonly dropEdge?: 'after' | 'before' | 'inside';
  readonly side?: 'end' | 'start';
  readonly targetIdx: number;
  readonly targetPath: Path;
  readonly targetView: MountedViewEntry;
}

/** Drag-and-drop port API exposing target resolution and drop indicator control. */
export interface DOMDragPortApi {
  readonly indicate: (
    target: DropIndicator | ResolvedBlockDropTarget | null
  ) => void;
  readonly readDropIndicator: () => DropIndicator | null;
  readonly resolveTarget: (
    input: {
      readonly altKey?: boolean;
      readonly clientX: number;
      readonly clientY: number;
      readonly ctrlKey?: boolean;
      readonly dataTransfer?: DataTransfer | null;
      readonly target?: EventTarget | null;
    },
    opts?: {
      readonly copy?: boolean;
      readonly files?: Descendant | readonly Descendant[];
      readonly from?: Editor;
      readonly insert?: Descendant | readonly Descendant[];
      readonly nodes?: readonly NodeKey[];
    }
  ) => ResolvedBlockDropTarget | null;
  readonly start: (
    event: DragEvent,
    opts?: {
      readonly node?: Descendant;
      readonly nodes?: ReadonlyArray<Descendant | NodeKey | Path>;
    }
  ) => Readonly<{
    readonly origin: Readonly<{ readonly x: number; readonly y: number }>;
    readonly previews: readonly HTMLElement[];
  }> | null;
  readonly subscribeDropIndicator: (listener: () => void) => () => void;
}

export interface DragRuntimeHandle {
  readonly destroy: () => void;
  readonly dragApi: DOMDragPortApi;
  readonly handleDragStart: (event: DragEvent) => void;
  readonly resetDrag: () => void;
}

interface DropIndicatorBusEntry {
  readonly listeners: Set<() => void>;
  value: DropIndicator | null;
}

interface DropIndicatorBus {
  readonly entries: WeakMap<object, DropIndicatorBusEntry>;
  readonly painted: Set<object>;
}

function getDropIndicatorBus(): DropIndicatorBus {
  const g = globalThis as Record<symbol, unknown>;
  let bus = g[DROP_INDICATOR_BUS_SYMBOL] as DropIndicatorBus | undefined;
  if (!bus) {
    bus = {
      entries: new WeakMap<object, DropIndicatorBusEntry>(),
      painted: new Set<object>(),
    };
    g[DROP_INDICATOR_BUS_SYMBOL] = bus;
  }
  return bus;
}

function sameDropIndicator(
  a: DropIndicator | null,
  b: DropIndicator | null
): boolean {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.key === b.key &&
      a.edge === b.edge &&
      a.axis === b.axis &&
      a.line.x === b.line.x &&
      a.line.y === b.line.y &&
      a.line.width === b.line.width &&
      a.line.height === b.line.height
    )
  );
}

/** Publishes or clears the active drag drop indicator for a target object. */
export function publishDropIndicator(
  target: object,
  value: DropIndicator | null
): void {
  const bus = getDropIndicatorBus();
  let entry = bus.entries.get(target);
  if (!entry) {
    if (!value) return;
    entry = { listeners: new Set(), value: null };
    bus.entries.set(target, entry);
  }
  if (sameDropIndicator(entry.value, value)) return;
  entry.value = value;
  if (value) bus.painted.add(target);
  else bus.painted.delete(target);
  for (const listener of [...entry.listeners]) {
    try {
      listener();
    } catch {
      // Isolate throwing drop-indicator listeners.
    }
  }
}

/** Clears all active drop indicators except those in an optional exclusion set. */
export function clearDropIndicators(except?: ReadonlySet<object>): void {
  const bus = getDropIndicatorBus();
  for (const target of [...bus.painted]) {
    if (except?.has(target)) continue;
    publishDropIndicator(target, null);
  }
}

/** Reads the currently published drop indicator for a target object. */
export function readDropIndicator(target: object): DropIndicator | null {
  return getDropIndicatorBus().entries.get(target)?.value ?? null;
}

/** Subscribes to drop indicator changes on a target and returns an unsubscribe callback. */
export function subscribeDropIndicator(
  target: object,
  listener: () => void
): () => void {
  const bus = getDropIndicatorBus();
  let entry = bus.entries.get(target);
  if (!entry) {
    entry = { listeners: new Set(), value: null };
    bus.entries.set(target, entry);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}
