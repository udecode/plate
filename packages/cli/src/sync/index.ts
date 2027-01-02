import type { Command } from 'commander';

import { syncRegistryItems } from './engine';
import { DEFAULT_REVIEW_DIR, DEFAULT_STATE_FILE } from './schemas';

export { syncRegistryItems } from './engine';
export {
  ShadcnRegistryItemSchema,
  type SyncRegistryOptions,
  type SyncRegistryResult,
  type UiSyncFileReport,
  type UiSyncFileStatus,
} from './schemas';
export {
  resolveRegistryTargetPath,
  transformRegistryFileContent,
} from './transform';

export function registerSyncCommand(program: Command): void {
  program
    .command('sync')
    .description(
      'Three-way sync copied shadcn registry UI files while preserving local customizations.'
    )
    .argument(
      '[items...]',
      'Registry items (e.g. @plate/callout or callout). Defaults to items tracked in .plate-ui-sync/last-sync.json.'
    )
    .option(
      '--registry <url>',
      'Registry URL or template containing {name} and optional {style}'
    )
    .option(
      '--registry-dir <path>',
      'Local directory containing registry JSON files'
    )
    .option('--style <name>', 'Registry style overlay name')
    .option(
      '--token-env <name>',
      'Environment variable holding the Bearer API token'
    )
    .option('--dir <path>', 'Override target root directory for synced files')
    .option('--state-file <path>', 'Sync state JSON path', DEFAULT_STATE_FILE)
    .option(
      '--review-dir <path>',
      'Directory for upstream review patches',
      DEFAULT_REVIEW_DIR
    )
    .option(
      '--diff',
      'Print unified diffs for updated, merged, and review files'
    )
    .option(
      '--accept',
      'Advance the recorded upstream base hash on review files after merging manually'
    )
    .option(
      '--check',
      'Exit nonzero when any file needs adding, updating, merging, or review'
    )
    .option('--dry-run', 'Show planned changes without writing files')
    .option('--json', 'Output machine-readable JSON')
    .option('--cwd <path>', 'Working directory', process.cwd())
    .action(
      async (
        items: string[],
        options: Readonly<{
          accept?: boolean;
          check?: boolean;
          cwd: string;
          diff?: boolean;
          dir?: string;
          dryRun?: boolean;
          json?: boolean;
          registry?: string;
          registryDir?: string;
          reviewDir: string;
          stateFile: string;
          style?: string;
          tokenEnv?: string;
        }>
      ) => {
        const result = await syncRegistryItems({
          accept: options.accept,
          check: options.check,
          cwd: options.cwd,
          diff: options.diff,
          dir: options.dir,
          dryRun: options.dryRun,
          items,
          registry: options.registry,
          registryDir: options.registryDir,
          reviewDir: options.reviewDir,
          stateFile: options.stateFile,
          style: options.style,
          tokenEnv: options.tokenEnv,
        });

        if (options.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          const verb = options.check
            ? 'Checked'
            : options.dryRun
              ? 'Would sync'
              : 'Synced';

          process.stdout.write(
            `${verb} ${result.files.length} file${result.files.length === 1 ? '' : 's'} from ${result.items.length} item${result.items.length === 1 ? '' : 's'}\n`
          );

          for (const file of result.files) {
            const extra =
              file.status === 'review'
                ? ` (review: ${file.patchPath ?? file.upstreamPath})`
                : '';
            process.stdout.write(
              `  ${file.status.padEnd(9)} ${file.path}${extra}\n`
            );
            if (options.diff && file.diff) {
              process.stdout.write(`${file.diff}\n`);
            }
          }

          if (result.registryDependencies.length > 0) {
            process.stdout.write(
              `\nRegistry dependencies (install via shadcn if missing): ${result.registryDependencies.join(', ')}\n`
            );
          }
        }

        if (options.check && result.changed) {
          process.exitCode = 1;
        }
      }
    );
}
