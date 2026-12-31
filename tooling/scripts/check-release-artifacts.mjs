#!/usr/bin/env node

import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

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
  assertPackedRuntimeCoverage,
  createDynamicPool,
  packConsumer,
  PLITE_PACKAGE_BOUNDARY_NAMES,
  PLITE_RELEASE_PACKAGES,
} from './release-artifacts/pack-consumer.mjs';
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
  ensureDirectory,
  getPublicExports,
  nodeBinary,
  removeDirectoryDetached,
  repoRoot,
  resolvePackageTarget,
  resolveReleaseArtifactConcurrency,
  runCommandAsync,
  temporaryRoot,
  typescript5Compiler,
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
import {
  runIntactExternalCorpusSlot,
  stagePackedPackages,
  verifyBareAndNamedDce,
  verifyHeadlessRuntimeIsolation,
  verifyIntactTarballJobs,
  verifyPackageBoundaries,
} from './release-artifacts/verify-modes.mjs';
import { resolveEsbuildStrict } from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

async function checkPackedBrowserBudgets(packedDir, esbuild) {
  const results = await Promise.all(
    Object.entries({
      editorRootPeer: "export { EditorRoot, PlateView } from 'platejs/react';",
      publicDom: "export { mountEditor } from 'platejs/dom';",
      publicReactPeer: "export { Plate, PlateView } from 'platejs/react';",
    }).map(async ([name, surface]) => {
      const { outputFiles } = await esbuild.build({
        absWorkingDir: packedDir,
        bundle: true,
        conditions: ['production', 'browser', 'module', 'import', 'default'],
        define: { 'process.env.NODE_ENV': '"production"' },
        external: name === 'publicDom' ? [] : ['react', 'react-dom'],
        format: 'esm',
        minify: true,
        platform: 'browser',
        splitting: false,
        stdin: {
          contents: `export { createEditor, ParagraphPlugin } from 'platejs'; ${surface}`,
          resolveDir: packedDir,
        },
        target: 'es2022',
        write: false,
      });
      const bytes = gzipSync(outputFiles[0].contents).length;
      if (outputFiles.length !== 1 || bytes > ratchet.maxGzipKiB[name] * 1024) {
        throw new Error(`Packed ${name} exceeds its single-file budget`);
      }
      return `[packed] ${name} ${bytes} B gz`;
    })
  );
  for (const line of results) console.log(line);
}

export {
  MAX_PACKED_LLMS_TXT_BYTES,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_REFERENCE_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MIN_PACKED_README_BYTES,
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
  PLITE_RELEASE_PACKAGES,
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

    const transitivePeerOverlaps = new Set();
    const errors = [];
    const bundles = {};
    let dceError = null;

    if (intactJobsOnly) {
      await verifyIntactTarballJobs({
        errors,
        isolatedConsumerRoot,
        packedPackages,
        stagedDepCache,
      });
      return;
    }

    if (packageBoundariesOnly) {
      await verifyPackageBoundaries({
        concurrency,
        isolatedConsumerRoot,
        packedPackages,
        specifierCache,
        stagedDepCache,
        stagedRoot,
        transitivePeerOverlaps,
      });
      return;
    }

    assertPackedRuntimeCoverage(packedPackages);
    linkConsumerDependencies({ consumerDirectory, packedPackages });

    const sources = createConsumerSources(packedPackages);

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
    pool.enqueue(() =>
      runIntactExternalCorpusSlot({
        errors,
        isolatedConsumerRoot,
        packedPackages,
        stagedDepCache,
      })
    );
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
    if (
      packedPackages.some(({ packageJson }) => packageJson.name === 'platejs')
    ) {
      enqueueFinal('Packed platejs browser budgets', () =>
        checkPackedBrowserBudgets(
          consumerDirectory,
          resolveEsbuildStrict(repoRoot)
        )
      );
    }

    const stagedPackedDirsPromise = stagePackedPackages(
      packedPackages,
      stagedRoot
    );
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

    await verifyHeadlessRuntimeIsolation({
      concurrency,
      isolatedConsumerRoot,
      packedPackages,
      peerProofs,
      peerResults,
      specifierCache,
      stagedDepCache,
      stagedPackedDirs,
      transitivePeerOverlaps,
    });

    await verifyBareAndNamedDce({ bundles, dceError, errors });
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
