/** Collect input registrations without loading a view runtime. */
export function inputStages<T>(...entries: T[]) {
  return { inputStages: entries };
}
