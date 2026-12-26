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
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  formatReport,
  runTscCompilation,
} from './doc-code-typecheck-compile.mjs';
import {
  AMBIENT_DECLS_PATH,
  BASELINE_PATH,
  DEFAULT_ROOT,
  DOC_CODE_RULES,
  ensureWwwNodeModulesLink,
  groupDocFindings,
  loadWorkspacePaths,
  makeFindingIdentity,
  normalizeMessage,
  pruneStaleFiles,
  writeIfChanged,
} from './doc-code-typecheck-paths.mjs';
import {
  buildPrelude,
  collectFiles,
  collectTopLevelBoundNames,
  extractDocCodeFences,
  extractPreludeEntries,
  hasModuleSyntax,
  toPosix,
  ts,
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

const BUSINESS_PRIVATE_IMPORT_RE = /['"]@\/server\/plate-security\/[^'"]+['"]/u;
const PRO_PRIVATE_IMPORT_RE =
  /['"](?:@\/lib\/(?:agent-starter|board|deck|deep-research|doc-share|live-blocks|mcp-apps)\/[^'"]+|\.\/e2e\/[^'"]+)['"]/u;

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
    ? toPosix(resolvedAmbient).replace(/\.d\.ts$/u, '')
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
  const legacyFenceFindings = [];
  const pseudoFenceFindings = [];
  const pseudoFindings = [];
  const syntaxFindings = [];
  const emittedMap = new Map();
  const keepFiles = new Set();

  if (!pathsOverride && hasProPlaywright) {
    const e2eLinkPath = path.join(fencesDir, 'content/docs/pro/slices/e2e');
    ensureDirectorySymlink(e2eLinkPath, proPlaywrightDir);
    keepFiles.add(e2eLinkPath);
  }

  let totalFences = 0;
  let parseableFences = 0;
  let privateSkippedCount = 0;
  let pseudoCount = 0;
  let legacyCount = 0;

  for (const relFile of files) {
    const absFile = path.join(resolvedRoot, relFile);
    const source = readFileSync(absFile, 'utf-8');
    const sourceLines = source.split(/\r?\n/u);
    const fences = extractDocCodeFences(source, relFile);
    const pagePreludeEntries = [];

    for (const fence of fences) {
      totalFences += 1;

      if (fence.isPseudo) {
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        if (!fence.pseudoReason) {
          const message =
            'Code fence marked `pseudo` must declare a non-empty `reason="..."`.';
          pseudoFindings.push({
            code: 'PSEUDO_NO_REASON',
            file: relFile,
            identity: makeFindingIdentity(
              'PSEUDO_NO_REASON',
              lineText,
              message
            ),
            line: fence.openLine,
            message,
            rule: 'pseudo-meta',
          });
        } else {
          pseudoCount += 1;
          pseudoFenceFindings.push({
            code: 'PSEUDO_FENCE',
            file: relFile,
            identity: lineText.trim(),
            line: fence.openLine,
            message: `Pseudo code fence (${fence.pseudoReason})`,
            rule: 'pseudo-fence',
          });
        }
        continue;
      }

      if (fence.isLegacy) {
        legacyCount += 1;
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        const firstCodeLine = fence.code
          .split(/\r?\n/u)
          .find((l) => l.trim().length > 0);
        const identity =
          fence.isLegacyByComment && firstCodeLine
            ? `${lineText.trim()} | ${firstCodeLine.trim()}`
            : lineText.trim();
        legacyFenceFindings.push({
          code: 'LEGACY_FENCE',
          file: relFile,
          identity,
          line: fence.openLine,
          message: 'Legacy v53/legacy code fence exemption',
          rule: 'legacy-fence',
        });
        continue;
      }

      if (
        !pathsOverride &&
        ((!hasBusinessRegistry &&
          BUSINESS_PRIVATE_IMPORT_RE.test(fence.code)) ||
          (!hasProRegistry && PRO_PRIVATE_IMPORT_RE.test(fence.code)))
      ) {
        privateSkippedCount += 1;
        continue;
      }

      const virtualFileName = `${relFile}#fence-${fence.index}.tsx`;
      const sf = ts.createSourceFile(
        virtualFileName,
        fence.code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );

      if (sf.parseDiagnostics.length > 0) {
        for (const diag of sf.parseDiagnostics) {
          const pos =
            typeof diag.start === 'number'
              ? sf.getLineAndCharacterOfPosition(diag.start)
              : { character: 0, line: 0 };
          const origLine = fence.startLine + pos.line;
          const lineText = sourceLines[origLine - 1] ?? '';
          const code = `TS${diag.code}`;
          const message = normalizeMessage(
            ts.flattenDiagnosticMessageText(diag.messageText, ' '),
            resolvedRoot,
            resolvedCacheDir
          );
          syntaxFindings.push({
            code,
            column: pos.character + 1,
            file: relFile,
            identity: makeFindingIdentity(code, lineText, message),
            line: origLine,
            message,
            rule: 'syntax',
          });
        }
        continue;
      }

      parseableFences += 1;
      const currentBound = collectTopLevelBoundNames(sf);
      const { preludeLineCount, text: preludeText } = buildPrelude(
        pagePreludeEntries,
        currentBound,
        ambientImportPath
      );
      const moduleFooter = hasModuleSyntax(sf) ? '' : '\nexport {};\n';
      const emittedContent = `${preludeText}${fence.code}${moduleFooter}`;

      const safeStem = relFile.replace(/[^A-Za-z0-9/_.-]/gu, '_');
      const emittedPath = path.join(
        fencesDir,
        `${safeStem}__fence_${String(fence.index).padStart(3, '0')}.tsx`
      );
      writeIfChanged(emittedPath, emittedContent);
      keepFiles.add(emittedPath);

      emittedMap.set(toPosix(emittedPath), {
        fence,
        preludeLineCount,
        sourceLines,
      });

      pagePreludeEntries.push(...extractPreludeEntries(sf));
    }
  }

  pruneStaleFiles(fencesDir, keepFiles);

  const { compileMs, typeFindings } = runTscCompilation({
    emittedMap,
    pathsOverride,
    resolvedAmbient,
    resolvedCacheDir,
    resolvedRoot,
    tscBinary,
  });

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
