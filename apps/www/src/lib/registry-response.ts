import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  getPlateRegistryStyle,
  type PLATE_DEFAULT_REGISTRY_STYLE,
  servesLucideIcons,
} from './plate-registry-styles';
import { restoreLucideIcons } from './registry-icon-placeholder';
import {
  mergeRegistryOverlay,
  normalizeRegistryPayload,
  type RegistryPayload,
  serializeRegistryPayload,
} from './registry-payload';

const ITEM_FILE_REGEX = /^[a-z0-9-]+\.json$/;

type RegistryManifest = {
  canonical: typeof PLATE_DEFAULT_REGISTRY_STYLE;
  combinations: Array<{ files: string[]; style: string }>;
  generation: string;
  payloads: Record<string, string>;
};

type RegistryGeneration = {
  generation: string;
  manifestSha256: string;
};

type RegistryMetadata = {
  generation: string;
};

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

async function readText(filePath: string) {
  try {
    return await fs.readFile(
      /* turbopackIgnore: true */
      filePath,
      'utf-8'
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function parseJson<T>(source: string, filePath: string) {
  try {
    return JSON.parse(source) as T;
  } catch {
    throw new Error(`Invalid generated registry JSON: ${filePath}`);
  }
}

type GenerationCacheEntry = {
  manifest: RegistryManifest;
  marker: RegistryGeneration;
  markerSource: string;
  payloads: Map<string, RegistryPayload>;
};

const generationCache = new Map<string, GenerationCacheEntry>();

async function readGeneration(root: string): Promise<GenerationCacheEntry> {
  const markerPath = path.join(root, 'src/__registry__/generation.json');
  const markerSource = await readText(markerPath);

  if (!markerSource) {
    throw new Error('Registry generation metadata is missing.');
  }

  const cached = generationCache.get(root);

  if (cached && cached.markerSource === markerSource) {
    return cached;
  }

  const metadataPath = path.join(
    root,
    'src/__registry__/registry-metadata.json'
  );
  const manifestPath = path.join(
    root,
    'src/__registry__/overlays/manifest.json'
  );
  const [metadataSource, manifestSource] = await Promise.all([
    readText(metadataPath),
    readText(manifestPath),
  ]);

  if (!metadataSource || !manifestSource) {
    throw new Error('Registry generation metadata is missing.');
  }

  const marker = parseJson<RegistryGeneration>(markerSource, markerPath);
  const metadata = parseJson<RegistryMetadata>(metadataSource, metadataPath);
  const manifest = parseJson<RegistryManifest>(manifestSource, manifestPath);

  if (
    marker.generation !== manifest.generation ||
    marker.generation !== metadata.generation ||
    marker.manifestSha256 !== sha256(manifestSource)
  ) {
    throw new Error('Registry generation metadata does not match.');
  }

  const entry: GenerationCacheEntry = {
    manifest,
    marker,
    markerSource,
    payloads: new Map(),
  };

  if (generationCache.size > 16) generationCache.clear();
  generationCache.set(root, entry);

  return entry;
}

async function readVerifiedPayload({
  cacheEntry,
  filePath,
  key,
}: {
  cacheEntry: GenerationCacheEntry;
  filePath: string;
  key: string;
}) {
  const expected = cacheEntry.manifest.payloads[key];

  if (!expected) return null;

  const cached = cacheEntry.payloads.get(key);

  if (cached) return cached;

  const source = await readText(filePath);
  if (!source) {
    throw new Error(`Registry manifest lists a missing payload: ${key}`);
  }
  if (sha256(source) !== expected) {
    throw new Error(`Registry payload does not match its generation: ${key}`);
  }

  const parsed = parseJson<RegistryPayload>(source, filePath);

  cacheEntry.payloads.set(key, parsed);

  return parsed;
}

function getCombination(
  manifest: RegistryManifest,
  style: string
): { files: string[]; style: string } | null {
  if (style === manifest.canonical) return { files: [], style };

  return manifest.combinations.find((entry) => entry.style === style) ?? null;
}

async function readStyledPayload({
  cacheEntry,
  fileName,
  root,
  style,
}: {
  cacheEntry: GenerationCacheEntry;
  fileName: string;
  root: string;
  style: string;
}) {
  const canonical = await readVerifiedPayload({
    cacheEntry,
    filePath: path.join(root, 'public/r', fileName),
    key: `r/${fileName}`,
  });

  if (!canonical) return null;

  const combination = getCombination(cacheEntry.manifest, style);
  if (!combination) {
    throw new Error(`Registry manifest has no style: ${style}`);
  }
  if (!combination.files.includes(fileName)) return canonical;

  const overlay = await readVerifiedPayload({
    cacheEntry,
    filePath: path.join(root, 'src/__registry__/overlays', style, fileName),
    key: `overlays/${style}/${fileName}`,
  });

  if (!overlay) {
    throw new Error(
      `Registry manifest lists a missing overlay: ${style}/${fileName}`
    );
  }

  return mergeRegistryOverlay(canonical, overlay, fileName);
}

export async function createRegistryResponse({
  directory,
  fileName,
  origin,
  root = process.cwd(),
  style,
}: {
  directory: 'r' | 'rd';
  fileName: string;
  origin: string;
  root?: string;
  style: string;
}) {
  const registryStyle = getPlateRegistryStyle(style);

  if (!registryStyle || !ITEM_FILE_REGEX.test(fileName)) return null;

  const cacheEntry = await readGeneration(root);
  const normalizedStyle = `${registryStyle.base}-${registryStyle.style}`;

  if (
    fileName !== 'registry.json' &&
    !cacheEntry.manifest.payloads[`r/${fileName}`]
  ) {
    return null;
  }

  const payload = await readStyledPayload({
    cacheEntry,
    fileName,
    root,
    style: normalizedStyle,
  });

  if (!payload) {
    throw new Error(`Registry manifest has no canonical payload: ${fileName}`);
  }

  const neutral = normalizeRegistryPayload(
    servesLucideIcons(style) ? restoreLucideIcons(payload) : payload,
    'https://platejs.org/r'
  );

  const isBetaOrigin = (() => {
    try {
      return new URL(origin).hostname.startsWith('beta.');
    } catch {
      return false;
    }
  })();

  return serializeRegistryPayload(neutral, `${origin}/${directory}/${style}`, {
    ...(isBetaOrigin ? { platejsTag: 'beta' } : {}),
  });
}
