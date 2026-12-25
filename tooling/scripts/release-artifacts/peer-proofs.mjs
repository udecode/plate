import {
  existsSync,
  promises as fsPromises,
  readdirSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  cloneDirectory,
  cloneDirectoryAsync,
  collectSubpathImportRuntimeTargets,
  compareStrings,
  ensureDirectory,
  getDependencyName,
  getOptionalPeerNames,
  isExternalSpecifier,
  isFile,
  javascriptExtensionPattern,
  readJson,
  readPublicTypesTarget,
  removeDirectoryAsync,
  repoRoot,
  resolvePackageSubpathImport,
  resolvePackageTarget,
  walkFiles,
} from './release-utils.mjs';
import { readFileImportSpecifiers } from './specifiers.mjs';

function createPackedGraphContext(packedPackages, specifierCache) {
  const packedByName = new Map();
  const fileSetByPackage = new Map();
  const optionalPeersByPackage = new Map();
  const exportsByPackage = new Map();

  for (const item of packedPackages) {
    const { name } = item.packageJson;
    packedByName.set(name, item);
    fileSetByPackage.set(
      name,
      new Set(item.files ?? walkFiles(item.packageDirectory))
    );
    optionalPeersByPackage.set(name, getOptionalPeerNames(item.packageJson));
    exportsByPackage.set(
      name,
      new Map(item.publicExports.map((exp) => [exp.specifier, exp]))
    );
  }

  return {
    exportsByPackage,
    fileSetByPackage,
    nodeEdgeCache: new Map(),
    optionalPeersByPackage,
    packedByName,
    specifierCache,
  };
}

function resolveNodeEdges(context, owner, kind, filePath) {
  const ownerName = owner.packageJson.name;
  const cacheKey = `${ownerName}:${kind}:${filePath}`;
  const cached = context.nodeEdgeCache.get(cacheKey);
  if (cached) return cached;

  const directPeers = [];
  const nextNodes = [];
  const fileSet = context.fileSetByPackage.get(ownerName);
  const optionalPeers = context.optionalPeersByPackage.get(ownerName);
  const specifiers = readFileImportSpecifiers(
    filePath,
    kind,
    context.specifierCache
  );

  for (const specifier of specifiers) {
    if (specifier.startsWith('.')) {
      const absoluteTarget = resolve(dirname(filePath), specifier);
      const declarationTarget = absoluteTarget.replace(
        javascriptExtensionPattern,
        '.d.ts'
      );
      const candidates =
        kind === 'types'
          ? [
              declarationTarget,
              `${absoluteTarget}.d.ts`,
              join(absoluteTarget, 'index.d.ts'),
            ]
          : [
              absoluteTarget,
              `${absoluteTarget}.js`,
              join(absoluteTarget, 'index.js'),
            ];
      const target = candidates.find((candidate) =>
        fileSet ? fileSet.has(candidate) : isFile(candidate)
      );

      if (target) {
        nextNodes.push({ filePath: target, kind, owner });
      }
      continue;
    }
    if (specifier.startsWith('#')) {
      const resolved = resolvePackageSubpathImport(
        owner.packageJson,
        specifier
      );

      if (resolved) {
        const targets =
          kind === 'types'
            ? [readPublicTypesTarget(resolved.value)]
                .filter(Boolean)
                .map((target) =>
                  resolved.substitution === null
                    ? target
                    : target.replaceAll('*', resolved.substitution)
                )
            : collectSubpathImportRuntimeTargets(
                resolved.value,
                resolved.substitution
              );

        for (const target of targets) {
          if (target.startsWith('.')) {
            nextNodes.push({
              filePath: resolvePackageTarget(owner.packageDirectory, target),
              kind,
              owner,
            });
            continue;
          }
          if (!isExternalSpecifier(target)) continue;
          const dependencyName = getDependencyName(target);
          if (optionalPeers.has(dependencyName)) {
            directPeers.push(dependencyName);
          }
        }
      }
      continue;
    }
    if (specifier.startsWith('/') || specifier.includes(':')) continue;

    const dependencyName = getDependencyName(specifier);
    if (optionalPeers.has(dependencyName)) {
      directPeers.push(dependencyName);
    }

    const packedDependency = context.packedByName.get(dependencyName);
    if (packedDependency) {
      const dependencyExport = context.exportsByPackage
        .get(dependencyName)
        ?.get(specifier);

      if (!dependencyExport) {
        throw new Error(
          `${ownerName} imports unexported packed entrypoint ${specifier}.`
        );
      }

      const target =
        kind === 'types'
          ? dependencyExport.typesTarget
          : dependencyExport.importTarget;
      if (target) {
        nextNodes.push({
          filePath: resolvePackageTarget(
            packedDependency.packageDirectory,
            target
          ),
          kind,
          owner: packedDependency,
        });
      }
      continue;
    }

    const typePackage = dependencyName.startsWith('@')
      ? `@types/${dependencyName.slice(1).replace('/', '__')}`
      : `@types/${dependencyName}`;

    if (optionalPeers.has(typePackage)) {
      directPeers.push(typePackage);
    }
  }

  const edges = { directPeers, nextNodes };
  context.nodeEdgeCache.set(cacheKey, edges);
  return edges;
}

