import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  CODE_FENCE_LANGS,
  hasLegacyFirstLineComment,
  isLegacyCodeFence,
  parseFenceMeta,
} from './doc-fence-meta.mjs';

const require = createRequire(import.meta.url);
let cachedTs = null;
export function getTs() {
  cachedTs ??= require('@typescript/typescript6');
  return cachedTs;
}
export const ts = new Proxy(
  {},
  {
    get(_target, prop) {
      return getTs()[prop];
    },
  }
);

const SKIPPED_DOC_DIRS = new Set(['changelog', 'releases']);
const AMBIENT_NAMES = [
  'React',
  'doc',
  'documentValue',
  'editor',
  'state',
  'tx',
  'value',
];

export const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const toPosix = (p) => p.split(path.sep).join('/');

export function extractDocCodeFences(source, file) {
  const lines = source.split(/\r?\n/u);
  let startIndex = 0;
  if (lines[0] === '---') {
    const closeIndex = lines.indexOf('---', 1);
    if (closeIndex !== -1) startIndex = closeIndex + 1;
  }

  const fences = [];
  let open = null;

  const pushFence = (entry) => {
    if (!CODE_FENCE_LANGS.has(entry.lang)) return;
    const code = entry.lines.join('\n');
    const metaInfo = parseFenceMeta(entry.meta);
    fences.push({
      code,
      file,
      index: fences.length,
      isLegacy: isLegacyCodeFence(entry.meta, code),
      isLegacyByComment: !metaInfo.isLegacy && hasLegacyFirstLineComment(code),
      isPseudo: metaInfo.isPseudo,
      isV53: metaInfo.isV53,
      lang: entry.lang,
      meta: entry.meta,
      openLine: entry.openLine,
      pseudoReason: metaInfo.pseudoReason,
      startLine: entry.startLine,
    });
  };

  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    if (open) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        closeMatch &&
        closeMatch[1].startsWith(open.char) &&
        closeMatch[1].length >= open.len
      ) {
        pushFence(open);
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
    if (
      openMatch &&
      (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
    ) {
      const info = openMatch[2].trim();
      const firstSpace = info.search(/\s/u);
      const lang = (
        firstSpace === -1 ? info : info.slice(0, firstSpace)
      ).toLowerCase();
      const meta = firstSpace === -1 ? '' : info.slice(firstSpace + 1).trim();
      open = {
        char: openMatch[1][0],
        lang,
        len: openMatch[1].length,
        lines: [],
        meta,
        openLine: i + 1,
        startLine: i + 2,
      };
    }
  }

  if (open) pushFence(open);
  return fences;
}

export function collectFiles(root) {
  const results = [];

  const walkDocs = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DOC_DIRS.has(entry.name)) walkDocs(full);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.mdx') &&
        !entry.name.endsWith('.cn.mdx')
      ) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  const walkSkills = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSkills(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  walkDocs(path.join(root, 'content/docs'));
  walkSkills(path.join(root, 'skills/plate'));
  return results.sort(compareStrings);
}

function collectBindingNamesFromPattern(nameNode, out) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text);
    return;
  }
  if (
    ts.isObjectBindingPattern(nameNode) ||
    ts.isArrayBindingPattern(nameNode)
  ) {
    for (const elem of nameNode.elements) {
      if (ts.isBindingElement(elem)) {
        collectBindingNamesFromPattern(elem.name, out);
      }
    }
  }
}

function collectStatementBindings(stmt, sf) {
  const names = [];
  if (ts.isImportDeclaration(stmt) && stmt.importClause) {
    if (stmt.importClause.name) names.push(stmt.importClause.name.text);
    const bindings = stmt.importClause.namedBindings;
    if (bindings) {
      if (ts.isNamespaceImport(bindings)) {
        names.push(bindings.name.text);
      } else if (ts.isNamedImports(bindings)) {
        for (const elem of bindings.elements) {
          names.push(elem.name.text);
        }
      }
    }
    return names;
  }

  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      collectBindingNamesFromPattern(decl.name, names);
    }
    return names;
  }

  if (
    (ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)) &&
    stmt.name &&
    ts.isIdentifier(stmt.name)
  ) {
    names.push(stmt.name.text);
    return names;
  }

  void sf;
  return names;
}

export function collectTopLevelBoundNames(sf) {
  const bound = new Set();
  for (const stmt of sf.statements) {
    for (const name of collectStatementBindings(stmt, sf)) {
      bound.add(name);
    }
  }
  return bound;
}

function stripExportModifiers(text) {
  return text
    .replace(/^\s*export\s+default\s+/u, '')
    .replace(
      /^\s*export\s+(?=(?:async\s+)?(?:const|let|var|function|class|interface|type|enum|abstract|declare)\b)/u,
      ''
    );
}

