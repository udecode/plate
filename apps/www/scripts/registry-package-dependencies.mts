import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Registry, RegistryItemFile } from 'shadcn/schema';

import { entrypointDags as defaultEntrypointDags } from '../../../tooling/entrypoints/entrypoint-dag.mjs';
import { ICON_PLACEHOLDER_MODULE } from '../src/lib/registry-icon-placeholder.ts';
import {
  isImportableRegistrySource,
  type ModuleImport,
  parseModuleImports,
} from './registry-imports.mts';
import { createRegistryInstalledTargetResolver } from './registry-installed-targets.mts';
import {
  collectEntrypointReachablePackages,
  createHasDagCandidatePeers,
  type EntrypointDags,
  getExactEntrypoint,
  type PackageManifest,
} from './registry-package-dependencies/entrypoint-peers.mts';
import {
  addRequirement,
  assertSourcePath,
  createColorUsePattern,
  type DependencyRequirement,
  emitRegistryDependencies,
  formatContext,
  getPackageName,
  getPlateDependencyNames,
  parsePackageDependency,
  reconcileDependencies,
} from './registry-package-dependencies/reconcile.mts';
import {
  getShadcnRegistryName,
  isShadcnCopySource,
} from './vendored-shadcn.mts';

type TransformSource = NonNullable<
  DeriveRegistryDependenciesOptions['transformSource']
>;

export type DeriveRegistryDependenciesCache = {
  colorMatchesByPatternKey?: Map<string, Map<string, string[]>>;
  entrypointReachableByDags: WeakMap<EntrypointDags, Map<string, Set<string>>>;
  importsByContent: Map<string, ModuleImport[]>;
  packageRuntimeImportsByPath: Map<string, string[]>;
  resolvedPackageFiles?: Map<string, string | null>;
  sourcesByPath: Map<string, string>;
  transformedByTransform: WeakMap<TransformSource, Map<string, string>>;
};

export function createDeriveRegistryDependenciesCache(): DeriveRegistryDependenciesCache {
  return {
    colorMatchesByPatternKey: new Map(),
    entrypointReachableByDags: new WeakMap(),
    importsByContent: new Map(),
    packageRuntimeImportsByPath: new Map(),
    resolvedPackageFiles: new Map(),
    sourcesByPath: new Map(),
    transformedByTransform: new WeakMap(),
  };
}

export type DeriveRegistryDependenciesOptions = {
  sourceRoot: string;
  cache?: DeriveRegistryDependenciesCache;
  entrypointDags?: EntrypointDags;
  hostProvidedAliases?: readonly string[];
  hostProvidedPackages?: readonly string[];
  packageManifests?: Record<string, PackageManifest>;
  packageRootBase?: string;
  transformSource?: (file: {
    content: string;
    path: string;
    type: RegistryItemFile['type'];
  }) => string;
};

const DEFAULT_HOST_PROVIDED_ALIASES = ['@/lib/utils'] as const;
const DEFAULT_HOST_PROVIDED_PACKAGES = ['react', 'react-dom'] as const;
const DEFAULT_PACKAGE_ROOT_BASE = fileURLToPath(
  new URL('../../..', import.meta.url)
);

let cachedDefaultPackageManifests: Record<string, PackageManifest> | null =
  null;

function getDefaultPackageManifests(): Record<string, PackageManifest> {
  if (!cachedDefaultPackageManifests) {
    cachedDefaultPackageManifests = {
      platejs: JSON.parse(
        readFileSync(
          new URL('../../../packages/platejs/package.json', import.meta.url),
          'utf-8'
        )
      ) as PackageManifest,
    };
  }
  return cachedDefaultPackageManifests;
}