export function collectPublicExportOptionalPeers({
  graphContext,
  kinds = ['runtime', 'types'],
  packageExport,
  packedPackage,
  packedPackages,
  specifierCache,
}) {
  const context =
    graphContext ?? createPackedGraphContext(packedPackages, specifierCache);
  const requiredPeers = new Set();
  const seen = new Set();
  const queue = [];

  const enqueueTarget = (owner, target, kind) => {
    if (!target) return;
    queue.push({
      filePath: resolvePackageTarget(owner.packageDirectory, target),
      kind,
      owner,
    });
  };

  if (kinds.includes('runtime')) {
    enqueueTarget(packedPackage, packageExport.importTarget, 'runtime');
  }
  if (kinds.includes('types')) {
    enqueueTarget(packedPackage, packageExport.typesTarget, 'types');
  }

  for (const current of queue) {
    const seenKey = `${current.owner.packageJson.name}:${current.kind}:${current.filePath}`;

    if (seen.has(seenKey)) continue;
    seen.add(seenKey);

    const { directPeers, nextNodes } = resolveNodeEdges(
      context,
      current.owner,
      current.kind,
      current.filePath
    );
    for (const peer of directPeers) requiredPeers.add(peer);
    for (const next of nextNodes) queue.push(next);
  }

  return [...requiredPeers].sort(compareStrings);
}

function collectAllowedProofPackages({
  packedPackage,
  packedPackages,
  requiredOptionalPackages,
}) {
  const packedByName = new Map(
    packedPackages.map((item) => [item.packageJson.name, item])
  );
  const requiredOptional = new Set(requiredOptionalPackages);
  const allowed = new Set(requiredOptional);
  const queue = [packedPackage.packageJson.name];
  const visited = new Set();

  while (queue.length > 0) {
    const packageName = queue.shift();

    if (visited.has(packageName)) continue;
    visited.add(packageName);
    allowed.add(packageName);

    const current = packedByName.get(packageName);
    if (!current) continue;

    const optionalPeers = getOptionalPeerNames(current.packageJson);
    const requiredDependencies = [
      ...Object.keys(current.packageJson.dependencies ?? {}),
      ...Object.keys(current.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name) || requiredOptional.has(name)
      ),
    ];

    for (const dependencyName of requiredDependencies) {
      allowed.add(dependencyName);
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
      }
    }
  }

  return allowed;
}

