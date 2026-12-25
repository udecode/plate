import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const STRIP_COMMENTS_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
const BARREL_DIRECTIVE_RE = /^['"](?:use client|use server)['"]\s*;?\s*/u;
const BARREL_EXPORT_RE =
  /^export\s+(?:(type)\s+)?(?:\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?|\{([^}]*)\}\s*)from\s*['"]([^'"]+)['"]\s*;?\s*/u;
const BARREL_SPECIFIER_RE =
  /^(?:(type)\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u;

const RESOLVE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.d.ts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
  '/index.d.ts',
  '/index.js',
];

export const tryBarrel = (text) => {
  if (text.length > 20_000 || !text.includes('from')) return null;
  let rest = text.replace(STRIP_COMMENTS_RE, '').trim();
  if (!rest) return null;
  const reexports = [];
  const direct = [];
  while (rest.length > 0) {
    const dir = BARREL_DIRECTIVE_RE.exec(rest);
    if (dir) {
      rest = rest.slice(dir[0].length).trimStart();
      continue;
    }
    const match = BARREL_EXPORT_RE.exec(rest);
    if (!match) return null;
    const isType = Boolean(match[1]);
    const ns = match[2];
    const named = match[3];
    const from = match[4];
    if (ns) {
      direct.push({ isType, name: ns });
    } else if (named !== undefined) {
      for (const part of named
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)) {
        const specMatch = BARREL_SPECIFIER_RE.exec(part);
        if (!specMatch) return null;
        reexports.push({
          exported: specMatch[3] ?? specMatch[2],
          from,
          isType: isType || Boolean(specMatch[1]),
          kind: 'named',
          orig: specMatch[2],
        });
      }
    } else {
      reexports.push({ from, isType, kind: 'star' });
    }
    rest = rest.slice(match[0].length).trimStart();
  }
  return { direct, reexports };
};

const hasExportModifier = (ts, node) =>
  Boolean(
    ts.canHaveModifiers(node) &&
    ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );

const collectBindingIds = (ts, pattern, out) => {
  if (ts.isIdentifier(pattern)) {
    out.push(pattern.text);
  } else if (
    ts.isObjectBindingPattern(pattern) ||
    ts.isArrayBindingPattern(pattern)
  ) {
    for (const el of pattern.elements) {
      if (ts.isBindingElement(el)) collectBindingIds(ts, el.name, out);
    }
  }
};

