import { createRequire } from 'node:module';

const SKIPPED_AST_KEYS = new Set(['end', 'extra', 'loc', 'start']);

const require = createRequire(import.meta.url);
let babelParse;
const getBabelParse = () => {
  if (!babelParse) {
    ({ parse: babelParse } = require('@babel/parser'));
  }
  return babelParse;
};

const registryItemFilesCache = new Map();
const registryItemDepsCache = new Map();

const getObjectProperty = (node, name) =>
  node.properties.find(
    (property) =>
      property.type === 'ObjectProperty' &&
      !property.computed &&
      ((property.key.type === 'Identifier' && property.key.name === name) ||
        (property.key.type === 'StringLiteral' && property.key.value === name))
  );

const extractRegistryItemFilesBabel = (content) => {
  const items = new Map();
  const ast = getBabelParse()(content, {
    plugins: ['typescript', 'jsx'],
    sourceType: 'module',
  });
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ObjectExpression') {
      const nameProperty = getObjectProperty(node, 'name');
      const filesProperty = getObjectProperty(node, 'files');

      if (
        nameProperty?.value.type === 'StringLiteral' &&
        filesProperty?.value.type === 'ArrayExpression'
      ) {
        const files = filesProperty.value.elements.flatMap((element) => {
          if (element?.type !== 'ObjectExpression') return [];
          const pathProperty = getObjectProperty(element, 'path');
          const targetProperty = getObjectProperty(element, 'target');

          return pathProperty?.value.type === 'StringLiteral'
            ? [
                {
                  path: pathProperty.value.value,
                  target:
                    targetProperty?.value.type === 'StringLiteral'
                      ? targetProperty.value.value
                      : null,
                },
              ]
            : [];
        });

        items.set(nameProperty.value.value, files);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_AST_KEYS.has(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };

  visit(ast.program);
  return items;
};

const extractRegistryItemDepsBabel = (content) => {
  const items = new Map();
  const ast = getBabelParse()(content, {
    plugins: ['typescript', 'jsx'],
    sourceType: 'module',
  });
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ObjectExpression') {
      const nameProperty = getObjectProperty(node, 'name');
      const depsProperty = getObjectProperty(node, 'registryDependencies');

      if (nameProperty?.value.type === 'StringLiteral') {
        const deps =
          depsProperty?.value.type === 'ArrayExpression'
            ? depsProperty.value.elements.flatMap((element) =>
                element?.type === 'StringLiteral' ? [element.value] : []
              )
            : [];
        if (
          depsProperty ||
          getObjectProperty(node, 'files') ||
          getObjectProperty(node, 'type')
        ) {
          items.set(nameProperty.value.value, deps);
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_AST_KEYS.has(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };

  visit(ast.program);
  return items;
};

const isIdentChar = (code) =>
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  (code >= 48 && code <= 57) ||
  code === 95 ||
  code === 36;

const skipWhitespaceAndComments = (text, index) => {
  const len = text.length;
  let i = index;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return len;
      i = end + 2;
      continue;
    }
    break;
  }
  return i;
};

const readStringLiteral = (text, start) => {
  const quote = text.charCodeAt(start);
  if (quote !== 34 && quote !== 39) return null;
  let value = '';
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === quote) return { end: i + 1, value };
    if (ch === 92) {
      const next = text[i + 1];
      if (next === undefined) return null;
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === '\\' || next === "'" || next === '"') value += next;
      else return null;
      i += 2;
      continue;
    }
    value += text[i];
    i += 1;
  }
  return null;
};

const skipNoSubTemplate = (text, start) => {
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 96) return i + 1;
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 36 && text.charCodeAt(i + 1) === 123) return -1;
    i += 1;
  }
  return -1;
};

const findMatchingBracket = (text, openIndex, openChar, closeChar) => {
  let depth = 0;
  let i = openIndex;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str) return -1;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(text, i);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
};

const skipToNextCommaOrEnd = (text, start, limit) => {
  let i = start;
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  while (i < limit) {
    const ch = text.charCodeAt(i);
    if (ch === 47 && text.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < limit && text.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      if (end === -1 || end >= limit) return -1;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str || str.end > limit) return -1;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(text, i);
      if (next === -1 || next > limit) return -1;
      i = next;
      continue;
    }
    if (ch === 123) braceDepth += 1;
    else if (ch === 125) braceDepth -= 1;
    else if (ch === 91) bracketDepth += 1;
    else if (ch === 93) bracketDepth -= 1;
    else if (ch === 40) parenDepth += 1;
    else if (ch === 41) parenDepth -= 1;
    else if (
      ch === 44 &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      parenDepth === 0
    ) {
      return i;
    }
    if (braceDepth < 0 || bracketDepth < 0 || parenDepth < 0) return -1;
    i += 1;
  }
  return braceDepth === 0 && bracketDepth === 0 && parenDepth === 0
    ? limit
    : -1;
};

