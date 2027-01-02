#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  entrypointDags,
  resolvePublicEntrypoint,
} from '../entrypoints/entrypoint-dag.mjs';
import {
  extractChangesetDeclarations,
  readChangesetFiles,
  readShippedChangesetIds,
  validateChangesetPackageDeclarations,
  validateUnreleasedChangesetContracts,
} from './check-changeset-contracts.mjs';
import {
  parsePnpmLockfileImporters,
  parseWorkspacePackagePatterns,
  readAllWorkspaceManifests,
  validatePnpmLockfileImporters,
} from './check-pnpm-lockfile-importers.mjs';

export {
  parsePnpmLockfileImporters,
  parseWorkspacePackagePatterns,
  validateChangesetPackageDeclarations,
  validatePnpmLockfileImporters,
  validateUnreleasedChangesetContracts,
};

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = path.dirname(scriptPath);
const repoRoot = path.resolve(scriptDir, '..', '..');
const workspacePackageDir = path.join(repoRoot, 'packages');
const lockfilePath = path.join(repoRoot, 'pnpm-lock.yaml');

const readWorkspacePackageManifests = async (
  packageDir = workspacePackageDir
) => {
  const workspacePackages = [];
  const entries = await readdir(packageDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const packageJsonPath = path.join(packageDir, entry.name, 'package.json');

    try {
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf-8'));

      workspacePackages.push({ packageJson, packageJsonPath });
    } catch {
      // Ignore workspace entries without a readable package manifest.
    }
  }

  return workspacePackages;
};

export const validateWorkspacePackageManifests = (
  workspacePackages,
  root = repoRoot
) => {
  const offenders = [];
  const workspacePackageNames = new Set(
    workspacePackages.map(({ packageJson }) => packageJson.name)
  );

  for (const { packageJson, packageJsonPath } of workspacePackages) {
    const packageLabel = `${packageJson.name} (${path.relative(
      root,
      packageJsonPath
    )})`;
    const plateDependency = packageJson.dependencies?.platejs;
    const plateDev = packageJson.devDependencies?.platejs;
    const platePeer = packageJson.peerDependencies?.platejs;
    const isPublicPlatePackage =
      packageJson.name?.startsWith('@platejs/') && !packageJson.private;

    if (packageJson.name !== 'platejs' && plateDependency) {
      offenders.push(
        `${packageLabel}: platejs is a shared host and must not be a normal dependency; declare an explicit peer plus devDependencies.platejs=workspace:^`
      );
    }

    if (isPublicPlatePackage || platePeer || plateDev) {
      if (!platePeer || platePeer.startsWith('workspace:')) {
        offenders.push(
          `${packageLabel}: expected an explicit peerDependencies.platejs compatibility range; found ${String(
            platePeer
          )}`
        );
      }

      if (plateDev !== 'workspace:^') {
        offenders.push(
          `${packageLabel}: expected devDependencies.platejs=workspace:^; found ${String(
            plateDev
          )}`
        );
      }
    }

    if (packageJson.name === 'platejs') {
      const csstypeRange = packageJson.dependencies?.csstype;

      if (csstypeRange && /^\d/u.test(csstypeRange)) {
        offenders.push(
          `${packageLabel}: dependencies.csstype must be a semver range (for example "^${csstypeRange}"), not an exact pin "${csstypeRange}", so it deduplicates with @types/react's csstype range`
        );
      }
    }

    const pliteDeclaration = [
      ['dependencies', packageJson.dependencies?.plitejs],
      ['devDependencies', packageJson.devDependencies?.plitejs],
      ['peerDependencies', packageJson.peerDependencies?.plitejs],
    ].find(([, value]) => value);

    if (pliteDeclaration) {
      offenders.push(
        `${packageLabel}: plitejs is retired and must not be declared; found ${pliteDeclaration[0]}.plitejs=${pliteDeclaration[1]}`
      );
    }
  }

  const umbrellaPackage = workspacePackages.find(
    ({ packageJson }) => packageJson.name === 'platejs'
  );

  if (!umbrellaPackage) {
    offenders.push('platejs: missing packages/platejs/package.json');

    return offenders;
  }

  const { packageJson, packageJsonPath } = umbrellaPackage;

  for (const [dependencyName, dependencyRange] of Object.entries(
    packageJson.dependencies ?? {}
  )) {
    if (!workspacePackageNames.has(dependencyName)) continue;

    offenders.push(
      `platejs (${path.relative(
        root,
        packageJsonPath
      )}): absorbed Plate code must not remain a workspace dependency; found dependencies.${dependencyName}=${String(
        dependencyRange
      )}`
    );
  }

  return offenders;
};

