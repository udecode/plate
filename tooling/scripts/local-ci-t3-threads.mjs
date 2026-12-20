// Local T3 Code project/thread queries, last-message reader, and SQLite probe.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { filled } from './local-ci-settle-core.mjs';
import {
  buildLocalT3ChildEnv,
  canonicalPathCandidates,
  isExecutableFile,
  readLocalT3ServerOrigin,
  resolveLocalT3Bin,
  resolveLocalT3Home,
} from './local-ci-t3-env.mjs';
import {
  callLocalT3McpTools,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc.mjs';

const T3_SHOW_TIMEOUT_MS = 15_000;
const T3_LIST_UNSETTLED_PAGE_LIMIT = 200;
const T3_LIST_UNSETTLED_MAX_PAGES = 20;
const T3_LIST_RECENT_SETTLED_LIMIT = 100;

export async function listLocalT3ProjectThreads(
  projectRoot,
  {
    callLocalMcp = callLocalT3McpTools,
    env = process.env,
    homeDir = homedir(),
    label = 'local-t3-thread-list',
    recentSettledLimit = T3_LIST_RECENT_SETTLED_LIMIT,
    t3Home = null,
  } = {}
) {
  const mcpOpts = {
    cwd: projectRoot,
    env,
    homeDir,
    label,
    t3Home,
  };
  const projects = [];
  let projCursor = 0;
  for (let page = 0; page < 10 && projCursor !== null; page += 1) {
    const projRes = await callLocalMcp(
      [['t3_project_list', { cursor: projCursor, limit: 100 }]],
      mcpOpts
    );
    if (!isMcpCallResultOk(projRes, 0, 't3_project_list')) {
      throw new Error(
        `t3_project_list failed: ${projRes?.[0]?.error ?? 'unknown error'}`
      );
    }
    const payload = extractMcpToolPayload(projRes[0]?.result);
    const items = Array.isArray(payload?.projects)
      ? payload.projects
      : Array.isArray(payload)
        ? payload
        : [];
    projects.push(...items);
    projCursor =
      typeof payload?.nextCursor === 'number' ? payload.nextCursor : null;
  }

  const rootCandidates = canonicalPathCandidates(projectRoot);
  const matchedProject =
    projects.find((proj) => {
      if (!proj?.workspaceRoot || proj.deletedAt) return false;
      for (const candidate of canonicalPathCandidates(proj.workspaceRoot)) {
        if (rootCandidates.has(candidate)) return true;
      }
      return false;
    }) ?? null;
  const projectId = matchedProject?.id ? String(matchedProject.id) : null;
  if (!projectId) {
    throw new Error(
      `Project is not registered in local T3 Code server: ${resolve(projectRoot)}`
    );
  }

  const byId = new Map();
  let cursor = 0;
  for (
    let page = 0;
    page < T3_LIST_UNSETTLED_MAX_PAGES && cursor !== null;
    page += 1
  ) {
    const batch = [
      [
        't3_thread_list',
        {
          cursor,
          includeSubagents: true,
          limit: T3_LIST_UNSETTLED_PAGE_LIMIT,
          projectId,
          settled: false,
        },
      ],
    ];
    if (page === 0 && recentSettledLimit > 0) {
      batch.push([
        't3_thread_list',
        {
          includeSubagents: false,
          limit: recentSettledLimit,
          projectId,
          settled: true,
        },
      ]);
    }
    const listRes = await callLocalMcp(batch, mcpOpts);
    if (!isMcpCallResultOk(listRes, 0, 't3_thread_list')) {
      throw new Error(
        `t3_thread_list (unsettled) failed: ${listRes?.[0]?.error ?? 'unknown error'}`
      );
    }
    const unsettledPayload = extractMcpToolPayload(listRes[0]?.result);
    const unsettledThreads = Array.isArray(unsettledPayload?.threads)
      ? unsettledPayload.threads
      : [];
    for (const thread of unsettledThreads) {
      if (thread?.threadId) byId.set(thread.threadId, thread);
    }
    cursor =
      typeof unsettledPayload?.nextCursor === 'number'
        ? unsettledPayload.nextCursor
        : null;

    if (
      page === 0 &&
      recentSettledLimit > 0 &&
      isMcpCallResultOk(listRes, 1, 't3_thread_list')
    ) {
      const settledPayload = extractMcpToolPayload(listRes[1]?.result);
      const settledThreads = Array.isArray(settledPayload?.threads)
        ? settledPayload.threads
        : [];
      for (const thread of settledThreads) {
        if (thread?.threadId && !byId.has(thread.threadId)) {
          byId.set(thread.threadId, thread);
        }
      }
    }
  }

  return [...byId.values()];
}

export const readLocalT3LastMessage = (
  threadId,
  { env = process.env, homeDir = homedir(), t3Home = null } = {}
) => {
  if (!filled(threadId)) return null;
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const res = spawnSync(
    bin,
    ['thread', 'show', '--messages', '2', '--json', threadId.trim()],
    {
      encoding: 'utf-8',
      env: buildLocalT3ChildEnv(binOpts),
      maxBuffer: 4 << 20,
      timeout: T3_SHOW_TIMEOUT_MS,
    }
  );
  if (res.status !== 0 || !res.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(res.stdout);
    const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
      if (!text) continue;
      return {
        role: typeof msg?.role === 'string' ? msg.role : '',
        runId: typeof msg?.runId === 'string' ? msg.runId : null,
        text,
      };
    }
    return null;
  } catch {
    return null;
  }
};

