// Knip result cache, per-worktree manifest collision tracking, and bounded disk pruning.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const MAX_WORKTREE_CACHES = 8;
const MAX_RESULT_CACHES = 64;

export const writeJsonFileAtomic = (target, value) => {
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value)}\n`);
    renameSync(tmp, target);
  } catch {
    // Cache persistence is best-effort; never fail a valid check on cache I/O.
  }
};

export const readCachedKnipResult = (cacheDir, inputHash) => {
  const file = path.join(cacheDir, 'results', `${inputHash.slice(0, 32)}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.inputHash === inputHash &&
      Number.isSafeInteger(parsed?.counts?.total) &&
      parsed?.grouped &&
      typeof parsed.grouped === 'object'
    ) {
      return { counts: parsed.counts, grouped: parsed.grouped };
    }
  } catch {
    // Corrupt cache entry fails closed to live knip execution.
  }
  return null;
};

const readManifest = (manifestPath) => {
  if (!existsSync(manifestPath)) return { files: null, root: null };
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.files && typeof parsed.files === 'object') {
        return {
          files: parsed.files,
          root: typeof parsed.root === 'string' ? parsed.root : null,
        };
      }
      return { files: parsed, root: null };
    }
  } catch {
    // Ignore corrupt manifest.
  }
  return { files: null, root: null };
};

export const pruneKnipCache = (cacheDir, { keepDirName = null } = {}) => {
  try {
    // Remove superseded sibling version dirs (e.g., plate-knip-cache/v1).
    const cacheParent = path.dirname(cacheDir);
    const activeVersion = path.basename(cacheDir);
    if (
      path.basename(cacheParent) === 'plate-knip-cache' &&
      /^v\d+$/u.test(activeVersion) &&
      existsSync(cacheParent)
    ) {
      for (const entry of readdirSync(cacheParent, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          /^v\d+$/u.test(entry.name) &&
          entry.name !== activeVersion
        ) {
          rmSync(path.join(cacheParent, entry.name), {
            force: true,
            recursive: true,
          });
        }
      }
    }

    const worktreesDir = path.join(cacheDir, 'worktrees');
    if (existsSync(worktreesDir)) {
      const rows = [];
      for (const entry of readdirSync(worktreesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(worktreesDir, entry.name);
        const { root } = readManifest(path.join(full, 'manifest.json'));
        const alive =
          entry.name === keepDirName || (root ? existsSync(root) : false);
        let mtimeMs = 0;
        try {
          ({ mtimeMs } = statSync(full));
        } catch {
          mtimeMs = 0;
        }
        rows.push({ alive, full, mtimeMs, name: entry.name });
      }
      if (rows.length > MAX_WORKTREE_CACHES) {
        rows.sort(
          (a, b) =>
            Number(b.name === keepDirName) - Number(a.name === keepDirName) ||
            Number(b.alive) - Number(a.alive) ||
            b.mtimeMs - a.mtimeMs
        );
        for (const row of rows.slice(MAX_WORKTREE_CACHES)) {
          rmSync(row.full, { force: true, recursive: true });
        }
      }
    }
    const resultsDir = path.join(cacheDir, 'results');
    if (existsSync(resultsDir)) {
      const files = readdirSync(resultsDir).filter((n) => n.endsWith('.json'));
      if (files.length > MAX_RESULT_CACHES + 16) {
        const ranked = files
          .map((name) => {
            const full = path.join(resultsDir, name);
            try {
              return { full, mtimeMs: statSync(full).mtimeMs };
            } catch {
              return { full, mtimeMs: 0 };
            }
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of ranked.slice(MAX_RESULT_CACHES)) {
          rmSync(item.full, { force: true });
        }
      }
    }
  } catch {
    // Best-effort pruning.
  }
};

export const prepareWorktreeKnipCache = (root, cacheDir, configHash, files) => {
  const resolvedRoot = path.resolve(root);
  const rootKey = createHash('sha256')
    .update(resolvedRoot)
    .digest('hex')
    .slice(0, 12);
  const selfDirName = `${rootKey}-${configHash.slice(0, 16)}`;
  const wtDir = path.join(cacheDir, 'worktrees', selfDirName);
  const manifestPath = path.join(wtDir, 'manifest.json');
  const { files: prevManifest } = readManifest(manifestPath);

  let collision = false;
  const nextManifest = {};
  for (const [relPath, sha] of files) {
    const prev = prevManifest?.[relPath];
    if (prev && prev[0] === sha) {
      nextManifest[relPath] = prev;
      continue;
    }
    try {
      const st = statSync(path.join(root, relPath));
      const mtimeMs = st.mtime.getTime();
      if (prev && Math.abs(prev[1] - mtimeMs) <= 2 && prev[2] === st.size) {
        collision = true;
      }
      nextManifest[relPath] = [sha, mtimeMs, st.size];
    } catch {
      collision = true;
    }
  }

  if (collision && existsSync(wtDir)) {
    rmSync(wtDir, { recursive: true });
  }
  return {
    cacheLocation: path.join(wtDir, 'knip'),
    commitManifest: () => {
      writeJsonFileAtomic(manifestPath, {
        files: nextManifest,
        root: resolvedRoot,
      });
      pruneKnipCache(cacheDir, { keepDirName: selfDirName });
    },
  };
};
