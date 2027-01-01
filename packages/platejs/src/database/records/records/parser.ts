import {
  DEFAULT_MAX_AST_DEPTH,
  DEFAULT_MAX_EXPRESSION_LENGTH,
  isBlockedPropertyKey,
  type FormulaAstNode,
  type FormulaDependency,
  type FormulaErrorCode,
  type FormulaLimits,
  type FormulaParseResult,
} from './scalars';

type Binary = Extract<FormulaAstNode, { kind: 'binary' }>;
type Token = Readonly<{
  /** What the token is, or the text of an operator. */
  kind: string;
  text: string;
}>;

export const CELL_REF_RE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;
const TOKEN =
  /[ \t\n\r]*(?:(\d+\.?\d*|\.\d+)|([A-Za-z_$][\w$]*)|"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^]|'')*)'|([=!<>]=|&&|\|\||[-+*/(),:.=<>!]))/y;
const ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
};
/** From the loosest to the tightest. */
const LEVELS: ReadonlyArray<readonly string[]> = [
  ['||'],
  ['&&'],
  ['==', '!=', '='],
  ['<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/'],
];

/** Normalizes cell ref from `raw` for safe handling in the records formula and workbook engine. */
export function normalizeCellRef(raw: string): string | null {
  const match = CELL_REF_RE.exec(raw.trim());
  return match && `${match[1].toUpperCase()}${match[2]}`;
}

/** Parses and validates cell ref coords from `raw` for the records formula and workbook engine. */
export function parseCellRefCoords(
  raw: string
): Readonly<{ col: number; row: number }> | null {
  const match = CELL_REF_RE.exec(raw.trim());
  if (!match) return null;
  let col = 0;
  for (const letter of match[1].toUpperCase()) {
    col = col * 26 + letter.charCodeAt(0) - 64;
  }
  return { col: col - 1, row: Number(match[2]) - 1 };
}

/** Formats cell ref from `row`, `col` into canonical display or wire text in the records formula and workbook engine. */
export function formatCellRef(row: number, col: number): string {
  let letters = '';
  for (let left = col + 1; left > 0; left = Math.floor((left - 1) / 26)) {
    letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  }
  return `${letters}${row + 1}`;
}

