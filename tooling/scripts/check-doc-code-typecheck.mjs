#!/usr/bin/env node
// Source-based TypeScript typecheck gate for Markdown/MDX code fences across
// English content/docs/**/*.mdx and skills/plate/**/*.md.
//
// Splits syntax errors from type diagnostics via @typescript/typescript6 before
// batch-compiling all parseable fences as .tsx with workspace source paths,
// apps/www tsconfig aliases + node_modules resolution, per-page preludes,
// checked-in ambient snippet bindings, and a shrink-only finding-baseline.mjs
// baseline (including shrink-only pseudo-fence and legacy-fence caps).
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  collectDocCodeGitState,
  readDocCodePassCache,
  resolveDocCodeSharedCacheRoot,
  saveDocCodeBuildCache,
  seedDocCodeBuildCache,
  tryDocCodeProgramDeltaHit,
  writeDocCodePassCache,
  writeDocCodeProgramSnapshot,
} from './doc-code-typecheck-cache.mjs';
import {
  formatReport,
  runTscCompilation,
} from './doc-code-typecheck-compile.mjs';
import { emitDocCodeFences } from './doc-code-typecheck-fences.mjs';
import {
  AMBIENT_DECLS_PATH,
  BASELINE_PATH,
  DEFAULT_ROOT,
  DOC_CODE_RULES,
  ensureWwwNodeModulesLink,
  groupDocFindings,
  loadWorkspacePaths,
  pruneStaleFiles,
} from './doc-code-typecheck-paths.mjs';
import {
  collectFiles,
  extractDocCodeFences,
  toPosix,
} from './doc-code-typecheck-prelude.mjs';
import { CODE_FENCE_LANGS, parseFenceMeta } from './doc-fence-meta.mjs';
import { enforceBaseline } from './finding-baseline.mjs';

export {
  AMBIENT_DECLS_PATH,
  BASELINE_PATH,
  CODE_FENCE_LANGS,
  DOC_CODE_RULES,
  extractDocCodeFences,
  groupDocFindings,
  loadWorkspacePaths,
  parseFenceMeta,
};

function ensureDirectorySymlink(linkPath, targetPath) {
  mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() && readlinkSync(linkPath) === targetPath) {
      return;
    }
    rmSync(linkPath, { force: true, recursive: true });
  } catch {
    // Link does not exist yet.
  }
  symlinkSync(targetPath, linkPath, 'dir');
}

