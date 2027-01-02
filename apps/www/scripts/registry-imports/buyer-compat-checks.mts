import {
  type AstNode,
  isAstNode,
  parseModuleProgram,
} from './babel-imports.mts';
import { hasRestReexportFrom } from './fast-esm-scanner.mts';

const REACT_MODULE_PREFILTER_RE = /\bfrom\s+['"]react['"]/;
const REACT_DEFAULT_OR_NS_LINE_RE =
  /^[ \t]*import\s+(?:type\s+)?(?:\*\s+as\s+([A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)(?:\s*,\s*(?:\*\s+as\s+([A-Za-z_$][\w$]*)|\{[^}]*\}))?)\s+from\s+['"]react['"]\s*;?/gm;
const REACT_NAMED_ONLY_LINE_RE =
  /^[ \t]*import\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"]react['"]\s*;?/gm;
const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;

export type UnusedReactImport = Readonly<{
  line: number;
  localName: string;
}>;

const REGEX_PRECEDING_KEYWORDS = new Set([
  'await',
  'case',
  'delete',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

/**
 * Sound conservative fast path: returns true ONLY when every default/namespace
 * React import is proven referenced as a member/type root (`Name.`) in code
 * outside comments, strings, templates, and regex literals. Otherwise returns
 * false so the caller falls back to full `@babel/parser` AST analysis.
 */
function canFastProveReactImportsUsed(source: string): boolean {
  const reactMatches = source.match(/\bfrom\s+['"]react['"]/g);
  if (!reactMatches) return true;

  const candidates = new Set<string>();
  let matchedImportCount = 0;
  let lastImportEnd = 0;

  REACT_DEFAULT_OR_NS_LINE_RE.lastIndex = 0;
  for (
    let m = REACT_DEFAULT_OR_NS_LINE_RE.exec(source);
    m !== null;
    m = REACT_DEFAULT_OR_NS_LINE_RE.exec(source)
  ) {
    matchedImportCount += 1;
    if (m[1]) candidates.add(m[1]);
    if (m[2]) candidates.add(m[2]);
    if (m[3]) candidates.add(m[3]);
    lastImportEnd = Math.max(lastImportEnd, m.index + m[0].length);
  }

  REACT_NAMED_ONLY_LINE_RE.lastIndex = 0;
  for (
    let m = REACT_NAMED_ONLY_LINE_RE.exec(source);
    m !== null;
    m = REACT_NAMED_ONLY_LINE_RE.exec(source)
  ) {
    matchedImportCount += 1;
    lastImportEnd = Math.max(lastImportEnd, m.index + m[0].length);
  }

  if (matchedImportCount !== reactMatches.length) return false;
  if (candidates.size === 0) return true;

  const remaining = new Set(candidates);
  const len = source.length;
  let i = lastImportEnd;
  let prevNonWs = ';';
  let prevIdent = '';
  const templateBraceDepths: number[] = [];

  const scanTemplateTail = (): boolean => {
    while (i < len) {
      const c = source[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        i += 1;
        prevNonWs = '`';
        prevIdent = '';
        return true;
      }
      if (c === '$' && source[i + 1] === '{') {
        i += 2;
        templateBraceDepths.push(1);
        prevNonWs = '{';
        prevIdent = '';
        return true;
      }
      i += 1;
    }
    return false;
  };

  while (i < len && remaining.size > 0) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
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
      while (i + 1 < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') i += 2;
        else if (source[i] === '\n') return false;
        else i += 1;
      }
      if (i >= len) return false;
      i += 1;
      prevNonWs = quote;
      prevIdent = '';
      continue;
    }
    if (ch === '`') {
      i += 1;
      if (!scanTemplateTail()) return false;
      continue;
    }
    if (templateBraceDepths.length > 0) {
      const topIndex = templateBraceDepths.length - 1;
      if (ch === '{') {
        templateBraceDepths[topIndex] =
          (templateBraceDepths[topIndex] ?? 0) + 1;
        prevNonWs = '{';
        prevIdent = '';
        i += 1;
        continue;
      }
      if (ch === '}') {
        const nextDepth = (templateBraceDepths[topIndex] ?? 0) - 1;
        i += 1;
        if (nextDepth <= 0) {
          templateBraceDepths.pop();
          if (!scanTemplateTail()) return false;
        } else {
          templateBraceDepths[topIndex] = nextDepth;
          prevNonWs = '}';
          prevIdent = '';
        }
        continue;
      }
    }
    if (ch === '/') {
      if (source[i + 1] === '>') {
        i += 2;
        prevNonWs = '>';
        prevIdent = '';
        continue;
      }
      const isRegexPosition =
        prevNonWs === '=' ||
        prevNonWs === '(' ||
        prevNonWs === '[' ||
        prevNonWs === '{' ||
        prevNonWs === ',' ||
        prevNonWs === ':' ||
        prevNonWs === ';' ||
        prevNonWs === '!' ||
        prevNonWs === '?' ||
        prevNonWs === '&' ||
        prevNonWs === '|' ||
        (prevIdent !== '' && REGEX_PRECEDING_KEYWORDS.has(prevIdent));
      if (isRegexPosition) {
        i += 1;
        let inClass = false;
        let closed = false;
        while (i < len) {
          const c = source[i];
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === '\n' || c === '\r') return false;
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            i += 1;
            while (i < len && /[a-z]/i.test(source[i])) i += 1;
            closed = true;
            break;
          }
          i += 1;
        }
        if (!closed) return false;
        prevNonWs = '/';
        prevIdent = '';
        continue;
      }
      i += 1;
      prevNonWs = '/';
      prevIdent = '';
      continue;
    }
    if (IDENT_START_RE.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && IDENT_PART_RE.test(source[i])) i += 1;
      const ident = source.slice(start, i);
      if (remaining.has(ident) && prevNonWs !== '.') {
        let j = i;
        while (
          j < len &&
          (source[j] === ' ' || source[j] === '\t' || source[j] === '\n')
        ) {
          j += 1;
        }
        if (source[j] === '.' && source[j + 1] !== '.') {
          remaining.delete(ident);
        }
      }
      prevNonWs = source[i - 1];
      prevIdent = ident;
      continue;
    }
    prevNonWs = ch;
    prevIdent = '';
    i += 1;
  }

  return remaining.size === 0;
}

