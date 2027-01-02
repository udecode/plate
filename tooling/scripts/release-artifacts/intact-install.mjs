import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { materializeResolvedDependencyClosureAsync } from './peer-proofs.mjs';
import {
  cloneDirectoryAsync,
  ensureDirectory,
  getOptionalPeerNames,
  repoRoot,
} from './release-utils.mjs';

export async function installIntactPackedPackagesAsync({
  directory,
  packageNames,
  packedPackages,
  stagedDepCache,
  typePackages = ['@types/node'],
}) {
  ensureDirectory(join(directory, 'node_modules'));
  const packedByName = new Map(
    packedPackages.map((item) => [item.packageJson.name, item])
  );
  const queue = [...packageNames];
  const installed = new Set();
  const copyOps = [];
  const dependencyRequests = typePackages.map((name) => ({
    fromDirectory: repoRoot,
    name,
  }));

  while (queue.length > 0) {
    const packageName = queue.shift();
    if (installed.has(packageName)) continue;
    const packedPackage = packedByName.get(packageName);
    if (!packedPackage) {
      throw new Error(`Missing packed package ${packageName}.`);
    }
    installed.add(packageName);

    const destination = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );
    copyOps.push({
      destination,
      source: packedPackage.packageDirectory,
    });

    const optionalPeers = getOptionalPeerNames(packedPackage.packageJson);
    const requiredDependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name)
      ),
    ]);

    for (const dependencyName of requiredDependencies) {
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
        continue;
      }
      dependencyRequests.push({
        fromDirectory: join(repoRoot, packedPackage.packageContract.directory),
        name: dependencyName,
      });
    }
  }

  // Packed tarballs are already verified physical trees, so APFS clonefile can copy intact trees directly.
  await Promise.all(
    copyOps.map(({ destination, source }) =>
      cloneDirectoryAsync(source, destination, { symlinkFree: true })
    )
  );

  await materializeResolvedDependencyClosureAsync({
    destinationNodeModules: join(directory, 'node_modules'),
    forbiddenPackages: [],
    requests: dependencyRequests,
    stagedDepCache,
    verifiedPackageDirs: new Set(copyOps.map(({ destination }) => destination)),
  });

  return packedByName;
}

export function copyFixtureTreeStrippingSuffix(sourceDir, destinationDir) {
  ensureDirectory(destinationDir);
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const srcPath = join(sourceDir, entry.name);
    const outName = entry.name.endsWith('.fixture')
      ? entry.name.slice(0, -'.fixture'.length)
      : entry.name;
    const dstPath = join(destinationDir, outName);
    if (entry.isDirectory()) {
      copyFixtureTreeStrippingSuffix(srcPath, dstPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, dstPath);
    }
  }
}
