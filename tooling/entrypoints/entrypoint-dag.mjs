import path from 'node:path';

import {
  client,
  directory,
  entrypointRuntimes,
  headless,
  privateDirectory,
  root,
} from './dag/builders.mjs';
import {
  platejsEntrypointDag,
  publicFeatureDependencies,
  publicFeatureReactEntrypoints,
  publicReactOnlyEntrypoints,
  rootFeatureDependencies,
} from './dag/platejs.mjs';

export {
  entrypointRuntimes,
  publicFeatureDependencies,
  publicFeatureReactEntrypoints,
  publicReactOnlyEntrypoints,
  rootFeatureDependencies,
};

const entrypointRuntimeSet = new Set(entrypointRuntimes);

export const entrypointDags = {
  platejs: platejsEntrypointDag,
  '@platejs/test': {
    entrypoints: {
      device: headless(
        privateDirectory(
          'device',
          ['playwright', 'root'],
          ['platejs/testing'],
          {
            peerDependencies: ['@playwright/test'],
          }
        )
      ),
      playwright: headless(
        directory('playwright', ['root'], ['platejs', 'platejs/testing'], {
          peerDependencies: ['@playwright/test'],
        })
      ),
      react: client(
        directory('react', [], ['platejs', 'platejs/react'], {
          peerDependencies: ['@testing-library/react', 'react', 'react-dom'],
        })
      ),
      root: headless(
        root([], ['platejs', 'platejs/compiler', 'platejs/testing'])
      ),
    },
    packageRoot: 'packages/test',
    sourceMarker: '/packages/test/src/',
    taskPartitions: {
      device: ['device'],
      playwright: ['playwright'],
      react: ['react'],
      root: ['root'],
    },
  },
};

const sourceExtension = /\.(?:[cm]?[jt]sx?)$/u;

export const normalizePath = (value) => value.replaceAll('\\', '/');

export const normalizeSourcePath = (value) =>
  normalizePath(value).replace(sourceExtension, '');

export const dependencyName = (specifier) =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];

const isWithinSourceRoot = (relativePath) =>
  relativePath !== '..' && !relativePath.startsWith('../');

