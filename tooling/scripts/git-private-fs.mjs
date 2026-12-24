// Pure-FS git metadata, config, ref, and hook installation helpers for
// git-private lifecycle operations.
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  BRANCH,
  must,
  PRIVATE_LIST,
  privateGit,
  run,
} from './private-files.mjs';

export const REMOTE = 'https://github.com/udecode/plate-private.git';
export const AUTOSAVE = 'refs/git-private/autosave/';
export const HOOKS = [
  'post-checkout',
  'post-merge',
  'post-rewrite',
  'pre-commit',
  'pre-push',
];
export const BLOCKING_HOOKS = new Set(['pre-commit', 'pre-push']);
export const HOOK_MARK = 'tooling/scripts/git-private.mjs hook';
export const PROBED = 'git-private.unreadable';
export const DAY = 24 * 60 * 60 * 1000;

// Hooks run these fetches while the git command that fired them waits, so a
// remote that stops sending bytes fails the fetch and the hook goes on with
// the refs it already has.
export const STALL_LIMITED_FETCH = [
  '-c',
  'http.lowSpeedLimit=1000',
  '-c',
  'http.lowSpeedTime=20',
  'fetch',
  '--quiet',
  'origin',
];

export const readOptionalText = (file) => {
  try {
    return readFileSync(file, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
};

export const resolveGitMetaFast = (root, entryName = '.git') => {
  const entry = path.join(root, entryName);
  try {
    const st = lstatSync(entry);
    let gitDir = entry;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(entry, 'utf-8'));
      if (!match) return null;
      gitDir = path.resolve(path.dirname(entry), match[1].trim());
    } else if (!st.isDirectory()) {
      return null;
    }
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile)
      ? path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim())
      : gitDir;
    return { commonDir, gitDir };
  } catch {
    return null;
  }
};

export const checkoutRoot = (cwd = process.cwd()) => {
  if (existsSync(path.join(cwd, '.git'))) {
    try {
      return realpathSync(cwd);
    } catch {
      return path.resolve(cwd);
    }
  }
  return must(cwd, ['rev-parse', '--show-toplevel']).trim();
};

export const mainCheckout = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  if (meta) return path.dirname(meta.commonDir);
  return path.dirname(
    must(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim()
  );
};

export const readConfigValueFast = (configPath, section, key) => {
  const text = readOptionalText(configPath);
  if (text === null || /^\s*\[include/imu.test(text)) return undefined;
  let currentSection = '';
  let found = null;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/[;#].*$/u, '').trim();
    if (!line) continue;
    const secMatch = /^\[([^\]]+)\]$/u.exec(line);
    if (secMatch) {
      currentSection = secMatch[1].trim().toLowerCase();
      continue;
    }
    if (currentSection !== section.toLowerCase()) continue;
    const kv = /^([a-z0-9-]+)\s*=\s*(.*)$/iu.exec(line);
    if (kv && kv[1].toLowerCase() === key.toLowerCase()) {
      found = kv[2].trim().replace(/^"(.*)"$/u, '$1');
    }
  }
  return found;
};

export const readRefShaFast = (gitDir, commonDir, fullRef) => {
  for (const base of [gitDir, commonDir]) {
    const p = path.join(base, fullRef);
    if (existsSync(p)) {
      const sha = readOptionalText(p)?.trim();
      if (sha && /^[0-9a-f]{40,64}$/u.test(sha)) return sha;
    }
  }
  const packed = readOptionalText(path.join(commonDir, 'packed-refs'));
  if (packed) {
    for (const line of packed.split('\n')) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const space = line.indexOf(' ');
      if (space !== -1 && line.slice(space + 1).trim() === fullRef) {
        const sha = line.slice(0, space).trim();
        if (/^[0-9a-f]{40,64}$/u.test(sha)) return sha;
      }
    }
  }
  return null;
};

export const readHeadInfoFast = (root, entryName = '.git') => {
  const meta = resolveGitMetaFast(root, entryName);
  if (!meta) return null;
  try {
    const head = readFileSync(path.join(meta.gitDir, 'HEAD'), 'utf-8').trim();
    const refMatch = /^ref:\s*(.+)$/u.exec(head);
    if (refMatch) {
      const ref = refMatch[1].trim();
      const branch = ref.startsWith('refs/heads/')
        ? ref.slice('refs/heads/'.length)
        : '';
      const sha = readRefShaFast(meta.gitDir, meta.commonDir, ref);
      return { branch, commonDir: meta.commonDir, gitDir: meta.gitDir, sha };
    }
    if (/^[0-9a-f]{40,64}$/u.test(head)) {
      return {
        branch: '',
        commonDir: meta.commonDir,
        gitDir: meta.gitDir,
        sha: head,
      };
    }
  } catch {
    // Fall back to git.
  }
  return null;
};

// Git reads a relative path from each worktree's root, so a branch that adds a
// private entry ignores its file before the entry reaches the main checkout.
export const pointAtOwnList = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  if (
    meta &&
    readConfigValueFast(
      path.join(meta.commonDir, 'config'),
      'core',
      'excludesFile'
    ) === PRIVATE_LIST
  ) {
    return;
  }
  must(root, ['config', 'core.excludesFile', PRIVATE_LIST]);
};

export const fetchPrivate = (root) =>
  privateGit(root, STALL_LIMITED_FETCH).status === 0;

const hasActiveLefthookConfig = (root) => {
  const config = readOptionalText(path.join(root, 'lefthook.yml'));
  if (!config) return false;
  return config.split(/\r?\n/u).some((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith('#');
  });
};

const writeHookAtomically = (file, content) => {
  try {
    if (
      readFileSync(file, 'utf-8') === content &&
      (statSync(file).mode & 0o777) === 0o755
    ) {
      return;
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o755 });
    chmodSync(temp, 0o755);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

// Subpackages such as private-apps/{paper,space} ship lefthook for standalone
// buyer repos; if lefthook install runs inside Plate's monorepo, it writes a
// shared prepare-commit-msg hook that races across worktrees and breaks commits.
const removeStrayLefthookPrepareCommitMsg = (root, folder) => {
  const file = path.join(folder, 'prepare-commit-msg');
  const content = readOptionalText(file);
  if (!content?.includes('call_lefthook')) return;
  if (content.includes('private-apps/') || !hasActiveLefthookConfig(root)) {
    rmSync(file, { force: true });
  }
};

export const installHooks = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  const configText = meta
    ? readOptionalText(path.join(meta.commonDir, 'config'))
    : null;
  const folder =
    meta && configText !== null && !/\bhooksPath\b/iu.test(configText)
      ? path.join(meta.commonDir, 'hooks')
      : must(root, [
          'rev-parse',
          '--path-format=absolute',
          '--git-path',
          'hooks',
        ]).trim();
  const skipped = [];
  for (const name of HOOKS) {
    const file = path.join(folder, name);
    const existing = readOptionalText(file);
    if (existing !== null && !existing.includes(HOOK_MARK)) {
      skipped.push(file);
      continue;
    }
    writeHookAtomically(
      file,
      `#!/bin/sh\n[ -f tooling/scripts/git-private.mjs ] || exit 0\nexec node ${HOOK_MARK} ${name} "$@"\n`
    );
  }
  removeStrayLefthookPrepareCommitMsg(root, folder);
  return skipped;
};

// A session hook runs this in contributors' clones too, so a missing grant
// must fail fast instead of prompting for credentials.
export const readable = (root, remote) =>
  run(root, ['ls-remote', '--exit-code', remote, BRANCH], {
    env: { GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' },
  }).status === 0;
