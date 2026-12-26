#!/usr/bin/env node
/**
 * Disjoint 9-lane write-set and cross-lane TypeScript type-drift gate for Wave 1.
 *
 * Usage:
 *   node tooling/scripts/check-lanes.mjs --verify-map
 *   node tooling/scripts/check-lanes.mjs --lane=<name> --base=<ref>
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  byLex,
  FROZEN_PATTERNS,
  globToRegExp,
  isFrozenPath,
  LANE_MAP,
  LANE_NAMES,
  matchesAny,
  matchesLane,
  toPosixPath,
} from './check-lanes/lane-map.mjs';
import { checkCrossLaneTypeDrift } from './check-lanes/type-drift.mjs';

export {
  checkCrossLaneTypeDrift,
  FROZEN_PATTERNS,
  globToRegExp,
  isFrozenPath,
  LANE_MAP,
  LANE_NAMES,
  matchesAny,
  matchesLane,
  toPosixPath,
};

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function listTrackedFiles(rootDir) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

/**
 * Verifies pairwise write-set disjointness across all lanes (36 pairs for 9 lanes).
 */
export function verifyLaneMap({
  files,
  frozenPatterns = FROZEN_PATTERNS,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const allFiles = files ?? listTrackedFiles(rootDir);
  const laneNames = Object.keys(laneMap).sort();
  const filesByLane = new Map(laneNames.map((name) => [name, new Set()]));
  const frozenFiles = [];

  for (const rawFile of allFiles) {
    const rel = toPosixPath(rawFile);
    if (isFrozenPath(rel, frozenPatterns)) {
      frozenFiles.push(rel);
      continue;
    }
    for (const name of laneNames) {
      if (matchesLane(laneMap[name], rel, frozenPatterns)) {
        filesByLane.get(name).add(rel);
      }
    }
  }

  const overlaps = [];
  let pairCount = 0;
  for (let i = 0; i < laneNames.length; i += 1) {
    for (let j = i + 1; j < laneNames.length; j += 1) {
      pairCount += 1;
      const laneA = laneNames[i];
      const laneB = laneNames[j];
      const setA = filesByLane.get(laneA);
      const setB = filesByLane.get(laneB);
      const shared = [];
      for (const file of setA) {
        if (setB.has(file)) shared.push(file);
      }
      if (shared.length > 0) {
        overlaps.push({
          files: shared.sort(byLex),
          laneA,
          laneB,
        });
      }
    }
  }

  const counts = Object.fromEntries(
    laneNames.map((name) => [name, filesByLane.get(name).size])
  );

  return {
    counts,
    frozenCount: frozenFiles.length,
    ok: overlaps.length === 0,
    overlaps,
    pairCount,
    trackedCount: allFiles.length,
  };
}

function listChangedAndUntracked(rootDir, baseRef) {
  const diffOut = execFileSync(
    'git',
    ['diff', '--name-only', '-z', baseRef, '--'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  const untrackedOut = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  return [
    ...new Set([
      ...diffOut.split('\0').filter(Boolean),
      ...untrackedOut.split('\0').filter(Boolean),
    ]),
  ].sort();
}

/**
 * Invariant A: Every changed/added/deleted/untracked file is inside the lane's
 * exclusive write-set, not frozen, and does not escape via symlinks.
 */
export function checkLaneFiles({
  baseRef = 'origin/next',
  changedFiles,
  frozenPatterns = FROZEN_PATTERNS,
  lane,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const laneDef = laneMap[lane];
  if (!laneDef) {
    return {
      changedFiles: [],
      errors: [
        `Unknown lane "${lane}". Expected one of: ${Object.keys(laneMap).sort().join(', ')}`,
      ],
      ok: false,
    };
  }

  const files = changedFiles ?? listChangedAndUntracked(rootDir, baseRef);
  const realRoot = existsSync(rootDir)
    ? realpathSync(rootDir)
    : resolve(rootDir);
  const errors = [];

  for (const rawFile of files) {
    const rel = toPosixPath(rawFile);
    if (
      isAbsolute(rawFile) ||
      rel === '..' ||
      rel.startsWith('../') ||
      rel.includes('/../')
    ) {
      errors.push(`[${lane}] Path traversal rejected: ${rawFile}`);
      continue;
    }

    const absPath = resolve(realRoot, rel);
    if (existsSync(absPath)) {
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        let resolvedTarget;
        try {
          resolvedTarget = realpathSync(absPath);
        } catch {
          errors.push(`[${lane}] Broken symlink rejected: ${rel}`);
          continue;
        }
        const relTarget = toPosixPath(relative(realRoot, resolvedTarget));
        if (
          relTarget === '' ||
          relTarget === '..' ||
          relTarget.startsWith('../') ||
          isAbsolute(relTarget)
        ) {
          errors.push(
            `[${lane}] Symlink escape outside repo rejected: ${rel} -> ${resolvedTarget}`
          );
          continue;
        }
        if (isFrozenPath(relTarget, frozenPatterns)) {
          errors.push(
            `[${lane}] Symlink targeting frozen path rejected: ${rel} -> ${relTarget}`
          );
          continue;
        }
        if (!matchesLane(laneDef, relTarget, frozenPatterns)) {
          errors.push(
            `[${lane}] Symlink targeting foreign lane path rejected: ${rel} -> ${relTarget}`
          );
          continue;
        }
      }
    }

    if (isFrozenPath(rel, frozenPatterns)) {
      errors.push(`[${lane}] Frozen Wave 0D / benchmark file modified: ${rel}`);
      continue;
    }

    if (!matchesLane(laneDef, rel, frozenPatterns)) {
      const owners = Object.keys(laneMap)
        .filter((name) => matchesLane(laneMap[name], rel, frozenPatterns))
        .sort();
      const ownerHint =
        owners.length > 0
          ? ` (owned by ${owners.join(', ')})`
          : ' (unowned in Wave 1)';
      errors.push(`[${lane}] File outside lane write-set: ${rel}${ownerHint}`);
    }
  }

  return {
    changedFiles: files.map(toPosixPath),
    errors,
    ok: errors.length === 0,
  };
}

function parseArgs(argv) {
  /** @type {{ base: string; error?: string; help?: boolean; lane: string | null; verifyMap: boolean }} */
  const opts = {
    base: 'origin/next',
    lane: null,
    verifyMap: false,
  };
  for (const arg of argv) {
    if (arg === '--verify-map') {
      opts.verifyMap = true;
    } else if (arg.startsWith('--lane=')) {
      opts.lane = arg.slice('--lane='.length);
    } else if (arg.startsWith('--base=')) {
      opts.base = arg.slice('--base='.length);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      opts.error = `Unknown argument: ${arg}`;
    }
  }
  return opts;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.error || (!opts.verifyMap && !opts.lane)) {
    if (opts.error) console.error(opts.error);
    console.error(
      'Usage:\n' +
        '  node tooling/scripts/check-lanes.mjs --verify-map\n' +
        '  node tooling/scripts/check-lanes.mjs --lane=<name> --base=<ref>'
    );
    process.exit(opts.help ? 0 : 2);
  }

  if (opts.verifyMap) {
    const result = verifyLaneMap({ rootDir: REPO_ROOT });
    if (!result.ok) {
      console.error('[check-lanes] Map verification FAILED:');
      for (const overlap of result.overlaps) {
        console.error(
          `- Overlap (${overlap.laneA} <-> ${overlap.laneB}): ${overlap.files.slice(0, 10).join(', ')}`
        );
      }
      process.exit(1);
    }
    console.log(
      `[check-lanes] Map OK: ${LANE_NAMES.length} lanes, ${result.pairCount} pairs, 0 overlaps across ${result.trackedCount} tracked files (${result.frozenCount} frozen).`
    );
  }

  if (opts.lane) {
    const filesResult = checkLaneFiles({
      baseRef: opts.base,
      lane: opts.lane,
      rootDir: REPO_ROOT,
    });
    const driftResult = filesResult.ok
      ? checkCrossLaneTypeDrift({
          baseRef: opts.base,
          changedFiles: filesResult.changedFiles,
          lane: opts.lane,
          rootDir: REPO_ROOT,
        })
      : { checkedSymbols: 0, errors: [], ok: true };

    const allErrors = [...filesResult.errors, ...driftResult.errors];
    if (allErrors.length > 0) {
      console.error(`[check-lanes] Lane "${opts.lane}" FAILED:`);
      for (const err of allErrors) console.error(`- ${err}`);
      process.exit(1);
    }
    console.log(
      `[check-lanes] Lane "${opts.lane}" OK (${filesResult.changedFiles.length} changed files, ${driftResult.checkedSymbols} cross-lane imported symbols checked).`
    );
  }

  process.exit(0);
}
