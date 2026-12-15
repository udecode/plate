//   node tooling/scripts/mathml-tex-symbols.mjs            write the table
//   node tooling/scripts/mathml-tex-symbols.mjs --check    fail on the first entry that differs
//   add --report to either to print how many entries each family holds
//   node tooling/scripts/mathml-tex-symbols.mjs --fixture <KaTeX checkout>
//                                                          rewrite the supported-TeX fixture
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BY_TEXT,
  entryPath,
  report,
  writeTable,
} from './mathml-tex-symbols-emit.mjs';
import {
  chainTo,
  isInvisibleOperator,
  isLeaf,
  isPublic,
  isSpace,
  isToken,
  katex,
  readDelimiters,
  readFunctions,
  readMacros,
  readSymbols,
  render,
  renderHtml,
  root,
  serialize,
  shortestRepeatingUnit,
  signature,
  TAIL,
  textContent,
  textOf,
  withoutTail,
  wrapperChain,
} from './mathml-tex-symbols-katex.mjs';

const TABLE = 'packages/platejs/src/math/lib/mathmlTexSymbols.internal.ts';
const FIXTURE =
  'packages/platejs/src/math/lib/__fixtures__/katex-supported-tex.json';
const GENERATOR_FILES = [
  fileURLToPath(import.meta.url),
  fileURLToPath(new URL('mathml-tex-symbols-katex.mjs', import.meta.url)),
  fileURLToPath(new URL('mathml-tex-symbols-emit.mjs', import.meta.url)),
];

const formatted = (file, content) => {
  const result = spawnSync(
    path.join(root, 'node_modules/.bin/oxfmt'),
    [`--stdin-filepath=${file}`],
    { cwd: root, encoding: 'utf-8', input: content }
  );
  if (result.status !== 0) {
    throw new Error(`oxfmt failed on ${file}: ${result.stderr}`);
  }
  return result.stdout;
};

