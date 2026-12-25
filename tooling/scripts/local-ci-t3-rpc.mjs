// Local T3 Code WebSocket RPC, CLI launch, and /mcp transport bridge for Local CI.
import { homedir } from 'node:os';
import { resolve } from 'node:path';

import { filled } from './local-ci-settle-core.mjs';
import {
  readLocalT3ServerOrigin,
  resolveLocalT3Home,
  runLocalT3Cli,
} from './local-ci-t3-env.mjs';
import {
  dispatchLocalT3McpCalls,
  extractMcpToolPayload,
  isMcpCallResultOk,
} from './local-ci-t3-rpc-mcp.mjs';
import {
  dispatchLocalT3WsCommands,
  mapLocalMcpCallToWsCommand,
} from './local-ci-t3-rpc-ws.mjs';

export { extractMcpToolPayload, isMcpCallResultOk };

const T3_THREAD_START_TIMEOUT_MS = 30_000;

// Local T3 /mcp sessions issued via `t3 auth session issue` cap at
// approval-required, so launching full-access workers through `/mcp` fails
// with `runtime_mode_escalation_denied`. The bundled `t3 thread start` CLI
// mints a full-access local session and revokes it on exit.
const buildLocalT3ThreadStartArgs = (args, { baseDir, cwd }) => {
  const cliArgs = ['thread', 'start', '--base-dir', baseDir];
  if (filled(args?.title)) {
    cliArgs.push('--title', args.title.trim());
  }
  if (args?.generateTitle === true) {
    cliArgs.push('--generate-title');
  }
  const sel = args?.modelSelection;
  if (filled(sel?.instanceId) && filled(sel?.model)) {
    cliArgs.push(
      '--provider',
      sel.instanceId.trim(),
      '--model',
      sel.model.trim()
    );
    if (sel.options && typeof sel.options === 'object') {
      for (const [key, value] of Object.entries(sel.options)) {
        if (value !== undefined && value !== null) {
          cliArgs.push('--option', `${key}=${String(value)}`);
        }
      }
    }
  }
  const ws = args?.workspaceStrategy;
  if (ws?.type === 'worktree' && filled(ws.baseRef)) {
    cliArgs.push('--worktree', ws.baseRef.trim());
    if (filled(ws.branch)) {
      cliArgs.push('--branch', ws.branch.trim());
    }
  }
  const projectTarget = filled(args?.projectId)
    ? args.projectId.trim()
    : resolve(cwd);
  cliArgs.push('--json', projectTarget, '-');
  return cliArgs;
};

async function dispatchLocalT3ThreadLaunch(
  entry,
  { baseDir, cwd, env, homeDir, runT3, t3Home }
) {
  const message =
    typeof entry.args?.message === 'string' ? entry.args.message : '';
  if (!message.trim()) {
    return {
      args: entry.args,
      error: 't3_thread_launch requires a non-empty message',
      ok: false,
      result: null,
      tool: entry.tool,
    };
  }
  try {
    const cliArgs = buildLocalT3ThreadStartArgs(entry.args, { baseDir, cwd });
    const { stdout } = await runT3(cliArgs, {
      cwd,
      env,
      homeDir,
      input: message,
      t3Home,
      timeoutMs: T3_THREAD_START_TIMEOUT_MS,
    });
    return {
      args: entry.args,
      error: null,
      ok: true,
      result: {
        content: [{ text: String(stdout ?? '').trim(), type: 'text' }],
      },
      tool: entry.tool,
    };
  } catch (error) {
    return {
      args: entry.args,
      error: error instanceof Error ? error.message : String(error),
      ok: false,
      result: null,
      tool: entry.tool,
    };
  }
}

export async function callLocalT3McpTools(
  calls,
  {
    cwd = process.cwd(),
    env = process.env,
    fetchImpl = fetch,
    homeDir = homedir(),
    label = 'local-ci-settle',
    runT3 = runLocalT3Cli,
    t3Home = null,
    WebSocketImpl = globalThis.WebSocket,
  } = {}
) {
  const list = Array.isArray(calls) ? calls : [];
  if (list.length === 0) return [];
  const origin = readLocalT3ServerOrigin({ env, homeDir, t3Home });
  if (!origin) {
    throw new Error(
      'T3 Code server is not running (missing userdata/server-runtime.json)'
    );
  }
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });

  const wsEntries = [];
  const launchEntries = [];
  const mcpEntries = [];
  for (let i = 0; i < list.length; i += 1) {
    const [tool, args] = list[i];
    const command = mapLocalMcpCallToWsCommand(tool, args);
    if (command) {
      wsEntries.push({ args, command, index: i, tool });
    } else if (tool === 't3_thread_launch') {
      launchEntries.push({ args, index: i, tool });
    } else {
      mcpEntries.push({ args, index: i, tool });
    }
  }

  const ordered = new Array(list.length);

  if (wsEntries.length > 0) {
    const wsResults = await dispatchLocalT3WsCommands(wsEntries, {
      baseDir,
      cwd,
      env,
      fetchImpl,
      homeDir,
      label,
      origin,
      runT3,
      t3Home,
      WebSocketImpl,
    });
    for (const [index, result] of wsResults.entries()) {
      ordered[index] = result;
    }
  }

  for (const entry of launchEntries) {
    ordered[entry.index] = await dispatchLocalT3ThreadLaunch(entry, {
      baseDir,
      cwd,
      env,
      homeDir,
      runT3,
      t3Home,
    });
  }

  if (mcpEntries.length > 0) {
    const mcpResults = await dispatchLocalT3McpCalls(mcpEntries, {
      baseDir,
      cwd,
      env,
      fetchImpl,
      homeDir,
      label,
      origin,
      runT3,
      t3Home,
    });
    for (const [index, result] of mcpResults.entries()) {
      ordered[index] = result;
    }
  }

  return ordered;
}
