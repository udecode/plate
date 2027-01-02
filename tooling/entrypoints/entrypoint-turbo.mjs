import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { createPackageTurboConfig } from './turbo-config.mjs';
import {
  classifyPackageFile,
  entrypointPackageNames,
  getPackagePartitionSourceFiles,
  getPackageRuntimeTestFiles,
  getPackageSourceFiles,
  getTypecheckedExternalTestFiles,
  packageRoot,
  packageTestFiles,
  repoRoot,
  saveEntrypointImportGraph,
  testPreloadFiles,
} from './turbo-files.mjs';
import {
  createManagedPackageScripts,
  withManagedPackageScripts,
} from './turbo-scripts.mjs';
import {
  getEntrypointTypecheckProjects,
  testsTsconfigDrift,
} from './turbo-tsconfigs.mjs';

export {
  classifyPackageFile,
  createManagedPackageScripts,
  createPackageTurboConfig,
  entrypointPackageNames,
  getEntrypointTypecheckProjects,
  getPackagePartitionSourceFiles,
  getPackageRuntimeTestFiles,
  getPackageSourceFiles,
  getTypecheckedExternalTestFiles,
  packageTestFiles,
  repoRoot,
  saveEntrypointImportGraph,
  testPreloadFiles,
  testsTsconfigDrift,
  withManagedPackageScripts,
};

const readJson = (filename) => JSON.parse(fs.readFileSync(filename, 'utf-8'));

export const expectedEntrypointTurboState = (packageName) => {
  const root = packageRoot(packageName);
  const manifestPath = path.join(root, 'package.json');
  const generated = createPackageTurboConfig(packageName);

  return {
    manifest: withManagedPackageScripts(packageName, readJson(manifestPath)),
    manifestPath,
    tsconfigs: generated.tsconfigs,
    turboConfig: generated.config,
    turboPath: path.join(root, 'turbo.json'),
  };
};

const stableJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

export const assertEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);
  const actualManifest = readJson(expected.manifestPath);
  const actualTurbo = fs.existsSync(expected.turboPath)
    ? readJson(expected.turboPath)
    : null;

  if (!isDeepStrictEqual(actualManifest, expected.manifest)) {
    throw new Error(
      `${packageName} package scripts are stale. Run pnpm entrypoint:turbo:generate.`
    );
  }
  if (!isDeepStrictEqual(actualTurbo, expected.turboConfig)) {
    throw new Error(
      `${packageName} turbo.json is stale. Run pnpm entrypoint:turbo:generate.`
    );
  }

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    if (
      !fs.existsSync(configPath) ||
      !isDeepStrictEqual(readJson(configPath), config)
    ) {
      throw new Error(
        `${packageName} entrypoint tsconfig is stale. Run pnpm entrypoint:turbo:generate.`
      );
    }
  }
};

const writeJsonIfChanged = (filename, value) => {
  if (fs.existsSync(filename) && isDeepStrictEqual(readJson(filename), value)) {
    return false;
  }
  fs.writeFileSync(filename, stableJson(value));
  return true;
};

export const writeEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);
  const changed = [];

  if (writeJsonIfChanged(expected.manifestPath, expected.manifest)) {
    changed.push(path.relative(repoRoot, expected.manifestPath));
  }
  if (writeJsonIfChanged(expected.turboPath, expected.turboConfig)) {
    changed.push(path.relative(repoRoot, expected.turboPath));
  }

  const tsconfigDirectory = path.join(
    packageRoot(packageName),
    'tsconfig.entrypoints'
  );

  fs.mkdirSync(tsconfigDirectory, { recursive: true });

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    if (writeJsonIfChanged(configPath, config)) {
      changed.push(path.relative(repoRoot, configPath));
    }
  }

  const expectedConfigPaths = new Set(Object.keys(expected.tsconfigs));

  for (const filename of fs.readdirSync(tsconfigDirectory)) {
    const configPath = path.join(tsconfigDirectory, filename);

    if (filename.endsWith('.json') && !expectedConfigPaths.has(configPath)) {
      fs.rmSync(configPath);
    }
  }

  return changed;
};
