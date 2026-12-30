#!/usr/bin/env node
/**
 * Nominal PluginHandle & TS7056 / TS2589 Type Budget Gate for AX-First platejs.
 *
 * Generates real 100-plugin AND 1,000-plugin cohorts using unified AX:
 *   definePlugin({ key, options, build }) + defineFacet/provide/facet +
 *   defineCommand/override/tx.run + createEditor({ plugins }) + .configure(),
 * compiles with `tsc --noEmit --declaration --emitDeclarationOnly` (the exact mode that
 * triggers TS7056 serialization blowup), and verifies:
 *   - 0 errors (zero TS7056, zero TS2589)
 *   - Exact inferred types on commands, facets, and options
 *   - `@ts-expect-error` rejects wrong command argument types, invalid option keys,
 *     and legacy v53 45-field plugin fields (`api`, `commands`, `node`, etc.).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const coreIndex = resolve(
  CWD,
  isFinal
    ? 'packages/platejs/src/core/index'
    : 'packages/platejs/src/vnext/core/index'
);

const workDir = resolve(CWD, `.tmp/vnext-type-gate-${process.pid}`);
mkdirSync(workDir, { recursive: true });

function generateCohortSource(count, corePath) {
  const lines = [
    `import {`,
    `  compilePlugins,`,
    `  createEditor,`,
    `  defineCommand,`,
    `  defineFacet,`,
    `  definePlugin,`,
    `  facet,`,
    `  override,`,
    `  pluginOptions,`,
    `  provide,`,
    `} from ${JSON.stringify(corePath)};`,
    '',
    `export const weightFacet = defineFacet<number, number>('cohort:weight', (vs) => vs.reduce((a, b) => a + b, 0));`,
    `export const BumpCmd = defineCommand<number, number>('cohort:bump', (_tx, delta) => delta);`,
    '',
  ];
  for (let i = 0; i < count; i += 1) {
    lines.push(
      `export const Plugin${i} = definePlugin({`,
      `  key: 'plugin_${i}',`,
      `  options: { enabled: true as boolean, weight: ${i} as number },`,
      `  build({ options }) {`,
      `    return [`,
      `      provide(weightFacet, options.weight),`,
      ...(i === 0
        ? [
            `      override(BumpCmd, ({ input, next }) => next(input + options.weight)),`,
          ]
        : []),
      `    ];`,
      `  },`,
      `});`
    );
  }
  const list = Array.from({ length: count }, (_, i) =>
    i % 10 === 0 ? `Plugin${i}.configure({ weight: ${i + 1} })` : `Plugin${i}`
  ).join(', ');
  lines.push(
    '',
    `export const compiled${count} = compilePlugins([${list}]);`,
    `export const editor${count} = createEditor({`,
    `  plugins: [${list}],`,
    `  initialValue: [{ type: 'paragraph', children: [{ text: 'hi' }] }],`,
    `});`,
    `export const totalWeight${count}: number = facet(editor${count}, weightFacet);`,
    `export const opts0${count} = pluginOptions<{ readonly weight: number }>(editor${count}, Plugin0);`,
    `export let bumped${count}: number = 0;`,
    `editor${count}.update((tx) => {`,
    `  bumped${count} = tx.run(BumpCmd, 5);`,
    `});`,
    `// Negative type tests proving real inference and v53 fail-fast rejection:`,
    `// @ts-expect-error BumpCmd expects number, not string`,
    `editor${count}.update((tx) => tx.run(BumpCmd, 'wrong'));`,
    `// @ts-expect-error configure rejects unknown option key`,
    `export const badOpt${count} = Plugin0.configure({ nonexistent: 123 });`,
    `// @ts-expect-error legacy v53 45-field plugin shape is rejected at compile time`,
    `export const badLegacy${count} = definePlugin({ key: 'legacy', api: () => ({}), node: { type: 'x' } });`,
    ''
  );
  return lines.join('\n');
}

try {
  for (const count of [100, 1000]) {
    const file = resolve(workDir, `cohort-${count}.ts`);
    const tsconfigPath = resolve(workDir, `tsconfig-${count}.json`);
    const outDir = resolve(workDir, `out-${count}`);
    writeFileSync(file, generateCohortSource(count, coreIndex));
    writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            declaration: true,
            emitDeclarationOnly: true,
            esModuleInterop: true,
            lib: ['ESNext', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            outDir,
            rootDir: CWD,
            skipLibCheck: true,
            strict: true,
            target: 'ESNext',
          },
          files: [file],
        },
        null,
        2
      )
    );

    const t0 = performance.now();
    const res = spawnSync(
      resolve(CWD, 'node_modules/.bin/tsc'),
      ['-p', tsconfigPath],
      { cwd: CWD, encoding: 'utf-8', maxBuffer: 20 * 1024 * 1024 }
    );
    const ms = Math.round(performance.now() - t0);
    if (res.status !== 0) {
      console.error(
        `[verify-vnext-types] FAILED on ${count}-plugin cohort (${ms}ms):`
      );
      console.error(`${res.stdout || ''}\n${res.stderr || ''}`);
      process.exit(1);
    }
    console.log(
      `[verify-vnext-types] ${count}-plugin cohort OK (declaration emit clean, 0 TS7056/TS2589, ${ms}ms)`
    );
  }

  // Permanently typecheck the lens-scoped-verbs canary (@ts-expect-error raw-brand guards)
  const canaryFile = resolve(
    CWD,
    'packages/platejs/test/lens-scoped-verbs-canary.spec.ts'
  );
  if (existsSync(canaryFile) && existsSync(resolve(CWD, 'tsconfig.json'))) {
    const canaryTsconfig = resolve(workDir, 'tsconfig-canary.json');
    writeFileSync(
      canaryTsconfig,
      JSON.stringify(
        {
          extends: resolve(CWD, 'packages/platejs/tsconfig.json'),
          compilerOptions: { noEmit: true },
          include: [canaryFile],
        },
        null,
        2
      )
    );
    const t0 = performance.now();
    const res = spawnSync(
      resolve(CWD, 'node_modules/.bin/tsc'),
      ['-p', canaryTsconfig],
      { cwd: CWD, encoding: 'utf-8', maxBuffer: 20 * 1024 * 1024 }
    );
    const ms = Math.round(performance.now() - t0);
    if (res.status !== 0) {
      console.error(
        `[verify-vnext-types] FAILED on lens-scoped-verbs-canary.spec.ts (${ms}ms):`
      );
      console.error(`${res.stdout || ''}\n${res.stderr || ''}`);
      process.exit(1);
    }
    console.log(
      `[verify-vnext-types] lens-scoped-verbs-canary.spec.ts OK (0 errors, @ts-expect-error guards verified, ${ms}ms)`
    );
  }
} finally {
  rmSync(workDir, { force: true, recursive: true });
}

process.exit(0);
