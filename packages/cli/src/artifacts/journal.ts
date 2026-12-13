import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import {
  artifactStateRoot,
  canonicalPath,
  fingerprint,
  pathFingerprint,
} from '../state';
import {
  acquireArtifactLock,
  acquireArtifactPublicationGates,
  type ArtifactLock,
  artifactBatchLockPath,
  releaseArtifactLock,
  releaseArtifactPublicationGates,
  writeDurableFile,
} from './lock';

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

type ArtifactJournal = Readonly<{
  artifacts: ReadonlyArray<
    Readonly<{
      backup: string;
      existed: boolean;
      path: string;
      temporary: string;
    }>
  >;
  phase: 'installed' | 'installing';
  version: 1;
}>;

type ArtifactJournalReference = Readonly<{
  journalPath: string;
  version: 1;
}>;

class SimulatedArtifactProcessInterruptionError extends Error {
  override name = 'SimulatedArtifactProcessInterruptionError';

  constructor() {
    super('simulated process interruption');
  }
}

const readExistingFile = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

const artifactBatchFingerprint = (canonicalPaths: readonly string[]) =>
  fingerprint([...canonicalPaths].sort().join('\0'));

const artifactJournalReferencePath = (
  artifactPath: string,
  stateRoot = artifactStateRoot(artifactPath),
  artifactKey = pathFingerprint(artifactPath)
) => join(stateRoot, 'artifacts', `${artifactKey}.json`);

const writeArtifactJournal = (path: string, journal: ArtifactJournal) => {
  const temporary = `${path}.${process.pid}-${randomUUID()}.tmp`;

  try {
    writeDurableFile(temporary, `${JSON.stringify(journal)}\n`);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
};

const writeArtifactJournalReference = (
  referencePath: string,
  journalPath: string
) => {
  const temporary = `${referencePath}.${process.pid}-${randomUUID()}.tmp`;

  try {
    writeDurableFile(
      temporary,
      `${JSON.stringify({ journalPath, version: 1 } satisfies ArtifactJournalReference)}\n`
    );
    renameSync(temporary, referencePath);
  } finally {
    rmSync(temporary, { force: true });
  }
};

const readArtifactJournalReference = (referencePath: string) => {
  const raw = readExistingFile(referencePath);

  if (raw === null) return undefined;
  const reference = JSON.parse(raw) as ArtifactJournalReference;

  if (
    reference.version !== 1 ||
    typeof reference.journalPath !== 'string' ||
    !isAbsolute(reference.journalPath)
  ) {
    throw new Error(
      `Invalid Plate artifact journal reference: ${referencePath}`
    );
  }

  return reference;
};

const readArtifactJournal = (
  path: string,
  expectedPaths?: readonly string[]
): ArtifactJournal | undefined => {
  const raw = readExistingFile(path);

  if (raw === null) return undefined;
  const journal = JSON.parse(raw) as ArtifactJournal;
  const actual = journal.artifacts.map((artifact) => artifact.path).sort();
  const expected = expectedPaths ? new Set(expectedPaths) : undefined;

  if (
    journal.version !== 1 ||
    (journal.phase !== 'installed' && journal.phase !== 'installing') ||
    actual.length === 0 ||
    new Set(actual).size !== actual.length ||
    (expected && actual.some((value) => !expected.has(value)))
  ) {
    throw new Error(`Invalid Plate artifact journal: ${path}`);
  }

  return journal;
};

const applyArtifactJournalRecovery = (
  path: string,
  journal: ArtifactJournal
) => {
  const alreadyInstalled =
    journal.phase === 'installed' ||
    journal.artifacts.every(
      ({ backup, existed, path: innerPath, temporary }) =>
        existsSync(innerPath) &&
        !existsSync(temporary) &&
        (!existed || existsSync(backup))
    );

  if (alreadyInstalled) {
    journal.artifacts.forEach(({ backup, temporary }) => {
      rmSync(backup, { force: true });
      rmSync(temporary, { force: true });
    });
  } else {
    journal.artifacts.forEach(
      ({ backup, existed, path: innerPath, temporary }) => {
        rmSync(temporary, { force: true });
        if (existsSync(backup)) {
          renameSync(backup, innerPath);
        } else if (!existed) {
          rmSync(innerPath, { force: true });
        } else if (!existsSync(innerPath)) {
          throw new Error(
            `Cannot recover Plate artifact transaction because both the artifact and backup are missing: ${innerPath}`
          );
        }
      }
    );
  }
  // Remove the journal before its references so a crash after deleting one
  // reference cannot replay rollback against a later writer's new files.
  rmSync(path, { force: true });
  new Set(journal.artifacts.map(({ backup }) => dirname(backup))).forEach(
    (directory) => {
      rmSync(directory, { force: true, recursive: true });
    }
  );
  journal.artifacts.forEach(({ path: artifactPath }) => {
    rmSync(artifactJournalReferencePath(artifactPath), { force: true });
  });
};

const recoverArtifactJournal = (
  path: string,
  expectedPaths: readonly string[]
) => {
  const journal = readArtifactJournal(path, expectedPaths);

  if (!journal) return;
  applyArtifactJournalRecovery(path, journal);
};

export const acquireArtifactRecoveryGates = (
  artifactPaths: readonly string[]
) => {
  let paths = [...new Set(artifactPaths.map((path) => resolve(path)))].sort();

  while (true) {
    const gates = acquireArtifactPublicationGates(paths);

    try {
      const journals = new Map<string, ArtifactJournal>();

      for (const path of paths) {
        const referencePath = artifactJournalReferencePath(path);
        const reference = readArtifactJournalReference(referencePath);

        if (!reference) continue;
        if (journals.has(reference.journalPath)) continue;
        const journal = readArtifactJournal(reference.journalPath);

        // Publication holds this artifact's gate. A missing referenced journal
        // can therefore only belong to a process that died before it made the
        // batch recoverable or changed any artifact.
        if (!journal) {
          rmSync(referencePath, { force: true });
          continue;
        }
        journals.set(reference.journalPath, journal);
      }
      const recoveredPaths = [...journals.values()].flatMap((journal) =>
        journal.artifacts.map(({ path }) => path)
      );
      const nextPaths = [...new Set([...paths, ...recoveredPaths])].sort();

      if (
        nextPaths.length === paths.length &&
        nextPaths.every((path, index) => path === paths[index])
      ) {
        return { gates, journals, paths };
      }
      releaseArtifactPublicationGates(gates);
      paths = nextPaths;
    } catch (error) {
      releaseArtifactPublicationGates(gates);
      throw error;
    }
  }
};

export const recoverReferencedArtifactJournals = (
  journals: ReadonlyMap<string, ArtifactJournal>
) => {
  journals.forEach((journal, journalPath) => {
    applyArtifactJournalRecovery(journalPath, journal);
  });
};

export const isCurrent = (path: string, content: string) =>
  readExistingFile(path) === content;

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
