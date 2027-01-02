import { builtinModules } from 'node:module';
import { resolve, sep } from 'node:path';

export {
  cloneDirectory,
  cloneDirectoryAsync,
  ensureDirectory,
  isFile,
  normalizeBundle,
  readJson,
  removeDirectoryAsync,
  removeDirectoryDetached,
  walkFiles,
  writeJson,
} from './release-utils-fs.mjs';
export {
  captureProof,
  nodeBinary,
  repoRoot,
  resolveReleaseArtifactConcurrency,
  runCommandAsync,
  runWithConcurrency,
  spawnAsync,
  temporaryRoot,
  truncateOutput,
  typescript5Compiler,
  typescriptCompiler,
} from './release-utils-process.mjs';

export const identifierPattern = /^[A-Za-z_$][\w$]*$/;
export const javascriptExtensionPattern = /\.(?:c|m)?js$/;
export const leadingDotSlashPattern = /^\.\//;
export const exportAliasPattern = /\s+as\s+/;
export const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

export const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

export const isExternalSpecifier = (specifier) =>
  !specifier.startsWith('.') &&
  !specifier.startsWith('/') &&
  !specifier.startsWith('#') &&
  !specifier.includes(':');

export function getDependencyName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

export function getTypesTargetPackage(dependencyName) {
  if (!dependencyName.startsWith('@types/')) return null;
  const target = dependencyName.slice('@types/'.length);
  return target.includes('__') ? `@${target.replace('__', '/')}` : target;
}

export function normalizePackedPath(value) {
  const filePath = typeof value === 'string' ? value : value.path;
  return filePath.replace(leadingDotSlashPattern, '').split(sep).join('/');
}

export function resolvePackageTarget(packageDirectory, target) {
  const absolutePath = resolve(packageDirectory, target);
  if (!absolutePath.startsWith(`${packageDirectory}${sep}`)) {
    throw new Error(`${target}: package export escapes its package`);
  }
  return absolutePath;
}

export function readConditionalTarget(value, conditions) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;

  for (const condition of conditions) {
    const target = readConditionalTarget(value[condition], conditions);
    if (target) return target;
  }

  return null;
}

export function readPublicTypesTarget(value) {
  if (typeof value === 'string') {
    if (javascriptExtensionPattern.test(value)) {
      return value.replace(javascriptExtensionPattern, '.d.ts');
    }
    return value.endsWith('.json') ? value : null;
  }

  return readConditionalTarget(value, ['types']);
}

export function getPublicExports(packageJson) {
  const packageExports = packageJson.exports;
  if (!packageExports || typeof packageExports !== 'object') return [];

  return Object.entries(packageExports).map(([subpath, value]) => ({
    importTarget: readConditionalTarget(value, ['import', 'default']),
    specifier:
      subpath === '.'
        ? packageJson.name
        : `${packageJson.name}/${subpath.replace(leadingDotSlashPattern, '')}`,
    subpath,
    typesTarget: readPublicTypesTarget(value),
  }));
}

export function getOptionalPeerNames(packageJson) {
  return new Set(
    Object.entries(packageJson.peerDependenciesMeta ?? {})
      .filter(([, metadata]) => metadata?.optional === true)
      .map(([name]) => name)
  );
}

export function resolvePackageSubpathImport(packageJson, specifier) {
  const packageImports = packageJson?.imports;

  if (
    !packageImports ||
    typeof packageImports !== 'object' ||
    Array.isArray(packageImports) ||
    !specifier.startsWith('#')
  ) {
    return null;
  }

  if (Object.hasOwn(packageImports, specifier)) {
    return {
      key: specifier,
      substitution: null,
      value: packageImports[specifier],
    };
  }

  let bestMatch = null;

  for (const [key, value] of Object.entries(packageImports)) {
    if (!key.startsWith('#')) continue;
    const wildcardIndex = key.indexOf('*');
    if (wildcardIndex === -1 || key.includes('*', wildcardIndex + 1)) {
      continue;
    }

    const prefix = key.slice(0, wildcardIndex);
    const suffix = key.slice(wildcardIndex + 1);

    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length &&
      (!bestMatch ||
        prefix.length > bestMatch.prefixLength ||
        (prefix.length === bestMatch.prefixLength &&
          suffix.length > bestMatch.suffixLength))
    ) {
      bestMatch = {
        key,
        prefixLength: prefix.length,
        substitution: specifier.slice(
          prefix.length,
          specifier.length - suffix.length
        ),
        suffixLength: suffix.length,
        value,
      };
    }
  }

  return bestMatch
    ? {
        key: bestMatch.key,
        substitution: bestMatch.substitution,
        value: bestMatch.value,
      }
    : null;
}

export function collectSubpathImportRuntimeTargets(value, substitution = null) {
  const targets = new Set();
  const visit = (current) => {
    if (typeof current === 'string') {
      targets.add(
        substitution === null ? current : current.replaceAll('*', substitution)
      );
      return;
    }

    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }

    if (!current || typeof current !== 'object') return;

    for (const [condition, nested] of Object.entries(current)) {
      if (condition === 'types') continue;
      visit(nested);
    }
  };

  visit(value);

  return [...targets].sort(compareStrings);
}
