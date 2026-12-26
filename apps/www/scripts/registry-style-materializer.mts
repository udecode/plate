import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_REGISTRY_BASES,
  PLATE_REGISTRY_STYLE_NAMES,
  type PlateRegistryBase,
  type PlateRegistryStyleName,
} from '@/lib/plate-registry-styles';

import {
  findRegistryStyleMarkers,
  getCommonRegistryStyleMarkers,
  normalizeServedRegistryImports,
  type RegistryStyleMaps,
  transformAsChildForUiSdk,
  transformRegistryStyleSource,
} from './registry-style-transform.mts';
import type { RegistryTransformCache } from './registry-transform-cache.mts';

type RegistryFilePayload = {
  content?: string;
  path?: string;
  [key: string]: unknown;
};

export type RegistryPayload = {
  files?: RegistryFilePayload[];
  items?: RegistryPayload[];
  name?: string;
  [key: string]: unknown;
};

const SOURCE_FILE_REGEX = /\.[cm]?[jt]sx?$/;

async function readPayloads(directory: string) {
  const directoryEntries = await fs.readdir(directory);
  const fileNames = directoryEntries
    .filter((fileName) => fileName.endsWith('.json'))
    .sort();
  const entries = await Promise.all(
    fileNames.map(async (fileName) => [
      fileName,
      JSON.parse(
        await fs.readFile(path.join(directory, fileName), 'utf-8')
      ) as RegistryPayload,
    ])
  );

  return new Map(entries as Array<[string, RegistryPayload]>);
}

async function writePayload(
  directory: string,
  fileName: string,
  payload: RegistryPayload
) {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, fileName),
    `${JSON.stringify(payload, null, 2)}\n`
  );
}

function payloadsEqual(left: RegistryPayload, right: RegistryPayload) {
  if (left === right) return true;

  return JSON.stringify(left) === JSON.stringify(right);
}

type MaterializerMemo = {
  asChildMemo: Map<string, string>;
  importMemo: Map<string, string>;
  styleHashes: Map<string, string>;
  styleMemo: Map<string, string>;
  transformCache?: RegistryTransformCache;
};

function createMaterializerMemo(
  styleMaps: RegistryStyleMaps,
  transformCache?: RegistryTransformCache
): MaterializerMemo {
  const styleHashes = new Map<string, string>();
  for (const [style, map] of Object.entries(styleMaps)) {
    styleHashes.set(
      style,
      createHash('sha256')
        .update(JSON.stringify(map))
        .digest('hex')
        .slice(0, 16)
    );
  }

  return {
    asChildMemo: new Map(),
    importMemo: new Map(),
    styleHashes,
    styleMemo: new Map(),
    transformCache,
  };
}

function runServedImportNormalization({
  content,
  filePath,
  memo,
}: {
  content: string;
  filePath: string;
  memo?: MaterializerMemo;
}) {
  if (!content.includes('@/registry/')) return content;
  if (!memo) return normalizeServedRegistryImports(content, filePath);

  const memHit = memo.importMemo.get(content);
  if (memHit !== undefined) return memHit;

  const result = normalizeServedRegistryImports(content, filePath);
  memo.importMemo.set(content, result);
  return result;
}

async function runStyleTransform({
  commonMarkers,
  memo,
  source,
  styleKey,
  styleMap,
}: {
  commonMarkers: ReadonlySet<string>;
  memo?: MaterializerMemo;
  source: string;
  styleKey?: string;
  styleMap: Record<string, string>;
}) {
  if (!memo) {
    return transformRegistryStyleSource({ commonMarkers, source, styleMap });
  }

  const hasMarkers = findRegistryStyleMarkers(source).length > 0;
  const memKey = hasMarkers ? `${styleKey ?? ''}\0${source}` : `\0${source}`;
  const memHit = memo.styleMemo.get(memKey);
  if (memHit !== undefined) return memHit;

  const cache = memo.transformCache;
  let diskKey: string | null = null;
  if (cache && (hasMarkers || source.includes('cn-'))) {
    const namespace = hasMarkers
      ? `style:${styleKey ?? ''}:${memo.styleHashes.get(styleKey ?? '') ?? ''}`
      : 'style:install-only';
    diskKey = cache.hashKey(namespace, source);
    const diskHit = cache.get(diskKey);
    if (diskHit !== undefined) {
      memo.styleMemo.set(memKey, diskHit);
      return diskHit;
    }
  }

  const result = await transformRegistryStyleSource({
    commonMarkers,
    source,
    styleMap,
  });
  memo.styleMemo.set(memKey, result);
  if (cache && diskKey) cache.set(diskKey, result);
  return result;
}

