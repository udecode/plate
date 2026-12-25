import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export { parseSourceAst } from './vnext-esbuild/ast-helpers.mjs';
export {
  extractImportsFromAst,
  extractImportsFromParsedAst,
} from './vnext-esbuild/ast-imports.mjs';
export {
  BROWSER_DOM_GLOBALS,
  findBrowserDomGlobalsInAst,
  findBrowserDomGlobalsInCode,
  mayReferenceBrowserDomGlobals,
} from './vnext-esbuild/dom-globals.mjs';

export function resolveVnextLayout(cwd = process.cwd()) {
  const hasPlite = existsSync(resolve(cwd, 'packages/plitejs/package.json'));
  const hasVnextDir = existsSync(
    resolve(cwd, 'packages/platejs/src/vnext/core/index.ts')
  );
  const isFinalLayout = !hasPlite && !hasVnextDir;
  const vnextRoot = resolve(
    cwd,
    isFinalLayout ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
  );
  return { hasPlite, hasVnextDir, isFinalLayout, vnextRoot };
}

export function resolveEsbuildStrict(cwd = process.cwd()) {
  const candidates = [
    resolve(cwd, 'package.json'),
    resolve(cwd, 'packages/platejs/package.json'),
    resolve(cwd, 'packages/cli/package.json'),
    resolve(cwd, 'benchmarks/cross-editor/fixture/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const req = createRequire(cand);
    try {
      return req('esbuild');
    } catch {
      try {
        const vitestReq = createRequire(req.resolve('vitest/package.json'));
        const viteReq = createRequire(vitestReq.resolve('vite/package.json'));
        return req(viteReq.resolve('esbuild'));
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

export function resolveAstParserStrict(cwd = process.cwd()) {
  const candidates = [
    resolve(cwd, 'package.json'),
    resolve(cwd, 'packages/platejs/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    const req = createRequire(cand);
    try {
      const mod = req('@babel/parser');
      if (typeof mod?.parse === 'function') return mod;
    } catch {
      // try next candidate
    }
  }
  return null;
}
