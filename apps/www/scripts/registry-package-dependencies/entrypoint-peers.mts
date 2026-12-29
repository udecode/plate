import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { classifyEntrypoint } from '../../../../tooling/entrypoints/entrypoint-dag.mjs';
import {
  isImportableRegistrySource,
  parseModuleImports,
} from '../registry-imports.mts';

export type Entrypoint = {
  dependencies?: readonly string[];
  externalDependencies?: readonly string[];
  peerDependencies?: readonly string[];
  public?: boolean;
  source?: string | null;
  sourceKind?: 'directory' | 'file' | 'root';
};

export type EntrypointDags = Record<
  string,
  {
    entrypoints: Record<string, Entrypoint>;
    fallbackEntrypoint?: string;
    packageRoot?: string;
  }
>;

type ImportTarget =
  | string
  | null
  | readonly ImportTarget[]
  | { [condition: string]: ImportTarget };

export type PackageManifest = {
  imports?: Record<string, ImportTarget>;
  peerDependencies?: Record<string, string>;
};

/** An installed component runs in the browser and on its server, so every runtime condition counts. */
function getRuntimeImportTargets(target: ImportTarget): string[] {
  if (typeof target === 'string') return [target];

  return Object.entries(target ?? {}).flatMap(([condition, nested]) =>
    condition === 'types' ? [] : getRuntimeImportTargets(nested)
  );
}

export function getExactEntrypoint(
  specifier: string,
  dags: EntrypointDags,
  { publicOnly }: { publicOnly: boolean }
) {
  for (const [packageName, definition] of Object.entries(dags)) {
    const entrypointName =
      specifier === packageName
        ? 'root'
        : specifier.startsWith(`${packageName}/`)
          ? specifier.slice(packageName.length + 1)
          : null;

    if (
      entrypointName &&
      definition.entrypoints[entrypointName] &&
      (!publicOnly || definition.entrypoints[entrypointName].public !== false)
    ) {
      return { entrypointName, packageName };
    }
  }

  return null;
}

function isFile(filePath: string) {
  return existsSync(filePath) && statSync(filePath).isFile();
}

export function resolvePackageSourceFile(
  baseDir: string,
  specifier: string,
  resolvedFileCache?: Map<string, string | null>
) {
  const cacheKey = resolvedFileCache ? `${baseDir}\0${specifier}` : null;
  if (cacheKey && resolvedFileCache?.has(cacheKey)) {
    return resolvedFileCache.get(cacheKey) ?? null;
  }

  const raw = resolve(baseDir, specifier);
  const withoutJsExtension = raw.replace(/\.(?:[cm]?js|jsx)$/i, '');
  const candidates = [
    raw,
    `${raw}.ts`,
    `${raw}.tsx`,
    `${raw}.mts`,
    `${raw}.cts`,
    `${raw}.js`,
    `${raw}.mjs`,
    `${raw}.cjs`,
    ...(withoutJsExtension !== raw
      ? [
          `${withoutJsExtension}.ts`,
          `${withoutJsExtension}.tsx`,
          `${withoutJsExtension}.mts`,
          `${withoutJsExtension}.cts`,
        ]
      : []),
    join(raw, 'index.ts'),
    join(raw, 'index.tsx'),
    join(raw, 'index.mts'),
    join(raw, 'index.cts'),
    join(raw, 'index.js'),
    join(raw, 'index.mjs'),
  ];

  const found = candidates.find(isFile) ?? null;
  if (cacheKey) resolvedFileCache?.set(cacheKey, found);
  return found;
}

function resolveEntrypointSourceFile(
  packageRootBase: string,
  dags: EntrypointDags,
  packageName: string,
  entrypointName: string,
  resolvedFileCache?: Map<string, string | null>
) {
  const definition = dags[packageName];
  const entrypoint = definition?.entrypoints[entrypointName];

  if (!definition?.packageRoot || !entrypoint?.sourceKind) return null;

  const sourceRoot = resolve(packageRootBase, definition.packageRoot, 'src');
  const entryTarget =
    entrypoint.sourceKind === 'root'
      ? 'index'
      : entrypoint.sourceKind === 'file'
        ? entrypoint.source
        : `${entrypoint.source}/index`;

  if (!entryTarget) return null;

  const resolved =
    resolvePackageSourceFile(sourceRoot, entryTarget, resolvedFileCache) ??
    (entrypoint.sourceKind === 'root'
      ? resolvePackageSourceFile(
          sourceRoot,
          'subpaths/root/index',
          resolvedFileCache
        )
      : null);

  if (!resolved) {
    throw new Error(
      `Missing package entrypoint source file for ${packageName}/${entrypointName} under ${sourceRoot}.`
    );
  }

  return resolved;
}

