#!/usr/bin/env node

import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';
import {
  entrypointDags,
  getPublicEntrypointRuntimeRows,
  resolvePublicEntrypoint,
} from '../entrypoints/entrypoint-dag.mjs';
import {
  DOCS_DIR,
  listPlateSkillFiles,
  PLATE_SKILL_DIR,
  writePackageDocs,
} from './build-package-docs.mjs';
import {
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
} from './plate-facade-diffs.mjs';
import { createConsumerSources } from './release-artifacts/consumer-sources.mjs';
import {
  verifyIntactExternalCorpusSlotAsync,
  verifyIntactQuickstartAsync,
  verifyIntactV53StarterFixtureAsync,
} from './release-artifacts/intact-tarball-jobs.mjs';
import {
  auditEdgeSafeExports,
  auditInstalledPackage,
  auditPackedPackage,
} from './release-artifacts/package-audit.mjs';
import {
  assertPhysicalDependencyTree,
  collectPublicExportOptionalPeers,
  createPackedHeadlessRuntimeProofs,
  createPackedPublicExportPeerProofs,
  getConsumerBundleExternals,
  linkConsumerDependencies,
  materializeResolvedDependencyClosure,
  printTransitivePeerOverlaps,
} from './release-artifacts/peer-proofs.mjs';
import {
  auditPackedReadme,
  auditPackedSkillBudgets,
  MAX_PACKED_LLMS_TXT_BYTES,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_REFERENCE_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MIN_PACKED_README_BYTES,
} from './release-artifacts/readme-docs-audit.mjs';
import {
  captureProof,
  cloneDirectoryAsync,
  compareStrings,
  ensureDirectory,
  getPublicExports,
  javascriptExtensionPattern,
  nodeBinary,
  normalizeBundle,
  readJson,
  removeDirectoryDetached,
  repoRoot,
  resolvePackageTarget,
  resolveReleaseArtifactConcurrency,
  runCommandAsync,
  runWithConcurrency,
  temporaryRoot,
  typescript5Compiler,
  walkFiles,
  writeJson,
} from './release-artifacts/release-utils.mjs';
import {
  bundleConsumerEntryAsync,
  runTypeScriptConsumer,
  runTypeScriptConsumerAsync,
  verifyIsolatedPackedConsumerAsync,
  verifyPackedCliGenerateAsync,
  writeTypeScriptConfigs,
} from './release-artifacts/runners.mjs';
import {
  collectExternalImports,
  parseRuntimeExportNames,
} from './release-artifacts/specifiers.mjs';

export {
  MAX_PACKED_LLMS_TXT_BYTES,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_REFERENCE_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MIN_PACKED_README_BYTES,
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
  auditEdgeSafeExports,
  auditInstalledPackage,
  auditPackedPackage,
  auditPackedReadme,
  auditPackedSkillBudgets,
  collectExternalImports,
  collectPublicExportOptionalPeers,
  createConsumerSources,
  createPackedHeadlessRuntimeProofs,
  createPackedPublicExportPeerProofs,
  getPublicExports,
  materializeResolvedDependencyClosure,
  parseRuntimeExportNames,
  runTypeScriptConsumer,
  verifyIntactExternalCorpusSlotAsync,
  verifyIntactQuickstartAsync,
  verifyIntactV53StarterFixtureAsync,
};

