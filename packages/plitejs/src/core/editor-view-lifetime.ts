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

export const registerEditorViewLifetimeCleanup = (
  view: object,
  cleanup: () => void
): (() => void) => {
  const cleanups = viewCleanups.get(view) ?? new Set<() => void>();

  cleanups.add(cleanup);
  viewCleanups.set(view, cleanups);
  let active = true;

  return () => {
    if (!active) return;

    active = false;
    cleanups.delete(cleanup);
    if (viewCleanups.get(view) === cleanups && cleanups.size === 0) {
      viewCleanups.delete(view);
    }
  };
};

export const releaseEditorViewLifetime = (view: object): void => {
  const cleanups = viewCleanups.get(view);

  if (!cleanups) return;

  viewCleanups.delete(view);
  const snapshot = [...cleanups];

  cleanups.clear();
  runCleanupsLifo(snapshot, 'Editor view lifetime release failed.');
};