function buildPeerProofGroups(
  packedPackages,
  { headlessOnly = false, specifierCache = new Map() }
) {
  const graphContext = createPackedGraphContext(packedPackages, specifierCache);
  const allOptionalPeers = new Set(
    packedPackages.flatMap(({ packageJson }) => [
      ...getOptionalPeerNames(packageJson),
    ])
  );
  const declarationPackageNames = packedPackages.map(
    ({ packageJson }) => packageJson.name
  );
  const groups = new Map();

  for (const packedPackage of packedPackages) {
    for (const packageExport of packedPackage.publicExports) {
      if (!javascriptExtensionPattern.test(packageExport.importTarget ?? '')) {
        continue;
      }
      if (headlessOnly) {
        if (packageExport.runtime !== 'headless') continue;
      } else if (packageExport.subpath === './package.json') {
        continue;
      }

      const requiredOptionalPackages = collectPublicExportOptionalPeers({
        graphContext,
        ...(headlessOnly ? { kinds: ['runtime'] } : {}),
        packageExport,
        packedPackage,
        packedPackages,
        specifierCache,
      });
      const key = headlessOnly
        ? `${packedPackage.packageJson.name}:${requiredOptionalPackages.join(',')}`
        : `${packedPackage.packageJson.name}:${packageExport.runtime}:${requiredOptionalPackages.join(',')}`;
      const existing = groups.get(key);

      if (existing) {
        existing.specifiers.push(packageExport.specifier);
        if (headlessOnly) {
          existing.runtimeProofs.push(packageExport.runtimeProof ?? null);
          existing.runtimeProofPeers.push(
            packageExport.runtimeProofPeers ?? []
          );
        }
        continue;
      }

      const allowedPackages = collectAllowedProofPackages({
        packedPackage,
        packedPackages,
        requiredOptionalPackages,
      });
      const baseGroup = {
        declarationPackageNames,
        forbiddenPackages: [...allOptionalPeers]
          .filter((name) => !allowedPackages.has(name))
          .sort(compareStrings),
        packageNames: [packedPackage.packageJson.name],
        requiredOptionalPackages,
        specifiers: [packageExport.specifier],
      };

      if (headlessOnly) {
        groups.set(key, {
          ...baseGroup,
          runtime: 'headless',
          runtimeProofPeers: [packageExport.runtimeProofPeers ?? []],
          runtimeProofs: [packageExport.runtimeProof ?? null],
          typecheck: false,
          typePackages: [],
        });
      } else {
        const typePackages = ['@types/node'];
        if (allowedPackages.has('react')) typePackages.push('@types/react');
        if (allowedPackages.has('react-dom')) {
          typePackages.push('@types/react-dom');
        }
        groups.set(key, {
          ...baseGroup,
          runtime: packageExport.runtime,
          typePackages,
        });
      }
    }
  }

  return [...groups.values()].sort((left, right) =>
    compareStrings(left.specifiers[0], right.specifiers[0])
  );
}

export function createPackedPublicExportPeerProofs(
  packedPackages,
  { specifierCache = new Map() } = {}
) {
  return buildPeerProofGroups(packedPackages, {
    headlessOnly: false,
    specifierCache,
  });
}

export function createPackedHeadlessRuntimeProofs(
  packedPackages,
  { specifierCache = new Map() } = {}
) {
  return buildPeerProofGroups(packedPackages, {
    headlessOnly: true,
    specifierCache,
  });
}

function resolveInstalledDependencyDirectory(packageName, fromDirectory) {
  let directory = resolve(fromDirectory);

  while (true) {
    const candidate = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );

    if (existsSync(candidate)) return realpathSync(candidate);

    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export function assertPhysicalDependencyTree(directory, forbiddenPackages) {
  const queue = [directory];

  while (queue.length > 0) {
    const current = queue.shift();

    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolutePath = join(current, entry.name);

      if (entry.isSymbolicLink()) {
        throw new Error(
          `${relative(directory, absolutePath)} links outside the isolated dependency tree.`
        );
      }

      if (entry.isDirectory()) {
        queue.push(absolutePath);
        continue;
      }

      if (!entry.isFile() || entry.name !== 'package.json') continue;

      const packageName = readJson(absolutePath).name;

      if (forbiddenPackages.has(packageName)) {
        throw new Error(
          `${packageName} is present in the isolated dependency tree.`
        );
      }
    }
  }
}