async function runUiSdkAsChildTransform({
  content,
  filePath,
  memo,
}: {
  content: string;
  filePath: string;
  memo?: MaterializerMemo;
}) {
  if (!content.includes('asChild')) return content;
  if (!memo) return transformAsChildForUiSdk(content, filePath);

  const memHit = memo.asChildMemo.get(content);
  if (memHit !== undefined) return memHit;

  const cache = memo.transformCache;
  const diskKey = cache ? cache.hashKey('ui-sdk-aschild', content) : null;
  if (cache && diskKey) {
    const diskHit = cache.get(diskKey);
    if (diskHit !== undefined) {
      memo.asChildMemo.set(content, diskHit);
      return diskHit;
    }
  }

  const result = await transformAsChildForUiSdk(content, filePath);
  memo.asChildMemo.set(content, result);
  if (cache && diskKey) cache.set(diskKey, result);
  return result;
}

export async function transformRegistryPayload({
  commonMarkers,
  memo,
  payload,
  styleKey,
  styleMap,
  uiSdkAsChild = false,
}: {
  commonMarkers: ReadonlySet<string>;
  memo?: MaterializerMemo;
  payload: RegistryPayload;
  styleKey?: string;
  styleMap: Record<string, string>;
  uiSdkAsChild?: boolean;
}): Promise<RegistryPayload> {
  let filesChanged = false;
  let nextFiles = payload.files;

  if (payload.files) {
    const mappedFiles: RegistryFilePayload[] = [];
    for (const file of payload.files) {
      if (
        typeof file.content !== 'string' ||
        typeof file.path !== 'string' ||
        !SOURCE_FILE_REGEX.test(file.path)
      ) {
        mappedFiles.push(file);
        continue;
      }

      let content = await runStyleTransform({
        commonMarkers,
        memo,
        source: file.content,
        styleKey,
        styleMap,
      });

      if (uiSdkAsChild && file.path.endsWith('.tsx')) {
        content = await runUiSdkAsChildTransform({
          content,
          filePath: file.path,
          memo,
        });
      }

      content = runServedImportNormalization({
        content,
        filePath: file.path,
        memo,
      });

      if (content === file.content) {
        mappedFiles.push(file);
      } else {
        filesChanged = true;
        mappedFiles.push({ ...file, content });
      }
    }
    if (filesChanged) nextFiles = mappedFiles;
  }

  let itemsChanged = false;
  let nextItems = payload.items;

  if (payload.items) {
    const mappedItems: RegistryPayload[] = [];
    for (const item of payload.items) {
      const transformedItem = await transformRegistryPayload({
        commonMarkers,
        memo,
        payload: item,
        styleKey,
        styleMap,
        uiSdkAsChild,
      });
      if (transformedItem !== item) itemsChanged = true;
      mappedItems.push(transformedItem);
    }
    if (itemsChanged) nextItems = mappedItems;
  }

  if (!filesChanged && !itemsChanged) return payload;

  return {
    ...payload,
    files: nextFiles,
    items: nextItems,
  };
}

export function mergeRegistryProviderOverlay(
  canonicalRegistry: RegistryPayload,
  providerRegistry: RegistryPayload
) {
  const providerItems = new Map(
    providerRegistry.items?.map((item) => [item.name, item])
  );

  return {
    ...canonicalRegistry,
    items: canonicalRegistry.items?.map(
      (item) => providerItems.get(item.name) ?? item
    ),
  };
}

export function createSparseRegistryIndexOverlay(
  canonicalRegistry: RegistryPayload,
  registry: RegistryPayload
) {
  const canonicalItems = new Map(
    canonicalRegistry.items?.map((item) => [item.name, item])
  );
  const changedItems = registry.items?.filter((item) => {
    const canonicalItem = canonicalItems.get(item.name);

    return !canonicalItem || !payloadsEqual(canonicalItem, item);
  });

  if (!changedItems || changedItems.length === 0) return null;

  return { ...registry, items: changedItems };
}