const JAVASCRIPT_EXTENSION_PATTERN = /\.(?:c|m)?js$/u;

const readImportExportTarget = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;

  for (const condition of ['import', 'default']) {
    const target = readImportExportTarget(value[condition]);
    if (target) return target;
  }

  return null;
};

export const validateEntrypointDagExports = (
  workspacePackages,
  dags = entrypointDags,
  root = repoRoot
) => {
  const offenders = [];

  for (const { packageJson, packageJsonPath } of workspacePackages) {
    const definition = dags[packageJson.name];
    if (!definition) continue;

    const relativePath = path.relative(root, packageJsonPath);
    const declaredSpecifiers = new Set();

    for (const [subpath, value] of Object.entries(packageJson.exports ?? {})) {
      if (subpath === './package.json') continue;
      const importTarget = readImportExportTarget(value);
      if (!importTarget || !JAVASCRIPT_EXTENSION_PATTERN.test(importTarget)) {
        continue;
      }

      const specifier =
        subpath === '.'
          ? packageJson.name
          : `${packageJson.name}/${subpath.replace(/^\.\//u, '')}`;
      declaredSpecifiers.add(specifier);

      if (!resolvePublicEntrypoint(specifier, dags)) {
        offenders.push(
          `${relativePath}: ${specifier} is absent from the canonical entrypoint runtime DAG (register it in tooling/entrypoints/dag/ or remove the export)`
        );
      }
    }

    for (const [entrypointName, entrypoint] of Object.entries(
      definition.entrypoints
    )) {
      if (entrypoint.public === false) continue;
      const specifier =
        entrypointName === 'root'
          ? packageJson.name
          : `${packageJson.name}/${entrypointName}`;

      if (!declaredSpecifiers.has(specifier)) {
        offenders.push(
          `${relativePath}: canonical public entrypoint ${specifier} is missing from package.json exports`
        );
      }
    }
  }

  return offenders;
};

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const [
    workspacePackages,
    workspaceManifests,
    changesetFiles,
    shippedChangesetIds,
    lockfileContent,
  ] = await Promise.all([
    readWorkspacePackageManifests(),
    readAllWorkspaceManifests(),
    readChangesetFiles(),
    readShippedChangesetIds(),
    readFile(lockfilePath, 'utf-8'),
  ]);
  const changesetDeclarations = extractChangesetDeclarations(changesetFiles);
  const offenders = [
    ...validateWorkspacePackageManifests(workspacePackages),
    ...validateEntrypointDagExports(workspacePackages),
    ...validateChangesetPackageDeclarations(
      changesetDeclarations,
      workspacePackages
    ),
    ...validateUnreleasedChangesetContracts(
      changesetFiles,
      shippedChangesetIds
    ),
    ...validatePnpmLockfileImporters(workspaceManifests, lockfileContent),
  ];

  if (offenders.length > 0) {
    console.error(offenders.join('\n'));
    console.error(
      'Invariant: workspace package manifests must declare valid workspace:* dependencies, match pnpm-lock.yaml, and every unreleased changeset must declare one quoted workspace package (use minor, not major, for breaking changes on platejs/@platejs/cli until v54 public announcement).'
    );
    console.error(
      'Fix: update the flagged package.json or .changeset/*.md file (or run pnpm install --no-frozen-lockfile to sync pnpm-lock.yaml) and rerun pnpm test:manifests.'
    );
    process.exit(1);
  }

  console.log(
    'Verified Plate package dependency ownership, pnpm-lock.yaml sync, and changeset contracts'
  );
}