export async function assertPhysicalDependencyTreeAsync(
  directory,
  forbiddenPackages,
  { collectPackageNames, skipDirectories = new Set() } = {}
) {
  const walk = async (current) => {
    const entries = await fsPromises.readdir(current, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const absolutePath = join(current, entry.name);
        if (entry.isSymbolicLink()) {
          throw new Error(
            `${relative(directory, absolutePath)} links outside the isolated dependency tree.`
          );
        }
        if (entry.isDirectory()) {
          if (skipDirectories.has(absolutePath)) return;
          await walk(absolutePath);
          return;
        }
        if (!entry.isFile() || entry.name !== 'package.json') return;
        const packageName = JSON.parse(
          await fsPromises.readFile(absolutePath, 'utf-8')
        ).name;
        if (collectPackageNames && typeof packageName === 'string') {
          collectPackageNames.add(packageName);
        }
        if (forbiddenPackages.has(packageName)) {
          throw new Error(
            `${packageName} is present in the isolated dependency tree.`
          );
        }
      })
    );
  };
  await walk(directory);
}

function buildDependencyClosurePlan({
  destinationNodeModules,
  forbiddenPackages,
  omittedPackages = [],
  requests,
  requiredOptionalPackages = [],
}) {
  const forbidden = new Set(forbiddenPackages);
  const allowedForbiddenTransitives = new Set();
  const omitted = new Set(omittedPackages);
  const packageNodes = new Map();
  const requiredOptional = new Set(requiredOptionalPackages);
  const rootSources = new Map();
  const transitiveSources = new Map();
  const queue = requests.map((request) => ({
    ...request,
    root: true,
    via: [request.name],
  }));

  while (queue.length > 0) {
    const request = queue.shift();

    if (omitted.has(request.name)) continue;

    const source = resolveInstalledDependencyDirectory(
      request.name,
      request.fromDirectory
    );

    if (!source) {
      if (request.optional) continue;

      throw new Error(
        `${request.name} is unavailable for isolated dependency proof.`
      );
    }

    if (forbidden.has(request.name)) {
      if (!request.allowForbiddenTransitives) {
        throw new Error(
          `${request.name} is reachable through the isolated dependency closure via ${request.via.join(' -> ')}.`
        );
      }

      allowedForbiddenTransitives.add(request.name);
    }

    if (request.root) {
      const existingSource = rootSources.get(request.name);

      if (existingSource && existingSource !== source) {
        throw new Error(
          `${request.name} resolves to multiple versions in the isolated dependency closure.`
        );
      }

      rootSources.set(request.name, source);
    } else if (!transitiveSources.has(request.name)) {
      transitiveSources.set(request.name, source);
    }

    if (request.parentSource) {
      packageNodes
        .get(request.parentSource)
        .dependencies.set(request.name, source);
    }

    if (packageNodes.has(source)) continue;

    const packageJson = readJson(join(source, 'package.json'));
    const optionalPeers = getOptionalPeerNames(packageJson);
    packageNodes.set(source, {
      dependencies: new Map(),
      source,
    });

    for (const name of new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.peerDependencies ?? {}).filter(
        (peerName) =>
          !optionalPeers.has(peerName) || requiredOptional.has(peerName)
      ),
    ])) {
      queue.push({
        allowForbiddenTransitives: request.allowForbiddenTransitives,
        fromDirectory: source,
        name,
        parentSource: source,
        via: [...request.via, name],
      });
    }

    for (const name of Object.keys(packageJson.optionalDependencies ?? {})) {
      queue.push({
        allowForbiddenTransitives: request.allowForbiddenTransitives,
        fromDirectory: source,
        name,
        optional: true,
        parentSource: source,
        via: [...request.via, name],
      });
    }
  }

  const hoistedSources = new Map(rootSources);
  for (const [name, source] of transitiveSources) {
    if (
      !hoistedSources.has(name) &&
      !forbidden.has(name) &&
      !existsSync(join(destinationNodeModules, ...name.split('/')))
    ) {
      hoistedSources.set(name, source);
    }
  }

  const copyOps = [];
  for (const [name, source] of hoistedSources) {
    copyOps.push({
      destination: join(destinationNodeModules, ...name.split('/')),
      source,
    });
  }

  const collectNestedOverrides = (source, destination, availableSources) => {
    const packageNode = packageNodes.get(source);
    if (!packageNode) return;

    for (const [name, dependencySource] of packageNode.dependencies) {
      if (availableSources.get(name) === dependencySource) continue;

      const dependencyDestination = join(
        destination,
        'node_modules',
        ...name.split('/')
      );
      copyOps.push({
        destination: dependencyDestination,
        source: dependencySource,
      });

      const nestedSources = new Map(availableSources);
      nestedSources.set(name, dependencySource);
      collectNestedOverrides(
        dependencySource,
        dependencyDestination,
        nestedSources
      );
    }
  };

  for (const [name, source] of hoistedSources) {
    collectNestedOverrides(
      source,
      join(destinationNodeModules, ...name.split('/')),
      hoistedSources
    );
  }

  const remainingForbidden = new Set(
    [...forbidden].filter(
      (packageName) => !allowedForbiddenTransitives.has(packageName)
    )
  );

  return {
    allowedForbiddenTransitives,
    copyOps,
    remainingForbidden,
  };
}

