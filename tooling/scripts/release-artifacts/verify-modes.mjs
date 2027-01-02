import { join } from 'node:path';

import { getPublicEntrypointRuntimeRows } from '../../entrypoints/entrypoint-dag.mjs';
import { DOCS_DIR, PLATE_SKILL_DIR } from '../build-package-docs.mjs';
import {
  verifyIntactExternalCorpusSlotAsync,
  verifyIntactQuickstartAsync,
  verifyIntactV53StarterFixtureAsync,
} from './intact-tarball-jobs.mjs';
import {
  createPackedHeadlessRuntimeProofs,
  createPackedPublicExportPeerProofs,
  printTransitivePeerOverlaps,
} from './peer-proofs.mjs';
import {
  captureProof,
  cloneDirectoryAsync,
  compareStrings,
  normalizeBundle,
  runWithConcurrency,
} from './release-utils.mjs';
import { verifyIsolatedPackedConsumerAsync } from './runners.mjs';

export async function stagePackedPackages(packedPackages, stagedRoot) {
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
}

export async function runIntactExternalCorpusSlot({
  errors,
  isolatedConsumerRoot,
  packedPackages,
  stagedDepCache,
}) {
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
}

export async function verifyIntactTarballJobs({
  errors,
  isolatedConsumerRoot,
  packedPackages,
  stagedDepCache,
}) {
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
    runIntactExternalCorpusSlot({
      errors,
      isolatedConsumerRoot,
      packedPackages,
      stagedDepCache,
    }),
  ]);
  if (errors.length > 0) {
    throw new Error(errors.join('\n\n'));
  }
  console.log(
    'Verified intact-tarball Quickstart consumer, pinned v53 starter fixture, and Phase 2A external corpus.'
  );
}

export async function verifyPackageBoundaries({
  concurrency,
  isolatedConsumerRoot,
  packedPackages,
  specifierCache,
  stagedDepCache,
  stagedRoot,
  transitivePeerOverlaps,
}) {
  const peerProofs = createPackedPublicExportPeerProofs(packedPackages, {
    specifierCache,
  });
  const stagedPackedDirs = await stagePackedPackages(
    packedPackages,
    stagedRoot
  );
  const peerResults = new Array(peerProofs.length);
  await runWithConcurrency(peerProofs, concurrency, async (proof, index) => {
    peerResults[index] = await verifyIsolatedPackedConsumerAsync({
      ...proof,
      directory: join(isolatedConsumerRoot, `public-export-${index}`),
      packedPackages,
      stagedDepCache,
      stagedPackedDirs,
    });
  });

  for (const result of peerResults) {
    result.transitivePeerOverlaps.forEach((name) =>
      transitivePeerOverlaps.add(name)
    );
  }

  console.log(
    `Verified ${peerProofs.length} exact direct optional-peer closures across every packed Plite and Plate JavaScript export.`
  );
  printTransitivePeerOverlaps(transitivePeerOverlaps);
}

export async function verifyHeadlessRuntimeIsolation({
  concurrency,
  isolatedConsumerRoot,
  packedPackages,
  peerProofs,
  peerResults,
  specifierCache,
  stagedDepCache,
  stagedPackedDirs,
  transitivePeerOverlaps,
}) {
  const provenHeadlessSpecifiers = new Set();
  const headlessRuntimeIsolationSpecifiers = new Set();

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
}

export function verifyBareAndNamedDce({ bundles, dceError, errors }) {
  return captureProof(errors, 'bare and named DCE', () => {
    if (dceError) throw dceError;

    if (normalizeBundle(bundles.bare) !== normalizeBundle(bundles.baseline)) {
      throw new Error(
        'Unused bare imports did not collapse to the baseline bundle.'
      );
    }

    if (normalizeBundle(bundles.named) !== normalizeBundle(bundles.baseline)) {
      throw new Error(
        'Unused named imports did not collapse to the baseline bundle.'
      );
    }
  });
}
