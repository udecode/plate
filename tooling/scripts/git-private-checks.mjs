// Private-half status, leak checks, and import-boundary checks extracted from git-private.mjs.

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import {
  collectImportsTreeState,
  isPrivateImportsCacheDisabled,
  planCrossingImportsScan,
  writeCrossingImportsSnapshot,
} from './git-private-imports-cache.mjs';
import {
  BRANCH,
  entries,
  isSecretFile,
  isSplit,
  lacksList,
  must,
  newPrivateFiles,
  NULL_COMMIT,
  PRIVATE_DIR,
  PRIVATE_LIST,
  privateGit,
  privateMust,
  privatePaths,
  repoFilesAsync,
  resolveGitCommonDirFs,
  run,
  UPSTREAM,
} from './private-files.mjs';

const CODE = /\.[cm]?[jt]sx?$/u;
const UNIT_TEST_RUNNER =
  /^(?:bun:test|node:test|vitest(?:\/.*)?|@vitest\/.+)$/u;
const AGENT_TOOLING = /^\.(?:agents|claude)\//u;

const SHA_RE = /^[0-9a-f]{40,64}$/u;

const resolveGitMetaFast = (root, entryName) => {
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

const readRefShaFast = (gitDir, commonDir, fullRef) => {
  for (const base of [gitDir, commonDir]) {
    const p = path.join(base, fullRef);
    if (existsSync(p)) {
      try {
        const sha = readFileSync(p, 'utf-8').trim();
        if (SHA_RE.test(sha)) return sha;
      } catch {
        // Ignore transient read error.
      }
    }
  }
  const packed = path.join(commonDir, 'packed-refs');
  if (existsSync(packed)) {
    try {
      for (const line of readFileSync(packed, 'utf-8').split('\n')) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue;
        const space = line.indexOf(' ');
        if (space !== -1 && line.slice(space + 1).trim() === fullRef) {
          const sha = line.slice(0, space).trim();
          if (SHA_RE.test(sha)) return sha;
        }
      }
    } catch {
      // Ignore transient read error.
    }
  }
  return null;
};

const countPrivateAhead = (root) => {
  const meta = resolveGitMetaFast(root, PRIVATE_DIR);
  if (meta) {
    try {
      const rawHead = readFileSync(
        path.join(meta.gitDir, 'HEAD'),
        'utf-8'
      ).trim();
      const headSha = SHA_RE.test(rawHead)
        ? rawHead
        : /^ref:\s*(.+)$/u.test(rawHead)
          ? readRefShaFast(
              meta.gitDir,
              meta.commonDir,
              /^ref:\s*(.+)$/u.exec(rawHead)[1].trim()
            )
          : null;
      const upstreamSha = readRefShaFast(meta.gitDir, meta.commonDir, UPSTREAM);
      if (headSha && upstreamSha && headSha === upstreamSha) return 0;
    } catch {
      // Fall back to git rev-list.
    }
  }
  const ahead = privateGit(root, ['rev-list', '--count', `${UPSTREAM}..HEAD`]);
  return ahead.status === 0 ? Number(ahead.stdout.trim()) : 0;
};

