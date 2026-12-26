import { readFileSync } from 'node:fs';

import type { CodemodDiagnostic } from './types';

export const DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const;

export type PackageJsonDoc = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, unknown>;
  peerDependencies?: Record<string, string>;
  pnpm?: {
    overrides?: Record<string, unknown>;
  };
  resolutions?: Record<string, unknown>;
  [key: string]: unknown;
};

const SLATE_OVERRIDE_PACKAGE_RE = /(?:^|[/>])(slate(?:-(?:dom|react))?)(?:@|$)/;

export const isLegacyUdecodePlatePackage = (name: string): boolean =>
  name === '@udecode/plate' || name.startsWith('@udecode/plate-');

export const collectLegacyUdecodeDependencies = (
  pkg: PackageJsonDoc
): string[] => {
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

export const collectKeptPlatePackages = (
  pkg: PackageJsonDoc,
  removedPackages: ReadonlySet<string>
): string[] => {
  const kept = new Set<string>();
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps) continue;
    for (const depName of Object.keys(deps)) {
      if (removedPackages.has(depName)) continue;
      if (
        depName.startsWith('@platejs/') ||
        isLegacyUdecodePlatePackage(depName)
      ) {
        kept.add(depName);
      }
    }
  }
  return [...kept].sort();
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

const collectSlateOverridesFromRecord = (
  record: unknown,
  found: Set<string>
) => {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return;
  for (const [key, value] of Object.entries(record)) {
    const match = SLATE_OVERRIDE_PACKAGE_RE.exec(key.trim());
    if (match?.[1]) {
      found.add(match[1]);
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      collectSlateOverridesFromRecord(value, found);
    }
  }
};

export const collectSlateOverrides = (pkg: PackageJsonDoc): string[] => {
  const found = new Set<string>();
  collectSlateOverridesFromRecord(pkg.overrides, found);
  collectSlateOverridesFromRecord(pkg.pnpm?.overrides, found);
  collectSlateOverridesFromRecord(pkg.resolutions, found);
  return [...found].sort();
};

const findOverrideLine = (
  packageJsonPath: string,
  overrides: readonly string[]
): number => {
  try {
    const lines = readFileSync(packageJsonPath, 'utf-8').split(/\r?\n/u);
    const sectionIdx = lines.findIndex(
      (line) => line.includes('"overrides"') || line.includes('"resolutions"')
    );
    const searchStart = sectionIdx === -1 ? 0 : sectionIdx;
    for (let i = searchStart; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      if (overrides.some((name) => line.includes(name))) {
        return i + 1;
      }
    }
    return sectionIdx === -1 ? 1 : sectionIdx + 1;
  } catch {
    return 1;
  }
};

export const buildSlateOverridesPackageJsonDiagnostic = (
  packageJsonPath: string,
  overrides: readonly string[]
): CodemodDiagnostic => ({
  code: 'slate-overrides-present',
  column: 1,
  file: packageJsonPath,
  hint: 'Plate v54 does not depend on Slate. Remove stale `slate`, `slate-dom`, and `slate-react` pins from `overrides`, `pnpm.overrides`, or `resolutions` in package.json.',
  kind: 'warning',
  line: findOverrideLine(packageJsonPath, overrides),
  message: `Stale Slate overrides found in package.json: ${overrides.join(', ')}.`,
});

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

export const buildUnbumpedPlatejsPackageJsonDiagnostic = (
  packageJsonPath: string,
  currentVersion: string,
  residualPackages: readonly string[]
): CodemodDiagnostic => ({
  code: 'platejs-version-unbumped',
  column: 1,
  file: packageJsonPath,
  hint: 'Upgrade `platejs` once residual legacy files clear, or run `npm install platejs@beta` (or `platejs` on stable) now so v54 exports and docs are installed.',
  kind: 'warning',
  line: findDependencyLine(packageJsonPath, 'platejs'),
  message: `Kept "platejs" at "${currentVersion}" in package.json because residual legacy packages remain (${residualPackages.join(', ')}).`,
});
