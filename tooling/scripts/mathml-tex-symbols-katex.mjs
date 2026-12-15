import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../..', import.meta.url));

const require = createRequire(path.join(root, 'packages/platejs/package.json'));
export const katex = require('katex');

const katexSource = (file) =>
  readFileSync(require.resolve(`katex/src/${file}`), 'utf-8');

const decodeLiteral = (body) =>
  body.replaceAll(/\\(u\{[\da-f]+\}|u[\da-f]{4}|.)/giu, (_, escape) =>
    escape.length > 1
      ? String.fromCodePoint(
          Number.parseInt(escape.replaceAll(/[u{}]/gu, ''), 16)
        )
      : escape
  );

const LITERAL = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'`;
const literals = (text) =>
  [...text.matchAll(new RegExp(LITERAL, 'gu'))].map((match) =>
    decodeLiteral(match[0].slice(1, -1))
  );

const defineSymbolCall = new RegExp(
  String.raw`^defineSymbol\((math|text), (?:main|ams), \w+, (null|${LITERAL}|\w+), (${LITERAL}|\w+)(, true)?\);`,
  'u'
);

export const readSymbols = () => {
  const strings = new Map();
  const symbols = [];
  let loop = null;
  for (const [index, line] of katexSource('symbols.js').split('\n').entries()) {
    const constant = /^(?:export )?const (\w+) = "([^"]*)";/u.exec(line);
    if (constant) strings.set(constant[1], decodeLiteral(constant[2]));
    const loopHead =
      /^for \(let i = 0; i < (\w+)(?:\.length)?; i\+\+\) \{/u.exec(line);
    if (loopHead) loop = strings.get(loopHead[1]) ?? null;
    if (line === '}') loop = null;
    if (!line.includes('defineSymbol(') || line.includes('function')) continue;
    const call = defineSymbolCall.exec(line.trim());
    if (!call) {
      throw new Error(
        `symbols.js:${index + 1} has a shape this script cannot read: ${line}`
      );
    }
    const [, mode, replace, name, accept] = call;
    if (name === 'ch' && replace === 'ch' && loop) {
      for (const ch of loop) {
        symbols.push({ accept: false, mode, name: ch, replace: ch });
      }
    } else if (/^["']/u.test(name)) {
      symbols.push({
        accept: Boolean(accept),
        mode,
        name: decodeLiteral(name.slice(1, -1)),
        replace: /^["']/u.test(replace)
          ? decodeLiteral(replace.slice(1, -1))
          : null,
      });
    } else if (name !== 'wideChar' && name !== 'ch') {
      throw new Error(
        `symbols.js:${index + 1} names a symbol this script cannot read: ${line}`
      );
    }
  }
  return symbols;
};

const ARRAY = String.raw`\[((?:\s|//[^\n]*|,|${LITERAL})*)\]`;
const NAMES_ARRAY = new RegExp(
  String.raw`define(Function|Environment)\(\{[^]*?names:\s*(?:${ARRAY}|(\w+))`,
  'gu'
);

export const readFunctions = () => {
  const files = [
    ...[...katexSource('functions.js').matchAll(/import "\.\/(\w+\/\w+)";/gu)],
    ...[
      ...katexSource('environments.js').matchAll(/import "\.\/(\w+\/\w+)";/gu),
    ],
  ].map((match) => `${match[1]}.js`);
  const functions = [];
  const environments = [];
  for (const file of files) {
    const text = katexSource(file);
    const blocks = [...text.matchAll(NAMES_ARRAY)];
    if (blocks.length !== (text.match(/names:/gu) ?? []).length) {
      throw new Error(`${file} has a names list this script cannot read.`);
    }
    for (const [, kind, list, variable] of blocks) {
      const names =
        list ??
        new RegExp(String.raw`const ${variable} = ${ARRAY};`, 'u').exec(
          text
        )[1];
      for (const name of literals(names)) {
        (kind === 'Function' ? functions : environments).push({ file, name });
      }
    }
  }
  return { environments, functions };
};

export const readMacros = () => {
  const text = katexSource('macros.js');
  const names = [
    ...text.matchAll(/^defineMacro\(\s*"((?:[^"\\]|\\.)*)"/gmu),
  ].map((match) => decodeLiteral(match[1]));
  if (names.length !== (text.match(/^defineMacro\(/gmu) ?? []).length) {
    throw new Error(
      'macros.js has a defineMacro call this script cannot read.'
    );
  }
  return names;
};

export const readDelimiters = () =>
  literals(
    /const delimiters = \[([^]*?)\];/u.exec(
      katexSource('functions/delimsizing.js')
    )[1]
  );

export const isPublic = (name) =>
  !name.includes('@') &&
  /^(?:\\(?:[A-Za-z]+|[ -~])|[!-[\]-~]|--|---|``|'')$/u.test(name);

const ENTITIES = { amp: '&', gt: '>', lt: '<', quot: '"', '#x27': "'" };
const decodeEntities = (text) =>
  text.replaceAll(/&(amp|gt|lt|quot|#x27);/gu, (_, name) => ENTITIES[name]);

const parseMarkup = (markup) => {
  const top = { children: [] };
  const stack = [top];
  for (const [, close, tag, attributes, selfClose, text] of markup.matchAll(
    /<(\/?)([a-z-]+)((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/gu
  )) {
    const parent = stack.at(-1);
    if (text !== undefined) {
      parent.children.push(decodeEntities(text));
    } else if (close) {
      stack.pop();
    } else {
      const node = {
        attributes: [...attributes.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/gu)]
          .map((match) => [match[1], decodeEntities(match[2])])
          .toSorted(([a], [b]) => (a < b ? -1 : 1)),
        children: [],
        tag,
      };
      parent.children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return top.children;
};

export const signature = (node) =>
  [
    node.tag,
    ...node.attributes.map(([name, value]) => `${name}="${value}"`),
  ].join(' ');

export const serialize = (nodes) =>
  nodes
    .map((node) =>
      typeof node === 'string'
        ? JSON.stringify(node)
        : `<${signature(node)}>${serialize(node.children)}</${node.tag}>`
    )
    .join('');

export const textOf = (node) => node.children.join('');

export const textContent = (node) =>
  typeof node === 'string' ? node : node.children.map(textContent).join('');

export const isLeaf = (node) =>
  typeof node !== 'string' &&
  node.children.every((child) => typeof child === 'string');

const quiet = (fn) => {
  // \show, \message and \errmessage print through the console.
  const { error, log, warn } = console;
  console.error = () => {};
  console.log = () => {};
  console.warn = () => {};
  try {
    return fn();
  } catch {
    return null;
  } finally {
    Object.assign(console, { error, log, warn });
  }
};

export const render = (tex, displayMode = false) =>
  quiet(() => {
    const [span] = parseMarkup(
      katex.renderToString(tex, {
        displayMode,
        output: 'mathml',
        strict: 'ignore',
        throwOnError: true,
      })
    );
    const [semantics] = span.children[0].children;
    const [body] = semantics.children;
    return body.tag === 'mrow' ? body.children : [body];
  });

const FONT_SHORTHAND =
  /^(?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|\d{3})\s+)*([\d.]+\w*)(?:\/\S+)?\s+(.+)$/u;
const firstFamily = (value) =>
  value
    .split(',')[0]
    .trim()
    .replaceAll(/^["']|["']$/gu, '');

const readInertClasses = () => {
  const css = readFileSync(
    require.resolve('katex/dist/katex.css'),
    'utf-8'
  ).replaceAll(/\/\*[^]*?\*\//gu, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .map(([, selectors, body]) => ({
      declarations: body
        .split(';')
        .map((declaration) => declaration.split(':').map((part) => part.trim()))
        .filter(([property, value]) => property && value),
      selectors: selectors.split(',').map((selector) => selector.trim()),
    }))
    .filter(({ selectors }) => !selectors[0].startsWith('@'));
  const base = new Map();
  for (const { declarations, selectors } of rules) {
    if (!selectors.includes('.katex')) continue;
    for (const [property, value] of declarations) {
      const font = property === 'font' && FONT_SHORTHAND.exec(value);
      if (font) {
        base.set('font-family', firstFamily(font[2]));
        for (const longhand of ['font-style', 'font-variant', 'font-weight']) {
          base.set(longhand, 'normal');
        }
      } else {
        base.set(property, value);
      }
    }
  }
  const repeatsBase = (declarations) =>
    declarations.every(([property, value]) =>
      property === 'font-family'
        ? base.get(property) === firstFamily(value)
        : base.get(property) === value
    );
  const drawing = new Set();
  for (const { declarations, selectors } of rules) {
    for (const selector of selectors) {
      const own = /^\.katex \.([\w-]+)$/u.exec(selector)?.[1];
      for (const [, name] of selector.matchAll(/\.([\w-]+)/gu)) {
        if (name !== own || !repeatsBase(declarations)) drawing.add(name);
      }
    }
  }
  return (name) => !drawing.has(name);
};

let isInertClass;
const drawnClasses = (html) => {
  isInertClass ??= readInertClasses();
  return html.replaceAll(/ class="([^"]*)"/gu, (_, classes) => {
    const kept = classes.split(' ').filter((name) => !isInertClass(name));
    return kept.length === 0 ? '' : ` class="${kept.join(' ')}"`;
  });
};

export const renderHtml = (tex, displayMode) =>
  quiet(() =>
    drawnClasses(
      katex.renderToString(tex, {
        displayMode,
        output: 'html',
        strict: 'ignore',
        throwOnError: true,
      })
    )
  );

const TOKEN_TAGS = new Set(['mi', 'mn', 'mo', 'ms', 'mtext']);
const SPACE_TEXT = /^[\s​-‏⁠-⁤﻿]*$/u;

export const isInvisibleOperator = (node) =>
  node.tag === 'mo' && isLeaf(node) && /^[⁡-⁤]$/u.test(textOf(node));

export const isSpace = (node) =>
  isLeaf(node) &&
  (node.tag === 'mspace' ||
    (node.tag === 'mtext' && SPACE_TEXT.test(textOf(node))));

export const isToken = (node) =>
  isLeaf(node) &&
  TOKEN_TAGS.has(node.tag) &&
  textOf(node) !== '' &&
  !isSpace(node);

export const chainTo = (nodes, contents) => {
  if (contents.includes(serialize(nodes))) return [];
  if (nodes.length !== 1 || typeof nodes[0] === 'string') return null;
  const rest = chainTo(nodes[0].children, contents);
  return rest && [signature(nodes[0]), ...rest];
};

/**
 * KaTeX groups an argument of several nodes in a bare `mrow` and writes one
 * node alone, so that `mrow` belongs to the argument, not to the wrapper.
 */
export const wrapperChain = (nodes, contents) => {
  const chain = chainTo(nodes, contents);
  return chain?.at(-1) === 'mrow' ? chain.slice(0, -1) : chain;
};

// Every argument template ends with a letter and a digit, so a switch such as
// `\bf`, which also restyles what follows, never reads as a one-argument command.
export const TAIL = 'z1';
let tail;
export const withoutTail = (nodes) => {
  tail ??= render(TAIL);
  return nodes && serialize(nodes.slice(-tail.length)) === serialize(tail)
    ? nodes.slice(0, -tail.length)
    : null;
};

export const shortestRepeatingUnit = (value) => {
  const items = value.split(' ');
  const size = items.findIndex(
    (_, length) =>
      length > 0 && items.every((item, index) => item === items[index % length])
  );
  return size === -1 ? value : items.slice(0, size).join(' ');
};
