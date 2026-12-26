import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import { ensureRegistry } from '../../../apps/www/scripts/registry-cache.mjs';
import {
  entrypointDags,
  getPublicEntrypointRuntimeRows,
  resolvePublicEntrypoint,
} from '../../entrypoints/entrypoint-dag.mjs';
import {
  DOCS_DIR,
  listPlateSkillFiles,
  PLATE_SKILL_DIR,
  writePackageDocs,
} from '../build-package-docs.mjs';
import { assertPhysicalDependencyTree } from './peer-proofs.mjs';
import { MIN_PACKED_README_BYTES } from './readme-docs-audit.mjs';
import {
  cloneDirectoryAsync,
  compareStrings,
  ensureDirectory,
  getPublicExports,
  javascriptExtensionPattern,
  readJson,
  repoRoot,
  resolvePackageTarget,
  runCommandAsync,
  temporaryRoot,
  walkFiles,
  writeJson,
} from './release-utils.mjs';
import { parseRuntimeExportNames } from './specifiers.mjs';

export const PLITE_RELEASE_PACKAGES = [
  {
    allowedPlateRuntime: ['platejs'],
    directory: 'packages/playwright',
    name: '@platejs/playwright',
    readme: { minBytes: MIN_PACKED_README_BYTES, requireInstall: true },
  },
  {
    allowedPlateRuntime: ['platejs'],
    directory: 'packages/cli',
    name: '@platejs/cli',
    readme: { minBytes: MIN_PACKED_README_BYTES, requireInstall: true },
  },
  {
    allowedPlateRuntime: [],
    directory: 'packages/platejs',
    docs: DOCS_DIR,
    name: 'platejs',
    readme: {
      minBytes: MIN_PACKED_README_BYTES,
      requireInstall: true,
      verifyExports: true,
    },
    skills: listPlateSkillFiles().map((rel) => `${PLATE_SKILL_DIR}/${rel}`),
  },
];

export const PLITE_PACKAGE_BOUNDARY_NAMES = new Set(['platejs']);

const getEntrypointRuntimeMetadata = (specifier) => {
  const target = resolvePublicEntrypoint(specifier);
  if (!target) return null;

  const entrypoint =
    entrypointDags[target.packageName].entrypoints[target.entrypointName];

  return {
    runtime: entrypoint.runtime,
    runtimeProof: entrypoint.runtimeProof,
    runtimeProofPeers: entrypoint.runtimeProofPeers ?? [],
  };
};

