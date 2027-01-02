import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { needsPlateDistBuild } from '../../../../tooling/scripts/ensure-platejs-dist.mjs';
import { ensureTemplateRegistry } from '../../../../tooling/scripts/ensure-template-registry.mjs';
import {
  computeAgentBehaviorCacheHash,
  hasAgentBehaviorCacheHit,
  writeAgentBehaviorCacheHit,
} from './agent-behavior-cache';
import { summarizeCommandFailure } from './harness';

export const SIGNOUT_TEST_FILES = [
  'src/components/share/share-redemption-and-cache.test.ts',
  'src/components/workspace/workspace-settings-dialog.test.ts',
  'src/lib/session/agent-workspace-session.test.ts',
] as const;

export const SYNC_TEST_FILES = [
  'src/server/sync/sync-cut1-unification.test.ts',
] as const;

const BEHAVIOR_LAW_CASES = [
  {
    caseId: 'agent-app:behavioral-atomic-signout',
    law: 'agent-shell-atomic-signout',
  },
  {
    caseId: 'agent-app:behavioral-fail-closed-ws-auth',
    law: 'agent-sync-fail-closed-ws-auth',
  },
  {
    caseId: 'agent-app:behavioral-single-kernel-auth',
    law: 'agent-sync-single-kernel-auth',
  },
] as const;

const DIST_TRACKED_FILE_RE = /\.(?:[cm]?js|d\.[cm]?ts)$/u;
const PRO_TARGET_PREFIXES = [
  ['@lib/', 'src/lib/'],
  ['@components/', 'src/components/'],
  ['@ui/', 'src/registry/ui/'],
  ['@hooks/', 'src/hooks/'],
  ['~/', ''],
] as const;

type SyncSliceConfig = Readonly<{
  files?: readonly string[];
  name: string;
  targetDir?: string;
  whenExists?: string;
}>;

type AgentSyncManifest = Readonly<{
  businessModules?: readonly string[];
  edgeGuard?: boolean;
  proSlices?: ReadonlyArray<SyncSliceConfig | string>;
  webDir?: string;
}>;

const readSourceFileWithStub = (srcRoot: string, name: string): string => {
  const content = readFileSync(join(srcRoot, name), 'utf-8');
  const stubMatch = name.endsWith('.ts')
    ? /^export \* from '((?:\.\.\/)+[^']+)';$/u.exec(content.trim())
    : null;
  if (!stubMatch) return content;
  const targetTs = resolve(srcRoot, `${stubMatch[1]}.ts`);
  return existsSync(targetTs) ? readFileSync(targetTs, 'utf-8') : content;
};

const isMirroredDirUpToDate = (
  srcRoot: string,
  destDir: string,
  filter: (name: string) => boolean
): boolean => {
  if (!existsSync(srcRoot)) return true;
  if (!existsSync(destDir)) return false;

  const expected = readdirSync(srcRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && filter(entry.name))
    .map((entry) => entry.name);
  const keep = new Set(expected);

  for (const existing of readdirSync(destDir, { withFileTypes: true })) {
    if (existing.isFile() && !keep.has(existing.name)) return false;
  }

  for (const name of expected) {
    const destAbs = join(destDir, name);
    if (!existsSync(destAbs)) return false;
    if (
      readFileSync(destAbs, 'utf-8') !== readSourceFileWithStub(srcRoot, name)
    ) {
      return false;
    }
  }
  return true;
};

const resolveProSliceDest = (
  agentAppDir: string,
  webRoot: string,
  sliceCfg: SyncSliceConfig,
  file: Readonly<{ path: string; target?: string }>
): string | null => {
  if (sliceCfg.targetDir) {
    return join(agentAppDir, sliceCfg.targetDir, basename(file.path));
  }
  const target = file.target ?? file.path;
  for (const [prefix, replacement] of PRO_TARGET_PREFIXES) {
    if (target.startsWith(prefix)) {
      return join(webRoot, `${replacement}${target.slice(prefix.length)}`);
    }
  }
  return null;
};

