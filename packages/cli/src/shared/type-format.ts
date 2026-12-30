import type { Json } from 'platejs';

const CAMEL_BOUNDARY_PATTERN = /([a-z\d])([A-Z])/g;
const LEADING_DIGIT_PATTERN = /^\d/;
const NON_IDENTIFIER_PATTERN = /[^A-Z_a-z\d]+/;
const PROPERTY_NAME_PATTERN = /^[$A-Z_a-z][$\w]*$/;

export const JSON_VALUE_REF_PATTERN = /\bJson\b/;

export const propertyName = (name: string) =>
  PROPERTY_NAME_PATTERN.test(name) ? name : JSON.stringify(name);

export const toPascalCase = (value: string) => {
  const result = value
    .replace(CAMEL_BOUNDARY_PATTERN, '$1 $2')
    .split(NON_IDENTIFIER_PATTERN)
    .filter(Boolean)
    .map((part) => `${part[0].toUpperCase()}${part.slice(1)}`)
    .join('');

  return LEADING_DIGIT_PATTERN.test(result)
    ? `Node${result}`
    : result || 'Node';
};

export const escapeTemplateLiteralText = (value: string) =>
  value
    .replaceAll('\\', '\\\\')
    .replaceAll('\r', '\\r')
    .replaceAll('`', '\\`')
    .replaceAll('${', '\\${');

export const mergeTypeStrings = (types: readonly string[]): string => {
  const unique = [...new Set(types)];

  if (unique.includes('unknown')) return 'unknown';
  const filtered = unique.filter((item) => item !== 'never');

  if (filtered.length === 0) {
    return unique.includes('never') ? 'never' : 'unknown';
  }
  if (filtered.includes('false') && filtered.includes('true')) {
    filtered.splice(filtered.indexOf('false'), 1);
    filtered.splice(filtered.indexOf('true'), 1);
    filtered.push('boolean');
  }

  return filtered.sort().join(' | ') || 'unknown';
};

export const parenthesizeUnion = (value: string) =>
  value.includes(' | ') ? `(${value})` : value;

export const renderJsonLiteralType = (value: Json): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `readonly [${value.map(renderJsonLiteralType).join(', ')}]`;
  }
  const fields = Object.entries(value)
    .filter((entry): entry is [string, Json] => entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, item]) =>
        `readonly ${propertyName(key)}: ${renderJsonLiteralType(item)};`
    )
    .join(' ');

  return fields ? `Readonly<{ ${fields} }>` : 'Readonly<Record<string, never>>';
};
