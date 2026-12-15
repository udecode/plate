import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { assert, type SuiteCases } from './helpers';

const CWD = process.cwd();
const isFinalLayout =
  !existsSync(resolve(CWD, 'packages/plitejs')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext'));
const vnextBase = resolve(
  CWD,
  isFinalLayout ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

const SERVER_EDGE_ENTRYPOINTS = [
  'core/index.ts',
  'static/index.ts',
  'sync/server/index.ts',
  'sync/cloudflare/index.ts',
  'sync/postgres/index.ts',
  'workspace/index.ts',
  'workspace/query/index.ts',
  'workspace/server/index.ts',
  'authored/index.ts',
  'lens/index.ts',
  'markdown/index.ts',
  'docx/index.ts',
  'html/index.ts',
] as const;

function resolveEsbuildStrict(): typeof import('esbuild') {
  const candidates = [
    resolve(CWD, 'package.json'),
    resolve(CWD, 'packages/platejs/package.json'),
    resolve(CWD, 'packages/plitejs/package.json'),
    resolve(CWD, 'benchmarks/cross-editor/fixture/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const req = createRequire(cand);
    try {
      return req('esbuild') as typeof import('esbuild');
    } catch {
      try {
        const vitestReq = createRequire(req.resolve('vitest/package.json'));
        const viteReq = createRequire(vitestReq.resolve('vite/package.json'));
        return req(viteReq.resolve('esbuild')) as typeof import('esbuild');
      } catch {
        // try next candidate
      }
    }
  }
  throw new Error('Could not resolve esbuild for neutral closure verification');
}

export const serverEdgeHermesPurityTests: SuiteCases = [
  [
    'All 13 server/edge entrypoints bundle cleanly under esbuild platform: neutral with zero React, DOM, or plitejs leaks',
    async () => {
      const esbuild = resolveEsbuildStrict();
      for (const rel of SERVER_EDGE_ENTRYPOINTS) {
        const abs = resolve(vnextBase, rel);
        assert(existsSync(abs), `Missing server/edge entrypoint: ${rel}`);
        const res = await esbuild.build({
          bundle: true,
          entryPoints: [abs],
          external: ['react', 'react-dom', 'node:*', 'bun:*'],
          format: 'esm',
          metafile: true,
          platform: 'neutral',
          target: 'es2022',
          write: false,
        });
        const inputs = Object.keys(res.metafile?.inputs ?? {});
        const imports = Object.values(res.metafile?.outputs ?? {}).flatMap(
          (o) => (o.imports ?? []).map((i) => i.path)
        );
        const leakedReact = imports.filter(
          (p) =>
            p === 'react' || p.startsWith('react/') || p.startsWith('react-dom')
        );
        assert(
          leakedReact.length === 0,
          `${rel} leaked React imports: ${leakedReact.join(', ')}`
        );
        assert(
          !inputs.some(
            (i) => i.includes('/vnext/dom/') || i.includes('/vnext/react/')
          ),
          `${rel} pulled in browser/react layer files: ${inputs.filter((i) => i.includes('/dom/') || i.includes('/react/')).join(', ')}`
        );
        if (!isFinalLayout) {
          assert(
            !inputs.some((i) => i.includes('packages/plitejs')),
            `${rel} leaked legacy packages/plitejs`
          );
        }
        const code = res.outputFiles[0]?.text ?? '';
        assert(
          !/\bdocument\.createElement\b|\bwindow\.addEventListener\b|\bHTMLElement\b/.test(
            code
          ),
          `${rel} contains unconditional browser DOM references in neutral bundle`
        );
      }
    },
  ],
  [
    'check-vnext-dag.mjs passes with zero DAG or no-edge violations',
    () => {
      const proc = Bun.spawnSync(
        ['node', resolve(CWD, 'tooling/scripts/check-vnext-dag.mjs')],
        {
          cwd: CWD,
          stderr: 'pipe',
          stdout: 'pipe',
        }
      );
      assert(
        proc.exitCode === 0,
        `check-vnext-dag.mjs failed:\n${proc.stdout.toString()}\n${proc.stderr.toString()}`
      );
    },
  ],
];
