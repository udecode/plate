import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { commonDir, INTERRUPTED } from '../check-steps.mjs';
import { trackedFiles } from '../private-files.mjs';
import { failureFile, failuresOf } from '../step-failures.mjs';
import {
  GLOBAL_PATHS,
  inTestSuite,
  LOCKFILE,
  lockfileReach,
  matches,
  reachesTestsDetail,
  root,
  TEST,
  toolingReach,
} from './affected.mjs';

const SLOW_TEST_FILE_MS = 5000;
const slowTestFileSet = () => {
  const common = commonDir(root);
  if (!common) return new Set();
  try {
    const times = JSON.parse(
      readFileSync(join(common, 'plate-test-times.json'), 'utf-8')
    );
    return new Set(
      Object.entries(times)
        .filter(([, ms]) => ms >= SLOW_TEST_FILE_MS)
        .map(([file]) => file)
    );
  } catch {
    return new Set();
  }
};
export const fastTestSuiteFiles = () => {
  const slow = slowTestFileSet();
  return trackedFiles(root, { untracked: true })
    .filter((file) => inTestSuite(file) && !slow.has(file))
    .sort((a, b) => a.localeCompare(b));
};

const workspaceTestDirs = (repoRoot) => {
  const dirs = [];
  for (const parent of ['apps', 'packages', 'private-apps']) {
    const base = join(repoRoot, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`);
    }
  }
  if (existsSync(join(repoRoot, 'api'))) dirs.push('api');
  return dirs;
};

const toRepoRelativeTestPath = (
  candidate,
  repoRoot,
  sectionDir = '',
  workspaces = null
) => {
  if (!candidate) return null;
  let cleaned = candidate.trim().replace(/^file:\/\//u, '');
  if (!cleaned) return null;
  const roots = [resolve(repoRoot)];
  try {
    const real = realpathSync(repoRoot);
    if (real !== roots[0]) roots.push(real);
  } catch {
    // Temp roots may already be gone when parsing synthetic logs.
  }
  if (isAbsolute(cleaned)) {
    for (const base of roots) {
      const rel = relative(base, cleaned).replaceAll('\\', '/');
      if (!rel.startsWith('..') && !isAbsolute(rel)) {
        cleaned = rel;
        break;
      }
    }
  } else {
    cleaned = cleaned.replaceAll('\\', '/').replace(/^\.\//u, '');
    const resolveInDir = (dir) => {
      const rel = relative(
        roots[0],
        resolve(roots[0], dir, cleaned)
      ).replaceAll('\\', '/');
      return !rel.startsWith('..') && !isAbsolute(rel) ? rel : null;
    };
    const scoped =
      sectionDir && !cleaned.startsWith(`${sectionDir}/`)
        ? resolveInDir(sectionDir)
        : null;
    if (scoped && existsSync(join(repoRoot, scoped))) {
      cleaned = scoped;
    } else if (!existsSync(join(repoRoot, cleaned))) {
      const dirs = workspaces ?? workspaceTestDirs(repoRoot);
      const matched = dirs
        .map((dir) =>
          !cleaned.startsWith(`${dir}/`) ? resolveInDir(dir) : null
        )
        .filter((rel) => rel && existsSync(join(repoRoot, rel)));
      if (matched.length === 1) {
        cleaned = matched[0];
      } else if (matched.length > 1) {
        return null;
      } else if (scoped) {
        cleaned = scoped;
      }
    }
  }
  return TEST.test(cleaned) ? cleaned : null;
};

/**
 * Extracts sorted unique repo-relative failing test file paths from `pnpm test:fast` output.
 */
export const extractFailingTestFiles = (output, repoRoot = root) => {
  const failing = new Set();
  const workspaces = workspaceTestDirs(repoRoot);
  for (const key of failuresOf(output, repoRoot, 'test').keys()) {
    const file = failureFile(key);
    const normalized = toRepoRelativeTestPath(file, repoRoot, '', workspaces);
    if (normalized) failing.add(normalized);
  }
  let sectionDir = '';
  let isolatedFile = null;
  let isolatedPendingError = null;
  let isolatedSawFail = false;
  let currentBunFile = null;
  let inBunSummary = false;
  let seenNodeFailure = false;
  const flushIsolated = () => {
    if (isolatedPendingError) {
      failing.add(isolatedPendingError);
      isolatedPendingError = null;
    }
    isolatedSawFail = false;
  };
  for (const raw of output.split('\n')) {
    const line = stripVTControlCharacters(raw);
    const banner = /^\[test\] bun (.+)$/u.exec(line);
    if (banner) {
      flushIsolated();
      currentBunFile = null;
      inBunSummary = false;
      seenNodeFailure = false;
      const target = banner[1].trim();
      const batch = /^(\S+) \(\d+ files?\)(?:\s+\[\d+\/\d+\])?$/u.exec(target);
      if (batch) {
        sectionDir = batch[1] === '.' ? '' : batch[1];
        isolatedFile = null;
      } else {
        isolatedFile = toRepoRelativeTestPath(target, repoRoot, '', workspaces);
        sectionDir = isolatedFile?.startsWith('apps/')
          ? isolatedFile.split('/').slice(0, 2).join('/')
          : '';
      }
      continue;
    }
    if (line.startsWith('[test] node ')) {
      flushIsolated();
      sectionDir = '';
      isolatedFile = null;
      currentBunFile = null;
      inBunSummary = false;
      seenNodeFailure = false;
      continue;
    }
    if (line.startsWith('bun test v')) {
      inBunSummary = false;
      seenNodeFailure = false;
      continue;
    }
    if (/^\d+ tests? failed:$/u.test(line)) {
      inBunSummary = true;
      continue;
    }
    const header = /^(\S+):$/u.exec(line);
    if (header && TEST.test(header[1])) {
      currentBunFile = toRepoRelativeTestPath(
        header[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      continue;
    }
    if (line.startsWith('(fail) ')) {
      if (!inBunSummary && currentBunFile) failing.add(currentBunFile);
      else if (isolatedFile) {
        failing.add(isolatedFile);
        isolatedSawFail = true;
      }
      continue;
    }
    if (/^# Unhandled error\b/u.test(line)) {
      if (currentBunFile) failing.add(currentBunFile);
      else if (isolatedFile) {
        failing.add(isolatedFile);
        isolatedSawFail = true;
      }
      continue;
    }
    if (isolatedFile && /^\s*0 fail$/u.test(line) && !isolatedSawFail) {
      isolatedPendingError = null;
      continue;
    }
    if (isolatedFile && /^\s*[1-9]\d*\s+errors?$/u.test(line)) {
      failing.add(isolatedFile);
      isolatedSawFail = true;
      continue;
    }
    if (/^\s*✖ /u.test(line)) {
      seenNodeFailure = true;
      continue;
    }
    const nodeAt = /^test at (\S+?):\d+:\d+$/u.exec(line);
    if (nodeAt) {
      seenNodeFailure = true;
      const resolved = toRepoRelativeTestPath(
        nodeAt[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      if (resolved) failing.add(resolved);
      continue;
    }
    const nodePropFile = /^\s*file:\s*['"]([^'"]+)['"]/u.exec(line);
    if (nodePropFile && seenNodeFailure) {
      const resolved = toRepoRelativeTestPath(
        nodePropFile[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      if (resolved) failing.add(resolved);
      continue;
    }
    if (
      isolatedFile &&
      /^(?:error:|SyntaxError:|ReferenceError:|TypeError:)/u.test(line)
    ) {
      isolatedPendingError = isolatedFile;
      continue;
    }
  }
  flushIsolated();
  return [...failing].sort((a, b) => a.localeCompare(b));
};

/**
 * Computes shadow fast-test selection metadata for the `test` step on `files`.
 */
export const computeTestShadowSelection = (
  files,
  {
    commandTokens,
    fastFiles = fastTestSuiteFiles(),
    steps = [],
    versions = () => null,
  } = {}
) => {
  const shadowTotal = fastFiles.length;
  if (files.length === 0) {
    return {
      reachedFiles: [],
      selectedFiles: [],
      shadowFallback: null,
      shadowSelected: 0,
      shadowTotal,
    };
  }
  const manifests = files.includes(LOCKFILE)
    ? lockfileReach(versions?.(LOCKFILE))
    : [];
  if (manifests === null) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: 'lockfile',
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const reached = [...files, ...manifests];
  if (
    reached.some((file) => GLOBAL_PATHS.some((path) => matches(path, file)))
  ) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: 'global',
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const testStep = steps.find((step) => step.name === 'test');
  const called = new Set(
    files.flatMap((file) =>
      [...(toolingReach(file)?.scripts ?? [])].map((script) => basename(script))
    )
  );
  if (called.size > 0 && testStep) {
    const tokens = commandTokens(testStep.run);
    for (const script of called) {
      if (tokens.has(script)) {
        return {
          reachedFiles: null,
          selectedFiles: null,
          shadowFallback: 'runner',
          shadowSelected: shadowTotal,
          shadowTotal,
        };
      }
    }
  }
  const detail = reachesTestsDetail(reached);
  if (detail.fallback) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: detail.fallback,
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const fastSet = new Set(fastFiles);
  const reachedFiles = [...detail.tests].sort((a, b) => a.localeCompare(b));
  const selectedFiles = reachedFiles.filter((file) => fastSet.has(file));
  return {
    reachedFiles,
    selectedFiles,
    shadowFallback: null,
    shadowSelected: selectedFiles.length,
    shadowTotal,
  };
};

/**
 * Classifies failing test files from `output` against `shadow`.
 * Confirmed unreached test files go in `shadowMissed`; non-zero exits with no
 * parseable test path set `shadowUnattributed: true` with an empty miss list.
 */
export const detectShadowMissedFailures = (
  output,
  shadow,
  { exit = 0, root: repoRoot = root } = {}
) => {
  if (exit === 0 || exit === INTERRUPTED) {
    return { shadowMissed: [], shadowUnattributed: false };
  }
  if (!shadow || shadow.shadowFallback !== null) {
    return { shadowMissed: [], shadowUnattributed: false };
  }
  const failing = extractFailingTestFiles(output, repoRoot);
  if (failing.length === 0) {
    return { shadowMissed: [], shadowUnattributed: true };
  }
  const covered = new Set(shadow.reachedFiles ?? shadow.selectedFiles);
  return {
    shadowMissed: failing.filter((file) => !covered.has(file)),
    shadowUnattributed: false,
  };
};

/**
 * Resolves a compact base identifier for `test` step shadow selection telemetry.
 */
export const resolveShadowBase = (
  repoRoot = root,
  { affected = false, base = null, baseRef = null } = {}
) => {
  if (affected) {
    if (!base) return null;
    if (base.kind === 'merge-base') {
      const target = baseRef ?? 'refs/remotes/origin/next';
      const result = spawnSync('git', ['merge-base', 'HEAD', target], {
        cwd: repoRoot,
        encoding: 'utf-8',
      });
      const sha = result.status === 0 ? result.stdout.trim() : '';
      return sha ? `merge-base:${sha}` : (base.label ?? 'merge-base');
    }
    return base.label ? `${base.kind}:${base.label}` : (base.kind ?? null);
  }
  const result = spawnSync('git', ['rev-parse', 'HEAD~1'], {
    cwd: repoRoot,
    encoding: 'utf-8',
  });
  const sha = result.status === 0 ? result.stdout.trim() : '';
  return sha ? `HEAD~1:${sha}` : 'HEAD~1';
};

/**
 * Formats compact shadow selection telemetry for `plate-check-steps.jsonl`.
 */
export const formatShadowTelemetry = (
  shadow,
  output,
  { exit = 0, root: repoRoot = root } = {}
) => ({
  shadowBase: shadow.shadowBase ?? null,
  shadowEligibleCount: shadow.shadowEligibleCount ?? shadow.shadowTotal,
  shadowFallback: shadow.shadowFallback,
  ...detectShadowMissedFailures(output, shadow, {
    exit,
    root: repoRoot,
  }),
  shadowSelected: shadow.shadowSelected,
  shadowTotal: shadow.shadowTotal,
});
