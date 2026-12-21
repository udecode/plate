export const pointerInputSlots = { inputStages: [] };
export const dndInputSlots = { inputStages: [] };
/** No-op server fallback for the drag runtime mount option. */
export function dragRuntime(): Record<string, never> {
  return {};
}
