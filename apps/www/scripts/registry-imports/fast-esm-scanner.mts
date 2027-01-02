import type { ModuleImport } from './babel-imports.mts';

const DEEP_OR_TRICKY_SYNTAX_RE =
  /\brequire\s*\(|\bimport\s*\(|\bdeclare\s+module\b/u;
const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;
const REST_IMPORT_STMT_RE = /(?:^|[;\n}]|\*\/)[ \t]*import(?:\s|\/\*|['"{*])/u;
const REST_REEXPORT_START_RE =
  /(?:^|[;\n}]|\*\/)[ \t]*export\b(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:type(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)+)?(?:\*|\{)/gu;

export function hasRestReexportFrom(rest: string): boolean {
  if (!/\bfrom\b/u.test(rest)) return false;

  REST_REEXPORT_START_RE.lastIndex = 0;
  for (
    let match = REST_REEXPORT_START_RE.exec(rest);
    match !== null;
    match = REST_REEXPORT_START_RE.exec(rest)
  ) {
    const startChar = match[0].at(-1);
    let idx = match.index + match[0].length;
    const len = rest.length;

    const skipWs = () => {
      while (idx < len) {
        const ch = rest[idx];
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
          idx += 1;
          continue;
        }
        if (ch === '/' && rest[idx + 1] === '/') {
          idx += 2;
          while (idx < len && rest[idx] !== '\n') idx += 1;
          continue;
        }
        if (ch === '/' && rest[idx + 1] === '*') {
          idx += 2;
          while (
            idx + 1 < len &&
            !(rest[idx] === '*' && rest[idx + 1] === '/')
          ) {
            idx += 1;
          }
          idx += 2;
          continue;
        }
        break;
      }
    };

    if (startChar === '*') {
      return true;
    }

    let depth = 1;
    while (idx < len && depth > 0) {
      const ch = rest[idx];
      if (ch === '/' && rest[idx + 1] === '/') {
        idx += 2;
        while (idx < len && rest[idx] !== '\n') idx += 1;
        continue;
      }
      if (ch === '/' && rest[idx + 1] === '*') {
        idx += 2;
        while (idx + 1 < len && !(rest[idx] === '*' && rest[idx + 1] === '/')) {
          idx += 1;
        }
        idx += 2;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      idx += 1;
    }

    if (depth !== 0) return true;
    skipWs();
    if (
      rest.startsWith('from', idx) &&
      (idx + 4 >= len || !IDENT_PART_RE.test(rest[idx + 4]))
    ) {
      return true;
    }
  }

  return false;
}

export function scanLeadingEsmImports(
  source: string,
  runtimeOnly: boolean
): ModuleImport[] | null {
  if (DEEP_OR_TRICKY_SYNTAX_RE.test(source)) return null;

  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;

  if (source.startsWith('#!')) {
    while (i < len && source[i] !== '\n') i += 1;
  }

  const skipWsAndComments = (): boolean => {
    while (i < len) {
      const ch = source[i];
      if (ch === '\n') {
        i += 1;
        line += 1;
        lineStart = i;
        continue;
      }
      if (
        ch === ' ' ||
        ch === '\t' ||
        ch === '\r' ||
        ch === '\f' ||
        ch === '\v' ||
        ch === '\uFEFF'
      ) {
        i += 1;
        continue;
      }
      if (ch === '/' && source[i + 1] === '/') {
        i += 2;
        while (i < len && source[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        i += 2;
        let closed = false;
        while (i + 1 < len) {
          if (source[i] === '\n') {
            i += 1;
            line += 1;
            lineStart = i;
            continue;
          }
          if (source[i] === '*' && source[i + 1] === '/') {
            i += 2;
            closed = true;
            break;
          }
          i += 1;
        }
        if (!closed) return false;
        continue;
      }
      break;
    }
    return true;
  };

  const readIdent = (): string | null => {
    if (i >= len || !IDENT_START_RE.test(source[i])) return null;
    const start = i;
    i += 1;
    while (i < len && IDENT_PART_RE.test(source[i])) i += 1;
    return source.slice(start, i);
  };

  const peekKeyword = (keyword: string): boolean => {
    if (!source.startsWith(keyword, i)) return false;
    const after = i + keyword.length;
    return after >= len || !IDENT_PART_RE.test(source[after]);
  };

  const readStringLiteral = (): {
    column: number;
    line: number;
    value: string;
  } | null => {
    const quote = source[i];
    if (quote !== "'" && quote !== '"') return null;
    const locLine = line;
    const locColumn = i - lineStart + 1;
    i += 1;
    const start = i;
    while (i < len && source[i] !== quote) {
      const ch = source[i];
      if (ch === '\\' || ch === '\n' || ch === '\r') return null;
      i += 1;
    }
    if (i >= len) return null;
    const value = source.slice(start, i);
    i += 1;
    return { column: locColumn, line: locLine, value };
  };

  const parseNamedSpecifiers = (): {
    allTypeOnly: boolean;
    count: number;
  } | null => {
    if (source[i] !== '{') return null;
    i += 1;
    let count = 0;
    let allTypeOnly = true;

    while (i < len) {
      if (!skipWsAndComments()) return null;
      if (source[i] === '}') {
        i += 1;
        return { allTypeOnly, count };
      }

      const first = readIdent();
      if (!first) return null;
      if (!skipWsAndComments()) return null;

      let itemTypeOnly = false;
      if (first === 'type') {
        if (source[i] === ',' || source[i] === '}') {
          itemTypeOnly = false;
        } else if (peekKeyword('as')) {
          return null;
        } else {
          const typeName = readIdent();
          if (!typeName) return null;
          itemTypeOnly = true;
          if (!skipWsAndComments()) return null;
          if (peekKeyword('as')) {
            i += 2;
            if (!skipWsAndComments()) return null;
            if (!readIdent()) return null;
            if (!skipWsAndComments()) return null;
          }
        }
      } else if (peekKeyword('as')) {
        i += 2;
        if (!skipWsAndComments()) return null;
        if (!readIdent()) return null;
        if (!skipWsAndComments()) return null;
      }

      count += 1;
      if (!itemTypeOnly) allTypeOnly = false;

      if (source[i] === ',') {
        i += 1;
      } else if (source[i] !== '}') {
        return null;
      }
    }

    return null;
  };

  const imports = new Map<string, ModuleImport>();
  const recordImport = (
    specifier: { column: number; line: number; value: string },
    typeOnly: boolean
  ) => {
    if (runtimeOnly && typeOnly) return;
    if (typeOnly && imports.has(specifier.value)) return;
    imports.set(
      specifier.value,
      typeOnly
        ? {
            column: specifier.column,
            line: specifier.line,
            specifier: specifier.value,
            typeOnly: true,
          }
        : {
            column: specifier.column,
            line: specifier.line,
            specifier: specifier.value,
          }
    );
  };

  while (i < len) {
    if (!skipWsAndComments()) return null;
    if (i >= len) break;

    if (source[i] === ';') {
      i += 1;
      continue;
    }

    if (source[i] === "'" || source[i] === '"') {
      const savedI = i;
      const savedLine = line;
      const savedLineStart = lineStart;
      const directive = readStringLiteral();
      if (!directive) return null;
      const afterQuoteLine = line;
      if (!skipWsAndComments()) return null;
      if (source[i] === ';') {
        i += 1;
        continue;
      }
      if (line > afterQuoteLine || i >= len) {
        continue;
      }
      i = savedI;
      line = savedLine;
      lineStart = savedLineStart;
      break;
    }

    if (peekKeyword('import')) {
      i += 6;
      if (!skipWsAndComments()) return null;
      if (source[i] === '(' || source[i] === '.') return null;

      if (source[i] === "'" || source[i] === '"') {
        const spec = readStringLiteral();
        if (!spec) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('with') || peekKeyword('assert')) return null;
        recordImport(spec, false);
        if (source[i] === ';') i += 1;
        continue;
      }

      let stmtTypeOnly = false;
      if (peekKeyword('type')) {
        const savedI = i;
        const savedLine = line;
        const savedLineStart = lineStart;
        i += 4;
        if (!skipWsAndComments()) return null;
        if (source[i] === '=' || peekKeyword('as')) return null;
        if (source[i] === '{' || source[i] === '*') {
          stmtTypeOnly = true;
        } else if (source[i] !== ',' && !peekKeyword('from')) {
          stmtTypeOnly = true;
        } else {
          i = savedI;
          line = savedLine;
          lineStart = savedLineStart;
        }
      }

      let hasDefaultOrNs = false;
      let specifierCount = 0;
      let allNamedTypeOnly = true;

      if (source[i] === '*') {
        i += 1;
        if (!skipWsAndComments()) return null;
        if (!peekKeyword('as')) return null;
        i += 2;
        if (!skipWsAndComments()) return null;
        if (!readIdent()) return null;
        hasDefaultOrNs = true;
      } else if (source[i] === '{') {
        const named = parseNamedSpecifiers();
        if (!named) return null;
        specifierCount = named.count;
        allNamedTypeOnly = named.allTypeOnly;
      } else {
        const defaultName = readIdent();
        if (!defaultName) return null;
        if (!skipWsAndComments()) return null;
        if (source[i] === '=') return null;
        hasDefaultOrNs = true;
        if (source[i] === ',') {
          i += 1;
          if (!skipWsAndComments()) return null;
          if (source[i] === '*') {
            i += 1;
            if (!skipWsAndComments()) return null;
            if (!peekKeyword('as')) return null;
            i += 2;
            if (!skipWsAndComments()) return null;
            if (!readIdent()) return null;
          } else if (source[i] === '{') {
            const named = parseNamedSpecifiers();
            if (!named) return null;
            specifierCount = named.count;
            allNamedTypeOnly = named.allTypeOnly;
          } else {
            return null;
          }
        }
      }

      if (!skipWsAndComments()) return null;
      if (!peekKeyword('from')) return null;
      i += 4;
      if (!skipWsAndComments()) return null;
      const spec = readStringLiteral();
      if (!spec) return null;
      if (!skipWsAndComments()) return null;
      if (peekKeyword('with') || peekKeyword('assert')) return null;

      const typeOnly =
        stmtTypeOnly ||
        (!hasDefaultOrNs && specifierCount > 0 && allNamedTypeOnly);
      recordImport(spec, typeOnly);
      if (source[i] === ';') i += 1;
      continue;
    }

    if (peekKeyword('export')) {
      const savedI = i;
      const savedLine = line;
      const savedLineStart = lineStart;
      i += 6;
      if (!skipWsAndComments()) return null;

      let stmtTypeOnly = false;
      if (peekKeyword('type')) {
        const afterTypeI = i;
        const afterTypeLine = line;
        const afterTypeLineStart = lineStart;
        i += 4;
        if (!skipWsAndComments()) return null;
        if (source[i] === '*' || source[i] === '{') {
          stmtTypeOnly = true;
        } else {
          i = afterTypeI;
          line = afterTypeLine;
          lineStart = afterTypeLineStart;
        }
      }

      if (source[i] === '*') {
        i += 1;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('as')) {
          i += 2;
          if (!skipWsAndComments()) return null;
          if (!readIdent()) return null;
          if (!skipWsAndComments()) return null;
        }
        if (!peekKeyword('from')) return null;
        i += 4;
        if (!skipWsAndComments()) return null;
        const spec = readStringLiteral();
        if (!spec) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('with') || peekKeyword('assert')) return null;
        recordImport(spec, stmtTypeOnly);
        if (source[i] === ';') i += 1;
        continue;
      }

      if (source[i] === '{') {
        const named = parseNamedSpecifiers();
        if (!named) return null;
        if (!skipWsAndComments()) return null;
        if (peekKeyword('from')) {
          i += 4;
          if (!skipWsAndComments()) return null;
          const spec = readStringLiteral();
          if (!spec) return null;
          if (!skipWsAndComments()) return null;
          if (peekKeyword('with') || peekKeyword('assert')) return null;
          const typeOnly =
            stmtTypeOnly || (named.count > 0 && named.allTypeOnly);
          recordImport(spec, typeOnly);
          if (source[i] === ';') i += 1;
          continue;
        }
        i = savedI;
        line = savedLine;
        lineStart = savedLineStart;
        break;
      }

      i = savedI;
      line = savedLine;
      lineStart = savedLineStart;
      break;
    }

    break;
  }

  if (i < len) {
    const rest = source.slice(i);
    if (REST_IMPORT_STMT_RE.test(rest)) return null;
    if (hasRestReexportFrom(rest)) return null;
  }

  return [...imports.values()];
}