export function checkDocCodeTypecheck({
  ambientPath,
  cacheDir,
  cold = false,
  pathsOverride,
  root = DEFAULT_ROOT,
  tscBinary,
} = {}) {
  const startedAt = performance.now();
  const resolvedRoot = realpathSync(path.resolve(root));
  const resolvedCacheDir = cacheDir
    ? path.resolve(cacheDir)
    : path.join(resolvedRoot, '.tmp/doc-code-typecheck');
  const fencesDir = path.join(resolvedCacheDir, 'fences');
  const buildInfoPath = path.join(
    resolvedCacheDir,
    'doc-code-typecheck.tsbuildinfo'
  );

  const isCacheInsideRoot =
    !pathsOverride && resolvedCacheDir.startsWith(`${resolvedRoot}${path.sep}`);

  if (cold && existsSync(resolvedCacheDir)) {
    const nmLink = path.join(resolvedCacheDir, 'node_modules');
    try {
      lstatSync(nmLink);
      unlinkSync(nmLink);
    } catch {
      // No symlink present.
    }
    rmSync(resolvedCacheDir, { force: true, recursive: true });
  }
  const seeded =
    !cold && isCacheInsideRoot
      ? seedDocCodeBuildCache({
          buildInfoPath,
          resolvedCacheDir,
          resolvedRoot,
        })
      : false;
  const mode = existsSync(buildInfoPath) ? 'warm' : 'cold';
  mkdirSync(fencesDir, { recursive: true });
  if (!pathsOverride) {
    ensureWwwNodeModulesLink(resolvedCacheDir, resolvedRoot);
  }

  const resolvedAmbient = ambientPath
    ? path.resolve(ambientPath)
    : existsSync(path.join(resolvedRoot, AMBIENT_DECLS_PATH))
      ? path.join(resolvedRoot, AMBIENT_DECLS_PATH)
      : null;
  const ambientImportPath = resolvedAmbient
    ? isCacheInsideRoot
      ? '#doc-code-ambient'
      : toPosix(resolvedAmbient).replace(/\.d\.ts$/u, '')
    : null;

  const hasBusinessRegistry = existsSync(
    path.join(resolvedRoot, 'business/src/registry')
  );
  const proPlaywrightDir = path.join(
    resolvedRoot,
    'api/pro/registry/playwright-suite'
  );
  const hasProRegistry = existsSync(
    path.join(resolvedRoot, 'api/pro/registry')
  );
  const hasProPlaywright = existsSync(proPlaywrightDir);

  const files = collectFiles(resolvedRoot);
  const keepFiles = new Set();

  if (!pathsOverride && hasProPlaywright) {
    const e2eLinkPath = path.join(fencesDir, 'content/docs/pro/slices/e2e');
    ensureDirectorySymlink(e2eLinkPath, proPlaywrightDir);
    keepFiles.add(e2eLinkPath);
  }

  const {
    emittedMap,
    fenceCacheDirty,
    legacyCount,
    legacyFenceFindings,
    parseableFences,
    privateSkippedCount,
    pseudoCount,
    pseudoFenceFindings,
    pseudoFindings,
    syntaxFindings,
    totalFences,
  } = emitDocCodeFences({
    ambientImportPath,
    cold,
    fencesDir,
    files,
    hasBusinessRegistry,
    hasProRegistry,
    keepFiles,
    pathsOverride,
    resolvedCacheDir,
    resolvedRoot,
  });

  pruneStaleFiles(fencesDir, keepFiles);

  const { compileMs, typeFindings } = runTscCompilation({
    emittedMap,
    pathsOverride,
    resolvedAmbient,
    resolvedCacheDir,
    resolvedRoot,
    tscBinary,
  });

  if (!cold && !cacheDir && isCacheInsideRoot && (!seeded || fenceCacheDirty)) {
    saveDocCodeBuildCache({
      buildInfoPath,
      resolvedCacheDir,
      resolvedRoot,
    });
  }

  const findings = [
    ...legacyFenceFindings,
    ...pseudoFenceFindings,
    ...pseudoFindings,
    ...syntaxFindings,
    ...typeFindings,
  ];
  const grouped = groupDocFindings(findings);
  const totalMs = Math.round(performance.now() - startedAt);

  return {
    compileMs,
    fileCount: files.length,
    findings,
    grouped,
    legacyCount,
    legacyFenceFindings,
    mode,
    parseableFences,
    privateSkippedCount,
    pseudoCount,
    pseudoFenceFindings,
    pseudoFindings,
    syntaxFindings,
    totalFences,
    totalMs,
    typeFindings,
    v53Count: legacyCount,
  };
}

