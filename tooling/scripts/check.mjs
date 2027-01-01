import { existsSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildSharedBrowserPrewarmSpecs } from '../../apps/www/scripts/www-browser-prewarm.mjs';
import {
  prepareWwwBrowserPrereqs,
  startSharedWwwBrowserServer,
} from '../../apps/www/scripts/www-browser-server.mjs';
import { freshRun, openCache } from './check-cache.mjs';
import {
  ensureStandaloneLockfiles,
  installLockfile,
  lockfileInstalled,
  stepLogger,
  typicalSeconds,
} from './check-steps.mjs';
import {
  computeCheckConcurrency,
  GLOBAL_PATHS,
  LOCKFILE,
  root,
} from './check/affected.mjs';
import {
  evaluateLandSpeedGuard,
  formatStepFailure,
  legacyHeavyLandSteps,
  parseCheckCliArgs,
  selectSteps,
} from './check/check-cli.mjs';
import {
  chooseCheckSteps,
  commandTokens,
  computeTestShadowSelection,
  matchingFormalChecks,
  planAffected,
  planRunnableSteps,
  planStepAffected,
} from './check/check-plan.mjs';
import {
  buildStepEnv,
  killStepGroup,
  logStepCompletion,
  reportCheckSummary,
  runStep,
} from './check/check-runner.mjs';
import { ensureUpfrontDistBuilds, schedule } from './check/scheduler.mjs';
import {
  detectShadowMissedFailures,
  extractFailingTestFiles,
  formatShadowTelemetry,
  resolveShadowBase,
} from './check/shadow.mjs';
import {
  activeFormalSteps,
  deepSteps,
  manualOnly,
  steps,
} from './check/steps.mjs';
import { ensureTemplateRegistry } from './ensure-template-registry.mjs';
import { createIsolatedTempRoot } from './isolated-tmpdir.mjs';
import {
  ensureSharedPlaywrightBrowserPool,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_SHARDS_ENV_VAR,
} from './shared-playwright-browser.mjs';
import { workerBudget } from './worker-budget.mjs';

export {
  activeFormalSteps,
  buildStepEnv,
  commandTokens,
  computeTestShadowSelection,
  deepSteps,
  detectShadowMissedFailures,
  evaluateLandSpeedGuard,
  extractFailingTestFiles,
  formatShadowTelemetry,
  formatStepFailure,
  GLOBAL_PATHS,
  manualOnly,
  matchingFormalChecks,
  planAffected,
  planStepAffected,
  resolveShadowBase,
  schedule,
  selectSteps,
  steps,
};

const isWwwBrowserStep = (step) =>
  step.optIn === '--browser' &&
  step.name.startsWith('www-') &&
  step.name.endsWith('-browser');

