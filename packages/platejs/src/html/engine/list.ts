import { isPlainObj, isString } from '../../core/plugin-utils';
import { words } from '../../core/render-values';

export type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
export type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
export const LIST_MARKER = 'html.list-marker';

export const NUMBERED_ONLY_LIST_STYLES =
  /*#__PURE__*/
  words(
    'decimal decimal-leading-zero lower-alpha lower-alpha-bracket-end lower-roman upper-alpha upper-alpha-bracket-end upper-roman'
  );

export const num = (v: unknown, fb = 0) => (typeof v === 'number' ? v : fb);
export const isSafeListOrdinal = (v: unknown): v is number =>
  Number.isSafeInteger(v);
export const isDepth = (v: unknown) => isSafeListOrdinal(v) && v > 0;

export const resolveIndentOptions = (options: unknown) => {
  const given = options as Record<string, unknown> | null | undefined;
  const { indentMax, offset, unit }: Record<string, unknown> = {
    ...given,
    ...(given?.initialState as object | undefined),
  };
  return {
    indentMax: Number.isFinite(indentMax)
      ? Math.max(0, Math.trunc(num(indentMax)))
      : Number.MAX_SAFE_INTEGER,
    offset: num(offset) > 0 ? num(offset) : 24,
    unit: isString(unit) ? unit : 'px',
  };
};

export const indentTargetTypes = (
  options: Readonly<{ targetPlugins?: unknown }>
): string[] =>
  Array.isArray(options.targetPlugins)
    ? options.targetPlugins.map((t) => (typeof t === 'string' ? t : t.key))
    : ['paragraph'];

const isMissingOr = (v: unknown, test: (v: unknown) => boolean) =>
  v === undefined || test(v);
export const isPlainListLevels = (v: unknown): v is ResolvedListLevels =>
  isPlainObj(v) &&
  Object.entries(v).every(
    ([k, level]) =>
      /^[1-9]\d*$/.test(k) &&
      isPlainObj(level) &&
      isMissingOr(level.label, isString) &&
      isMissingOr(level.restartAfter, (n) => isSafeListOrdinal(n) && n >= 0) &&
      isMissingOr(level.start, isSafeListOrdinal) &&
      isMissingOr(level.style, (s) => isString(s) && s !== '')
  );
