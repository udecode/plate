import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import {
  assertNoPathCollisions,
  assertNoSymlinkChain,
  assertSafeRelativePath,
  isEnoentError,
  sha256Hex,
} from '../shared/safe-path';

const SKILL_NAME_REGEX = /^[a-z0-9][a-z0-9-]*$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/;

export const DEFAULT_SKILLS_DIR = '.agents/skills';
export const LOCK_FILENAME = '.plate-skills-lock.json';

export const SkillBundleFileSchema = z.object({
  content: z.string(),
  executable: z.boolean().optional(),
  path: z.string().min(1),
  sha256: z
    .string()
    .regex(SHA256_REGEX, 'Expected 64-character lowercase SHA-256 hex'),
});

export const SkillBundleEntrySchema = z.object({
  description: z.string(),
  files: z.array(SkillBundleFileSchema).min(1),
  name: z.string().regex(SKILL_NAME_REGEX, 'Invalid skill name'),
  version: z.string().min(1),
});

export const SkillBundleV1Schema = z.object({
  bundleHash: z
    .string()
    .regex(SHA256_REGEX, 'Expected 64-character lowercase SHA-256 hex'),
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

export type SkillsLockV1 = z.infer<typeof SkillsLockV1Schema>;

export async function readLockfile(lockPath: string): Promise<SkillsLockV1> {
  try {
    const raw = await fs.readFile(lockPath, 'utf-8');
    return SkillsLockV1Schema.parse(JSON.parse(raw));
  } catch (error) {
    if (isEnoentError(error)) {
      return { skills: {}, version: 1 };
    }
    throw new Error(
      `Failed to read skills lockfile at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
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

export function validateBundle(bundle: SkillBundleV1): void {
  const seenSkills = new Set<string>();
  const canonicalSkillDigests: string[] = [];

  for (const skill of bundle.skills) {
    if (seenSkills.has(skill.name)) {
      throw new Error(`Duplicate skill in bundle: ${skill.name}`);
    }
    seenSkills.add(skill.name);

    const relPaths = skill.files.map((file) =>
      assertSafeRelativePath(file.path)
    );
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
      fileDigests.push(
        `${file.path}:${file.sha256}:${file.executable ? '1' : '0'}`
      );
    }
    fileDigests.sort();
    canonicalSkillDigests.push(
      `${skill.name}@${skill.version}:${fileDigests.join(',')}`
    );
  }

  canonicalSkillDigests.sort();
  const expectedBundleHash = sha256Hex(canonicalSkillDigests.join('\n'));
  if (expectedBundleHash !== bundle.bundleHash) {
    throw new Error(
      `Skill bundle hash mismatch (expected ${bundle.bundleHash}, got ${expectedBundleHash}).`
    );
  }
}

export async function inspectSkillDirectory(
  targetSkillDir: string,
  expectedFiles: ReadonlyMap<string, string>
): Promise<{ exists: boolean; matches: boolean }> {
  let stats: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stats = await fs.lstat(targetSkillDir);
  } catch (error) {
    if (isEnoentError(error)) {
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

export async function swapSkillDirectoryAtomically(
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
      if (!isEnoentError(error)) {
        throw error;
      }
    }

    await fs.rename(stageDir, targetDir);

    if (movedTargetToBackup) {
      await fs.rm(backupDir, { force: true, recursive: true });
    }
  } catch (error) {
    await fs
      .rm(stageDir, { force: true, recursive: true })
      .catch(() => undefined);
    if (movedTargetToBackup) {
      await fs.rename(backupDir, targetDir).catch(() => undefined);
    }
    throw error;
  }
}
