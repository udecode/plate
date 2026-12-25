import { dirname, join, posix as posixPath } from 'node:path';

import {
  entrypointDags,
  resolvePublicEntrypoint,
} from '../../entrypoints/entrypoint-dag.mjs';
import {
  builtins,
  getDependencyName,
  getPublicExports,
  javascriptExtensionPattern,
  leadingDotSlashPattern,
  normalizePackedPath,
  readConditionalTarget,
  resolvePackageSubpathImport,
} from './release-utils.mjs';
import {
  collectDeclarationImportSpecifiers,
  collectImportSpecifiers,
} from './specifiers.mjs';

export function auditPackedTarget({ errors, label, packedFiles, target }) {
  if (!target.startsWith('./') || target.includes('..')) {
    errors.push(`${label}: target must stay inside the package`);
    return;
  }

  const packedPath = normalizePackedPath(target);

  if (!packedFiles.has(packedPath)) {
    errors.push(`${label}: missing packed file ${packedPath}`);
  }
}

export function auditDeclarationImports(files, declarationImportsByFile) {
  const packedFiles = new Set(files.map(normalizePackedPath));
  const errors = [];
  const entries =
    declarationImportsByFile ??
    files
      .filter((file) => file.path.endsWith('.d.ts'))
      .map((file) => ({
        file,
        specifiers:
          file.declarationSpecifiers ??
          collectDeclarationImportSpecifiers(file.source),
      }));

  for (const { file, specifiers } of entries) {
    for (const specifier of specifiers) {
      if (!specifier.startsWith('.')) continue;

      if (
        !javascriptExtensionPattern.test(specifier) &&
        !specifier.endsWith('.json')
      ) {
        errors.push(
          `${file.path}: relative declaration import ${specifier} needs an explicit runtime extension`
        );
        continue;
      }

      const declarationTarget = normalizePackedPath(
        join(
          dirname(file.path),
          specifier.replace(javascriptExtensionPattern, '.d.ts')
        )
      );
      const runtimeTarget = normalizePackedPath(
        join(dirname(file.path), specifier)
      );

      if (
        !packedFiles.has(declarationTarget) &&
        !packedFiles.has(runtimeTarget)
      ) {
        errors.push(
          `${file.path}: relative declaration import ${specifier} has no packed target`
        );
      }
    }
  }

  if (errors.length <= 12) return errors;

  return [
    ...errors.slice(0, 12),
    `${errors.length - 12} more invalid relative declaration imports`,
  ];
}

export function auditEdgeSafeExports({ edgeSafeSubpaths, files, packageJson }) {
  const resolvedSubpaths = new Set(
    edgeSafeSubpaths ??
      Object.entries(entrypointDags[packageJson.name]?.entrypoints ?? {})
        .filter(
          ([, entrypoint]) =>
            entrypoint.public !== false && entrypoint.edgeSafe === true
        )
        .map(([name]) => (name === 'root' ? '.' : `./${name}`))
  );

  if (resolvedSubpaths.size === 0) return [];

  const filesByPath = new Map(
    files.map((file) => [normalizePackedPath(file), file])
  );
  const errors = [];

  for (const packageExport of getPublicExports(packageJson)) {
    if (!resolvedSubpaths.has(packageExport.subpath)) continue;
    if (!packageExport.importTarget) continue;

    const entryPath = packageExport.importTarget.replace(
      leadingDotSlashPattern,
      ''
    );
    const queue = [entryPath];
    const visited = new Set();

    while (queue.length > 0) {
      const currentPath = queue.shift();
      if (visited.has(currentPath)) continue;
      visited.add(currentPath);

      const file = filesByPath.get(currentPath);
      if (!file) continue;

      const specifiers =
        file.runtimeSpecifiers ?? collectImportSpecifiers(file.source ?? '');

      for (const specifier of specifiers) {
        if (specifier.startsWith('.')) {
          const base = posixPath.normalize(
            posixPath.join(posixPath.dirname(currentPath), specifier)
          );
          const candidate = [base, `${base}.js`, `${base}/index.js`].find(
            (target) => filesByPath.has(target)
          );

          if (!candidate) {
            errors.push(
              `${packageExport.specifier} (${currentPath}): unresolved relative import "${specifier}" in edgeSafe closure`
            );
            continue;
          }

          if (!visited.has(candidate)) queue.push(candidate);
          continue;
        }

        let effectiveSpecifier = specifier;

        if (specifier.startsWith('#')) {
          const resolved = resolvePackageSubpathImport(packageJson, specifier);
          const rawTarget = resolved
            ? readConditionalTarget(resolved.value, [
                'workerd',
                'worker',
                'import',
                'default',
              ])
            : null;
          const concreteTarget =
            rawTarget && resolved.substitution !== null
              ? rawTarget.replaceAll('*', resolved.substitution)
              : rawTarget;

          if (!concreteTarget) {
            errors.push(
              `${packageExport.specifier} (${currentPath}): unresolved subpath import "${specifier}" in edgeSafe closure`
            );
            continue;
          }

          if (concreteTarget.startsWith('.')) {
            const normalized = normalizePackedPath(concreteTarget);

            if (!filesByPath.has(normalized)) {
              errors.push(
                `${packageExport.specifier} (${currentPath}): unresolved subpath import "${specifier}" in edgeSafe closure`
              );
              continue;
            }

            if (!visited.has(normalized)) queue.push(normalized);
            continue;
          }

          effectiveSpecifier = concreteTarget;
        }

        const dependencyName = getDependencyName(effectiveSpecifier);
        const isBuiltin =
          effectiveSpecifier.startsWith('node:') ||
          builtins.has(effectiveSpecifier) ||
          builtins.has(dependencyName);
        if (!isBuiltin) {
          const resolvedExternal = resolvePublicEntrypoint(
            effectiveSpecifier,
            entrypointDags
          );
          const targetEntrypoint = resolvedExternal
            ? entrypointDags[resolvedExternal.packageName]?.entrypoints[
                resolvedExternal.entrypointName
              ]
            : undefined;
          if (
            resolvedExternal &&
            resolvedExternal.packageName !== packageJson.name &&
            targetEntrypoint?.edgeSafe === true
          ) {
            continue;
          }
        }
        const kind = isBuiltin ? 'Node builtin' : 'external dependency';

        errors.push(
          `${packageExport.specifier} (${currentPath}): edgeSafe entrypoint forbids ${kind} import "${effectiveSpecifier}"`
        );
      }
    }
  }

  return errors;
}
