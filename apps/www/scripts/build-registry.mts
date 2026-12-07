import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { type Registry, registrySchema } from 'shadcn/schema';

import { PLATE_CREATE_EDITORS } from '@/lib/plate-create';
import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_DEFAULT_REGISTRY_STYLE,
  PLATE_REGISTRY_BASES,
  PLATE_REGISTRY_STYLE_NAMES,
  type PlateRegistryBase,
} from '@/lib/plate-registry-styles';
import {
  type RegistryPayload,
  serializeRegistryPayload,
} from '@/lib/registry-payload';
import { createRegistryResponse } from '@/lib/registry-response';
import { createPlateRegistry } from '@/registry/registry';
import { PLATE_REGISTRY_VARIANT_ITEM_NAMES } from '@/registry/registry-variants';

import {
  CREATE_PREVIEW_DIR,
  writeCreatePreviewTrees,
} from './create-preview-trees.mts';
import { serveIconPlaceholders, toServedIcons } from './icon-placeholders.mts';
import {
  acquireRegistryBuildLock,
  createRegistryGeneration,
  fingerprintRegistryDirectory,
  publishRegistryGeneration,
  recoverRegistryBuildLock,
  releaseRegistryBuildLock,
} from './registry-build-publication.mts';
import {
  getRegistryBuildTargets,
  getRegistryStageTargets,
  REGISTRY_HOMEPAGE,
  REGISTRY_PUBLIC_TARGET,
} from './registry-build-targets.mts';
import { createRegistryIndexSource } from './registry-index.mts';
import {
  createDeriveRegistryDependenciesCache,
  type DeriveRegistryDependenciesOptions,
  deriveRegistryDependencies,
} from './registry-package-dependencies.mts';
import { materializeRegistryStyles } from './registry-style-materializer.mts';
import { loadRegistryStyleMaps } from './registry-style-transform.mts';
import {
  SHADCN_STYLE_SOURCE_COMMIT,
  verifyVendoredShadcn,
} from './vendored-shadcn.mts';

const REGISTRY_SOURCE_PREFIX = 'src/';
const root = process.cwd();
const buildRoot = path.join(root, '.registry-build');
const sourceRoot = path.join(root, 'src/registry');

const sha256 = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

const REGISTRY_INPUT_SCHEMA_VERSION = 1;

