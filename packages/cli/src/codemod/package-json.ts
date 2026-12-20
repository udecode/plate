import {
  existsSync,
  readdirSync,
  readFileSync,
  type Stats,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';

import { V54_KEPT_SCOPED_PACKAGES } from './transforms/v53-to-v54-classification';
import type { CodemodDiagnostic, CodemodPackageJsonPolicy } from './types';

const SOURCE_EXTENSIONS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
]);

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.source',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

const PLITE_RESIDUAL_PATTERN =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\s*\(\s*|jest\.mock\s*\(\s*|mock\.module\s*\(\s*)['"]plitejs(?:\/[^'"]*)?['"]/;

const LEGACY_PLATE_PACKAGE_PATTERN =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\s*\(\s*|jest\.mock\s*\(\s*|mock\.module\s*\(\s*)['"](@platejs\/[a-z0-9-]+)(?:\/[^'"]*)?['"]/g;

const PLATEJS_IMPORT_PATTERN =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\s*\(\s*|jest\.mock\s*\(\s*|mock\.module\s*\(\s*)['"]platejs(?:\/[^'"]*)?['"]/;

const isLegacyUdecodePlatePackage = (name: string): boolean =>
  name === '@udecode/plate' || name.startsWith('@udecode/plate-');

const DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const;

type PackageJsonDoc = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
};

export type PackageJsonSwapResult = Readonly<{
  addedPlatejs: boolean;
  legacyUdecodePackages?: readonly string[];
  packageJsonPath: string | null;
  removedPackages?: readonly string[];
  removedPlitejs: boolean;
  residualFiles: readonly string[];
  updated: boolean;
}>;

let cachedCliVersion: string | undefined;

export const readCliVersion = (): string => {
  if (cachedCliVersion !== undefined) return cachedCliVersion;
  const req = createRequire(import.meta.url);

  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = req(rel) as { name?: string; version?: string };
      if (pkg.name === '@platejs/cli' && typeof pkg.version === 'string') {
        cachedCliVersion = pkg.version;
        return cachedCliVersion;
      }
    } catch {
      // Bundled dist/bin.js resolves ../package.json; source tests resolve ../../package.json.
    }
  }

  cachedCliVersion = '0.0.0';
  return cachedCliVersion;
};

export const collectSourceFiles = (
  entryPath: string,
  entryStats?: Stats
): string[] => {
  const stats = entryStats ?? statSync(entryPath);
  if (stats.isFile()) {
    return SOURCE_EXTENSIONS.has(extname(entryPath).toLowerCase())
      ? [entryPath]
      : [];
  }
  if (!stats.isDirectory()) return [];

  const results: string[] = [];
  const stack = [entryPath];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        stack.push(join(current, entry.name));
      } else if (
        entry.isFile() &&
        SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())
      ) {
        results.push(join(current, entry.name));
      }
    }
  }

  return results.sort();
};

export const findNearestPackageJson = (
  startPath: string,
  startStats?: Stats
): string | null => {
  const stats = startStats ?? statSync(startPath);
  let current = stats.isDirectory() ? startPath : dirname(startPath);

  while (true) {
    const candidate = join(current, 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

const readSourceWithOverrides = (
  file: string,
  transformedContents?: ReadonlyMap<string, string>
): string => transformedContents?.get(file) ?? readFileSync(file, 'utf-8');

const scanPackageForResidualPlite = (
  packageRoot: string,
  transformedContents?: ReadonlyMap<string, string>
): string[] => {
  const residual: string[] = [];
  for (const file of collectSourceFiles(packageRoot)) {
    const content = readSourceWithOverrides(file, transformedContents);
    if (PLITE_RESIDUAL_PATTERN.test(content)) {
      residual.push(file);
    }
  }
  return residual;
};

const scanPackageForResidualLegacyPlate = (
  packageRoot: string,
  transformedContents?: ReadonlyMap<string, string>
): { packages: Set<string>; residualFiles: string[] } => {
  const packages = new Set<string>();
  const residualFiles: string[] = [];

  for (const file of collectSourceFiles(packageRoot)) {
    const content = readSourceWithOverrides(file, transformedContents);
    let fileHasLegacy = false;
    for (const match of content.matchAll(LEGACY_PLATE_PACKAGE_PATTERN)) {
      const pkg = match[1];
      if (!pkg || V54_KEPT_SCOPED_PACKAGES.has(pkg)) continue;
      packages.add(pkg);
      fileHasLegacy = true;
    }
    if (fileHasLegacy) {
      residualFiles.push(file);
    }
  }

  return { packages, residualFiles };
};

const isPreservedVersionSpec = (spec: string) =>
  spec.startsWith('workspace:') ||
  spec.startsWith('catalog:') ||
  spec.startsWith('npm:') ||
  spec.startsWith('file:') ||
  spec.startsWith('link:');

const isPreV54VersionSpec = (spec: string) => {
  if (isPreservedVersionSpec(spec)) return false;
  const match = /(\d+)/.exec(spec);
  return match ? Number(match[1]) < 54 : false;
};

const sortPackageDeps = (pkg: PackageJsonDoc) => {
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps) continue;
    const sorted: Record<string, string> = {};
    for (const key of Object.keys(deps).sort()) {
      const val = deps[key];
      if (val !== undefined) sorted[key] = val;
    }
    pkg[section] = sorted;
  }
};

const collectLegacyUdecodeDependencies = (pkg: PackageJsonDoc): string[] => {
  const found = new Set<string>();
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps) continue;
    for (const depName of Object.keys(deps)) {
      if (isLegacyUdecodePlatePackage(depName)) {
        found.add(depName);
      }
    }
  }
  return [...found].sort();
};

