import type { BlockPlacer } from './contracts';

export type ToroidalSlotChange = Readonly<{
  readonly mounted: ReadonlyArray<readonly [number, HTMLElement]>;
  readonly unmounted: readonly number[];
}>;

/** View-local bridge allowing pagination to attach a `BlockPlacer` and run idle settlement over live toroidal slots. */
export interface ToroidalPlacerHost {
  readonly consumeChangedIndices?: () => readonly number[];
  readonly getBlockMargins?: (
    index: number
  ) => Readonly<{ marginBottom: number; marginTop: number }> | undefined;
  readonly getMountedSlot?: (index: number) => HTMLElement | null;
  readonly getMountedSlots?: () => ReadonlyMap<number, HTMLElement>;
  readonly getNaturalHeight: (index: number) => number;
  readonly getScrollContainer?: () => HTMLElement | null;
  readonly hasUnmeasuredBlocks: () => boolean;
  readonly isBlockMeasured: (index: number) => boolean;
  readonly isPrinting?: () => boolean;
  readonly measureNextBatch: (maxBudgetMs: number) => boolean;
  readonly setBreakHeightResolver?: (
    resolver: ((key: string) => number) | null
  ) => void;
  readonly setPlacer: (
    placer: BlockPlacer | null,
    options?: Readonly<{ readonly preserveAnchor?: boolean }>
  ) => void;
  readonly subscribeSlotsChanged?: (
    listener: (change: ToroidalSlotChange) => void
  ) => () => void;
}

const TOROIDAL_PLACER_HOSTS = new WeakMap<HTMLElement, ToroidalPlacerHost>();
const TOROIDAL_HOST_LISTENERS = new WeakMap<
  HTMLElement,
  Set<(host: ToroidalPlacerHost | null) => void>
>();

const notifyHostListeners = (
  editable: HTMLElement,
  host: ToroidalPlacerHost | null
) => {
  const listeners = TOROIDAL_HOST_LISTENERS.get(editable);
  if (!listeners) return;
  for (const l of Array.from(listeners)) l(host);
};

/** Registers an active toroidal placer host on `editable` and returns its disposer. */
export function registerToroidalPlacerHost(
  editable: HTMLElement,
  host: ToroidalPlacerHost
): () => void {
  TOROIDAL_PLACER_HOSTS.set(editable, host);
  notifyHostListeners(editable, host);
  return () => {
    if (TOROIDAL_PLACER_HOSTS.get(editable) === host) {
      TOROIDAL_PLACER_HOSTS.delete(editable);
      notifyHostListeners(editable, null);
    }
  };
}

/** Subscribes to toroidal placer host registration changes on `editable`. */
export function subscribeToroidalPlacerHost(
  editable: HTMLElement,
  listener: (host: ToroidalPlacerHost | null) => void
): () => void {
  let set = TOROIDAL_HOST_LISTENERS.get(editable);
  if (!set) {
    set = new Set();
    TOROIDAL_HOST_LISTENERS.set(editable, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) TOROIDAL_HOST_LISTENERS.delete(editable);
  };
}

/** Returns the active toroidal placer host registered for `editable`, if any. */
export const getToroidalPlacerHost = (
  editable: HTMLElement | null | undefined
): ToroidalPlacerHost | null =>
  editable ? (TOROIDAL_PLACER_HOSTS.get(editable) ?? null) : null;
