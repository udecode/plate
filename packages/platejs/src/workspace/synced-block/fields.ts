import { isReserved } from '../../internal/engine-kit';

const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ACTOR_ID_RE = /^\S{1,128}$/;

/** Whether a value can be the id of an option or an item. */
export const isEntityId = (value: unknown): value is string =>
  typeof value === 'string' && ENTITY_ID_RE.test(value) && !isReserved(value);

export const isValidActorId = (value: unknown): value is string =>
  typeof value === 'string' && ACTOR_ID_RE.test(value) && !isReserved(value);

export const isText = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.length <= maxLength;

export const isOptionalText = (
  value: unknown,
  maxLength = Number.POSITIVE_INFINITY
): value is string | undefined =>
  value === undefined || isText(value, maxLength);

/** Whether a value is text that shows something. */
export const isTitle = (value: unknown, maxLength: number): value is string =>
  isText(value, maxLength) && value.trim() !== '';

/** What somebody typed as a title. It is empty for anything but text, which `isTitle` refuses. */
export const trimTitle = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** Leaves out the fields that have no value. */
export const compact = <T extends object>(record: T): T =>
  Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  ) as T;

export const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
};