const findDependencyLine = (
  packageJsonPath: string,
  depName: string
): number => {
  if (!depName) return 1;
  try {
    const needle = JSON.stringify(depName);
    const lines = readFileSync(packageJsonPath, 'utf-8').split(/\r?\n/u);
    const idx = lines.findIndex((line) => line.includes(needle));
    return idx === -1 ? 1 : idx + 1;
  } catch {
    return 1;
  }
};

export const buildLegacyUdecodePackageJsonDiagnostic = (
  packageJsonPath: string,
  packages: readonly string[]
): CodemodDiagnostic => ({
  code: 'v53-legacy-udecode-package-json',
  column: 1,
  file: packageJsonPath,
  hint: 'Pre-v49 `@udecode/plate*` packages cannot be auto-upgraded by `v53-to-v54`. Replace them with `platejs` v54 (see https://beta.platejs.org/docs/migration-v54).',
  kind: 'manual',
  line: findDependencyLine(packageJsonPath, packages[0] ?? ''),
  message: `Legacy pre-v53 dependencies in package.json require manual migration: ${packages.join(', ')}.`,
});

const hasPlatejsReference = (
  packageRoot: string,
  transformedContents?: ReadonlyMap<string, string>
): boolean => {
  for (const file of collectSourceFiles(packageRoot)) {
    const content = readSourceWithOverrides(file, transformedContents);
    if (PLATEJS_IMPORT_PATTERN.test(content)) return true;
  }
  return false;
};

export const inspectOwningPackageJsonForV54 = (
  targetPath: string,
  targetStats?: Stats
): PackageJsonSwapResult => {
  const packageJsonPath = findNearestPackageJson(targetPath, targetStats);
  if (!packageJsonPath) {
    return {
      addedPlatejs: false,
      packageJsonPath: null,
      removedPlitejs: false,
      residualFiles: [],
      updated: false,
    };
  }

  const pkg = JSON.parse(
    readFileSync(packageJsonPath, 'utf-8')
  ) as PackageJsonDoc;
  const legacyUdecodePackages = collectLegacyUdecodeDependencies(pkg);

  return {
    addedPlatejs: false,
    ...(legacyUdecodePackages.length > 0 ? { legacyUdecodePackages } : {}),
    packageJsonPath,
    removedPlitejs: false,
    residualFiles: [],
    updated: false,
  };
};