export function assertPackedRuntimeCoverage(packedPackages) {
  const expected = getPublicEntrypointRuntimeRows().map(
    ({ specifier }) => specifier
  );
  const actual = packedPackages
    .flatMap(({ publicExports }) =>
      publicExports
        .filter(({ runtime }) => runtime !== undefined)
        .map(({ specifier }) => specifier)
    )
    .sort(compareStrings);

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Packed runtime entrypoints differ from the canonical DAG. Expected ${expected.join(', ')}; received ${actual.join(', ')}.`
    );
  }
}

const STAGED_PACK_EXCLUDES = new Set([
  '.turbo',
  'node_modules',
  'scripts',
  'src',
  'test',
  'type-tests',
]);

async function stageReadOnlyPackDir(packageSourceDirectory) {
  const stageDir = mkdtempSync(join(temporaryRoot, 'plite-release-pack-'));
  const entries = readdirSync(packageSourceDirectory, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      if (STAGED_PACK_EXCLUDES.has(entry.name)) return;
      const srcPath = join(packageSourceDirectory, entry.name);
      const dstPath = join(stageDir, entry.name);
      if (entry.isDirectory()) {
        await cloneDirectoryAsync(srcPath, dstPath, { symlinkFree: true });
      } else if (entry.isFile()) {
        try {
          copyFileSync(srcPath, dstPath, fsConstants.COPYFILE_FICLONE);
        } catch {
          copyFileSync(srcPath, dstPath);
        }
      }
    })
  );
  return stageDir;
}

export function createDynamicPool(concurrency) {
  const queue = [];
  let active = 0;
  let closed = false;
  let failed = false;
  let resolveDrain;
  let rejectDrain;
  const drainPromise = new Promise((resolvePromise, rejectPromise) => {
    resolveDrain = resolvePromise;
    rejectDrain = rejectPromise;
  });

  const maybeFinish = () => {
    if (!failed && closed && active === 0 && queue.length === 0) {
      resolveDrain();
    }
  };

  const pump = () => {
    if (failed) return;
    while (active < concurrency && queue.length > 0) {
      const task = queue.shift();
      active += 1;
      Promise.resolve()
        .then(task)
        .catch((error) => {
          if (!failed) {
            failed = true;
            rejectDrain(error);
          }
        })
        .finally(() => {
          active -= 1;
          pump();
          maybeFinish();
        });
    }
    maybeFinish();
  };

  return {
    close() {
      closed = true;
      maybeFinish();
      return drainPromise;
    },
    enqueue(task) {
      if (failed) return;
      queue.push(task);
      pump();
    },
  };
}

async function extractTarballAsync(tarballPath, packageDirectory) {
  if (globalThis.Bun?.Archive) {
    const extractDir = mkdtempSync(
      join(temporaryRoot, 'plite-release-extract-')
    );
    try {
      const archive = new globalThis.Bun.Archive(
        await globalThis.Bun.file(tarballPath).bytes()
      );
      await archive.extract(extractDir);
      const packageRoot = join(extractDir, 'package');
      const rootEntries = readdirSync(extractDir);
      if (
        rootEntries.length === 1 &&
        rootEntries[0] === 'package' &&
        existsSync(packageRoot)
      ) {
        ensureDirectory(resolve(packageDirectory, '..'));
        rmSync(packageDirectory, { force: true, recursive: true });
        renameSync(packageRoot, packageDirectory);
        rmSync(extractDir, { force: true, recursive: true });
        return;
      }
    } catch {
      // Fall back to system tar below.
    }
    rmSync(extractDir, { force: true, recursive: true });
  }
  ensureDirectory(packageDirectory);
  await runCommandAsync(
    'tar',
    ['-xzf', tarballPath, '-C', packageDirectory, '--strip-components=1'],
    { cwd: repoRoot }
  );
}

async function packAndInstallPackageAsync({
  consumerDirectory,
  packageContract,
  preStagedDir,
  stagedPackDirs,
  tarballDirectory,
}) {
  const packageSourceDirectory = join(repoRoot, packageContract.directory);
  const useStagedPack = Boolean(packageContract.docs);
  const packCwd = useStagedPack
    ? await (preStagedDir ?? stageReadOnlyPackDir(packageSourceDirectory))
    : packageSourceDirectory;
  if (useStagedPack) {
    stagedPackDirs.push(packCwd);
    const stagedPkgJson = readJson(join(packCwd, 'package.json'));
    if (
      typeof stagedPkgJson.scripts?.prepack !== 'string' ||
      !stagedPkgJson.scripts.prepack.includes('build-package-docs.mjs')
    ) {
      throw new Error(
        `${packageContract.directory}: expected scripts.prepack to run build-package-docs.mjs`
      );
    }
  }
  if (useStagedPack && process.env.PLATE_SKIP_PACKAGE_DOCS !== '1') {
    const previousReady = process.env.PLATE_REGISTRY_READY;
    process.env.PLATE_REGISTRY_READY = '1';
    try {
      writePackageDocs(packageContract.name, { packageDir: packCwd });
    } finally {
      if (previousReady === undefined) {
        delete process.env.PLATE_REGISTRY_READY;
      } else {
        process.env.PLATE_REGISTRY_READY = previousReady;
      }
    }
  }
  const packArgs = useStagedPack
    ? [
        '--ignore-scripts',
        'pack',
        '--json',
        '--pack-gzip-level',
        '0',
        '--pack-destination',
        tarballDirectory,
      ]
    : [
        'pack',
        '--json',
        '--pack-gzip-level',
        '0',
        '--pack-destination',
        tarballDirectory,
      ];
  const packResult = await runCommandAsync('pnpm', packArgs, {
    cwd: packCwd,
    ...(useStagedPack
      ? {
          env: {
            PLATE_PACKAGE_DOCS_TARGET_DIR: packCwd,
            PLATE_REGISTRY_READY: '1',
            PLATE_SKIP_PACKAGE_DOCS: '1',
          },
        }
      : {}),
  });
  // pnpm prints the prepack banner to stdout ahead of the JSON.
  const packMetadata = JSON.parse(
    packResult.stdout.slice(packResult.stdout.search(/^\{/m))
  );
  const packageDirectory = join(
    consumerDirectory,
    'node_modules',
    ...packageContract.name.split('/')
  );

  await extractTarballAsync(packMetadata.filename, packageDirectory);
  assertPhysicalDependencyTree(packageDirectory, new Set());
  const files = walkFiles(packageDirectory);

  const packageJson = readJson(join(packageDirectory, 'package.json'));

  if (packageJson.name !== packageContract.name) {
    throw new Error(
      `${packageContract.directory}: expected ${packageContract.name}, found ${String(packageJson.name)}`
    );
  }

  const publicExports = getPublicExports(packageJson).map((packageExport) => {
    if (
      !packageExport.importTarget ||
      packageExport.subpath === './package.json' ||
      !javascriptExtensionPattern.test(packageExport.importTarget)
    ) {
      return { ...packageExport, runtimeExportNames: [] };
    }

    const runtimeMetadata = getEntrypointRuntimeMetadata(
      packageExport.specifier
    );

    if (!runtimeMetadata && packageContract.name in entrypointDags) {
      throw new Error(
        `${packageExport.specifier} is absent from the canonical entrypoint runtime DAG.`
      );
    }

    const targetPath = resolvePackageTarget(
      packageDirectory,
      packageExport.importTarget
    );

    return {
      ...packageExport,
      ...runtimeMetadata,
      runtimeExportNames: parseRuntimeExportNames(
        readFileSync(targetPath, 'utf-8')
      ),
    };
  });

  return {
    files,
    packageContract,
    packageDirectory,
    packageJson,
    publicExports,
  };
}

export async function packConsumer(
  workDirectory,
  packageContracts,
  stagedPackDirs
) {
  const consumerDirectory = join(workDirectory, 'consumer');
  const tarballDirectory = join(workDirectory, 'tarballs');

  ensureDirectory(consumerDirectory);
  ensureDirectory(tarballDirectory);
  ensureDirectory(join(consumerDirectory, 'node_modules'));
  writeJson(join(consumerDirectory, 'package.json'), {
    name: 'plite-release-artifact-consumer',
    private: true,
    type: 'module',
  });

  const packedByName = new Map();
  const nonDocsContracts = packageContracts.filter(
    (packageContract) => !packageContract.docs
  );
  const docsContracts = packageContracts.filter((packageContract) =>
    Boolean(packageContract.docs)
  );

  const nonDocsPromises = nonDocsContracts.map((packageContract) =>
    packAndInstallPackageAsync({
      consumerDirectory,
      packageContract,
      stagedPackDirs,
      tarballDirectory,
    }).then((packed) => {
      packedByName.set(packageContract.name, packed);
    })
  );
  const preStagedByName = new Map(
    docsContracts.map((packageContract) => [
      packageContract.name,
      stageReadOnlyPackDir(join(repoRoot, packageContract.directory)),
    ])
  );

  if (process.env.PLATE_SKIP_PACKAGE_DOCS !== '1' && docsContracts.length > 0) {
    ensureRegistry(join(repoRoot, 'apps', 'www'), { quiet: true });
  }

  const docsPromises = docsContracts.map((packageContract) =>
    packAndInstallPackageAsync({
      consumerDirectory,
      packageContract,
      preStagedDir: preStagedByName.get(packageContract.name),
      stagedPackDirs,
      tarballDirectory,
    }).then((packed) => {
      packedByName.set(packageContract.name, packed);
    })
  );

  await Promise.all([...nonDocsPromises, ...docsPromises]);

  return {
    consumerDirectory,
    packedPackages: packageContracts.map((packageContract) =>
      packedByName.get(packageContract.name)
    ),
  };
}
