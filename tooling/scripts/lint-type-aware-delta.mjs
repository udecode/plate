import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { canonicalizePackageJson } from './lint-type-aware-cache.mjs';
import {
  hasValidGeneratedDirHashes,
  loadPackageSubpathReverseMap,
  planGeneratedDirInvalidation,
} from './lint-type-aware-generated.mjs';
import { loadLintImportIndex } from './lint-type-aware-import-index.mjs';
import {
  readFileIfImportingTarget,
  rgMentioningStems,
  specMatchesTarget,
  subtreeImportersOf,
  targetImportKeysOf,
} from './lint-type-aware-importers.mjs';
import {
  hasRealAmbientDeclaration,
  hasUnchangedExportSignature,
  importerLeaksTargetIntoExports,
  readGitBlobsBatch,
} from './lint-type-aware-signature.mjs';
import {
  buildFileFingerprintState,
  readCleanSnapshot,
  resolveGeneratedState,
  writeCleanSnapshot,
} from './lint-type-aware-snapshot.mjs';
import {
  GENERATED_SNAPSHOT_DIRS,
  LINTABLE_FILE_RE,
  TEST_FILE_RE,
} from './lint-type-aware-units.mjs';

export {
  buildFileFingerprintState,
  readCleanSnapshot,
  resolveGeneratedState,
  writeCleanSnapshot,
};

const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/u;
// Only JSON configs that Oxlint or TypeScript read for rule/module resolution;
// turbo.json and components.json are non-lint configs handled as normal JSON.
const CONFIG_JSON_BASENAME_RE =
  /^(?:package|tsconfig(?:\.[^.]+)?|jsconfig|oxlintrc|\..+)\.json$/iu;
const NEXT_CONVENTION_STEMS = new Set([
  'default',
  'error',
  'global-error',
  'layout',
  'loading',
  'not-found',
  'page',
  'route',
  'template',
]);
const GENERIC_STEMS = new Set([
  'common',
  'config',
  'constants',
  'helpers',
  'index',
  'react',
  'root',
  'server',
  'shared',
  'source',
  'static',
  'types',
  'utils',
]);
const ROOT_PACKAGE_SPECS = new Set(['platejs', '@platejs/playwright']);
const PACKAGE_SUBPATH_INDEX_RE =
  /^packages\/[^/]+\/src\/.+\/index\.[cm]?[jt]sx?$/u;
const MAX_DELTA_CHANGED = 250;
const MAX_DELTA_CLOSURE = 500;