async function createRegistryView({
  base,
  canonicalBase,
  canonicalPayloads,
  commonMarkers,
  memo,
  providerPayloads,
  style,
  styleMaps,
}: {
  base: PlateRegistryBase;
  canonicalBase: PlateRegistryBase;
  canonicalPayloads: Map<string, RegistryPayload>;
  commonMarkers: ReadonlySet<string>;
  memo: MaterializerMemo;
  providerPayloads?: Map<string, RegistryPayload>;
  style: PlateRegistryStyleName;
  styleMaps: RegistryStyleMaps;
}) {
  const uiSdkAsChild = base === 'ui-sdk';
  const view = new Map<string, RegistryPayload>();
  for (const [fileName, payload] of canonicalPayloads) {
    view.set(
      fileName,
      await transformRegistryPayload({
        commonMarkers,
        memo,
        payload,
        styleKey: style,
        styleMap: styleMaps[style],
        uiSdkAsChild,
      })
    );
  }

  if (base === canonicalBase || !providerPayloads) return view;

  for (const [fileName, payload] of providerPayloads) {
    const transformed = await transformRegistryPayload({
      commonMarkers,
      memo,
      payload,
      styleKey: style,
      styleMap: styleMaps[style],
      uiSdkAsChild,
    });

    if (fileName === 'registry.json') {
      const registry = view.get(fileName);
      if (!registry) throw new Error('Canonical registry index is missing');
      view.set(fileName, mergeRegistryProviderOverlay(registry, transformed));
    } else {
      view.set(fileName, transformed);
    }
  }

  return view;
}

export async function materializeRegistryStyles({
  canonicalBase = PLATE_DEFAULT_REGISTRY_BASE,
  canonicalDir,
  canonicalRawDir,
  overlayDir,
  providerRawDirs,
  styleMaps,
  transformCache,
}: {
  canonicalBase?: PlateRegistryBase;
  canonicalDir: string;
  canonicalRawDir: string;
  overlayDir: string;
  providerRawDirs: Partial<Record<PlateRegistryBase, string>>;
  styleMaps: RegistryStyleMaps;
  transformCache?: RegistryTransformCache;
}) {
  const canonicalPayloads = await readPayloads(canonicalRawDir);
  const providerPayloadsByBase = new Map<
    PlateRegistryBase,
    Map<string, RegistryPayload>
  >();

  for (const [base, rawDir] of Object.entries(providerRawDirs) as Array<
    [PlateRegistryBase, string]
  >) {
    providerPayloadsByBase.set(base, await readPayloads(rawDir));
  }

  const commonMarkers = getCommonRegistryStyleMarkers(styleMaps);
  const memo = createMaterializerMemo(styleMaps, transformCache);
  const canonical = await createRegistryView({
    base: canonicalBase,
    canonicalBase,
    canonicalPayloads,
    commonMarkers,
    memo,
    style: 'nova',
    styleMaps,
  });

  await fs.rm(canonicalDir, { force: true, recursive: true });
  await fs.rm(overlayDir, { force: true, recursive: true });

  await Promise.all(
    [...canonical].map(([fileName, payload]) =>
      writePayload(canonicalDir, fileName, payload)
    )
  );

  const combinations: Array<{
    files: string[];
    style: `${PlateRegistryBase}-${PlateRegistryStyleName}`;
  }> = [];

  for (const base of PLATE_REGISTRY_BASES) {
    for (const style of PLATE_REGISTRY_STYLE_NAMES) {
      if (base === canonicalBase && style === 'nova') continue;

      const key = `${base}-${style}` as const;
      const view = await createRegistryView({
        base,
        canonicalBase,
        canonicalPayloads,
        commonMarkers,
        memo,
        providerPayloads: providerPayloadsByBase.get(base),
        style,
        styleMaps,
      });
      const changedFiles: string[] = [];
      const writes: Array<Promise<void>> = [];

      for (const [fileName, payload] of view) {
        const canonicalPayload = canonical.get(fileName);
        if (!canonicalPayload) {
          throw new Error(`Canonical registry payload is missing: ${fileName}`);
        }

        const overlayPayload =
          fileName === 'registry.json'
            ? createSparseRegistryIndexOverlay(canonicalPayload, payload)
            : payloadsEqual(canonicalPayload, payload)
              ? null
              : payload;

        if (!overlayPayload) continue;

        changedFiles.push(fileName);
        writes.push(
          writePayload(path.join(overlayDir, key), fileName, overlayPayload)
        );
      }
      await Promise.all(writes);

      combinations.push({ files: changedFiles.sort(), style: key });
    }
  }

  await fs.mkdir(overlayDir, { recursive: true });

  return { canonical, combinations };
}
