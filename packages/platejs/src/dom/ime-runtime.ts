import type { Commit, Path, Point, TextSelection } from '../core';
import { mapPath, mapPoint } from '../core/step-mapping';
import type { MountedBlockSlotView } from './types';

export { isComposingKeyEvent } from './composing-key';

/** Tag forbidding adjacent text-leaf merges into/out of an actively composing node (GAP-02). */
export const DEFER_COMPOSITION_MERGE_TAG = 'defer-composition-merge';

/** Active IME composition lease state tracked across beforeinput and composition events. */
export interface CompositionLeaseState {
  active: boolean;
  blockIndex: number;
  parentPath: Path | null;
  phase: 'idle' | 'node' | 'rejected' | 'text';
  startPoint: Point | null;
}

export const createCompositionLease = (): CompositionLeaseState => ({
  active: false,
  blockIndex: -1,
  parentPath: null,
  phase: 'idle',
  startPoint: null,
});

export const syncCompositionPin = (
  slotView: MountedBlockSlotView,
  target = -1
): void => {
  slotView.clearPins?.('composition');
  if (target >= 0) slotView.pinBlock?.(target, 'composition');
};

export function setCompositionLease(
  lease: CompositionLeaseState,
  slotView: MountedBlockSlotView,
  active: boolean,
  point: Point | null = null,
  mode: 'node' | 'text' = 'text'
): void {
  lease.active = active;
  lease.startPoint = point;
  lease.parentPath = active ? (point ? point.path.slice(0, -1) : [0]) : null;
  lease.blockIndex = lease.parentPath?.[0] ?? -1;
  if (active) lease.phase = mode;
  else if (lease.phase !== 'rejected') lease.phase = 'idle';
  syncCompositionPin(slotView, lease.blockIndex);
}

export function mapCompositionCommit(
  lease: CompositionLeaseState,
  pending: TextSelection | null,
  commit: Commit,
  root: string | undefined,
  range: (a: Point, f?: Point) => TextSelection
): TextSelection | null {
  if (!lease.active || !lease.parentPath) return pending;
  let next = pending;
  for (const step of commit.steps) {
    const mapped = lease.startPoint && mapPoint(lease.startPoint, step, root);
    lease.startPoint = mapped;
    lease.parentPath = mapped
      ? mapped.path.slice(0, -1)
      : lease.parentPath && mapPath(lease.parentPath, step, root);
    lease.blockIndex = lease.parentPath?.[0] ?? -1;
    if (next) {
      const a = mapPoint(next.anchor, step, root);
      next = a && mapped ? range(a, mapped) : null;
    }
  }
  return next;
}