export function materializeResolvedDependencyClosure(options) {
  const { allowedForbiddenTransitives, copyOps, remainingForbidden } =
    buildDependencyClosurePlan(options);

  for (const { destination, source } of copyOps) {
    ensureDirectory(dirname(destination));
    cloneDirectory(source, destination, { skipNodeModules: true });
  }

  assertPhysicalDependencyTree(
    options.destinationNodeModules,
    remainingForbidden
  );

  return {
    transitivePeerOverlaps: [...allowedForbiddenTransitives].sort(
      compareStrings
    ),
  };
}

function getStagedDependency(stagedDepCache, source) {
  let entry = stagedDepCache.entries.get(source);
  if (!entry) {
    const stagedDir = join(
      stagedDepCache.baseDir,
      `dep-${stagedDepCache.entries.size}`
    );
    entry = (async () => {
      await cloneDirectoryAsync(source, stagedDir, {
        skipNodeModules: true,
        symlinkFree: true,
      });
      const packageNames = new Set();
      try {
        await assertPhysicalDependencyTreeAsync(stagedDir, new Set(), {
          collectPackageNames: packageNames,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('links outside the isolated dependency tree')) {
          throw error;
        }
        await removeDirectoryAsync(stagedDir);
        packageNames.clear();
        await cloneDirectoryAsync(source, stagedDir, {
          skipNodeModules: true,
          symlinkFree: false,
        });
        await assertPhysicalDependencyTreeAsync(stagedDir, new Set(), {
          collectPackageNames: packageNames,
        });
      }
      return { packageNames, stagedDir };
    })();
    stagedDepCache.entries.set(source, entry);
  }
  return entry;
}

export async function materializeResolvedDependencyClosureAsync(options) {
  const { allowedForbiddenTransitives, copyOps, remainingForbidden } =
    buildDependencyClosurePlan(options);

  // Hoisted copies first so nested overrides inside a copied package cannot race them.
  const hoistedCount = copyOps.filter(
    ({ destination }) =>
      !relative(options.destinationNodeModules, destination).includes(
        'node_modules'
      )
  ).length;
  const hoistedOps = copyOps.slice(0, hoistedCount);
  const nestedOps = copyOps.slice(hoistedCount);
  const skipDirectories = new Set(options.verifiedPackageDirs);
  const { stagedDepCache } = options;

  const cloneOp = async ({ destination, source }) => {
    if (!stagedDepCache) {
      await cloneDirectoryAsync(source, destination, { skipNodeModules: true });
      return;
    }
    const { packageNames, stagedDir } = await getStagedDependency(
      stagedDepCache,
      source
    );
    for (const packageName of packageNames) {
      if (remainingForbidden.has(packageName)) {
        throw new Error(
          `${packageName} is present in the isolated dependency tree.`
        );
      }
    }
    await cloneDirectoryAsync(stagedDir, destination, { symlinkFree: true });
    skipDirectories.add(destination);
  };

  await Promise.all(hoistedOps.map(cloneOp));
  for (const op of nestedOps) {
    await cloneOp(op);
  }

  await assertPhysicalDependencyTreeAsync(
    options.destinationNodeModules,
    remainingForbidden,
    { skipDirectories }
  );

  return {
    transitivePeerOverlaps: [...allowedForbiddenTransitives].sort(
      compareStrings
    ),
  };
}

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
