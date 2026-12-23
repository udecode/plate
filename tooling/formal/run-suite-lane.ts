import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Bundles and executes tooling/formal/plate-react-trace-suite.tsx with React +
// React DOM strictly pinned to ONE manifest's node_modules (either workspace
// React 19.2.8 or isolated tooling/formal React 19.3.1), plus optional
// in-memory mutant source override via Bun.build onLoad.

const repoRoot = path.resolve(import.meta.dir, '..', '..');
const args = process.argv.slice(2);
const reactLane =
  args.find((a) => a.startsWith('--react='))?.slice('--react='.length) ??
  '19.2.8';
const mutantFile = args
  .find((a) => a.startsWith('--mutant-file='))
  ?.slice('--mutant-file='.length);
const jsonMode = args.includes('--json');

const workspaceManifest = path.join(repoRoot, 'package.json');
const formalManifest = path.join(repoRoot, 'tooling/formal/package.json');
const reactManifest =
  reactLane === '19.3.1' ? formalManifest : workspaceManifest;

const workspaceRequire = createRequire(workspaceManifest);
const reactRequire = createRequire(reactManifest);

let mutantOverride: {
  readonly contents: string;
  readonly targetAbsPath: string;
} | null = null;
if (mutantFile) {
  mutantOverride = JSON.parse(readFileSync(mutantFile, 'utf-8'));
}

const outdir = mkdtempSync(path.join(tmpdir(), `plate-formal-${reactLane}-`));
let exitCode = 1;

try {
  const buildResult = await Bun.build({
    define: {
      'process.env.NODE_ENV': '"development"',
    },
    entrypoints: [
      path.join(repoRoot, 'tooling/formal/plate-react-trace-suite.tsx'),
    ],
    outdir,
    plugins: [
      {
        name: 'plate-formal-pin-react-and-mutant',
        setup(build) {
          build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, (resArgs) => ({
            external: true,
            path: reactRequire.resolve(resArgs.path),
          }));
          build.onResolve(
            { filter: /^@happy-dom\/global-registrator$/ },
            (resArgs) => ({
              external: true,
              path: workspaceRequire.resolve(resArgs.path),
            })
          );
          if (mutantOverride) {
            const target = path.resolve(mutantOverride.targetAbsPath);
            const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            build.onLoad({ filter: new RegExp(`^${escaped}$`) }, () => ({
              contents: mutantOverride.contents,
              loader: target.endsWith('.tsx') ? 'tsx' : 'ts',
            }));
          }
        },
      },
    ],
    target: 'bun',
  });

  if (!buildResult.success) {
    for (const log of buildResult.logs) console.error(log);
    exitCode = 1;
  } else {
    const bundlePath = path.join(outdir, 'plate-react-trace-suite.js');
    const child = Bun.spawnSync(
      [
        process.execPath,
        bundlePath,
        `--expected-react=${reactLane}`,
        ...(jsonMode ? ['--json'] : []),
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, NODE_ENV: 'development' },
        stderr: 'pipe',
        stdout: 'pipe',
      }
    );

    if (child.stdout.length) process.stdout.write(child.stdout);
    if (child.stderr.length) process.stderr.write(child.stderr);
    exitCode = child.exitCode ?? 1;
  }
} finally {
  rmSync(outdir, { force: true, recursive: true });
}

process.exitCode = exitCode;
