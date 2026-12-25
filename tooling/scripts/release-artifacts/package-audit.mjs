import { readFileSync } from 'node:fs';
import { dirname, join, posix as posixPath, relative, sep } from 'node:path';

import {
  entrypointDags,
  resolvePublicEntrypoint,
} from '../../entrypoints/entrypoint-dag.mjs';
import { PLATE_SKILL_DIR, PLATE_SKILL_PATH } from '../build-package-docs.mjs';
import { auditPackedDocs, auditPackedReadme } from './readme-docs-audit.mjs';
import {
  builtins,
  collectSubpathImportRuntimeTargets,
  compareStrings,
  getDependencyName,
  getPublicExports,
  getTypesTargetPackage,
  isExternalSpecifier,
  javascriptExtensionPattern,
  leadingDotSlashPattern,
  normalizePackedPath,
  readConditionalTarget,
  readPublicTypesTarget,
  resolvePackageSubpathImport,
  walkFiles,
} from './release-utils.mjs';
import {
  collectDeclarationImportSpecifiers,
  collectImportSpecifiers,
  collectPackedRuntimeImports,
  readFileImportSpecifiers,
} from './specifiers.mjs';

function auditPackedTarget({ errors, label, packedFiles, target }) {
  if (!target.startsWith('./') || target.includes('..')) {
    errors.push(`${label}: target must stay inside the package`);
    return;
  }

  const packedPath = normalizePackedPath(target);

  if (!packedFiles.has(packedPath)) {
    errors.push(`${label}: missing packed file ${packedPath}`);
  }
}

