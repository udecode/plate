// Private-half status, leak checks, and import-boundary checks extracted from git-private.mjs.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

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
  repoFiles,
  run,
  UPSTREAM,
} from './private-files.mjs';

const CODE = /\.[cm]?[jt]sx?$/u;
const UNIT_TEST_RUNNER =
  /^(?:bun:test|node:test|vitest(?:\/.*)?|@vitest\/.+)$/u;
const AGENT_TOOLING = /^\.(?:agents|claude)\//u;

// init points core.excludesFile at .gitprivate only once .git-private exists,
// so the setting marks a team clone.
export const isTeamClone = (root) => {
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
  const ahead = privateGit(root, ['rev-list', '--count', `${UPSTREAM}..HEAD`]);
  return {
    added,
    edited,
    unpushed: ahead.status === 0 ? Number(ahead.stdout.trim()) : 0,
  };
};

/**
 * Public code files, all or those in `only`, that import a private file or a
 * test runner. A scan of all of them keeps what it learned in the clone's git
 * directory, so the next one parses and resolves only what changed.
 */
export const crossingImports = async (root, only) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const graph = await import('./import-graph.mjs');
  const files = repoFiles(root, { untracked: true });
  const hidden = new Set(files.private);
  const real = realpathSync(root);
  const { moduleSpecifiers, resolveImport, save } = only
    ? { ...graph, save: () => {} }
    : graph.storedGraph(
        path.join(
          must(root, [
            'rev-parse',
            '--path-format=absolute',
            '--git-common-dir',
          ]).trim(),
          'plate-imports'
        ),
        real
      );
  const crossings = [];
  for (const file of files.public) {
    if (only && !only.has(file)) continue;
    if (!CODE.test(file) || !existsSync(path.join(real, file))) continue;
    const absolute = path.join(real, file);
    for (const specifier of moduleSpecifiers(absolute)) {
      if (UNIT_TEST_RUNNER.test(specifier) && !AGENT_TOOLING.test(file)) {
        crossings.push(`${file} imports the test runner ${specifier}`);
        continue;
      }
      const hit = resolveImport(absolute, specifier);
      const target = hit && path.relative(real, hit);
      if (target && hidden.has(target)) {
        crossings.push(`${file} imports ${target}`);
      }
    }
  }
  save();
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
  const ahead = privateGit(root, ['rev-list', '--count', `${UPSTREAM}..HEAD`]);
  const unpushed = ahead.status === 0 ? Number(ahead.stdout.trim()) : 0;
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
