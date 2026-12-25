import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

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

const isAgentDistUpToDate = async (
  repoRoot: string,
  agentAppDir: string,
  platePrebuilt: boolean
): Promise<boolean> => {
  if (
    process.env.PLATE_FRESH === '1' ||
    process.env.PLATE_FORCE_BUILD === '1'
  ) {
    return false;
  }
  if (!platePrebuilt) {
    const { needsPlateDistBuild } =
      await import('../../../../tooling/scripts/ensure-platejs-dist.mjs');
    if (needsPlateDistBuild(repoRoot)) return false;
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
  return stamp.statSignature?.platejs === currentSig;
};

const ensureAgentAppSynced = async (
  repoRoot: string,
  agentAppDir: string
): Promise<BehaviorProofResult> => {
  const syncScript = resolve(agentAppDir, 'tooling/sync-plate.mjs');
  if (!existsSync(syncScript)) return { ok: true, summary: '' };

  const platePrebuilt = (process.env.PLATE_DIST_PREBUILT ?? '')
    .split(',')
    .map((item) => item.trim())
    .includes('platejs');

  if (await isAgentDistUpToDate(repoRoot, agentAppDir, platePrebuilt)) {
    return { ok: true, summary: '' };
  }

  const proc = spawnSync(
    'node',
    [
      'tooling/sync-plate.mjs',
      '--local',
      '--packages-only',
      '--allow-unused',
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

  return ensureAgentAppSynced(repoRoot, agentAppDir).then(async (agentSync) => {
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
      return { signoutProof: combined, syncProof: combined };
    }

    const [signoutProof, syncProof] = await Promise.all([
      runBunTestAsync(agentAppDir, SIGNOUT_TEST_FILES, testEnv),
      runBunTestAsync(agentAppDir, SYNC_TEST_FILES, testEnv),
    ]);
    return { signoutProof, syncProof };
  });
};
