import { type DocumentValue, cloneValue, isSafeObjectKey } from '../core';
import { isResourceBearingCss } from '../interchange/css-safety';
import {
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange/policy';
import {
  hasAsciiControl,
  hasDangerousUrlScheme,
  isSafeRasterDataImageUrl,
  sanitizeInterchangeSrcset,
} from '../interchange/url-policy';
import { isDocUrl } from './documents';

const IMPORT_URL_PROP_KEYS = new Set([
  'action',
  'cite',
  'dynsrc',
  'formaction',
  'href',
  'longdesc',
  'lowsrc',
  'ping',
  'poster',
  'sourceurl',
  'src',
  'srcset',
  'url',
  'usemap',
  'xlink:href',
  'xlinkhref',
  'xml:base',
]);

const IMPORT_FORBIDDEN_ATTR_KEYS = new Set([
  '-moz-binding',
  'behavior',
  'dangerouslysetinnerhtml',
  'innerhtml',
  'mozbinding',
  'outerhtml',
  'srcdoc',
]);

const INLINE_EVENT_KEY_RE = /^on[a-z]/i;

const STYLE_CLOSE_TAG_RE = /<\/\s*style\b/iu;

const MAX_IMPORT_DEPTH = 128;

const MAX_IMPORT_NODES = 100_000;

function sanitizeImportUrlValue(raw: string): string | null {
  if (hasAsciiControl(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (isDocUrl(trimmed)) return trimmed;
  if (isSafeRasterDataImageUrl(trimmed)) return trimmed;
  if (hasDangerousUrlScheme(trimmed)) return null;
  return sanitizeInterchangeUrl(trimmed, 'navigation');
}

function sanitizeImportPingValue(raw: string): string | null {
  if (hasAsciiControl(raw)) return null;
  const parts = raw.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return null;
  const sanitized: string[] = [];
  for (const part of parts) {
    const safe = sanitizeImportUrlValue(part);
    if (safe === null) return null;
    sanitized.push(safe);
  }
  return sanitized.join(' ');
}

interface SanitizeImportState {
  readonly active: WeakSet<object>;
  readonly memo: WeakMap<object, unknown>;
  visitedNodes: number;
}

interface SanitizeImportResult {
  readonly truncated: boolean;
  readonly value: unknown;
}

function sanitizeImportStyleObject(
  record: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (!isSafeObjectKey(key) || key !== key.trim()) continue;
    if (isForbiddenCssProperty(key)) continue;
    const val = record[key];
    if (typeof val === 'string') {
      if (isSafeInterchangeCssValue(val, key)) out[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeImportValue(
  value: unknown,
  state: SanitizeImportState,
  depth: number
): SanitizeImportResult {
  if (value === null || value === undefined || typeof value !== 'object') {
    return { truncated: false, value };
  }
  if (depth > MAX_IMPORT_DEPTH || state.visitedNodes >= MAX_IMPORT_NODES) {
    return { truncated: true, value: undefined };
  }
  if (state.active.has(value)) return { truncated: true, value: undefined };
  if (state.memo.has(value)) {
    return { truncated: false, value: state.memo.get(value) };
  }

  state.visitedNodes += 1;

  if (value instanceof Date) {
    const copy = new Date(value);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (ArrayBuffer.isView(value)) {
    const copy = cloneValue(value);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }

  state.active.add(value);
  try {
    let truncated = false;
    if (value instanceof Set) {
      const out = new Set<unknown>();
      for (const item of value) {
        if (typeof item === 'string') {
          if (!hasDangerousUrlScheme(item)) out.add(item);
        } else {
          const child = sanitizeImportValue(item, state, depth + 1);
          if (child.truncated) truncated = true;
          out.add(child.value);
        }
      }
      if (!truncated) state.memo.set(value, out);
      return { truncated, value: out };
    }
    if (value instanceof Map) {
      const out = new Map<unknown, unknown>();
      for (const [k, v] of value) {
        if (typeof k === 'string' && hasDangerousUrlScheme(k)) continue;
        if (typeof v === 'string' && hasDangerousUrlScheme(v)) continue;
        const sk =
          typeof k === 'string'
            ? { truncated: false, value: k }
            : sanitizeImportValue(k, state, depth + 1);
        const sv =
          typeof v === 'string'
            ? { truncated: false, value: v }
            : sanitizeImportValue(v, state, depth + 1);
        if (sk.truncated || sv.truncated) truncated = true;
        out.set(sk.value, sv.value);
      }
      if (!truncated) state.memo.set(value, out);
      return { truncated, value: out };
    }
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      for (const item of value) {
        if (typeof item === 'string') {
          if (!hasDangerousUrlScheme(item)) arr.push(item);
        } else {
          const child = sanitizeImportValue(item, state, depth + 1);
          if (child.truncated) truncated = true;
          arr.push(child.value);
        }
      }
      if (!truncated) state.memo.set(value, arr);
      return { truncated, value: arr };
    }

    const record = value as Record<string, unknown>;
    const isObjectOrEmbed = record.type === 'object' || record.type === 'embed';
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (!isSafeObjectKey(key)) continue;
      const lowerKey = key.toLowerCase();
      if (
        INLINE_EVENT_KEY_RE.test(key) ||
        IMPORT_FORBIDDEN_ATTR_KEYS.has(lowerKey)
      ) {
        continue;
      }
      const rawVal = record[key];
      if (lowerKey === 'style') {
        if (typeof rawVal === 'string') {
          const safeCss = sanitizeInterchangeStyleString(rawVal);
          if (safeCss.length > 0) out[key] = safeCss;
        } else if (
          rawVal !== null &&
          typeof rawVal === 'object' &&
          !Array.isArray(rawVal)
        ) {
          out[key] = sanitizeImportStyleObject(
            rawVal as Readonly<Record<string, unknown>>
          );
        }
        continue;
      }
      if (typeof rawVal === 'string') {
        if (lowerKey === 'srcset') {
          const safe = sanitizeInterchangeSrcset(rawVal, 'image');
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (lowerKey === 'ping') {
          const safe = sanitizeImportPingValue(rawVal);
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (
          IMPORT_URL_PROP_KEYS.has(lowerKey) ||
          (lowerKey === 'data' && isObjectOrEmbed)
        ) {
          const safe = sanitizeImportUrlValue(rawVal);
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (
          lowerKey !== 'text' &&
          (hasDangerousUrlScheme(rawVal) ||
            isResourceBearingCss(rawVal) ||
            STYLE_CLOSE_TAG_RE.test(rawVal))
        ) {
          continue;
        }
        out[key] = rawVal;
        continue;
      }
      const child = sanitizeImportValue(rawVal, state, depth + 1);
      if (child.truncated) truncated = true;
      out[key] = child.value;
    }
    if (!truncated) state.memo.set(value, out);
    return { truncated, value: out };
  } finally {
    state.active.delete(value);
  }
}

export function sanitizeWorkspaceDocument(doc: DocumentValue): DocumentValue {
  const state: SanitizeImportState = {
    active: new WeakSet(),
    memo: new WeakMap(),
    visitedNodes: 0,
  };
  return sanitizeImportValue(doc, state, 0).value as DocumentValue;
}