async function computeRegistryInputSha256({
  servedRegistries,
  sourceIdentity,
  sourceRegistries,
}: {
  servedRegistries: Record<PlateRegistryBase, Registry>;
  sourceIdentity: string;
  sourceRegistries: Record<PlateRegistryBase, Registry>;
}) {
  const referencedSourceFiles = new Set<string>([
    path.join(sourceRoot, 'styles/provenance.json'),
  ]);

  for (const registry of [
    ...Object.values(sourceRegistries),
    ...Object.values(servedRegistries),
  ]) {
    for (const item of registry.items) {
      for (const file of item.files ?? []) {
        referencedSourceFiles.add(
          path.join(sourceRoot, file.path.replace(/^src\/registry\//, ''))
        );
      }
    }
  }

  for (const style of PLATE_REGISTRY_STYLE_NAMES) {
    referencedSourceFiles.add(
      path.join(sourceRoot, `styles/style-${style}.css`)
    );
  }

  const allInputPaths = [...referencedSourceFiles].sort((left, right) =>
    left.localeCompare(right, 'en')
  );

  const [packageJsonRaw, fileHashes] = await Promise.all([
    readFile(path.join(root, 'package.json'), 'utf-8'),
    Promise.all(
      allInputPaths.map(async (filePath) => [
        path.relative(root, filePath),
        sha256(await readFile(filePath)),
      ])
    ),
  ]);
  const packageJson = JSON.parse(packageJsonRaw) as {
    dependencies?: Record<string, string>;
  };

  return sha256(
    JSON.stringify({
      fileHashes,
      schemaVersion: REGISTRY_INPUT_SCHEMA_VERSION,
      shadcnVersion: packageJson.dependencies?.shadcn ?? null,
      sourceIdentity,
    })
  );
}

async function isTrackedRegistryFresh({
  inputSha256,
  sourceRegistries,
}: {
  inputSha256: string;
  sourceRegistries: Record<PlateRegistryBase, Registry>;
}) {
  const markerPath = path.join(root, 'src/__registry__/generation.json');
  const metadataPath = path.join(
    root,
    'src/__registry__/registry-metadata.json'
  );
  const indexPath = path.join(root, 'src/__registry__/index.tsx');
  const publicDir = path.join(
    root,
    `public/${REGISTRY_PUBLIC_TARGET.directory}`
  );
  const publicRegistryPath = path.join(publicDir, 'registry.json');

  const [markerRaw, metadataRaw, indexRaw, publicRegistryRaw, publicEntries] =
    await Promise.all([
      readFile(markerPath, 'utf-8').catch(() => null),
      readFile(metadataPath, 'utf-8').catch(() => null),
      readFile(indexPath, 'utf-8').catch(() => null),
      readFile(publicRegistryPath, 'utf-8').catch(() => null),
      readdir(publicDir).catch(() => null),
    ]);

  if (
    !markerRaw ||
    !metadataRaw ||
    !indexRaw ||
    !publicRegistryRaw ||
    !publicEntries
  ) {
    return false;
  }

  let marker: {
    generation?: string;
    inputSha256?: string;
  };
  let metadata: {
    generation?: string;
    registries?: Record<PlateRegistryBase, Registry>;
  };
  let publicRegistry: RegistryPayload;

  try {
    marker = JSON.parse(markerRaw);
    metadata = JSON.parse(metadataRaw);
    publicRegistry = JSON.parse(publicRegistryRaw);
  } catch {
    return false;
  }

  if (
    !marker.generation ||
    marker.inputSha256 !== inputSha256 ||
    metadata.generation !== marker.generation ||
    JSON.stringify(metadata.registries) !== JSON.stringify(sourceRegistries)
  ) {
    return false;
  }

  if (
    indexRaw !==
    createRegistryIndexSource(
      sourceRegistries[PLATE_DEFAULT_REGISTRY_BASE],
      marker.generation
    )
  ) {
    return false;
  }

  const publicFiles = publicEntries
    .filter((fileName) => fileName.endsWith('.json'))
    .sort();
  const expectedFiles = [
    'registry.json',
    ...(publicRegistry.items ?? []).map((item) => `${item.name}.json`),
  ].sort();

  if (JSON.stringify(publicFiles) !== JSON.stringify(expectedFiles)) {
    return false;
  }

  return marker.generation;
}

async function isPublishedRegistryFresh({
  inputSha256,
  sourceIdentity,
  sourceRegistries,
}: {
  inputSha256: string;
  sourceIdentity: string;
  sourceRegistries: Record<PlateRegistryBase, Registry>;
}) {
  const markerPath = path.join(root, 'src/__registry__/generation.json');
  const manifestPath = path.join(
    root,
    'src/__registry__/overlays/manifest.json'
  );
  const metadataPath = path.join(
    root,
    'src/__registry__/registry-metadata.json'
  );
  const indexPath = path.join(root, 'src/__registry__/index.tsx');
  const publicDir = path.join(
    root,
    `public/${REGISTRY_PUBLIC_TARGET.directory}`
  );
  const overlayDir = path.join(root, 'src/__registry__/overlays');

  const [markerRaw, manifestRaw, metadataRaw, indexRaw] = await Promise.all([
    readFile(markerPath, 'utf-8').catch(() => null),
    readFile(manifestPath, 'utf-8').catch(() => null),
    readFile(metadataPath, 'utf-8').catch(() => null),
    readFile(indexPath, 'utf-8').catch(() => null),
  ]);

  if (!markerRaw || !manifestRaw || !metadataRaw || !indexRaw) return false;

  let marker: {
    generation?: string;
    inputSha256?: string;
    manifestSha256?: string;
  };
  let manifest: {
    generation?: string;
    payloads?: Record<string, string>;
  };
  let metadata: {
    generation?: string;
  };

  try {
    marker = JSON.parse(markerRaw);
    manifest = JSON.parse(manifestRaw);
    metadata = JSON.parse(metadataRaw);
  } catch {
    return false;
  }

  if (
    !marker.generation ||
    marker.inputSha256 !== inputSha256 ||
    marker.manifestSha256 !== sha256(manifestRaw) ||
    manifest.generation !== marker.generation ||
    metadata.generation !== marker.generation ||
    !manifest.payloads
  ) {
    return false;
  }

  if (
    indexRaw !==
    createRegistryIndexSource(
      sourceRegistries[PLATE_DEFAULT_REGISTRY_BASE],
      marker.generation
    )
  ) {
    return false;
  }

  const [publicHashes, overlayHashes] = await Promise.all([
    fingerprintRegistryDirectory(publicDir).catch(() => null),
    fingerprintRegistryDirectory(overlayDir).catch(() => null),
  ]);

  if (!publicHashes || !overlayHashes) return false;

  const entries: Array<[string, string]> = [];

  for (const [fileName, hash] of Object.entries(publicHashes)) {
    entries.push([`${REGISTRY_PUBLIC_TARGET.directory}/${fileName}`, hash]);
  }
  for (const [fileName, hash] of Object.entries(overlayHashes)) {
    if (fileName === 'manifest.json') continue;
    entries.push([`overlays/${fileName}`, hash]);
  }

  const actualPayloads = Object.fromEntries(
    entries.sort(([left], [right]) => left.localeCompare(right, 'en'))
  );

  if (
    JSON.stringify(actualPayloads) !== JSON.stringify(manifest.payloads) ||
    createRegistryGeneration(actualPayloads, sourceIdentity) !==
      marker.generation
  ) {
    return false;
  }

  return marker.generation;
}

async function exists(filePath: string) {
  try {
    await access(filePath, constants.F_OK);

    return true;
  } catch {
    return false;
  }
}

async function writeJson(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function sanitizeRegistry(registry: Registry): Registry {
  return {
    ...registry,
    items: registry.items
      .filter((item) => item.meta?.registry !== false)
      .map((item) => ({
        ...item,
        files: item.files?.map((file) => ({
          ...file,
          path: `${REGISTRY_SOURCE_PREFIX}registry/${file.path}`,
        })),
      })),
  };
}

function createRawRegistry(
  registry: Registry,
  kind: 'canonical' | 'provider-overlay'
) {
  const sourceItems =
    kind === 'canonical'
      ? registry.items
      : registry.items.filter((item) =>
          PLATE_REGISTRY_VARIANT_ITEM_NAMES.has(item.name)
        );

  return registrySchema.parse(
    sanitizeRegistry({ ...registry, items: sourceItems })
  );
}

function buildShadcn(registryFile: string, outputDir: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      'pnpm',
      ['exec', 'shadcn', 'build', registryFile, '--output', outputDir],
      { stdio: 'inherit' }
    );

    console.info(
      `pnpm exec shadcn build ${registryFile} --output ${outputDir}`
    );
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            signal
              ? `Registry build exited with signal ${signal}`
              : `Registry build exited with code ${code}`
          )
        );
      }
    });
  });
}

