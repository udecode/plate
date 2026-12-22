import type { Point } from '../core';
import type { MountedBlockSlotView } from './types';

export { isComposingKeyEvent } from './composing-key';

/** Tag forbidding adjacent text-leaf merges into/out of an actively composing node (GAP-02). */
export const DEFER_COMPOSITION_MERGE_TAG = 'defer-composition-merge';

/** Active IME composition lease state tracked across beforeinput and composition events. */
export interface CompositionLeaseState {
  active: boolean;
  blockIndex: number;
  bufferedData: string;
  committedData: string;
  deferredResync: boolean;
  epoch: number;
  lastEndAt: number;
  startPoint: Point | null;
}

export interface ImeRuntimeContext {
  readonly getActiveTextPoint: () => Point | null;
  readonly slotView: MountedBlockSlotView;
}

export const createCompositionLease = (): CompositionLeaseState => ({
  active: false,
  blockIndex: -1,
  bufferedData: '',
  committedData: '',
  deferredResync: false,
  epoch: 0,
  lastEndAt: 0,
  startPoint: null,
});

export function beginComposition(
  lease: CompositionLeaseState,
  point: Point | null
): void {
  Object.assign(lease, {
    active: true,
    blockIndex: point?.path[0] ?? 0,
    bufferedData: '',
    committedData: '',
    deferredResync: false,
    epoch: lease.epoch + 1,
    startPoint: point,
  });
}

export function resetCompositionLease(
  lease: CompositionLeaseState,
  markEnd = false
): void {
  Object.assign(lease, {
    active: false,
    bufferedData: '',
    committedData: '',
    ...(markEnd ? { lastEndAt: Date.now() } : {}),
    startPoint: null,
  });
}

/** Dropped-`compositionend` watchdog (`PM#1625`). */
export function clearStaleComposition(
  event: Event,
  lease: CompositionLeaseState,
  onClear: (blockIndex: number) => void
): boolean {
  if (!lease.active) return false;
  if (event.type === 'keydown') {
    const ke = event as KeyboardEvent;
    if (
      ke.isComposing ||
      // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 is the cross-browser IME sentinel.
      ke.keyCode === 229 ||
      ke.key === 'Process' ||
      !ke.isTrusted
    ) {
      return false;
    }
  } else if (event.type === 'beforeinput') {
    const ie = event as InputEvent;
    if (
      ie.isComposing ||
      !ie.inputType ||
      ie.inputType.includes('Composition')
    ) {
      return false;
    }
  } else {
    return false;
  }
  const idx = lease.blockIndex;
  resetCompositionLease(lease, true);
  onClear(idx);
  return true;
}

/** Safari 100ms post-composition Enter guard (`PM#1639`, `WG-03`). */
export const isPostCompositionEnterGuard = (
  e: KeyboardEvent,
  lease: CompositionLeaseState,
  isSafari: boolean
): boolean =>
  isSafari &&
  e.key === 'Enter' &&
  !e.shiftKey &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  lease.lastEndAt > 0 &&
  Date.now() - lease.lastEndAt < 100;

/** Mobile autocapitalize `shiftKey` guard (`w3c/editing#542`). */
export const isMobileAutocapitalizeShift = (
  e: KeyboardEvent,
  isMobile: boolean
): boolean =>
  isMobile &&
  e.shiftKey &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  typeof e.key === 'string' &&
  e.key.length === 1;

/** Handles CJK/Android composition `beforeinput` updates. */
export function handleBeforeInputIme(
  event: InputEvent,
  lease: CompositionLeaseState,
  ctx: ImeRuntimeContext
): boolean {
  const { inputType } = event;
  if (
    inputType !== 'insertCompositionText' &&
    inputType !== 'deleteCompositionText'
  ) {
    return false;
  }
  if (!lease.active) {
    beginComposition(lease, ctx.getActiveTextPoint());
    ctx.slotView.pinBlock?.(lease.blockIndex, 'composition');
  }
  lease.bufferedData =
    inputType === 'deleteCompositionText' ? '' : (event.data ?? '');
  return true;
}
