import { createRequire } from 'node:module';

// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// helper lazy-loads the pinned TypeScript 6 compiler API only for non-barrel files.
const require = createRequire(import.meta.url);
let tsModule;
const getTs = () => {
  if (!tsModule) tsModule = require('@typescript/typescript6');
  return tsModule;
};

const hasModifier = (node, kind) => {
  const ts = getTs();
  return (
    ts.canHaveModifiers(node) &&
    Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === kind))
  );
};

const hasJsDocComment = (comment) => {
  if (typeof comment === 'string') return comment.trim().length > 0;
  if (!Array.isArray(comment)) return false;
  return comment.some((part) => {
    if (typeof part === 'string') return part.trim().length > 0;
    if (typeof part.text === 'string' && part.text.trim().length > 0) {
      return true;
    }
    return Boolean(part.name);
  });
};

const hasJsDocSummary = (node) =>
  Boolean(node?.jsDoc?.some((doc) => hasJsDocComment(doc.comment)));

const collectBindingEntries = (name, inheritedDoc, out) => {
  const ts = getTs();
  if (ts.isIdentifier(name)) {
    out.push({ documented: inheritedDoc, name: name.text });
  } else if (
    ts.isObjectBindingPattern(name) ||
    ts.isArrayBindingPattern(name)
  ) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingEntries(
          element.name,
          inheritedDoc || hasJsDocSummary(element),
          out
        );
      }
    }
  }
};

const declarationSignature = (stmt, text, decl) => {
  const ts = getTs();
  if (
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt) ||
    ts.isModuleDeclaration(stmt) ||
    hasModifier(stmt, ts.SyntaxKind.DeclareKeyword)
  ) {
    return text.slice(stmt.pos, stmt.end).trim();
  }

  if (ts.isFunctionDeclaration(stmt)) {
    const end = stmt.body ? stmt.body.pos : stmt.end;
    return text.slice(stmt.pos, end).trim();
  }

  if (decl && ts.isVariableDeclaration(decl) && decl.type) {
    return text.slice(decl.pos, decl.type.end).trim();
  }

  return '';
};

const addRecord = (map, name, sig, documented) => {
  const entry = map.get(name) ?? { documented: false, sigs: [] };
  if (sig) entry.sigs.push(sig);
  if (documented) entry.documented = true;
  map.set(name, entry);
};

const STRIP_COMMENTS_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
const BARREL_DIRECTIVE_RE = /^['"](?:use client|use server)['"]\s*;?\s*/u;
const BARREL_EXPORT_RE =
  /^export\s+(?:(type)\s+)?(?:\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?|\{([^}]*)\}\s*)from\s*['"]([^'"]+)['"]\s*;?\s*/u;
const BARREL_SPECIFIER_RE =
  /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u;

const trySummarizeBarrel = (text) => {
  // Bail when any JSDoc comment is present so namespace exports preserve JSDoc checks.
  if (text.includes('/**')) return null;

  let rest = text.replace(STRIP_COMMENTS_RE, '').trim();
  const directExports = new Map();
  const namedReExports = [];
  const starReExports = [];

  while (rest.length > 0) {
    const directive = BARREL_DIRECTIVE_RE.exec(rest);
    if (directive) {
      rest = rest.slice(directive[0].length).trimStart();
      continue;
    }

    const match = BARREL_EXPORT_RE.exec(rest);
    if (!match) return null;

    const namespaceName = match[2];
    const namedList = match[3];
    const fromSpec = match[4];
    if (namespaceName) {
      addRecord(directExports, namespaceName, '', false);
    } else if (namedList !== undefined) {
      const parts = namedList
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      for (const part of parts) {
        const specMatch = BARREL_SPECIFIER_RE.exec(part);
        if (!specMatch) return null;
        const origName = specMatch[1];
        const exportedName = specMatch[2] ?? origName;
        namedReExports.push({
          documented: false,
          exportedName,
          fromSpec,
          origName,
        });
      }
    } else {
      starReExports.push(fromSpec);
    }

    rest = rest.slice(match[0].length).trimStart();
  }

  return {
    directExports,
    imports: new Map(),
    locals: new Map(),
    namedReExports,
    starReExports,
  };
};

