import path from 'node:path';

import {
  ABSENT,
  gitIn,
  must,
  rawChanges,
  refsPart,
  resolveGitDirsFast,
} from './check-cache/git-fast.mjs';
import {
  listUntrackedFiles,
  mergeBaseState,
  snapshot,
  stampWithPrecomputed,
  stateId,
} from './check-cache/snapshot.mjs';
import {
  ago,
  byCodeUnit,
  FLUSH_SECONDS,
  freshRun,
  globalPart,
  list,
  mtime,
  NEAR,
  readRecord,
  sha256,
  sweep,
  VERSION,
  writeAtomically,
} from './check-cache/store.mjs';
import { newPrivateFiles } from './private-files.mjs';

export { freshRun };

/**
 * @typedef {{ public: string, private: string | null }} Trees
 *   Tree ids of the udecode/plate and plate-private halves; private is null
 *   where the checkout has no private half on disk.
 * @typedef {{ public: string[], private: string[] | null }} Membership
 *   Per half, each path the index lists differently from the working files:
 *   `?path` for a file the index lacks, `-path` for an indexed file gone
 *   from disk.
 * @typedef {{ work: Trees, head: Trees, index: Membership }} State
 *   What git sees of the checkout: the working files, untracked ones included
 *   and ignored ones left out, HEAD, and which of the files the index tracks.
 * @typedef {{ name: string, command: string, key?: ('date' | 'refs')[], filesOnly?: boolean, tests?: string[] }} Scope
 *   One check. Without `key` it never reuses or records a pass; `'date'` adds
 *   the UTC day and `'refs'` origin/next and origin/main to its key. A
 *   `filesOnly` check reads the working files and neither HEAD nor the
 *   index, so a commit that changes no file keeps its pass. A run of only
 *   `tests` is a check of its own, so it never covers the whole command.
 * @typedef {{ kind: 'exact' | 'pass' | 'merge-base', files: string[], retargeted: string[], versions?: (file: string) => [string | null, string | null][] | null, label: string }} Base
 *   Evidence that a check passed: the files changed since, and where it passed.
 *   `versions` gives a file of the public half that changed in place its text
 *   before and after each change since, null for a side that does not hold
 *   it, and gives null for any other file.
 */

/**
 * The checkout's pass records: it takes the checkout's state once, says which
 * passes cover a check, and publishes this run's passes only while the
 * checkout still has the state they ran on.
 * @param {string} root the checkout's top-level directory
 * @param {{ fresh?: boolean }} [options] fresh ignores every recorded pass and records none
 */
