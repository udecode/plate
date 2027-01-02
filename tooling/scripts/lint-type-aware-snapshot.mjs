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

import {
  computeStatSignature,
  computeTreeHash,
  digestDirtyFile,
} from './lint-type-aware-cache.mjs';
import {
  GENERATED_HASH_RE,
  hasValidGeneratedDirHashes,
} from './lint-type-aware-generated.mjs';
import { computeExportSignatureHash } from './lint-type-aware-signature.mjs';
import {
  GENERATED_SNAPSHOT_DIRS,
  LINTABLE_FILE_RE,
} from './lint-type-aware-units.mjs';

const computeGeneratedStatSig = (root) => {
  const hasher = createHash('sha256');
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    hasher.update(
      `${dir}=${computeStatSignature(root, dir, {
        typesOnly: dir.endsWith('/dist'),
      })}\0`
    );
  }
  return hasher.digest('hex');
};

const statHashPathFor = (cacheDir, globalHash, generatedStatSig) =>
  path.join(
    cacheDir,
    `stat-${globalHash.slice(0, 16)}-${generatedStatSig.slice(0, 16)}.hash`
  );

const writeStatHash = (
  cacheDir,
  globalHash,
  generatedStatSig,
  generatedHash,
  generatedDirHashes
) => {
  if (!cacheDir) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = statHashPathFor(cacheDir, globalHash, generatedStatSig);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      `${JSON.stringify({ generatedDirHashes, generatedHash })}\n`
    );
    renameSync(tmp, target);
  } catch {
    // Best-effort stat-index persistence.
  }
};

export const resolveGeneratedState = (
  root,
  treeCache,
  gitSnapshot,
  { cacheDir = null, globalHash = null, previousSnapshot = null } = {}
) => {
  const generatedStatSig = computeGeneratedStatSig(root);
  if (
    previousSnapshot &&
    typeof previousSnapshot.generatedStatSig === 'string' &&
    previousSnapshot.generatedStatSig === generatedStatSig &&
    typeof previousSnapshot.generatedHash === 'string' &&
    hasValidGeneratedDirHashes(previousSnapshot.generatedDirHashes)
  ) {
    return {
      generatedDirHashes: previousSnapshot.generatedDirHashes,
      generatedHash: previousSnapshot.generatedHash,
      generatedStatSig,
    };
  }
  if (cacheDir && globalHash) {
    const statFile = statHashPathFor(cacheDir, globalHash, generatedStatSig);
    if (existsSync(statFile)) {
      try {
        const parsed = JSON.parse(readFileSync(statFile, 'utf-8'));
        if (
          typeof parsed?.generatedHash === 'string' &&
          GENERATED_HASH_RE.test(parsed.generatedHash) &&
          hasValidGeneratedDirHashes(parsed.generatedDirHashes)
        ) {
          return {
            generatedDirHashes: parsed.generatedDirHashes,
            generatedHash: parsed.generatedHash,
            generatedStatSig,
          };
        }
      } catch {
        // Recompute hash below.
      }
    }
  }
  const generatedDirHashes = {};
  const genHasher = createHash('sha256');
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    const dirHash = computeTreeHash(root, dir, treeCache, gitSnapshot);
    generatedDirHashes[dir] = dirHash;
    genHasher.update(`${dir}=${dirHash}\0`);
  }
  const generatedHash = genHasher.digest('hex');
  writeStatHash(
    cacheDir,
    globalHash,
    generatedStatSig,
    generatedHash,
    generatedDirHashes
  );
  return { generatedDirHashes, generatedHash, generatedStatSig };
};

export const buildFileFingerprintState = (
  root,
  gitSnapshot,
  treeCache,
  previousSnapshot = null,
  options = {}
) => {
  const files = {};
  const dirtyFiles = [];
  for (const [filePath, blobSha] of gitSnapshot.entries) {
    if (blobSha !== null) {
      files[filePath] = blobSha;
    } else {
      const digest = digestDirtyFile(root, filePath, gitSnapshot);
      if (digest) {
        files[filePath] = digest;
        dirtyFiles.push(filePath);
      }
    }
  }
  const generated =
    options.generatedState ??
    resolveGeneratedState(root, treeCache, gitSnapshot, {
      cacheDir: options.cacheDir ?? null,
      globalHash: options.globalHash ?? null,
      previousSnapshot,
    });
  return { dirtyFiles, files, ...generated };
};

const snapshotPathFor = (
  cacheDir,
  globalHash,
  generatedHash = null,
  { clean = false } = {}
) => {
  const prefix = clean ? 'snapshot-clean' : 'snapshot';
  return generatedHash
    ? path.join(
        cacheDir,
        `${prefix}-${globalHash.slice(0, 16)}-${generatedHash.slice(0, 16)}.json`
      )
    : path.join(cacheDir, `${prefix}-${globalHash.slice(0, 24)}.json`);
};