export function findUnusedReactImports(
  source: string,
  filePath = '<source>'
): readonly UnusedReactImport[] {
  if (!REACT_MODULE_PREFILTER_RE.test(source)) return [];
  if (canFastProveReactImportsUsed(source)) return [];

  const program = parseModuleProgram(source, filePath);
  const candidates = new Map<string, { line: number; localNode: AstNode }>();

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement) || statement.type !== 'ImportDeclaration') {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (!mod || mod.type !== 'StringLiteral' || mod.value !== 'react') {
      continue;
    }
    for (const specifier of (statement.specifiers as unknown[] | undefined) ??
      []) {
      if (!isAstNode(specifier)) continue;
      if (
        specifier.type !== 'ImportNamespaceSpecifier' &&
        specifier.type !== 'ImportDefaultSpecifier'
      ) {
        continue;
      }
      const local = isAstNode(specifier.local) ? specifier.local : null;
      if (!local || local.type !== 'Identifier') continue;
      const localName = String(local.name);
      candidates.set(localName, {
        line: specifier.loc?.start.line ?? statement.loc?.start.line ?? 1,
        localNode: local,
      });
    }
  }

  if (candidates.size === 0) return [];

  const localNodes = new Set([...candidates.values()].map((c) => c.localNode));
  const usedNames = new Set<string>();

  const visit = (
    value: unknown,
    parent: AstNode | null,
    parentKey: string | null
  ) => {
    if (usedNames.size === candidates.size) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent, parentKey);
      return;
    }
    if (!isAstNode(value)) return;
    if (localNodes.has(value)) return;

    if (value.type === 'Identifier' || value.type === 'JSXIdentifier') {
      const name = String(value.name);
      if (candidates.has(name)) {
        const isNonComputedProperty =
          parent !== null &&
          ((parentKey === 'property' &&
            (parent.type === 'MemberExpression' ||
              parent.type === 'OptionalMemberExpression' ||
              parent.type === 'JSXMemberExpression') &&
            parent.computed !== true) ||
            (parentKey === 'key' &&
              (parent.type === 'ObjectProperty' ||
                parent.type === 'ObjectMethod' ||
                parent.type === 'ClassProperty' ||
                parent.type === 'ClassMethod' ||
                parent.type === 'TSPropertySignature' ||
                parent.type === 'TSMethodSignature') &&
              parent.computed !== true) ||
            (parentKey === 'right' && parent.type === 'TSQualifiedName') ||
            (parentKey === 'name' && parent.type === 'JSXAttribute') ||
            (parentKey === 'exported' &&
              (parent.type === 'ExportSpecifier' ||
                parent.type === 'ExportNamespaceSpecifier')));

        if (!isNonComputedProperty) {
          usedNames.add(name);
          return;
        }
      }
    }

    for (const [key, child] of Object.entries(value)) {
      if (
        key === 'loc' ||
        key === 'leadingComments' ||
        key === 'trailingComments'
      ) {
        continue;
      }
      visit(child, value, key);
    }
  };

  visit(program, null, null);

  return [...candidates.entries()]
    .filter(([name]) => !usedNames.has(name))
    .map(([localName, info]) => ({ line: info.line, localName }));
}

