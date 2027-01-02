import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

import {
  loadWorkspacePaths,
  makeTypeFindingIdentity,
  normalizeMessage,
  resolveTscBinary,
  writeIfChanged,
} from './doc-code-typecheck-paths.mjs';
import { toPosix } from './doc-code-typecheck-prelude.mjs';

const FILE_DIAGNOSTIC_RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/u;
const GLOBAL_DIAGNOSTIC_RE = /^error (TS\d+): (.*)$/u;

export function runTscCompilation({
  emittedMap,
  pathsOverride,
  resolvedAmbient,
  resolvedCacheDir,
  resolvedRoot,
  tscBinary,
}) {
  const typeFindings = [];
  if (emittedMap.size === 0) {
    return { compileMs: 0, typeFindings };
  }

  const isCacheInsideRoot =
    !pathsOverride && resolvedCacheDir.startsWith(`${resolvedRoot}${path.sep}`);
  const toConfigPath = (absPath) =>
    isCacheInsideRoot
      ? toPosix(path.relative(resolvedCacheDir, absPath))
      : toPosix(absPath);
  const rawPaths = pathsOverride ?? loadWorkspacePaths(resolvedRoot);
  const paths = isCacheInsideRoot
    ? {
        ...Object.fromEntries(
          Object.entries(rawPaths).map(([key, targets]) => [
            key,
            targets.map((target) => toConfigPath(target)),
          ])
        ),
        ...(resolvedAmbient
          ? { '#doc-code-ambient': [toConfigPath(resolvedAmbient)] }
          : {}),
      }
    : rawPaths;
  const tsconfig = {
    compilerOptions: {
      allowJs: true,
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      incremental: true,
      isolatedModules: true,
      jsx: 'react-jsx',
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      noEmit: true,
      noUncheckedSideEffectImports: false,
      noUnusedLocals: false,
      noUnusedParameters: false,
      paths,
      resolveJsonModule: true,
      skipLibCheck: true,
      strict: true,
      target: 'ESNext',
      tsBuildInfoFile: './doc-code-typecheck.tsbuildinfo',
      types: existsSync(path.join(resolvedRoot, 'node_modules/@types/node'))
        ? ['node']
        : [],
    },
    include: [
      ...(resolvedAmbient ? [toConfigPath(resolvedAmbient)] : []),
      './fences/**/*.tsx',
    ],
  };
  writeIfChanged(
    path.join(resolvedCacheDir, 'tsconfig.json'),
    `${JSON.stringify(tsconfig, null, 2)}\n`
  );

  const compileStart = performance.now();
  const tsc = tscBinary ?? resolveTscBinary(resolvedRoot);
  const run = spawnSync(
    tsc,
    ['-p', path.join(resolvedCacheDir, 'tsconfig.json'), '--pretty', 'false'],
    {
      cwd: resolvedRoot,
      encoding: 'utf-8',
      maxBuffer: 128 * 1024 * 1024,
    }
  );
  const compileMs = Math.round(performance.now() - compileStart);

  const stdout = run.stdout ?? '';
  const stderr = run.stderr ?? '';
  const combinedOutput = [stdout, stderr].filter(Boolean).join('\n');

  if (run.error) {
    throw new Error(`Failed to execute ${tsc}: ${run.error.message}`);
  }
  if (run.signal) {
    throw new Error(
      `TypeScript compiler terminated by signal ${run.signal}${combinedOutput ? `:\n${combinedOutput.slice(0, 2000)}` : ''}`
    );
  }
  if (stderr.trim().length > 0) {
    throw new Error(
      `TypeScript compiler wrote to stderr (exit ${run.status}):\n${stderr.trim().slice(0, 2000)}`
    );
  }

  const externalDiagnostics = [];
  const unrecognizedLines = [];
  let parsedDiagnostics = 0;
  let inDiagnostic = false;

  for (const rawLine of stdout.split(/\r?\n/u)) {
    if (rawLine.trim().length === 0) {
      inDiagnostic = false;
      continue;
    }

    const globalMatch = GLOBAL_DIAGNOSTIC_RE.exec(rawLine);
    if (globalMatch) {
      inDiagnostic = true;
      externalDiagnostics.push(rawLine.trim());
      continue;
    }

    const match = FILE_DIAGNOSTIC_RE.exec(rawLine);
    if (match) {
      inDiagnostic = true;
      const [, rawFile, rawLineNum, rawColNum, code, rawMessage] = match;
      const diagFull = path.resolve(resolvedRoot, rawFile);
      const absDiagPath = toPosix(
        existsSync(diagFull) ? realpathSync(diagFull) : diagFull
      );
      const meta = emittedMap.get(absDiagPath);
      if (!meta) {
        externalDiagnostics.push(rawLine.trim());
        continue;
      }

      parsedDiagnostics += 1;

      const emittedLine = Number(rawLineNum);
      if (emittedLine <= meta.preludeLineCount) continue;

      const fenceRelativeLine = emittedLine - meta.preludeLineCount;
      const fenceLineCount = meta.fence.code.split('\n').length;
      if (fenceRelativeLine > fenceLineCount) continue;

      const origLine = meta.fence.startLine + fenceRelativeLine - 1;
      const lineText = meta.sourceLines[origLine - 1] ?? '';
      const message = normalizeMessage(
        rawMessage,
        resolvedRoot,
        resolvedCacheDir
      );
      typeFindings.push({
        code,
        column: Number(rawColNum),
        file: meta.fence.file,
        identity: makeTypeFindingIdentity(code, lineText),
        line: origLine,
        message,
        rule: 'type',
      });
      continue;
    }

    if (inDiagnostic && /^\s+/u.test(rawLine)) {
      continue;
    }

    inDiagnostic = false;
    unrecognizedLines.push(rawLine);
  }

  if (unrecognizedLines.length > 0) {
    throw new Error(
      `TypeScript compiler emitted ${unrecognizedLines.length} unrecognized stdout line(s) (exit ${run.status}):\n${unrecognizedLines.slice(0, 30).join('\n')}`
    );
  }
  if (externalDiagnostics.length > 0) {
    throw new Error(
      `TypeScript compiler reported ${externalDiagnostics.length} diagnostic(s) outside generated doc fences:\n${externalDiagnostics.slice(0, 30).join('\n')}`
    );
  }
  if (run.status !== 0 && parsedDiagnostics === 0) {
    throw new Error(
      `TypeScript compiler exited with status ${run.status} and produced 0 diagnostics${combinedOutput ? `:\n${combinedOutput.slice(0, 2000)}` : ''}`
    );
  }

  return { compileMs, typeFindings };
}

export function formatReport(result) {
  const lines = [];
  if (result.pseudoFindings.length > 0) {
    lines.push(`Pseudo-meta findings (${result.pseudoFindings.length}):`);
    for (const f of result.pseudoFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: [${f.code}] ${f.message}`);
    }
  }
  if (result.pseudoFenceFindings.length > 0) {
    lines.push(`Pseudo fences (${result.pseudoFenceFindings.length}):`);
    for (const f of result.pseudoFenceFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: ${f.identity}`);
    }
  }
  if (result.legacyFenceFindings.length > 0) {
    lines.push(`Legacy v53 fences (${result.legacyFenceFindings.length}):`);
    for (const f of result.legacyFenceFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: ${f.identity}`);
    }
  }
  if (result.syntaxFindings.length > 0) {
    lines.push(`Syntax findings (${result.syntaxFindings.length}):`);
    for (const f of result.syntaxFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}:${f.column}: [${f.code}] ${f.message}`);
    }
  }
  if (result.typeFindings.length > 0) {
    lines.push(`Type findings (${result.typeFindings.length}):`);
    for (const f of result.typeFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}:${f.column}: [${f.code}] ${f.message}`);
    }
  }
  return lines.join('\n');
}