export const assertEntrypointDags = (dags = entrypointDags) => {
  const runtimeProofs = {
    client: new Set(['plate-plugin-client']),
    headless: new Set(['plate-plugin']),
    ssr: new Set(['plate-html-server', 'plate-static-html']),
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    const { entrypoints } = definition;

    if (!entrypoints.root || entrypoints.root.public === false) {
      throw new Error(`${packageName} must define one root entrypoint.`);
    }

    const taskSlugs = new Set();
    const partitionedEntrypoints = new Set();

    for (const [entrypointName, entrypoint] of Object.entries(entrypoints)) {
      const taskSlug = entrypointTaskSlug(entrypointName);

      if (!entrypointRuntimeSet.has(entrypoint.runtime)) {
        throw new Error(
          `${packageName}/${entrypointName} must declare runtime as ${entrypointRuntimes.join(
            ', '
          )}.`
        );
      }
      if (
        entrypoint.public !== false &&
        entrypoint.runtime === 'ssr' &&
        (typeof entrypoint.runtimeProof !== 'string' ||
          entrypoint.runtimeProof.length === 0)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} must declare an SSR runtime proof.`
        );
      }
      if (
        entrypoint.runtimeProof !== undefined &&
        !runtimeProofs[entrypoint.runtime].has(entrypoint.runtimeProof)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} declares unknown ${entrypoint.runtime} runtime proof ${entrypoint.runtimeProof}.`
        );
      }

      if (taskSlugs.has(taskSlug)) {
        throw new Error(
          `${packageName} entrypoint task slug ${taskSlug} is ambiguous.`
        );
      }
      taskSlugs.add(taskSlug);

      for (const dependency of entrypoint.dependencies) {
        if (!(dependency in entrypoints)) {
          throw new Error(
            `${packageName}/${entrypointName} references unknown entrypoint ${dependency}.`
          );
        }
        if (
          entrypoint.edgeSafe === true &&
          entrypoints[dependency].edgeSafe !== true
        ) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot depend on non-edgeSafe entrypoint ${dependency}.`
          );
        }
      }

      if (entrypoint.edgeSafe === true) {
        if (entrypoint.runtime !== 'headless') {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and must declare runtime "headless".`
          );
        }
        for (const dependency of entrypoint.externalDependencies) {
          const target = resolvePublicEntrypoint(dependency, dags);
          const targetEntrypoint = target
            ? dags[target.packageName]?.entrypoints[target.entrypointName]
            : undefined;

          if (!target || targetEntrypoint?.edgeSafe !== true) {
            throw new Error(
              `${packageName}/${entrypointName} is edgeSafe and cannot declare non-edgeSafe externalDependency ${dependency}.`
            );
          }
        }
        if ((entrypoint.peerDependencies ?? []).length > 0) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot declare peerDependencies.`
          );
        }
      }

      for (const dependency of entrypoint.externalDependencies) {
        const target = resolvePublicEntrypoint(dependency, dags);

        if (!target || target.packageName === packageName) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid external entrypoint ${dependency}.`
          );
        }
      }

      for (const dependency of entrypoint.peerDependencies ?? []) {
        if (
          typeof dependency !== 'string' ||
          dependency.length === 0 ||
          dependency.includes('/') !== dependency.startsWith('@')
        ) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid peer dependency ${String(
              dependency
            )}.`
          );
        }
      }
    }

    for (const [partitionName, partitionEntrypoints] of Object.entries(
      definition.taskPartitions
    )) {
      if (partitionEntrypoints.length === 0) {
        throw new Error(
          `${packageName}/${partitionName} task partition is empty.`
        );
      }

      for (const entrypointName of partitionEntrypoints) {
        if (!(entrypointName in entrypoints)) {
          throw new Error(
            `${packageName}/${partitionName} task partition references unknown entrypoint ${entrypointName}.`
          );
        }
        if (partitionedEntrypoints.has(entrypointName)) {
          throw new Error(
            `${packageName}/${entrypointName} belongs to multiple task partitions.`
          );
        }
        partitionedEntrypoints.add(entrypointName);
      }
    }

    for (const entrypointName of Object.keys(entrypoints)) {
      if (!partitionedEntrypoints.has(entrypointName)) {
        throw new Error(
          `${packageName}/${entrypointName} has no task partition.`
        );
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  const visit = (packageName, entrypointName) => {
    const nodeId = `${packageName}/${entrypointName}`;

    if (visiting.has(nodeId)) {
      throw new Error(
        `Entrypoint dependencies contain a cycle through ${nodeId}.`
      );
    }
    if (visited.has(nodeId)) return;

    visiting.add(nodeId);

    const entrypoint = dags[packageName].entrypoints[entrypointName];

    for (const dependency of entrypoint.dependencies) {
      visit(packageName, dependency);
    }
    for (const dependency of entrypoint.externalDependencies) {
      const target = resolvePublicEntrypoint(dependency, dags);

      visit(target.packageName, target.entrypointName);
    }

    visiting.delete(nodeId);
    visited.add(nodeId);
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    for (const entrypointName of Object.keys(definition.entrypoints)) {
      visit(packageName, entrypointName);
    }
  }
};

export const entrypointTaskSlug = (entrypointName) =>
  entrypointName.replaceAll('/', '-');

export const partitionSourceHashTask = (partitionName) =>
  `source-hash:partition:${partitionName}`;

const partitionByEntrypointCache = new WeakMap();

export const entrypointTaskPartition = (packageName, entrypointName) => {
  const definition = entrypointDags[packageName];
  let byEntrypoint = partitionByEntrypointCache.get(definition);
  if (!byEntrypoint) {
    byEntrypoint = new Map();
    for (const [partitionName, entrypoints] of Object.entries(
      definition.taskPartitions
    )) {
      for (const name of entrypoints) {
        if (!byEntrypoint.has(name)) byEntrypoint.set(name, partitionName);
      }
    }
    partitionByEntrypointCache.set(definition, byEntrypoint);
  }

  const partition = byEntrypoint.get(entrypointName);
  if (!partition) {
    throw new Error(`${packageName}/${entrypointName} has no task partition.`);
  }

  return partition;
};

export const findPackageSource = (filename) => {
  const normalizedFilename = normalizeSourcePath(filename);

  for (const [packageName, definition] of Object.entries(entrypointDags)) {
    const markerIndex = normalizedFilename.lastIndexOf(definition.sourceMarker);

    if (markerIndex === -1) continue;

    return {
      definition,
      packageName,
      relativePath: normalizedFilename.slice(
        markerIndex + definition.sourceMarker.length
      ),
      sourceRoot: normalizedFilename.slice(
        0,
        markerIndex + definition.sourceMarker.length - 1
      ),
    };
  }

  return null;
};

const ownedEntrypointsCache = new WeakMap();

const getOwnedEntrypoints = (definition) => {
  let owned = ownedEntrypointsCache.get(definition);
  if (!owned) {
    owned = Object.entries(definition.entrypoints)
      .filter(([, entrypoint]) => entrypoint.sourceKind !== 'root')
      .toSorted(
        ([, left], [, right]) => right.source.length - left.source.length
      );
    ownedEntrypointsCache.set(definition, owned);
  }
  return owned;
};

export const classifyEntrypoint = (definition, relativePath) => {
  const normalizedRelativePath = normalizeSourcePath(relativePath);
  if (Object.hasOwn(definition.sourceOwners ?? {}, normalizedRelativePath)) {
    return definition.sourceOwners[normalizedRelativePath];
  }
  const ownedEntrypoints = getOwnedEntrypoints(definition);

  for (const [entrypointName, entrypoint] of ownedEntrypoints) {
    if (
      entrypoint.sourceKind === 'file' &&
      (normalizedRelativePath === entrypoint.source ||
        `${normalizedRelativePath}/index` === entrypoint.source)
    ) {
      return entrypointName;
    }

    if (
      entrypoint.sourceKind === 'directory' &&
      (normalizedRelativePath === entrypoint.source ||
        normalizedRelativePath.startsWith(`${entrypoint.source}/`))
    ) {
      return entrypointName;
    }
  }

  return definition.fallbackEntrypoint ?? 'root';
};

const isEntrypointEntry = (entrypoint, relativePath) => {
  const entry =
    entrypoint.sourceKind === 'root'
      ? 'index'
      : entrypoint.sourceKind === 'file'
        ? entrypoint.source
        : `${entrypoint.source}/index`;

  return [relativePath, path.posix.join(relativePath, 'index')].includes(entry);
};

export const resolveEntrypointEdge = (filename, importSource) => {
  const packageSource = findPackageSource(filename);

  if (!packageSource) return null;

  if (!importSource.startsWith('.')) {
    const target = resolvePublicEntrypoint(importSource);

    if (!target) {
      const peerDependency = dependencyName(importSource);
      const modeledPeers = new Set(
        Object.values(packageSource.definition.entrypoints).flatMap(
          (entrypoint) => entrypoint.peerDependencies ?? []
        )
      );

      if (!modeledPeers.has(peerDependency)) return null;

      return {
        definition: packageSource.definition,
        escapedSourceRoot: false,
        from: classifyEntrypoint(
          packageSource.definition,
          packageSource.relativePath
        ),
        packageName: packageSource.packageName,
        peerImport: true,
        publicImport: false,
        to: peerDependency,
        toPackageName: null,
      };
    }

    return {
      definition: packageSource.definition,
      escapedSourceRoot: false,
      from: classifyEntrypoint(
        packageSource.definition,
        packageSource.relativePath
      ),
      packageName: packageSource.packageName,
      peerImport: false,
      publicImport: true,
      to: target.entrypointName,
      toEntry: true,
      toPackageName: target.packageName,
    };
  }

  const resolvedTarget = normalizeSourcePath(
    path.resolve(path.dirname(filename), importSource)
  );
  const targetRelativePath = path.posix.relative(
    packageSource.sourceRoot,
    resolvedTarget
  );
  const from = classifyEntrypoint(
    packageSource.definition,
    packageSource.relativePath
  );

  if (!isWithinSourceRoot(targetRelativePath)) {
    return {
      definition: packageSource.definition,
      escapedSourceRoot: true,
      from,
      packageName: packageSource.packageName,
      publicImport: false,
      to: null,
      toPackageName: packageSource.packageName,
    };
  }

  const to = classifyEntrypoint(packageSource.definition, targetRelativePath);

  return {
    definition: packageSource.definition,
    escapedSourceRoot: false,
    from,
    packageName: packageSource.packageName,
    peerImport: false,
    publicImport: false,
    to,
    toEntry:
      targetRelativePath !== packageSource.relativePath &&
      isEntrypointEntry(
        packageSource.definition.entrypoints[to],
        targetRelativePath
      ),
    toPackageName: packageSource.packageName,
  };
};

export const resolvePublicEntrypoint = (specifier, dags = entrypointDags) => {
  for (const [packageName, definition] of Object.entries(dags)) {
    if (specifier === packageName) {
      return { entrypointName: 'root', packageName };
    }
    if (!specifier.startsWith(`${packageName}/`)) continue;

    const entrypointName = specifier.slice(packageName.length + 1);

    if (
      entrypointName in definition.entrypoints &&
      definition.entrypoints[entrypointName].public !== false
    ) {
      return { entrypointName, packageName };
    }
  }

  return null;
};

export const getPublicEntrypointRuntimeRows = (dags = entrypointDags) =>
  Object.entries(dags)
    .flatMap(([packageName, definition]) =>
      Object.entries(definition.entrypoints)
        .filter(([, entrypoint]) => entrypoint.public !== false)
        .map(([entrypointName, entrypoint]) => ({
          edgeSafe: entrypoint.edgeSafe === true,
          entrypointName,
          packageName,
          runtime: entrypoint.runtime,
          runtimeProof: entrypoint.runtimeProof,
          runtimeProofPeers: entrypoint.runtimeProofPeers ?? [],
          specifier:
            entrypointName === 'root'
              ? packageName
              : `${packageName}/${entrypointName}`,
        }))
    )
    .sort((left, right) => left.specifier.localeCompare(right.specifier, 'en'));

assertEntrypointDags();
