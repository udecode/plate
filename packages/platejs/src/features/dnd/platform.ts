import type { FacetNode } from '../../core';

export const pointerInputSlots: readonly FacetNode[] = [];
export const dndInputSlots: readonly FacetNode[] = [];

/** No-op server fallback for the drag runtime mount option. */
export function dragRuntime(): Record<string, never> {
  return {};
}
