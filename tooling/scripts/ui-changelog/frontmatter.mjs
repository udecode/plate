import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let parseExpressionFn;
const getParseExpression = () => {
  if (!parseExpressionFn) {
    ({ parseExpression: parseExpressionFn } = require('@babel/parser'));
  }
  return parseExpressionFn;
};

const FRONTMATTER_PATTERN = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const FRONTMATTER_NUMBER_PATTERN = /^-?\d+(?:\.\d+)?$/;

const frontmatterExpressionToValue = (node) => {
  if (
    node.type === 'StringLiteral' ||
    node.type === 'NumericLiteral' ||
    node.type === 'BooleanLiteral'
  ) {
    return node.value;
  }
  if (node.type === 'NullLiteral') return null;
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const value = frontmatterExpressionToValue(node.argument);

    if (typeof value === 'number') return -value;
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.map((element) => {
      if (!element || element.type === 'SpreadElement') {
        throw new Error('Frontmatter arrays must contain plain values');
      }

      return frontmatterExpressionToValue(element);
    });
  }
  if (node.type === 'ObjectExpression') {
    return Object.fromEntries(
      node.properties.map((property) => {
        if (property.type !== 'ObjectProperty' || property.computed) {
          throw new Error('Frontmatter objects must contain plain properties');
        }
        const key =
          property.key.type === 'Identifier'
            ? property.key.name
            : frontmatterExpressionToValue(property.key);

        return [key, frontmatterExpressionToValue(property.value)];
      })
    );
  }

  throw new Error(`Unsupported frontmatter value: ${node.type}`);
};

const parseFrontmatterValue = (value, filePath, key) => {
  const trimmed = value.trim();

  if (trimmed === '') return '';
  if (
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    trimmed.startsWith('"') ||
    trimmed.startsWith("'") ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    FRONTMATTER_NUMBER_PATTERN.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      try {
        return frontmatterExpressionToValue(getParseExpression()(trimmed));
      } catch (error) {
        throw new Error(
          `Invalid frontmatter value for ${key} in ${filePath}: ${error.message}`,
          { cause: error }
        );
      }
    }
  }

  return trimmed;
};

export const parseFrontmatter = (content, filePath) => {
  const normalizedContent = content.replaceAll('\r\n', '\n');
  const match = normalizedContent.match(FRONTMATTER_PATTERN);

  if (!match) throw new Error(`${filePath} must start with frontmatter`);

  const bodyStartIndex = normalizedContent.length - match[2].length;
  const bodyLineOffset =
    normalizedContent.slice(0, bodyStartIndex).split('\n').length - 1;
  const data = {};
  let currentKey;
  let currentValue = [];

  const flushValue = () => {
    if (!currentKey) return;
    data[currentKey] = parseFrontmatterValue(
      currentValue.join('\n'),
      filePath,
      currentKey
    );
  };

  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue;
    if (/^\s/u.test(line)) {
      if (!currentKey) {
        throw new Error(`Invalid frontmatter line in ${filePath}: ${line}`);
      }
      currentValue.push(line);
      continue;
    }

    const colonIndex = line.indexOf(':');

    if (colonIndex === -1) {
      throw new Error(`Invalid frontmatter line in ${filePath}: ${line}`);
    }
    flushValue();
    currentKey = line.slice(0, colonIndex).trim();
    currentValue = [line.slice(colonIndex + 1)];
  }
  flushValue();

  return { body: match[2], bodyLineOffset, data };
};