export function collectEntrypointReachablePackages({
  dags,
  entrypointName,
  getPackageName,
  hasDagCandidatePeers,
  packageManifests,
  packageName,
  packageRootBase,
  resolvedFileCache,
  runtimeImportsByPath,
}: {
  dags: EntrypointDags;
  entrypointName: string;
  getPackageName: (specifier: string) => string | null;
  hasDagCandidatePeers: (
    targetPackageName: string,
    targetEntrypointName: string
  ) => boolean;
  packageManifests: Record<string, PackageManifest>;
  packageName: string;
  packageRootBase: string;
  resolvedFileCache?: Map<string, string | null>;
  runtimeImportsByPath: Map<string, string[]>;
}) {
  const initialEntryFile = resolveEntrypointSourceFile(
    packageRootBase,
    dags,
    packageName,
    entrypointName,
    resolvedFileCache
  );

  if (!initialEntryFile) return null;

  const reachablePackages = new Set<string>();
  const visitedFiles = new Set<string>();
  const queue = [{ filePath: initialEntryFile, packageName }];

  while (queue.length > 0) {
    const current = queue.shift();

    if (!current || visitedFiles.has(current.filePath)) continue;
    visitedFiles.add(current.filePath);

    const currentDefinition = dags[current.packageName];
    if (currentDefinition?.packageRoot) {
      const packageSrcRoot = resolve(
        packageRootBase,
        currentDefinition.packageRoot,
        'src'
      );
      const relativeSourcePath = relative(packageSrcRoot, current.filePath);
      const ownerEntrypoint = classifyEntrypoint(
        currentDefinition,
        relativeSourcePath
      );

      if (
        ownerEntrypoint in currentDefinition.entrypoints &&
        !hasDagCandidatePeers(current.packageName, ownerEntrypoint)
      ) {
        continue;
      }
    }

    let specifiers = runtimeImportsByPath.get(current.filePath);
    if (specifiers === undefined) {
      const content = readFileSync(current.filePath, 'utf-8');
      specifiers = parseModuleImports(content, {
        filePath: current.filePath,
        runtimeOnly: true,
      }).map((entry) => entry.specifier);
      runtimeImportsByPath.set(current.filePath, specifiers);
    }

    for (const specifier of specifiers) {
      if (specifier.startsWith('.') || specifier.startsWith('#')) {
        const isRelative = specifier.startsWith('.');
        const baseDir = isRelative
          ? dirname(current.filePath)
          : resolve(packageRootBase, currentDefinition?.packageRoot ?? '');
        const targets = isRelative
          ? [specifier]
          : getRuntimeImportTargets(
              packageManifests[current.packageName]?.imports?.[specifier] ??
                null
            );
        const resolvedTargets = targets.map((target) =>
          resolvePackageSourceFile(baseDir, target, resolvedFileCache)
        );

        if (resolvedTargets.length === 0 || resolvedTargets.includes(null)) {
          throw new Error(
            `${current.filePath}: unable to resolve ${isRelative ? 'relative' : 'package'} runtime import ${specifier}.`
          );
        }
        for (const resolved of resolvedTargets) {
          if (resolved && isImportableRegistrySource(resolved)) {
            queue.push({
              filePath: resolved,
              packageName: current.packageName,
            });
          }
        }
        continue;
      }

      const dagTarget = getExactEntrypoint(specifier, dags, {
        publicOnly: false,
      });

      if (dagTarget) {
        if (
          !hasDagCandidatePeers(dagTarget.packageName, dagTarget.entrypointName)
        ) {
          continue;
        }

        const targetEntryFile = resolveEntrypointSourceFile(
          packageRootBase,
          dags,
          dagTarget.packageName,
          dagTarget.entrypointName,
          resolvedFileCache
        );

        if (targetEntryFile) {
          queue.push({
            filePath: targetEntryFile,
            packageName: dagTarget.packageName,
          });
        } else {
          for (const peer of dags[dagTarget.packageName]?.entrypoints[
            dagTarget.entrypointName
          ]?.peerDependencies ?? []) {
            reachablePackages.add(peer);
          }
        }
        continue;
      }

      const importedPackage = getPackageName(specifier);

      if (importedPackage) {
        reachablePackages.add(importedPackage);
      }
    }
  }

  return reachablePackages;
}

export function createHasDagCandidatePeers(
  dags: EntrypointDags,
  hostProvidedPackages: ReadonlySet<string>
) {
  const dagHasCandidatePeersCache = new Map<string, boolean>();

  return (targetPackageName: string, targetEntrypointName: string): boolean => {
    const rootIdentity = `${targetPackageName}/${targetEntrypointName}`;
    const cached = dagHasCandidatePeersCache.get(rootIdentity);

    if (cached !== undefined) return cached;

    const visited = new Set<string>();
    let found = false;
    const visit = (packageName: string, entrypointName: string) => {
      if (found) return;
      const identity = `${packageName}/${entrypointName}`;

      if (visited.has(identity)) return;
      visited.add(identity);

      const entrypoint = dags[packageName]?.entrypoints[entrypointName];

      if (!entrypoint) return;
      if (
        (entrypoint.peerDependencies ?? []).some(
          (peer) => !hostProvidedPackages.has(peer)
        )
      ) {
        found = true;
        return;
      }
      for (const dependency of entrypoint.dependencies ?? []) {
        visit(packageName, dependency);
      }
      for (const dependency of entrypoint.externalDependencies ?? []) {
        const target = getExactEntrypoint(dependency, dags, {
          publicOnly: false,
        });

        if (target) visit(target.packageName, target.entrypointName);
      }
    };

    visit(targetPackageName, targetEntrypointName);
    dagHasCandidatePeersCache.set(rootIdentity, found);

    return found;
  };
}
