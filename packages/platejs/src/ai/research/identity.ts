import { sha256HexSync } from '../../internal/edge-crypto';

/** Semantic version tag stamped on Deep Research plan and citation artifacts. */
export const DEEP_RESEARCH_ENGINE_VERSION = '1.0.0';

/** Maximum identifier length accepted for a Deep Research run ID. */
export const DEEP_RESEARCH_RUN_ID_MAX_LEN = 64;

/** Maximum length permitted for a normalized citation key. */
export const DEEP_RESEARCH_CITATION_KEY_MAX_LEN = 80;

/** Maximum object nesting depth accepted when canonicalizing research payloads. */
export const DEEP_RESEARCH_MAX_JSON_DEPTH = 16;

/** Maximum UTF-8 byte length permitted for canonicalized research payloads. */
export const DEEP_RESEARCH_MAX_JSON_BYTES = 65_536;

const CANONICAL_ID_PATTERN = /^[a-z][a-z0-9._:-]{0,127}$/;

const CITATION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

export const HEX_32_PATTERN = /^[0-9a-f]{32}$/;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function utf8Bytes(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

/** Serializes Deep Research payloads into deterministic key-sorted JSON within depth bounds. */
export function canonicalizeDeepResearchJson(
  value: unknown,
  depth = 0
): string {
  if (depth > 32) {
    throw new Error('Deep Research canonical JSON depth exceeded');
  }
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        'Deep Research canonical JSON rejects non-finite numbers'
      );
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) {
      throw new Error(
        'Deep Research canonical JSON rejects lone UTF-16 surrogates'
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (item === undefined) {
        throw new Error(
          'Deep Research canonical JSON rejects undefined array entries'
        );
      }
      parts.push(canonicalizeDeepResearchJson(item, depth + 1));
    }
    return `[${parts.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (PROTOTYPE_KEYS.has(key)) {
        throw new Error(
          `Deep Research canonical JSON rejects forbidden key "${key}"`
        );
      }
      if (hasLoneSurrogate(key)) {
        throw new Error(
          'Deep Research canonical JSON rejects lone UTF-16 surrogates in keys'
        );
      }
      const entry = record[key];
      if (entry === undefined) continue;
      parts.push(
        `${JSON.stringify(key)}:${canonicalizeDeepResearchJson(entry, depth + 1)}`
      );
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(
    `Deep Research canonical JSON rejects unsupported type "${typeof value}"`
  );
}

/** Validates path-safe Deep Research entity identifiers within length caps. */
export function isValidDeepResearchId(value: string, maxLen = 128): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxLen) return false;
  if (value.includes('..')) return false;
  return CANONICAL_ID_PATTERN.test(value);
}

/** Validates a Deep Research run identifier against format and length rules. */
export function isValidResearchRunId(value: string): boolean {
  return isValidDeepResearchId(value, DEEP_RESEARCH_RUN_ID_MAX_LEN);
}

/** Validates a citation key string used to link claims to sources. */
export function isValidResearchCitationKey(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > DEEP_RESEARCH_CITATION_KEY_MAX_LEN) {
    return false;
  }
  if (value.includes('..')) return false;
  return CITATION_KEY_PATTERN.test(value);
}

/** Derives a deterministic, collision-resistant citation key from a raw source ID. */
export function toResearchCitationKey(sourceId: string): string {
  const cleaned = sourceId
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[^a-z0-9]+/, '');
  const base = cleaned.length > 0 ? cleaned : 'src';
  if (base.length <= DEEP_RESEARCH_CITATION_KEY_MAX_LEN) {
    return base;
  }
  const suffix = sha256HexSync(sourceId).slice(0, 12);
  return `${base.slice(0, DEEP_RESEARCH_CITATION_KEY_MAX_LEN - 13)}-${suffix}`;
}