export function deriveRegistryDependencies(
  registry: Registry,
  options: DeriveRegistryDependenciesOptions
): Registry {
  const dags: EntrypointDags = options.entrypointDags ?? defaultEntrypointDags;
  const packageManifests =
    options.packageManifests ?? getDefaultPackageManifests();
  const packageRootBase = options.packageRootBase ?? DEFAULT_PACKAGE_ROOT_BASE;
  const hostProvidedAliases = new Set(
    options.hostProvidedAliases ?? DEFAULT_HOST_PROVIDED_ALIASES
  );
  const hostProvidedPackages = new Set(
    options.hostProvidedPackages ?? DEFAULT_HOST_PROVIDED_PACKAGES
  );
  const runtimeImportsByPath =
    options.cache?.packageRuntimeImportsByPath ?? new Map<string, string[]>();
  const resolvedFileCache =
    options.cache?.resolvedPackageFiles ?? new Map<string, string | null>();
  if (options.cache && !options.cache.resolvedPackageFiles) {
    options.cache.resolvedPackageFiles = resolvedFileCache;
  }
  const hasDagCandidatePeers = createHasDagCandidatePeers(
    dags,
    hostProvidedPackages
  );

  let reachablePeersByEntrypoint =
    options.cache?.entrypointReachableByDags.get(dags);
  if (!reachablePeersByEntrypoint) {
    reachablePeersByEntrypoint = new Map<string, Set<string>>();
    options.cache?.entrypointReachableByDags.set(
      dags,
      reachablePeersByEntrypoint
    );
  }

  const authoredVersions = new Map<
    string,
    { dependency: string; itemName: string }
  >();
  for (const item of registry.items) {
    for (const dependency of item.dependencies ?? []) {
      const parsed = parsePackageDependency(dependency);
      if (!parsed.range) continue;

      const existing = authoredVersions.get(parsed.name);
      if (existing && existing.dependency !== dependency) {
        throw new Error(
          `${item.name}: authored dependency ${dependency} conflicts with ${existing.dependency} in ${existing.itemName}.`
        );
      }
      if (!existing) {
        authoredVersions.set(parsed.name, { dependency, itemName: item.name });
      }
    }
  }

  const itemsByName = new Map(registry.items.map((item) => [item.name, item]));
  const targetResolver = createRegistryInstalledTargetResolver(registry);
  const colorItemPatterns = registry.items.flatMap((entry) => {
    if (
      entry.type !== 'registry:lib' ||
      entry.meta?.registry === false ||
      (entry.files?.length ?? 0) > 0
    ) {
      return [];
    }
    const compiled = createColorUsePattern(entry.cssVars);

    return compiled ? [{ name: entry.name, ...compiled }] : [];
  });

  let colorMatchesCache: Map<string, string[]> | null = null;
  if (options.cache && colorItemPatterns.length > 0) {
    options.cache.colorMatchesByPatternKey ??= new Map();
    const colorPatternsKey = colorItemPatterns
      .map(({ name, pattern }) => `${name}\0${pattern.source}`)
      .join('\n');
    colorMatchesCache =
      options.cache.colorMatchesByPatternKey.get(colorPatternsKey) ?? null;
    if (!colorMatchesCache) {
      colorMatchesCache = new Map();
      options.cache.colorMatchesByPatternKey.set(
        colorPatternsKey,
        colorMatchesCache
      );
    }
  }

  for (const item of registry.items) {
    for (const file of item.files ?? []) {
      if (isShadcnCopySource(file.path)) {
        throw new Error(
          `${item.name}:${file.path}: a copied shadcn component is never served; import it so the install uses the project's own.`
        );
      }
    }
    for (const dependency of item.registryDependencies ?? []) {
      if (
        dependency.startsWith('@plate/') &&
        !itemsByName.has(dependency.slice('@plate/'.length))
      ) {
        throw new Error(
          `${item.name}: unknown Plate registry dependency ${dependency}.`
        );
      }
    }
  }

  const { cache, transformSource } = options;
  let transformCache: Map<string, string> | null = null;
  if (cache && transformSource) {
    transformCache = cache.transformedByTransform.get(transformSource) ?? null;
    if (!transformCache) {
      transformCache = new Map<string, string>();
      cache.transformedByTransform.set(transformSource, transformCache);
    }
  }

  return {
    ...registry,
    items: registry.items.map((item) => {
      const isDocsOnly = item.meta?.registry === false;
      const requirements = new Map<string, DependencyRequirement>();
      const authoredEdges = item.registryDependencies ?? [];
      const directPlateDependencies = getPlateDependencyNames(authoredEdges);
      const requiredPlate = new Map<string, string>();
      const requiredShadcn = new Map<string, string>();
      const sharedImports: Array<{ context: string; owners: string[] }> = [];

      const addEntrypointPeers = (
        initialSpecifier: string,
        context: string,
        typeOnly: boolean
      ) => {
        const initialTarget = getExactEntrypoint(initialSpecifier, dags, {
          publicOnly: true,
        });

        if (!initialTarget) {
          throw new Error(
            `${context}: unknown public Plate entrypoint ${initialSpecifier}.`
          );
        }

        const visited = new Set<string>();
        const candidatePeers: Array<{
          identity: string;
          packageName: string;
          peerDependency: string;
        }> = [];
        const visit = (packageName: string, entrypointName: string) => {
          const identity = `${packageName}/${entrypointName}`;
          if (visited.has(identity)) return;
          visited.add(identity);

          const entrypoint = dags[packageName]?.entrypoints[entrypointName];
          if (!entrypoint) {
            throw new Error(
              `${context}: missing entrypoint DAG node ${identity}.`
            );
          }

          for (const peerDependency of entrypoint.peerDependencies ?? []) {
            if (hostProvidedPackages.has(peerDependency)) continue;
            candidatePeers.push({ identity, packageName, peerDependency });
          }

          for (const dependency of entrypoint.dependencies ?? []) {
            visit(packageName, dependency);
          }
          for (const dependency of entrypoint.externalDependencies ?? []) {
            const target = getExactEntrypoint(dependency, dags, {
              publicOnly: false,
            });
            if (!target) {
              throw new Error(
                `${context}: ${identity} references missing external entrypoint ${dependency}.`
              );
            }
            visit(target.packageName, target.entrypointName);
          }
        };

        visit(initialTarget.packageName, initialTarget.entrypointName);
        if (candidatePeers.length === 0) return;

        const cacheKey = `${packageRootBase}\0${initialTarget.packageName}/${initialTarget.entrypointName}`;
        let reachablePackages: Set<string> | null =
          reachablePeersByEntrypoint.get(cacheKey) ?? null;

        if (!reachablePackages) {
          reachablePackages = collectEntrypointReachablePackages({
            dags,
            entrypointName: initialTarget.entrypointName,
            getPackageName,
            hasDagCandidatePeers,
            packageManifests,
            packageName: initialTarget.packageName,
            packageRootBase,
            resolvedFileCache,
            runtimeImportsByPath,
          });
          if (reachablePackages) {
            reachablePeersByEntrypoint.set(cacheKey, reachablePackages);
          }
        }

        // Keep declared peers when the graph has no source to inspect.
        if (typeOnly && reachablePackages) return;

        for (const {
          identity,
          packageName,
          peerDependency,
        } of candidatePeers) {
          if (reachablePackages && !reachablePackages.has(peerDependency)) {
            continue;
          }

          const version =
            packageManifests[packageName]?.peerDependencies?.[peerDependency];
          if (!version) {
            throw new Error(
              `${context}: ${identity} requires ${peerDependency}, but ${packageName}/package.json has no peer dependency version.`
            );
          }
          addRequirement(requirements, peerDependency, {
            context: `${context} via ${identity}`,
            range: version,
          });
        }
      };

      for (const file of item.files ?? []) {
        const sourcePath = assertSourcePath(options.sourceRoot, file.path);
        let source = cache?.sourcesByPath.get(sourcePath);

        if (source === undefined) {
          try {
            source = readFileSync(sourcePath, 'utf-8');
          } catch (error) {
            throw new Error(
              `${item.name}:${file.path}: unable to read registry source: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error }
            );
          }
          cache?.sourcesByPath.set(sourcePath, source);
        }

        let served: string;
        if (transformSource) {
          const transformKey = `${file.path}\0${file.type}\0${source}`;
          const cachedTransformed = transformCache?.get(transformKey);
          if (cachedTransformed === undefined) {
            served = transformSource({
              content: source,
              path: file.path,
              type: file.type,
            });
            transformCache?.set(transformKey, served);
          } else {
            served = cachedTransformed;
          }
        } else {
          served = source;
        }

        if (colorItemPatterns.length > 0) {
          let matchedColors = colorMatchesCache?.get(served);
          if (matchedColors === undefined) {
            matchedColors = [];
            for (const { name, pattern, quickPattern } of colorItemPatterns) {
              if (quickPattern.test(served) && pattern.test(served)) {
                matchedColors.push(name);
              }
            }
            colorMatchesCache?.set(served, matchedColors);
          }
          for (const name of matchedColors) {
            if (
              name !== item.name &&
              !directPlateDependencies.has(name) &&
              !requiredPlate.has(name)
            ) {
              requiredPlate.set(
                name,
                `${item.name}:${file.path} uses a ${name} color`
              );
            }
          }
        }
        if (!isImportableRegistrySource(file.path)) continue;

        const importKey = `${file.path}\0${served}`;
        let parsedImports = cache?.importsByContent.get(importKey);
        if (parsedImports === undefined) {
          parsedImports = parseModuleImports(served, { filePath: file.path });
          cache?.importsByContent.set(importKey, parsedImports);
        }

        for (const imported of parsedImports) {
          const context = formatContext(item.name, file.path, imported);
          const { specifier } = imported;

          if (specifier === ICON_PLACEHOLDER_MODULE) continue;

          const shadcnName = getShadcnRegistryName(specifier, file.path);
          if (shadcnName) {
            if (!requiredShadcn.has(shadcnName)) {
              requiredShadcn.set(shadcnName, context);
            }
            continue;
          }
          if (hostProvidedAliases.has(specifier)) continue;

          if (specifier.startsWith('.') || specifier.startsWith('@/')) {
            const owners = targetResolver.resolveCopiedOwners(file, specifier);
            if (!owners) {
              if (isDocsOnly) continue;
              throw new Error(`${context}: no installed registry target.`);
            }
            if (owners.has(item.name)) continue;

            const publishedOwners = [...owners].filter(
              (owner) => itemsByName.get(owner)?.meta?.registry !== false
            );
            if (publishedOwners.length === 0) {
              if (isDocsOnly) continue;
              throw new Error(
                `${context}: no published registry item installs this target.`
              );
            }
            if (publishedOwners.length === 1) {
              if (!requiredPlate.has(publishedOwners[0])) {
                requiredPlate.set(publishedOwners[0], context);
              }
              continue;
            }
            sharedImports.push({ context, owners: publishedOwners });
            continue;
          }

          const packageName = getPackageName(specifier);
          if (!packageName || hostProvidedPackages.has(packageName)) continue;

          addRequirement(requirements, packageName, { context, range: null });
          if (packageName === 'platejs') {
            addEntrypointPeers(specifier, context, !!imported.typeOnly);
          }
          if (packageName === '@ui-sdk/react') {
            addRequirement(requirements, '@ui-sdk/core', {
              context,
              range: null,
            });
          }
        }
      }

      for (const { context, owners } of sharedImports) {
        if (owners.some((owner) => requiredPlate.has(owner))) continue;
        if (
          owners.filter((owner) => directPlateDependencies.has(owner))
            .length !== 1
        ) {
          throw new Error(
            `${context}: installed registry target is ambiguous between ${owners.join(', ')}; list exactly one of ${owners.map((owner) => `@plate/${owner}`).join(', ')}.`
          );
        }
      }

      const dependencies = reconcileDependencies(
        item.dependencies ?? [],
        requirements,
        item.name
      );

      const { registryDependencies: _authoredEdges, ...rest } =
        dependencies.length > 0 || item.dependencies
          ? { ...item, dependencies }
          : { ...item };
      const registryDependencies = emitRegistryDependencies(
        authoredEdges,
        requiredPlate,
        requiredShadcn
      );

      return registryDependencies.length > 0
        ? { ...rest, registryDependencies }
        : rest;
    }),
  };
}
