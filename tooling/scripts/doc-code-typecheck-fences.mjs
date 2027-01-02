import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  readFenceMetaCache,
  writeFenceMetaCache,
} from './doc-code-typecheck-cache.mjs';
import {
  makeFindingIdentity,
  normalizeMessage,
  writeIfChanged,
} from './doc-code-typecheck-paths.mjs';
import {
  buildPrelude,
  collectTopLevelBoundNames,
  extractDocCodeFences,
  extractPreludeEntries,
  hasModuleSyntax,
  toPosix,
  ts,
} from './doc-code-typecheck-prelude.mjs';

const BUSINESS_PRIVATE_IMPORT_RE = /['"]@\/server\/plate-security\/[^'"]+['"]/u;
const PRO_PRIVATE_IMPORT_RE =
  /['"](?:@\/lib\/(?:agent-starter|board|deck|deep-research|doc-share|live-blocks|mcp-apps)\/[^'"]+|\.\/e2e\/[^'"]+)['"]/u;

export function emitDocCodeFences({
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
}) {
  const legacyFenceFindings = [];
  const pseudoFenceFindings = [];
  const pseudoFindings = [];
  const syntaxFindings = [];
  const emittedMap = new Map();

  const fenceCachePath = path.join(resolvedCacheDir, 'fence-meta-cache.json');
  const prevFenceCache = cold ? {} : readFenceMetaCache(fenceCachePath);
  const nextFenceCache = {};
  const fenceEnvKey = `${hasBusinessRegistry ? 1 : 0}:${hasProRegistry ? 1 : 0}:${ambientImportPath ?? ''}`;
  let fenceCacheDirty = false;

  let totalFences = 0;
  let parseableFences = 0;
  let privateSkippedCount = 0;
  let pseudoCount = 0;
  let legacyCount = 0;

  for (const relFile of files) {
    const absFile = path.join(resolvedRoot, relFile);
    const source = readFileSync(absFile, 'utf-8');
    const sourceHash = createHash('sha256')
      .update(fenceEnvKey)
      .update('\0')
      .update(source)
      .digest('hex');
    const cachedEntry = prevFenceCache[relFile];
    const sourceLines = source.split(/\r?\n/u);

    if (
      cachedEntry &&
      cachedEntry.hash === sourceHash &&
      cachedEntry.emitted.every((item) =>
        existsSync(path.join(fencesDir, item.relEmitted))
      )
    ) {
      nextFenceCache[relFile] = cachedEntry;
      totalFences += cachedEntry.totalFences;
      parseableFences += cachedEntry.parseableFences;
      privateSkippedCount += cachedEntry.privateSkippedCount;
      pseudoCount += cachedEntry.pseudoCount;
      legacyCount += cachedEntry.legacyCount;
      legacyFenceFindings.push(...cachedEntry.legacyFenceFindings);
      pseudoFenceFindings.push(...cachedEntry.pseudoFenceFindings);
      pseudoFindings.push(...cachedEntry.pseudoFindings);
      syntaxFindings.push(...cachedEntry.syntaxFindings);
      for (const item of cachedEntry.emitted) {
        const emittedPath = path.join(fencesDir, item.relEmitted);
        keepFiles.add(emittedPath);
        emittedMap.set(toPosix(emittedPath), {
          fence: item.fence,
          preludeLineCount: item.preludeLineCount,
          sourceLines,
        });
      }
      continue;
    }

    fenceCacheDirty = true;
    const fences = extractDocCodeFences(source, relFile);
    const pagePreludeEntries = [];
    const fileLegacyFindings = [];
    const filePseudoFenceFindings = [];
    const filePseudoFindings = [];
    const fileSyntaxFindings = [];
    const fileEmitted = [];
    let fileTotal = 0;
    let fileParseable = 0;
    let filePrivateSkipped = 0;
    let filePseudo = 0;
    let fileLegacy = 0;

    for (const fence of fences) {
      fileTotal += 1;

      if (fence.isPseudo) {
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        if (!fence.pseudoReason) {
          const message =
            'Code fence marked `pseudo` must declare a non-empty `reason="..."`.';
          filePseudoFindings.push({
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
          filePseudo += 1;
          filePseudoFenceFindings.push({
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
        fileLegacy += 1;
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        const firstCodeLine = fence.code
          .split(/\r?\n/u)
          .find((l) => l.trim().length > 0);
        const identity =
          fence.isLegacyByComment && firstCodeLine
            ? `${lineText.trim()} | ${firstCodeLine.trim()}`
            : lineText.trim();
        fileLegacyFindings.push({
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
        filePrivateSkipped += 1;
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
          fileSyntaxFindings.push({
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

      fileParseable += 1;
      const currentBound = collectTopLevelBoundNames(sf);
      const { preludeLineCount, text: preludeText } = buildPrelude(
        pagePreludeEntries,
        currentBound,
        ambientImportPath
      );
      const moduleFooter = hasModuleSyntax(sf) ? '' : '\nexport {};\n';
      const emittedContent = `${preludeText}${fence.code}${moduleFooter}`;

      const safeStem = relFile.replace(/[^A-Za-z0-9/_.-]/gu, '_');
      const relEmitted = `${safeStem}__fence_${String(fence.index).padStart(3, '0')}.tsx`;
      const emittedPath = path.join(fencesDir, relEmitted);
      writeIfChanged(emittedPath, emittedContent);
      keepFiles.add(emittedPath);

      const metaFence = {
        code: fence.code,
        file: fence.file,
        index: fence.index,
        startLine: fence.startLine,
      };
      emittedMap.set(toPosix(emittedPath), {
        fence: metaFence,
        preludeLineCount,
        sourceLines,
      });
      fileEmitted.push({
        fence: metaFence,
        preludeLineCount,
        relEmitted,
      });

      pagePreludeEntries.push(...extractPreludeEntries(sf));
    }

    totalFences += fileTotal;
    parseableFences += fileParseable;
    privateSkippedCount += filePrivateSkipped;
    pseudoCount += filePseudo;
    legacyCount += fileLegacy;
    legacyFenceFindings.push(...fileLegacyFindings);
    pseudoFenceFindings.push(...filePseudoFenceFindings);
    pseudoFindings.push(...filePseudoFindings);
    syntaxFindings.push(...fileSyntaxFindings);

    nextFenceCache[relFile] = {
      emitted: fileEmitted,
      hash: sourceHash,
      legacyCount: fileLegacy,
      legacyFenceFindings: fileLegacyFindings,
      parseableFences: fileParseable,
      privateSkippedCount: filePrivateSkipped,
      pseudoCount: filePseudo,
      pseudoFenceFindings: filePseudoFenceFindings,
      pseudoFindings: filePseudoFindings,
      syntaxFindings: fileSyntaxFindings,
      totalFences: fileTotal,
    };
  }

  if (
    fenceCacheDirty ||
    Object.keys(prevFenceCache).length !== Object.keys(nextFenceCache).length
  ) {
    writeFenceMetaCache(fenceCachePath, nextFenceCache);
  }

  return {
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
  };
}