export const summarizeFile = (
  file,
  text,
  astCache,
  { disableFastBarrel = false } = {}
) => {
  const cacheKey = `${file}\0${text}`;
  const cached = astCache?.get(cacheKey);
  if (cached) return cached;

  if (!disableFastBarrel) {
    const fastBarrel = trySummarizeBarrel(text);
    if (fastBarrel) {
      astCache?.set(cacheKey, fastBarrel);
      return fastBarrel;
    }
  }

  const ts = getTs();
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith('.tsx') || file.endsWith('.jsx')
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
  );

  const locals = new Map();
  const directExports = new Map();
  const imports = new Map();
  const starReExports = [];
  const namedReExports = [];

  // TypeScript .d.ts emit drops a function's implementation signature when
  // overload signatures exist, so only overload JSDoc survives into packed API docs.
  const overloadedFunctions = new Set();
  for (const stmt of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(stmt) &&
      !stmt.body &&
      stmt.name &&
      ts.isIdentifier(stmt.name)
    ) {
      overloadedFunctions.add(stmt.name.text);
    }
  }

  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.importClause
    ) {
      const fromSpec = stmt.moduleSpecifier.text;
      if (stmt.importClause.name) {
        imports.set(stmt.importClause.name.text, {
          fromSpec,
          origName: 'default',
        });
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imports.set(element.name.text, {
            fromSpec,
            origName: element.propertyName
              ? element.propertyName.text
              : element.name.text,
          });
        }
      }
      continue;
    }

    if (
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt) ||
      ts.isModuleDeclaration(stmt)
    ) {
      const hasName = Boolean(stmt.name && ts.isIdentifier(stmt.name));
      const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);
      if (!hasName && !(isExported && isDefault)) continue;

      const name = hasName ? stmt.name.text : 'default';
      const isOverloadImpl =
        hasName &&
        ts.isFunctionDeclaration(stmt) &&
        Boolean(stmt.body) &&
        overloadedFunctions.has(name);
      const documented = isOverloadImpl ? false : hasJsDocSummary(stmt);
      const sig = declarationSignature(stmt, text);
      if (hasName) addRecord(locals, name, sig, documented);
      if (isExported) {
        addRecord(directExports, isDefault ? 'default' : name, sig, documented);
      }
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      const stmtDoc = hasJsDocSummary(stmt);
      for (const decl of stmt.declarationList.declarations) {
        const sig = declarationSignature(stmt, text, decl);
        const entries = [];
        collectBindingEntries(
          decl.name,
          stmtDoc || hasJsDocSummary(decl),
          entries
        );
        for (const { documented, name } of entries) {
          addRecord(locals, name, sig, documented);
          if (isExported) addRecord(directExports, name, sig, documented);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const documented = hasJsDocSummary(stmt);
      if (ts.isIdentifier(stmt.expression)) {
        namedReExports.push({
          documented,
          exportedName: 'default',
          fromSpec: null,
          origName: stmt.expression.text,
        });
      } else {
        addRecord(directExports, 'default', '', documented);
      }
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      const fromSpec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause) {
        if (fromSpec) starReExports.push(fromSpec);
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        addRecord(
          directExports,
          stmt.exportClause.name.text,
          '',
          hasJsDocSummary(stmt)
        );
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const element of stmt.exportClause.elements) {
          const origName = element.propertyName
            ? element.propertyName.text
            : element.name.text;
          const exportedName = element.name.text;
          namedReExports.push({
            documented: false,
            exportedName,
            fromSpec,
            origName,
          });
        }
      }
    }
  }

  const summary = {
    directExports,
    imports,
    locals,
    namedReExports,
    starReExports,
  };
  astCache?.set(cacheKey, summary);
  return summary;
};
