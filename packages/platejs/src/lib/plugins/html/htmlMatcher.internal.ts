import isEqual from 'lodash/isEqual.js';

import type { HtmlMatcher } from '../../plugin';
import { getDomAttributes } from './htmlDom';

const HTML_MATCHER_FIELDS = new Set([
  'attributes',
  'className',
  'style',
  'tag',
]);
export const HTML_ATTRIBUTE_RE = /^[a-z_:][a-z0-9_.:-]*$/;
const HTML_CLASS_WHITESPACE_RE = /\s/;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const UPPERCASE_ASCII_RE = /[A-Z]/;
const NORMALIZED_STYLE_NAMES = new Map<string, string>();

export const normalizeStyleName = (name: string) => {
  if (name.startsWith('--') || !UPPERCASE_ASCII_RE.test(name)) return name;
  let normalized = NORMALIZED_STYLE_NAMES.get(name);

  if (normalized === undefined) {
    normalized = name.replaceAll(
      /[A-Z]/g,
      (letter) => `-${letter.toLowerCase()}`
    );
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
    values.length === 0 ||
    values.some((item) => typeof item !== 'string' || item.length === 0)
  ) {
    throw new Error(`${label} must be a non-empty string or string array.`);
  }

  return Object.freeze([...new Set(values.map(normalize))]);
};

/** @internal */
export const compileMatcher = (
  owner: string,
  matcher: unknown,
  index: number
): HtmlMatcher => {
  const label = `Plate HTML mapping "${owner}" matcher ${index}`;

  if (!isRecord(matcher)) throw new Error(`${label} must be an object.`);
  const fields = Object.keys(matcher);

  if (fields.length === 0) {
    throw new Error(`${label} must define at least one matcher field.`);
  }
  fields.forEach((field) => {
    if (!HTML_MATCHER_FIELDS.has(field)) {
      throw new Error(`${label} has unknown field "${field}".`);
    }
  });

  const compiled: {
    attributes?: Readonly<Record<string, true | readonly string[]>>;
    className?: string;
    style?: Readonly<Record<string, '*' | readonly string[]>>;
    tag?: readonly string[];
  } = {};

  if (matcher.tag !== undefined) {
    compiled.tag = normalizeMatchValues(matcher.tag, `${label} tag`, (item) =>
      item.toLowerCase()
    );
  }
  if (matcher.className !== undefined) {
    if (
      typeof matcher.className !== 'string' ||
      matcher.className.length === 0 ||
      HTML_CLASS_WHITESPACE_RE.test(matcher.className)
    ) {
      throw new Error(`${label} className must be one non-empty class token.`);
    }
    compiled.className = matcher.className;
  }
  if (matcher.attributes !== undefined) {
    if (!isRecord(matcher.attributes)) {
      throw new Error(`${label} attributes must be an object.`);
    }
    const attributes = new Map<string, true | readonly string[]>();

    if (Object.keys(matcher.attributes).length === 0) {
      throw new Error(`${label} attributes cannot be empty.`);
    }
    Object.entries(matcher.attributes).forEach(([rawName, value]) => {
      const name = rawName.toLowerCase();

      if (!HTML_ATTRIBUTE_RE.test(name)) {
        throw new Error(`${label} has invalid attribute "${rawName}".`);
      }
      const normalized =
        value === true
          ? true
          : normalizeMatchValues(value, `${label} attribute "${name}"`);
      const existing = attributes.get(name);

      if (existing !== undefined && !isEqual(existing, normalized)) {
        throw new Error(`${label} has conflicting attribute "${name}".`);
      }
      attributes.set(name, normalized);
    });
    compiled.attributes = Object.freeze(Object.fromEntries(attributes));
  }
  if (matcher.style !== undefined) {
    if (!isRecord(matcher.style)) {
      throw new Error(`${label} style must be an object.`);
    }
    const styles = new Map<string, '*' | readonly string[]>();

    if (Object.keys(matcher.style).length === 0) {
      throw new Error(`${label} style cannot be empty.`);
    }
    Object.entries(matcher.style).forEach(([rawName, value]) => {
      if (!rawName) throw new Error(`${label} has an empty style key.`);
      const name = normalizeStyleName(rawName);
      const normalized =
        value === '*'
          ? '*'
          : normalizeMatchValues(value, `${label} style "${name}"`);
      const existing = styles.get(name);

      if (existing !== undefined && !isEqual(existing, normalized)) {
        throw new Error(`${label} has conflicting style key "${name}".`);
      }
      styles.set(name, normalized);
    });
    compiled.style = Object.freeze(Object.fromEntries(styles));
  }
  if (Object.keys(compiled).length === 0) {
    throw new Error(`${label} must define at least one active matcher field.`);
  }

  return Object.freeze(compiled) as HtmlMatcher;
};