function auditDeclarationImports(files, declarationImportsByFile) {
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

export function auditPackedPackage({
  allowedPlateRuntime,
  docs,
  edgeSafeSubpaths,
  files,
  packageJson,
  readme,
  skills = [],
}) {
  const errors = [];
  const packedFiles = new Set(files.map(normalizePackedPath));
  const publicExports = getPublicExports(packageJson);

  if (packageJson.type !== 'module') {
    errors.push('package must declare type=module');
  }

  if (packageJson.sideEffects !== false) {
    errors.push('package sideEffects must be false');
  }

  if (publicExports.length === 0) {
    errors.push('package must declare explicit exports');
  }

  for (const packageExport of publicExports) {
    if (packageExport.subpath.includes('*')) {
      errors.push(
        `${packageExport.subpath}: wildcard exports cannot be exhaustively consumed`
      );
      continue;
    }

    const isMetadata = packageExport.subpath === './package.json';

    if (!packageExport.importTarget) {
      errors.push(`${packageExport.subpath}: missing import/default target`);
    } else {
      auditPackedTarget({
        errors,
        label: `${packageExport.subpath} import`,
        packedFiles,
        target: packageExport.importTarget,
      });
    }

    if (!isMetadata && !packageExport.typesTarget) {
      errors.push(`${packageExport.subpath}: missing types target`);
    } else if (packageExport.typesTarget) {
      auditPackedTarget({
        errors,
        label: `${packageExport.subpath} types`,
        packedFiles,
        target: packageExport.typesTarget,
      });
    }
  }

  const rootExport = publicExports.find(({ subpath }) => subpath === '.');

  if (rootExport) {
    for (const field of ['main', 'module']) {
      if (packageJson[field] !== rootExport.importTarget) {
        errors.push(`${field} must match the root import target`);
      }
    }

    if (packageJson.types !== rootExport.typesTarget) {
      errors.push('types must match the root types target');
    }
  }

  const runtimeDeclarations = new Set([
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.optionalDependencies ?? {}),
    ...Object.keys(packageJson.peerDependencies ?? {}),
  ]);
  const allowedPlatePackages = new Set(allowedPlateRuntime);
  const usedDependencies = new Set();

  const auditExternalRuntimeImport = (specifier) => {
    const dependencyName = getDependencyName(specifier);

    if (builtins.has(specifier) || builtins.has(dependencyName)) return;

    usedDependencies.add(dependencyName);

    if (!runtimeDeclarations.has(dependencyName)) {
      errors.push(
        `${specifier}: built runtime import is absent from dependencies/peerDependencies`
      );
    }

    if (
      (dependencyName === 'plitejs' ||
        dependencyName === 'platejs' ||
        dependencyName.startsWith('@platejs/')) &&
      dependencyName !== packageJson.name &&
      !allowedPlatePackages.has(dependencyName)
    ) {
      errors.push(
        `${specifier}: violates the ${packageJson.name} package direction`
      );
    }
  };

  const auditSubpathRuntimeTarget = (label, target) => {
    if (target.startsWith('.') || target.startsWith('/')) {
      auditPackedTarget({
        errors,
        label,
        packedFiles,
        target,
      });
    } else if (!target.includes(':') && !target.startsWith('#')) {
      auditExternalRuntimeImport(target);
    }
  };

  if (
    packageJson.imports &&
    typeof packageJson.imports === 'object' &&
    !Array.isArray(packageJson.imports)
  ) {
    for (const [subpath, value] of Object.entries(packageJson.imports)) {
      if (!subpath.startsWith('#')) {
        errors.push(`${subpath}: package imports key must start with "#"`);
        continue;
      }

      if (subpath.includes('*')) continue;

      const targets = collectSubpathImportRuntimeTargets(value);

      if (targets.length === 0) {
        errors.push(`${subpath}: missing runtime import target`);
        continue;
      }

      for (const target of targets) {
        auditSubpathRuntimeTarget(`${subpath} import`, target);
      }
    }
  }

  for (const specifier of collectPackedRuntimeImports(
    files,
    isExternalSpecifier
  )) {
    auditExternalRuntimeImport(specifier);
  }

  for (const specifier of collectPackedRuntimeImports(files, (s) =>
    s.startsWith('#')
  )) {
    const resolved = resolvePackageSubpathImport(packageJson, specifier);

    if (!resolved) {
      errors.push(
        `${specifier}: built runtime subpath import is absent from package.json imports`
      );
      continue;
    }

    const targets = collectSubpathImportRuntimeTargets(
      resolved.value,
      resolved.substitution
    );

    if (targets.length === 0) {
      errors.push(
        `${specifier}: built runtime subpath import resolves to no runtime target`
      );
      continue;
    }

    if (resolved.substitution !== null) {
      for (const target of targets) {
        auditSubpathRuntimeTarget(`${specifier} import`, target);
      }
    }
  }

  const declarationImportsByFile = files
    .filter((file) => file.path.endsWith('.d.ts'))
    .map((file) => ({
      file,
      specifiers:
        file.declarationSpecifiers ??
        collectDeclarationImportSpecifiers(file.source),
    }));

  for (const { file, specifiers } of declarationImportsByFile) {
    for (const specifier of specifiers) {
      if (specifier.startsWith('#')) {
        const resolved = resolvePackageSubpathImport(packageJson, specifier);

        if (!resolved) {
          errors.push(
            `${file.path}: declaration subpath import ${specifier} is absent from package.json imports`
          );
          continue;
        }

        const rawTypesTarget = readPublicTypesTarget(resolved.value);
        const typesTarget =
          rawTypesTarget && resolved.substitution !== null
            ? rawTypesTarget.replaceAll('*', resolved.substitution)
            : rawTypesTarget;

        if (!typesTarget) {
          errors.push(
            `${file.path}: declaration subpath import ${specifier} resolves to no types target`
          );
          continue;
        }

        if (typesTarget.startsWith('.') || typesTarget.startsWith('/')) {
          auditPackedTarget({
            errors,
            label: `${file.path} ${specifier} types`,
            packedFiles,
            target: typesTarget,
          });
        } else if (!typesTarget.includes(':') && !typesTarget.startsWith('#')) {
          const dependencyName = getDependencyName(typesTarget);
          if (!builtins.has(typesTarget) && !builtins.has(dependencyName)) {
            usedDependencies.add(dependencyName);
          }
        }
        continue;
      }

      if (!isExternalSpecifier(specifier)) continue;

      const dependencyName = getDependencyName(specifier);
      if (builtins.has(specifier) || builtins.has(dependencyName)) continue;
      usedDependencies.add(dependencyName);
    }
  }

  for (const dependencyName of Object.keys(packageJson.dependencies ?? {}).sort(
    compareStrings
  )) {
    const typesTarget = getTypesTargetPackage(dependencyName);
    const isUsed =
      usedDependencies.has(dependencyName) ||
      (typesTarget !== null && usedDependencies.has(typesTarget));

    if (!isUsed) {
      errors.push(
        `${dependencyName}: declared in dependencies but unused by packed runtime and declaration imports`
      );
    }
  }

  errors.push(...auditDeclarationImports(files, declarationImportsByFile));
  errors.push(
    ...auditEdgeSafeExports({ edgeSafeSubpaths, files, packageJson })
  );

  if (docs) errors.push(...auditPackedDocs({ docs, files, packageJson }));

  if (readme) {
    errors.push(
      ...auditPackedReadme({
        files,
        packageJson,
        ...(typeof readme === 'object' ? readme : {}),
      })
    );
  }

  for (const skillPath of skills) {
    if (!packedFiles.has(skillPath)) {
      errors.push(
        `${skillPath} is missing, so the release would ship without its bundled skill`
      );
    }
  }

  if (skills.includes(PLATE_SKILL_PATH) && packedFiles.has(PLATE_SKILL_PATH)) {
    const skillEntry = files.find((file) => file.path === PLATE_SKILL_PATH);
    const refMatches = (skillEntry?.source ?? '').matchAll(
      /\]\((references\/[^)#\s]+)\)/g
    );

    for (const match of refMatches) {
      const refPath = `${PLATE_SKILL_DIR}/${match[1]}`;
      if (!packedFiles.has(refPath)) {
        errors.push(
          `${refPath} is linked by ${PLATE_SKILL_PATH} but missing from the packed release`
        );
      }
    }
  }

  return errors;
}

export function auditInstalledPackage({
  files: prewalkedFiles,
  packageContract,
  packageDirectory,
  packageJson,
  specifierCache,
}) {
  const files = (prewalkedFiles ?? walkFiles(packageDirectory)).map(
    (absolutePath) => {
      const isJs = absolutePath.endsWith('.js');
      const isDts = absolutePath.endsWith('.d.ts');
      const isDocText =
        absolutePath.endsWith('.txt') || absolutePath.endsWith('.md');
      const cachedRuntime = isJs
        ? specifierCache?.get(`runtime:${absolutePath}`)
        : undefined;
      const cachedTypes = isDts
        ? specifierCache?.get(`types:${absolutePath}`)
        : undefined;
      const needsEagerRead =
        isDocText ||
        (isJs && cachedRuntime === undefined) ||
        (isDts && cachedTypes === undefined);
      const source = needsEagerRead
        ? readFileSync(absolutePath, 'utf-8')
        : isJs || isDts
          ? undefined
          : '';
      const runtimeSpecifiers = isJs
        ? (cachedRuntime ??
          readFileImportSpecifiers(
            absolutePath,
            'runtime',
            specifierCache,
            source
          ))
        : undefined;
      const declarationSpecifiers = isDts
        ? (cachedTypes ??
          readFileImportSpecifiers(
            absolutePath,
            'types',
            specifierCache,
            source
          ))
        : undefined;

      return {
        absolutePath,
        declarationSpecifiers,
        path: relative(packageDirectory, absolutePath).split(sep).join('/'),
        runtimeSpecifiers,
        source,
      };
    }
  );

  return auditPackedPackage({
    allowedPlateRuntime: packageContract.allowedPlateRuntime,
    docs: packageContract.docs,
    files,
    packageJson,
    readme: packageContract.readme,
    skills: packageContract.skills,
  });
}