async function serializeCanonicalDirectory({
  sourceDir,
  targetBaseUrl,
  targetDir,
}: {
  sourceDir: string;
  targetBaseUrl: string;
  targetDir: string;
}) {
  const directoryEntries = await readdir(sourceDir);
  const fileNames = directoryEntries
    .filter((fileName) => fileName.endsWith('.json'))
    .sort();

  await mkdir(targetDir, { recursive: true });
  for (const fileName of fileNames) {
    const payload = JSON.parse(
      await readFile(path.join(sourceDir, fileName), 'utf-8')
    ) as RegistryPayload;
    await writeJson(
      path.join(targetDir, fileName),
      serializeRegistryPayload(payload, targetBaseUrl)
    );
  }
}

async function getPayloadHashes(stageDir: string) {
  const stage = getRegistryStageTargets(stageDir);
  const entries: Array<[string, string]> = [];

  const hashes = await fingerprintRegistryDirectory(stage.publicDir);

  for (const [fileName, hash] of Object.entries(hashes)) {
    entries.push([`${REGISTRY_PUBLIC_TARGET.directory}/${fileName}`, hash]);
  }

  const overlayHashes = await fingerprintRegistryDirectory(stage.overlayDir);
  for (const [fileName, hash] of Object.entries(overlayHashes)) {
    if (fileName === 'manifest.json') continue;
    entries.push([`overlays/${fileName}`, hash]);
  }

  return Object.fromEntries(
    entries.sort(([left], [right]) => left.localeCompare(right, 'en'))
  );
}

