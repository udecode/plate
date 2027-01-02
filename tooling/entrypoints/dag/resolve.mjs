import path from 'node:path';

import { entrypointDags } from './registry.mjs';

const sourceExtension = /\.(?:[cm]?[jt]sx?)$/u;

export const normalizePath = (value) => value.replaceAll('\\', '/');

export const normalizeSourcePath = (value) =>
  normalizePath(value).replace(sourceExtension, '');

export const dependencyName = (specifier) =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];

export const isWithinSourceRoot = (relativePath) =>
  relativePath !== '..' && !relativePath.startsWith('../');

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
  const baseRelativePath = normalizedRelativePath.replace(
    /\.(?:spec|test)$/u,
    ''
  );
  if (Object.hasOwn(definition.sourceOwners ?? {}, normalizedRelativePath)) {
    return definition.sourceOwners[normalizedRelativePath];
  }
  if (
    baseRelativePath !== normalizedRelativePath &&
    Object.hasOwn(definition.sourceOwners ?? {}, baseRelativePath)
  ) {
    return definition.sourceOwners[baseRelativePath];
  }
  const ownedEntrypoints = getOwnedEntrypoints(definition);

  for (const [entrypointName, entrypoint] of ownedEntrypoints) {
    if (
      entrypoint.sourceKind === 'file' &&
      (normalizedRelativePath === entrypoint.source ||
        baseRelativePath === entrypoint.source ||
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

export const isEntrypointEntry = (entrypoint, relativePath) => {
  const entry =
    entrypoint.sourceKind === 'root'
      ? 'index'
      : entrypoint.sourceKind === 'file'
        ? entrypoint.source
        : `${entrypoint.source}/index`;

  return [relativePath, path.posix.join(relativePath, 'index')].includes(entry);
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