const updateOwningPackageJsonForV54 = (
  packageJsonPath: string,
  dry: boolean,
  transformedContents?: ReadonlyMap<string, string>
): PackageJsonSwapResult => {
  const packageRoot = dirname(packageJsonPath);
  const { packages: residualPackages, residualFiles } =
    scanPackageForResidualLegacyPlate(packageRoot, transformedContents);
  const pkg = JSON.parse(
    readFileSync(packageJsonPath, 'utf-8')
  ) as PackageJsonDoc;
  const legacyUdecodePackages = collectLegacyUdecodeDependencies(pkg);

  const removedPackages: string[] = [];
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps) continue;
    for (const depName of Object.keys(deps)) {
      if (
        !depName.startsWith('@platejs/') ||
        V54_KEPT_SCOPED_PACKAGES.has(depName) ||
        residualPackages.has(depName)
      ) {
        continue;
      }
      delete deps[depName];
      removedPackages.push(depName);
    }
  }

  const existingPlatejsSection = DEP_SECTIONS.find(
    (section) => typeof pkg[section]?.platejs === 'string'
  );
  const existingPlatejsSpec = existingPlatejsSection
    ? pkg[existingPlatejsSection]?.platejs
    : undefined;
  const shouldEnsurePlatejs =
    removedPackages.length > 0 ||
    hasPlatejsReference(packageRoot, transformedContents);

  let addedPlatejs = false;
  if (!existingPlatejsSection && shouldEnsurePlatejs) {
    pkg.dependencies = {
      ...pkg.dependencies,
      platejs: `^${readCliVersion()}`,
    };
    addedPlatejs = true;
  } else if (
    existingPlatejsSection &&
    existingPlatejsSpec &&
    isPreV54VersionSpec(existingPlatejsSpec) &&
    residualPackages.size === 0 &&
    legacyUdecodePackages.length === 0 &&
    shouldEnsurePlatejs
  ) {
    pkg[existingPlatejsSection] = {
      ...pkg[existingPlatejsSection],
      platejs: `^${readCliVersion()}`,
    };
    addedPlatejs = true;
  }

  const updated = addedPlatejs || removedPackages.length > 0;
  if (updated && !dry) {
    sortPackageDeps(pkg);
    writeFileSync(
      packageJsonPath,
      `${JSON.stringify(pkg, null, 2)}\n`,
      'utf-8'
    );
  }

  return {
    addedPlatejs,
    ...(legacyUdecodePackages.length > 0 ? { legacyUdecodePackages } : {}),
    packageJsonPath,
    removedPackages: removedPackages.sort(),
    removedPlitejs: false,
    residualFiles,
    updated,
  };
};

export const updateOwningPackageJson = (
  targetPath: string,
  dry: boolean,
  policy: CodemodPackageJsonPolicy = 'plite-to-plate',
  options?: Readonly<{
    targetStats?: Stats;
    transformedContents?: ReadonlyMap<string, string>;
  }>
): PackageJsonSwapResult => {
  const packageJsonPath = findNearestPackageJson(
    targetPath,
    options?.targetStats
  );
  if (!packageJsonPath) {
    return {
      addedPlatejs: false,
      packageJsonPath: null,
      removedPlitejs: false,
      residualFiles: [],
      updated: false,
    };
  }

  if (policy === 'v53-to-v54') {
    return updateOwningPackageJsonForV54(
      packageJsonPath,
      dry,
      options?.transformedContents
    );
  }

  const packageRoot = dirname(packageJsonPath);
  const residualFiles = scanPackageForResidualPlite(
    packageRoot,
    options?.transformedContents
  );
  const pkg = JSON.parse(
    readFileSync(packageJsonPath, 'utf-8')
  ) as PackageJsonDoc;

  const hasExistingPlatejs = DEP_SECTIONS.some(
    (section) => typeof pkg[section]?.platejs === 'string'
  );
  const plitejsSection = DEP_SECTIONS.find(
    (section) => typeof pkg[section]?.plitejs === 'string'
  );
  const plitejsSpec = plitejsSection ? pkg[plitejsSection]?.plitejs : undefined;

  let addedPlatejs = false;
  let removedPlitejs = false;

  if (!hasExistingPlatejs) {
    const nextSpec =
      plitejsSpec &&
      (plitejsSpec.startsWith('workspace:') ||
        plitejsSpec.startsWith('catalog:'))
        ? plitejsSpec
        : `^${readCliVersion()}`;
    const targetSection = plitejsSection ?? 'dependencies';
    pkg[targetSection] = {
      ...pkg[targetSection],
      platejs: nextSpec,
    };
    addedPlatejs = true;
  }

  if (residualFiles.length === 0) {
    for (const section of DEP_SECTIONS) {
      const deps = pkg[section];
      if (deps && Object.hasOwn(deps, 'plitejs')) {
        delete deps.plitejs;
        removedPlitejs = true;
      }
    }
  }

  const updated = addedPlatejs || removedPlitejs;
  if (updated && !dry) {
    sortPackageDeps(pkg);
    writeFileSync(
      packageJsonPath,
      `${JSON.stringify(pkg, null, 2)}\n`,
      'utf-8'
    );
  }

  return {
    addedPlatejs,
    packageJsonPath,
    removedPlitejs,
    residualFiles,
    updated,
  };
};