export function createWorkspaceReader({ compilerOptions, repoRoot, ts }) {
  const paths = compilerOptions?.paths ?? {};
  const isFileCache = new Map();
  const textCache = new Map();
  const sfCache = new Map();
  const resolveCache = new Map();
  const fileIndexCache = new Map();

  const isFile = (filePath) => {
    if (!isFileCache.has(filePath)) {
      try {
        isFileCache.set(filePath, statSync(filePath).isFile());
      } catch {
        isFileCache.set(filePath, false);
      }
    }
    return isFileCache.get(filePath);
  };

  const readText = (filePath) => {
    if (!textCache.has(filePath)) {
      textCache.set(filePath, readFileSync(filePath, 'utf-8'));
    }
    return textCache.get(filePath);
  };

  const getSourceFile = (filePath) => {
    if (!sfCache.has(filePath)) {
      const text = readText(filePath);
      const kind =
        filePath.endsWith('.tsx') || filePath.endsWith('.jsx')
          ? ts.ScriptKind.TSX
          : ts.ScriptKind.TS;
      sfCache.set(
        filePath,
        ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, kind)
      );
    }
    return sfCache.get(filePath);
  };

  const resolveSpec = (fromFile, spec, allowExternal = false) => {
    const key = `${fromFile}\0${spec}\0${allowExternal ? 1 : 0}`;
    if (resolveCache.has(key)) return resolveCache.get(key);
    let found = null;
    if (paths[spec]?.[0]) {
      const candidate = path.resolve(repoRoot, paths[spec][0]);
      if (isFile(candidate)) found = candidate;
    }
    if (!found && spec.startsWith('.')) {
      const base = path.resolve(path.dirname(fromFile), spec);
      if (isFile(base)) {
        found = base;
      } else {
        if (/\.(?:[cm]?js|jsx)$/u.test(base)) {
          const stem = base.replace(/\.(?:[cm]?js|jsx)$/u, '');
          for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.d.ts']) {
            if (isFile(`${stem}${ext}`)) {
              found = `${stem}${ext}`;
              break;
            }
          }
        }
        if (!found) {
          for (const ext of RESOLVE_EXTS) {
            if (isFile(`${base}${ext}`)) {
              found = `${base}${ext}`;
              break;
            }
          }
        }
      }
    }
    if (!found && allowExternal) {
      const res = ts.resolveModuleName(spec, fromFile, compilerOptions, ts.sys);
      if (
        res.resolvedModule?.resolvedFileName &&
        isFile(res.resolvedModule.resolvedFileName)
      ) {
        found = res.resolvedModule.resolvedFileName;
      }
    }
    resolveCache.set(key, found);
    return found;
  };

  const getFileIndex = (filePath) => {
    if (fileIndexCache.has(filePath)) return fileIndexCache.get(filePath);
    const sf = getSourceFile(filePath);
    const decls = new Map();
    const imports = new Map();
    const reexports = [];
    const localNamedExports = [];
    const namespaces = new Map();
    let exportAssignName = null;
    let hasAnyExport = false;

    const ensure = (name) => {
      let entry = decls.get(name);
      if (!entry) {
        entry = {
          functions: [],
          otherTypes: [],
          otherValues: [],
          typeAliases: [],
          vars: [],
        };
        decls.set(name, entry);
      }
      return entry;
    };

    const indexStmt = (stmt, isTopLevel, forceExported = false) => {
      const exported =
        forceExported || (isTopLevel && hasExportModifier(ts, stmt));
      if (exported) hasAnyExport = true;
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        ensure(stmt.name.text).functions.push({ exported, node: stmt });
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            ensure(decl.name.text).vars.push({ exported, node: decl });
          } else {
            const ids = [];
            collectBindingIds(ts, decl.name, ids);
            for (const id of ids) {
              ensure(id).otherValues.push({ exported, node: decl });
            }
          }
        }
      } else if (ts.isTypeAliasDeclaration(stmt)) {
        ensure(stmt.name.text).typeAliases.push({ exported, node: stmt });
      } else if (ts.isInterfaceDeclaration(stmt)) {
        ensure(stmt.name.text).otherTypes.push({ exported, node: stmt });
      } else if (
        (ts.isClassDeclaration(stmt) && stmt.name) ||
        ts.isEnumDeclaration(stmt)
      ) {
        ensure(stmt.name.text).otherValues.push({ exported, node: stmt });
      } else if (
        isTopLevel &&
        ts.isModuleDeclaration(stmt) &&
        ts.isIdentifier(stmt.name) &&
        stmt.body &&
        ts.isModuleBlock(stmt.body)
      ) {
        const list = namespaces.get(stmt.name.text) ?? [];
        list.push(stmt.body);
        namespaces.set(stmt.name.text, list);
      }
    };

    for (const stmt of sf.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const from = stmt.moduleSpecifier.text;
        const clause = stmt.importClause;
        if (clause?.name) {
          imports.set(clause.name.text, {
            from,
            isDefault: true,
            isNamespace: false,
            orig: 'default',
          });
        }
        if (clause?.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            imports.set(clause.namedBindings.name.text, {
              from,
              isDefault: false,
              isNamespace: true,
              orig: '*',
            });
          } else if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              imports.set(el.name.text, {
                from,
                isDefault: false,
                isNamespace: false,
                orig: (el.propertyName ?? el.name).text,
              });
            }
          }
        }
        continue;
      }
      if (ts.isExportAssignment(stmt)) {
        if (stmt.isExportEquals && ts.isIdentifier(stmt.expression)) {
          exportAssignName = stmt.expression.text;
        }
        hasAnyExport = true;
        continue;
      }
      if (ts.isExportDeclaration(stmt)) {
        const from =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : null;
        if (from) {
          if (!stmt.exportClause) {
            reexports.push({ from, isType: stmt.isTypeOnly, kind: 'star' });
          } else if (ts.isNamespaceExport(stmt.exportClause)) {
            hasAnyExport = true;
            ensure(stmt.exportClause.name.text).otherValues.push({
              exported: true,
              node: stmt,
            });
          } else if (ts.isNamedExports(stmt.exportClause)) {
            for (const el of stmt.exportClause.elements) {
              hasAnyExport = true;
              reexports.push({
                exported: el.name.text,
                from,
                isType: stmt.isTypeOnly || el.isTypeOnly,
                kind: 'named',
                orig: (el.propertyName ?? el.name).text,
              });
            }
          }
        } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            hasAnyExport = true;
            localNamedExports.push({
              exported: el.name.text,
              isType: stmt.isTypeOnly || el.isTypeOnly,
              local: (el.propertyName ?? el.name).text,
            });
          }
        }
        continue;
      }
      indexStmt(stmt, true);
    }

    if (exportAssignName && namespaces.has(exportAssignName)) {
      for (const block of namespaces.get(exportAssignName)) {
        for (const stmt of block.statements) indexStmt(stmt, false, true);
      }
    }

    const index = {
      decls,
      hasAnyExport,
      imports,
      localNamedExports,
      reexports,
      sf,
    };
    fileIndexCache.set(filePath, index);
    return index;
  };

  return { getFileIndex, getSourceFile, readText, resolveSpec };
}
