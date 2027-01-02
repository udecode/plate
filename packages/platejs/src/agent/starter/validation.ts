import { canonicalJsonStringify } from '../../internal/engine-kit';
import { UNSEEN } from '../../safety/untrusted';
import { sha256Hex } from '../shared';

const MAX_TITLE_CHARS = 96;

/** Removes the controls that do not lay out text. */
export const stripControls = (text: string): string =>
  text.replace(UNSEEN.control, '');

/** Cleans a title of a thread to one bounded line, or gives the fallback for an empty one. */
export function sanitizeStarterThreadTitle(
  value: string,
  fallback = 'New agent thread'
): string {
  const title = stripControls(value).replace(/\s+/g, ' ').trim();

  return title.length > MAX_TITLE_CHARS
    ? `${title.slice(0, MAX_TITLE_CHARS - 3)}...`
    : title || fallback;
}

export const isStarterId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) &&
  !value.includes('..');

/** Checks an id of a tenant, a thread or an artifact, which must be safe in a path. */
export const validateStarterId = (
  value: unknown
):
  | { readonly id: string; readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-id' } =>
  isStarterId(value)
    ? { id: value, ok: true }
    : { ok: false, reason: 'invalid-id' };

/** JSON with sorted keys, so equal values always hash alike. */
export const canonicalizeStarterJson = (value: unknown): string =>
  canonicalJsonStringify(value);

/** The SHA-256 of a text, or of the canonical JSON of another value. */
export const computeCanonicalSha256Hex = (value: unknown): Promise<string> =>
  sha256Hex(typeof value === 'string' ? value : canonicalJsonStringify(value));
