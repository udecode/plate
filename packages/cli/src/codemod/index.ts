import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import type { Command } from 'commander';
import kleur from 'kleur';
import prompts from 'prompts';

import { getPackageManager } from '../deps/utils/get-package-manager';
import {
  buildLegacyUdecodePackageJsonDiagnostic,
  buildSlateOverridesPackageJsonDiagnostic,
  collectSourceFiles,
  inspectOwningPackageJsonForV54,
  type PackageJsonSwapResult,
  updateOwningPackageJson,
} from './package-json';
import { CODEMODS, getCodemod } from './registry';
import type {
  CodemodDiagnostic,
  CodemodJsonOutput,
  CodemodTransformResult,
} from './types';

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
    } else if (codemod.packageJsonPolicy === 'v53-to-v54') {
      packageJson = inspectOwningPackageJsonForV54(targetPath, targetStats);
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

export const toCodemodJsonOutput = (
  summary: RunCodemodSummary
): CodemodJsonOutput => ({
  changedFiles: summary.changedFiles.map(
    (file) => relative(summary.cwd, file) || file
  ),
  codemod: summary.codemod,
  cwd: summary.cwd,
  diagnostics: summary.diagnostics.map((diag) => ({
    ...diag,
    file: relative(summary.cwd, diag.file) || diag.file,
  })),
  dryRun: summary.dryRun,
  filesChanged: summary.filesChanged,
  filesScanned: summary.filesScanned,
  filesSkipped: summary.filesSkipped,
  ok: !summary.diagnostics.some((diag) => diag.code === 'codemod-syntax-error'),
  ...(summary.packageJson.packageJsonPath
    ? {
        packageJson: {
          added: summary.packageJson.addedPlatejs ? ['platejs'] : [],
          changed: summary.packageJson.updated,
          kept: summary.packageJson.keptPackages ?? [],
          removed: summary.packageJson.removedPackages ?? [],
        },
      }
    : {}),
  target: relative(summary.cwd, summary.target) || '.',
});

const formatSummary = (
  summary: RunCodemodSummary,
  cwd: string,
  dry: boolean
): string => {
  const lines: string[] = [];
  const verb = dry ? 'Would transform' : 'Transformed';
  lines.push(
    kleur.bold(
      `${verb} ${summary.filesChanged} of ${summary.filesScanned} files (${summary.filesSkipped} skipped).`
    )
  );

  if (summary.packageJson.packageJsonPath) {
    const relPkg =
      relative(cwd, summary.packageJson.packageJsonPath) || 'package.json';
    if (summary.packageJson.updated) {
      const actions: string[] = [];
      if (summary.packageJson.addedPlatejs) actions.push('added platejs');
      if (summary.packageJson.removedPackages?.length) {
        actions.push(
          `removed ${summary.packageJson.removedPackages.join(', ')}`
        );
      }
      lines.push(
        `${dry ? 'Would update' : 'Updated'} ${relPkg} (${actions.join(', ')}).`
      );
    }
    if (summary.packageJson.residualFiles.length > 0) {
      lines.push(
        kleur.yellow(
          `Kept legacy packages in ${relPkg} because ${summary.packageJson.residualFiles.length} file(s) still reference them:`
        )
      );
      for (const file of summary.packageJson.residualFiles.slice(0, 10)) {
        lines.push(`  - ${relative(cwd, file)}`);
      }
    }
  }

  if (summary.diagnostics.length > 0) {
    const byKind = {
      manual: summary.diagnostics.filter((d) => d.kind === 'manual'),
      scaffold: summary.diagnostics.filter((d) => d.kind === 'scaffold'),
      warning: summary.diagnostics.filter((d) => d.kind === 'warning'),
    };
    lines.push(
      `\nDiagnostics: ${byKind.manual.length} manual, ${byKind.scaffold.length} scaffold, ${byKind.warning.length} warning`
    );
    for (const diag of summary.diagnostics) {
      const rel = relative(cwd, diag.file) || diag.file;
      const badge =
        diag.kind === 'manual'
          ? kleur.red('[manual]')
          : diag.kind === 'scaffold'
            ? kleur.cyan('[scaffold]')
            : kleur.yellow('[warning]');
      lines.push(
        `  ${badge} ${rel}:${diag.line}:${diag.column} (${diag.code}) ${diag.message}`
      );
      if (diag.hint) {
        lines.push(`    hint: ${diag.hint}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
};

export const registerCodemodCommand = (program: Command) => {
  program
    .command('codemod')
    .description('Run automated Plate migration codemods.')
    .argument('[transform]', 'codemod name (e.g. v53-to-v54)')
    .argument('[path]', 'target file or directory', '.')
    .option('--dry', 'preview changes without writing files or package.json')
    .option('--print', 'print transformed file contents to stdout')
    .option(
      '--json',
      'output one machine-readable JSON summary to stdout (implies non-interactive; routes install output to stderr; mutually exclusive with --print)'
    )
    .option(
      '--force',
      'run even when the git working tree has uncommitted changes'
    )
    .option('-y, --yes', 'skip interactive confirmation prompts')
    .option(
      '--no-install',
      'skip running package manager install after package.json update'
    )
    .option('--no-package-json', 'skip updating package.json dependencies')
    .option('--cwd <path>', 'working directory', process.cwd())
    .action(
      async (
        transformArg: string | undefined,
        pathArg: string | undefined,
        cliOptions: Readonly<{
          cwd: string;
          dry?: boolean;
          force?: boolean;
          install?: boolean;
          json?: boolean;
          packageJson?: boolean;
          print?: boolean;
          yes?: boolean;
        }>
      ) => {
        if (cliOptions.json && cliOptions.print) {
          throw new Error('Cannot combine --json with --print.');
        }

        const isInteractive =
          Boolean(process.stdin.isTTY) && !cliOptions.yes && !cliOptions.json;
        let transform = transformArg;
        let targetPath = pathArg ?? '.';

        if (!transform) {
          if (!isInteractive) {
            const available = CODEMODS.map((c) => c.id).join(', ');
            throw new Error(
              `Missing codemod name. Available codemods: ${available}`
            );
          }
          const response = await prompts({
            choices: CODEMODS.map((c) => ({
              description: c.description,
              title: c.id,
              value: c.id,
            })),
            message: 'Select a codemod to run:',
            name: 'transform',
            type: 'select',
          });
          if (!response.transform) {
            throw new Error('Codemod cancelled.');
          }
          transform = String(response.transform);
        }

        if (!pathArg && isInteractive) {
          const response = await prompts({
            initial: '.',
            message: 'Target directory or file:',
            name: 'path',
            type: 'text',
          });
          if (typeof response.path === 'string' && response.path.trim()) {
            targetPath = response.path.trim();
          }
        }

        const summary = await runCodemod({
          cwd: cliOptions.cwd,
          dry: cliOptions.dry,
          force: cliOptions.force,
          install: cliOptions.install,
          json: cliOptions.json,
          packageJson: cliOptions.packageJson,
          path: targetPath,
          print: cliOptions.print,
          transform,
          yes: cliOptions.yes || cliOptions.json || !process.stdin.isTTY,
        });

        const hasSyntaxError = summary.diagnostics.some(
          (diag) => diag.code === 'codemod-syntax-error'
        );

        if (cliOptions.json) {
          process.stdout.write(
            `${JSON.stringify(toCodemodJsonOutput(summary), null, 2)}\n`
          );
          if (hasSyntaxError) process.exitCode = 1;
          return;
        }

        for (const item of summary.printed) {
          const rel = relative(cliOptions.cwd, item.file) || item.file;
          process.stdout.write(`=== ${rel} ===\n${item.code}\n`);
        }

        process.stdout.write(
          formatSummary(
            summary,
            resolve(cliOptions.cwd),
            Boolean(cliOptions.dry)
          )
        );
        if (hasSyntaxError) process.exitCode = 1;
      }
    );
};
