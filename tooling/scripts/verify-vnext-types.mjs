#!/usr/bin/env node
/**
 * Nominal PluginHandle & TS7056 / TS2589 Type Budget Gate for Zero-Bridge platejs vNext.
 *
 * Generates real 100-plugin AND 1,000-plugin cohorts using definePlugin + createKit +
 * createEditor + editor.use(Plugin) + .configure() + inferred command/api/state types,
 * compiles with `tsc --noEmit --declaration --emitDeclarationOnly` (the exact mode that
 * triggers TS7056 serialization blowup), and verifies:
 *   - 0 errors (zero TS7056, zero TS2589)
 *   - Exact inferred types on command/api/options/state
 *   - `@ts-expect-error` rejects wrong command argument types and invalid option keys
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
    `import { createEditor, createKit, definePlugin } from ${JSON.stringify(corePath)};`,
    '',
  ];
  for (let i = 0; i < count; i += 1) {
    lines.push(
      `export const Plugin${i} = definePlugin({`,
      `  key: 'plugin_${i}',`,
      `  options: { enabled: true as boolean, weight: ${i} as number },`,
      `  stateFields: () => ({ count: ${i} as number, tag: 'p${i}' as string }),`,
      `  commands: ({ state }) => ({`,
      `    bump${i}: (delta: number): number => {`,
      `      const next = state.get('count') + delta;`,
      `      state.set('count', next);`,
      `      return next;`,
      `    },`,
      `  }),`,
      `  api: ({ options }) => ({`,
      `    describe${i}: (prefix: string): string => prefix + ':' + String(options.weight),`,
      `  }),`,
      `});`
    );
  }
  const list = Array.from({ length: count }, (_, i) =>
    i % 10 === 0 ? `Plugin${i}.configure({ weight: ${i + 1} })` : `Plugin${i}`
  ).join(', ');
  lines.push(
    '',
    `export const kit${count} = createKit([${list}]);`,
    `export const editor${count} = createEditor(kit${count}, [{ type: 'paragraph', children: [{ text: 'hi' }] }]);`,
    `const p0 = editor${count}.use(Plugin0);`,
    `export const n0: number = p0.do.bump0(5);`,
    `export const s0: string = p0.api.describe0('ok');`,
    `export const w0: number = p0.options.weight;`,
    `export const c0: number = p0.state.get('count');`,
    `const pLast = editor${count}.use(Plugin${count - 1});`,
    `export const nLast: number = pLast.do.bump${count - 1}(1);`,
    `export const sLast: string = pLast.api.describe${count - 1}('last');`,
    `// Negative type tests proving real inference (not any):`,
    `// @ts-expect-error bump0 expects number, not string`,
    `export const badArg = p0.do.bump0('wrong');`,
    `// @ts-expect-error configure rejects unknown option key`,
    `export const badOpt = Plugin0.configure({ nonexistent: 123 });`,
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
            module: 'ESNext',
            moduleResolution: 'Bundler',
            outDir,
            rootDir: CWD,
            skipLibCheck: true,
            strict: true,
            target: 'ES2022',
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