class RefusalError extends Error {
  readonly code: FormulaErrorCode;
  constructor(message: string, code: FormulaErrorCode = '#VALUE!') {
    super(message);
    this.code = code;
    this.name = 'RefusalError';
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const match = TOKEN.exec(source);
    if (!match) throw new RefusalError('Invalid token in formula');
    const [, number, name, text, quoted, operator] = match;
    const unescape = (raw: string) =>
      raw.replaceAll(/\\([^])/g, (_, char: string) => ESCAPES[char] ?? char);
    if (number !== undefined) tokens.push({ kind: 'number', text: number });
    else if (name) tokens.push({ kind: 'name', text: name });
    else if (operator) tokens.push({ kind: operator, text: operator });
    else if (quoted === undefined) {
      tokens.push({ kind: 'string', text: unescape(text) });
    } else {
      const parts = quoted.match(/(?:[^'\\]|\\[^])+|''/g) ?? [];
      tokens.push({
        kind: 'quoted',
        text: parts.map((p) => (p === "''" ? "'" : unescape(p))).join(''),
      });
    }
  }
  return [...tokens, { kind: 'eof', text: '' }];
}

function parseTokens(tokens: readonly Token[], maxDepth: number) {
  let at = 0;
  const peek = () => tokens[at].kind;
  const accept = (kind: string) => {
    const isNext = peek() === kind;
    if (isNext) at += 1;
    return isNext;
  };
  const expectName = (what: string): string => {
    const { kind, text } = tokens[at];
    if (kind !== 'name') throw new RefusalError(`Expected ${what}`);
    if (isBlockedPropertyKey(text)) {
      throw new RefusalError(`Blocked name: ${text}`);
    }
    at += 1;
    return text;
  };
  const guard = (depth: number) => {
    if (depth > maxDepth) {
      throw new RefusalError(`AST depth exceeds ${maxDepth}`, '#BUDGET!');
    }
  };
  const expression = (depth: number, level = 0): FormulaAstNode => {
    guard(depth);
    if (level === LEVELS.length) return unary(depth);
    let left = expression(depth, level + 1);
    for (let deeper = depth + 1; LEVELS[level].includes(peek()); deeper += 1) {
      guard(deeper);
      const op = peek() as Binary['op'];
      at += 1;
      const right = expression(deeper, level + 1);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };
  const unary = (depth: number): FormulaAstNode => {
    guard(depth);
    const op = peek();
    if (op !== '+' && op !== '-' && op !== '!') return postfix(depth);
    at += 1;
    return { kind: 'unary', op, operand: unary(depth + 1) };
  };
  const postfix = (depth: number): FormulaAstNode => {
    let node = primary(depth);
    for (let deeper = depth + 1; accept('.'); deeper += 1) {
      guard(deeper);
      const name = expectName('property name after "."');
      node = accept('(')
        ? { kind: 'method', args: list(deeper), method: name, object: node }
        : { kind: 'member', object: node, property: name };
    }
    return node;
  };
  /** The arguments up to `)`. An empty place between two commas is an argument too. */
  const list = (depth: number): FormulaAstNode[] => {
    guard(depth);
    const args: FormulaAstNode[] = [];
    if (accept(')')) return args;
    do {
      const isOmitted = peek() === ',' || peek() === ')';
      args.push(isOmitted ? { kind: 'omitted' } : expression(depth + 1));
    } while (accept(','));
    if (!accept(')')) {
      throw new RefusalError('Expected "," or ")" in arguments');
    }
    return args;
  };
  const rangeEnd = (): string => {
    const text = expectName('end cell reference after ":"');
    const end = normalizeCellRef(text);
    if (!end) throw new RefusalError(`Invalid range endpoint: ${text}`);
    return end;
  };
  const sheetRef = (raw: string): FormulaAstNode => {
    const sheet = raw.trim();
    if (!sheet || isBlockedPropertyKey(sheet)) {
      throw new RefusalError(`Invalid sheet name: ${raw}`);
    }
    const ref = expectName('cell, range, or column reference after "!"');
    const from = normalizeCellRef(ref);
    return from && accept(':')
      ? { kind: 'sheetRef', ref: from, refKind: 'range', sheet, to: rangeEnd() }
      : { kind: 'sheetRef', ref, refKind: 'ref', sheet };
  };
  const primary = (depth: number): FormulaAstNode => {
    const { kind, text } = tokens[at];
    if (kind === 'name') return named(expectName('name'), depth);
    at += 1;
    if (kind === 'number') return { kind: 'decimal', value: text };
    if (kind === 'quoted' && accept('!')) return sheetRef(text);
    if (kind === 'quoted' || kind === 'string') {
      return { kind: 'string', value: text };
    }
    if (kind !== '(') throw new RefusalError(`Unexpected token: ${kind}`);
    const inner = expression(depth + 1);
    if (!accept(')')) throw new RefusalError('Expected closing ")"');
    return inner;
  };
  const named = (name: string, depth: number): FormulaAstNode => {
    if (accept('!')) return sheetRef(name);
    if (accept('(')) return { kind: 'call', args: list(depth + 1), name };
    const word = name.toLowerCase();
    if (word === 'null') return { kind: 'null' };
    if (word === 'true' || word === 'false') {
      return { kind: 'boolean', value: word === 'true' };
    }
    const ref = normalizeCellRef(name);
    if (ref && accept(':')) return { from: ref, kind: 'range', to: rangeEnd() };
    // A bare `q1`, `fy25` or `A2` stays a name, because a column with that name comes before the cell.
    return ref && name.includes('$')
      ? { kind: 'cell', ref }
      : { kind: 'identifier', name };
  };
  const ast = expression(0);
  if (peek() !== 'eof') {
    throw new RefusalError(`Unexpected trailing token "${tokens[at].text}"`);
  }
  return ast;
}

/** Parses and validates formula from `rawSource`, `limits` for the records formula and workbook engine. */
export function parseFormula(
  rawSource: string,
  limits?: FormulaLimits
): FormulaParseResult {
  const maxLength =
    limits?.maxExpressionLength ?? DEFAULT_MAX_EXPRESSION_LENGTH;
  const body = rawSource.trim().replace(/^=/, '').trim();
  try {
    if (!body) throw new RefusalError('Empty formula expression');
    if (body.length > maxLength) {
      const message = `Formula length exceeds ${maxLength} characters`;
      throw new RefusalError(message, '#BUDGET!');
    }
    const maxDepth = limits?.maxAstDepth ?? DEFAULT_MAX_AST_DEPTH;
    return { ast: parseTokens(tokenize(body), maxDepth), ok: true };
  } catch (error) {
    if (!(error instanceof RefusalError)) throw error;
    return { error: error.code, message: error.message, ok: false };
  }
}

/** The names of `a.b.c`. Null when the chain starts at something else than a name. */
export function unwrapMemberChain(node: FormulaAstNode): string[] | null {
  if (node.kind === 'identifier') return [node.name];
  const head = node.kind === 'member' && unwrapMemberChain(node.object);
  return head ? [...head, node.property] : null;
}

/** The nodes right below a node. */
export function childNodes(node: FormulaAstNode): readonly FormulaAstNode[] {
  switch (node.kind) {
    case 'unary': {
      return [node.operand];
    }
    case 'binary': {
      return [node.left, node.right];
    }
    case 'call': {
      return node.args;
    }
    case 'member': {
      return [node.object];
    }
    case 'method': {
      return [node.object, ...node.args];
    }
    default: {
      return [];
    }
  }
}

/** The part of a file that each method of `file` and `this.file` reads. */
export const FILE_METHODS = new Map<string, 'folder' | 'links' | 'tags'>([
  ['hasLink', 'links'],
  ['hasTag', 'tags'],
  ['inFolder', 'folder'],
]);

/** Extracts formula dependencies from `ast` for dependency or static analysis in the records formula and workbook engine. */
export function extractFormulaDependencies(
  ast: FormulaAstNode
): readonly FormulaDependency[] {
  const found = new Map<string, FormulaDependency>();
  const add = (dependency: FormulaDependency) => {
    const { kind, name, refKind = '', sheet = '' } = dependency;
    const key = `${kind}:${sheet}:${refKind}:${name}`;
    if (!found.has(key)) found.set(key, dependency);
  };
  const addPath = (path: readonly string[]) => {
    const [root, second] = path;
    const name = path.join('.');
    if (path.length > 1 && root === 'formula') {
      add({ kind: 'formula', name: second });
    } else if (path.length > 1 && root === 'note') {
      add({ kind: 'field', name: second });
    } else if (path.length > 1 && root === 'this') add({ kind: 'this', name });
    else {
      if (root === 'file' && path.length > 2) {
        add({ kind: 'field', name: `file.${second}` });
      }
      add({ kind: 'field', name });
    }
  };
  const walk = (node: FormulaAstNode): void => {
    const path = unwrapMemberChain(node);
    if (node.kind === 'cell') add({ kind: 'cell', name: node.ref });
    else if (node.kind === 'range') {
      add({ kind: 'range', name: `${node.from}:${node.to}` });
    } else if (node.kind === 'sheetRef') {
      const { ref, refKind, sheet, to } = node;
      add({ kind: 'sheet', name: to ? `${ref}:${to}` : ref, refKind, sheet });
    } else if (node.kind === 'identifier') {
      if (node.name !== 'values') add({ kind: 'field', name: node.name });
    } else if (path) {
      addPath(path.at(-1) === 'length' ? path.slice(0, -1) : path);
    } else if (node.kind === 'method') {
      const owner = unwrapMemberChain(node.object)?.join('.');
      const part = FILE_METHODS.get(node.method);
      if (owner === 'file') {
        if (part) add({ kind: 'implied', name: `file.${part}` });
      } else if (owner === 'this.file' && part) {
        add({ kind: 'this', name: `this.file.${part}` });
      } else walk(node.object);
      for (const arg of node.args) walk(arg);
    } else for (const child of childNodes(node)) walk(child);
  };
  walk(ast);
  return [...found.values()];
}
