import {
  existsSync,
  promises as fsPromises,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  cloneDirectory,
  cloneDirectoryAsync,
  compareStrings,
  ensureDirectory,
  getOptionalPeerNames,
  readJson,
  removeDirectoryAsync,
} from './release-utils.mjs';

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