// init points core.excludesFile at .gitprivate only once .git-private exists,
// so the setting marks a team clone.
export const isTeamClone = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  if (meta) {
    const configPath = path.join(meta.commonDir, 'config');
    if (existsSync(configPath)) {
      const text = readFileSync(configPath, 'utf-8');
      if (!/^\s*\[include/imu.test(text)) {
        let inCore = false;
        let found = null;
        for (const rawLine of text.split(/\r?\n/u)) {
          const line = rawLine.replace(/[;#].*$/u, '').trim();
          if (!line) continue;
          const sec = /^\[([^\]]+)\]$/u.exec(line);
          if (sec) {
            inCore = sec[1].trim().toLowerCase() === 'core';
            continue;
          }
          if (!inCore) continue;
          const kv = /^excludesfile\s*=\s*(.*)$/iu.exec(line);
          if (kv) found = kv[1].trim().replace(/^"(.*)"$/u, '$1');
        }
        if (found !== null) {
          return found === PRIVATE_LIST || found.endsWith(`/${PRIVATE_LIST}`);
        }
        // Only fall back to git config if local config did not set it (global config might).
      }
    }
  }
  const list = run(root, [
    'config',
    '--get',
    'core.excludesFile',
  ]).stdout.trim();
  return list === PRIVATE_LIST || list.endsWith(`/${PRIVATE_LIST}`);
};

export const missingFilesNote = (root) => {
  const missing = entries(privateMust(root, ['ls-files', '-z', '--deleted']));
  return missing.length > 0
    ? `${missing.length} private files are missing from disk, such as ${missing[0]}; run node tooling/scripts/git-private.mjs restore, or stage each deletion the task makes with node tooling/scripts/git-private.mjs rm --cached -- <path>`
    : null;
};

const publicLeakErrors = (root, files, context) => {
  if (files.length === 0) return [];
  const hidden = privatePaths(root, files);
  const errors = [];
  for (const file of files) {
    if (hidden.has(file)) {
      errors.push(
        `${file} is ${context}, but ${PRIVATE_LIST} makes it private; run git rm --cached -- "${file}" and commit it through ${PRIVATE_DIR} / land.mjs`
      );
    } else if (isSecretFile(file)) {
      errors.push(
        `${file} is ${context} and matches a secret file pattern; run git rm --cached -- "${file}"`
      );
    }
  }
  return errors;
};

/** Private work that only this folder holds: unsaved edits, new files and unpushed commits. */
export const unsaved = (root) => {
  if (!isSplit(root)) return null;
  const edited = entries(
    privateMust(root, ['diff', '-z', '--name-only', 'HEAD'])
  );
  const added = newPrivateFiles(root);
  return {
    added,
    edited,
    unpushed: countPrivateAhead(root),
  };
};

/**
 * Public code files, all or those in `only`, that import a private file or a
 * test runner. A scan of all of them keeps what it learned in the clone's git
 * directory, so the next one parses and resolves only what changed.
 */
export const crossingImports = async (root, only) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const real = realpathSync(root);
  const realPrefix = real.endsWith(path.sep) ? real : `${real}${path.sep}`;
  const isWin32 = process.platform === 'win32';
  const commonDir = only
    ? null
    : (resolveGitCommonDirFs(root) ??
      must(root, [
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ]).trim());

  let files;
  let scanTargets = null;
  let cacheState = null;
  let snapshotPath = null;
  const useCache =
    !only && Boolean(commonDir) && !isPrivateImportsCacheDisabled();

  if (useCache) {
    cacheState = await collectImportsTreeState(root, real);
    if (cacheState) {
      ({ files } = cacheState);
      const plan = planCrossingImportsScan(commonDir, cacheState);
      ({ snapshotPath } = plan);
      if (plan.mode === 'incremental') {
        if (plan.scanFiles.length === 0) return [];
        scanTargets = plan.scanFiles;
      }
    }
  }

  let graphOps;
  if (files) {
    const graph = await import('./import-graph.mjs');
    graphOps =
      scanTargets !== null
        ? { ...graph, save: () => {} }
        : graph.storedGraph(path.join(commonDir, 'plate-imports'), real);
  } else {
    // Overlap async public+private git ls-files with loading import-graph and its
    // stored resolution cache on the main thread.
    [files, graphOps] = await Promise.all([
      repoFilesAsync(root, { untracked: true }),
      import('./import-graph.mjs').then((graph) =>
        only
          ? { ...graph, save: () => {} }
          : graph.storedGraph(path.join(commonDir, 'plate-imports'), real)
      ),
    ]);
  }
  const hidden = new Set(files.private);
  const { moduleSpecifiers, resolveImport, save } = graphOps;
  const crossings = [];
  const candidateFiles = scanTargets ?? files.public;
  for (const file of candidateFiles) {
    if (only && !only.has(file)) continue;
    if (!CODE.test(file)) continue;
    const absolute = path.join(real, file);
    let specifiers;
    try {
      specifiers = moduleSpecifiers(absolute);
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    for (const specifier of specifiers) {
      if (UNIT_TEST_RUNNER.test(specifier) && !AGENT_TOOLING.test(file)) {
        crossings.push(`${file} imports the test runner ${specifier}`);
        continue;
      }
      if (specifier.startsWith('node:') || specifier.startsWith('bun:')) {
        continue;
      }
      const hit = resolveImport(absolute, specifier);
      if (!hit) continue;
      const target =
        !isWin32 && hit.startsWith(realPrefix)
          ? hit.slice(realPrefix.length)
          : path.relative(real, hit);
      if (target && hidden.has(target)) {
        crossings.push(`${file} imports ${target}`);
      }
    }
  }
  save();
  if (crossings.length === 0 && cacheState && snapshotPath) {
    writeCrossingImportsSnapshot(snapshotPath, cacheState);
  }
  return crossings;
};

// A landing's `git add --all` commits such a file to udecode/plate too, and
// each later rebase of the private half then refuses to write over it.
const unlistedPrivate = (root) => {
  const tracked = entries(privateMust(root, ['ls-files', '-z']));
  const listed = privatePaths(root, tracked);
  return tracked.filter((file) => !listed.has(file));
};

/** What `pnpm check`'s private step refuses; its private-imports step runs crossingImports. */
export const problems = (root) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const publicTracked = entries(must(root, ['ls-files', '-z']));
  const hiddenPublic = privatePaths(root, publicTracked);
  const found = [
    ...publicTracked
      .filter((file) => hiddenPublic.has(file))
      .map(
        (file) =>
          `${file} is tracked by udecode/plate, but ${PRIVATE_LIST} makes it private; run git rm --cached on it`
      ),
    ...publicTracked
      .filter(isSecretFile)
      .map(
        (file) =>
          `${file} is tracked by udecode/plate and matches a secret file pattern; run git rm --cached on it`
      ),
  ];
  if (isSplit(root)) {
    found.push(
      ...unlistedPrivate(root).map(
        (file) =>
          `${file} is tracked by udecode/plate-private, but ${PRIVATE_LIST} leaves it to udecode/plate; list it in ${PRIVATE_LIST}, or run node tooling/scripts/git-private.mjs rm --cached on it`
      )
    );
    const note = missingFilesNote(root);
    if (note) found.push(note);
  } else if (isTeamClone(root)) {
    found.push(
      `this team checkout has no ${PRIVATE_DIR}, so its tests are not on disk; run node tooling/scripts/git-private.mjs attach`
    );
  }
  return found;
};