const areAgentPrivateMirrorsUpToDate = (
  repoRoot: string,
  agentAppDir: string
): boolean => {
  const manifestPath = join(agentAppDir, 'tooling/sync-manifest.json');
  if (!existsSync(manifestPath)) return true;

  let manifest: AgentSyncManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  } catch {
    return false;
  }

  const webRoot =
    manifest.webDir &&
    existsSync(join(agentAppDir, manifest.webDir, 'package.json'))
      ? join(agentAppDir, manifest.webDir)
      : agentAppDir;

  const proRoot = join(repoRoot, 'api/pro/registry');
  if (existsSync(proRoot)) {
    for (const rawSlice of manifest.proSlices ?? []) {
      const sliceCfg: SyncSliceConfig =
        typeof rawSlice === 'string' ? { name: rawSlice } : rawSlice;
      if (
        sliceCfg.whenExists &&
        !existsSync(join(agentAppDir, sliceCfg.whenExists))
      ) {
        continue;
      }
      const itemPath = join(proRoot, sliceCfg.name, 'item.json');
      if (!existsSync(itemPath)) return false;

      let sliceFiles: ReadonlyArray<
        Readonly<{ path: string; target?: string }>
      >;
      try {
        const parsed = JSON.parse(readFileSync(itemPath, 'utf-8')) as {
          files?: ReadonlyArray<Readonly<{ path: string; target?: string }>>;
        };
        sliceFiles = parsed.files ?? [];
      } catch {
        return false;
      }

      const allowFiles = Array.isArray(sliceCfg.files)
        ? new Set(sliceCfg.files)
        : null;
      for (const file of sliceFiles) {
        const destAbs = resolveProSliceDest(
          agentAppDir,
          webRoot,
          sliceCfg,
          file
        );
        if (!destAbs) return false;
        if (allowFiles && !allowFiles.has(file.path)) {
          if (existsSync(destAbs)) return false;
          continue;
        }
        const srcAbs = join(proRoot, sliceCfg.name, file.path);
        if (!existsSync(srcAbs) || !existsSync(destAbs)) return false;
        if (!readFileSync(destAbs).equals(readFileSync(srcAbs))) return false;
      }
    }
  }

  for (const moduleName of manifest.businessModules ?? []) {
    if (
      !isMirroredDirUpToDate(
        join(repoRoot, 'business/src/registry', moduleName),
        join(webRoot, 'src/server/plate-security', moduleName),
        (name) => name.endsWith('.ts') || name === 'README.md'
      )
    ) {
      return false;
    }
  }

  if (
    manifest.edgeGuard &&
    !isMirroredDirUpToDate(
      join(repoRoot, 'private-apps/shared/edge-guard'),
      join(webRoot, 'src/server/edge-guard'),
      (name) =>
        (name.endsWith('.ts') && !name.endsWith('.test.ts')) ||
        name === 'README.md'
    )
  ) {
    return false;
  }

  return true;
};

export type BehaviorProofResult = Readonly<{
  ok: boolean;
  summary: string;
}>;

export type AgentBehaviorProofs = Readonly<{
  signoutProof: BehaviorProofResult;
  syncProof: BehaviorProofResult;
}>;

const resolveGitCommonDirFast = (repoRoot: string): string | null => {
  const dotGit = join(repoRoot, '.git');
  if (!existsSync(dotGit)) return null;
  try {
    const st = statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (!st.isFile()) return null;
    const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, 'utf-8'));
    if (!match) return null;
    const gitDir = resolve(repoRoot, match[1].trim());
    const commonDirFile = join(gitDir, 'commondir');
    if (existsSync(commonDirFile)) {
      return resolve(gitDir, readFileSync(commonDirFile, 'utf-8').trim());
    }
    return gitDir;
  } catch {
    return null;
  }
};

const resolveBunTestTranspilerCacheDir = (repoRoot: string): string => {
  const explicit = process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  if (explicit !== undefined && explicit !== '') return explicit;
  const base =
    resolveGitCommonDirFast(repoRoot) ?? join(repoRoot, 'node_modules/.cache');
  const dir = join(base, 'plate-bun-test-transpiler-prod');
  mkdirSync(dir, { recursive: true });
  return dir;
};

const computeDistStatSignature = (distDir: string, pkgJsonPath: string) => {
  const hash = createHash('sha256');
  if (existsSync(pkgJsonPath)) {
    const st = statSync(pkgJsonPath);
    hash.update(`package.json\0${st.size}\0${st.mtimeMs}\n`);
  }
  const walk = (dir: string, prefix: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && DIST_TRACKED_FILE_RE.test(entry.name)) {
        const st = statSync(full);
        hash.update(`${rel}\0${st.size}\0${st.mtimeMs}\n`);
      }
    }
  };
  walk(distDir, '');
  return hash.digest('hex');
};

