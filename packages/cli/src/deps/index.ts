import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { Command } from 'commander';
import prompts from 'prompts';
import { z } from 'zod';

import { getPackageManager } from './utils/get-package-manager';
import { handleError } from './utils/handle-error';
import { logger } from './utils/logger';
import { spinner as createSpinner } from './utils/spinner';
import {
  createPackageFilter,
  type DepSyncOptions,
  DepSyncOptionsSchema,
  fetchPackageVersions,
  getPackageJson,
  preparePackageUpdates,
} from './versions';

const CliOptionsSchema = z.object({
  cwd: z.string(),
  install: z.boolean(),
  latest: z.boolean(),
  silent: z.boolean(),
  yes: z.boolean(),
});

async function runSync(options: DepSyncOptions) {
  let mainSpinner = createSpinner('Starting dependency synchronization...', {
    silent: options.silent,
  })?.start();

  const { matchDescription, packageFilterFn } = createPackageFilter(
    options.packageSpecifier
  );

  logger.info(`\nSynchronizing ${matchDescription}`);
  if (options.targetVersion) {
    logger.info(`Targeting version: ${options.targetVersion}`);
  }
  logger.info(`Working directory: ${options.cwd}`);

  if (!options.yes) {
    mainSpinner.stop();
    mainSpinner.clear();
    mainSpinner = createSpinner('Processing packages...', {
      silent: options.silent,
    })?.start();
  }

  const currentPackageJson = await getPackageJson(options.cwd, options);

  const allDependencies = {
    ...currentPackageJson.dependencies,
    ...currentPackageJson.devDependencies,
  };

  const packagesToFetch = Object.keys(allDependencies).filter(packageFilterFn);

  if (packagesToFetch.length === 0) {
    mainSpinner.warn(
      `No packages found in dependencies for ${matchDescription}.`
    );
    if (
      options.packageSpecifier &&
      !options.packageSpecifier.endsWith('*') &&
      !options.packageSpecifier.includes('/')
    ) {
      logger.info(
        `Did you mean '${options.packageSpecifier}/*' or an exact package name like '${options.packageSpecifier}/some-package'?`
      );
    }
    return;
  }
  logger.info(
    `Found ${packagesToFetch.length} package${packagesToFetch.length === 1 ? '' : 's'} to check: ${packagesToFetch.join(', ')}`
  );

  const versionMap = await fetchPackageVersions(
    packagesToFetch,
    currentPackageJson,
    options
  );

  if (versionMap.size === 0 && packagesToFetch.length > 0) {
    mainSpinner.warn(
      'Could not fetch versions for any of the targeted packages.'
    );
    return;
  }
  const { newPackageJsonString, updatedPackages } = preparePackageUpdates(
    currentPackageJson,
    versionMap
  );
  mainSpinner.succeed('Package analysis complete.');

  if (updatedPackages.length > 0) {
    logger.info('The following packages will be updated:');
    updatedPackages.forEach(({ currentVersion, name, newVersion }) => {
      logger.log(`  ${name}: ${currentVersion} -> ${newVersion}`);
    });
    logger.break();

    let proceed = options.yes;
    if (!options.yes) {
      const answer: unknown = await prompts({
        initial: true,
        message: 'Apply these changes to package.json?',
        name: 'confirmUpdate',
        type: 'confirm',
      });
      const { confirmUpdate } = z
        .object({ confirmUpdate: z.boolean().optional() })
        .parse(answer);
      proceed = confirmUpdate === true;
    }

    if (proceed) {
      const writeSpinner = createSpinner('Updating package.json...', {
        silent: options.silent,
      })?.start();
      try {
        await fs.writeFile(
          path.join(options.cwd, './package.json'),
          newPackageJsonString
        );
        writeSpinner?.succeed('package.json updated successfully.');
      } catch (error) {
        writeSpinner?.fail('Error writing to package.json.');
        handleError(error);
      }

      let shouldRunInstall = options.install;
      if (!options.install && !options.yes) {
        const answer: unknown = await prompts({
          initial: true,
          message:
            'Run package manager install command to apply these changes?',
          name: 'confirmInstall',
          type: 'confirm',
        });
        const { confirmInstall } = z
          .object({ confirmInstall: z.boolean() })
          .parse(answer);
        shouldRunInstall = z.boolean().parse(confirmInstall);
      }

      if (shouldRunInstall) {
        const pm = await getPackageManager(options.cwd);
        const installCommand = `${pm} install`;
        const installSpinner = createSpinner(
          `Running \`${installCommand}\`...`,
          { silent: options.silent }
        )?.start();
        try {
          execFileSync(pm, ['install'], {
            cwd: options.cwd,
            stdio: options.silent ? 'pipe' : 'inherit',
          });
          installSpinner?.succeed(`Successfully ran \`${installCommand}\``);
        } catch (error) {
          installSpinner?.fail(`Error running \`${installCommand}\``);
          handleError(error);
        }
      } else if (
        updatedPackages.length > 0 &&
        !options.install &&
        options.yes
      ) {
        logger.info(
          'Skipping package installation as --install was not provided with --yes.'
        );
      } else if (updatedPackages.length > 0 && !shouldRunInstall) {
        logger.info('Skipping package installation.');
      }
    } else {
      logger.info('Changes to package.json were not applied by user.');
    }
  } else {
    logger.success('All specified packages are already up to date.');
  }
  logger.break();
}

