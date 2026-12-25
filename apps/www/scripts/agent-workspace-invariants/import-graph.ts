import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { InvariantCheckFn } from './harness';

const FORBIDDEN_RUNTIME_PACKAGES = new Set([
  'platejs/react',
  'platejs/sync/react',
]);

const LIGHT_CHROME_ENTRIES = [
  'artifact-chrome-tokens.ts',
  'artifact-status-pill.tsx',
  'agent-workspace-shell.tsx',
] as const;

const FORBIDDEN_ISOMORPHIC_PACKAGES = new Set([
  'platejs/react',
  'platejs/sync/react',
  'react',
  'react-dom',
]);

const USE_CLIENT_DIRECTIVE_RE =
  /^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*['"]use client['"]\s*;?/u;

// Extract runtime (non-type-only) static import/re-export specifiers from TS/TSX source.
export const extractRuntimeSpecifiers = (source: string): readonly string[] => {
  const specs: string[] = [];
  const stmtRe =
    /(?:^|\n)\s*(import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  const sideEffectRe = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;

  for (const match of source.matchAll(stmtRe)) {
    const clause = match[2] ?? '';
    const spec = match[3] ?? '';
    if (!spec) continue;
    // Skip `import { type Foo, type Bar } from '...'` where every named binding is type-only.
    const brace = clause.match(/^\{([\s\S]*)\}$/);
    if (brace) {
      const members = brace[1]
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      if (
        members.length > 0 &&
        members.every((part) => /^type\s+/.test(part))
      ) {
        continue;
      }
    }
    specs.push(spec);
  }
  for (const match of source.matchAll(sideEffectRe)) {
    if (match[1]) specs.push(match[1]);
  }
  return specs;
};

export const resolveRelativeFile = (
  fromFile: string,
  spec: string
): string | null => {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

export const findTransitiveRuntimeImport = (
  entryFile: string,
  forbidden: ReadonlySet<string>,
  readSource: (file: string) => string = (file) => readFileSync(file, 'utf-8'),
  resolveRel: (
    fromFile: string,
    spec: string
  ) => string | null = resolveRelativeFile
): readonly string[] | null => {
  const visited = new Set<string>();
  const queue: Array<{ file: string; trail: readonly string[] }> = [
    { file: entryFile, trail: [entryFile] },
  ];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.file)) continue;
    visited.add(current.file);

    const specs = extractRuntimeSpecifiers(readSource(current.file));
    for (const spec of specs) {
      if (forbidden.has(spec)) {
        return [...current.trail, spec];
      }
      const next = resolveRel(current.file, spec);
      if (next && !visited.has(next)) {
        queue.push({ file: next, trail: [...current.trail, next] });
      }
    }
  }
  return null;
};

export const createAgentImportResolver =
  (agentSrcDir: string) =>
  (fromFile: string, spec: string): string | null => {
    if (spec.startsWith('@/')) {
      const base = resolve(agentSrcDir, spec.slice(2));
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        resolve(base, 'index.ts'),
        resolve(base, 'index.tsx'),
      ]) {
        if (existsSync(candidate)) return candidate;
      }
      return null;
    }
    return resolveRelativeFile(fromFile, spec);
  };

export const findIsomorphicSeedViolation = (
  entryFile: string,
  resolveLocal: (fromFile: string, spec: string) => string | null,
  readSource: (file: string) => string = (file) => readFileSync(file, 'utf-8'),
  opts: Readonly<{
    forbidAllRuntimeImports?: boolean;
    forbidExternalPackages?: boolean;
  }> = {}
): readonly string[] | null => {
  const visited = new Set<string>();
  const queue: Array<{ file: string; trail: readonly string[] }> = [
    { file: entryFile, trail: [entryFile] },
  ];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.file)) continue;
    visited.add(current.file);

    const source = readSource(current.file);
    if (USE_CLIENT_DIRECTIVE_RE.test(source)) {
      return [...current.trail, "'use client'"];
    }
    for (const spec of extractRuntimeSpecifiers(source)) {
      const isLocal = spec.startsWith('.') || spec.startsWith('@/');
      if (
        opts.forbidAllRuntimeImports ||
        (opts.forbidExternalPackages && !isLocal) ||
        FORBIDDEN_ISOMORPHIC_PACKAGES.has(spec) ||
        spec.startsWith('platejs/react/') ||
        spec.startsWith('platejs/sync/react/') ||
        spec.startsWith('react/') ||
        spec.startsWith('react-dom/')
      ) {
        return [...current.trail, spec];
      }
      const next = resolveLocal(current.file, spec);
      if (next && !visited.has(next)) {
        queue.push({ file: next, trail: [...current.trail, next] });
      }
    }
  }
  return null;
};

export const runLightChromeBoundaryChecks = (
  check: InvariantCheckFn,
  editorDir: string
) => {
  for (const file of LIGHT_CHROME_ENTRIES) {
    const abs = resolve(editorDir, file);
    const leak = findTransitiveRuntimeImport(abs, FORBIDDEN_RUNTIME_PACKAGES);
    check(
      'light-chrome-transitive-boundary',
      `import-graph:${file}`,
      leak === null,
      `${file} transitively imports editor runtime: ${leak?.join(' -> ')}`,
      `Keep ${file} and its relative imports free of platejs/react and platejs/sync/react.`
    );
  }

  // Calibration: prove the transitive walker catches a 2-hop runtime leak and ignores `import type`.
  const virtualFiles: Readonly<Record<string, string>> = {
    '/v/entry.ts':
      "import type { Editor } from 'platejs/react';\nimport { x } from './mid';\nexport const y = x;",
    '/v/mid.ts': "import { useSyncStatus } from 'platejs/sync/react';",
    '/v/type-only.ts':
      "import { type Editor, type Value } from 'platejs/react';\nexport type T = Editor;",
  };
  const readV = (file: string) => virtualFiles[file] ?? '';
  const resolveV = (_from: string, spec: string) =>
    spec === './mid' ? '/v/mid.ts' : null;

  const detected = findTransitiveRuntimeImport(
    '/v/entry.ts',
    FORBIDDEN_RUNTIME_PACKAGES,
    readV,
    resolveV
  );
  const typeOnly = findTransitiveRuntimeImport(
    '/v/type-only.ts',
    FORBIDDEN_RUNTIME_PACKAGES,
    readV,
    resolveV
  );
  check(
    'calibration-transitive-import-walker',
    'calibration:import-walker',
    detected !== null &&
      detected.at(-1) === 'platejs/sync/react' &&
      typeOnly === null,
    `Transitive import calibration failed: detected=${JSON.stringify(detected)}, typeOnly=${JSON.stringify(typeOnly)}`,
    'Fix extractRuntimeSpecifiers or findTransitiveRuntimeImport in agent-workspace-invariants.ts.'
  );
};
