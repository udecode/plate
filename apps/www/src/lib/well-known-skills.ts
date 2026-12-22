import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import matter from 'gray-matter';

export type WellKnownSkillEntry = {
  description: string;
  files: string[];
  name: string;
};

export type WellKnownSkillsIndex = {
  skills: WellKnownSkillEntry[];
};

const SKILL_NAME = 'plate';

function resolveSkillsRoot() {
  const candidates = [
    path.resolve(
      /* turbopackIgnore: true */
      process.cwd(),
      '../../skills/plate'
    ),
    path.resolve(
      /* turbopackIgnore: true */
      process.cwd(),
      'skills/plate'
    ),
  ];

  for (const candidate of candidates) {
    const candidateSkill = path.join(
      /* turbopackIgnore: true */
      candidate,
      'SKILL.md'
    );
    if (
      existsSync(
        /* turbopackIgnore: true */
        candidateSkill
      )
    ) {
      return candidate;
    }
  }

  return candidates[0];
}

function walkRelativeFiles(baseDir: string, prefix = ''): string[] {
  const results: string[] = [];

  for (const entry of readdirSync(
    /* turbopackIgnore: true */
    baseDir,
    { withFileTypes: true }
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(
      /* turbopackIgnore: true */
      baseDir,
      entry.name
    );

    if (entry.isDirectory()) {
      results.push(...walkRelativeFiles(full, rel));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(rel);
    }
  }

  return results.sort();
}

export function getWellKnownSkillsIndex(): WellKnownSkillsIndex {
  const skillDir = resolveSkillsRoot();
  const skillMdPath = path.join(
    /* turbopackIgnore: true */
    skillDir,
    'SKILL.md'
  );
  const raw = readFileSync(
    /* turbopackIgnore: true */
    skillMdPath,
    'utf-8'
  );
  const { data } = matter(raw);
  const files = walkRelativeFiles(skillDir);

  return {
    skills: [
      {
        description:
          typeof data.description === 'string' ? data.description : '',
        files,
        name: typeof data.name === 'string' ? data.name : SKILL_NAME,
      },
    ],
  };
}

export function readWellKnownSkillFile(segments: string[]): string | null {
  if (segments.length < 2 || segments[0] !== SKILL_NAME) {
    return null;
  }

  const relativePath = segments.slice(1).join('/');

  if (
    relativePath.includes('..') ||
    path.isAbsolute(relativePath) ||
    !relativePath.endsWith('.md')
  ) {
    return null;
  }

  const skillDir = resolveSkillsRoot();
  const resolved = path.resolve(
    /* turbopackIgnore: true */
    skillDir,
    relativePath
  );

  if (!resolved.startsWith(`${skillDir}${path.sep}`)) {
    return null;
  }

  if (
    !existsSync(
      /* turbopackIgnore: true */
      resolved
    )
  ) {
    return null;
  }

  return readFileSync(
    /* turbopackIgnore: true */
    resolved,
    'utf-8'
  );
}
