import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { getPackageManager } from '../deps/utils/get-package-manager';
import { createCodemodCommandRegistrar, toCodemodJsonOutput } from './cli';
import {
  buildLegacyUdecodePackageJsonDiagnostic,
  buildSlateOverridesPackageJsonDiagnostic,
  buildUnbumpedPlatejsPackageJsonDiagnostic,
  collectSourceFiles,
  inspectOwningPackageJsonForV54,
  type PackageJsonSwapResult,
  updateOwningPackageJson,
} from './package-json';
import { CODEMODS, getCodemod } from './registry';
import type { CodemodDiagnostic, CodemodTransformResult } from './types';

export { toCodemodJsonOutput };
export type { PackageJsonSwapResult } from './package-json';
export type { CodemodJsonOutput, CodemodJsonPackageJson } from './types';

export type RunCodemodOptions = Readonly<{
  cwd?: string;
  dry?: boolean;
  force?: boolean;
  install?: boolean;
  json?: boolean;
  packageJson?: boolean;
  path?: string;
  print?: boolean;
  transform: string;
  yes?: boolean;
}>;

export type RunCodemodSummary = Readonly<{
  changedFiles: readonly string[];
  codemod: string;
  cwd: string;
  diagnostics: readonly CodemodDiagnostic[];
  dryRun: boolean;
  filesChanged: number;
  filesScanned: number;
  filesSkipped: number;
  packageJson: PackageJsonSwapResult;
  printed: ReadonlyArray<Readonly<{ code: string; file: string }>>;
  target: string;
}>;

const extractSyntaxErrorLocation = (
  error: unknown
): { column: number; line: number } => {
  const candidates = [error, error instanceof Error ? error.cause : undefined];
  for (const candidate of candidates) {
    if (
      candidate &&
      typeof candidate === 'object' &&
      'loc' in candidate &&
      candidate.loc &&
      typeof candidate.loc === 'object'
    ) {
      const loc = candidate.loc as { column?: unknown; line?: unknown };
      if (typeof loc.line === 'number') {
        return {
          column: typeof loc.column === 'number' ? loc.column + 1 : 1,
          line: loc.line,
        };
      }
    }
  }
  return { column: 1, line: 1 };
};

