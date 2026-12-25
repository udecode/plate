import { readFileSync } from 'node:fs';
import { posix as posixPath } from 'node:path';

import { parse } from '@babel/parser';

import { javascriptExtensionPattern } from './release-utils.mjs';

function collectBindingIdentifiers(pattern, names) {
  if (!pattern || typeof pattern !== 'object') return;
  if (pattern.type === 'Identifier') {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectBindingIdentifiers(pattern.left, names);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectBindingIdentifiers(pattern.argument, names);
    return;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) {
      collectBindingIdentifiers(element, names);
    }
    return;
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') {
        collectBindingIdentifiers(prop.argument, names);
      } else {
        collectBindingIdentifiers(prop.value, names);
      }
    }
  }
}

function resolvePackedModulePath(filesByPath, fromPath, specifier, kind) {
  const base = posixPath.normalize(
    posixPath.join(posixPath.dirname(fromPath), specifier)
  );
  const declarationBase = base.replace(javascriptExtensionPattern, '.d.ts');
  const candidates =
    kind === 'types'
      ? [
          declarationBase,
          `${base}.d.ts`,
          `${base}/index.d.ts`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ]
      : [
          base,
          `${base}.js`,
          `${base}/index.js`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ];

  return candidates.find((candidate) => filesByPath.has(candidate)) ?? null;
}

export function collectPackedModuleExportNames(
  filesByPath,
  entryPath,
  kind,
  visited = new Set()
) {
  const names = new Set();
  let hasExternalStar = false;

  const visit = (currentPath) => {
    const visitKey = `${kind}:${currentPath}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    const file = filesByPath.get(currentPath);
    if (!file) return;

    const isDts = currentPath.endsWith('.d.ts');
    const isTypeScript =
      kind === 'types' ||
      isDts ||
      currentPath.endsWith('.ts') ||
      currentPath.endsWith('.tsx');
    const plugins = isTypeScript ? [['typescript', { dts: isDts }], 'jsx'] : [];
    const fileSource =
      file.source ??
      (file.absolutePath ? readFileSync(file.absolutePath, 'utf-8') : '');
    const ast = parse(fileSource, {
      plugins,
      sourceType: 'module',
    });

    for (const statement of ast.program.body) {
      if (statement.type === 'ExportNamedDeclaration') {
        const { declaration, specifiers } = statement;
        if (declaration) {
          if (declaration.type === 'VariableDeclaration') {
            for (const declarator of declaration.declarations) {
              collectBindingIdentifiers(declarator.id, names);
            }
          } else if (declaration.id?.type === 'Identifier') {
            names.add(declaration.id.name);
          }
        }
        for (const specifier of specifiers ?? []) {
          const { exported } = specifier;
          if (exported?.type === 'Identifier') {
            names.add(exported.name);
          } else if (exported?.type === 'StringLiteral') {
            names.add(exported.value);
          }
        }
      } else if (statement.type === 'ExportAllDeclaration') {
        const source = statement.source?.value;
        if (typeof source !== 'string') continue;
        if (source.startsWith('.')) {
          const resolved = resolvePackedModulePath(
            filesByPath,
            currentPath,
            source,
            kind
          );
          if (resolved) visit(resolved);
        } else {
          hasExternalStar = true;
        }
      }
    }
  };

  visit(entryPath);

  return { hasExternalStar, names };
}
