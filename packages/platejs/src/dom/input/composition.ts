import type { Point } from '../../core';
import type { CompositionLeaseState } from '../ime-runtime';

export function beginComposition(
  lease: CompositionLeaseState,
  point: Point | null
) {
  lease.active = true;
  lease.bufferedData = '';
  lease.epoch += 1;
  lease.deferredResync = false;
  lease.startPoint = point;
  lease.blockIndex = point?.path[0] ?? 0;
}
