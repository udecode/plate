const viewCleanups = new WeakMap<object, Set<() => void>>();

export const runCleanupsLifo = (
  cleanups: Iterable<() => void>,
  label: string
): void => {
  const ordered = [...cleanups].reverse();
  const errors: unknown[] = [];

  for (const cleanup of ordered) {
    try {
      cleanup();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, label);
};

export const releaseEditorViewLifetime = (view: object): void => {
  const cleanups = viewCleanups.get(view);

  if (!cleanups) return;

  viewCleanups.delete(view);
  const snapshot = [...cleanups];

  cleanups.clear();
  runCleanupsLifo(snapshot, 'Editor view lifetime release failed.');
};
