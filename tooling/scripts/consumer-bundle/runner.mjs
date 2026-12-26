import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { appInputStampPath } from '../consumer-bundle-parsers.mjs';
import { templateWebAbs, templateWebRel } from '../template-layout.mjs';

export const APPS = ['space', 'paper', 'agent'];

export function writeAppInputStamp(root, appName, digest) {
  const p = appInputStampPath(root, appName);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, `${digest}\n`);
}

export function hasBuiltAppOutput(root, appName) {
  if (appName === 'agent') {
    const web = templateWebAbs(root, 'agent');
    return (
      existsSync(
        path.join(web, '.next/server/app/page_client-reference-manifest.js')
      ) && existsSync(path.join(web, '.next/build-manifest.json'))
    );
  }
  const serverAssets = templateWebAbs(root, appName, 'dist/server/assets');
  if (!existsSync(serverAssets)) return false;
  return readdirSync(serverAssets).some(
    (name) =>
      name.startsWith('_tanstack-start-manifest_') && name.endsWith('.js')
  );
}

export function appArtifactRel(root, appName) {
  return templateWebRel(root, appName, appName === 'agent' ? '.next' : 'dist');
}

function syncMutatedApp(output) {
  return (
    (/Packages: .+ synced dist from /u.test(output) &&
      !/\(runtime unchanged\)/u.test(output)) ||
    /files synced from /u.test(output) ||
    /Pro slices .+: \d+ files\./u.test(output) ||
    /Business modules .+: \d+ files\./u.test(output) ||
    /Shared edge-guard: \d+ files\./u.test(output)
  );
}

export function runBuffered(command, args, { cwd, env = process.env, label }) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.once('error', (error) => {
      resolveRun({
        code: 1,
        label,
        output: `${Buffer.concat(chunks).toString('utf-8')}\n${error.message}\n`,
      });
    });
    child.once('close', (code) => {
      resolveRun({
        code: code ?? 1,
        label,
        output: Buffer.concat(chunks).toString('utf-8'),
      });
    });
  });
}

export function resolveAppBuildCommand(root, appName, baseEnv) {
  const appRoot = path.join(root, 'private-apps', appName);
  const webRoot = templateWebAbs(root, appName);
  const env =
    baseEnv.NODE_COMPILE_CACHE === undefined &&
    baseEnv.PLATE_NODE_COMPILE_CACHE !== '0'
      ? {
          ...baseEnv,
          NODE_COMPILE_CACHE: path.join(
            appRoot,
            'node_modules/.cache/node-compile-cache'
          ),
        }
      : baseEnv;

  if (appName === 'space' || appName === 'paper') {
    const viteBin = [
      path.join(webRoot, 'node_modules/vite/bin/vite.js'),
      path.join(appRoot, 'node_modules/vite/bin/vite.js'),
    ].find((candidate) => existsSync(candidate));
    if (viteBin) {
      return {
        args: [viteBin, 'build'],
        command: process.execPath,
        cwd: webRoot,
        directViteSpace: appName === 'space',
        env: { ...env, PLATE_BUNDLE_CLIENT_ONLY: '1' },
      };
    }
  }

  if (appName === 'agent') {
    const nextBin = path.join(webRoot, 'node_modules/next/dist/bin/next');
    if (existsSync(nextBin)) {
      return {
        args: [nextBin, 'build', '--experimental-build-mode=compile'],
        command: process.execPath,
        cwd: webRoot,
        directViteSpace: false,
        env: { ...env, NEXT_TELEMETRY_DISABLED: '1' },
      };
    }
  }

  return {
    args: ['run', 'build'],
    command: 'bun',
    cwd: appRoot,
    directViteSpace: false,
    env,
  };
}

async function prepareSyncEnv(root, baseEnv) {
  const consumersPath = path.join(
    root,
    'private-apps/shared/template-sync/check-consumers.mjs'
  );
  if (!existsSync(consumersPath)) return baseEnv;
  try {
    const mod = await import(pathToFileURL(consumersPath).href);
    if (typeof mod.prepareLocalDistEnv === 'function') {
      return mod.prepareLocalDistEnv(root, APPS, baseEnv);
    }
  } catch {
    // Fall back to per-app dist hashing if helper cannot be imported.
  }
  return baseEnv;
}

export async function verifySpaceEagerChunkBudget(root) {
  const verifyScript = path.join(
    root,
    'private-apps/space/apps/web/scripts/verify-eager-chunks.mjs'
  );
  if (!existsSync(verifyScript)) return;
  const { verifyEagerChunks } = await import(pathToFileURL(verifyScript).href);
  const result = verifyEagerChunks({
    manifestPath: templateWebAbs(
      root,
      'space',
      'dist/client/.vite/manifest.json'
    ),
    skipTopLevelAwait: true,
  });
  process.stdout.write(
    `Space web loads ${result.files.length} chunks at startup (budget ${result.budget}).\n`
  );
}

export async function syncTemplates(root, baseEnv, { onAppSynced } = {}) {
  const enginePath = path.join(
    root,
    'private-apps/shared/template-sync/engine.mjs'
  );
  const consumersPath = path.join(
    root,
    'private-apps/shared/template-sync/check-consumers.mjs'
  );
  if (existsSync(enginePath) && existsSync(consumersPath)) {
    try {
      const [{ runTemplateSync }, { prepareLocalDistContext }] =
        await Promise.all([
          import(pathToFileURL(enginePath).href),
          import(pathToFileURL(consumersPath).href),
        ]);
      if (
        typeof runTemplateSync === 'function' &&
        typeof prepareLocalDistContext === 'function'
      ) {
        const precomputedDist = prepareLocalDistContext(root, APPS);
        const syncMutated = new Set();
        const prevExitCode = process.exitCode;
        for (const appName of APPS) {
          const appRoot = path.join(root, 'private-apps', appName);
          const manifestPath = path.join(appRoot, 'tooling/sync-manifest.json');
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
          const result = runTemplateSync({
            argv: [
              '--local',
              '--no-build',
              '--packages-only',
              '--allow-unused',
            ],
            manifest,
            precomputedDist,
            root: appRoot,
          });
          if (process.exitCode && process.exitCode !== 0) {
            process.exit(process.exitCode);
          }
          const mutated = Boolean(result?.runtimeMutated);
          if (mutated) {
            syncMutated.add(appName);
          }
          onAppSynced?.(appName, mutated);
        }
        process.exitCode = prevExitCode;
        return syncMutated;
      }
    } catch {
      // Fall back to child sync-plate.mjs processes if shared engine cannot be imported.
    }
  }

  const syncEnv = await prepareSyncEnv(root, baseEnv);
  const syncResults = await Promise.all(
    APPS.map((appName) =>
      runBuffered(
        process.execPath,
        [
          'tooling/sync-plate.mjs',
          '--local',
          '--no-build',
          '--packages-only',
          '--allow-unused',
        ],
        {
          cwd: path.join(root, 'private-apps', appName),
          env: syncEnv,
          label: `sync:${appName}`,
        }
      )
    )
  );
  for (const res of syncResults) {
    if (res.output) process.stdout.write(res.output);
  }
  const failedSync = syncResults.find((res) => res.code !== 0);
  if (failedSync) {
    process.exit(failedSync.code);
  }
  return new Set(
    syncResults
      .filter((res) => syncMutatedApp(res.output))
      .map((res) => res.label.slice('sync:'.length))
  );
}