function collectLocalBoundNames(stmt, topLevelBindings) {
  const local = new Set(topLevelBindings);
  const walk = (node) => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      const names = [];
      collectBindingNamesFromPattern(node.name, names);
      for (const name of names) local.add(name);
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      local.add(node.name.text);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names = [];
      collectBindingNamesFromPattern(node.variableDeclaration.name, names);
      for (const name of names) local.add(name);
    }
    ts.forEachChild(node, walk);
  };
  walk(stmt);
  return local;
}

function isPropertyLikeName(node) {
  const { parent } = node;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === node
  );
}

function collectStatementReferences(stmt, bindings) {
  const local = collectLocalBoundNames(stmt, bindings);
  const refs = new Set();
  const walk = (node) => {
    if (
      ts.isIdentifier(node) &&
      !local.has(node.text) &&
      !isPropertyLikeName(node)
    ) {
      refs.add(node.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(stmt);
  return [...refs];
}

export function extractPreludeEntries(sf) {
  const entries = [];
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      const isTypeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
      const defaultName = clause.name?.text ?? null;
      let namespaceName = null;
      const named = [];
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          namespaceName = clause.namedBindings.name.text;
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const elem of clause.namedBindings.elements) {
            named.push({
              isTypeOnly: Boolean(elem.isTypeOnly),
              local: elem.name.text,
              property: elem.propertyName ? elem.propertyName.text : null,
            });
          }
        }
      }
      entries.push({
        defaultName,
        isTypeOnly,
        kind: 'import',
        named,
        namespaceName,
        specifier,
      });
      continue;
    }

    if (
      ts.isVariableStatement(stmt) ||
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)
    ) {
      const bindings = collectStatementBindings(stmt, sf);
      if (bindings.length === 0) continue;
      const rawText = stmt.getText(sf);
      const cleaned = stripExportModifiers(rawText);
      entries.push({
        bindings,
        kind: 'decl',
        references: collectStatementReferences(stmt, bindings),
        text: cleaned,
      });
    }
  }
  return entries;
}

export function buildPrelude(priorEntries, currentBound, ambientImportPath) {
  const lines = [];
  const emittedBound = new Set(currentBound);
  // Names declared by the current fence (or transitively dropped because they
  // depended on one) cannot be referenced safely by earlier prelude statements.
  const excludedNames = new Set(currentBound);

  for (const entry of priorEntries) {
    if (entry.kind === 'import') {
      const useDefault =
        entry.defaultName && !emittedBound.has(entry.defaultName)
          ? entry.defaultName
          : null;
      const useNamespace =
        entry.namespaceName && !emittedBound.has(entry.namespaceName)
          ? entry.namespaceName
          : null;
      const useNamed = entry.named.filter(
        (item) => !emittedBound.has(item.local)
      );

      if (!useDefault && !useNamespace && useNamed.length === 0) continue;

      if (useDefault) emittedBound.add(useDefault);
      if (useNamespace) emittedBound.add(useNamespace);
      for (const item of useNamed) emittedBound.add(item.local);

      const parts = [];
      if (useDefault) parts.push(useDefault);
      if (useNamespace) {
        parts.push(`* as ${useNamespace}`);
      } else if (useNamed.length > 0) {
        const specText = useNamed
          .map((item) => {
            const prefix = !entry.isTypeOnly && item.isTypeOnly ? 'type ' : '';
            return item.property
              ? `${prefix}${item.property} as ${item.local}`
              : `${prefix}${item.local}`;
          })
          .join(', ');
        parts.push(`{ ${specText} }`);
      }

      const typePrefix = entry.isTypeOnly ? 'type ' : '';
      lines.push(
        `import ${typePrefix}${parts.join(', ')} from ${JSON.stringify(entry.specifier)};`
      );
      continue;
    }

    if (entry.bindings.some((name) => emittedBound.has(name))) {
      if (entry.bindings.some((name) => excludedNames.has(name))) {
        for (const name of entry.bindings) excludedNames.add(name);
      }
      continue;
    }
    if (entry.references.some((name) => excludedNames.has(name))) {
      for (const name of entry.bindings) excludedNames.add(name);
      continue;
    }
    for (const name of entry.bindings) emittedBound.add(name);
    lines.push(entry.text);
  }

  const ambientBindings = AMBIENT_NAMES.filter(
    (name) => !emittedBound.has(name)
  );
  if (ambientBindings.length > 0 && ambientImportPath) {
    lines.push(
      `import { ${ambientBindings.join(', ')} } from ${JSON.stringify(ambientImportPath)};`
    );
  }

  if (lines.length === 0) {
    return { preludeLineCount: 0, text: '' };
  }
  const text = `${lines.join('\n')}\n`;
  return {
    preludeLineCount: text.split('\n').length - 1,
    text,
  };
}

export function hasModuleSyntax(sf) {
  return sf.statements.some(
    (stmt) =>
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isExportAssignment(stmt) ||
      (ts.canHaveModifiers(stmt) &&
        ts
          .getModifiers(stmt)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
  );
}