export const checkPreCommit = (root) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const staged = entries(
    must(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'])
  );
  return publicLeakErrors(root, staged, 'staged for public udecode/plate');
};

export const checkPrePush = (root, stdinText) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const lines = stdinText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    const tracked = entries(must(root, ['ls-files', '-z']));
    return publicLeakErrors(root, tracked, 'tracked in public udecode/plate');
  }
  const errors = [];
  const checkedShas = new Set();
  for (const line of lines) {
    const [, localSha] = line.split(/\s+/u);
    if (!localSha || NULL_COMMIT.test(localSha) || checkedShas.has(localSha)) {
      continue;
    }
    checkedShas.add(localSha);
    if (lacksList(root, localSha)) continue;
    const files = entries(
      must(root, ['ls-tree', '-r', '-z', '--name-only', localSha])
    );
    errors.push(
      ...publicLeakErrors(
        root,
        files,
        `in commit ${localSha.slice(0, 10)} pushed to public udecode/plate`
      )
    );
  }
  return errors;
};

export const privateStatus = (root) => {
  if (!isSplit(root)) return [];
  const added = newPrivateFiles(root);
  const unpushed = countPrivateAhead(root);
  const lines = [
    ...privateMust(root, ['status', '--short'])
      .split('\n')
      .filter(Boolean)
      .map((line) => `private ${line}`),
    ...added.map((file) => `private ?? ${file}`),
  ];
  if (unpushed > 0) {
    lines.push(`private: ${unpushed} commits not on plate-private's ${BRANCH}`);
  }
  return lines;
};

export const status = (root) =>
  [
    ...must(root, ['status', '--short'])
      .split('\n')
      .filter(Boolean)
      .map((line) => `public  ${line}`),
    ...privateStatus(root),
  ].join('\n');