const parseSnapshotFile = (
  file,
  globalHash,
  expectedGeneratedHash = null,
  { allowDirDiffFallback = false } = {}
) => {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.globalHash === globalHash &&
      typeof parsed.generatedHash === 'string' &&
      parsed.files &&
      typeof parsed.files === 'object' &&
      (expectedGeneratedHash === null ||
        parsed.generatedHash === expectedGeneratedHash ||
        (allowDirDiffFallback &&
          hasValidGeneratedDirHashes(parsed.generatedDirHashes)))
    ) {
      return parsed;
    }
  } catch {
    // Corrupt snapshot fails closed to unit-level caching.
  }
  return null;
};

const countSnapshotDiffs = (snapshotFiles, currentFiles) => {
  let diffs = 0;
  for (const [p, hash] of Object.entries(currentFiles)) {
    if (snapshotFiles[p] !== hash) diffs += 1;
  }
  for (const p of Object.keys(snapshotFiles)) {
    if (!(p in currentFiles)) diffs += 1;
  }
  return diffs;
};

const countGeneratedDirDiffs = (snapshotDirs, currentDirs) => {
  if (!currentDirs || !hasValidGeneratedDirHashes(snapshotDirs)) {
    return GENERATED_SNAPSHOT_DIRS.length;
  }
  let diffs = 0;
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    if (snapshotDirs[dir] !== currentDirs[dir]) diffs += 1;
  }
  return diffs;
};

const pickClosestSnapshot = (
  candidates,
  currentFiles,
  generatedHash,
  currentGeneratedDirHashes = null
) => {
  const valid = candidates.filter(Boolean);
  if (valid.length <= 1 || !currentFiles) return valid[0] ?? null;
  let [best] = valid;
  let bestExact =
    generatedHash !== null && best.generatedHash === generatedHash;
  let bestGenDiffs = countGeneratedDirDiffs(
    best.generatedDirHashes,
    currentGeneratedDirHashes
  );
  let bestDiffs = countSnapshotDiffs(best.files, currentFiles);
  for (const c of valid.slice(1)) {
    const exact = generatedHash !== null && c.generatedHash === generatedHash;
    const genDiffs = countGeneratedDirDiffs(
      c.generatedDirHashes,
      currentGeneratedDirHashes
    );
    const diffs = countSnapshotDiffs(c.files, currentFiles);
    if (
      (exact && !bestExact) ||
      (exact === bestExact &&
        (genDiffs < bestGenDiffs ||
          (genDiffs === bestGenDiffs && diffs < bestDiffs)))
    ) {
      best = c;
      bestExact = exact;
      bestGenDiffs = genDiffs;
      bestDiffs = diffs;
    }
  }
  return best;
};

const MAX_SNAPSHOT_FILES = 8;
const MAX_STAT_HASH_FILES = 16;
const MAX_UNIT_OK_FILES = 256;

export const pruneSnapshotCache = (
  cacheDir,
  {
    keepNames = new Set(),
    maxSnapshots = MAX_SNAPSHOT_FILES,
    maxStatHashes = MAX_STAT_HASH_FILES,
    maxUnitMarkers = MAX_UNIT_OK_FILES,
  } = {}
) => {
  if (!cacheDir || !existsSync(cacheDir)) return { removed: 0 };
  let names;
  try {
    names = readdirSync(cacheDir);
  } catch {
    return { removed: 0 };
  }
  const snapshots = [];
  const statHashes = [];
  const unitMarkers = [];
  for (const name of names) {
    if (keepNames.has(name)) continue;
    const isSnap =
      name.endsWith('.json') &&
      (name.startsWith('snapshot-') || name.startsWith('snapshot-clean-'));
    const isStat = name.startsWith('stat-') && name.endsWith('.hash');
    const isUnitOk = name.endsWith('.ok');
    if (!isSnap && !isStat && !isUnitOk) continue;
    const full = path.join(cacheDir, name);
    try {
      const stat = statSync(full);
      const entry = { full, mtimeMs: stat.mtimeMs, name };
      if (isSnap) snapshots.push(entry);
      else if (isStat) statHashes.push(entry);
      else unitMarkers.push(entry);
    } catch {
      // Ignore vanished entries.
    }
  }
  const byNewest = (a, b) =>
    b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name);
  snapshots.sort(byNewest);
  statHashes.sort(byNewest);
  unitMarkers.sort(byNewest);
  const keepSnapCount = Math.max(
    0,
    maxSnapshots - [...keepNames].filter((n) => n.endsWith('.json')).length
  );
  const keepStatCount = Math.max(
    0,
    maxStatHashes - [...keepNames].filter((n) => n.endsWith('.hash')).length
  );
  const keepUnitCount = Math.max(
    0,
    maxUnitMarkers - [...keepNames].filter((n) => n.endsWith('.ok')).length
  );
  let removed = 0;
  for (const entry of [
    ...snapshots.slice(keepSnapCount),
    ...statHashes.slice(keepStatCount),
    ...unitMarkers.slice(keepUnitCount),
  ]) {
    try {
      rmSync(entry.full, { force: true });
      removed += 1;
    } catch {
      // Best-effort cache pruning.
    }
  }
  return { removed };
};

