import { existsSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  assertPhysicalDependencyTree,
  assertPhysicalDependencyTreeAsync,
  materializeResolvedDependencyClosure,
  materializeResolvedDependencyClosureAsync,
} from './dependency-closure.mjs';
import {
  collectPublicExportOptionalPeers,
  createPackedHeadlessRuntimeProofs,
  createPackedPublicExportPeerProofs,
} from './peer-graph.mjs';
import {
  compareStrings,
  ensureDirectory,
  getDependencyName,
  isExternalSpecifier,
  repoRoot,
  walkFiles,
} from './release-utils.mjs';
import { readFileImportSpecifiers } from './specifiers.mjs';

export {
  assertPhysicalDependencyTree,
  assertPhysicalDependencyTreeAsync,
  collectPublicExportOptionalPeers,
  createPackedHeadlessRuntimeProofs,
  createPackedPublicExportPeerProofs,
  materializeResolvedDependencyClosure,
  materializeResolvedDependencyClosureAsync,
};

export function printTransitivePeerOverlaps(overlaps) {
  if (overlaps.size === 0) return;

  console.log(
    `Required optional peers bring these sibling peers transitively: ${[...overlaps].sort(compareStrings).join(', ')}.`
  );
}

export function linkConsumerDependencies({
  consumerDirectory,
  packedPackages,
}) {
  const installedPackageNames = new Set(
    packedPackages.map(({ packageJson }) => packageJson.name)
  );

  for (const packedPackage of packedPackages) {
    const dependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.optionalDependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}),
    ]);

    for (const dependencyName of dependencies) {
      if (installedPackageNames.has(dependencyName)) continue;

      const sourcePackageDirectory = join(
        repoRoot,
        packedPackage.packageContract.directory
      );
      const candidates = [
        join(
          sourcePackageDirectory,
          'node_modules',
          ...dependencyName.split('/')
        ),
        join(repoRoot, 'node_modules', ...dependencyName.split('/')),
      ];
      const source = candidates.find(existsSync);

      if (!source) continue;

      const destination = join(
        consumerDirectory,
        'node_modules',
        ...dependencyName.split('/')
      );

      if (existsSync(destination)) continue;

      ensureDirectory(dirname(destination));
      symlinkSync(realpathSync(source), destination, 'junction');
    }
  }
}

export function getConsumerBundleExternals(packedPackages, specifierCache) {
  const packedPackageNames = new Set(
    packedPackages.map(({ packageJson }) => packageJson.name)
  );
  const externals = new Set();

  for (const packedPackage of packedPackages) {
    for (const file of packedPackage.files ??
      walkFiles(packedPackage.packageDirectory)) {
      if (!file.endsWith('.js')) continue;

      for (const specifier of readFileImportSpecifiers(
        file,
        'runtime',
        specifierCache
      )) {
        if (
          isExternalSpecifier(specifier) &&
          !packedPackageNames.has(getDependencyName(specifier))
        ) {
          externals.add(specifier);
        }
      }
    }
  }

  return [...externals].sort(compareStrings);
}
