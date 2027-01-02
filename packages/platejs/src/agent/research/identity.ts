import { sha256HexSync } from '../../internal/edge-crypto';

const CITATION_KEY_MAX_CHARS = 80;

export const isCitationKey = (value: string): boolean =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value) &&
  !value.includes('..');

/** Whether an id of a research run is safe in a path and within its limit. */
export const isValidResearchRunId = (value: string): boolean =>
  typeof value === 'string' &&
  /^[a-z][a-z0-9._:-]{0,63}$/.test(value) &&
  !value.includes('..');

/** The citation key of a source. A long id keeps a hash of the whole id. */
export function toResearchCitationKey(sourceId: string): string {
  const key =
    sourceId
      .toLowerCase()
      .replace(/[^a-z0-9._:-]+/g, '-')
      .replace(/\.{2,}/g, '-')
      .replace(/^[^a-z0-9]+/, '') || 'src';

  return key.length > CITATION_KEY_MAX_CHARS
    ? `${key.slice(0, CITATION_KEY_MAX_CHARS - 13)}-${sha256HexSync(sourceId).slice(0, 12)}`
    : key;
}