export const readActiveAntigravityInstanceId = ({
  env = process.env,
  homeDir = homedir(),
} = {}) => {
  const override =
    typeof env?.LOCAL_CI_WORKER_INSTANCE_ID === 'string'
      ? env.LOCAL_CI_WORKER_INSTANCE_ID.trim()
      : '';
  if (override) return override;
  const aswapBin =
    (typeof env?.ASWAP_BIN === 'string' && env.ASWAP_BIN.trim()) ||
    join(homeDir, '.local', 'bin', 'aswap');
  if (!isExecutableFile(aswapBin)) return null;
  const res = spawnSync(aswapBin, ['--active'], {
    encoding: 'utf-8',
    env: buildLocalT3ChildEnv({ env, homeDir }),
    timeout: 5000,
  });
  if (res.status !== 0) return null;
  const active = String(res.stdout ?? '').trim();
  return active || null;
};

let cachedNodeSqliteDatabaseSync;

const loadNodeSqlite = () => {
  if (cachedNodeSqliteDatabaseSync !== undefined) {
    return cachedNodeSqliteDatabaseSync;
  }
  const origEmitWarning = process.emitWarning.bind(process);
  const saved = Object.getOwnPropertyDescriptor(process, 'emitWarning');
  process.emitWarning = (warning, ...args) => {
    const msg =
      typeof warning === 'string' ? warning : (warning?.message ?? '');
    if (msg.includes('SQLite is an experimental feature')) return;
    origEmitWarning(warning, ...args);
  };
  try {
    const req = createRequire(import.meta.url);
    const mod = req(['node', 'sqlite'].join(':'));
    cachedNodeSqliteDatabaseSync =
      typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedNodeSqliteDatabaseSync = null;
  } finally {
    if (saved) {
      Object.defineProperty(process, 'emitWarning', saved);
    } else {
      delete process.emitWarning;
    }
  }
  return cachedNodeSqliteDatabaseSync;
};

// Fast read-only probe so Local CI knows whether cwd is registered in a live
// local T3 Code server without issuing auth tokens on temp test sandboxes.
export const probeLocalT3ProjectId = ({
  cwd = process.cwd(),
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') return null;
  const origin = readLocalT3ServerOrigin({ env, homeDir, t3Home });
  if (!origin) return null;
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const dbPath = join(baseDir, 'userdata', 'statev2.sqlite');
  if (!existsSync(dbPath)) return null;
  const candidates = [...canonicalPathCandidates(cwd)];
  const DatabaseSync = loadNodeSqlite();
  if (DatabaseSync) {
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 50;');
      const marks = candidates.map(() => '?').join(', ');
      const row = db
        .prepare(
          `SELECT project_id AS projectId FROM projection_projects WHERE workspace_root IN (${marks}) AND deleted_at IS NULL LIMIT 1`
        )
        .get(...candidates);
      if (row?.projectId) return String(row.projectId);
      return null;
    } catch {
      // Fall through to sqlite3 CLI fallback.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close failures on read-only handles.
      }
    }
  }
  const inClause = candidates
    .map((p) => `'${p.replaceAll("'", "''")}'`)
    .join(', ');
  const res = spawnSync(
    'sqlite3',
    [
      '-readonly',
      '-noheader',
      dbPath,
      `SELECT project_id FROM projection_projects WHERE workspace_root IN (${inClause}) AND deleted_at IS NULL LIMIT 1;`,
    ],
    { encoding: 'utf-8', timeout: 3000 }
  );
  if (res.status !== 0) return null;
  const projectId = String(res.stdout ?? '').trim();
  return projectId || null;
};