const isAgentDistUpToDate = (
  repoRoot: string,
  agentAppDir: string,
  platePrebuilt: boolean
): boolean => {
  if (
    process.env.PLATE_FRESH === '1' ||
    process.env.PLATE_FORCE_BUILD === '1'
  ) {
    return false;
  }
  if (!platePrebuilt && needsPlateDistBuild(repoRoot)) {
    return false;
  }

  const stampPath = join(agentAppDir, 'node_modules/.plate-local-platejs.json');
  const pkgDistDir = join(repoRoot, 'packages/platejs/dist');
  if (
    !existsSync(stampPath) ||
    !existsSync(pkgDistDir) ||
    !existsSync(join(agentAppDir, 'node_modules/platejs/dist/index.js'))
  ) {
    return false;
  }

  let stamp: {
    activeTargets?: { platejs?: readonly string[] };
    bunLockHash?: string | null;
    fingerprint?: { platejs?: string };
    plate?: string;
    statSignature?: { platejs?: string };
  };
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
  } catch {
    return false;
  }

  if (stamp.plate !== repoRoot) return false;
  if (typeof stamp.fingerprint?.platejs !== 'string') return false;

  const lockfilePath = join(agentAppDir, 'bun.lock');
  if (existsSync(lockfilePath)) {
    const lockHashPath = join(
      agentAppDir,
      'node_modules/.plate-bun-lock.sha256'
    );
    if (!existsSync(lockHashPath)) return false;
    const lockHash = createHash('sha256')
      .update(readFileSync(lockfilePath))
      .digest('hex');
    if (
      readFileSync(lockHashPath, 'utf-8').trim() !== lockHash ||
      stamp.bunLockHash !== lockHash
    ) {
      return false;
    }
  }

  const targets = stamp.activeTargets?.platejs;
  if (!Array.isArray(targets) || targets.length === 0) return false;
  for (const target of targets) {
    const absTarget = isAbsolute(target)
      ? target
      : resolve(agentAppDir, target);
    if (!existsSync(join(absTarget, 'dist/index.js'))) return false;
  }

  const currentSig = computeDistStatSignature(
    pkgDistDir,
    join(repoRoot, 'packages/platejs/package.json')
  );
  if (stamp.statSignature?.platejs !== currentSig) return false;

  return areAgentPrivateMirrorsUpToDate(repoRoot, agentAppDir);
};

const ensureAgentAppSynced = async (
  repoRoot: string,
  agentAppDir: string
): Promise<BehaviorProofResult> => {
  const syncScript = resolve(agentAppDir, 'tooling/sync-plate.mjs');
  if (!existsSync(syncScript)) return { ok: true, summary: '' };
  try {
    await ensureTemplateRegistry(repoRoot);
  } catch (error) {
    return {
      ok: false,
      summary: error instanceof Error ? error.message : String(error),
    };
  }

  const platePrebuilt = (process.env.PLATE_DIST_PREBUILT ?? '')
    .split(',')
    .map((item) => item.trim())
    .includes('platejs');

  if (isAgentDistUpToDate(repoRoot, agentAppDir, platePrebuilt)) {
    return { ok: true, summary: '' };
  }

  const enginePath = resolve(
    repoRoot,
    'private-apps/shared/template-sync/engine.mjs'
  );
  const manifestPath = resolve(agentAppDir, 'tooling/sync-manifest.json');
  if (existsSync(enginePath) && existsSync(manifestPath)) {
    try {
      const { runTemplateSync } = (await import(
        pathToFileURL(enginePath).href
      )) as {
        runTemplateSync: (opts: {
          argv: string[];
          manifest: unknown;
          root: string;
        }) => void;
      };
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      const prevCi = process.env.CI;
      const prevLefthook = process.env.LEFTHOOK;
      process.env.CI = '1';
      process.env.LEFTHOOK = '0';
      try {
        runTemplateSync({
          argv: [
            '--local',
            '--packages-only',
            ...(platePrebuilt ? ['--no-build'] : []),
          ],
          manifest,
          root: agentAppDir,
        });
      } finally {
        if (prevCi === undefined) delete process.env.CI;
        else process.env.CI = prevCi;
        if (prevLefthook === undefined) delete process.env.LEFTHOOK;
        else process.env.LEFTHOOK = prevLefthook;
      }
      return { ok: true, summary: '' };
    } catch (error) {
      return {
        ok: false,
        summary: summarizeCommandFailure(
          '',
          error instanceof Error ? error.message : String(error)
        ),
      };
    }
  }

  const proc = spawnSync(
    'node',
    [
      'tooling/sync-plate.mjs',
      '--local',
      '--packages-only',
      ...(platePrebuilt ? ['--no-build'] : []),
    ],
    {
      cwd: agentAppDir,
      encoding: 'utf-8',
      env: { ...process.env, CI: '1', LEFTHOOK: '0' },
    }
  );
  if (proc.status === 0) return { ok: true, summary: '' };
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim();
  return {
    ok: false,
    summary: summarizeCommandFailure(output, proc.error?.message),
  };
};

