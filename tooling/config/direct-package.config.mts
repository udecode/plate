import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Plugin } from 'rolldown';
import type { UserConfig } from 'tsdown';
import { defineConfig } from 'tsdown';

import {
  assertPackageBuildArtifacts,
  assertPackageRuntimeImportBoundaries,
} from '../scripts/check-package-build-artifacts.mjs';

const typescript7Warning = 'TypeScript 7.0 does not yet have a stable API';
const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/i;

const matchesPackageSubpathImport = (id: string, key: string): boolean => {
  const wildcardIndex = key.indexOf('*');

  if (wildcardIndex === -1) return id === key;

  const prefix = key.slice(0, wildcardIndex);
  const suffix = key.slice(wildcardIndex + 1);

  return (
    id.startsWith(prefix) &&
    id.endsWith(suffix) &&
    id.length >= prefix.length + suffix.length
  );
};

const createPackageSubpathImportsPlugin = (
  packageRoot: string
): Plugin | null => {
  const packageJsonPath = path.join(packageRoot, 'package.json');

  if (!existsSync(packageJsonPath)) return null;

  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as {
    imports?: unknown;
  };
  const { imports } = packageJson;

  if (!imports || typeof imports !== 'object' || Array.isArray(imports)) {
    return null;
  }

  const importKeys = Object.keys(imports).filter((key) => key.startsWith('#'));

  if (importKeys.length === 0) return null;

  return {
    name: 'plate:package-subpath-imports',
    resolveId: {
      filter: { id: /^#/ },
      handler(id, importer) {
        if (!importer || DECLARATION_FILE_RE.test(importer)) return null;
        if (!importKeys.some((key) => matchesPackageSubpathImport(id, key))) {
          return null;
        }

        return { external: true, id };
      },
      order: 'pre',
    },
  };
};

const withPackageSubpathImportsPlugin = (
  plugins: UserConfig['plugins'],
  packageRoot: string
): UserConfig['plugins'] => {
  const subpathImportsPlugin = createPackageSubpathImportsPlugin(packageRoot);

  if (!subpathImportsPlugin) return plugins;

  return Array.isArray(plugins)
    ? [subpathImportsPlugin, ...plugins]
    : plugins
      ? [subpathImportsPlugin, plugins]
      : [subpathImportsPlugin];
};

export type RuntimeImportBoundary = Readonly<{
  entry: string;
  forbiddenPackages: readonly string[];
}>;

type RuntimeImportBoundaryOptions = Readonly<{
  runtimeImportBoundaries?: readonly RuntimeImportBoundary[];
}>;

type DirectPackageOptions = RuntimeImportBoundaryOptions &
  Readonly<{
    knownImportCycles?: ReadonlyArray<readonly string[]>;
  }>;

export const withRuntimeImportBoundaryConfig = (
  config: UserConfig,
  { runtimeImportBoundaries = [] }: RuntimeImportBoundaryOptions = {}
): UserConfig => {
  if (typeof config.hooks === 'function') {
    throw new Error('Runtime import boundary config requires object hooks.');
  }

  const packageRoot = path.resolve(config.cwd ?? process.cwd());
  const onBuildDone = config.hooks?.['build:done'];

  return {
    ...config,
    hooks: {
      ...config.hooks,
      'build:done': async (context) => {
        await onBuildDone?.(context);
        assertPackageRuntimeImportBoundaries(packageRoot, {
          runtimeImportBoundaries,
        });
      },
    },
    plugins: withPackageSubpathImportsPlugin(config.plugins, packageRoot),
  };
};

export const withDirectPackageConfig = (
  config: UserConfig,
  {
    knownImportCycles = [],
    runtimeImportBoundaries = [],
  }: DirectPackageOptions = {}
): UserConfig => {
  if (typeof config.hooks === 'function') {
    throw new Error('Direct package config requires object hooks.');
  }

  const packageRoot = path.resolve(config.cwd ?? process.cwd());
  const onBuildDone = config.hooks?.['build:done'];
  const { suppressWarnings } = config;

  return {
    clean: true,
    format: ['esm'],
    outExtensions: () => ({ js: '.js' }),
    platform: 'neutral',
    sourcemap: !process.env.CI,
    tsconfig: 'tsconfig.build.json',
    ...config,
    deps: { ...config.deps, neverBundle: true },
    dts: {
      ...(typeof config.dts === 'object' ? config.dts : {}),
      sourcemap: false,
    },
    exports: false,
    failOnWarn: true,
    hooks: {
      ...config.hooks,
      'build:done': async (context) => {
        await onBuildDone?.(context);
        assertPackageBuildArtifacts(packageRoot, {
          knownImportCycles,
          runtimeImportBoundaries,
        });
      },
    },
    plugins: withPackageSubpathImportsPlugin(config.plugins, packageRoot),
    suppressWarnings:
      typeof suppressWarnings === 'function'
        ? (message) =>
            message.includes(typescript7Warning) || suppressWarnings(message)
        : [
            typescript7Warning,
            ...(Array.isArray(suppressWarnings)
              ? suppressWarnings
              : suppressWarnings
                ? [suppressWarnings]
                : []),
          ],
  };
};

export const defineDirectPackageConfig = (
  config: UserConfig,
  options: DirectPackageOptions = {}
) => defineConfig(withDirectPackageConfig(config, options));
