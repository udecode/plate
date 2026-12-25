import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { artifactStateRoot, fingerprint, pathFingerprint } from '../state';
import {
  acquireArtifactPublicationGates,
  releaseArtifactPublicationGates,
  writeDurableFile,
} from './lock';

export type ArtifactJournal = Readonly<{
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

export const readExistingFile = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

export const artifactBatchFingerprint = (canonicalPaths: readonly string[]) =>
  fingerprint([...canonicalPaths].sort().join('\0'));

export const artifactJournalReferencePath = (
  artifactPath: string,
  stateRoot = artifactStateRoot(artifactPath),
  artifactKey = pathFingerprint(artifactPath)
) => join(stateRoot, 'artifacts', `${artifactKey}.json`);

export const writeArtifactJournal = (
  path: string,
  journal: ArtifactJournal
) => {
  const temporary = `${path}.${process.pid}-${randomUUID()}.tmp`;

  try {
    writeDurableFile(temporary, `${JSON.stringify(journal)}\n`);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
};

export const writeArtifactJournalReference = (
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

export const applyArtifactJournalRecovery = (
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

export const recoverArtifactJournal = (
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