const main = async () => {
  const cli = parseCheckCliArgs(process.argv.slice(2));
  if (cli.error) {
    console.error(cli.error);
    return 1;
  }
  if (cli.listOnly) {
    for (const step of steps) {
      console.info(
        `${step.name}\t${step.run}${step.optIn ? `\t(opt-in: ${step.optIn} or by name)` : ''}${step.preflight ? '\t(--preflight)' : ''}${step.light === true ? '\t(--light: the gate)' : step.light ? `\t(--light: ${step.light})` : ''}`
      );
    }
    return 0;
  }

  const {
    affected,
    args,
    baseRef,
    compact,
    deep,
    explicitJobs,
    light,
    names,
    preflight,
    writing,
  } = cli;

  if (lockfileInstalled(root) === false) {
    console.info(
      `[check] ${LOCKFILE} differs from the lockfile pnpm last installed; installing it.`
    );
    const failure = installLockfile(root);
    if (failure !== null) {
      console.error(
        `[check] pnpm install failed, so the steps would run against stale node_modules:\n${failure}`
      );
      return 1;
    }
  }

  // Step selection and the steps both read the generated template registry.
  try {
    await ensureTemplateRegistry(root);
  } catch (error) {
    console.error(
      `[check] The template registry could not be generated:\n${error.message}`
    );
    return 1;
  }

  const chosenOutcome = chooseCheckSteps({
    affected,
    args,
    deep,
    light,
    names,
    preflight,
  });
  if (chosenOutcome.error) {
    console.error(chosenOutcome.error);
    return 1;
  }
  const { chosen } = chosenOutcome;

  const fresh = freshRun(process.env);
  const landing = process.env.PSTACK_LAND_CHECK === '1';
  const logStep = stepLogger(root, { affected, deep, fresh, landing });
  const near = affected || deep;
  const cache = openCache(root, { fresh: writing || fresh });
  const selected = planRunnableSteps({
    affected,
    baseRef,
    cache,
    chosen,
    logStep,
    near,
    writing,
  });

  const hostTmpdir = tmpdir();
  const checkTmp = createIsolatedTempRoot({
    prefix: 'plate-check-',
    subdirs: ['logs', 'tmp'],
  });
  const { logs } = checkTmp.dirs;
  const stepBaseEnv = buildStepEnv(process.env, checkTmp.dirs.tmp, hostTmpdir);
  const group = Boolean(process.env.GITHUB_ACTIONS);
  const results = new Map();
  const hasExplicitConcurrency =
    explicitJobs !== null ||
    Boolean(process.env.CHECK_JOBS) ||
    Boolean(process.env.CHECK_CORES);
  const share = hasExplicitConcurrency
    ? computeCheckConcurrency({ env: process.env, jobs: explicitJobs })
    : Math.min(workerBudget(), computeCheckConcurrency({ env: process.env }));
  const typical = typicalSeconds(root);
  let budget = 1;
  const proofPath = join(root, '.agents', 'pstack', 'proof.mjs');
  const { reserve, watchMemory } = existsSync(proofPath)
    ? await import(pathToFileURL(proofPath).href)
    : {
        reserve: () => () => {},
        watchMemory: () => () => {},
      };
  const running = new Set();
  let interrupted = 0;
  const stop = (signal) => {
    interrupted ||= 128 + osConstants.signals[signal];
    for (const child of running) killStepGroup(child, signal);
  };
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, stop);
  const recordsPasses = selected.some(({ scope }) => scope.key);
  if (recordsPasses) cache.watch();
  const enforceCleanTree =
    !writing &&
    Boolean(
      process.env.CI ||
      process.env.PLATE_CHECK_RUN ||
      process.env.PLATE_CHECK_DIRTY_GATE === '1'
    );
  const initialUntracked = enforceCleanTree ? cache.untrackedFiles() : null;
  const needsSharedBrowser =
    !writing &&
    selected.some(
      ({ step }) =>
        step.optIn === '--browser' ||
        step.name === 'pagination-gauntlet' ||
        step.name === 'decorations-gauntlet' ||
        step.name === 'decorations-faults'
    );
  const needsSharedWwwServer =
    !writing &&
    !process.env.PLAYWRIGHT_BASE_URL &&
    selected.filter(({ step }) => isWwwBrowserStep(step)).length >= 2;
  let sharedBrowserPool = null;
  let sharedBrowserPrewarmed = false;
  let sharedWwwServer = null;
  let sharedWwwServerPromise = null;
  let preparedWwwPrereqs = false;
  let forcedWwwBrowserBuild = false;
  let firstFailure = null;
  let forcedPliteBuild = false;
  const prebuiltDist = new Set();
  const prebuiltDistEnv = () =>
    prebuiltDist.size > 0
      ? {
          PLATE_DIST_PREBUILT: [...prebuiltDist]
            .sort((a, b) => a.localeCompare(b))
            .join(','),
        }
      : {};
  const ensureSharedWwwServer = () => {
    if (!needsSharedWwwServer) return Promise.resolve(null);
    if (sharedWwwServer) return Promise.resolve(sharedWwwServer);
    if (!sharedWwwServerPromise) {
      const forceWwwBuild = fresh && !forcedWwwBrowserBuild;
      if (forceWwwBuild) forcedWwwBrowserBuild = true;
      sharedWwwServerPromise = startSharedWwwBrowserServer({
        appRoot: join(root, 'apps/www'),
        env: {
          ...stepBaseEnv,
          ...prebuiltDistEnv(),
          ...(preparedWwwPrereqs
            ? {
                PLATE_WWW_PREREQS_READY: '1',
                PLATE_WWW_SKIP_REGISTRY_BUILD: '1',
              }
            : {}),
          ...(forceWwwBuild ? { PLATE_WWW_BROWSER_FORCE_BUILD: '1' } : {}),
        },
      }).then((server) => {
        sharedWwwServer = server;
        return server;
      });
    }
    return sharedWwwServerPromise;
  };
  const legacyHeavy =
    affected && !light && !writing ? legacyHeavyLandSteps(root) : null;
  const enforceLandSpeed = legacyHeavy !== null;

  const start = async ({ command, scope, shadow, step }) => {
    console.info(`[check] ${step.name} started`);
    const log = join(logs, `${step.name}.log`);
    const isWwwStep = isWwwBrowserStep(step);
    const wwwServer = isWwwStep ? await ensureSharedWwwServer() : null;
    cache.begin(step.name);
    const usesPliteBuild = step.holds?.includes('apps/browser-harness/out');
    const forceBuild = fresh && (!usesPliteBuild || !forcedPliteBuild);
    if (usesPliteBuild && forceBuild) forcedPliteBuild = true;
    const forceWwwBuild =
      isWwwStep && !wwwServer && fresh && !forcedWwwBrowserBuild;
    if (forceWwwBuild) forcedWwwBrowserBuild = true;
    const stepExtraEnv = {
      ...prebuiltDistEnv(),
      ...(isWwwStep && preparedWwwPrereqs
        ? {
            PLATE_WWW_PREREQS_READY: '1',
            PLATE_WWW_SKIP_REGISTRY_BUILD: '1',
          }
        : {}),
      ...(forceWwwBuild ? { PLATE_WWW_BROWSER_FORCE_BUILD: '1' } : {}),
      ...(step.optIn === '--browser' ||
      step.name === 'test-package-test' ||
      step.name === 'pagination-gauntlet' ||
      step.name === 'decorations-gauntlet' ||
      step.name === 'decorations-faults'
        ? {
            ...(sharedBrowserPool
              ? {
                  ...sharedBrowserPool.env,
                  PLATE_PW_SHARED_BROWSER_TRUSTED: '1',
                  ...(sharedBrowserPrewarmed && isWwwStep
                    ? { PLATE_PW_SHARED_BROWSER_PREWARMED: '1' }
                    : {}),
                }
              : {}),
            ...(wwwServer ? wwwServer.env : {}),
          }
        : {}),
    };
    const result = await runStep(step, command, {
      baseEnv: stepBaseEnv,
      cores: Math.min(step.cores ?? 1, budget),
      extraEnv: Object.keys(stepExtraEnv).length > 0 ? stepExtraEnv : undefined,
      forceBuild,
      fresh,
      log,
      running,
      watchMemory,
      writing,
    });
    const reason = cache.end(step.name);
    const stepFailed = logStepCompletion({
      budget,
      cache,
      command,
      compact,
      enforceLandSpeed,
      group,
      interrupted,
      legacyHeavy,
      light,
      log,
      logStep,
      reason,
      result,
      results,
      scope,
      shadow,
      step,
      writing,
    });
    if (stepFailed) firstFailure ??= step.name;
  };

  const stopped = () =>
    interrupted !== 0 || (affected && firstFailure !== null);
  try {
    if (selected.some(({ step }) => step.standaloneLockfiles)) {
      const standalone = ensureStandaloneLockfiles(root, {
        env: stepBaseEnv,
        onInstall: (dir) =>
          console.info(
            `[check] ${relative(root, dir)}/${LOCKFILE} is missing or out of date in node_modules; installing it.`
          ),
      });
      if (standalone !== null) {
        console.error(
          `[check] pnpm install in ${relative(root, standalone.dir)} failed, so the steps would run against missing or stale node_modules:\n${standalone.output}`
        );
        return 1;
      }
    }
    if (needsSharedBrowser) {
      sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
        baseEnv: stepBaseEnv,
        env: stepBaseEnv,
      });
      if (sharedBrowserPool?.prewarm) {
        const wwwBrowserSteps = selected.filter(({ step }) =>
          isWwwBrowserStep(step)
        );
        if (wwwBrowserSteps.length > 0) {
          const prewarmProjects = ['chromium'];
          if (
            wwwBrowserSteps.some(({ step }) => step.run.includes('firefox'))
          ) {
            prewarmProjects.push('firefox');
          }
          const maxWorkers = wwwBrowserSteps.reduce((max, { step }) => {
            const match = /--workers(?:=|\s+)(\d+)/u.exec(step.run);
            const count = match ? Number.parseInt(match[1], 10) : 1;
            return Math.max(max, Number.isInteger(count) ? count : 1);
          }, 1);
          const prewarmShardCount = Math.max(
            ...prewarmProjects.map((project) =>
              resolveSharedBrowserShardCount(project, {
                env: stepBaseEnv,
                requestedWorkers: maxWorkers,
              })
            )
          );
          const prewarmEnv =
            prewarmShardCount > 1
              ? {
                  ...stepBaseEnv,
                  [SHARED_BROWSER_SHARDS_ENV_VAR]: String(prewarmShardCount),
                }
              : stepBaseEnv;
          for (const spec of buildSharedBrowserPrewarmSpecs(prewarmProjects, {
            env: prewarmEnv,
          })) {
            void sharedBrowserPool.prewarm(
              spec.browserName,
              spec.launchOptions,
              spec.options
            );
          }
          sharedBrowserPrewarmed = true;
        }
        const pliteBrowserSteps = selected.filter(
          ({ step }) =>
            step.optIn === '--browser' && step.name.startsWith('plite-browser-')
        );
        if (pliteBrowserSteps.length > 0) {
          const pliteShards = 4;
          const chromiumExecutablePath =
            stepBaseEnv.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
          const chromiumArgs = [
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            ...(process.platform === 'darwin'
              ? ['--disable-best-effort-tasks']
              : []),
          ];
          for (let index = 0; index < pliteShards; index += 1) {
            void sharedBrowserPool.prewarm(
              'chromium',
              {
                ...(chromiumExecutablePath
                  ? { executablePath: chromiumExecutablePath }
                  : {}),
                args: chromiumArgs,
                ignoreDefaultArgs: ['--hide-scrollbars'],
              },
              { scope: `plite-${index}` }
            );
          }
        }
        if (selected.some(({ step }) => step.name === 'test-package-test')) {
          void sharedBrowserPool.prewarm(
            'chromium',
            {
              args: [
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                ...(process.platform === 'darwin'
                  ? ['--disable-best-effort-tasks']
                  : []),
              ],
            },
            { scope: 'vitest-test' }
          );
        }
      }
    }
    if (writing) {
      for (const entry of selected) {
        if (stopped()) break;
        await start(entry);
      }
    } else {
      const tiers = affected
        ? [
            selected.filter(({ step }) => step.quick),
            selected.filter(({ step }) => !step.quick),
          ]
        : [selected];
      for (const tier of tiers.filter((entries) => entries.length > 0)) {
        if (stopped()) break;
        budget = Math.min(
          share,
          tier.reduce(
            (sum, { step }) => sum + Math.min(step.cores ?? 1, share),
            0
          )
        );
        const release = reserve(budget, 'pnpm check');
        try {
          const upfront = await ensureUpfrontDistBuilds({
            entries: tier,
            env: stepBaseEnv,
            fresh,
            prebuiltDist,
            root,
            running,
          });
          if (!upfront.ok) {
            if (!interrupted) {
              console.error(
                `[check] upfront dist build failed (exit ${upfront.status}).`
              );
            }
            return interrupted || upfront.status || 1;
          }
          if (
            !process.env.PLAYWRIGHT_BASE_URL &&
            !preparedWwwPrereqs &&
            tier.some(({ step }) => isWwwBrowserStep(step))
          ) {
            let activePrereqChild = null;
            const prereqsOk = await prepareWwwBrowserPrereqs({
              appRoot: join(root, 'apps/www'),
              env: { ...stepBaseEnv, ...prebuiltDistEnv() },
              onActiveChild: (child) => {
                if (activePrereqChild) running.delete(activePrereqChild);
                activePrereqChild = child;
                if (child) running.add(child);
              },
            });
            if (activePrereqChild) running.delete(activePrereqChild);
            if (!prereqsOk || interrupted) return interrupted || 1;
            preparedWwwPrereqs = true;
          }
          await schedule(tier, budget, start, stopped, typical);
        } finally {
          release();
        }
      }
    }
  } finally {
    for (const signal of signals) process.removeListener(signal, stop);
    if (sharedWwwServerPromise) {
      await sharedWwwServerPromise.catch(() => {});
    }
    await sharedWwwServer?.close();
    await sharedBrowserPool?.close();
    checkTmp.cleanup();
  }
  if (interrupted) return interrupted;
  const { dropped } = cache.flush();
  if (dropped) console.info(`[check] ${dropped}.`);

  const leakedUntracked = initialUntracked
    ? cache.leakedUntrackedFiles(initialUntracked)
    : [];
  return reportCheckSummary({
    chosenCount: chosen.length,
    firstFailure,
    leakedUntracked,
    results,
    selected,
    writing,
  });
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