export function runDocCodeTypecheck({
  ambientPath,
  base,
  cacheDir,
  cold = false,
  mode = 'check',
  pathsOverride,
  root = DEFAULT_ROOT,
  tscBinary,
} = {}) {
  const canUsePassCache =
    (mode === 'check' || mode === 'light') &&
    !cold &&
    !pathsOverride &&
    !ambientPath &&
    !cacheDir &&
    !base;
  const resolvedRoot = canUsePassCache
    ? realpathSync(path.resolve(root))
    : null;
  const gitState = canUsePassCache
    ? collectDocCodeGitState(resolvedRoot, { tscBinary })
    : null;
  const passHash = gitState?.passHash ?? null;
  const cacheRoot =
    canUsePassCache && resolvedRoot
      ? resolveDocCodeSharedCacheRoot(resolvedRoot)
      : null;
  if (passHash) {
    const cached =
      readDocCodePassCache(resolvedRoot, passHash) ??
      tryDocCodeProgramDeltaHit(cacheRoot, gitState, resolvedRoot);
    if (cached) {
      if (!readDocCodePassCache(resolvedRoot, passHash)) {
        writeDocCodePassCache(resolvedRoot, passHash, cached);
      }
      return {
        exitCode: 0,
        result: {
          compileMs: 0,
          fileCount: cached.fileCount,
          findings: [],
          grouped: {},
          legacyCount: cached.legacyCount,
          legacyFenceFindings: [],
          mode: 'cached',
          parseableFences: cached.parseableFences,
          privateSkippedCount: cached.privateSkippedCount ?? 0,
          pseudoCount: cached.pseudoCount,
          pseudoFenceFindings: [],
          pseudoFindings: [],
          syntaxFindings: [],
          totalFences: cached.totalFences,
          totalMs: 0,
          typeFindings: [],
          v53Count: cached.legacyCount,
        },
      };
    }
  }

  const result = checkDocCodeTypecheck({
    ambientPath,
    cacheDir,
    cold,
    pathsOverride,
    root,
    tscBinary,
  });

  if (mode === 'init') {
    mkdirSync(path.dirname(path.join(root, BASELINE_PATH)), {
      recursive: true,
    });
  }
  const exitCode = enforceBaseline({
    base,
    file: BASELINE_PATH,
    found: result.grouped,
    lowerCommand: 'node tooling/scripts/check-doc-code-typecheck.mjs --lower',
    mode,
    newFindingsHelp:
      'Fix each new doc/skill code fence error (and never grow pseudo/legacy exemptions or doc-code-typecheck-baseline.json).',
    root,
    rules: DOC_CODE_RULES,
  });

  if (exitCode === 0 && passHash) {
    const summary = {
      fileCount: result.fileCount,
      legacyCount: result.legacyCount,
      parseableFences: result.parseableFences,
      privateSkippedCount: result.privateSkippedCount,
      pseudoCount: result.pseudoCount,
      totalFences: result.totalFences,
    };
    writeDocCodePassCache(resolvedRoot, passHash, summary);
    writeDocCodeProgramSnapshot(cacheRoot, {
      buildInfoPath: path.join(
        resolvedRoot,
        '.tmp/doc-code-typecheck/doc-code-typecheck.tsbuildinfo'
      ),
      gitState,
      resolvedRoot,
      summary,
    });
  }

  return { exitCode, result };
}

function main(argv = process.argv.slice(2)) {
  const noBaseline = argv.includes('--no-baseline');
  const cold = argv.includes('--cold');
  const json = argv.includes('--json');
  const mode = argv.includes('--init')
    ? 'init'
    : argv.includes('--lower')
      ? 'lower'
      : argv.includes('--light')
        ? 'light'
        : 'check';

  if (json || noBaseline) {
    const result = checkDocCodeTypecheck({ cold, root: DEFAULT_ROOT });
    const privateNote =
      result.privateSkippedCount > 0
        ? ` privateSkipped=${result.privateSkippedCount}`
        : '';
    const timingLine = `[doc-code-typecheck] mode=${result.mode} files=${result.fileCount} fences=${result.totalFences} parseable=${result.parseableFences}${privateNote} syntax=${result.syntaxFindings.length} type=${result.typeFindings.length} pseudo=${result.pseudoCount} legacy=${result.legacyCount} pseudoErrors=${result.pseudoFindings.length} compile=${result.compileMs}ms total=${result.totalMs}ms`;

    if (json) {
      console.info(
        JSON.stringify(
          {
            compileMs: result.compileMs,
            fileCount: result.fileCount,
            legacyCount: result.legacyCount,
            mode: result.mode,
            parseableFences: result.parseableFences,
            pseudoCount: result.pseudoCount,
            pseudoErrors: result.pseudoFindings.length,
            syntaxErrors: result.syntaxFindings.length,
            totalFences: result.totalFences,
            totalMs: result.totalMs,
            typeErrors: result.typeFindings.length,
          },
          null,
          2
        )
      );
      return result.findings.length === 0 ? 0 : 1;
    }

    console.info(timingLine);
    if (result.findings.length > 0) {
      console.error(formatReport(result));
      console.error(
        `[doc-code-typecheck] failed with ${result.findings.length} finding(s) (--no-baseline).`
      );
      return 1;
    }
    console.info(
      '[doc-code-typecheck] passed with 0 findings (--no-baseline).'
    );
    return 0;
  }

  const { exitCode, result } = runDocCodeTypecheck({
    cold,
    mode,
    root: DEFAULT_ROOT,
  });
  console.info(
    `[doc-code-typecheck] mode=${result.mode} files=${result.fileCount} fences=${result.totalFences} parseable=${result.parseableFences} syntax=${result.syntaxFindings.length} type=${result.typeFindings.length} pseudo=${result.pseudoCount} legacy=${result.legacyCount} pseudoErrors=${result.pseudoFindings.length} compile=${result.compileMs}ms total=${result.totalMs}ms`
  );
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main();
}
