import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { z } from 'zod';

import { handleError } from './utils/handle-error';
import { logger } from './utils/logger';
import { spinner as createSpinner } from './utils/spinner';

const execFilePromise = promisify(execFile);
const VERSION_PREFIX_REGEX = /^\D*/;

export const PackageJsonSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

const NpmVersionsSchema = z.union([z.string(), z.array(z.string())]);

export const DepSyncOptionsSchema = z.object({
  cwd: z.string().default(process.cwd()),
  install: z.boolean().default(false),
  packageSpecifier: z.string().min(1, 'Package specifier is required.'),
  silent: z.boolean().default(false),
  targetVersion: z.string().optional(),
  yes: z.boolean().default(false),
});

export type DepSyncOptions = z.infer<typeof DepSyncOptionsSchema>;
export type PackageJson = z.infer<typeof PackageJsonSchema>;

export function createPackageFilter(packageSpecifier: string): {
  matchDescription: string;
  packageFilterFn: (pkgName: string) => boolean;
} {
  if (packageSpecifier.endsWith('*')) {
    const prefix = packageSpecifier.slice(0, -1);
    return {
      matchDescription: `packages starting with "${prefix}"`,
      packageFilterFn: (pkgName) => pkgName.startsWith(prefix),
    };
  }
  if (packageSpecifier.startsWith('@') && !packageSpecifier.includes('/')) {
    const scopeAsExact = packageSpecifier;
    const scopeAsPrefix = `${packageSpecifier}/`;
    return {
      matchDescription: `packages in scope "${packageSpecifier}"`,
      packageFilterFn: (pkgName) =>
        pkgName.startsWith(scopeAsPrefix) || pkgName === scopeAsExact,
    };
  }
  return {
    matchDescription: `package "${packageSpecifier}"`,
    packageFilterFn: (pkgName) => pkgName === packageSpecifier,
  };
}

export async function getPackageJson(
  cwd: string,
  options: Pick<DepSyncOptions, 'silent'>
): Promise<PackageJson> {
  const targetPath = path.join(cwd, './package.json');
  const sp = createSpinner(`Reading package.json from ${targetPath}`, {
    silent: options.silent,
  })?.start();
  try {
    const fileContent = await fs.readFile(targetPath, 'utf-8');
    sp?.succeed('Successfully read package.json');
    return PackageJsonSchema.parse(JSON.parse(fileContent));
  } catch (error) {
    sp?.fail(`Error reading package.json at ${targetPath}`);
    return handleError(error);
  }
}

async function fetchPackageVersion(
  pkg: string,
  targetVersionString: string | undefined
): Promise<string | null> {
  try {
    const versionSpecifier = targetVersionString
      ? `${pkg}@<=${targetVersionString}`
      : pkg;
    const { stdout } = await execFilePromise('npm', [
      'view',
      '--json',
      '--',
      versionSpecifier,
      'version',
    ]);
    const versions = NpmVersionsSchema.parse(JSON.parse(stdout));
    const latestMatchingVersion = Array.isArray(versions)
      ? versions.at(-1)
      : versions;

    if (latestMatchingVersion) {
      return latestMatchingVersion.trim();
    }
    return null;
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    return null;
  }
}

export async function fetchPackageVersions(
  packagesToFetch: string[],
  currentPackageJson: PackageJson,
  options: DepSyncOptions
): Promise<Map<string, { currentVersion: string; version: string }>> {
  const specifierDisplay = options.packageSpecifier
    ? ` matching "${options.packageSpecifier}"`
    : '';
  const fetchingMessage = options.targetVersion
    ? `Fetching latest package versions${specifierDisplay} (up to ${options.targetVersion})`
    : `Fetching latest package versions${specifierDisplay}`;
  logger.info(fetchingMessage);

  const sp = createSpinner('Fetching package versions in parallel...', {
    silent: options.silent,
  })?.start();

  const versionPromises = packagesToFetch.map(async (pkg) => {
    const version = await fetchPackageVersion(pkg, options.targetVersion);
    if (version) {
      const currentVersion =
        currentPackageJson.dependencies?.[pkg]?.replace(
          VERSION_PREFIX_REGEX,
          ''
        ) ||
        currentPackageJson.devDependencies?.[pkg]?.replace(
          VERSION_PREFIX_REGEX,
          ''
        ) ||
        'Not installed';
      return [pkg, { currentVersion, version }] as const;
    }
    return null;
  });

  const results = await Promise.all(versionPromises);
  const versionMap = new Map(results.filter((result) => result !== null));
  sp?.succeed('Finished fetching package versions.');
  return versionMap;
}

export function preparePackageUpdates(
  currentPackageJson: PackageJson,
  versionMap: Map<string, { currentVersion: string; version: string }>
): {
  newPackageJsonString: string;
  updatedPackages: Array<{
    currentVersion: string;
    name: string;
    newVersion: string;
  }>;
} {
  const updatedPackages: Array<{
    currentVersion: string;
    name: string;
    newVersion: string;
  }> = [];
  const newPackageJson = structuredClone(currentPackageJson);

  for (const [name, versions] of Array.from(versionMap.entries())) {
    let changed = false;
    if (
      newPackageJson.dependencies?.[name] &&
      newPackageJson.dependencies[name].replace(VERSION_PREFIX_REGEX, '') !==
        versions.version
    ) {
      newPackageJson.dependencies[name] = versions.version;
      changed = true;
    }
    if (
      newPackageJson.devDependencies?.[name] &&
      newPackageJson.devDependencies[name].replace(VERSION_PREFIX_REGEX, '') !==
        versions.version
    ) {
      newPackageJson.devDependencies[name] = versions.version;
      changed = true;
    }

    if (changed) {
      updatedPackages.push({
        currentVersion: versions.currentVersion,
        name,
        newVersion: versions.version,
      });
    }
  }
  return {
    newPackageJsonString: JSON.stringify(newPackageJson, null, 2),
    updatedPackages,
  };
}
