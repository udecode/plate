// Playwright `--list` spec collection verifier for check-browser-test-imports.mjs.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { SPEC_FILE } from './ast-rules.mjs';

const require = createRequire(import.meta.url);

const countSuiteTests = (suite) =>
  (suite.specs ?? []).reduce(
    (sum, spec) => sum + (spec.tests?.length ?? 0),
    0
  ) +
  (suite.suites ?? []).reduce((sum, child) => sum + countSuiteTests(child), 0);

const formatPlaywrightError = (error) => {
  const location = error?.location?.file
    ? `${error.location.file}:${error.location.line ?? 1}:${error.location.column ?? 1}: `
    : '';
  const message = String(error?.message ?? error ?? 'Unknown Playwright error')
    .split('\n')
    .slice(0, 6)
    .join('\n');

  return `${location}${message}`.trim();
};

export const collectPlaywrightApp = ({
  appDir,
  project = 'chromium',
  root,
  selectors = [],
}) =>
  new Promise((resolve) => {
    const cwd = path.join(root, appDir);
    const cli = require.resolve('@playwright/test/cli', {
      paths: [cwd, root],
    });
    const env = {
      ...process.env,
      PLAYWRIGHT_BASE_URL: 'http://127.0.0.1:1',
      PLITE_BROWSER_SKIP_GLOBAL_SETUP: '1',
    };
    delete env.PLAYWRIGHT_WORKERS;

    execFile(
      process.execPath,
      [
        cli,
        'test',
        '--list',
        `--project=${project}`,
        '--reporter=json',
        ...selectors,
      ],
      {
        cwd,
        encoding: 'utf-8',
        env,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        let parsed = null;
        try {
          parsed = stdout.trim() ? JSON.parse(stdout) : null;
        } catch {
          parsed = null;
        }

        const problems = [];
        const suiteCounts = new Map();
        for (const suite of parsed?.suites ?? []) {
          if (suite.file) {
            suiteCounts.set(
              suite.file,
              (suiteCounts.get(suite.file) ?? 0) + countSuiteTests(suite)
            );
          }
        }

        for (const pwError of parsed?.errors ?? []) {
          problems.push(`${appDir}: ${formatPlaywrightError(pwError)}`);
        }

        if (error && problems.length === 0) {
          const detail = (stderr || stdout || error.message || '').trim();
          problems.push(
            `${appDir}: playwright --list failed (exit ${error.code ?? 1}): ${detail
              .split('\n')
              .slice(0, 8)
              .join('\n')}`
          );
        }

        resolve({
          problems,
          suiteCounts,
          totalTests: [...suiteCounts.values()].reduce((a, b) => a + b, 0),
        });
      }
    );
  });

export const checkPlaywrightCollection = async ({
  root,
  scopedFiles = null,
}) => {
  const allApps = [
    {
      appDir: 'apps/browser-harness',
      specPrefix: 'apps/browser-harness/tests/sync-m3/',
      expectedFiles: () => {
        const dir = path.join(root, 'apps/browser-harness/tests/sync-m3');
        if (!existsSync(dir)) return [];
        return readdirSync(dir).filter((name) => SPEC_FILE.test(name));
      },
    },
    {
      appDir: 'apps/www',
      specPrefix: 'apps/www/tests/browser/',
      expectedFiles: () => {
        const dir = path.join(root, 'apps/www/tests/browser');
        if (!existsSync(dir)) return [];
        return readdirSync(dir).filter((name) => SPEC_FILE.test(name));
      },
    },
  ].filter(({ appDir }) =>
    existsSync(path.join(root, appDir, 'playwright.config.ts'))
  );

  let targets = allApps.map((app) => ({ ...app, selectors: [] }));
  if (Array.isArray(scopedFiles) && scopedFiles.length > 0) {
    const normalized = scopedFiles.map((f) => f.replaceAll('\\', '/'));
    const perApp = new Map();
    let allDirectSpecs = true;
    for (const file of normalized) {
      const app = allApps.find(
        (candidate) =>
          file.startsWith(candidate.specPrefix) &&
          SPEC_FILE.test(file) &&
          !file.slice(candidate.specPrefix.length).includes('/')
      );
      if (!app) {
        allDirectSpecs = false;
        break;
      }
      const list = perApp.get(app.appDir) ?? [];
      list.push(file.slice(app.specPrefix.length));
      perApp.set(app.appDir, list);
    }
    if (allDirectSpecs && perApp.size > 0) {
      targets = allApps
        .filter((app) => perApp.has(app.appDir))
        .map((app) => {
          const selectors = [...new Set(perApp.get(app.appDir))];
          return {
            ...app,
            expectedFiles: () =>
              selectors.filter((name) =>
                existsSync(path.join(root, app.specPrefix, name))
              ),
            selectors,
          };
        });
    }
  }

  const results = await Promise.all(
    targets.map(async ({ appDir, expectedFiles, selectors }) => {
      const result = await collectPlaywrightApp({ appDir, root, selectors });
      const problems = [...result.problems];

      if (problems.length === 0) {
        for (const expected of expectedFiles()) {
          if ((result.suiteCounts.get(expected) ?? 0) === 0) {
            problems.push(
              `${appDir}: Playwright listed 0 tests for ${expected}; check its imports, testMatch, and shard registration`
            );
          }
        }
      }

      return {
        appDir,
        files: result.suiteCounts.size,
        problems,
        totalTests: result.totalTests,
      };
    })
  );

  return {
    problems: results.flatMap((result) => result.problems),
    results,
  };
};