export const PLITE_RELEASE_PACKAGES = [
  {
    allowedPlateRuntime: ['platejs'],
    directory: 'packages/test',
    name: '@platejs/test',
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

const PLITE_PACKAGE_BOUNDARY_NAMES = new Set(['platejs']);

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

function assertPackedRuntimeCoverage(packedPackages) {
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

function createDynamicPool(concurrency) {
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

async function packConsumer(workDirectory, packageContracts, stagedPackDirs) {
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

async function checkPliteReleaseArtifacts({
  intactJobsOnly = false,
  keep = false,
  packageBoundariesOnly = false,
} = {}) {
  ensureDirectory(temporaryRoot);

  const workDirectory = mkdtempSync(
    join(temporaryRoot, 'plite-release-artifacts-')
  );
  const isolatedConsumerRoot = mkdtempSync(
    join(tmpdir(), 'plite-release-consumers-')
  );
  const concurrency = resolveReleaseArtifactConcurrency();
  const specifierCache = new Map();
  const stagedRoot = join(workDirectory, 'staged-packages');
  const stagedDepCache = {
    baseDir: join(workDirectory, 'staged-deps'),
    entries: new Map(),
  };

  const stagedPackDirs = [];

  try {
    const { consumerDirectory, packedPackages } = await packConsumer(
      workDirectory,
      packageBoundariesOnly
        ? PLITE_RELEASE_PACKAGES.filter(({ name }) =>
            PLITE_PACKAGE_BOUNDARY_NAMES.has(name)
          )
        : PLITE_RELEASE_PACKAGES,
      stagedPackDirs
    );

    const stagePackedPackages = async () => {
      const stagedPackedDirs = new Map();
      await Promise.all(
        packedPackages.map(async (packedPackage) => {
          const stagedDir = join(
            stagedRoot,
            ...packedPackage.packageJson.name.split('/')
          );
          await cloneDirectoryAsync(packedPackage.packageDirectory, stagedDir, {
            skipRelativePaths: new Set([DOCS_DIR, PLATE_SKILL_DIR]),
            symlinkFree: true,
          });
          stagedPackedDirs.set(packedPackage.packageJson.name, stagedDir);
        })
      );
      return stagedPackedDirs;
    };

    const provenHeadlessSpecifiers = new Set();
    const headlessRuntimeIsolationSpecifiers = new Set();
    const transitivePeerOverlaps = new Set();
    const errors = [];
    const bundles = {};
    let dceError = null;
    let sources = null;

    if (intactJobsOnly) {
      await Promise.all([
        captureProof(errors, 'intact-tarball Quickstart consumer', () =>
          verifyIntactQuickstartAsync({
            directory: join(isolatedConsumerRoot, 'intact-quickstart'),
            packedPackages,
            stagedDepCache,
          })
        ),
        captureProof(errors, 'intact-tarball pinned v53 starter fixture', () =>
          verifyIntactV53StarterFixtureAsync({
            directory: join(isolatedConsumerRoot, 'intact-v53-starter'),
            packedPackages,
            stagedDepCache,
          })
        ),
        (async () => {
          try {
            const slotResult = await verifyIntactExternalCorpusSlotAsync({
              directory: join(isolatedConsumerRoot, 'intact-external-corpus'),
              packedPackages,
              stagedDepCache,
            });
            const exportSummary = (slotResult?.exports ?? [])
              .map(
                ({ gzipBytes, name, rawBytes }) =>
                  `${name}=${rawBytes}B raw/${gzipBytes}B gz`
              )
              .join(', ');
            console.log(
              `Verified intact-tarball Phase 2A external corpus (${slotResult?.adaptersChecked ?? 0} adapters${exportSummary ? `: ${exportSummary}` : ''}).`
            );
          } catch (error) {
            errors.push(
              `intact-tarball Phase 2A external corpus slot failed:\n${error instanceof Error ? error.message : String(error)}`
            );
          }
        })(),
      ]);
      if (errors.length > 0) {
        throw new Error(errors.join('\n\n'));
      }
      console.log(
        'Verified intact-tarball Quickstart consumer, pinned v53 starter fixture, and Phase 2A external corpus.'
      );
      return;
    }

    if (packageBoundariesOnly) {
      const peerProofs = createPackedPublicExportPeerProofs(packedPackages, {
        specifierCache,
      });
      const stagedPackedDirs = await stagePackedPackages();
      const peerResults = new Array(peerProofs.length);
      await runWithConcurrency(
        peerProofs,
        concurrency,
        async (proof, index) => {
          peerResults[index] = await verifyIsolatedPackedConsumerAsync({
            ...proof,
            directory: join(isolatedConsumerRoot, `public-export-${index}`),
            packedPackages,
            stagedDepCache,
            stagedPackedDirs,
          });
        }
      );

      for (const result of peerResults) {
        result.transitivePeerOverlaps.forEach((name) =>
          transitivePeerOverlaps.add(name)
        );
      }

      console.log(
        `Verified ${peerProofs.length} exact direct optional-peer closures across every packed Plite and Plate JavaScript export.`
      );
      printTransitivePeerOverlaps(transitivePeerOverlaps);
      return;
    }

    assertPackedRuntimeCoverage(packedPackages);
    linkConsumerDependencies({ consumerDirectory, packedPackages });

    sources = createConsumerSources(packedPackages);

    if (sources.namedImportCount === 0) {
      errors.push('No runtime named exports were found in packed artifacts.');
    }

    writeFileSync(join(consumerDirectory, 'consumer.ts'), sources.types);
    writeFileSync(join(consumerDirectory, 'baseline.mjs'), sources.baseline);
    writeFileSync(join(consumerDirectory, 'bare.mjs'), sources.bare);
    writeFileSync(join(consumerDirectory, 'named.mjs'), sources.named);
    writeFileSync(join(consumerDirectory, 'runtime.mjs'), sources.runtime);
    writeFileSync(join(consumerDirectory, 'ssr.mjs'), sources.ssr);
    writeTypeScriptConfigs(consumerDirectory);

    const cliPackage = packedPackages.find(
      ({ packageJson }) => packageJson.name === '@platejs/cli'
    );
    const cliBinPath = cliPackage
      ? resolvePackageTarget(
          cliPackage.packageDirectory,
          cliPackage.packageJson.bin?.plate ?? './dist/bin.js'
        )
      : null;

    // Start critical-path external child processes immediately while computing
    // peer-proof closures, staging packed trees, and running package audits.
    const pool = createDynamicPool(concurrency);
    const enqueueFinal = (label, run) => {
      pool.enqueue(() => captureProof(errors, label, run));
    };

    enqueueFinal('TypeScript 5 Bundler declaration consumer', () =>
      runTypeScriptConsumerAsync(consumerDirectory, 'tsconfig.bundler.json', {
        command: typescript5Compiler,
      })
    );
    if (cliBinPath) {
      enqueueFinal('intact-tarball pinned v53 starter fixture', () =>
        verifyIntactV53StarterFixtureAsync({
          directory: join(isolatedConsumerRoot, 'intact-v53-starter'),
          packedPackages,
          stagedDepCache,
        })
      );
    }
    pool.enqueue(async () => {
      try {
        const slotResult = await verifyIntactExternalCorpusSlotAsync({
          directory: join(isolatedConsumerRoot, 'intact-external-corpus'),
          packedPackages,
          stagedDepCache,
        });
        const exportSummary = (slotResult?.exports ?? [])
          .map(
            ({ gzipBytes, name, rawBytes }) =>
              `${name}=${rawBytes}B raw/${gzipBytes}B gz`
          )
          .join(', ');
        console.log(
          `Verified intact-tarball Phase 2A external corpus (${slotResult?.adaptersChecked ?? 0} adapters${exportSummary ? `: ${exportSummary}` : ''}).`
        );
      } catch (error) {
        errors.push(
          `intact-tarball Phase 2A external corpus slot failed:\n${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
    enqueueFinal('intact-tarball Quickstart consumer', () =>
      verifyIntactQuickstartAsync({
        directory: join(isolatedConsumerRoot, 'intact-quickstart'),
        packedPackages,
        stagedDepCache,
      })
    );
    enqueueFinal('Node import consumer', () =>
      runCommandAsync(nodeBinary, ['runtime.mjs'], {
        cwd: consumerDirectory,
      })
    );
    if (cliBinPath) {
      enqueueFinal('packed @platejs/cli NodeNext consumer', () =>
        verifyPackedCliGenerateAsync({
          cliBinPath,
          consumerDirectory,
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          name: 'cli-nodenext',
        })
      );
      enqueueFinal('packed @platejs/cli Bundler consumer', () =>
        verifyPackedCliGenerateAsync({
          cliBinPath,
          consumerDirectory,
          module: 'ESNext',
          moduleResolution: 'Bundler',
          name: 'cli-bundler',
        })
      );
    }
    enqueueFinal('NodeNext declaration consumer', () =>
      runTypeScriptConsumerAsync(consumerDirectory, 'tsconfig.nodenext.json')
    );
    enqueueFinal('Bundler declaration consumer', () =>
      runTypeScriptConsumerAsync(consumerDirectory, 'tsconfig.bundler.json')
    );
    enqueueFinal('SSR runtime consumer', () =>
      runCommandAsync(nodeBinary, ['ssr.mjs'], {
        cwd: consumerDirectory,
      })
    );

    const stagedPackedDirsPromise = stagePackedPackages();
    const peerProofs = createPackedPublicExportPeerProofs(packedPackages, {
      specifierCache,
    });
    const peerResults = new Array(peerProofs.length);
    const stagedPackedDirs = await stagedPackedDirsPromise;
    const peerGoMaxProcs = concurrency >= 6 ? '1' : '4';

    const peerProofEntries = peerProofs
      .map((proof, index) => ({ index, proof }))
      .toSorted(
        (left, right) =>
          right.proof.specifiers.length - left.proof.specifiers.length
      );
    for (const { index, proof } of peerProofEntries) {
      pool.enqueue(async () => {
        const proofDirectory = join(
          isolatedConsumerRoot,
          `public-export-${index}`
        );
        peerResults[index] = await verifyIsolatedPackedConsumerAsync({
          ...proof,
          directory: proofDirectory,
          goMaxProcs: peerGoMaxProcs,
          packedPackages,
          stagedDepCache,
          stagedPackedDirs,
        });
      });
    }

    const bundleExternals = getConsumerBundleExternals(
      packedPackages,
      specifierCache
    );
    for (const name of ['baseline', 'bare', 'named']) {
      pool.enqueue(async () => {
        try {
          bundles[name] = await bundleConsumerEntryAsync(
            consumerDirectory,
            `${name}.mjs`,
            bundleExternals
          );
        } catch (error) {
          dceError ??= error;
        }
      });
    }

    for (const packedPackage of packedPackages) {
      errors.push(
        ...auditInstalledPackage({
          files: packedPackage.files,
          packageContract: packedPackage.packageContract,
          packageDirectory: packedPackage.packageDirectory,
          packageJson: packedPackage.packageJson,
          specifierCache,
        }).map((error) => `${packedPackage.packageJson.name}: ${error}`)
      );
    }

    await pool.close();

    for (const [index, proof] of peerProofs.entries()) {
      const result = peerResults[index];

      result.transitivePeerOverlaps.forEach((name) =>
        transitivePeerOverlaps.add(name)
      );
      if (proof.runtime === 'headless') {
        const target = ['react', 'react-dom'].some(
          (name) =>
            proof.requiredOptionalPackages.includes(name) ||
            result.transitivePeerOverlaps.includes(name)
        )
          ? headlessRuntimeIsolationSpecifiers
          : provenHeadlessSpecifiers;

        proof.specifiers.forEach((specifier) => target.add(specifier));
      }
    }

    const expectedHeadlessSpecifiers = getPublicEntrypointRuntimeRows()
      .filter(({ runtime }) => runtime === 'headless')
      .map(({ specifier }) => specifier);

    if (headlessRuntimeIsolationSpecifiers.size > 0) {
      const headlessProofs = createPackedHeadlessRuntimeProofs(packedPackages, {
        specifierCache,
      }).filter(({ specifiers }) =>
        specifiers.some((specifier) =>
          headlessRuntimeIsolationSpecifiers.has(specifier)
        )
      );
      const headlessResults = await runWithConcurrency(
        headlessProofs,
        concurrency,
        (proof, index) =>
          verifyIsolatedPackedConsumerAsync({
            ...proof,
            directory: join(isolatedConsumerRoot, `headless-${index}`),
            packedPackages,
            stagedDepCache,
            stagedPackedDirs,
          })
      );
      for (const [index, proof] of headlessProofs.entries()) {
        const result = headlessResults[index];

        if (
          ['react', 'react-dom'].some(
            (name) =>
              proof.requiredOptionalPackages.includes(name) ||
              result.transitivePeerOverlaps.includes(name)
          )
        ) {
          throw new Error(
            `${proof.specifiers.join(', ')} is classified headless but loads React.`
          );
        }
        proof.specifiers.forEach((specifier) =>
          provenHeadlessSpecifiers.add(specifier)
        );
      }
    }

    const provenHeadless = [...provenHeadlessSpecifiers].sort(compareStrings);

    if (
      JSON.stringify(provenHeadless) !==
      JSON.stringify(expectedHeadlessSpecifiers)
    ) {
      throw new Error(
        `Headless packed proof differs from the canonical DAG. Expected ${expectedHeadlessSpecifiers.join(', ')}; received ${provenHeadless.join(', ')}.`
      );
    }

    await captureProof(errors, 'bare and named DCE', () => {
      if (dceError) throw dceError;

      if (normalizeBundle(bundles.bare) !== normalizeBundle(bundles.baseline)) {
        throw new Error(
          'Unused bare imports did not collapse to the baseline bundle.'
        );
      }

      if (
        normalizeBundle(bundles.named) !== normalizeBundle(bundles.baseline)
      ) {
        throw new Error(
          'Unused named imports did not collapse to the baseline bundle.'
        );
      }
    });
    if (errors.length > 0) {
      throw new Error(errors.join('\n\n'));
    }

    console.log(
      `Verified ${packedPackages.length} packed release packages, ${packedPackages.reduce((count, item) => count + item.publicExports.length, 0)} public subpaths, runtime/declaration export parity, NodeNext/Bundler declarations, package direction, and bare/named DCE.`
    );
    const runtimeCounts = Object.fromEntries(
      ['headless', 'ssr', 'client'].map((runtime) => [
        runtime,
        sources.runtimeRows.filter((row) => row.runtime === runtime).length,
      ])
    );
    console.log(
      `Verified Node import for ${sources.runtimeRows.length} runtime entrypoints, React-free headless execution for ${runtimeCounts.headless}, and DOM-free SSR rendering for ${runtimeCounts.ssr}.`
    );
    console.log(
      `Verified ${peerProofs.length} exact direct optional-peer closures across every packed JavaScript export.`
    );
    printTransitivePeerOverlaps(transitivePeerOverlaps);
  } finally {
    const moveOutOfRepoTmp = (dir, name) => {
      try {
        renameSync(dir, join(isolatedConsumerRoot, name));
      } catch {
        removeDirectoryDetached(dir);
      }
    };
    stagedPackDirs.forEach((dir, index) => {
      moveOutOfRepoTmp(dir, `pack-${index}`);
    });
    if (keep) {
      console.log(`Kept release artifact fixture at ${workDirectory}`);
    } else {
      // Move workDirectory out of repo .tmp synchronously before detached removal
      // so the repo tree is clean immediately without blocking exit on rm -rf.
      moveOutOfRepoTmp(workDirectory, 'work');
    }
    removeDirectoryDetached(isolatedConsumerRoot);
  }
}

const isMainModule = () => {
  const entrypoint = process.argv[1];
  return !!entrypoint && resolve(entrypoint) === fileURLToPath(import.meta.url);
};

if (isMainModule()) {
  try {
    await checkPliteReleaseArtifacts({
      intactJobsOnly: process.argv.includes('--intact-jobs-only'),
      keep: process.argv.includes('--keep'),
      packageBoundariesOnly: process.argv.includes('--package-boundaries-only'),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