export function registerDepsCommand(program: Command) {
  program
    .command('deps')
    .description(
      'Synchronize package dependencies to their latest or a specific version.'
    )
    .argument(
      '[package-specifier]',
      'Package name or pattern (e.g., "@scope/foo*", "my-package", "@myorg")'
    )
    .argument(
      '[target-version]',
      'Target version (e.g., "1.2.3") - defaults to latest if omitted'
    )
    .option(
      '-i, --install',
      'Automatically run install after updating package.json',
      false
    )
    .option('-y, --yes', 'Skip all confirmation prompts', false)
    .option(
      '-c, --cwd <path>',
      'Set the current working directory',
      process.cwd()
    )
    .option('-s, --silent', 'Silence all output except for errors', false)
    .option(
      '-L, --latest',
      'Use the latest version, skip version prompt',
      false
    )
    .action(
      async (
        packageSpecifierArg: string | undefined,
        targetVersionArg: string | undefined,
        rawCliOptions: unknown
      ) => {
        try {
          const cliOpts = CliOptionsSchema.parse(rawCliOptions);
          let pkgSpec = packageSpecifierArg;
          let targetVer = targetVersionArg;

          if (!pkgSpec && !cliOpts.yes) {
            const response = await prompts({
              message: 'Enter the package name or pattern to synchronize:',
              name: 'packageSpecifier',
              type: 'text',
              validate: (value) =>
                value && value.trim().length > 0
                  ? true
                  : 'Package specifier cannot be empty.',
            });
            if (!response.packageSpecifier) {
              logger.warn('Package specifier is required. Exiting.');
              return;
            }
            pkgSpec = z.string().parse(response.packageSpecifier);
          } else if (!pkgSpec && cliOpts.yes) {
            logger.error('Error: package-specifier is required.');
            process.exit(1);
          }

          if (!targetVer && !cliOpts.yes && !cliOpts.latest) {
            const versionResponse = await prompts({
              message:
                'Enter the target version (e.g., "1.2.3", or leave blank for latest):',
              name: 'targetVersion',
              type: 'text',
            });
            targetVer = z
              .string()
              .optional()
              .parse(versionResponse.targetVersion || undefined);
          } else if (cliOpts.latest) {
            targetVer = undefined;
          }

          const options = DepSyncOptionsSchema.parse({
            cwd: cliOpts.cwd,
            install: cliOpts.install,
            packageSpecifier: pkgSpec,
            silent: cliOpts.silent,
            targetVersion: targetVer,
            yes: cliOpts.yes,
          });
          if (options.silent) {
            logger.info = () => {};
            logger.success = () => {};
            logger.warn = () => {};
            logger.log = () => {};
            logger.break = () => {};
          }
          await runSync(options);
        } catch (error) {
          const silent =
            typeof rawCliOptions === 'object' &&
            rawCliOptions !== null &&
            'silent' in rawCliOptions &&
            rawCliOptions.silent === true;

          if (silent) {
            logger.error = console.error;
            logger.break = () => {
              console.info('');
            };
          }
          handleError(error);
        }
      }
    );
}
