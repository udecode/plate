import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { artifactStateRoot, canonicalPath, fingerprint } from '../state';
import {
  acquireArtifactLock,
  type ArtifactLock,
  artifactBatchLockPath,
  releaseArtifactLock,
  releaseArtifactPublicationGates,
  writeDurableFile,
} from './lock';
import {
  acquireArtifactRecoveryGates,
  applyArtifactJournalRecovery,
  artifactBatchFingerprint,
  type ArtifactJournal,
  artifactJournalReferencePath,
  isCurrent,
  readExistingFile,
  recoverArtifactJournal,
  recoverReferencedArtifactJournals,
  writeArtifactJournal,
  writeArtifactJournalReference,
} from './recovery';

export {
  acquireArtifactRecoveryGates,
  isCurrent,
  recoverReferencedArtifactJournals,
};

export type ArtifactWrite = Readonly<{
  content: string;
  path: string;
}>;

export type ReplaceArtifactsOptions = Readonly<{
  afterInstall?: (path: string, index: number) => void;
  /** Test-only process interruption point. */
  interruptAfterInstall?: number;
  /** Test-only interruption before artifacts can be modified. */
  interruptAfterReference?: number;
  removeBackup?: (path: string, index: number) => void;
  requireAbsentMessage?: string;
}>;

class SimulatedArtifactProcessInterruptionError extends Error {
  override name = 'SimulatedArtifactProcessInterruptionError';

  constructor() {
    super('simulated process interruption');
  }
}

export const replaceArtifactsWithResult = (
  artifacts: readonly ArtifactWrite[],
  {
    afterInstall,
    interruptAfterInstall,
    interruptAfterReference,
    removeBackup = (path) => {
      rmSync(path, { force: true });
    },
    requireAbsentMessage,
  }: ReplaceArtifactsOptions = {}
) => {
  if (artifacts.length === 0) return Object.freeze([] as string[]);
  const paths = artifacts.map(({ path }) => resolve(path));

  if (new Set(paths).size !== paths.length) {
    throw new Error('Plate cannot replace the same generated artifact twice.');
  }
  const sortedPaths = [...paths].sort();
  const primaryStateRoot = artifactStateRoot(sortedPaths[0]);
  const canonicalPaths = paths.map(canonicalPath);
  const batchFingerprint = artifactBatchFingerprint(canonicalPaths);
  const journalPath = join(
    primaryStateRoot,
    'transactions',
    `${batchFingerprint}.json`
  );

  mkdirSync(dirname(journalPath), { recursive: true });
  const recovery = acquireArtifactRecoveryGates(paths);
  let lock: ArtifactLock | undefined;

  try {
    lock =
      paths.length === 1
        ? undefined
        : acquireArtifactLock(
            artifactBatchLockPath(primaryStateRoot, batchFingerprint)
          );
    recoverReferencedArtifactJournals(recovery.journals);
    if (!recovery.journals.has(journalPath)) {
      recoverArtifactJournal(journalPath, paths);
    }
    if (requireAbsentMessage && paths.some(existsSync)) {
      throw new Error(requireAbsentMessage);
    }
    // Decide a no-op only while holding every artifact gate. This keeps an
    // unchanged generation serialized with concurrent publishers.
    const existingContents = requireAbsentMessage
      ? paths.map(() => null)
      : paths.map(readExistingFile);

    if (
      artifacts.every(
        ({ content }, index) => existingContents[index] === content
      )
    ) {
      return Object.freeze([] as string[]);
    }
    const token = `${process.pid}-${randomUUID()}`;
    const prepared = artifacts.flatMap((artifact, index) => {
      const existingContent = existingContents[index];

      if (existingContent === artifact.content) return [];
      const path = paths[index];
      const stateRoot = artifactStateRoot(path);
      const artifactKey = fingerprint(canonicalPaths[index]);
      const stagingDirectory = join(stateRoot, 'staging', token);

      return [
        {
          ...artifact,
          backup: join(stagingDirectory, `${artifactKey}.backup`),
          existed: existingContent !== null,
          existingContent,
          path,
          referencePath: artifactJournalReferencePath(
            path,
            stateRoot,
            artifactKey
          ),
          temporary: join(stagingDirectory, `${artifactKey}.generated`),
        },
      ];
    });

    if (prepared.length === 0) return Object.freeze([] as string[]);

    const journal = {
      artifacts: prepared.map(({ backup, existed, path, temporary }) => ({
        backup,
        existed,
        path,
        temporary,
      })),
      phase: 'installing',
      version: 1,
    } satisfies ArtifactJournal;

    // References are harmless until the journal exists. Once it does, every
    // artifact can discover the whole batch before staged bytes or artifacts
    // are modified.
    prepared.forEach(({ referencePath }, index) => {
      writeArtifactJournalReference(referencePath, journalPath);
      if (interruptAfterReference === index) {
        throw new SimulatedArtifactProcessInterruptionError();
      }
    });
    writeArtifactJournal(journalPath, journal);

    try {
      prepared.forEach(({ content, path, temporary }) => {
        mkdirSync(dirname(path), { recursive: true });
        writeDurableFile(temporary, content);
      });
    } catch (error) {
      applyArtifactJournalRecovery(journalPath, journal);
      throw error;
    }

    try {
      prepared.forEach(({ backup, existingContent }) => {
        if (existingContent === null) return;
        const backupTemporary = `${backup}.tmp`;

        try {
          writeDurableFile(backupTemporary, existingContent);
          renameSync(backupTemporary, backup);
        } finally {
          rmSync(backupTemporary, { force: true });
        }
      });
      prepared.forEach(({ path, temporary }, index) => {
        renameSync(temporary, path);
        if (interruptAfterInstall === index) {
          throw new SimulatedArtifactProcessInterruptionError();
        }
        afterInstall?.(path, index);
      });
      writeArtifactJournal(journalPath, { ...journal, phase: 'installed' });
    } catch (error) {
      if (error instanceof SimulatedArtifactProcessInterruptionError) {
        throw error;
      }
      applyArtifactJournalRecovery(journalPath, journal);

      throw error;
    }
    const cleanupErrors: string[] = [];

    prepared.forEach(({ backup }, index) => {
      try {
        removeBackup(backup, index);
      } catch (error) {
        cleanupErrors.push(
          error instanceof Error ? error.message : String(error)
        );
      }
    });
    if (cleanupErrors.length > 0) {
      process.stderr.write(
        `Generated artifacts were committed, but backup cleanup failed: ${cleanupErrors.join('; ')}\n`
      );
    } else {
      rmSync(journalPath, { force: true });
      new Set(prepared.map(({ backup }) => dirname(backup))).forEach(
        (directory) => {
          rmSync(directory, { force: true, recursive: true });
        }
      );
      prepared.forEach(({ referencePath }) => {
        rmSync(referencePath, { force: true });
      });
    }

    return Object.freeze(prepared.map(({ path }) => path));
  } finally {
    if (lock) releaseArtifactLock(lock);
    releaseArtifactPublicationGates(recovery.gates);
  }
};

/**
 * Exported only for atomic rollback proof.
 *
 * @internal
 */
export const replaceArtifacts = (
  artifacts: readonly ArtifactWrite[],
  options: ReplaceArtifactsOptions = {}
) => replaceArtifactsWithResult(artifacts, options).length > 0;