export const planIncrementalDeltaTargets = ({
  cacheDir = null,
  currentState,
  previousSnapshot,
  root,
}) => {
  if (!previousSnapshot) return null;
  let dirTargets = new Set();
  const genSeedFiles = new Set();
  if (currentState.generatedHash !== previousSnapshot.generatedHash) {
    if (
      !hasValidGeneratedDirHashes(currentState.generatedDirHashes) ||
      !hasValidGeneratedDirHashes(previousSnapshot.generatedDirHashes)
    ) {
      return null;
    }
    const changedGenDirs = GENERATED_SNAPSHOT_DIRS.filter(
      (dir) =>
        currentState.generatedDirHashes[dir] !==
        previousSnapshot.generatedDirHashes[dir]
    );
    if (changedGenDirs.length === 0) return null;
    const genPlan = planGeneratedDirInvalidation({
      changedGenDirs,
      rgSearch: rgMentioningStems,
      root,
    });
    if (!genPlan) return null;
    ({ dirTargets } = genPlan);
    for (const file of genPlan.seedFiles) genSeedFiles.add(file);
  }
  const prevFiles = previousSnapshot.files;
  const curFiles = currentState.files;
  const changed = [];
  const deleted = [];

  const isIgnoredChangelog = (filePath) =>
    filePath.startsWith('apps/www/src/registry/changelog/') &&
    filePath.endsWith('.json');
  for (const [filePath, hash] of Object.entries(curFiles)) {
    if (prevFiles[filePath] !== hash && !isIgnoredChangelog(filePath)) {
      changed.push(filePath);
    }
  }
  for (const filePath of Object.keys(prevFiles)) {
    if (!(filePath in curFiles) && !isIgnoredChangelog(filePath)) {
      deleted.push(filePath);
    }
  }
  if (
    changed.length === 0 &&
    deleted.length === 0 &&
    dirTargets.size === 0 &&
    genSeedFiles.size === 0
  ) {
    return [];
  }
  if (changed.length + deleted.length > MAX_DELTA_CHANGED) return null;

  const closure = new Set();
  const queue = [];
  const addClosure = (p) => {
    closure.add(p);
    return closure.size <= MAX_DELTA_CLOSURE;
  };
  for (const filePath of genSeedFiles) {
    if (!addClosure(filePath)) return null;
    if (!TEST_FILE_RE.test(filePath)) queue.push(filePath);
  }
  for (const filePath of deleted) {
    if (filePath.endsWith('.json')) {
      if (CONFIG_JSON_BASENAME_RE.test(path.basename(filePath))) return null;
      queue.push(filePath);
      continue;
    }
    if (
      !LINTABLE_FILE_RE.test(filePath) ||
      DECLARATION_FILE_RE.test(filePath)
    ) {
      return null;
    }
    if (!TEST_FILE_RE.test(filePath)) queue.push(filePath);
  }
  // Fast-fail cheap non-lintable, declaration, and missing-file bailouts before
  // reading git blobs or parsing any TypeScript ASTs.
  const configJsonChanged = [];
  for (const filePath of changed) {
    const absPath = path.join(root, filePath);
    if (!existsSync(absPath)) return null;
    if (filePath.endsWith('.json')) {
      if (filePath.startsWith('apps/www/src/registry/changelog/')) continue;
      if (CONFIG_JSON_BASENAME_RE.test(path.basename(filePath))) {
        configJsonChanged.push(filePath);
      }
      continue;
    }
    if (
      !LINTABLE_FILE_RE.test(filePath) ||
      DECLARATION_FILE_RE.test(filePath)
    ) {
      return null;
    }
  }
  if (configJsonChanged.length > 0) {
    const cfgBlobs = readGitBlobsBatch(
      root,
      configJsonChanged
        .map((filePath) => prevFiles[filePath])
        .filter((sha) => typeof sha === 'string')
    );
    for (const filePath of configJsonChanged) {
      const prevRaw = cfgBlobs.get(prevFiles[filePath]) ?? null;
      const prevCanon = canonicalizePackageJson(prevRaw, filePath);
      const curCanon =
        prevCanon === null
          ? null
          : canonicalizePackageJson(
              readFileSync(path.join(root, filePath), 'utf-8'),
              filePath
            );
      if (prevCanon === null || prevCanon !== curCanon) {
        return null;
      }
    }
  }

  const prevBlobShas = [];
  for (const filePath of changed) {
    const prevHash = prevFiles[filePath];
    if (typeof prevHash !== 'string') continue;
    if (filePath.endsWith('.json')) continue;
    if (TEST_FILE_RE.test(filePath)) continue;
    const prevExportSigEntry = previousSnapshot.dirtyExportSigs?.[filePath];
    if (prevExportSigEntry?.hash === prevHash && prevExportSigEntry.sig) {
      continue;
    }
    prevBlobShas.push(prevHash);
  }
  const prevBlobCache = readGitBlobsBatch(root, prevBlobShas);

  for (const filePath of changed) {
    const absPath = path.join(root, filePath);
    if (filePath.endsWith('.json')) {
      if (
        filePath.startsWith('apps/www/src/registry/changelog/') ||
        CONFIG_JSON_BASENAME_RE.test(path.basename(filePath))
      ) {
        continue;
      }
      // Non-config JSON data files (e.g. spec-evidence-manifest.json) are not
      // linted directly, but their TS/JS importers must be re-linted.
      queue.push(filePath);
      continue;
    }
    const curSource = readFileSync(absPath, 'utf-8');
    if (hasRealAmbientDeclaration(curSource, filePath, root)) return null;
    closure.add(filePath);
    const prevExportSigEntry = previousSnapshot.dirtyExportSigs?.[filePath];
    const prevExportSig =
      prevExportSigEntry && prevExportSigEntry.hash === prevFiles[filePath]
        ? prevExportSigEntry.sig
        : null;
    if (
      !TEST_FILE_RE.test(filePath) &&
      typeof prevFiles[filePath] === 'string' &&
      hasUnchangedExportSignature({
        curSource,
        filePath,
        prevBlobCache,
        prevExportSig,
        prevHash: prevFiles[filePath],
        root,
      })
    ) {
      // Exported TS surface is provably unchanged; only this file needs re-linting.
      continue;
    }
    if (
      !TEST_FILE_RE.test(filePath) &&
      (/^packages\/[^/]+\/src\/(?:index\.[cm]?[jt]sx?|subpaths\/root\/)/u.test(
        filePath
      ) ||
        filePath.startsWith('apps/www/src/components/site-registry/'))
    ) {
      return null;
    }
    queue.push(filePath);
  }

  let subpathReverseMap = null;
  const getSubpathReverseMap = () => {
    subpathReverseMap ??= loadPackageSubpathReverseMap(root);
    return subpathReverseMap;
  };
  const importIndex =
    queue.length > 0 && cacheDir
      ? loadLintImportIndex({
          cacheDir,
          files: currentState.files,
          root,
        })
      : null;
  const enqueueSubtreeImporters = (filePath, stem, fileKeys, options) => {
    if (importIndex) {
      const searchDir = options?.searchDir ?? path.posix.dirname(filePath);
      const hits = importIndex.findSubtreeImporters(
        filePath,
        stem,
        fileKeys,
        searchDir,
        closure
      );
      for (const hit of hits) {
        if (closure.has(hit)) continue;
        if (!addClosure(hit)) return false;
        if (TEST_FILE_RE.test(hit)) continue;
        let content;
        try {
          content = readFileSync(path.join(root, hit), 'utf-8');
        } catch {
          return false;
        }
        if (
          importerLeaksTargetIntoExports({
            importerPath: hit,
            importerSource: content,
            matchesSpec: (spec) =>
              specMatchesTarget(hit, spec, [`./${stem}`, `/${stem}`], fileKeys),
            root,
          })
        ) {
          queue.push(hit);
        }
      }
      return true;
    }
    for (const sib of subtreeImportersOf(
      root,
      filePath,
      stem,
      fileKeys,
      options
    )) {
      if (closure.has(sib.path)) continue;
      if (!addClosure(sib.path)) return false;
      if (
        !TEST_FILE_RE.test(sib.path) &&
        importerLeaksTargetIntoExports({
          importerPath: sib.path,
          importerSource: sib.content,
          matchesSpec: (spec) =>
            specMatchesTarget(
              sib.path,
              spec,
              [`./${stem}`, `/${stem}`],
              fileKeys
            ),
          root,
        })
      ) {
        queue.push(sib.path);
      }
    }
    return true;
  };

  while (queue.length > 0) {
    const batch = queue.splice(0);
    const needles = new Set();
    const pkgNeedles = new Set();
    const tildeNeedles = new Set();
    const targetKeySet = new Set();
    const addNeedle = (filePath, needle) => {
      needles.add(needle);
      if (filePath.startsWith('packages/')) pkgNeedles.add(needle);
      else if (filePath.startsWith('apps/')) tildeNeedles.add(needle);
    };
    for (const filePath of batch) {
      if (TEST_FILE_RE.test(filePath)) continue;
      if (
        /^packages\/[^/]+\/src\/subpaths\/root\//u.test(filePath) ||
        filePath.startsWith('apps/www/src/components/site-registry/')
      ) {
        return null;
      }
      const fileKeys = targetImportKeysOf(filePath);
      for (const key of fileKeys) targetKeySet.add(key);
      const ext = path.extname(filePath);
      const stem = path.basename(filePath, ext);
      const dir = path.posix.dirname(filePath);
      const parentName = path.posix.basename(dir);
      if (PACKAGE_SUBPATH_INDEX_RE.test(filePath)) {
        if (!parentName || parentName === '.' || parentName === 'src') {
          return null;
        }
        const mappedSpecs = getSubpathReverseMap().get(filePath);
        if (mappedSpecs) {
          for (const spec of mappedSpecs) {
            if (ROOT_PACKAGE_SPECS.has(spec)) return null;
            targetKeySet.add(spec);
            addNeedle(filePath, spec);
          }
        }
        if (!enqueueSubtreeImporters(filePath, 'index', fileKeys)) return null;
        if (parentName.length >= 4 && !GENERIC_STEMS.has(parentName)) {
          addNeedle(filePath, parentName);
        } else {
          const grandDir = path.posix.dirname(dir);
          const grandName = path.posix.basename(grandDir);
          if (
            grandName === '.' ||
            grandName === 'src' ||
            grandName.startsWith('(')
          ) {
            return null;
          }
          if (
            !enqueueSubtreeImporters(filePath, parentName, fileKeys, {
              searchDir: grandDir,
            })
          ) {
            return null;
          }
          addNeedle(filePath, `${grandName}/${parentName}`);
        }
        continue;
      }
      if (/^packages\/[^/]+\/src\/index\.[cm]?[jt]sx?$/u.test(filePath)) {
        return null;
      }
      if (NEXT_CONVENTION_STEMS.has(stem)) {
        for (const sib of subtreeImportersOf(root, filePath, stem, fileKeys)) {
          if (!closure.has(sib.path)) {
            if (!addClosure(sib.path)) return null;
            if (!TEST_FILE_RE.test(sib.path)) queue.push(sib.path);
          }
        }
        if (parentName && parentName !== '.' && !parentName.startsWith('(')) {
          addNeedle(filePath, `${parentName}/${stem}`);
        }
        continue;
      }
      if (stem.length < 4 || GENERIC_STEMS.has(stem)) {
        if (
          !parentName ||
          parentName === '.' ||
          parentName === 'src' ||
          parentName.startsWith('(')
        ) {
          return null;
        }
        if (!enqueueSubtreeImporters(filePath, stem, fileKeys)) return null;
        if (stem === 'index') {
          if (
            filePath.startsWith('packages/') ||
            parentName.length < 4 ||
            GENERIC_STEMS.has(parentName)
          ) {
            return null;
          }
          addNeedle(filePath, parentName);
        } else {
          addNeedle(filePath, `${parentName}/${stem}`);
        }
        continue;
      }
      addNeedle(filePath, stem);
    }
    if (needles.size === 0) continue;
    const needleList = [...needles];
    const matchOptions = {
      pkgNeedles: [...pkgNeedles],
      tildeNeedles: [...tildeNeedles],
    };
    const matchedHits = [];
    if (importIndex) {
      const hits = importIndex.findImporters(
        needleList,
        targetKeySet,
        matchOptions,
        closure
      );
      for (const hit of hits) {
        if (closure.has(hit)) continue;
        if (!addClosure(hit)) return null;
        if (TEST_FILE_RE.test(hit)) continue;
        let hitContent;
        try {
          hitContent = readFileSync(path.join(root, hit), 'utf-8');
        } catch {
          return null;
        }
        matchedHits.push({ hit, hitContent });
      }
    } else {
      const hits = rgMentioningStems(root, needleList);
      if (hits === null) return null;
      // Pass 1: verify imports and enforce MAX_DELTA_CLOSURE before running AST
      // leak analysis so wide diffs bail out without parsing hundreds of files.
      for (const hit of hits) {
        if (closure.has(hit)) continue;
        const hitAbs = path.join(root, hit);
        if (!existsSync(hitAbs)) continue;
        const hitContent = readFileIfImportingTarget(
          hitAbs,
          hit,
          needleList,
          targetKeySet,
          matchOptions
        );
        if (hitContent === null) continue;
        if (!addClosure(hit)) return null;
        if (!TEST_FILE_RE.test(hit)) {
          matchedHits.push({ hit, hitContent });
        }
      }
    }
    for (const { hit, hitContent } of matchedHits) {
      if (
        importerLeaksTargetIntoExports({
          importerPath: hit,
          importerSource: hitContent,
          matchesSpec: (spec) =>
            specMatchesTarget(
              hit,
              spec,
              needleList,
              targetKeySet,
              matchOptions
            ),
          root,
        })
      ) {
        queue.push(hit);
      }
    }
  }

  const dirList = [...dirTargets];
  const merged = new Set(dirList);
  for (const file of closure) {
    if (dirList.some((dir) => file === dir || file.startsWith(`${dir}/`))) {
      continue;
    }
    merged.add(file);
  }
  return [...merged].sort((a, b) => a.localeCompare(b));
};
