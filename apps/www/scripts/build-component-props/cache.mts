import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasComponentDocsPage, type RegistryMetadataFile } from './types.mts';

const moduleDir = dirname(fileURLToPath(import.meta.url));
export const appRoot = resolve(moduleDir, '../..');
export const repoRoot = resolve(appRoot, '../..');
export const mainScriptPath = join(
  appRoot,
  'scripts/build-component-props.mts'
);
export const metadataPath = join(
  appRoot,
  'src/__registry__/registry-metadata.json'
);
export const outputPath = join(
  appRoot,
  'src/generated/component-props-manifest.json'
);
export const defaultCachePath = join(
  appRoot,
  'node_modules/.cache/plate-www/component-props-manifest.json'
);

export const COMPONENT_PROPS_CACHE_SCHEMA_VERSION = 1;

const HELPER_SCRIPT_FILES = [
  'scripts/build-component-props/cache.mts',
  'scripts/build-component-props/extract.mts',
  'scripts/build-component-props/types.mts',
];

const sha256Buffer = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex');

export function computeComponentPropsInputHash({
  appDir = appRoot,
  metadataFile = metadataPath,
  scriptFile = mainScriptPath,
}: {
  appDir?: string;
  metadataFile?: string;
  scriptFile?: string;
} = {}) {
  const metadataRaw = readFileSync(metadataFile, 'utf-8');
  const metadata = JSON.parse(metadataRaw) as RegistryMetadataFile;
  const items = (metadata.registries.base?.items ?? []).filter(
    hasComponentDocsPage
  );
  const tsxRelPaths = new Set<string>();
  for (const item of items) {
    for (const file of item.files ?? []) {
      if (typeof file.path === 'string' && file.path.endsWith('.tsx')) {
        tsxRelPaths.add(file.path);
      }
    }
  }
  const hash = createHash('sha256').update(
    `component-props-manifest:v${COMPONENT_PROPS_CACHE_SCHEMA_VERSION}\0`
  );
  hash.update('script\0').update(readFileSync(scriptFile)).update('\0');
  for (const relHelper of HELPER_SCRIPT_FILES) {
    const absHelper = join(appDir, relHelper);
    if (existsSync(absHelper)) {
      hash
        .update(`helper:${relHelper}\0`)
        .update(readFileSync(absHelper))
        .update('\0');
    }
  }
  hash.update('metadata\0').update(metadataRaw).update('\0');
  for (const relPath of [...tsxRelPaths].toSorted((a, b) =>
    a.localeCompare(b)
  )) {
    const absPath = join(appDir, 'src/registry', relPath);
    hash.update(relPath).update('\0');
    if (existsSync(absPath)) {
      hash.update('1\0').update(readFileSync(absPath)).update('\0');
    } else {
      hash.update('0\0');
    }
  }
  return hash.digest('hex');
}

export function readFreshComponentPropsCache({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
}): { componentCount: number } | null {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return null;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      componentCount?: number;
      inputSha256?: string;
      outputSha256?: string;
      schemaVersion?: number;
    };
    if (
      stamp.schemaVersion !== COMPONENT_PROPS_CACHE_SCHEMA_VERSION ||
      stamp.inputSha256 !== inputSha256 ||
      typeof stamp.outputSha256 !== 'string' ||
      !Number.isInteger(stamp.componentCount)
    ) {
      return null;
    }
    if (sha256Buffer(readFileSync(manifestPath)) !== stamp.outputSha256) {
      return null;
    }
    return { componentCount: stamp.componentCount as number };
  } catch {
    return null;
  }
}

export function writeComponentPropsCache({
  cachePath = defaultCachePath,
  componentCount,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  componentCount: number;
  inputSha256: string;
  manifestPath?: string;
}) {
  if (!existsSync(manifestPath)) return;
  mkdirSync(dirname(cachePath), { recursive: true });
  const tempPath = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(
    tempPath,
    `${JSON.stringify({
      componentCount,
      inputSha256,
      outputSha256: sha256Buffer(readFileSync(manifestPath)),
      schemaVersion: COMPONENT_PROPS_CACHE_SCHEMA_VERSION,
    })}\n`
  );
  renameSync(tempPath, cachePath);
}