export function openCache(
  root,
  { fresh = false, listPrivateFiles = newPrivateFiles } = {}
) {
  let state;
  let marked;
  // Whether every file held the snapshot's bytes at the last mark.
  let faithful = true;
  const running = new Map();
  const skipped = [];
  let store;
  let global;
  let date;
  let refs;
  const mergeBases = new Map();
  let queue = [];
  let queued = 0;
  let dropped = null;
  const diffs = new Map();

  const current = (precomputed = null) => {
    if (state === undefined) {
      const { commonDir, ...snap } = snapshot(
        root,
        listPrivateFiles,
        precomputed
      );
      state = snap;
      if (commonDir && !store) {
        store = path.join(commonDir, 'plate-check', VERSION);
      }
    }
    return state;
  };
  const sameWork = (precomputed = null) => {
    const { work } = snapshot(root, listPrivateFiles, precomputed);
    return (
      work.public === current().work.public &&
      work.private === current().work.private
    );
  };
  // A run whose checks all have recorded passes never stamps. When `state` is
  // not yet taken, stamping before `current()` keeps both aligned without a
  // redundant second snapshot; otherwise `sameWork()` checks for prior writes.
  const watch = () => {
    if (fresh || marked) return;
    const { map, precomputed } = stampWithPrecomputed(root);
    if (state === undefined) {
      marked = map;
      current(precomputed);
      faithful = true;
      return;
    }
    marked = map;
    faithful = sameWork(precomputed);
  };
  const begin = (name) => {
    running.set(name, { faithful, reason: null });
  };
  const end = (name) => {
    const span = running.get(name);
    if (!marked) {
      running.delete(name);
      return `the cache was not watching the files while ${name} ran`;
    }
    const { map: now, precomputed } = stampWithPrecomputed(root);
    const written =
      [...now].find(([file, line]) => marked.get(file) !== line)?.[0] ??
      [...marked.keys()].find((file) => !now.has(file));
    marked = now;
    if (written !== undefined) {
      faithful = sameWork(precomputed);
      for (const [other, entry] of running) {
        entry.reason ??= `${written} was written while ${other} ran`;
      }
    }
    running.delete(name);
    if (span.reason) return span.reason;
    return span.faithful
      ? null
      : `${name} ran on files that changed after the cache opened`;
  };
  const storeDir = () => {
    if (!store) {
      const fastCommon = resolveGitDirsFast(root, 'public')?.commonDir;
      store = path.join(
        fastCommon ??
          must(gitIn(root, 'public'), [
            'rev-parse',
            '--path-format=absolute',
            '--git-common-dir',
          ]).trim(),
        'plate-check',
        VERSION
      );
    }
    return store;
  };
  const keyOf = (scope) => {
    global ??= globalPart(root, process.env);
    const parts = {
      command: scope.command,
      global,
      name: scope.name,
      tests: scope.tests,
      v: VERSION,
    };
    if (scope.key.includes('date')) {
      date ??= new Date().toISOString().slice(0, 10);
      parts.date = date;
    }
    if (scope.key.includes('refs')) {
      refs ??= refsPart(root);
      parts.refs = refs;
    }
    return sha256(JSON.stringify(parts)).slice(0, 32);
  };
  const diffTrees = (half, a, b) => {
    const pair = `${half} ${a} ${b}`;
    if (!diffs.has(pair)) {
      // diff-tree fails on a tree that gc pruned, so a pruned record gives no evidence.
      const result = gitIn(
        root,
        half
      )(['diff-tree', '-r', '-z', '--raw', '--no-renames', a, b]);
      diffs.set(pair, result.status === 0 ? rawChanges(result.stdout) : null);
    }
    return diffs.get(pair);
  };
  const changedBetween = (from, to, filesOnly) => {
    if ((from.work.private === null) !== (to.work.private === null)) {
      return null;
    }
    const files = new Set();
    const retargeted = new Set();
    const blobs = new Map();
    for (const side of filesOnly ? ['work'] : ['work', 'head']) {
      for (const half of ['public', 'private']) {
        const [a, b] = [from[side][half], to[side][half]];
        if (a === b) continue;
        const changed = diffTrees(half, a, b);
        if (changed === null) return null;
        for (const change of changed) {
          files.add(change.file);
          blobs.set(
            change.file,
            half === 'public' && blobs.get(change.file) !== null
              ? [...(blobs.get(change.file) ?? []), change.blobs]
              : null
          );
          if (side === 'work' && change.retargeted) {
            retargeted.add(change.file);
          }
        }
      }
    }
    if (!filesOnly) {
      for (const half of ['public', 'private']) {
        const indexed = new Set(from.index[half]).symmetricDifference(
          new Set(to.index[half])
        );
        for (const entry of indexed) {
          files.add(entry.slice(1));
          blobs.set(entry.slice(1), null);
        }
      }
    }
    return {
      files: [...files].sort(byCodeUnit),
      retargeted: [...retargeted].sort(byCodeUnit),
      versions: (file) =>
        blobs.get(file)?.map((pair) => pair.map(blobText)) ?? null,
    };
  };
  const blobTexts = new Map();
  const blobText = (blob) => {
    if (ABSENT.test(blob)) return null;
    if (!blobTexts.has(blob)) {
      const result = gitIn(root, 'public')(['cat-file', 'blob', blob]);
      blobTexts.set(blob, result.status === 0 ? result.stdout : null);
    }
    return blobTexts.get(blob);
  };
  const flush = () => {
    const notRecorded = () =>
      skipped.length === 0
        ? null
        : `${skipped.join('; ')}, so ${
            skipped.length === 1 ? 'that pass is' : 'those passes are'
          } not recorded`;
    if (dropped) return { dropped, written: 0 };
    if (queue.length === 0) return { dropped: notRecorded(), written: 0 };
    const passes = queue;
    queue = [];
    queued = 0;
    const id = stateId(current());
    if (stateId(snapshot(root, listPrivateFiles)) !== id) {
      dropped =
        'the checkout changed while the checks ran, so this run records no passes';
      return { dropped, written: 0 };
    }
    for (const { at, key, record } of passes) {
      writeAtomically(
        path.join(storeDir(), key, at),
        `${JSON.stringify(record)}\n`
      );
    }
    sweep(storeDir());
    return { dropped: notRecorded(), written: passes.length };
  };

  return {
    get state() {
      return current();
    },
    /**
     * @param {Scope} scope the check to find passes for
     * @param {{ baseRef?: string | null, mergeBase?: boolean, near?: boolean }} [options]
     * @returns {Base[]}
     */
    bases(scope, { baseRef = null, mergeBase = false, near = false } = {}) {
      const found = [];
      if (!fresh && scope.key) {
        const dir = path.join(storeDir(), keyOf(scope));
        const exact = readRecord(
          path.join(dir, stateId(current(), scope.filesOnly))
        );
        if (exact) {
          return [
            {
              files: [],
              kind: 'exact',
              retargeted: [],
              label: `passed at this tree (${exact.worktree}, ${ago(
                exact.at
              )})`,
            },
          ];
        }
        const newest = (near ? list(dir) : [])
          .filter((name) => !name.startsWith('.'))
          .map((name) => ({
            file: path.join(dir, name),
            time: mtime(path.join(dir, name)),
          }))
          .filter(({ time }) => time !== undefined)
          .sort((a, b) => b.time - a.time)
          .slice(0, NEAR);
        for (const { file } of newest) {
          const record = readRecord(file);
          const changed =
            record && changedBetween(record.state, current(), scope.filesOnly);
          if (changed) {
            found.push({
              ...changed,
              kind: 'pass',
              label: `passed ${ago(record.at)} in ${record.worktree}`,
            });
          }
        }
      }
      if (mergeBase) {
        const filesOnly = Boolean(scope.filesOnly);
        const key = `${filesOnly}:${baseRef ?? ''}`;
        if (!mergeBases.has(key)) {
          const base = mergeBaseState(root, baseRef);
          const changed = base && changedBetween(base, current(), filesOnly);
          mergeBases.set(
            key,
            changed && {
              ...changed,
              kind: 'merge-base',
              label: baseRef
                ? `passed at ${baseRef}`
                : 'passed at the merge base with origin/next',
            }
          );
        }
        if (mergeBases.get(key)) found.push(mergeBases.get(key));
      }
      return found;
    },
    watch,
    begin,
    end,
    record(scope, seconds, reason) {
      if (fresh || dropped || !scope.key) return;
      if (reason) {
        skipped.push(reason);
        return;
      }
      queue.push({
        at: stateId(current(), scope.filesOnly),
        key: keyOf(scope),
        record: {
          at: new Date().toISOString(),
          command: scope.command,
          name: scope.name,
          seconds,
          state: current(),
          v: VERSION,
          worktree: path.basename(root),
        },
      });
      queued += seconds;
      if (queued >= FLUSH_SECONDS) flush();
    },
    flush,
    untrackedFiles() {
      return listUntrackedFiles(root, listPrivateFiles);
    },
    leakedUntrackedFiles(
      baseline = listUntrackedFiles(root, listPrivateFiles)
    ) {
      const after = listUntrackedFiles(root, listPrivateFiles);
      return [...after].filter((file) => !baseline.has(file)).sort(byCodeUnit);
    },
  };
}
