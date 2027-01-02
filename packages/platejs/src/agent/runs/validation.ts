import { sha256HexSync } from '../../internal/edge-crypto';
import { isRecord } from '../../internal/engine-kit';
import { LONE_SURROGATE_RE } from '../../safety/untrusted';
import {
  CanonicalJsonError,
  isPrototypeKey,
  strictJson,
  utf8Size,
} from '../canonical-json';

const IDENTIFIER_RE = /^[a-z][a-z0-9._:-]{0,127}$/;
const MAX_JSON_BYTES = 65_536;
const MAX_JSON_KEYS = 256;
export const MAX_JSON_DEPTH = 16;

/** Why a value was refused, with a code for a machine and a detail for a person. */
export type Refusal = Readonly<{ code: string; detail: string; ok: false }>;

/** A check that refuses a value when `isBroken` holds. */
export type Rule = readonly [isBroken: boolean, code: string, detail: string];

export const refuse = <T extends string>(code: T, detail: string) =>
  ({ code, detail, ok: false }) as const;

export const findRefusal = (rules: readonly Rule[]): Refusal | null => {
  const broken = rules.find(([isBroken]) => isBroken);

  return broken ? refuse(broken[1], broken[2]) : null;
};

/** Refuses what is not a plain set of fields. */
export const refuseFields = (
  input: unknown,
  code: string,
  detail: string
): Refusal | null => {
  if (!isRecord(input)) return refuse(code, detail);
  const key = Object.keys(input).find(isPrototypeKey);

  return key === undefined
    ? null
    : refuse('prototype-key', `Forbidden key "${key}".`);
};

export const isText = (
  value: unknown,
  maxChars = Number.POSITIVE_INFINITY
): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= maxChars;

export const isListOf = <T>(
  value: unknown,
  test: (item: unknown) => item is T
): value is readonly T[] => Array.isArray(value) && value.every((v) => test(v));

/** Sorts and drops repeats, so that the order of a list never changes its digest. */
export const uniqueSorted = (values: readonly string[]): string[] =>
  [...new Set(values)].sort();

/** Whether a value is safe as the id of a tool, a connector or a task. */
export const isValidAutomationIdentifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  IDENTIFIER_RE.test(value) &&
  !isPrototypeKey(value);

/** The SHA-256 of a text. It throws on half a surrogate pair, which has no UTF-8 form. */
export function automationSha256HexSync(input: string): string {
  if (LONE_SURROGATE_RE.test(input)) throw new Error('lone-surrogate');

  return sha256HexSync(input);
}

/** Writes a value as the one JSON text that a digest can bind. */
export function canonicalAutomationJson(
  value: unknown
): Readonly<{ canonicalJson: string; ok: true }> | Refusal {
  try {
    const canonicalJson = strictJson(value, {
      maxDepth: MAX_JSON_DEPTH,
      maxKeys: MAX_JSON_KEYS,
    });
    const bytes = utf8Size(canonicalJson);

    return bytes > MAX_JSON_BYTES
      ? refuse(
          'byte-limit-exceeded',
          `Serialized payload (${bytes} bytes) exceeded maximum of ${MAX_JSON_BYTES} bytes.`
        )
      : { canonicalJson, ok: true };
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      return refuse(error.code, error.message);
    }
    throw error;
  }
}

/** The digest of a value that this package builds itself. */
export function digestOf(value: unknown, name: string): string {
  const canonical = canonicalAutomationJson(value);
  if (!canonical.ok) throw new Error(`Invalid ${name}: ${canonical.detail}`);

  return automationSha256HexSync(canonical.canonicalJson);
}

/** The digest that ties the approval of a person to the exact arguments of a call. */
export function computeToolArgumentsDigestSha256(
  args: unknown
):
  | Readonly<{ canonicalJson: string; digestSha256: string; ok: true }>
  | Refusal {
  if (!isRecord(args)) {
    return refuse(
      'invalid-arguments-root',
      'Tool arguments must be a plain JSON object.'
    );
  }
  const canonical = canonicalAutomationJson(args);

  return canonical.ok
    ? {
        ...canonical,
        digestSha256: automationSha256HexSync(canonical.canonicalJson),
      }
    : canonical;
}
