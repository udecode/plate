import fs from 'node:fs/promises';
import path from 'node:path';

import { sha256Hex, writeFileAtomic } from '../shared/safe-path';
import { createUnifiedDiff, mergeThreeWay } from '../shared/unified-diff';
import { readOptionalText } from './registry-source';
import type {
  SyncRegistryOptions,
  UiSyncFileReport,
  UiSyncFileStatus,
  UiSyncStateV1,
} from './schemas';
import { matchesShadcnStrippedLeadingTrivia } from './transform';

export type PlannedSyncFile = Readonly<{
  content: string;
  itemSpecifier: string;
  relPath: string;
  upstreamHash: string;
}>;

export type PreflightSyncPaths = Readonly<{
  baseAbs: string;
  destAbs: string;
  patchAbs: string;
  upstreamAbs: string;
}>;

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

const clearReviewArtifacts = async (upstreamAbs: string, patchAbs: string) => {
  await fs.rm(upstreamAbs, { force: true }).catch(() => undefined);
  await fs.rm(patchAbs, { force: true }).catch(() => undefined);
};

export async function reconcilePlannedFile(params: {
  cwd: string;
  dryRun: boolean;
  entry: PlannedSyncFile;
  existingState: UiSyncStateV1 | null;
  nextFilesState: UiSyncStateV1['files'];
  options: SyncRegistryOptions;
  paths: PreflightSyncPaths;
}): Promise<UiSyncFileReport> {
  const {
    cwd,
    dryRun,
    entry,
    existingState,
    nextFilesState,
    options,
    paths: { baseAbs, destAbs, patchAbs, upstreamAbs },
  } = params;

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
      await clearReviewArtifacts(upstreamAbs, patchAbs);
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
      diffText = createUnifiedDiff(entry.relPath, localContent, entry.content);
    }
    if (!dryRun) {
      await writeFileAtomic(destAbs, entry.content);
      await writeFileAtomic(baseAbs, entry.content);
      await clearReviewArtifacts(upstreamAbs, patchAbs);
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
        await clearReviewArtifacts(upstreamAbs, patchAbs);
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
          await clearReviewArtifacts(upstreamAbs, patchAbs);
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

  return {
    diff: options.diff ? diffText : undefined,
    item: entry.itemSpecifier,
    path: entry.relPath,
    patchPath,
    status,
    upstreamPath,
  };
}
