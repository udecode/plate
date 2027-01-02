// A `*-contract.ts` file runs only when a `*.spec` or `*.test` file imports
// it, because the package test runners select spec and test files alone.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const SOURCE_RE = /\.[cm]?[jt]sx?$/u;
const RUNNER_RE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const CONTRACT_RE = /-contract\.[cm]?[jt]sx?$/u;
const RUNTIME_TEST_RE =
  /^\s*(?:describe|it|test)(?:\.(?:each|only|skip|todo)\b[^(]*)?\s*\(/mu;
const RELATIVE_IMPORT_RE =
  /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*['"](\.[^'"]+)['"]/gu;

const walk = (dir) => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'dist' || entry.name === 'node_modules') return [];
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(file);
    return SOURCE_RE.test(entry.name) ? [file] : [];
  });
};

const resolveImport = (from, specifier, fileSet) => {
  const base = path.resolve(path.dirname(from), specifier);
  const candidates = [
    base,
    ...['.ts', '.tsx', '.js', '.mjs', '.cjs'].map((ext) => base + ext),
    ...['index.ts', 'index.tsx', 'index.js'].map((name) =>
      path.join(base, name)
    ),
  ];
  if (fileSet) {
    for (const candidate of candidates) {
      if (fileSet.has(candidate)) return candidate;
    }
    return undefined;
  }
  return candidates.find((file) => existsSync(file) && statSync(file).isFile());
};

const importsOf = (file, fileSet) => {
  const source = readFileSync(file, 'utf-8');
  if (!source.includes('import') && !source.includes('export')) return [];
  const results = [];
  for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
    const resolved = resolveImport(file, match[1] ?? match[2], fileSet);
    if (resolved) results.push(resolved);
  }
  return results;
};

const findUnreachableContracts = (roots, root) => {
  const files = roots.flatMap(walk);
  const fileSet = new Set(files);
  const reached = new Set();
  const queue = files.filter((file) => RUNNER_RE.test(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    for (const imported of importsOf(file, fileSet)) {
      if (!reached.has(imported)) queue.push(imported);
    }
  }
  return files
    .filter((file) => CONTRACT_RE.test(file) && !reached.has(file))
    .filter((file) => RUNTIME_TEST_RE.test(readFileSync(file, 'utf-8')))
    .map((file) => path.relative(root, file))
    .sort();
};

export const runContractReachabilityAudit = (root = repoRoot) => {
  const packagesDir = path.join(root, 'packages');
  const roots = readdirSync(packagesDir).flatMap((name) => [
    path.join(packagesDir, name, 'src'),
    path.join(packagesDir, name, 'test'),
  ]);
  const unreachable = findUnreachableContracts(roots, root);

  if (unreachable.length > 0) {
    console.error(unreachable.join('\n'));
    console.error(
      'Invariant: every contract file declaring runtime tests must be imported by a *.spec or *.test runner so it actually executes.'
    );
    console.error(
      'Fix: import each listed contract file from a sibling *.spec.ts(x) or *.test.ts(x) runner (or remove dead contract files), then rerun node tooling/scripts/check-contract-reachability.mjs.'
    );
    return false;
  }
  console.info(
    'Every contract file with runtime tests is reached by a runner.'
  );
  return true;
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  !runContractReachabilityAudit(repoRoot)
) {
  process.exit(1);
}
