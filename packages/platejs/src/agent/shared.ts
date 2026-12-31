import { bytesToHex } from '../internal/engine-kit';

/** Leaves out the fields that hold `undefined`, so records stay minimal on the wire. */
export const defined = <T extends object>(fields: T): T =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as T;

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** The SHA-256 of a text, from the platform, so a large page does not block. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);

  return bytesToHex(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  );
}
