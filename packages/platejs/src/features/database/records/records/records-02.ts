import {
  BudgetError,
  DEFAULT_MAX_AST_DEPTH,
  DEFAULT_MAX_EXPRESSION_LENGTH,
  type FormulaAstNode,
  type FormulaDependency,
  type FormulaLimits,
  type FormulaMatrixValue,
  type FormulaParseResult,
  type FormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  isFormulaMatrix,
  parseDecimalToScaled,
} from './records-01';

// --- Lexer & Recursive-Descent Parser ---

type TokenKind =
  | '&&'
  | '('
  | ')'
  | '*'
  | '+'
  | ','
  | '-'
  | '.'
  | '/'
  | ':'
  | '!='
  | '!'
  | '<'
  | '<='
  | '='
  | '=='
  | '>'
  | '>='
  | '||'
  | 'eof'
  | 'ident'
  | 'number'
  | 'string';

type Token = Readonly<{
  kind: TokenKind;
  quote?: "'" | '"';
  value: string;
}>;

export const CELL_REF_RE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;

function tokenizeFormula(source: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||'
    ) {
      tokens.push({ kind: two, value: two });
      i += 2;
      continue;
    }

    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '.' &&
        i + 1 < len &&
        source[i + 1] >= '0' &&
        source[i + 1] <= '9')
    ) {
      let end = i;
      let seenDot = false;
      while (end < len) {
        const c = source[end];
        if (c >= '0' && c <= '9') {
          end += 1;
        } else if (c === '.' && !seenDot) {
          seenDot = true;
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'number', value: source.slice(i, end) });
      i = end;
      continue;
    }

    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === ',' ||
      ch === ':' ||
      ch === '.' ||
      ch === '=' ||
      ch === '<' ||
      ch === '>' ||
      ch === '!'
    ) {
      tokens.push({ kind: ch, value: ch });
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let str = '';
      let closed = false;
      while (i < len) {
        const cur = source[i];
        if (cur === '\\' && i + 1 < len) {
          const next = source[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else if (next === 'r') str += '\r';
          else str += next;
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (quote === "'" && i + 1 < len && source[i + 1] === "'") {
            str += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        str += cur;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'string', quote, value: str });
      continue;
    }

    if (
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= 'a' && ch <= 'z') ||
      ch === '_' ||
      ch === '$'
    ) {
      let end = i + 1;
      while (end < len) {
        const c = source[end];
        if (
          (c >= 'A' && c <= 'Z') ||
          (c >= 'a' && c <= 'z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '$' ||
          c === '-'
        ) {
          // Stop before '-' unless it is inside a hyphenated identifier followed by alpha/digit
          // and not preceded by a space; treat '-' as subtraction operator in formulas!
          if (c === '-') break;
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'ident', value: source.slice(i, end) });
      i = end;
      continue;
    }

    return null;
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

/** Normalizes cell ref from `raw` for safe handling in the records formula and workbook engine. */
export function normalizeCellRef(raw: string): string | null {
  const match = CELL_REF_RE.exec(raw.trim());
  if (!match) return null;
  return `${match[1].toUpperCase()}${Number.parseInt(match[2], 10)}`;
}

/** Parses and validates cell ref coords from `raw` for the records formula and workbook engine. */
export function parseCellRefCoords(
  raw: string
): Readonly<{ col: number; row: number }> | null {
  const match = CELL_REF_RE.exec(raw.trim());
  if (!match) return null;
  const colLetters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < colLetters.length; i += 1) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  const row = Number.parseInt(match[2], 10) - 1;
  return { col: col - 1, row };
}

/** Formats cell ref from `row`, `col` into canonical display or wire text in the records formula and workbook engine. */
export function formatCellRef(row: number, col: number): string {
  let n = col + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${row + 1}`;
}

/** Parses and validates formula from `rawSource`, `limits` for the records formula and workbook engine. */
export function parseFormula(
  rawSource: string,
  limits?: FormulaLimits
): FormulaParseResult {
  const maxLen = limits?.maxExpressionLength ?? DEFAULT_MAX_EXPRESSION_LENGTH;
  const maxDepth = limits?.maxAstDepth ?? DEFAULT_MAX_AST_DEPTH;
  const trimmed = rawSource.trim();
  const body = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;

  if (!body) {
    return { error: '#VALUE!', message: 'Empty formula expression', ok: false };
  }
  if (body.length > maxLen) {
    return {
      error: '#BUDGET!',
      message: `Formula length exceeds ${maxLen} characters`,
      ok: false,
    };
  }

  const tokens = tokenizeFormula(body);
  if (!tokens) {
    return {
      error: '#VALUE!',
      message: 'Invalid token in formula',
      ok: false,
    };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const advance = () => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const guardDepth = (depth: number) => {
    if (depth > maxDepth) {
      throw new BudgetError(`AST depth exceeds ${maxDepth}`);
    }
  };

  const parseOr = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseAnd(depth);
    let chain = 0;
    while (peek().kind === '||') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const right = parseAnd(depth + chain);
      left = { kind: 'binary', left, op: '||', right };
    }
    return left;
  };

  const parseAnd = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseEquality(depth);
    let chain = 0;
    while (peek().kind === '&&') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const right = parseEquality(depth + chain);
      left = { kind: 'binary', left, op: '&&', right };
    }
    return left;
  };

  const parseEquality = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseRelational(depth);
    let chain = 0;
    while (
      peek().kind === '==' ||
      peek().kind === '!=' ||
      peek().kind === '='
    ) {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '!=' | '=' | '==';
      const right = parseRelational(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseRelational = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseAdditive(depth);
    let chain = 0;
    while (
      peek().kind === '<' ||
      peek().kind === '<=' ||
      peek().kind === '>' ||
      peek().kind === '>='
    ) {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '<' | '<=' | '>' | '>=';
      const right = parseAdditive(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseAdditive = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseMultiplicative(depth);
    let chain = 0;
    while (peek().kind === '+' || peek().kind === '-') {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '+' | '-';
      const right = parseMultiplicative(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseUnary(depth);
    let chain = 0;
    while (peek().kind === '*' || peek().kind === '/') {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '*' | '/';
      const right = parseUnary(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseUnary = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    if (peek().kind === '+' || peek().kind === '-' || peek().kind === '!') {
      const op = advance().kind as '!' | '+' | '-';
      const operand = parseUnary(depth + 1);
      return { kind: 'unary', op, operand };
    }
    return parsePostfix(depth);
  };

  const parseArgs = (depth: number): FormulaAstNode[] => {
    guardDepth(depth);
    const args: FormulaAstNode[] = [];
    if (peek().kind === ')') {
      advance();
      return args;
    }
    while (true) {
      if (peek().kind === ',') {
        args.push({ kind: 'omitted' });
        advance();
        if (peek().kind === ')') {
          args.push({ kind: 'omitted' });
          advance();
          return args;
        }
        continue;
      }
      args.push(parseOr(depth + 1));
      if (peek().kind === ',') {
        advance();
        if (peek().kind === ')') {
          args.push({ kind: 'omitted' });
          advance();
          return args;
        }
        continue;
      }
      if (peek().kind === ')') {
        advance();
        return args;
      }
      throw new Error('Expected "," or ")" in argument list');
    }
  };

  const parsePostfix = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let node = parsePrimary(depth);
    let chain = 0;
    while (peek().kind === '.') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const propToken = peek();
      if (propToken.kind !== 'ident') {
        throw new Error('Expected property name after "."');
      }
      advance();
      if (isBlockedPropertyKey(propToken.value)) {
        throw new Error(`Blocked property access: ${propToken.value}`);
      }
      if (peek().kind === '(') {
        advance();
        const args = parseArgs(depth + chain);
        node = {
          args,
          kind: 'method',
          method: propToken.value,
          object: node,
        };
      } else {
        node = {
          kind: 'member',
          object: node,
          property: propToken.value,
        };
      }
    }
    return node;
  };

  const parseSheetTarget = (sheetName: string): FormulaAstNode => {
    const trimmedSheet = sheetName.trim();
    if (!trimmedSheet || isBlockedPropertyKey(trimmedSheet)) {
      throw new Error(`Invalid sheet name: ${sheetName}`);
    }
    // consume '!'
    advance();
    const targetTok = peek();
    if (targetTok.kind !== 'ident') {
      throw new Error('Expected cell, range, or column reference after "!"');
    }
    advance();
    if (isBlockedPropertyKey(targetTok.value)) {
      throw new Error(`Blocked sheet reference: ${targetTok.value}`);
    }
    const normalizedStart = normalizeCellRef(targetTok.value);
    if (normalizedStart && peek().kind === ':') {
      advance();
      const endTok = peek();
      if (endTok.kind !== 'ident') {
        throw new Error('Expected end cell reference after ":"');
      }
      advance();
      const normalizedEnd = normalizeCellRef(endTok.value);
      if (!normalizedEnd) {
        throw new Error(`Invalid range endpoint: ${endTok.value}`);
      }
      return {
        kind: 'sheetRef',
        ref: normalizedStart,
        refKind: 'range',
        sheet: trimmedSheet,
        to: normalizedEnd,
      };
    }
    return {
      kind: 'sheetRef',
      ref: targetTok.value,
      refKind: 'ref',
      sheet: trimmedSheet,
    };
  };

  const parsePrimary = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    const tok = peek();
    if (tok.kind === 'number') {
      advance();
      return { kind: 'decimal', value: tok.value };
    }
    if (tok.kind === 'string') {
      advance();
      if (tok.quote === "'" && peek().kind === '!') {
        return parseSheetTarget(tok.value);
      }
      return { kind: 'string', value: tok.value };
    }
    if (tok.kind === '(') {
      advance();
      const inner = parseOr(depth + 1);
      if (peek().kind !== ')') {
        throw new Error('Expected closing ")"');
      }
      advance();
      return inner;
    }
    if (tok.kind === 'ident') {
      advance();
      if (isBlockedPropertyKey(tok.value)) {
        throw new Error(`Blocked identifier: ${tok.value}`);
      }
      if (peek().kind === '!') {
        return parseSheetTarget(tok.value);
      }
      const lower = tok.value.toLowerCase();
      if (lower === 'true' && peek().kind !== '(') {
        return { kind: 'boolean', value: true };
      }
      if (lower === 'false' && peek().kind !== '(') {
        return { kind: 'boolean', value: false };
      }
      if (lower === 'null' && peek().kind !== '(') {
        return { kind: 'null' };
      }
      if (peek().kind === '(') {
        advance();
        const args = parseArgs(depth + 1);
        return { args, kind: 'call', name: tok.value };
      }
      const normalizedCell = normalizeCellRef(tok.value);
      if (normalizedCell && peek().kind === ':') {
        advance();
        const endTok = peek();
        if (endTok.kind !== 'ident') {
          throw new Error('Expected end cell reference after ":"');
        }
        advance();
        const normalizedEnd = normalizeCellRef(endTok.value);
        if (!normalizedEnd) {
          throw new Error(`Invalid range endpoint: ${endTok.value}`);
        }
        return { from: normalizedCell, kind: 'range', to: normalizedEnd };
      }
      // Keep `$`-anchored refs as explicit cell nodes; bare tokens like `q1`, `fy25`,
      // or `A2` stay identifiers so Bases/Business preserve field casing and ledgers
      // resolve column slugs before falling back to A1 coordinates.
      if (normalizedCell && tok.value.includes('$')) {
        return { kind: 'cell', ref: normalizedCell };
      }
      return { kind: 'identifier', name: tok.value };
    }

    throw new Error(`Unexpected token: ${tok.kind}`);
  };

  try {
    const ast = parseOr(0);
    if (peek().kind !== 'eof') {
      return {
        error: '#VALUE!',
        message: `Unexpected trailing token "${peek().value}"`,
        ok: false,
      };
    }
    return { ast, ok: true };
  } catch (error) {
    if (error instanceof BudgetError) {
      return { error: '#BUDGET!', message: error.message, ok: false };
    }
    return {
      error: '#VALUE!',
      message: error instanceof Error ? error.message : 'Invalid formula',
      ok: false,
    };
  }
}

export function unwrapMemberChain(node: FormulaAstNode): string[] | null {
  if (node.kind === 'identifier') return [node.name];
  if (node.kind === 'member') {
    const head = unwrapMemberChain(node.object);
    return head ? [...head, node.property] : null;
  }
  return null;
}

/** Extracts formula dependencies from `ast` for dependency or static analysis in the records formula and workbook engine. */
export function extractFormulaDependencies(
  ast: FormulaAstNode
): readonly FormulaDependency[] {
  const deps: FormulaDependency[] = [];
  const seen = new Set<string>();
  const add = (
    kind: FormulaDependency['kind'],
    name: string,
    extra?: Readonly<{
      refKind?: FormulaDependency['refKind'];
      sheet?: string;
    }>
  ) => {
    const key = `${kind}:${extra?.sheet ?? ''}:${extra?.refKind ?? ''}:${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      deps.push({
        kind,
        name,
        ...(extra?.refKind ? { refKind: extra.refKind } : {}),
        ...(extra?.sheet ? { sheet: extra.sheet } : {}),
      });
    }
  };

  const walk = (node: FormulaAstNode): void => {
    switch (node.kind) {
      case 'boolean':
      case 'decimal':
      case 'null':
      case 'omitted':
      case 'string': {
        return;
      }
      case 'cell': {
        add('cell', node.ref);
        return;
      }
      case 'range': {
        add('range', `${node.from}:${node.to}`);
        return;
      }
      case 'sheetRef': {
        const refName =
          node.refKind === 'range' && node.to
            ? `${node.ref}:${node.to}`
            : node.ref;
        add('sheet', refName, {
          refKind: node.refKind,
          sheet: node.sheet,
        });
        return;
      }
      case 'identifier': {
        if (node.name !== 'values') {
          add('field', node.name);
        }
        return;
      }
      case 'unary': {
        walk(node.operand);
        return;
      }
      case 'binary': {
        walk(node.left);
        walk(node.right);
        return;
      }
      case 'call': {
        for (const arg of node.args) walk(arg);
        return;
      }
      case 'member': {
        const rawChain = unwrapMemberChain(node);
        if (rawChain) {
          const chain =
            rawChain.length >= 2 && rawChain.at(-1) === 'length'
              ? rawChain.slice(0, -1)
              : rawChain;
          if (chain.length === 1) {
            add('field', chain[0]);
            return;
          }
          const [root, second] = chain;
          if (root === 'formula' && second) {
            add('formula', second);
            return;
          }
          if (root === 'note' && second) {
            add('field', second);
            return;
          }
          if (root === 'this' && second) {
            add('this', chain.join('.'));
            return;
          }
          if (root === 'file' && second) {
            add('field', `file.${second}`);
            if (chain.length > 2) {
              add('field', chain.join('.'));
            }
            return;
          }
          add('field', chain.join('.'));
          return;
        }
        walk(node.object);
        return;
      }
      case 'method': {
        const chain = unwrapMemberChain(node.object);
        if (chain && chain.length === 1 && chain[0] === 'file') {
          if (node.method === 'hasTag') add('implied', 'file.tags');
          else if (node.method === 'inFolder') add('implied', 'file.folder');
          else if (node.method === 'hasLink') add('implied', 'file.links');
        } else if (
          chain &&
          chain.length === 2 &&
          chain[0] === 'this' &&
          chain[1] === 'file'
        ) {
          if (node.method === 'hasTag') add('this', 'this.file.tags');
          else if (node.method === 'inFolder') add('this', 'this.file.folder');
          else if (node.method === 'hasLink') add('this', 'this.file.links');
          else walk(node.object);
        } else {
          walk(node.object);
        }
        for (const arg of node.args) walk(arg);
      }
    }
  };

  walk(ast);
  return deps;
}

// --- AST Evaluator ---

export function toBoolean(value: FormulaScalar): boolean {
  if (value === null || value === false) return false;
  if (value === true) return true;
  if (isFormulaError(value)) return false;
  if (isDecimalValue(value)) {
    const s = parseDecimalToScaled(value.value);
    return s !== null && s !== 0n;
  }
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return false;
}

export function flattenValues(
  values: ReadonlyArray<FormulaMatrixValue | FormulaScalar>,
  charge?: () => void
): FormulaScalar[] {
  const out: FormulaScalar[] = [];
  const pushItem = (val: FormulaMatrixValue | FormulaScalar): void => {
    charge?.();
    if (isFormulaMatrix(val)) {
      for (const row of val.rows) {
        for (const cell of row) {
          pushItem(cell);
        }
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        pushItem(item);
      }
      return;
    }
    out.push(val);
  };
  for (const val of values) {
    pushItem(val);
  }
  return out;
}