const parseTopLevelObjectProperties = (text, openBrace, closeBrace) => {
  const props = new Map();
  let i = skipWhitespaceAndComments(text, openBrace + 1);
  while (i < closeBrace) {
    const ch = text.charCodeAt(i);
    if (ch === 44) {
      i = skipWhitespaceAndComments(text, i + 1);
      continue;
    }
    if (ch === 46 && text.startsWith('...', i)) {
      i = skipToNextCommaOrEnd(text, i + 3, closeBrace);
      if (i === -1) return null;
      continue;
    }
    let key;
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(text, i);
      if (!str) return null;
      key = str.value;
      i = str.end;
    } else if (isIdentChar(ch)) {
      const start = i;
      while (i < closeBrace && isIdentChar(text.charCodeAt(i))) i += 1;
      key = text.slice(start, i);
    } else {
      return null;
    }
    i = skipWhitespaceAndComments(text, i);
    if (text.charCodeAt(i) !== 58) {
      i = skipToNextCommaOrEnd(text, i, closeBrace);
      if (i === -1) return null;
      continue;
    }
    const valueStart = skipWhitespaceAndComments(text, i + 1);
    const valueEnd = skipToNextCommaOrEnd(text, valueStart, closeBrace);
    if (valueEnd === -1) return null;
    if (!props.has(key)) {
      props.set(key, { end: valueEnd, start: valueStart });
    }
    i =
      valueEnd < closeBrace && text.charCodeAt(valueEnd) === 44
        ? skipWhitespaceAndComments(text, valueEnd + 1)
        : valueEnd;
  }
  return props;
};

const parseFilesArray = (text, openBracket, closeBracket) => {
  const files = [];
  let i = skipWhitespaceAndComments(text, openBracket + 1);
  while (i < closeBracket) {
    const ch = text.charCodeAt(i);
    if (ch === 44) {
      i = skipWhitespaceAndComments(text, i + 1);
      continue;
    }
    if (ch === 123) {
      const closeObj = findMatchingBracket(text, i, 123, 125);
      if (closeObj === -1 || closeObj >= closeBracket) return null;
      const objProps = parseTopLevelObjectProperties(text, i, closeObj);
      if (!objProps) return null;
      const pathRange = objProps.get('path');
      if (pathRange) {
        const pathStr = readStringLiteral(text, pathRange.start);
        if (!pathStr) return null;
        let targetVal = null;
        const targetRange = objProps.get('target');
        if (targetRange) {
          const targetStr = readStringLiteral(text, targetRange.start);
          if (targetStr) targetVal = targetStr.value;
        }
        files.push({ path: pathStr.value, target: targetVal });
      }
      i = skipWhitespaceAndComments(text, closeObj + 1);
      continue;
    }
    return null;
  }
  return files;
};

export const extractRegistryItemFilesFast = (content) => {
  if (!content.includes('files')) return new Map();
  const items = new Map();
  let i = 0;
  const len = content.length;

  while (i < len) {
    const ch = content.charCodeAt(i);
    if (ch === 47 && content.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && content.charCodeAt(i) !== 10) i += 1;
      continue;
    }
    if (ch === 47 && content.charCodeAt(i + 1) === 42) {
      const end = content.indexOf('*/', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      const str = readStringLiteral(content, i);
      if (!str) return null;
      i = str.end;
      continue;
    }
    if (ch === 96) {
      const next = skipNoSubTemplate(content, i);
      if (next === -1) return null;
      i = next;
      continue;
    }
    if (ch === 123) {
      const closeBrace = findMatchingBracket(content, i, 123, 125);
      if (closeBrace === -1) return null;
      const filesIdx = content.indexOf('files', i);
      const nameIdx = content.indexOf('name', i);
      if (
        filesIdx !== -1 &&
        filesIdx < closeBrace &&
        nameIdx !== -1 &&
        nameIdx < closeBrace
      ) {
        const props = parseTopLevelObjectProperties(content, i, closeBrace);
        if (!props) return null;
        const nameRange = props.get('name');
        const filesRange = props.get('files');
        if (nameRange && filesRange) {
          const nameStr = readStringLiteral(content, nameRange.start);
          if (nameStr && content.charCodeAt(filesRange.start) === 91) {
            const closeArr = findMatchingBracket(
              content,
              filesRange.start,
              91,
              93
            );
            if (closeArr === -1 || closeArr > filesRange.end) return null;
            const parsedFiles = parseFilesArray(
              content,
              filesRange.start,
              closeArr
            );
            if (!parsedFiles) return null;
            items.set(nameStr.value, parsedFiles);
            i = closeBrace + 1;
            continue;
          }
        }
      }
    }
    i += 1;
  }

  return items;
};

export const extractRegistryItemFiles = (content) => {
  const cached = registryItemFilesCache.get(content);
  if (cached) return cached;

  const items =
    extractRegistryItemFilesFast(content) ??
    extractRegistryItemFilesBabel(content);
  registryItemFilesCache.set(content, items);
  return items;
};

export const extractRegistryItemDependencies = (content) => {
  const cached = registryItemDepsCache.get(content);
  if (cached) return cached;

  const items = extractRegistryItemDepsBabel(content);
  registryItemDepsCache.set(content, items);
  return items;
};
