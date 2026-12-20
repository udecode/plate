export const num = (v: unknown, fb = 0): number =>
  typeof v === 'number' ? v : fb;

export const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const initialState =
    rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined;
  const settings = { ...rec, ...initialState };
  const indentMax =
    typeof settings.indentMax === 'number' &&
    Number.isFinite(settings.indentMax)
      ? Math.max(0, Math.trunc(settings.indentMax))
      : Number.MAX_SAFE_INTEGER;
  const offset =
    typeof settings.offset === 'number' && settings.offset > 0
      ? settings.offset
      : 24;
  const unit = typeof settings.unit === 'string' ? settings.unit : 'px';
  return { indentMax, offset, unit };
};
