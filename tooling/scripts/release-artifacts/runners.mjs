import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { pluginProofSource } from '../../entrypoints/plugin-proof.mjs';
import { DOCS_DIR, PLATE_SKILL_DIR } from '../build-package-docs.mjs';
import { materializeResolvedDependencyClosureAsync } from './peer-proofs.mjs';
import {
  cloneDirectoryAsync,
  ensureDirectory,
  getOptionalPeerNames,
  nodeBinary,
  repoRoot,
  runCommandAsync,
  writeJson,
} from './release-utils.mjs';
import {
  runTypeScriptConsumerAsync,
  writeTypeScriptConfigs,
} from './runners-typecheck.mjs';

export {
  bundleConsumerEntryAsync,
  verifyPackedCliGenerateAsync,
} from './runners-cli-bundle.mjs';
export {
  runTypeScriptConsumer,
  runTypeScriptConsumerAsync,
  writeTypeScriptConfigs,
} from './runners-typecheck.mjs';

export async function verifyIsolatedPackedConsumerAsync({
  declarationPackageNames,
  directory,
  forbiddenPackages,
  goMaxProcs,
  omittedPackages,
  packageNames,
  packedPackages,
  requiredOptionalPackages,
  runtime,
  runtimeProofPeers = [],
  runtimeProofs = [],
  specifiers,
  stagedDepCache,
  stagedPackedDirs,
  typecheck = true,
  typePackages,
}) {
  ensureDirectory(join(directory, 'node_modules'));
  writeJson(join(directory, 'package.json'), {
    name: 'plite-isolated-release-consumer',
    private: true,
    type: 'module',
  });

  const packedByName = new Map(
    packedPackages.map((packedPackage) => [
      packedPackage.packageJson.name,
      packedPackage,
    ])
  );
  const requiredOptional = new Set(requiredOptionalPackages);
  const queue = [...packageNames];
  const installed = new Set();
  const packedCopyOps = [];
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

    const destination = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );
    const stagedSource = stagedPackedDirs?.get(packageName);
    packedCopyOps.push({
      destination,
      skipRelativePaths: stagedSource
        ? undefined
        : new Set([DOCS_DIR, PLATE_SKILL_DIR]),
      source: stagedSource ?? packedPackage.packageDirectory,
    });
    installed.add(packageName);

    const optionalPeers = getOptionalPeerNames(packedPackage.packageJson);
    const requiredDependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name) || requiredOptional.has(name)
      ),
    ]);

    for (const dependencyName of requiredDependencies) {
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
        continue;
      }

      dependencyRequests.push({
        allowForbiddenTransitives:
          optionalPeers.has(dependencyName) &&
          requiredOptional.has(dependencyName),
        fromDirectory: join(repoRoot, packedPackage.packageContract.directory),
        name: dependencyName,
      });
    }
  }

  await Promise.all(
    packedCopyOps.map(({ destination, skipRelativePaths, source }) =>
      cloneDirectoryAsync(source, destination, {
        skipRelativePaths,
        symlinkFree: Boolean(stagedPackedDirs && !skipRelativePaths),
      })
    )
  );

  // Pre-staged packed packages were already verified physical and free of
  // forbidden packages before cloning into each isolated consumer.
  const verifiedPackageDirs = new Set(
    stagedPackedDirs
      ? packedCopyOps
          .filter(({ skipRelativePaths }) => !skipRelativePaths)
          .map(({ destination }) => destination)
      : []
  );

  const dependencyClosure = await materializeResolvedDependencyClosureAsync({
    destinationNodeModules: join(directory, 'node_modules'),
    forbiddenPackages,
    omittedPackages,
    requests: dependencyRequests,
    requiredOptionalPackages,
    stagedDepCache,
    verifiedPackageDirs,
  });

  const source = [
    ...(runtime === 'headless'
      ? [
          "import { equal as runtimeEqual } from 'node:assert/strict';",
          ...(runtimeProofs.includes('plate-plugin')
            ? [
                "import { createEditor as createPlateProofEditor } from 'platejs';",
                pluginProofSource('isPlateProofPlugin'),
              ]
            : []),
          "runtimeEqual(typeof globalThis.document, 'undefined');",
          "runtimeEqual(typeof globalThis.window, 'undefined');",
        ]
      : []),
    ...specifiers.flatMap((specifier, index) => [
      `import * as packageExport${index} from ${JSON.stringify(specifier)};`,
      `Object.values(packageExport${index}).forEach((value) => void value);`,
      ...(runtimeProofs[index] === 'plate-plugin'
        ? [
            ...(runtimeProofPeers[index] ?? []).map(
              (peer, peerIndex) =>
                `import * as packageExport${index}Peer${peerIndex} from ${JSON.stringify(peer)};`
            ),
            `const platePlugins${index} = Object.values(packageExport${index}).filter(isPlateProofPlugin);`,
            `runtimeEqual(platePlugins${index}.length > 0, true);`,
            `createPlateProofEditor({ plugins: [...platePlugins${index}, ${(
              runtimeProofPeers[index] ?? []
            )
              .map(
                (_, peerIndex) =>
                  `...Object.values(packageExport${index}Peer${peerIndex}).filter(isPlateProofPlugin)`
              )
              .join(', ')}] });`,
          ]
        : []),
    ]),
  ].join('\n');

  writeFileSync(join(directory, 'consumer.ts'), `${source}\n`);
  writeFileSync(join(directory, 'runtime.mjs'), `${source}\n`);
  writeTypeScriptConfigs(directory);
  await Promise.all([
    ...(typecheck
      ? [
          runTypeScriptConsumerAsync(directory, 'tsconfig.nodenext.json', {
            goMaxProcs,
            packageNames: declarationPackageNames,
          }),
          runTypeScriptConsumerAsync(directory, 'tsconfig.bundler.json', {
            goMaxProcs,
            packageNames: declarationPackageNames,
          }),
        ]
      : []),
    runCommandAsync(nodeBinary, ['runtime.mjs'], { cwd: directory }),
  ]);

  return dependencyClosure;
}
