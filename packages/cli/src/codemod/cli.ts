import { relative, resolve } from 'node:path';

import type { Command } from 'commander';
import kleur from 'kleur';
import prompts from 'prompts';

import type { RunCodemodOptions, RunCodemodSummary } from './index';
import { CODEMODS } from './registry';
import type { CodemodJsonOutput } from './types';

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
          added: [
            ...(summary.packageJson.addedPlatejs ? ['platejs'] : []),
            ...(summary.packageJson.addedCli ? ['@platejs/cli'] : []),
          ],
          changed: summary.packageJson.updated,
          kept: summary.packageJson.keptPackages ?? [],
          removed: summary.packageJson.removedPackages ?? [],
          ...(summary.packageJson.bumpedPackages?.length
            ? { updated: summary.packageJson.bumpedPackages }
            : {}),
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
      if (summary.packageJson.addedCli) actions.push('added @platejs/cli');
      if (summary.packageJson.bumpedPackages?.length) {
        actions.push(
          `updated ${summary.packageJson.bumpedPackages.join(', ')}`
        );
      }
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

export const createCodemodCommandRegistrar =
  (runCodemod: (options: RunCodemodOptions) => Promise<RunCodemodSummary>) =>
  (program: Command) => {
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
