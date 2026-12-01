import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { Command } from 'commander';
import { z } from 'zod';

import {
  assertContainedRoot,
  assertNoPathCollisions,
  assertNoSymlinkChain,
  assertSafeRelativePath,
  sha256Hex,
  writeFileAtomic,
} from '../shared/safe-path';
import {
  loadProjectEnv,
  normalizeSourceUrl,
  readRequiredEnvToken,
  secureFetchJson,
} from '../shared/secure-fetch';

const SKILL_NAME_REGEX = /^[a-z0-9][a-z0-9-]*$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/;
const DEFAULT_SKILLS_DIR = '.agents/skills';
const LOCK_FILENAME = '.plate-skills-lock.json';

export const SkillBundleFileSchema = z.object({
  content: z.string(),
  executable: z.boolean().optional(),
  path: z.string().min(1),
  sha256: z.string().regex(SHA256_REGEX, 'Expected 64-character lowercase SHA-256 hex'),
});

export const SkillBundleEntrySchema = z.object({
  description: z.string(),
  files: z.array(SkillBundleFileSchema).min(1),
  name: z.string().regex(SKILL_NAME_REGEX, 'Invalid skill name'),
  version: z.string().min(1),
});

export const SkillBundleV1Schema = z.object({
  bundleHash: z.string().regex(SHA256_REGEX, 'Expected 64-character lowercase SHA-256 hex'),
  skills: z.array(SkillBundleEntrySchema),
  source: z.string().min(1),
  version: z.literal(1),
});

export type SkillBundleV1 = z.infer<typeof SkillBundleV1Schema>;

const SkillsLockEntrySchema = z.object({
  files: z.record(z.string(), z.string()),
  source: z.string().min(1),
  version: z.string().min(1),
});

const SkillsLockV1Schema = z.object({
  skills: z.record(z.string(), SkillsLockEntrySchema),
  version: z.literal(1),
});

type SkillsLockV1 = z.infer<typeof SkillsLockV1Schema>;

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

async function readLockfile(lockPath: string): Promise<SkillsLockV1> {
  try {
    const raw = await fs.readFile(lockPath, 'utf-8');
    return SkillsLockV1Schema.parse(JSON.parse(raw));
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'ENOENT'
    ) {
      return { skills: {}, version: 1 };
    }
    throw new Error(
      `Failed to read skills lockfile at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }
    );
  }
}

async function listLocalFiles(dirPath: string, prefix = ''): Promise<string[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new Error(
        `Refusing symlink inside skill directory: ${path.join(dirPath, entry.name)}`
      );
    }
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listLocalFiles(abs, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }

  return files.sort();
}

function validateBundle(bundle: SkillBundleV1): void {
  const seenSkills = new Set<string>();
  const canonicalSkillDigests: string[] = [];

  for (const skill of bundle.skills) {
    if (seenSkills.has(skill.name)) {
      throw new Error(`Duplicate skill in bundle: ${skill.name}`);
    }
    seenSkills.add(skill.name);

    const relPaths = skill.files.map((file) => assertSafeRelativePath(file.path));
    assertNoPathCollisions(relPaths);

    if (!relPaths.includes('SKILL.md')) {
      throw new Error(`Skill "${skill.name}" is missing required SKILL.md`);
    }

    const fileDigests: string[] = [];
    for (const file of skill.files) {
      const actualHash = sha256Hex(file.content);
      if (actualHash !== file.sha256) {
        throw new Error(
          `SHA-256 checksum mismatch for ${skill.name}/${file.path} (expected ${file.sha256}, got ${actualHash}).`
        );
      }
      fileDigests.push(`${file.path}:${file.sha256}:${file.executable ? '1' : '0'}`);
    }
    fileDigests.sort();
    canonicalSkillDigests.push(`${skill.name}@${skill.version}:${fileDigests.join(',')}`);
  }

  canonicalSkillDigests.sort();
  const expectedBundleHash = sha256Hex(canonicalSkillDigests.join('\n'));
  if (expectedBundleHash !== bundle.bundleHash) {
    throw new Error(
      `Skill bundle hash mismatch (expected ${bundle.bundleHash}, got ${expectedBundleHash}).`
    );
  }
}

async function inspectSkillDirectory(
  targetSkillDir: string,
  expectedFiles: ReadonlyMap<string, string>
): Promise<{ exists: boolean; matches: boolean }> {
  let stats: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stats = await fs.lstat(targetSkillDir);
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'ENOENT'
    ) {
      return { exists: false, matches: false };
    }
    throw error;
  }

  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`Expected directory at ${targetSkillDir}`);
  }

  const localFiles = await listLocalFiles(targetSkillDir);
  if (localFiles.length !== expectedFiles.size) {
    return { exists: true, matches: false };
  }

  for (const rel of localFiles) {
    const expectedHash = expectedFiles.get(rel);
    if (!expectedHash) return { exists: true, matches: false };
    const localContent = await fs.readFile(path.join(targetSkillDir, rel));
    if (sha256Hex(localContent) !== expectedHash) {
      return { exists: true, matches: false };
    }
  }

  return { exists: true, matches: true };
}

async function swapSkillDirectoryAtomically(
  skillsRoot: string,
  skill: SkillBundleV1['skills'][number]
): Promise<void> {
  const targetDir = await assertNoSymlinkChain(skillsRoot, skill.name);
  await fs.mkdir(skillsRoot, { recursive: true });

  const suffix = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const stageDir = path.join(skillsRoot, `.${skill.name}.stage-${suffix}`);
  const backupDir = path.join(skillsRoot, `.${skill.name}.backup-${suffix}`);

  let movedTargetToBackup = false;
  try {
    await fs.mkdir(stageDir, { recursive: true });
    for (const file of skill.files) {
      const dest = await assertNoSymlinkChain(stageDir, file.path);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, file.content, 'utf-8');
      if (file.executable) {
        await fs.chmod(dest, 0o755);
      }
    }

    try {
      await fs.lstat(targetDir);
      await fs.rename(targetDir, backupDir);
      movedTargetToBackup = true;
    } catch (error) {
      if (
        !(
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          (error as { code?: string }).code === 'ENOENT'
        )
      ) {
        throw error;
      }
    }

    await fs.rename(stageDir, targetDir);

    if (movedTargetToBackup) {
      await fs.rm(backupDir, { force: true, recursive: true });
    }
  } catch (error) {
    await fs.rm(stageDir, { force: true, recursive: true }).catch(() => undefined);
    if (movedTargetToBackup) {
      await fs.rename(backupDir, targetDir).catch(() => undefined);
    }
    throw error;
  }
}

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
      skill.files.map((file) => [assertSafeRelativePath(file.path), file.sha256])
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
    .description('Sync coding-agent skills from an authenticated or public skill bundle.');

  skillsCommand
    .command('sync')
    .description('Download and verify a SkillBundleV1 JSON bundle into .agents/skills.')
    .requiredOption('--registry <url>', 'Skill bundle JSON endpoint URL')
    .option('--token-env <name>', 'Environment variable holding the Bearer API token')
    .option('--dir <path>', 'Target skills directory', DEFAULT_SKILLS_DIR)
    .option('--skills <names>', 'Comma-separated subset of skill names to sync')
    .option('--check', 'Exit nonzero when installed skills are missing or out of date')
    .option('--dry-run', 'Show planned skill updates without writing files')
    .option('--cwd <path>', 'Working directory', process.cwd())
    .action(
      async (
        options: Readonly<{
          check?: boolean;
          cwd: string;
          dir: string;
          dryRun?: boolean;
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

        if (options.check && result.changed) {
          process.exitCode = 1;
        }
      }
    );
}