const writeFixture = (checkout) => {
  const { version } = JSON.parse(
    readFileSync(path.join(checkout, 'package.json'), 'utf-8')
  );
  if (version !== katex.version) {
    throw new Error(
      `${checkout} holds KaTeX ${version}, but platejs pins ${katex.version}.`
    );
  }
  const commit = spawnSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {
    encoding: 'utf-8',
  }).stdout.trim();
  const markdown = readFileSync(
    path.join(checkout, 'docs/supported.md'),
    'utf-8'
  );
  const samples = new Set();
  for (const match of markdown.matchAll(/\$\$([^$]+)\$\$|\$([^$`\n]+)\$/gu)) {
    const tex = (match[1] ?? match[2]).replaceAll('\\|', '|').trim();
    if (tex) samples.add(tex);
  }
  const fixture = {
    source: `KaTeX v${version} docs/supported.md, commit ${commit}`,
    license:
      'MIT License, Copyright (c) 2013-2020 Khan Academy and other contributors',
    extraction:
      'Each distinct $...$ or $$...$$ span in first-appearance order, trimmed, with \\| read as |.',
    samples: [...samples],
  };
  writeFileSync(
    path.join(root, FIXTURE),
    formatted(FIXTURE, JSON.stringify(fixture, null, 2))
  );
  console.log(`Wrote ${samples.size} samples to ${FIXTURE}.`);
};

const buildTable = () => {
  const fixture = JSON.parse(readFileSync(path.join(root, FIXTURE), 'utf-8'));
  const used = new Set();
  for (const tex of fixture.samples) {
    for (const [token] of tex.matchAll(/\\[A-Za-z]+\*?|\\[^A-Za-z]|[^\\]/gu)) {
      used.add(token);
    }
    for (const [, name] of tex.matchAll(/\\begin\{([^}]*)\}/gu)) used.add(name);
  }

  const order = new Map();
  const accepted = { math: new Set(), text: new Set() };
  const mathSymbols = new Set();
  const define = (name) => {
    if (!order.has(name)) order.set(name, order.size);
  };
  for (const symbol of readSymbols()) {
    define(symbol.name);
    if (symbol.accept) accepted[symbol.mode].add(symbol.name);
    if (symbol.mode === 'math') mathSymbols.add(symbol.name);
    // acceptUnicodeChar also makes the character a name, such as `(` for `\lparen`.
    if (symbol.accept && /^[!-~]$/u.test(symbol.replace)) {
      define(symbol.replace);
      if (symbol.mode === 'math') mathSymbols.add(symbol.replace);
    }
  }
  const { environments, functions } = readFunctions();
  for (const { name } of functions) define(name);
  for (const name of readMacros()) define(name);
  const environmentOrder = new Map(
    environments.map(({ name }, index) => [name, order.size + index])
  );
  const delimiterNames = new Set(readDelimiters().filter(isPublic));
  const delimiterSizing = new Set(
    functions
      .filter(({ file }) => file === 'functions/delimsizing.js')
      .map(({ name }) => name)
  );

  const slots = new Map();
  const add = (family, mode, key, sub, name, tex, displayMode = false) => {
    const slotKey = JSON.stringify([family, mode, key, sub]);
    const slot = slots.get(slotKey) ?? {
      candidates: [],
      family,
      key,
      mode,
      sub,
    };
    slot.candidates.push({ displayMode, name, tex });
    slots.set(slotKey, slot);
  };
  const failed = [];
  const unclassified = [];

  const mathX = serialize(render('x'));
  const xyContents = [serialize(render('xy')), serialize(render('{xy}'))];
  const xyText = JSON.stringify('xy');

  const FONT_TAGS = new Set(['mi', 'mn', 'mtext']);
  const addFont = (name, argument) => {
    const nodes = withoutTail(render(`${name}{${argument}}${TAIL}`));
    const [node] = nodes ?? [];
    if (
      nodes?.length !== 1 ||
      !isToken(node) ||
      !FONT_TAGS.has(node.tag) ||
      textOf(node) !== argument ||
      serialize(nodes) === serialize(render(argument))
    ) {
      return false;
    }
    add('fonts', 'math', signature(node), '', name, `${name}{${argument}}`);
    return true;
  };

  const classifyMath = (name) => {
    const alone = render(name);
    const token =
      alone?.length === 2 && isInvisibleOperator(alone[1]) ? [alone[0]] : alone;
    if (token?.length === 1 && isToken(token[0])) {
      add('tokens', 'math', signature(token[0]), textOf(token[0]), name, name);
      return 'classified';
    }
    if (alone?.length === 1 && isSpace(alone[0])) {
      add('spaces', 'math', signature(alone[0]), textOf(alone[0]), name, name);
      return 'classified';
    }
    // KaTeX's script fonts draw only capitals, so a lower-case letter would
    // hide that \mathcal and \mathscr draw differently.
    const onLetter = addFont(name, 'A');
    if (addFont(name, '1') || onLetter) return 'classified';
    const onX = withoutTail(render(`${name}{x}${TAIL}`));
    const [node] = onX ?? [];
    if (onX?.length === 1 && node.children?.length === 2) {
      const [base, mark] = node.children;
      if (serialize([base]) === mathX && isToken(mark)) {
        add(
          'accents',
          'math',
          `${signature(node)}>${signature(mark)}`,
          textOf(mark),
          name,
          `${name}{x}`
        );
        return 'classified';
      }
    }
    const onXy = withoutTail(render(`${name}{xy}${TAIL}`));
    const chain = onXy && wrapperChain(onXy, [...xyContents, xyText]);
    const outer = chain?.[0]?.split(' ')[0];
    const wrapper = {
      menclose: 'enclosures',
      mo: 'classes',
      mpadded: 'padding',
      mphantom: 'padding',
    }[outer];
    if (wrapper) {
      add(wrapper, 'math', chain.join('>'), '', name, `${name}{xy}`);
      return 'classified';
    }
    const switched = withoutTail(render(`{${name} xy}${TAIL}`));
    const switchChain = switched && wrapperChain(switched, xyContents);
    if (
      switchChain?.length &&
      switchChain.every((link) => link.startsWith('mstyle '))
    ) {
      add('sizes', 'math', switchChain.join('>'), '', name, `{${name} xy}`);
      return 'classified';
    }
    return [alone, onX, onXy, switched].some(Boolean) ? 'rendered' : 'failed';
  };

  const textX = JSON.stringify('x');
  const classifyText = (name) => {
    const alone = render(`\\text{${name}}`);
    if (alone?.length === 1 && isToken(alone[0])) {
      add(
        'tokens',
        'text',
        signature(alone[0]),
        textOf(alone[0]),
        name,
        `\\text{${name}}`
      );
      return true;
    }
    if (alone?.length === 1 && isSpace(alone[0])) {
      add(
        'spaces',
        'text',
        signature(alone[0]),
        textOf(alone[0]),
        name,
        `\\text{${name}}`
      );
      return true;
    }
    const onX = render(`\\text{${name}{x}}`);
    const [node] = onX ?? [];
    if (onX?.length === 1 && node.children?.length === 2) {
      const [base, mark] = node.children;
      if (
        base.tag === 'mtext' &&
        serialize(base.children) === textX &&
        isToken(mark)
      ) {
        add(
          'accents',
          'text',
          `${signature(node)}>${signature(mark)}`,
          textOf(mark),
          name,
          `\\text{${name}{x}}`
        );
        return true;
      }
    }
    return false;
  };

  const classifyDelimiterSizing = (name) => {
    const templates = {
      '\\left': ['\\left( x \\right.', 0, '('],
      '\\middle': ['\\left. x \\middle( x \\right.', 1, '('],
      '\\right': ['\\left. x \\right)', -1, ')'],
    };
    const [tex, at, delimiter] = templates[name] ?? [`${name}(`, 0, '('];
    const node = render(tex)?.at(at);
    if (!node || !isToken(node) || textOf(node) !== delimiter) return 'failed';
    add('delimiterSizes', 'math', signature(node), '', name, tex);
    return 'classified';
  };

  const fence = (node) => {
    if (node === undefined) return '';
    return isLeaf(node) && node.tag === 'mo' ? textOf(node) : null;
  };
  const readEnvironment = (nodes, kind, displayMode) => {
    const index = nodes.findIndex((node) => textContent(node).includes('a'));
    if (index === -1 || index > 1 || nodes.length - index > 2) return null;
    const open = fence(nodes[index - 1]);
    const close = fence(nodes[index + 1]);
    let table = nodes[index];
    const outer = [];
    while (table.tag !== 'mtable' && table.children.length === 1) {
      outer.push(signature(table));
      [table] = table.children;
    }
    if (table.tag !== 'mtable' || open === null || close === null) return null;
    const cells = table.children[0].children;
    const content = cells.findIndex((cell) => textContent(cell) === 'a');
    if (content === -1) return null;
    const contentChain = chainTo([cells[content]], [serialize(render('a'))]);
    return {
      argument: kind,
      cell: contentChain?.join('>') ?? signature(cells[content]),
      close,
      display: displayMode,
      glue: [
        cells.slice(0, content).map(signature),
        cells
          .slice(cells.findLastIndex((cell) => cell.children.length > 0) + 1)
          .map(signature),
      ],
      leads:
        textContent(cells[content + 1] ?? '') === 'b' &&
        serialize([cells[content + 1]]).includes('<mrow></mrow>'),
      open,
      table: [
        ...outer,
        signature({
          ...table,
          attributes: table.attributes.map(([attribute, value]) => [
            attribute,
            attribute.startsWith('column')
              ? shortestRepeatingUnit(value)
              : value,
          ]),
        }),
      ].join('>'),
    };
  };
  const ENVIRONMENT_TEMPLATES = [
    ['', '', 'a&b&c&d\\\\e&f&g&h'],
    ['{cccc}', 'columns', 'a&b&c&d\\\\e&f&g&h'],
    ['{2}', 'pairs', 'a&b&c&d\\\\e&f&g&h'],
    // `split` takes at most two columns, and its column attributes alternate.
    ['', '', 'a&b\\\\e&f'],
    ['{c}', 'columns', 'a\\\\e'],
    ['', '', 'a\\\\e'],
    ['', '', 'a'],
  ];
  const classifyEnvironment = (name) => {
    for (const displayMode of [false, true]) {
      for (const [argument, kind, body] of ENVIRONMENT_TEMPLATES) {
        const tex = `\\begin{${name}}${argument}${body}\\end{${name}}`;
        const nodes = render(tex, displayMode);
        const environment = nodes && readEnvironment(nodes, kind, displayMode);
        if (!environment) continue;
        add(
          'environments',
          'math',
          JSON.stringify(environment),
          '',
          name,
          tex,
          displayMode
        );
        return true;
      }
    }
    return false;
  };

  const arrowLabels = new Set();
  const classifyArrow = (name) => {
    const [node] = render(`${name}{x}`) ?? [];
    const [arrow, label] = node?.children ?? [];
    if (node?.tag !== 'mover' || !isToken(arrow) || label?.tag !== 'mpadded') {
      return false;
    }
    arrowLabels.add(signature(label));
    add('arrows', 'math', signature(arrow), textOf(arrow), name, `${name}{x}`);
    return true;
  };
  const arrowNames = new Set(
    functions
      .filter(({ file }) => file === 'functions/arrow.js')
      .map(({ name }) => name)
  );

  for (const name of [...order.keys()].filter(isPublic)) {
    if (arrowNames.has(name) && classifyArrow(name)) continue;
    const math = delimiterSizing.has(name)
      ? classifyDelimiterSizing(name)
      : classifyMath(name);
    const text = !delimiterSizing.has(name) && classifyText(name);
    if (math === 'failed' && !text) failed.push(name);
    if (math === 'rendered' && !text) unclassified.push(name);
  }
  // KaTeX writes a kern of one mu as a hair space, which no name writes.
  for (const kern of ['\\mkern1mu', '\\mkern-1mu']) classifyMath(kern);
  if (arrowLabels.size !== 1) {
    throw new Error(
      `KaTeX wraps arrow labels in ${arrowLabels.size} ways; the table keeps one.`
    );
  }
  for (const name of delimiterNames) {
    const node = render(`\\big${name}`)?.[0];
    if (!node || !isToken(node)) continue;
    add('delimiters', 'math', textOf(node), '', name, `\\big${name}`);
    // `\middle|` writes `|` where `\big|` writes U+2223.
    const [middle] = render(`\\left.\\middle${name}\\right.`) ?? [];
    if (middle && isToken(middle) && textOf(middle) !== textOf(node)) {
      add('delimiters', 'math', textOf(middle), '', name, `\\middle${name}`);
    }
  }
  for (const { name } of environments) {
    if (!classifyEnvironment(name)) failed.push(`{${name}}`);
  }

  const orderOf = (name) => order.get(name) ?? environmentOrder.get(name);
  const preference = (slot) => {
    const text = slot.family === 'delimiters' ? slot.key : slot.sub;
    const ranks = (name) => [
      used.has(name),
      name === text,
      accepted[slot.mode].has(name),
    ];
    return (a, b) => {
      const [left, right] = [ranks(a.name), ranks(b.name)];
      const better = left.findIndex((rank, index) => rank !== right[index]);
      return better === -1
        ? orderOf(a.name) - orderOf(b.name)
        : Number(right[better]) - Number(left[better]);
    };
  };

  const families = {};
  const ambiguous = [];
  const symbols = new Map();
  for (const slot of slots.values()) {
    const candidates = [
      ...new Map(
        slot.candidates.map((candidate) => [candidate.name, candidate])
      ).values(),
    ].toSorted(preference(slot));
    const [chosen] = candidates;
    const drawing = (candidate) =>
      renderHtml(candidate.tex, candidate.displayMode);
    const others = candidates
      .filter((candidate) => drawing(candidate) !== drawing(chosen))
      .map((candidate) => candidate.name);
    const pick = others.length > 0 ? [chosen.name, ...others] : chosen.name;
    if (
      slot.family === 'tokens' &&
      slot.mode === 'math' &&
      candidates.some((candidate) => mathSymbols.has(candidate.name))
    ) {
      symbols.set(slot.key, [...(symbols.get(slot.key) ?? []), slot.sub]);
    }
    if (others.length > 0) ambiguous.push(pick);
    families[slot.family] ??= { math: new Map(), text: new Map() };
    const entries = families[slot.family][slot.mode];
    if (slot.family === 'environments') {
      entries.set(chosen.name, { ...JSON.parse(slot.key), others });
    } else if (BY_TEXT.has(slot.family) || slot.family === 'arrows') {
      const inner = entries.get(slot.key) ?? new Map();
      inner.set(slot.sub, pick);
      entries.set(slot.key, inner);
    } else {
      entries.set(slot.key, pick);
    }
  }
  const asciiItself = [];
  for (let code = 0x21; code <= 0x7e; code++) {
    const ch = String.fromCodePoint(code);
    const nodes = render(ch);
    if (
      nodes?.length === 1 &&
      ['mi', 'mn', 'mo'].includes(nodes[0].tag) &&
      isLeaf(nodes[0])
    ) {
      asciiItself.push(ch);
    }
  }

  // `\limits` refuses a name that is not an operator.
  const operators = new Map();
  for (const inner of families.tokens.math.values()) {
    for (const item of inner.values()) {
      const name = typeof item === 'string' ? item : item[0];
      if (operators.has(name) || !render(`${name}\\limits_{x}`, true)) {
        continue;
      }
      operators.set(name, render(`${name}_{x}`, true)[0].tag === 'munder');
    }
  }

  const styleScales = new Map();
  for (const [key, item] of families.sizes.math) {
    if (!key.includes('scriptlevel=')) continue;
    for (const name of typeof item === 'string' ? [item] : item) {
      const [style] = render(`${name}\\hspace{10000em}`);
      const width = style.children[0].attributes.find(
        ([attribute]) => attribute === 'width'
      )[1];
      styleScales.set(
        name,
        Number((Number.parseFloat(width) / 10_000).toFixed(8))
      );
    }
  }

  return {
    ambiguous,
    arrowLabel: [...arrowLabels][0],
    asciiItself,
    failed,
    families,
    operators,
    styleScales,
    symbols,
    unclassified,
  };
};

const args = process.argv.slice(2);
if (args[0] === '--fixture') {
  writeFixture(path.resolve(args[1]));
} else {
  const built = buildTable();
  const content = formatted(
    TABLE,
    writeTable({
      ...built,
      generatorFiles: GENERATOR_FILES,
      katexVersion: katex.version,
    })
  );
  if (args.includes('--check')) {
    const current = readFileSync(path.join(root, TABLE), 'utf-8').split('\n');
    const expected = content.split('\n');
    let at = expected.findIndex((text, index) => text !== current[index]);
    if (at === -1 && current.length !== expected.length) at = expected.length;
    if (at !== -1) {
      const where =
        at < expected.length ? entryPath(expected, at) : '(end of file)';
      console.error(
        `${TABLE}:${at + 1} differs from what KaTeX ${katex.version} renders, at ${where}\n  expected: ${expected[at] ?? '(end of file)'}\n  found:    ${current[at] ?? '(end of file)'}\nRun node tooling/scripts/mathml-tex-symbols.mjs to update it.`
      );
      process.exit(1);
    }
    console.log(`${TABLE} matches KaTeX ${katex.version}.`);
  } else {
    writeFileSync(path.join(root, TABLE), content);
    console.log(`Wrote ${TABLE}.`);
  }
  if (args.includes('--report')) {
    console.log(JSON.stringify(report(built), null, 1));
  }
}
