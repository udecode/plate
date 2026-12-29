#!/usr/bin/env node
// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// check uses the stable TypeScript 6 API.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  findLayer2OldCoreCoupling,
  findRuntimePlateImports,
  findShardEnvSkips,
  isLayer2BlackBoxFile,
} from './check-browser-test-imports/ast-guards.mjs';
import {
  findProblems,
  FOLDERS,
  HARNESS_FOLDERS,
  moveImports,
  PACKAGE,
  SOURCE_FILE,
  SPEC_FILE,
} from './check-browser-test-imports/ast-rules.mjs';
import {
  checkPlaywrightCollection,
  collectPlaywrightApp,
} from './check-browser-test-imports/collection.mjs';
import { PLITE_BROWSER_SHARDS } from './plite-browser-shards.mjs';
import { trackedFiles } from './private-files.mjs';

export { checkPlaywrightCollection, collectPlaywrightApp };

export const checkRuntimePlateImports = ({ files, root }) => {
  const problems = [];

  for (const relative of files) {
    const absolute = path.join(root, relative);
    const hits = findRuntimePlateImports(
      absolute,
      readFileSync(absolute, 'utf-8')
    );

    for (const { column, line, problem } of hits) {
      problems.push(`${relative}:${line}:${column}: ${problem}`);
    }
  }

  return { problems };
};

export const checkLayer2EngineAgnostic = ({ files, root }) => {
  const problems = [];

  for (const relative of files) {
    if (!isLayer2BlackBoxFile(relative)) continue;
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) continue;
    const hits = findLayer2OldCoreCoupling(
      relative,
      readFileSync(absolute, 'utf-8')
    );
    for (const { column, line, problem } of hits) {
      problems.push(`${relative}:${line}:${column}: ${problem}`);
    }
  }

  return { problems };
};

export const checkShardEnvSkips = ({ root, shards = PLITE_BROWSER_SHARDS }) => {
  const problems = [];

  for (const shard of shards) {
    for (const spec of shard.specs) {
      const relative = path.posix.join('apps/plite', spec);
      const absolute = path.join(root, relative);
      if (!existsSync(absolute)) continue;
      const hits = findShardEnvSkips(
        absolute,
        readFileSync(absolute, 'utf-8'),
        shard.name
      );
      for (const { column, line, problem } of hits) {
        problems.push(`${relative}:${line}:${column}: ${problem}`);
      }
    }
  }

  return { problems };
};

const isPlainPlaywrightBrowserFile = (relative) =>
  relative.replaceAll('\\', '/').startsWith('apps/www/tests/browser/');

export const checkBrowserTestImports = ({ files, fix = false, root }) => {
  const problems = [];
  let moved = 0;

  for (const relative of files) {
    const absolute = path.join(root, relative);
    const options = {
      allowPlainPlaywright: isPlainPlaywrightBrowserFile(relative),
    };
    let scan = findProblems(absolute, readFileSync(absolute, 'utf-8'), options);

    if (fix) {
      const next = moveImports(scan.file, scan.problems);

      if (next !== null) {
        writeFileSync(absolute, next);
        scan = findProblems(absolute, next, options);
        moved += 1;
      }
    }
    for (const { column, line, problem } of scan.problems) {
      problems.push(`${relative}:${line}:${column}: ${problem}`);
    }
  }

  return { moved, problems };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const fix = process.argv.includes('--fix');
  const root = path.resolve(import.meta.dirname, '../..');
  const files = trackedFiles(root, {
    pathspecs: FOLDERS,
    untracked: true,
  }).filter((file) => SOURCE_FILE.test(file));
  const harnessFiles = trackedFiles(root, {
    pathspecs: HARNESS_FOLDERS,
    untracked: true,
  }).filter((file) => SOURCE_FILE.test(file) && !SPEC_FILE.test(file));
  const specFiles = files.filter((file) => SPEC_FILE.test(file));

  const { moved, problems: importProblems } = checkBrowserTestImports({
    files,
    fix,
    root,
  });
  const { problems: plateRuntimeProblems } = checkRuntimePlateImports({
    files: [...harnessFiles, ...specFiles],
    root,
  });
  const { problems: shardSkipProblems } = checkShardEnvSkips({ root });
  const { problems: layer2Problems } = checkLayer2EngineAgnostic({
    files,
    root,
  });
  const staticProblems = [
    ...importProblems,
    ...plateRuntimeProblems,
    ...shardSkipProblems,
    ...layer2Problems,
  ];

  if (moved > 0) {
    console.info(
      `check-browser-test-imports: moved the imports in ${moved} file(s).`
    );
  }
  if (staticProblems.length > 0) {
    console.error(staticProblems.join('\n'));
    console.error(
      `check-browser-test-imports: ${
        staticProblems.length
      } finding(s). Browser specs take test and expect from ${PACKAGE}, whose test saves editor-state.json when a test fails, and use the test's own context, which that file reads. Harness helpers and browser specs must not import platejs at runtime (use import type / export type instead), and default Plite shards must not gate on process.env. A measurement that needs its own context or browser, request.newContext() included, puts "// browser-test-imports: <reason>" on the line above the statement that opens it.${
        fix
          ? ''
          : ' node tooling/scripts/check-browser-test-imports.mjs --fix moves the named imports.'
      }`
    );
    process.exit(1);
  }

  const { problems: collectionProblems, results } =
    await checkPlaywrightCollection({ root });

  if (collectionProblems.length > 0) {
    console.error(collectionProblems.join('\n'));
    console.error(
      `check-browser-test-imports: ${collectionProblems.length} Playwright collection error(s). Fix the broken spec/helper import or Babel syntax error so Playwright can collect every browser test before landing.`
    );
    process.exit(1);
  }

  const collectedSummary = results
    .map(
      ({ appDir, files: suiteFiles, totalTests }) =>
        `${appDir} (${totalTests} tests in ${suiteFiles} files)`
    )
    .join(', ');

  console.info(
    `check-browser-test-imports: ${files.length} browser test files and ${harnessFiles.length} harness helpers clean; Playwright collected ${collectedSummary}.`
  );
}
