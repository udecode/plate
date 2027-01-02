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

import {
  buildLegacyUdecodePackageJsonDiagnostic,
  buildSlateOverridesPackageJsonDiagnostic,
  buildUnbumpedPlatejsPackageJsonDiagnostic,
  collectKeptPlatePackages,
  collectLegacyUdecodeDependencies,
  collectSlateOverrides,
  DEP_SECTIONS,
  type PackageJsonDoc,
} from './package-json-diagnostics';
import { V54_KEPT_SCOPED_PACKAGES } from './transforms/v53-to-v54-classification';
import type { CodemodPackageJsonPolicy } from './types';

export {
  buildLegacyUdecodePackageJsonDiagnostic,
  buildSlateOverridesPackageJsonDiagnostic,
  buildUnbumpedPlatejsPackageJsonDiagnostic,
};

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

const LEGACY_PLATE_PACKAGE_PATTERN =
  /(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*|vi\.mock\s*\(\s*|jest\.mock\s*\(\s*|mock\.module\s*\(\s*)['"](@platejs\/[a-z0-9-]+)(\/[^'"]*)?['"]/g;

const PLATEJS_IMPORT_PATTERN =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\s*\(\s*|jest\.mock\s*\(\s*|mock\.module\s*\(\s*)['"]platejs(?:\/[^'"]*)?['"]/;

export type PackageJsonSwapResult = Readonly<{
  addedCli?: boolean;
  addedPlatejs: boolean;
  bumpedPackages?: readonly string[];
  keptPackages?: readonly string[];
  legacyUdecodePackages?: readonly string[];
  packageJsonPath: string | null;
  removedPackages?: readonly string[];
  residualFiles: readonly string[];
  slateOverrides?: readonly string[];
  unbumpedPlatejsReasons?: readonly string[];
  unbumpedPlatejsVersion?: string;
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

const scanPackageForResidualLegacyPlate = (
  packageRoot: string,
  transformedContents?: ReadonlyMap<string, string>
): {
  packages: Set<string>;
  residualFiles: string[];
  usesCompiler: boolean;
} => {
  const packages = new Set<string>();
  const residualFiles: string[] = [];
  let usesCompiler = false;

  for (const file of collectSourceFiles(packageRoot)) {
    const content = readSourceWithOverrides(file, transformedContents);
    let fileHasLegacy = false;
    for (const match of content.matchAll(LEGACY_PLATE_PACKAGE_PATTERN)) {
      const pkg = match[1];
      if (pkg === '@platejs/cli' && match[2] === '/compiler') {
        usesCompiler = true;
      }
      if (!pkg || V54_KEPT_SCOPED_PACKAGES.has(pkg)) continue;
      packages.add(pkg);
      fileHasLegacy = true;
    }
    if (fileHasLegacy) {
      residualFiles.push(file);
    }
  }

  return { packages, residualFiles, usesCompiler };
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

const hasPreV54PlaywrightDep = (pkg: PackageJsonDoc): boolean =>
  DEP_SECTIONS.some((section) => {
    const current = pkg[section]?.['@platejs/playwright'];
    return typeof current === 'string' && isPreV54VersionSpec(current);
  });

const bumpPreV54PlaywrightDeps = (
  pkg: PackageJsonDoc,
  targetSpec: string
): boolean => {
  let bumped = false;
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps) continue;
    const current = deps['@platejs/playwright'];
    if (typeof current === 'string' && isPreV54VersionSpec(current)) {
      deps['@platejs/playwright'] = targetSpec;
      bumped = true;
    }
  }
  return bumped;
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
  targetStats?: Stats,
  dry = true,
  hasPendingPackageChanges?: (packageRoot: string) => boolean
): PackageJsonSwapResult => {
  const packageJsonPath = findNearestPackageJson(targetPath, targetStats);
  if (!packageJsonPath) {
    return {
      addedPlatejs: false,
      packageJsonPath: null,
      residualFiles: [],
      updated: false,
    };
  }

  const packageRoot = dirname(packageJsonPath);
  const { packages: residualPackages, residualFiles } =
    scanPackageForResidualLegacyPlate(packageRoot);
  const pkg = JSON.parse(
    readFileSync(packageJsonPath, 'utf-8')
  ) as PackageJsonDoc;
  const legacyUdecodePackages = collectLegacyUdecodeDependencies(pkg);
  const slateOverrides = collectSlateOverrides(pkg);

  const existingPlatejsSection = DEP_SECTIONS.find(
    (section) => typeof pkg[section]?.platejs === 'string'
  );
  const existingPlatejsSpec = existingPlatejsSection
    ? pkg[existingPlatejsSection]?.platejs
    : undefined;

  const removedPackageSet = new Set<string>();
  let addedPlatejs = false;
  let unbumpedPlatejsVersion: string | undefined;
  let unbumpedPlatejsReasons: readonly string[] | undefined;

  let bumpedPlaywright = false;
  if (
    existingPlatejsSection &&
    existingPlatejsSpec &&
    isPreV54VersionSpec(existingPlatejsSpec)
  ) {
    if (residualPackages.size === 0 && legacyUdecodePackages.length === 0) {
      if (!hasPendingPackageChanges || !hasPendingPackageChanges(packageRoot)) {
        for (const section of DEP_SECTIONS) {
          const deps = pkg[section];
          if (!deps) continue;
          for (const depName of Object.keys(deps)) {
            if (
              !depName.startsWith('@platejs/') ||
              V54_KEPT_SCOPED_PACKAGES.has(depName)
            ) {
              continue;
            }
            delete deps[depName];
            removedPackageSet.add(depName);
          }
        }
        const targetSpec = `^${readCliVersion()}`;
        pkg[existingPlatejsSection] = {
          ...pkg[existingPlatejsSection],
          platejs: targetSpec,
        };
        bumpedPlaywright = bumpPreV54PlaywrightDeps(pkg, targetSpec);
        addedPlatejs = true;
      }
    } else {
      unbumpedPlatejsVersion = existingPlatejsSpec;
      unbumpedPlatejsReasons = [
        ...new Set([...residualPackages, ...legacyUdecodePackages]),
      ].sort();
    }
  } else if (
    residualPackages.size === 0 &&
    legacyUdecodePackages.length === 0 &&
    (!hasPendingPackageChanges || !hasPendingPackageChanges(packageRoot))
  ) {
    bumpedPlaywright = bumpPreV54PlaywrightDeps(pkg, `^${readCliVersion()}`);
  }

  const removedPackages = [...removedPackageSet].sort();
  const keptPackages = collectKeptPlatePackages(pkg, removedPackageSet);
  const updated =
    addedPlatejs || bumpedPlaywright || removedPackages.length > 0;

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
    ...(bumpedPlaywright ? { bumpedPackages: ['@platejs/playwright'] } : {}),
    keptPackages,
    ...(legacyUdecodePackages.length > 0 ? { legacyUdecodePackages } : {}),
    packageJsonPath,
    removedPackages,
    residualFiles,
    ...(slateOverrides.length > 0 ? { slateOverrides } : {}),
    ...(unbumpedPlatejsVersion
      ? { unbumpedPlatejsReasons, unbumpedPlatejsVersion }
      : {}),
    updated,
  };
};

const updateOwningPackageJsonForV54 = (
  packageJsonPath: string,
  dry: boolean,
  transformedContents?: ReadonlyMap<string, string>
): PackageJsonSwapResult => {
  const packageRoot = dirname(packageJsonPath);
  const {
    packages: residualPackages,
    residualFiles,
    usesCompiler,
  } = scanPackageForResidualLegacyPlate(packageRoot, transformedContents);
  const pkg = JSON.parse(
    readFileSync(packageJsonPath, 'utf-8')
  ) as PackageJsonDoc;
  const legacyUdecodePackages = collectLegacyUdecodeDependencies(pkg);
  const slateOverrides = collectSlateOverrides(pkg);

  const removedPackageSet = new Set<string>();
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
      removedPackageSet.add(depName);
    }
  }
  const removedPackages = [...removedPackageSet].sort();
  const keptPackages = collectKeptPlatePackages(pkg, removedPackageSet);

  const existingPlatejsSection = DEP_SECTIONS.find(
    (section) => typeof pkg[section]?.platejs === 'string'
  );
  const existingPlatejsSpec = existingPlatejsSection
    ? pkg[existingPlatejsSection]?.platejs
    : undefined;
  const shouldEnsurePlatejs =
    usesCompiler ||
    removedPackages.length > 0 ||
    hasPreV54PlaywrightDep(pkg) ||
    hasPlatejsReference(packageRoot, transformedContents);

  let addedPlatejs = false;
  let bumpedPlaywright = false;
  let unbumpedPlatejsVersion: string | undefined;
  let unbumpedPlatejsReasons: readonly string[] | undefined;
  const targetSpec = `^${readCliVersion()}`;
  const addCli =
    usesCompiler &&
    !DEP_SECTIONS.some((section) => pkg[section]?.['@platejs/cli']);
  if (addCli) {
    pkg.devDependencies = {
      ...pkg.devDependencies,
      '@platejs/cli': targetSpec,
    };
  }
  if (!existingPlatejsSection && shouldEnsurePlatejs) {
    pkg.dependencies = {
      ...pkg.dependencies,
      platejs: targetSpec,
    };
    addedPlatejs = true;
  } else if (
    existingPlatejsSection &&
    existingPlatejsSpec &&
    isPreV54VersionSpec(existingPlatejsSpec) &&
    shouldEnsurePlatejs
  ) {
    if (residualPackages.size === 0 && legacyUdecodePackages.length === 0) {
      pkg[existingPlatejsSection] = {
        ...pkg[existingPlatejsSection],
        platejs: targetSpec,
      };
      addedPlatejs = true;
    } else {
      unbumpedPlatejsVersion = existingPlatejsSpec;
      unbumpedPlatejsReasons = [
        ...new Set([...residualPackages, ...legacyUdecodePackages]),
      ].sort();
    }
  }

  const platejsRemainsPreV54 =
    Boolean(existingPlatejsSpec) &&
    isPreV54VersionSpec(existingPlatejsSpec ?? '') &&
    !addedPlatejs;
  if (
    residualPackages.size === 0 &&
    legacyUdecodePackages.length === 0 &&
    !platejsRemainsPreV54
  ) {
    bumpedPlaywright = bumpPreV54PlaywrightDeps(pkg, targetSpec);
  }

  const updated =
    addCli || addedPlatejs || bumpedPlaywright || removedPackages.length > 0;
  if (updated && !dry) {
    sortPackageDeps(pkg);
    writeFileSync(
      packageJsonPath,
      `${JSON.stringify(pkg, null, 2)}\n`,
      'utf-8'
    );
  }

  return {
    ...(addCli ? { addedCli: true } : {}),
    addedPlatejs,
    ...(bumpedPlaywright ? { bumpedPackages: ['@platejs/playwright'] } : {}),
    keptPackages,
    ...(legacyUdecodePackages.length > 0 ? { legacyUdecodePackages } : {}),
    packageJsonPath,
    removedPackages,
    residualFiles,
    ...(slateOverrides.length > 0 ? { slateOverrides } : {}),
    ...(unbumpedPlatejsVersion
      ? { unbumpedPlatejsReasons, unbumpedPlatejsVersion }
      : {}),
    updated,
  };
};

export const updateOwningPackageJson = (
  targetPath: string,
  dry: boolean,
  _policy: CodemodPackageJsonPolicy = 'v53-to-v54',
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
      residualFiles: [],
      updated: false,
    };
  }

  return updateOwningPackageJsonForV54(
    packageJsonPath,
    dry,
    options?.transformedContents
  );
};