export const readCleanSnapshot = (
  cacheDir,
  globalHash,
  generatedHash = null,
  { currentFiles = null, currentGeneratedDirHashes = null } = {}
) => {
  const readPair = (gen, allowDirDiffFallback = false) =>
    [false, true].map((clean) =>
      parseSnapshotFile(
        snapshotPathFor(cacheDir, globalHash, gen, { clean }),
        globalHash,
        generatedHash,
        { allowDirDiffFallback }
      )
    );
  const candidates = generatedHash ? readPair(generatedHash) : [];
  if (candidates.every((c) => c === null)) {
    candidates.push(...readPair(null, true));
    if (existsSync(cacheDir)) {
      const prefix = `snapshot-${globalHash.slice(0, 16)}-`;
      const cleanPrefix = `snapshot-clean-${globalHash.slice(0, 16)}-`;
      try {
        const matched = [];
        for (const name of readdirSync(cacheDir)) {
          if (
            !name.endsWith('.json') ||
            (!name.startsWith(prefix) && !name.startsWith(cleanPrefix))
          ) {
            continue;
          }
          const full = path.join(cacheDir, name);
          try {
            matched.push({ full, mtimeMs: statSync(full).mtimeMs, name });
          } catch {
            // Ignore vanished file.
          }
        }
        matched.sort(
          (a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name)
        );
        for (const entry of matched.slice(0, MAX_SNAPSHOT_FILES)) {
          const parsed = parseSnapshotFile(
            entry.full,
            globalHash,
            generatedHash,
            { allowDirDiffFallback: true }
          );
          if (parsed) candidates.push(parsed);
        }
      } catch {
        // Ignore unreadable cache dir.
      }
    }
  }
  return pickClosestSnapshot(
    candidates,
    currentFiles,
    generatedHash,
    currentGeneratedDirHashes
  );
};

const buildDirtyExportSigs = (root, files, dirtyFiles) => {
  if (!root || !Array.isArray(dirtyFiles) || !dirtyFiles.length) return null;
  const sigs = {};
  for (const filePath of dirtyFiles) {
    const hash = files[filePath];
    if (!LINTABLE_FILE_RE.test(filePath) || typeof hash !== 'string') continue;
    try {
      const sig = computeExportSignatureHash(
        readFileSync(path.join(root, filePath), 'utf-8'),
        filePath,
        root
      );
      if (sig) sigs[filePath] = { hash, sig };
    } catch {
      // Fail closed on unreadable files.
    }
  }
  return Object.keys(sigs).length > 0 ? sigs : null;
};

const writeAtomicSnapshotFile = (target, payload) => {
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, payload);
  renameSync(tmp, target);
};

export const writeCleanSnapshot = (
  cacheDir,
  globalHash,
  {
    dirtyFiles = [],
    files,
    generatedDirHashes,
    generatedHash,
    generatedStatSig,
  },
  { root = null } = {}
) => {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const dirtyExportSigs = buildDirtyExportSigs(root, files, dirtyFiles);
    const payload = JSON.stringify({
      ...(dirtyExportSigs ? { dirtyExportSigs } : {}),
      files,
      ...(generatedDirHashes ? { generatedDirHashes } : {}),
      generatedHash,
      generatedStatSig,
      globalHash,
    });
    const modes =
      Array.isArray(dirtyFiles) && dirtyFiles.length === 0
        ? [false, true]
        : [false];
    const keptNames = new Set();
    for (const clean of modes) {
      const target = snapshotPathFor(cacheDir, globalHash, generatedHash, {
        clean,
      });
      writeAtomicSnapshotFile(target, payload);
      keptNames.add(path.basename(target));
    }
    if (hasValidGeneratedDirHashes(generatedDirHashes)) {
      for (const clean of modes) {
        const target = snapshotPathFor(cacheDir, globalHash, null, { clean });
        writeAtomicSnapshotFile(target, payload);
        keptNames.add(path.basename(target));
      }
      writeStatHash(
        cacheDir,
        globalHash,
        generatedStatSig,
        generatedHash,
        generatedDirHashes
      );
      keptNames.add(
        path.basename(statHashPathFor(cacheDir, globalHash, generatedStatSig))
      );
    }
    pruneSnapshotCache(cacheDir, { keepNames: keptNames });
  } catch {
    // Best-effort snapshot persistence.
  }
};
