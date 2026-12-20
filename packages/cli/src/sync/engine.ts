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
import { createUnifiedDiff, mergeThreeWay } from '../shared/unified-diff';
import {
  loadRegistryItem,
  readOptionalComponentsJson,
  readOptionalState,
  readOptionalText,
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
  type UiSyncFileStatus,
  type UiSyncStateV1,
} from './schemas';
import {
  matchesShadcnStrippedLeadingTrivia,
  resolveAliases,
  resolveAtAliasPrefix,
  resolveRegistryTargetPath,
  transformRegistryFileContent,
} from './transform';

const namespaceOf = (spec: string): string | null => {
  const match = /^(@[a-z0-9-]+)\//.exec(spec);
  return match ? match[1] : null;
};

const localMatchesReference = (
  relPath: string,
  localContent: string,
  localHash: string,
  referenceContent: string | null,
  referenceHash: string | null
): boolean =>
  (referenceHash !== null && localHash === referenceHash) ||
  (referenceContent !== null &&
    matchesShadcnStrippedLeadingTrivia(
      relPath,
      localContent,
      referenceContent
    ));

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
  const planned: Array<{
    content: string;
    itemSpecifier: string;
    relPath: string;
    upstreamHash: string;
  }> = [];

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
  const preflightPaths = await Promise.all(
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
    const entry = planned[i];
    const { baseAbs, destAbs, patchAbs, upstreamAbs } = preflightPaths[i];
    const localContent = await readOptionalText(destAbs);
    const localHash = localContent === null ? null : sha256Hex(localContent);
    const recordedBase = existingState?.files[entry.relPath];
    const baseHash = recordedBase?.sha256 ?? null;
    const rawBaseContent = baseHash ? await readOptionalText(baseAbs) : null;
    const baseContent =
      rawBaseContent !== null &&
      baseHash !== null &&
      sha256Hex(rawBaseContent) === baseHash
        ? rawBaseContent
        : null;

    let status: UiSyncFileStatus;
    let diffText = '';
    let patchPath: string | undefined;
    let upstreamPath: string | undefined;

    if (localContent === null || localHash === null) {
      status = 'added';
      if (!dryRun) {
        await writeFileAtomic(destAbs, entry.content);
        await writeFileAtomic(baseAbs, entry.content);
      }
      nextFilesState[entry.relPath] = {
        item: entry.itemSpecifier,
        sha256: entry.upstreamHash,
      };
    } else if (
      localMatchesReference(
        entry.relPath,
        localContent,
        localHash,
        entry.content,
        entry.upstreamHash
      )
    ) {
      status = baseHash === entry.upstreamHash ? 'unchanged' : 'synced';
      if (!dryRun && baseHash !== entry.upstreamHash) {
        await writeFileAtomic(baseAbs, entry.content);
        await fs.rm(upstreamAbs, { force: true }).catch(() => undefined);
        await fs.rm(patchAbs, { force: true }).catch(() => undefined);
      }
      nextFilesState[entry.relPath] = {
        item: entry.itemSpecifier,
        sha256: entry.upstreamHash,
      };
    } else if (baseHash !== null && entry.upstreamHash === baseHash) {
      status = 'unchanged';
      nextFilesState[entry.relPath] = {
        item: entry.itemSpecifier,
        sha256: baseHash,
      };
    } else if (
      baseHash !== null &&
      localMatchesReference(
        entry.relPath,
        localContent,
        localHash,
        baseContent,
        baseHash
      )
    ) {
      status = 'updated';
      if (options.diff) {
        diffText = createUnifiedDiff(
          entry.relPath,
          localContent,
          entry.content
        );
      }
      if (!dryRun) {
        await writeFileAtomic(destAbs, entry.content);
        await writeFileAtomic(baseAbs, entry.content);
        await fs.rm(upstreamAbs, { force: true }).catch(() => undefined);
        await fs.rm(patchAbs, { force: true }).catch(() => undefined);
      }
      nextFilesState[entry.relPath] = {
        item: entry.itemSpecifier,
        sha256: entry.upstreamHash,
      };
    } else {
      const reviewedUpstream = options.accept
        ? await readOptionalText(upstreamAbs)
        : null;
      const canAcceptReviewed =
        Boolean(options.accept) &&
        reviewedUpstream !== null &&
        sha256Hex(reviewedUpstream) === entry.upstreamHash;

      if (canAcceptReviewed) {
        status = 'synced';
        if (!dryRun) {
          await writeFileAtomic(baseAbs, entry.content);
          await fs.rm(upstreamAbs, { force: true }).catch(() => undefined);
          await fs.rm(patchAbs, { force: true }).catch(() => undefined);
        }
        nextFilesState[entry.relPath] = {
          item: entry.itemSpecifier,
          sha256: entry.upstreamHash,
        };
      } else {
        const merged =
          baseContent !== null
            ? mergeThreeWay(baseContent, localContent, entry.content)
            : { ok: false as const };

        if (merged.ok) {
          status = 'merged';
          if (options.diff) {
            diffText = createUnifiedDiff(
              entry.relPath,
              localContent,
              merged.content
            );
          }
          if (!dryRun) {
            await writeFileAtomic(destAbs, merged.content);
            await writeFileAtomic(baseAbs, entry.content);
            await fs.rm(upstreamAbs, { force: true }).catch(() => undefined);
            await fs.rm(patchAbs, { force: true }).catch(() => undefined);
          }
          nextFilesState[entry.relPath] = {
            item: entry.itemSpecifier,
            sha256: entry.upstreamHash,
          };
        } else {
          status = 'review';
          if (baseContent !== null) {
            diffText = createUnifiedDiff(
              entry.relPath,
              baseContent,
              entry.content
            );
          } else if (options.diff) {
            diffText = createUnifiedDiff(
              entry.relPath,
              localContent ?? '',
              entry.content
            );
          }

          upstreamPath = path.relative(cwd, upstreamAbs).replaceAll('\\', '/');
          const hasPatch = baseContent !== null && diffText.length > 0;
          if (hasPatch) {
            patchPath = path.relative(cwd, patchAbs).replaceAll('\\', '/');
          }

          if (!dryRun) {
            await writeFileAtomic(upstreamAbs, entry.content);
            if (hasPatch) {
              await writeFileAtomic(patchAbs, diffText);
            }
          }
        }
      }
    }

    reports.push({
      diff: options.diff ? diffText : undefined,
      item: entry.itemSpecifier,
      path: entry.relPath,
      patchPath,
      status,
      upstreamPath,
    });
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