const getDirtyGitFiles = (cwd: string): string[] | null => {
  try {
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return status
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
};

export const runCodemod = async (
  options: RunCodemodOptions
): Promise<RunCodemodSummary> => {
  if (options.json && options.print) {
    throw new Error('Cannot combine --json with --print.');
  }

  const codemod = getCodemod(options.transform);
  if (!codemod) {
    const available = CODEMODS.map((c) => c.id).join(', ');
    throw new Error(
      `Unknown codemod "${options.transform}". Available codemods: ${available}`
    );
  }

  const cwd = resolve(options.cwd ?? process.cwd());
  const targetPath = resolve(cwd, options.path ?? '.');
  let targetStats: ReturnType<typeof statSync>;
  try {
    targetStats = statSync(targetPath);
  } catch {
    throw new Error(`Target path does not exist: ${targetPath}`);
  }

  const dry = Boolean(options.dry);
  const force = Boolean(options.force);

  // Dirty git working tree guard: ONLY --force bypasses it (never --yes / non-TTY).
  if (!dry && !force) {
    const dirty = getDirtyGitFiles(cwd);
    if (dirty && dirty.length > 0) {
      const preview = dirty.slice(0, 10).join('\n  ');
      const extra =
        dirty.length > 10 ? `\n  ... and ${dirty.length - 10} more` : '';
      throw new Error(
        `Git working tree has uncommitted changes:\n  ${preview}${extra}\nCommit or stash your changes first, or pass --force to run anyway.`
      );
    }
  }

  const files = collectSourceFiles(targetPath, targetStats);
  const shouldUpdatePackageJson =
    Boolean(codemod.updatesPackageJson) && options.packageJson !== false;
  const transformedContents = shouldUpdatePackageJson
    ? new Map<string, string>()
    : undefined;
  const changedFiles: string[] = [];
  const diagnostics: CodemodDiagnostic[] = [];
  const printed: Array<{ code: string; file: string }> = [];
  let filesChanged = 0;
  let filesSkipped = 0;

  for (const file of files) {
    const source = readFileSync(file, 'utf-8');
    let result: CodemodTransformResult;
    try {
      result = codemod.transform({ filePath: file, source });
    } catch (error) {
      const loc = extractSyntaxErrorLocation(error);
      const reason = error instanceof Error ? error.message : String(error);
      diagnostics.push({
        code: 'codemod-syntax-error',
        column: loc.column,
        file,
        hint: 'Fix the syntax error in this file and re-run the codemod.',
        kind: 'manual',
        line: loc.line,
        message: `Skipped file due to syntax error: ${reason}`,
      });
      transformedContents?.set(file, source);
      filesSkipped += 1;
      continue;
    }

    diagnostics.push(...result.diagnostics);
    transformedContents?.set(file, result.changed ? result.code : source);

    if (result.skipped) {
      filesSkipped += 1;
      continue;
    }

    if (result.changed) {
      filesChanged += 1;
      changedFiles.push(file);
      if (options.print) {
        printed.push({ code: result.code, file });
      }
      if (!dry) {
        writeFileSync(file, result.code, 'utf-8');
      }
    }
  }

  let packageJson: PackageJsonSwapResult = {
    addedPlatejs: false,
    packageJsonPath: null,
    residualFiles: [],
    updated: false,
  };

  if (shouldUpdatePackageJson) {
    if (filesChanged > 0) {
      packageJson = updateOwningPackageJson(
        targetPath,
        dry,
        codemod.packageJsonPolicy,
        { targetStats, transformedContents }
      );
    } else if (codemod.packageJsonPolicy === 'v53-to-v54') {
      const scannedSet = new Set(files);
      const hasPendingPackageChanges = (packageRoot: string): boolean => {
        for (const pkgFile of collectSourceFiles(packageRoot)) {
          if (scannedSet.has(pkgFile)) continue;
          let pkgSource: string;
          try {
            pkgSource = readFileSync(pkgFile, 'utf-8');
          } catch {
            continue;
          }
          try {
            const check = codemod.transform({
              filePath: pkgFile,
              source: pkgSource,
            });
            if (check.changed) return true;
          } catch {
            return true;
          }
        }
        return false;
      };
      packageJson = inspectOwningPackageJsonForV54(
        targetPath,
        targetStats,
        dry,
        hasPendingPackageChanges
      );
    }

    if (
      !dry &&
      packageJson.updated &&
      packageJson.packageJsonPath &&
      options.install !== false
    ) {
      const packageRoot = dirname(packageJson.packageJsonPath);
      const pm = await getPackageManager(packageRoot);
      execFileSync(pm, ['install'], {
        cwd: packageRoot,
        // In --json mode, route package manager stdout to stderr so stdout
        // remains a single parseable JSON document.
        stdio: options.json ? ['ignore', 2, 2] : 'inherit',
      });
    }
  }

  if (
    packageJson.packageJsonPath &&
    packageJson.legacyUdecodePackages &&
    packageJson.legacyUdecodePackages.length > 0
  ) {
    diagnostics.push(
      buildLegacyUdecodePackageJsonDiagnostic(
        packageJson.packageJsonPath,
        packageJson.legacyUdecodePackages
      )
    );
  }

  if (
    packageJson.packageJsonPath &&
    packageJson.slateOverrides &&
    packageJson.slateOverrides.length > 0
  ) {
    diagnostics.push(
      buildSlateOverridesPackageJsonDiagnostic(
        packageJson.packageJsonPath,
        packageJson.slateOverrides
      )
    );
  }

  if (packageJson.packageJsonPath && packageJson.unbumpedPlatejsVersion) {
    diagnostics.push(
      buildUnbumpedPlatejsPackageJsonDiagnostic(
        packageJson.packageJsonPath,
        packageJson.unbumpedPlatejsVersion,
        packageJson.unbumpedPlatejsReasons ?? []
      )
    );
  }

  return {
    changedFiles,
    codemod: codemod.id,
    cwd,
    diagnostics,
    dryRun: dry,
    filesChanged,
    filesScanned: files.length,
    filesSkipped,
    packageJson,
    printed,
    target: targetPath,
  };
};

export const registerCodemodCommand = createCodemodCommandRegistrar(runCodemod);