const NON_COMPONENT_REGISTRY_REEXPORT_PREFILTER_RE =
  /@\/registry\/(?:lib|hooks)\//;
const NON_COMPONENT_REGISTRY_SPECIFIER_RE = /^@\/registry\/(?:lib|hooks)\//;
const EXPORT_FROM_CANDIDATE_RE =
  /\bexport\b(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:type\b(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)+)?(?:\*|\{)/;

export type NonComponentRegistryReexport = Readonly<{
  line: number;
  specifier: string;
}>;

export function findNonComponentRegistryReexports(
  source: string,
  filePath = '<source>'
): readonly NonComponentRegistryReexport[] {
  if (
    !NON_COMPONENT_REGISTRY_REEXPORT_PREFILTER_RE.test(source) ||
    !EXPORT_FROM_CANDIDATE_RE.test(source) ||
    !hasRestReexportFrom(source)
  ) {
    return [];
  }

  const program = parseModuleProgram(source, filePath);
  const violations: NonComponentRegistryReexport[] = [];

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement)) continue;
    if (
      statement.type !== 'ExportNamedDeclaration' &&
      statement.type !== 'ExportAllDeclaration'
    ) {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (
      !mod ||
      mod.type !== 'StringLiteral' ||
      typeof mod.value !== 'string' ||
      !NON_COMPONENT_REGISTRY_SPECIFIER_RE.test(mod.value)
    ) {
      continue;
    }
    violations.push({
      line: mod.loc?.start.line ?? statement.loc?.start.line ?? 1,
      specifier: mod.value,
    });
  }

  return violations;
}

const EXPLICIT_ANY_PREFILTER_RE = /\bany\b/;

export type ExplicitAnyOccurrence = Readonly<{
  line: number;
}>;

export function findExplicitAny(
  source: string,
  filePath = '<source>'
): readonly ExplicitAnyOccurrence[] {
  if (!EXPLICIT_ANY_PREFILTER_RE.test(source)) return [];

  const program = parseModuleProgram(source, filePath);
  const occurrences: ExplicitAnyOccurrence[] = [];

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isAstNode(value)) return;

    if (value.type === 'TSAnyKeyword') {
      occurrences.push({ line: value.loc?.start.line ?? 1 });
      return;
    }

    for (const [key, child] of Object.entries(value)) {
      if (
        key === 'loc' ||
        key === 'leadingComments' ||
        key === 'trailingComments'
      ) {
        continue;
      }
      visit(child);
    }
  };

  visit(program);
  return occurrences;
}

export {
  findNumericInputValueProps,
  type NumericInputValueProp,
} from './numeric-input-checks.mts';
