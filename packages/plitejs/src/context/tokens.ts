import { canonicalJsonString } from '../core/canonical-digest';
import { sha256HexSync } from '../core/sha256';
import type { Descendant } from '../interfaces';
import { ContextValidationError, type TokenEstimator } from './types';

const utf8Encoder = new TextEncoder();

/** Computes exact UTF-8 encoded byte length of `text`. */
export const utf8ByteLength = (text: string): number =>
  utf8Encoder.encode(text).byteLength;

/**
 * Deterministic zero-dependency default `TokenEstimator` (`Math.ceil(utf8Bytes / 4)`).
 * Callers may supply an exact model tokenizer callback anywhere `estimateTokens` is accepted.
 */
export const defaultTokenEstimator: TokenEstimator = (text: string): number => {
  if (text.length === 0) return 0;

  return Math.ceil(utf8ByteLength(text) / 4);
};

/** Validates that a caller-supplied `TokenEstimator` returns a finite non-negative number. */
export const evaluateTokenEstimator = (
  estimator: TokenEstimator,
  text: string
): number => {
  const value = estimator(text);

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ContextValidationError(
      `TokenEstimator must return a finite non-negative number; received ${String(value)}.`
    );
  }

  return Math.ceil(value);
};

const blockHashCache = new WeakMap<object, string>();

/**
 * Computes the deterministic lowercase 64-char hex SHA-256 digest of a single AST node
 * (`sha256HexSync(canonicalJsonString(node))`), memoized by identity for frozen nodes.
 */
export const hashBlock = (node: Descendant): string => {
  const canCache =
    node !== null && typeof node === 'object' && Object.isFrozen(node);

  if (canCache) {
    const cached = blockHashCache.get(node);

    if (cached !== undefined) return cached;
  }

  const digest = sha256HexSync(canonicalJsonString(node));

  if (canCache) {
    blockHashCache.set(node, digest);
  }

  return digest;
};

/**
 * Computes the deterministic SHA-256 digest of a root's ordered top-level block hashes.
 * Scoped strictly to visible root children (excluding records and metadata) so unrelated
 * record writes or comments do not cause spurious structural CAS conflicts.
 */
export const hashRootChildren = (nodes: readonly Descendant[]): string => {
  const parts: string[] = [];

  for (const node of nodes) {
    parts.push(hashBlock(node));
  }

  return sha256HexSync(parts.join('\n'));
};
