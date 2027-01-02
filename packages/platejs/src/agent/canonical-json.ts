import { canonicalJson, isPlainRecord, isRecord } from '../internal/engine-kit';
import { LONE_SURROGATE_RE } from '../safety/untrusted';

type CanonicalJsonFault =
  | 'depth-exceeded'
  | 'invalid-number'
  | 'key-limit-exceeded'
  | 'lone-surrogate'
  | 'prototype-key'
  | 'unsupported-type';

export class CanonicalJsonError extends Error {
  readonly code: CanonicalJsonFault;
  constructor(code: CanonicalJsonFault, message: string) {
    super(message);
    this.code = code;
    this.name = 'CanonicalJsonError';
  }
}

/** Whether a key would reach the prototype of an object. */
export const isPrototypeKey = (key: string): boolean =>
  key === '__proto__' || key === 'constructor' || key === 'prototype';

export const utf8Size = (text: string): number =>
  new TextEncoder().encode(text).length;

/**
 * Canonical JSON of a value that a digest binds. It throws where JSON would
 * change the value without a word, or where two parsers could disagree.
 * `allowLoneSurrogates` is for text that people wrote, which stays escaped.
 */
export function strictJson(
  value: unknown,
  {
    allowLoneSurrogates = false,
    maxDepth = 32,
    maxKeys = Number.POSITIVE_INFINITY,
  }: Readonly<{
    allowLoneSurrogates?: boolean;
    maxDepth?: number;
    maxKeys?: number;
  }> = {}
): string {
  let keyCount = 0;
  const fail = (code: CanonicalJsonFault, message: string): never => {
    throw new CanonicalJsonError(code, message);
  };
  const checkText = (text: string): void => {
    if (!allowLoneSurrogates && LONE_SURROGATE_RE.test(text)) {
      fail('lone-surrogate', 'Unpaired UTF-16 surrogates are rejected.');
    }
  };
  const encodeAt =
    (depth: number) =>
    (node: unknown): string => {
      if (depth > maxDepth) {
        fail('depth-exceeded', `JSON depth exceeded maximum of ${maxDepth}.`);
      }
      if (typeof node === 'string') checkText(node);
      else if (typeof node === 'number' && !Number.isFinite(node)) {
        fail(
          'invalid-number',
          'Non-finite numbers (NaN/Infinity) are rejected.'
        );
      } else if (isRecord(node)) {
        for (const key of Object.keys(node)) {
          if (isPrototypeKey(key)) {
            fail('prototype-key', `Forbidden key "${key}" rejected.`);
          }
          checkText(key);
          if (node[key] !== undefined) keyCount += 1;
        }
        if (keyCount > maxKeys) {
          fail(
            'key-limit-exceeded',
            `JSON key count exceeded maximum of ${maxKeys}.`
          );
        }
      }

      const isPlain = isRecord(node)
        ? isPlainRecord(node)
        : typeof node !== 'bigint';

      return (
        (isPlain
          ? canonicalJson(
              // An empty slot becomes undefined, which the next level refuses.
              Array.isArray(node) ? Array.from(node) : node,
              encodeAt(depth + 1)
            )
          : null) ??
        fail('unsupported-type', `Unsupported JSON value type: ${typeof node}.`)
      );
    };

  return encodeAt(0)(value);
}