async function validateStagedGeneration(stageDir: string) {
  const stage = getRegistryStageTargets(stageDir);
  const publicEntries = await readdir(stage.publicDir);
  const publicFiles = publicEntries
    .filter((fileName) => fileName.endsWith('.json'))
    .sort();

  const registry = JSON.parse(
    await readFile(path.join(stage.publicDir, 'registry.json'), 'utf-8')
  ) as RegistryPayload;
  const expectedFiles = [
    'registry.json',
    ...(registry.items ?? []).map((item) => `${item.name}.json`),
  ].sort();

  if (JSON.stringify(publicFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('Registry public root is missing an indexed payload.');
  }

  const manifest = JSON.parse(
    await readFile(path.join(stage.overlayDir, 'manifest.json'), 'utf-8')
  ) as {
    combinations: Array<{ files: string[]; style: string }>;
    payloads: Record<string, string>;
  };
  const expectedStyles = PLATE_REGISTRY_BASES.flatMap((base) =>
    PLATE_REGISTRY_STYLE_NAMES.map((style) => `${base}-${style}`)
  ).filter((style) => style !== PLATE_DEFAULT_REGISTRY_STYLE);

  if (
    JSON.stringify(manifest.combinations.map(({ style }) => style).sort()) !==
    JSON.stringify(expectedStyles.sort())
  ) {
    throw new Error('Registry manifest does not contain every style.');
  }

  for (const combination of manifest.combinations) {
    for (const fileName of combination.files) {
      if (!manifest.payloads[`overlays/${combination.style}/${fileName}`]) {
        throw new Error(
          `Registry manifest has no hash for ${combination.style}/${fileName}.`
        );
      }
    }
  }

  const routeStyles = [
    ...PLATE_REGISTRY_BASES.flatMap((base) =>
      PLATE_REGISTRY_STYLE_NAMES.map((style) => `${base}-${style}`)
    ),
    'new-york',
    'new-york-v4',
  ];
  for (const directory of ['r', 'rd'] as const) {
    for (const style of routeStyles) {
      const response = await createRegistryResponse({
        directory,
        fileName: 'registry.json',
        origin:
          directory === 'r' ? 'https://platejs.org' : 'http://localhost:3000',
        root: stageDir,
        style,
      });

      if (!response) {
        throw new Error(
          `Registry response validation failed: ${directory}/${style}`
        );
      }
    }
  }
}

async function pathsEqual(staged: string, destination: string) {
  if (!(await exists(destination))) return false;
  const [stagedStat, destinationStat] = await Promise.all([
    stat(staged),
    stat(destination),
  ]);

  if (stagedStat.isDirectory() !== destinationStat.isDirectory()) return false;
  if (stagedStat.isDirectory()) {
    const [stagedHash, destinationHash] = await Promise.all([
      fingerprintRegistryDirectory(staged),
      fingerprintRegistryDirectory(destination),
    ]);

    return JSON.stringify(stagedHash) === JSON.stringify(destinationHash);
  }

  const [stagedSource, destinationSource] = await Promise.all([
    readFile(staged),
    readFile(destination),
  ]);

  return stagedSource.equals(destinationSource);
}

async function assertFresh(
  targets: Array<{ destination: string; staged: string }>
) {
  const stale: string[] = [];

  for (const target of targets) {
    if (!(await pathsEqual(target.staged, target.destination))) {
      stale.push(path.relative(root, target.destination));
    }
  }

  if (stale.length > 0) {
    throw new Error(
      `Generated registry output is stale:\n${stale
        .map((filePath) => `- ${filePath}`)
        .join('\n')}\nRun pnpm --filter www build:registry.`
    );
  }
}

function getRecoverToken() {
  const argument = process.argv.find((value) =>
    value.startsWith('--recover-lock=')
  );

  if (argument) return argument.slice('--recover-lock='.length);
  const index = process.argv.indexOf('--recover-lock');

  return index === -1 ? null : (process.argv[index + 1] ?? '');
}

const recoverToken = getRecoverToken();
if (recoverToken !== null) {
  if (!recoverToken) throw new Error('--recover-lock requires an owner token.');
  await recoverRegistryBuildLock({ buildRoot, token: recoverToken });
  console.info(`Recovered registry build lock ${recoverToken}.`);
  process.exit(0);
}

const checkOnly =
  process.argv.includes('--check') ||
  process.env.PLATE_WWW_REGISTRY_CHECK === '1';
const skipOverlays =
  checkOnly &&
  process.argv.includes('--skip-overlays') &&
  process.env.PLATE_WWW_REGISTRY_CHECK !== '1';
const previewOnly = process.argv.includes('--create-preview-only');
await verifyVendoredShadcn();
const deriveCache = createDeriveRegistryDependenciesCache();
const deriveRegistries = (
  transformSource?: DeriveRegistryDependenciesOptions['transformSource']
) =>
  Object.fromEntries(
    PLATE_REGISTRY_BASES.map((base) => [
      base,
      deriveRegistryDependencies(
        createPlateRegistry(REGISTRY_HOMEPAGE, { base }),
        { cache: deriveCache, sourceRoot, transformSource }
      ),
    ])
  ) as Record<PlateRegistryBase, Registry>;
const sourceRegistries = deriveRegistries();
const servedRegistries = deriveRegistries(toServedIcons);
const sourceIdentity = sha256(
  JSON.stringify({
    registries: sourceRegistries,
    servedRegistries,
    shadcnStyleCommit: SHADCN_STYLE_SOURCE_COMMIT,
  })
);
const inputSha256 = await computeRegistryInputSha256({
  servedRegistries,
  sourceIdentity,
  sourceRegistries,
});
const build = await acquireRegistryBuildLock({ buildRoot, sourceIdentity });

try {
  // Always ensure the gitignored /create preview trees match current inputs so
  // fresh or persistent worktrees never compile stale preview modules.
  const previewOutDir = path.join(root, CREATE_PREVIEW_DIR);
  const previewStampPath = path.join(buildRoot, 'create-preview.sha256');
  const previewGeneratorSha256 = sha256(
    await readFile(path.join(root, 'scripts/create-preview-trees.mts'))
  );
  const previewInputSha256 = sha256(`${inputSha256}:${previewGeneratorSha256}`);
  const previewStamp = await readFile(previewStampPath, 'utf-8').catch(
    () => null
  );

  if (
    previewStamp?.trim() !== previewInputSha256 ||
    !(await exists(path.join(previewOutDir, 'index.js')))
  ) {
    console.info('Writing the /create preview trees...');
    await writeCreatePreviewTrees({
      editors: PLATE_CREATE_EDITORS.map(({ name }) => name),
      outDir: previewOutDir,
      registries: sourceRegistries,
      sourceRoot,
    });
    await writeFile(previewStampPath, `${previewInputSha256}\n`);
  }

  if (previewOnly) {
    console.info('Registry /create preview trees are fresh.');
  } else {
    const freshGeneration =
      (await isPublishedRegistryFresh({
        inputSha256,
        sourceIdentity,
        sourceRegistries,
      })) ||
      (skipOverlays
        ? await isTrackedRegistryFresh({
            inputSha256,
            sourceRegistries,
          })
        : false);

    if (freshGeneration) {
      console.info(`Registry generation ${freshGeneration} is fresh.`);
    } else if (skipOverlays) {
      throw new Error(
        'Generated registry output is stale:\n- src/__registry__/generation.json\nRun pnpm --filter www build:registry.'
      );
    } else {
      const buildTargets = getRegistryBuildTargets(build.stageDir);
      const stage = getRegistryStageTargets(build.stageDir);

      for (const target of buildTargets) {
        const rawRegistry = createRawRegistry(
          servedRegistries[target.base],
          target.kind
        );

        console.info(`Building neutral ${target.base} registry source...`);
        await writeJson(target.registryFile, rawRegistry);
        await buildShadcn(target.registryFile, target.outputDir);
        await serveIconPlaceholders(target.outputDir);
      }

      console.info('Materializing neutral provider and style overlays...');
      const canonicalTarget = buildTargets.find(
        (target) => target.kind === 'canonical'
      );
      if (!canonicalTarget) {
        throw new Error('Missing canonical registry build target.');
      }
      const providerRawDirs = Object.fromEntries(
        buildTargets
          .filter((target) => target.kind === 'provider-overlay')
          .map((target) => [target.base, target.outputDir])
      ) as Partial<Record<PlateRegistryBase, string>>;
      const { canonical, combinations } = await materializeRegistryStyles({
        canonicalBase: canonicalTarget.base,
        canonicalDir: stage.canonicalDir,
        canonicalRawDir: canonicalTarget.outputDir,
        overlayDir: stage.overlayDir,
        providerRawDirs,
        styleMaps: await loadRegistryStyleMaps(),
      });

      await serializeCanonicalDirectory({
        sourceDir: stage.canonicalDir,
        targetBaseUrl: REGISTRY_PUBLIC_TARGET.baseUrl,
        targetDir: stage.publicDir,
      });

      const payloads = await getPayloadHashes(build.stageDir);
      const generation = createRegistryGeneration(payloads, sourceIdentity);
      await writeJson(stage.metadataFile, {
        generation,
        registries: sourceRegistries,
      });
      await mkdir(path.dirname(stage.previewIndexFile), { recursive: true });
      await writeFile(
        stage.previewIndexFile,
        createRegistryIndexSource(
          sourceRegistries[PLATE_DEFAULT_REGISTRY_BASE],
          generation
        )
      );

      const manifestPath = path.join(stage.overlayDir, 'manifest.json');
      await writeJson(manifestPath, {
        canonical: PLATE_DEFAULT_REGISTRY_STYLE,
        combinations,
        generation,
        itemCount: canonical.size - 1,
        payloads,
        shadcnStyleCommit: SHADCN_STYLE_SOURCE_COMMIT,
      });
      const markerFile = path.join(
        build.stageDir,
        'src/__registry__/generation.json'
      );
      await writeJson(markerFile, {
        generation,
        inputSha256,
        manifestSha256: sha256(await readFile(manifestPath, 'utf-8')),
      });
      await validateStagedGeneration(build.stageDir);

      const trackedTargets = [
        {
          destination: path.join(
            root,
            `public/${REGISTRY_PUBLIC_TARGET.directory}`
          ),
          staged: stage.publicDir,
        },
        {
          destination: path.join(
            root,
            'src/__registry__/registry-metadata.json'
          ),
          staged: stage.metadataFile,
        },
        {
          destination: path.join(root, 'src/__registry__/index.tsx'),
          staged: stage.previewIndexFile,
        },
      ];
      const overlayTarget = {
        destination: path.join(root, 'src/__registry__/overlays'),
        staged: stage.overlayDir,
      };
      const marker = {
        destination: path.join(root, 'src/__registry__/generation.json'),
        staged: markerFile,
      };

      if (checkOnly) {
        await assertFresh([...trackedTargets, marker]);
        // Materialize gitignored style overlays on demand after tracked outputs
        // pass freshness checks so fresh checkouts and CI builds have them on disk.
        if (
          !(await pathsEqual(overlayTarget.staged, overlayTarget.destination))
        ) {
          await publishRegistryGeneration({
            targets: [overlayTarget],
            token: build.lock.token,
          });
        }
        console.info(`Registry generation ${generation} is fresh.`);
      } else {
        await publishRegistryGeneration({
          marker,
          targets: [...trackedTargets, overlayTarget],
          token: build.lock.token,
        });
        console.info(
          `Published registry generation ${generation} with ${canonical.size} canonical payloads.`
        );
      }
    }
  }
} finally {
  await releaseRegistryBuildLock(build);
}
