import fs from 'node:fs/promises';
import path from 'node:path';

import type { Command } from 'commander';

import {
  assertContainedRoot,
  assertNoSymlinkChain,
  assertSafeRelativePath,
  writeFileAtomic,
} from '../shared/safe-path';
import {
  loadProjectEnv,
  normalizeSourceUrl,
  readRequiredEnvToken,
  secureFetchJson,
} from '../shared/secure-fetch';
import {
  DEFAULT_SKILLS_DIR,
  inspectSkillDirectory,
  LOCK_FILENAME,
  readLockfile,
  SkillBundleEntrySchema,
  SkillBundleFileSchema,
  type SkillBundleV1,
  SkillBundleV1Schema,
  type SkillsLockV1,
  swapSkillDirectoryAtomically,
  validateBundle,
} from './store';

export {
  SkillBundleEntrySchema,
  SkillBundleFileSchema,
  type SkillBundleV1,
  SkillBundleV1Schema,
};

export type SkillSyncStatus = 'added' | 'unchanged' | 'updated';

export type SkillSyncResultEntry = {
  filesCount: number;
  name: string;
  status: SkillSyncStatus;
  version: string;
};

export type SyncSkillsOptions = Readonly<{
  check?: boolean;
  cwd?: string;
  dir?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  registry: string;
  skills?: readonly string[];
  tokenEnv?: string;
}>;

export type SyncSkillsResult = {
  changed: boolean;
  dir: string;
  lockPath: string;
  skills: SkillSyncResultEntry[];
  source: string;
};

export async function syncSkills(
  options: SyncSkillsOptions
): Promise<SyncSkillsResult> {
  const cwd = await fs.realpath(path.resolve(options.cwd ?? process.cwd()));
  const skillsRoot = await assertContainedRoot(
    cwd,
    options.dir ?? DEFAULT_SKILLS_DIR
  );
  const env = loadProjectEnv(cwd);
  const normalizedSource = normalizeSourceUrl(options.registry);

  const headers: Record<string, string> = {};
  if (options.tokenEnv) {
    const token = readRequiredEnvToken(options.tokenEnv, env);
    headers.Authorization = `Bearer ${token}`;
  }

  const bundle = await secureFetchJson(options.registry, {
    fetchImpl: options.fetchImpl,
    headers,
    schema: SkillBundleV1Schema,
  });

  validateBundle(bundle);

  const requestedNames = options.skills
    ? [...new Set(options.skills.map((s) => s.trim()).filter(Boolean))]
    : undefined;
  let selectedSkills = bundle.skills;
  if (requestedNames && requestedNames.length > 0) {
    const byName = new Map(bundle.skills.map((skill) => [skill.name, skill]));
    const missing = requestedNames.filter((name) => !byName.has(name));
    if (missing.length > 0) {
      throw new Error(
        `Requested skill(s) not found in bundle: ${missing.join(', ')}`
      );
    }
    selectedSkills = requestedNames.flatMap((name) => {
      const found = byName.get(name);
      return found ? [found] : [];
    });
  }

  const lockPath = await assertNoSymlinkChain(skillsRoot, LOCK_FILENAME);
  const lock = await readLockfile(lockPath);
  const nextLock: SkillsLockV1 = {
    skills: { ...lock.skills },
    version: 1,
  };

  const results: SkillSyncResultEntry[] = [];
  const toWrite: Array<{
    expectedFiles: ReadonlyMap<string, string>;
    skill: SkillBundleV1['skills'][number];
  }> = [];

  for (const skill of selectedSkills) {
    const targetSkillDir = await assertNoSymlinkChain(skillsRoot, skill.name);
    const lockEntry = lock.skills[skill.name];

    const expectedFiles = new Map(
      skill.files.map((file) => [
        assertSafeRelativePath(file.path),
        file.sha256,
      ])
    );

    const disk = await inspectSkillDirectory(targetSkillDir, expectedFiles);

    if (disk.exists && !lockEntry) {
      throw new Error(
        `Refusing to overwrite existing unowned skill directory "${skill.name}" at ${targetSkillDir}. Remove it first or install it from its owning source.`
      );
    }

    if (lockEntry && lockEntry.source !== normalizedSource) {
      throw new Error(
        `Skill "${skill.name}" is owned by ${lockEntry.source}, not ${normalizedSource}. Refusing to overwrite across registries.`
      );
    }

    const status: SkillSyncStatus = !disk.exists
      ? 'added'
      : disk.matches && lockEntry?.version === skill.version
        ? 'unchanged'
        : 'updated';

    results.push({
      filesCount: skill.files.length,
      name: skill.name,
      status,
      version: skill.version,
    });

    if (status !== 'unchanged') {
      toWrite.push({ expectedFiles, skill });
    }
  }

  const changed = toWrite.length > 0;

  if (!options.check && !options.dryRun && changed) {
    await fs.mkdir(skillsRoot, { recursive: true });
    // Persist the lockfile after each skill swap so a partial failure on a
    // later skill never leaves an already-installed skill unowned on rerun.
    for (const { expectedFiles, skill } of toWrite) {
      await swapSkillDirectoryAtomically(skillsRoot, skill);
      nextLock.skills[skill.name] = {
        files: Object.fromEntries(
          [...expectedFiles.entries()].sort(([a], [b]) => a.localeCompare(b))
        ),
        source: normalizedSource,
        version: skill.version,
      };
      const sortedSkills = Object.fromEntries(
        Object.entries(nextLock.skills).sort(([a], [b]) => a.localeCompare(b))
      );
      await writeFileAtomic(
        lockPath,
        `${JSON.stringify({ skills: sortedSkills, version: 1 }, null, 2)}\n`
      );
    }
  }

  return {
    changed,
    dir: skillsRoot,
    lockPath,
    skills: results,
    source: normalizedSource,
  };
}