const matchValue = (actual: string, expected: unknown) =>
  Array.isArray(expected) && expected.includes(actual);

const getStyleValue = (element: ElementCSSInlineStyle, key: string) => {
  const { style } = element;
  const value = style.getPropertyValue(key);

  if (value) return value.trim();
  if (key.startsWith('--') || key.includes('-')) return '';

  const fallback = Reflect.get(style, key);

  return fallback ? String(fallback).trim() : '';
};

/** @internal */
export const matches = (
  element: Element & ElementCSSInlineStyle,
  matcher: HtmlMatcher
) => {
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
    if (getDomAttributes(element).length === 0) return false;
    for (const [name, expected] of Object.entries(matcher.attributes)) {
      if (expected === true) {
        if (!element.hasAttribute(name)) return false;
        continue;
      }
      const actual = element.getAttribute(name);

      if (actual === null || !matchValue(actual, expected)) return false;
    }
  }
  if (matcher.style) {
    if (!element.hasAttribute('style')) return false;
    for (const [name, expected] of Object.entries(matcher.style)) {
      const actual = getStyleValue(element, name);

      if (
        expected === '*' ? actual.length === 0 : !matchValue(actual, expected)
      ) {
        return false;
      }
    }
  }

  return true;
};

/** @internal */
export type HtmlDocumentQuery = Readonly<{
  getPluginState: (
    pluginName: string
  ) => Readonly<Record<string, unknown>> | undefined;
  isContainerBoundary: (element: Element) => boolean;
  isMappedBlock: (element: Element) => boolean;
}>;

const HTML_DOCUMENT_QUERIES = new WeakMap<Document, HtmlDocumentQuery>();

/** @internal */
export const withHtmlDocumentQuery = <T>(
  document: Document | null,
  query: HtmlDocumentQuery,
  run: () => T
): T => {
  if (!document) return run();
  const previous = HTML_DOCUMENT_QUERIES.get(document);

  HTML_DOCUMENT_QUERIES.set(document, query);
  try {
    return run();
  } finally {
    if (previous) HTML_DOCUMENT_QUERIES.set(document, previous);
    else HTML_DOCUMENT_QUERIES.delete(document);
  }
};

/** @internal */
export const getHtmlPluginState = (
  document: Document | null,
  pluginName: string
): Readonly<Record<string, unknown>> | undefined =>
  document
    ? HTML_DOCUMENT_QUERIES.get(document)?.getPluginState(pluginName)
    : undefined;

/** @internal */
export const isHtmlContainerBoundary = (element: Element): boolean => {
  const query = element.ownerDocument
    ? HTML_DOCUMENT_QUERIES.get(element.ownerDocument)
    : undefined;

  if (query) return query.isContainerBoundary(element);

  return (
    element.tagName === 'BLOCKQUOTE' ||
    element.tagName === 'TD' ||
    element.tagName === 'TH'
  );
};

/** @internal */
export const isHtmlMappedBlock = (element: Element): boolean =>
  (element.ownerDocument
    ? HTML_DOCUMENT_QUERIES.get(element.ownerDocument)?.isMappedBlock(element)
    : undefined) ?? false;
