import type { BlockPlacer } from './contracts';

/** View-local bridge allowing pagination to attach a `BlockPlacer` and run idle settlement over live toroidal slots. */
export interface ToroidalPlacerHost {
  readonly consumeChangedIndices?: () => readonly number[];
  readonly getNaturalHeight: (index: number) => number;
  readonly hasUnmeasuredBlocks: () => boolean;
  readonly isBlockMeasured: (index: number) => boolean;
  readonly measureNextBatch: (maxBudgetMs: number) => boolean;
  readonly setBreakHeightResolver?: (
    resolver: ((key: string) => number) | null
  ) => void;
  readonly setPlacer: (placer: BlockPlacer | null) => void;
}

const TOROIDAL_PLACER_HOSTS = new WeakMap<HTMLElement, ToroidalPlacerHost>();

/** Registers an active toroidal placer host on `editable` and returns its disposer. */
export function registerToroidalPlacerHost(
  editable: HTMLElement,
  host: ToroidalPlacerHost
): () => void {
  TOROIDAL_PLACER_HOSTS.set(editable, host);
  return () => {
    if (TOROIDAL_PLACER_HOSTS.get(editable) === host) {
      TOROIDAL_PLACER_HOSTS.delete(editable);
    }
  };
}

/** Returns the active toroidal placer host registered for `editable`, if any. */
export const getToroidalPlacerHost = (
  editable: HTMLElement | null | undefined
): ToroidalPlacerHost | null =>
  editable ? (TOROIDAL_PLACER_HOSTS.get(editable) ?? null) : null;
