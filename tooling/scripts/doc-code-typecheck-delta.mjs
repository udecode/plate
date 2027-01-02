// Fail-closed program-reach and export-signature pass cache for
// check-doc-code-typecheck.mjs. Avoids re-running `tsc` over 1,000+ doc fences
// when edits touch only source files never loaded by the doc-code program or
// implementation bodies whose exported TypeScript signatures are unchanged.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { toPosix } from './doc-code-typecheck-prelude.mjs';
import {
  hasRealAmbientDeclaration,
  hasUnchangedExportSignature,
  readGitBlobsBatch,
} from './lint-type-aware-signature.mjs';

const SNAPSHOT_VERSION = 'v2';
const SNAPSHOT_FILENAME = 'program-snapshot.json';
const MAX_DELTA_MODIFIED = 50;
const DECLARATION_RE = /\.d\.[cm]?ts$/u;
const TS_SOURCE_RE = /\.[cm]?[jt]sx?$/u;

export const SOURCE_WATCH_PREFIXES = [
  'api/pro/registry/',
  'apps/www/src/components/',
  'apps/www/src/lib/',
  'apps/www/src/registry/',
  'business/src/registry/',
  'packages/cli/src/compiler/',
  'packages/platejs/src/',
];

export const isWatchedSourcePath = (rel) =>
  SOURCE_WATCH_PREFIXES.some((prefix) => rel.startsWith(prefix));

export function extractProgramSourceFiles(buildInfoPath, resolvedRoot) {
  if (!existsSync(buildInfoPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(buildInfoPath, 'utf-8'));
  } catch {
    return null;
  }
  const rawNames = Array.isArray(parsed?.fileNames)
    ? parsed.fileNames
    : Array.isArray(parsed?.program?.fileNames)
      ? parsed.program.fileNames
      : null;
  if (!rawNames || rawNames.length === 0) return null;

  const baseDir = path.dirname(realpathSync(buildInfoPath));
  const rootPrefix = `${toPosix(realpathSync(resolvedRoot))}/`;
  const files = new Set();
  for (const raw of rawNames) {
    if (typeof raw !== 'string' || !raw) continue;
    const resolved = toPosix(path.resolve(baseDir, raw));
    if (!resolved.startsWith(rootPrefix)) continue;
    const rel = resolved.slice(rootPrefix.length);
    if (isWatchedSourcePath(rel)) files.add(rel);
  }
  if (files.size === 0) return null;
  return [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function writeDocCodeProgramSnapshot(
  cacheRoot,
  { buildInfoPath, gitState, resolvedRoot, summary }
) {
  if (!cacheRoot || !gitState) return false;
  const programFiles = extractProgramSourceFiles(buildInfoPath, resolvedRoot);
  if (!programFiles) return false;
  const target = path.join(cacheRoot, SNAPSHOT_FILENAME);
  const tmp = path.join(cacheRoot, `.program-snapshot.${process.pid}.tmp`);
  try {
    mkdirSync(cacheRoot, { recursive: true });
    writeFileSync(
      tmp,
      JSON.stringify({
        criticalHash: gitState.criticalHash,
        programFiles,
        sourceFiles: gitState.sourceFiles,
        summary,
        version: SNAPSHOT_VERSION,
      })
    );
    renameSync(tmp, target);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}

export function tryDocCodeProgramDeltaHit(cacheRoot, gitState, resolvedRoot) {
  if (!cacheRoot || !gitState) return null;
  const target = path.join(cacheRoot, SNAPSHOT_FILENAME);
  if (!existsSync(target)) return null;
  let snap;
  try {
    snap = JSON.parse(readFileSync(target, 'utf-8'));
  } catch {
    return null;
  }
  if (
    snap?.version !== SNAPSHOT_VERSION ||
    snap.criticalHash !== gitState.criticalHash ||
    !Array.isArray(snap.programFiles) ||
    !snap.sourceFiles ||
    typeof snap.sourceFiles !== 'object' ||
    !snap.summary
  ) {
    return null;
  }

  const prevSources = snap.sourceFiles;
  const curSources = gitState.sourceFiles;
  const prevKeys = Object.keys(prevSources);
  const curKeys = Object.keys(curSources);
  // Fail closed on any added or deleted source file so module resolution cannot shift.
  if (prevKeys.length !== curKeys.length) return null;
  for (const rel of prevKeys) {
    if (!Object.hasOwn(curSources, rel)) return null;
  }

  const modified = [];
  for (const rel of curKeys) {
    if (curSources[rel]?.hash !== prevSources[rel]?.hash) {
      modified.push(rel);
    }
  }
  if (modified.length === 0) return snap.summary;
  if (modified.length > MAX_DELTA_MODIFIED) return null;

  const programFileSet = new Set(snap.programFiles);
  const loadedModified = modified.filter((rel) => programFileSet.has(rel));
  if (loadedModified.length === 0) return snap.summary;

  const prevShas = [];
  for (const rel of loadedModified) {
    if (DECLARATION_RE.test(rel) || !TS_SOURCE_RE.test(rel)) return null;
    const prevBlobSha = prevSources[rel]?.blobSha;
    if (typeof prevBlobSha !== 'string' || !prevBlobSha) return null;
    prevShas.push(prevBlobSha);
  }

  const prevBlobCache = readGitBlobsBatch(resolvedRoot, prevShas);
  for (const rel of loadedModified) {
    const abs = path.join(resolvedRoot, rel);
    if (!existsSync(abs)) return null;
    let curSource;
    try {
      curSource = readFileSync(abs, 'utf-8');
    } catch {
      return null;
    }
    if (hasRealAmbientDeclaration(curSource, rel, resolvedRoot)) return null;
    const unchanged = hasUnchangedExportSignature({
      curSource,
      filePath: rel,
      prevBlobCache,
      prevHash: prevSources[rel].blobSha,
      root: resolvedRoot,
    });
    if (!unchanged) return null;
  }

  return snap.summary;
}
