import { sameValue as isEqual } from '../core';
import { domStyle } from './html-dom.internal';

export type HtmlMatcher = Readonly<{
  attributes?: Readonly<Record<string, true | readonly string[]>>;
  className?: string;
  style?: Readonly<Record<string, '*' | readonly string[]>>;
  tag?: readonly string[];
}>;

const HTML_MATCHER_FIELDS = new Set([
  'attributes',
  'className',
  'style',
  'tag',
]);
export const HTML_ATTRIBUTE_RE = /^[a-z_:][a-z0-9_.:-]*$/;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NORMALIZED_STYLE_NAMES = new Map<string, string>();

export const normalizeStyleName = (name: string) => {
  if (name.startsWith('--') || !/[A-Z]/.test(name)) return name;
  let normalized = NORMALIZED_STYLE_NAMES.get(name);
  if (normalized === undefined) {
    normalized = name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    if (NORMALIZED_STYLE_NAMES.size < 256) {
      NORMALIZED_STYLE_NAMES.set(name, normalized);
    }
  }
  return normalized;
};

const normalizeMatchValues = (
  value: unknown,
  label: string,
  normalize: (item: string) => string = (item) => item
): readonly string[] => {
  const values = typeof value === 'string' ? [value] : value;
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.some((item) => typeof item !== 'string' || !item)
  ) {
    throw new Error(`${label} invalid`);
  }
  return [...new Set(values.map(normalize))];
};

const compileMatcherRecord = <W extends true | '*'>(
  raw: unknown,
  label: string,
  wildcard: W,
  normalizeKey: (rawName: string) => string
): Readonly<Record<string, W | readonly string[]>> => {
  if (!isRecord(raw)) throw new Error(`${label} invalid`);
  const entries = Object.entries(raw);
  if (!entries.length) throw new Error(`${label} empty`);
  const map = new Map<string, W | readonly string[]>();
  for (const [rawName, value] of entries) {
    const name = normalizeKey(rawName);
    const normalized =
      value === wildcard
        ? wildcard
        : normalizeMatchValues(value, `${label} ${name}`);
    const existing = map.get(name);
    if (existing !== undefined && !isEqual(existing, normalized)) {
      throw new Error(`${label} conflict "${name}"`);
    }
    map.set(name, normalized);
  }
  return Object.fromEntries(map);
};

export const compileMatcher = (
  owner: string,
  matcher: unknown,
  index: number
): HtmlMatcher => {
  const label = `${owner}[${index}]`;
  if (!isRecord(matcher)) throw new Error(`${label} object`);
  const fields = Object.keys(matcher);
  if (!fields.length || fields.some((f) => !HTML_MATCHER_FIELDS.has(f))) {
    throw new Error(`${label} fields`);
  }
  const compiled: {
    attributes?: Readonly<Record<string, true | readonly string[]>>;
    className?: string;
    style?: Readonly<Record<string, '*' | readonly string[]>>;
    tag?: readonly string[];
  } = {};
  if (matcher.tag !== undefined) {
    compiled.tag = normalizeMatchValues(matcher.tag, label, (i) =>
      i.toLowerCase()
    );
  }
  if (matcher.className !== undefined) {
    if (
      typeof matcher.className !== 'string' ||
      !matcher.className ||
      /\s/.test(matcher.className)
    ) {
      throw new Error(`${label} className`);
    }
    compiled.className = matcher.className;
  }
  if (matcher.attributes !== undefined) {
    compiled.attributes = compileMatcherRecord(
      matcher.attributes,
      label,
      true,
      (rawName) => {
        const name = rawName.toLowerCase();
        if (!HTML_ATTRIBUTE_RE.test(name)) throw new Error(`${label} attr`);
        return name;
      }
    );
  }
  if (matcher.style !== undefined) {
    compiled.style = compileMatcherRecord(
      matcher.style,
      label,
      '*',
      (rawName) => {
        if (!rawName) throw new Error(`${label} style`);
        return normalizeStyleName(rawName);
      }
    );
  }
  if (!Object.keys(compiled).length) throw new Error(`${label} empty`);
  return compiled;
};

const matchValue = (actual: string, expected: unknown) =>
  Array.isArray(expected) && expected.includes(actual);

const getStyleValue = (element: Element, key: string) => {
  const style = domStyle(element);
  if (!style) return '';
  const value = style.getPropertyValue(key);
  if (value) return value.trim();
  if (key.startsWith('--') || key.includes('-')) return '';
  const fallback = Reflect.get(style, key);
  return fallback ? String(fallback).trim() : '';
};

export const matches = (element: Element, matcher: HtmlMatcher) => {
  if (matcher.tag && !matchValue(element.tagName.toLowerCase(), matcher.tag)) {
    return false;
  }
  if (
    matcher.className &&
    (!element.hasAttribute('class') ||
      !element.classList.contains(matcher.className))
  ) {
    return false;
  }
  if (matcher.attributes) {
    if (!element.attributes.length) return false;
    for (const [name, expected] of Object.entries(matcher.attributes)) {
      if (expected === true) {
        if (!element.hasAttribute(name)) return false;
      } else {
        const actual = element.getAttribute(name);
        if (actual === null || !matchValue(actual, expected)) return false;
      }
    }
  }
  if (matcher.style) {
    if (!element.hasAttribute('style')) return false;
    for (const [name, expected] of Object.entries(matcher.style)) {
      const actual = getStyleValue(element, name);
      if (expected === '*' ? !actual : !matchValue(actual, expected)) {
        return false;
      }
    }
  }
  return true;
};
