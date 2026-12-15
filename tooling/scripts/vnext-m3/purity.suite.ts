import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  findBrowserDomGlobalsInCode,
  resolveAstParserStrict,
  resolveEsbuildStrict,
} from '../vnext-esbuild.mjs';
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

export const serverEdgeHermesPurityTests: SuiteCases = [
  [
    'All 13 server/edge entrypoints bundle cleanly under esbuild platform: neutral with zero React, DOM, node/bun, or plitejs leaks',
    async () => {
      const esbuild = resolveEsbuildStrict(CWD);
      const astParser = resolveAstParserStrict(CWD);
      assert(esbuild !== null, 'Could not resolve esbuild');
      assert(astParser !== null, 'Could not resolve @babel/parser');

      for (const rel of SERVER_EDGE_ENTRYPOINTS) {
        const abs = resolve(vnextBase, rel);
        assert(existsSync(abs), `Missing server/edge entrypoint: ${rel}`);
        const res = await esbuild.build({
          bundle: true,
          entryPoints: [abs],
          external: [
            'react',
            'react-dom',
            'react/jsx-runtime',
            'react/jsx-dev-runtime',
            'node:*',
            'bun:*',
          ],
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
        const leakedRuntime = imports.filter(
          (p) => p.startsWith('node:') || p.startsWith('bun:')
        );
        assert(
          leakedRuntime.length === 0,
          `${rel} leaked non-neutral runtime imports: ${leakedRuntime.join(', ')}`
        );
        assert(
          !inputs.some(
            (i) => /(?:^|\/)dom\//.test(i) || /(?:^|\/)react\//.test(i)
          ),
          `${rel} pulled in browser/react layer files: ${inputs.filter((i) => /(?:^|\/)(?:dom|react)\//.test(i)).join(', ')}`
        );
        if (!isFinalLayout) {
          assert(
            !inputs.some((i) => i.includes('packages/plitejs')),
            `${rel} leaked legacy packages/plitejs`
          );
        }
        const code = res.outputFiles[0]?.text ?? '';
        const domHits = findBrowserDomGlobalsInCode(
          astParser,
          code,
          `${rel}.js`
        );
        assert(
          domHits.length === 0,
          `${rel} contains browser DOM references in neutral bundle: ${domHits.slice(0, 5).join(', ')}`
        );
      }

      // Sanity check the AST scanner itself catches evasion patterns
      const tplProbe = [
        'const re = /[&<>"\']/;',
        'const a = globalThis?.window;',
        'const b = true ? document : null;',
        'const { document: d } = globalThis;',
        'const c = globalThis["document"];',
        ['const t = `$', '{fn({ a: 1 }, window)}`;'].join(''),
        'const _x: HTMLElement = null as any;',
      ].join(' ');
      const probeHits = findBrowserDomGlobalsInCode(
        astParser,
        tplProbe,
        'probe.ts'
      );
      assert(
        probeHits.length >= 6,
        `AST DOM scanner missed evasion probes: ${JSON.stringify(probeHits)}`
      );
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