const runBunTestAsync = (
  agentAppDir: string,
  files: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<BehaviorProofResult> =>
  new Promise((resolveResult) => {
    const child = spawn(
      process.execPath,
      ['test', '--conditions=production', ...files],
      {
        cwd: agentAppDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', (error) => {
      resolveResult({
        ok: false,
        summary: summarizeCommandFailure('', error.message),
      });
    });
    child.once('close', (status) => {
      if (status === 0) {
        resolveResult({ ok: true, summary: '' });
        return;
      }
      const output = Buffer.concat(chunks).toString('utf-8').trim();
      resolveResult({
        ok: false,
        summary: summarizeCommandFailure(output),
      });
    });
  });

const needsAnyBehaviorLaw = (caseFilter: string | null) =>
  !caseFilter ||
  BEHAVIOR_LAW_CASES.some(
    ({ caseId, law }) => caseId.includes(caseFilter) || law.includes(caseFilter)
  );

export const startAgentBehaviorProofs = (
  repoRoot: string,
  agentAppDir: string,
  caseFilter: string | null
): Promise<AgentBehaviorProofs> | null => {
  if (!needsAnyBehaviorLaw(caseFilter)) return null;

  return (async () => {
    const pkgDistDir = join(repoRoot, 'packages/platejs/dist');
    const platePrebuilt = (process.env.PLATE_DIST_PREBUILT ?? '')
      .split(',')
      .map((item) => item.trim())
      .includes('platejs');
    const distFresh =
      existsSync(pkgDistDir) &&
      (platePrebuilt || !needsPlateDistBuild(repoRoot));
    const cacheHash =
      !caseFilter && distFresh
        ? computeAgentBehaviorCacheHash(
            repoRoot,
            computeDistStatSignature(
              pkgDistDir,
              join(repoRoot, 'packages/platejs/package.json')
            )
          )
        : null;
    if (cacheHash && hasAgentBehaviorCacheHit(repoRoot, cacheHash)) {
      const okResult: BehaviorProofResult = { ok: true, summary: '' };
      return { signoutProof: okResult, syncProof: okResult };
    }

    const agentSync = await ensureAgentAppSynced(repoRoot, agentAppDir);
    if (!agentSync.ok) {
      const failed: BehaviorProofResult = {
        ok: false,
        summary: `sync-plate failed: ${agentSync.summary}`,
      };
      return { signoutProof: failed, syncProof: failed };
    }

    const testEnv: NodeJS.ProcessEnv = {
      ...process.env,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH:
        resolveBunTestTranspilerCacheDir(repoRoot),
    };

    const combined = await runBunTestAsync(
      agentAppDir,
      [...SIGNOUT_TEST_FILES, ...SYNC_TEST_FILES],
      testEnv
    );
    if (combined.ok) {
      const postHash =
        cacheHash ??
        (!caseFilter && existsSync(pkgDistDir)
          ? computeAgentBehaviorCacheHash(
              repoRoot,
              computeDistStatSignature(
                pkgDistDir,
                join(repoRoot, 'packages/platejs/package.json')
              )
            )
          : null);
      if (postHash) writeAgentBehaviorCacheHit(repoRoot, postHash);
      return { signoutProof: combined, syncProof: combined };
    }

    const [signoutProof, syncProof] = await Promise.all([
      runBunTestAsync(agentAppDir, SIGNOUT_TEST_FILES, testEnv),
      runBunTestAsync(agentAppDir, SYNC_TEST_FILES, testEnv),
    ]);
    return { signoutProof, syncProof };
  })();
};
