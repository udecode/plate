import { dirname, join, resolve } from 'node:path';

import {
  collectSubpathImportRuntimeTargets,
  compareStrings,
  getDependencyName,
  getOptionalPeerNames,
  isExternalSpecifier,
  isFile,
  javascriptExtensionPattern,
  readPublicTypesTarget,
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
