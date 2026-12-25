import fs from 'node:fs/promises';
import path from 'node:path';

import {
  assertContainedRoot,
  assertNoPathCollisions,
  assertNoSymlinkChainUnderCanonicalRoot,
  sha256Hex,
  writeFileAtomic,
} from '../shared/safe-path';
import { loadProjectEnv } from '../shared/secure-fetch';
import {
  type PlannedSyncFile,
  type PreflightSyncPaths,
  reconcilePlannedFile,
} from './reconcile';
import {
  loadRegistryItem,
  readOptionalComponentsJson,
  readOptionalState,
  resolveItemSource,
} from './registry-source';
import {
  DEFAULT_REVIEW_DIR,
  DEFAULT_STATE_FILE,
  type ShadcnRegistryItem,
  type SyncRegistryOptions,
  type SyncRegistryResult,
  type TrackedItemSource,
  type UiSyncFileReport,
  type UiSyncStateV1,
} from './schemas';
import {
  resolveAliases,
  resolveAtAliasPrefix,
  resolveRegistryTargetPath,
  transformRegistryFileContent,
} from './transform';

const namespaceOf = (spec: string): string | null => {
  const match = /^(@[a-z0-9-]+)\//.exec(spec);
  return match ? match[1] : null;
};

export async function syncRegistryItems(
  options: SyncRegistryOptions
): Promise<SyncRegistryResult> {
  const cwd = await fs.realpath(path.resolve(options.cwd ?? process.cwd()));
  const env = loadProjectEnv(cwd);
  const stateFileOption = options.stateFile ?? DEFAULT_STATE_FILE;
  const stateDir = await assertContainedRoot(
    cwd,
    path.dirname(stateFileOption)
  );
  const statePath = await assertNoSymlinkChainUnderCanonicalRoot(
    stateDir,
    path.basename(stateFileOption)
  );
  const [componentsConfig, atPrefix, baseRoot, reviewRoot, existingState] =
    await Promise.all([
      readOptionalComponentsJson(cwd),
      resolveAtAliasPrefix(cwd),
      assertContainedRoot(
        cwd,
        path.join(path.dirname(stateFileOption), 'base')
      ),
      assertContainedRoot(cwd, options.reviewDir ?? DEFAULT_REVIEW_DIR),
      readOptionalState(statePath),
    ]);

  const requestedItems =
    options.items && options.items.length > 0
      ? [...new Set(options.items)]
      : existingState
        ? [
            ...new Set([
              ...Object.keys(existingState.items ?? {}),
              ...Object.values(existingState.files).map((entry) => entry.item),
            ]),
          ].sort()
        : [];

  if (requestedItems.length === 0) {
    throw new Error(
      'No registry items specified and no tracked items exist in .plate-ui-sync/last-sync.json. Pass item names, for example: plate sync @plate/callout'
    );
  }

  const registrySource =
    options.registry ??
    (options.registryDir
      ? `local:${options.registryDir}`
      : (existingState?.registry ?? 'components.json'));
  const style =
    options.style ?? componentsConfig?.style ?? existingState?.style;

  const nextItemsState: Record<string, TrackedItemSource> = {
    ...existingState?.items,
  };
  const loadedItems: Array<{ item: ShadcnRegistryItem; specifier: string }> =
    [];
  const allRegistryDeps = new Set<string>();
  const seenSpecifiers = new Set<string>(requestedItems);
  let wave = [...requestedItems];

  while (wave.length > 0) {
    const waveResults = await Promise.all(
      wave.map(async (specifier) => {
        const itemSource = resolveItemSource(
          specifier,
          options,
          existingState,
          style
        );
        const item = await loadRegistryItem(specifier, {
          componentsConfig,
          cwd,
          env,
          fetchImpl: options.fetchImpl,
          registry: itemSource.registry,
          registryDir: itemSource.registryDir,
          style: itemSource.style ?? style,
          tokenEnv: options.tokenEnv,
        });
        return { item, itemSource, specifier };
      })
    );

    const nextWave: string[] = [];
    for (const { item, itemSource, specifier } of waveResults) {
      loadedItems.push({ item, specifier });
      nextItemsState[specifier] = itemSource;
      const currentNamespace = namespaceOf(specifier);
      for (const dep of item.registryDependencies ?? []) {
        const depNamespace = namespaceOf(dep);
        if (currentNamespace && depNamespace === currentNamespace) {
          if (!seenSpecifiers.has(dep)) {
            seenSpecifiers.add(dep);
            nextWave.push(dep);
          }
        } else {
          allRegistryDeps.add(dep);
        }
      }
    }
    wave = nextWave;
  }

  const aliases = resolveAliases(componentsConfig, atPrefix);
  const planned: PlannedSyncFile[] = [];

  for (const { item, specifier } of loadedItems) {
    for (const file of item.files) {
      const relPath = resolveRegistryTargetPath(
        file,
        componentsConfig,
        options.dir,
        atPrefix,
        aliases
      );
      const transformed = transformRegistryFileContent(
        file.content,
        componentsConfig,
        aliases
      );
      planned.push({
        content: transformed,
        itemSpecifier: specifier,
        relPath,
        upstreamHash: sha256Hex(transformed),
      });
    }
  }

  // Fail closed on duplicate or colliding target paths across items before writing anything.
  assertNoPathCollisions(planned.map((entry) => entry.relPath));

  // Preflight all target, base, and review symlink checks before writing any byte to disk.
  const preflightPaths: PreflightSyncPaths[] = await Promise.all(
    planned.map(async (entry) => ({
      baseAbs: await assertNoSymlinkChainUnderCanonicalRoot(
        baseRoot,
        entry.relPath
      ),
      destAbs: await assertNoSymlinkChainUnderCanonicalRoot(cwd, entry.relPath),
      patchAbs: await assertNoSymlinkChainUnderCanonicalRoot(
        reviewRoot,
        `${entry.relPath}.patch`
      ),
      upstreamAbs: await assertNoSymlinkChainUnderCanonicalRoot(
        reviewRoot,
        `${entry.relPath}.upstream`
      ),
    }))
  );

  const nextFilesState: UiSyncStateV1['files'] = {
    ...existingState?.files,
  };
  const reports: UiSyncFileReport[] = [];
  const dryRun = Boolean(options.check || options.dryRun);

  for (let i = 0; i < planned.length; i += 1) {
    reports.push(
      await reconcilePlannedFile({
        cwd,
        dryRun,
        entry: planned[i],
        existingState,
        nextFilesState,
        options,
        paths: preflightPaths[i],
      })
    );
  }

  const changed = reports.some(
    (r) =>
      r.status === 'added' ||
      r.status === 'merged' ||
      r.status === 'updated' ||
      r.status === 'review'
  );
  const hasReviews = reports.some((r) => r.status === 'review');

  if (!dryRun) {
    const sortedFiles = Object.fromEntries(
      Object.entries(nextFilesState).sort(([a], [b]) => a.localeCompare(b))
    );
    const sortedItems = Object.fromEntries(
      Object.entries(nextItemsState).sort(([a], [b]) => a.localeCompare(b))
    );
    await writeFileAtomic(
      statePath,
      `${JSON.stringify(
        {
          files: sortedFiles,
          items: sortedItems,
          registry: registrySource,
          ...(style ? { style } : {}),
          version: 1,
        },
        null,
        2
      )}\n`
    );
  }

  return {
    changed,
    files: reports,
    hasReviews,
    items: loadedItems.map(({ specifier }) => specifier),
    registryDependencies: [...allRegistryDeps].sort(),
  };
}
