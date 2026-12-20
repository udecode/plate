#!/usr/bin/env node

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
} from './build-package-docs.mjs';
import {
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
} from './plate-facade-diffs.mjs';
import { createConsumerSources } from './release-artifacts/consumer-sources.mjs';
import {
  auditEdgeSafeExports,
  auditInstalledPackage,
  auditPackedPackage,
} from './release-artifacts/package-audit.mjs';
import {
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
  compareStrings,
  ensureDirectory,
  getPublicExports,
  javascriptExtensionPattern,
  normalizeBundle,
  readJson,
  repoRoot,
  resolvePackageTarget,
  resolveReleaseArtifactConcurrency,
  runCommandAsync,
  runWithConcurrency,
  temporaryRoot,
  typescript5Compiler,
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

async function packAndInstallPackageAsync({
  consumerDirectory,
  packageContract,
  tarballDirectory,
}) {
  const packageSourceDirectory = join(repoRoot, packageContract.directory);
  const packResult = await runCommandAsync(
    'pnpm',
    ['pack', '--json', '--pack-destination', tarballDirectory],
    { cwd: packageSourceDirectory }
  );
  // pnpm prints the prepack banner to stdout ahead of the JSON.
  const packMetadata = JSON.parse(
    packResult.stdout.slice(packResult.stdout.search(/^\{/m))
  );
  const packageDirectory = join(
    consumerDirectory,
    'node_modules',
    ...packageContract.name.split('/')
  );

  ensureDirectory(packageDirectory);
  await runCommandAsync(
    'tar',
    [
      '-xzf',
      packMetadata.filename,
      '-C',
      packageDirectory,
      '--strip-components=1',
    ],
    { cwd: repoRoot }
  );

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
    packageContract,
    packageDirectory,
    packageJson,
    publicExports,
  };
}

async function packConsumer(workDirectory, packageContracts) {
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

  if (
    process.env.PLATE_SKIP_PACKAGE_DOCS !== '1' &&
    packageContracts.some((packageContract) => Boolean(packageContract.docs))
  ) {
    ensureRegistry(join(repoRoot, 'apps', 'www'), { quiet: true });
  }

  const packedPackages = await Promise.all(
    packageContracts.map((packageContract) =>
      packAndInstallPackageAsync({
        consumerDirectory,
        packageContract,
        tarballDirectory,
      })
    )
  );

  return {
    consumerDirectory,
    packedPackages,
  };
}

async function checkPliteReleaseArtifacts({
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

  try {
    const { consumerDirectory, packedPackages } = await packConsumer(
      workDirectory,
      packageBoundariesOnly
        ? PLITE_RELEASE_PACKAGES.filter(({ name }) =>
            PLITE_PACKAGE_BOUNDARY_NAMES.has(name)
          )
        : PLITE_RELEASE_PACKAGES
    );
    if (!packageBoundariesOnly) {
      assertPackedRuntimeCoverage(packedPackages);
    }
    const peerProofs = createPackedPublicExportPeerProofs(packedPackages, {
      specifierCache,
    });
    const provenHeadlessSpecifiers = new Set();
    const headlessRuntimeIsolationSpecifiers = new Set();
    const transitivePeerOverlaps = new Set();

    const peerResults = await runWithConcurrency(
      peerProofs,
      concurrency,
      (proof, index) =>
        verifyIsolatedPackedConsumerAsync({
          ...proof,
          directory: join(isolatedConsumerRoot, `public-export-${index}`),
          packedPackages,
        })
    );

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

    if (packageBoundariesOnly) {
      console.log(
        `Verified ${peerProofs.length} exact direct optional-peer closures across every packed Plite and Plate JavaScript export.`
      );
      printTransitivePeerOverlaps(transitivePeerOverlaps);
      return;
    }

    const headlessProofs = createPackedHeadlessRuntimeProofs(packedPackages, {
      specifierCache,
    }).filter(({ specifiers }) =>
      specifiers.some((specifier) =>
        headlessRuntimeIsolationSpecifiers.has(specifier)
      )
    );
    const expectedHeadlessSpecifiers = getPublicEntrypointRuntimeRows()
      .filter(({ runtime }) => runtime === 'headless')
      .map(({ specifier }) => specifier);
    const headlessResults = await runWithConcurrency(
      headlessProofs,
      concurrency,
      (proof, index) =>
        verifyIsolatedPackedConsumerAsync({
          ...proof,
          directory: join(isolatedConsumerRoot, `headless-${index}`),
          packedPackages,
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

    const provenHeadless = [...provenHeadlessSpecifiers].sort(compareStrings);

    if (
      JSON.stringify(provenHeadless) !==
      JSON.stringify(expectedHeadlessSpecifiers)
    ) {
      throw new Error(
        `Headless packed proof differs from the canonical DAG. Expected ${expectedHeadlessSpecifiers.join(', ')}; received ${provenHeadless.join(', ')}.`
      );
    }

    linkConsumerDependencies({ consumerDirectory, packedPackages });
    const errors = [];

    for (const packedPackage of packedPackages) {
      errors.push(
        ...auditInstalledPackage({
          packageContract: packedPackage.packageContract,
          packageDirectory: packedPackage.packageDirectory,
          packageJson: packedPackage.packageJson,
          specifierCache,
        }).map((error) => `${packedPackage.packageJson.name}: ${error}`)
      );
    }

    const sources = createConsumerSources(packedPackages);
    const bundleExternals = getConsumerBundleExternals(
      packedPackages,
      specifierCache
    );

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
    const bundles = {};
    const finalTasks = [
      {
        label: 'NodeNext declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.nodenext.json'
          ),
      },
      {
        label: 'Bundler declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.bundler.json'
          ),
      },
      {
        label: 'TypeScript 5 Bundler declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.bundler.json',
            { command: typescript5Compiler }
          ),
      },
      {
        label: 'Node import consumer',
        run: () =>
          runCommandAsync(process.execPath, ['runtime.mjs'], {
            cwd: consumerDirectory,
          }),
      },
      {
        label: 'SSR runtime consumer',
        run: () =>
          runCommandAsync(process.execPath, ['ssr.mjs'], {
            cwd: consumerDirectory,
          }),
      },
      ...(cliBinPath
        ? [
            {
              label: 'packed @platejs/cli NodeNext consumer',
              run: () =>
                verifyPackedCliGenerateAsync({
                  cliBinPath,
                  consumerDirectory,
                  module: 'NodeNext',
                  moduleResolution: 'NodeNext',
                  name: 'cli-nodenext',
                }),
            },
            {
              label: 'packed @platejs/cli Bundler consumer',
              run: () =>
                verifyPackedCliGenerateAsync({
                  cliBinPath,
                  consumerDirectory,
                  module: 'ESNext',
                  moduleResolution: 'Bundler',
                  name: 'cli-bundler',
                }),
            },
          ]
        : []),
      ...['baseline', 'bare', 'named'].map((name) => ({
        label: null,
        run: async () => {
          bundles[name] = await bundleConsumerEntryAsync(
            consumerDirectory,
            `${name}.mjs`,
            bundleExternals
          );
        },
      })),
    ];

    let dceError = null;
    await runWithConcurrency(finalTasks, concurrency, async (task) => {
      if (task.label) {
        await captureProof(errors, task.label, task.run);
        return;
      }
      try {
        await task.run();
      } catch (error) {
        dceError ??= error;
      }
    });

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
    if (keep) {
      console.log(`Kept release artifact fixture at ${workDirectory}`);
    } else {
      rmSync(workDirectory, { force: true, recursive: true });
    }
    rmSync(isolatedConsumerRoot, { force: true, recursive: true });
  }
}

const isMainModule = () => {
  const entrypoint = process.argv[1];
  return !!entrypoint && resolve(entrypoint) === fileURLToPath(import.meta.url);
};

if (isMainModule()) {
  try {
    await checkPliteReleaseArtifacts({
      keep: process.argv.includes('--keep'),
      packageBoundariesOnly: process.argv.includes('--package-boundaries-only'),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
