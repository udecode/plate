import { resolve } from 'node:path';

import {
  extractImportsFromAst,
  findBrowserDomGlobalsInCode,
  resolveAstParserStrict,
} from '../vnext-esbuild.mjs';
import { assert, type SuiteCases } from './helpers';

const CWD = process.cwd();

export const serverEdgeHermesPurityTests: SuiteCases = [
  [
    'AST DOM-global & import scanner catches type-shadowing, globalThis aliases/casts, eval/Function, JSX, and URL-string import blinding without re-export false positives',
    () => {
      const astParser = resolveAstParserStrict(CWD);
      assert(astParser !== null, 'Could not resolve @babel/parser');

      const evasionSnippets: ReadonlyArray<readonly [string, string]> = [
        ['type-shadow', 'type document = unknown; const x = document.body;'],
        ['interface-shadow', 'interface window {} const y = window.location;'],
        [
          'import-type-shadow',
          'import type { document } from "./x"; const z = document.cookie;',
        ],
        ['cast-globalThis', 'const a = (globalThis as any).document;'],
        ['nonnull-globalThis', 'const a = globalThis!.window;'],
        ['alias-globalThis', 'const g = globalThis; g.document;'],
        ['dynamic-globalThis', 'const a = globalThis["doc" + "ument"];'],
        ['reflect-globalThis', 'Reflect.get(globalThis, "window");'],
        ['indirect-eval', '(0, eval)("window");'],
        ['new-Function', 'new Function("return document")();'],
        ['nullish-destructure', 'const { document: d } = globalThis ?? {};'],
        ['array-destructure', 'const [{ document: d }] = [globalThis];'],
        ['unlisted-global', 'const s = getSelection();'],
        ['typeof-document', 'const t = typeof document;'],
        ['jsx-window', 'const el = <window.Widget />;'],
      ];

      for (const [label, code] of evasionSnippets) {
        const file = label === 'jsx-window' ? 'probe.tsx' : 'probe.ts';
        const hits = findBrowserDomGlobalsInCode(astParser, code, file);
        assert(
          hits.length > 0,
          `AST DOM scanner missed evasion "${label}": ${code}`
        );
      }

      // Clean re-export must NOT false-positive
      const reexportHits = findBrowserDomGlobalsInCode(
        astParser,
        'export { Range } from "./range";',
        'clean.ts'
      );
      assert(
        reexportHits.length === 0,
        `AST DOM scanner false-positived on re-export: ${JSON.stringify(reexportHits)}`
      );

      // URL / comment-like string on same line must NOT blind import extraction
      const imports = extractImportsFromAst(
        astParser,
        'const u = "https://example.com /* not a comment */"; import { x } from "react";',
        'url-import.ts'
      );
      assert(
        imports.includes('react'),
        `AST import extractor missed import after URL string: ${JSON.stringify(imports)}`
      );
    },
  ],
  [
    'check-vnext-dag.mjs verifies DAG, AST DOM-free purity, and esbuild neutral closures across all headless vNext entrypoints',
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