export function registerSkillsCommand(program: Command): void {
  const skillsCommand = program
    .command('skills')
    .description(
      'Sync coding-agent skills from an authenticated or public skill bundle.'
    );

  skillsCommand
    .command('sync')
    .description(
      'Download and verify a SkillBundleV1 JSON bundle into .agents/skills.'
    )
    .requiredOption('--registry <url>', 'Skill bundle JSON endpoint URL')
    .option(
      '--token-env <name>',
      'Environment variable holding the Bearer API token'
    )
    .option('--dir <path>', 'Target skills directory', DEFAULT_SKILLS_DIR)
    .option('--skills <names>', 'Comma-separated subset of skill names to sync')
    .option(
      '--check',
      'Exit nonzero when installed skills are missing or out of date'
    )
    .option('--dry-run', 'Show planned skill updates without writing files')
    .option('--json', 'Output machine-readable JSON')
    .option('--cwd <path>', 'Working directory', process.cwd())
    .action(
      async (
        options: Readonly<{
          check?: boolean;
          cwd: string;
          dir: string;
          dryRun?: boolean;
          json?: boolean;
          registry: string;
          skills?: string;
          tokenEnv?: string;
        }>
      ) => {
        const result = await syncSkills({
          check: options.check,
          cwd: options.cwd,
          dir: options.dir,
          dryRun: options.dryRun,
          registry: options.registry,
          skills: options.skills?.split(','),
          tokenEnv: options.tokenEnv,
        });

        if (options.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          const verb = options.check
            ? 'Checked'
            : options.dryRun
              ? 'Would sync'
              : 'Synced';

          process.stdout.write(
            `${verb} ${result.skills.length} skill${result.skills.length === 1 ? '' : 's'} (${result.source})\n`
          );
          for (const skill of result.skills) {
            process.stdout.write(
              `  ${skill.status.padEnd(9)} ${skill.name}@${skill.version} (${skill.filesCount} files)\n`
            );
          }
        }

        if (options.check && result.changed) {
          process.exitCode = 1;
        }
      }
    );
}
