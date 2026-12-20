// Local T3 Code WebSocket RPC and /mcp transport bridge for Local CI.
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

import { filled } from './local-ci-settle-core.mjs';
import {
  readLocalT3ServerOrigin,
  resolveLocalT3Home,
  runLocalT3Cli,
  T3_AUTH_TIMEOUT_MS,
} from './local-ci-t3-env.mjs';

const MCP_PROTOCOL_VERSION = '2025-06-18';
const T3_WS_COMMAND_TIMEOUT_MS = 15_000;
const T3_THREAD_START_TIMEOUT_MS = 30_000;

const parseMcpResponsePayloads = (text) => {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    const out = [];
    for (const line of trimmed.split(/\r?\n/u)) {
      if (!line.startsWith('data:')) continue;
      const body = line.slice(5).trim();
      if (!body || body === '[DONE]') continue;
      try {
        out.push(JSON.parse(body));
      } catch {
        // Ignore non-JSON SSE control lines.
      }
    }
    return out;
  }
};

export const isMcpCallResultOk = (results, index, tool) => {
  if (Array.isArray(results)) {
    const entry = results[index];
    return Boolean(typeof entry === 'boolean' ? entry : entry?.ok);
  }
  if (results instanceof Map) {
    return Boolean(results.get(tool));
  }
  return false;
};

export const extractMcpToolPayload = (result) => {
  if (!result || typeof result !== 'object') return null;
  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    return result.structuredContent;
  }
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (typeof block?.text === 'string' && block.text.trim()) {
        try {
          return JSON.parse(block.text);
        } catch {
          // Ignore non-JSON text blocks.
        }
      }
    }
  }
  return result;
};

const extractMcpToolError = (result) => {
  if (!result || typeof result !== 'object') return 'MCP tool returned isError';
  if (Array.isArray(result.content)) {
    const parts = result.content
      .map((block) =>
        typeof block?.text === 'string' ? block.text.trim() : ''
      )
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }
  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    const msg =
      result.structuredContent.message ?? result.structuredContent.error;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return 'MCP tool returned isError';
};

const mapLocalMcpCallToWsCommand = (tool, args) => {
  if (!args || typeof args !== 'object') return null;
  const threadId =
    typeof args.threadId === 'string' ? args.threadId.trim() : '';
  if (!threadId) return null;
  if (tool === 't3_thread_organize' && args.action === 'settle') {
    return {
      commandId: `cmd:local-dispatch:${randomUUID()}`,
      threadId,
      type: 'thread.settle',
    };
  }
  if (tool === 't3_thread_update' && args.action === 'rename') {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) return null;
    return {
      commandId: `cmd:local-dispatch:${randomUUID()}`,
      threadId,
      title,
      type: 'thread.metadata.update',
    };
  }
  return null;
};

const extractWsRpcFailureMessage = (exit) => {
  const cause = exit?.cause;
  const failure = cause?.failure ?? cause?.defect ?? cause;
  if (typeof failure?.message === 'string' && failure.message.trim()) {
    return failure.message.trim();
  }
  if (typeof failure?.code === 'string' && failure.code.trim()) {
    return failure.code.trim();
  }
  try {
    return JSON.stringify(cause ?? exit);
  } catch {
    return 'T3 WebSocket RPC command failed';
  }
};

// Local T3 /mcp sessions issued via `t3 auth session issue` cap at
// approval-required, which rejects mutations on full-access threads. The
// local WebSocket command API authorizes settle/rename via orchestration:operate.
async function dispatchLocalT3WsCommands(
  entries,
  {
    baseDir,
    cwd,
    env,
    fetchImpl,
    homeDir,
    label,
    origin,
    runT3,
    t3Home,
    WebSocketImpl = globalThis.WebSocket,
  }
) {
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('Global WebSocket is unavailable for local T3 RPC');
  }
  const { stdout } = await runT3(
    [
      'auth',
      'session',
      'issue',
      '--base-dir',
      baseDir,
      '--subject',
      'local-dispatch',
      '--scope',
      'orchestration:read',
      '--scope',
      'orchestration:operate',
      '--ttl',
      '2m',
      '--label',
      label,
      '--json',
    ],
    { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
  );
  const issued = JSON.parse(stdout || '{}');
  const token = typeof issued?.token === 'string' ? issued.token.trim() : '';
  const sessionIdToRevoke =
    typeof issued?.sessionId === 'string' ? issued.sessionId.trim() : '';
  if (!token) {
    throw new Error('Failed to issue short-lived T3 local session token');
  }

  let ws = null;
  try {
    const ticketRes = await fetchImpl(
      `${origin}/api/auth/websocket-ticket/rpc`,
      {
        headers: { authorization: `Bearer ${token}` },
        method: 'POST',
      }
    );
    const ticketText = await ticketRes.text();
    if (!ticketRes.ok) {
      throw new Error(
        `T3 WebSocket ticket endpoint returned HTTP ${ticketRes.status}`
      );
    }
    const ticket = JSON.parse(ticketText || '{}')?.ticket;
    if (typeof ticket !== 'string' || !ticket.trim()) {
      throw new Error('T3 WebSocket ticket response missing ticket');
    }

    const wsOrigin = origin.replace(/^http/u, 'ws');
    const wsUrl = `${wsOrigin}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`;
    ws = new WebSocketImpl(wsUrl);

    const pending = new Map();
    const failAllPending = (err) => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      pending.clear();
    };

    await new Promise((resolveOpen, rejectOpen) => {
      const openTimer = setTimeout(() => {
        rejectOpen(new Error('T3 WebSocket connect timed out'));
      }, T3_WS_COMMAND_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(openTimer);
        resolveOpen();
      });
      ws.addEventListener('error', (event) => {
        clearTimeout(openTimer);
        const err = new Error(
          event?.message || 'T3 WebSocket connection error'
        );
        rejectOpen(err);
        failAllPending(err);
      });
      ws.addEventListener('close', (event) => {
        clearTimeout(openTimer);
        const err = new Error(
          `T3 WebSocket closed unexpectedly (${event?.code ?? 'unknown'})`
        );
        rejectOpen(err);
        failAllPending(err);
      });
      ws.addEventListener('message', (event) => {
        let parsed;
        try {
          parsed = JSON.parse(String(event?.data ?? ''));
        } catch {
          return;
        }
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (frame?._tag !== 'Exit') continue;
          const reqId = String(frame.requestId ?? '');
          const waiter = pending.get(reqId);
          if (!waiter) continue;
          clearTimeout(waiter.timer);
          pending.delete(reqId);
          waiter.resolve(frame.exit);
        }
      });
    });

    const out = new Map();
    let nextReqId = 1;
    for (const entry of entries) {
      const reqId = String(nextReqId);
      nextReqId += 1;
      try {
        const exit = await new Promise((resolveReq, rejectReq) => {
          const timer = setTimeout(() => {
            pending.delete(reqId);
            rejectReq(new Error('T3 WebSocket RPC command timed out'));
          }, T3_WS_COMMAND_TIMEOUT_MS);
          pending.set(reqId, { reject: rejectReq, resolve: resolveReq, timer });
          ws.send(
            JSON.stringify([
              {
                _tag: 'Request',
                headers: [],
                id: reqId,
                payload: entry.command,
                tag: 'orchestration.dispatchCommand',
              },
            ])
          );
        });
        const ok = exit?._tag === 'Success';
        out.set(entry.index, {
          args: entry.args,
          error: ok ? null : extractWsRpcFailureMessage(exit),
          ok,
          result: ok ? (exit.value ?? null) : null,
          tool: entry.tool,
        });
      } catch (error) {
        out.set(entry.index, {
          args: entry.args,
          error: error instanceof Error ? error.message : String(error),
          ok: false,
          result: null,
          tool: entry.tool,
        });
      }
    }
    return out;
  } finally {
    try {
      ws?.close?.();
    } catch {
      // Best-effort close.
    }
    if (sessionIdToRevoke) {
      await runT3(
        ['auth', 'session', 'revoke', '--base-dir', baseDir, sessionIdToRevoke],
        { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
      ).catch(() => {});
    }
  }
}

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
    const { stdout } = await runT3(
      [
        'auth',
        'session',
        'issue',
        '--base-dir',
        baseDir,
        '--subject',
        'mcp-client',
        '--scope',
        'orchestration:read',
        '--scope',
        'orchestration:operate',
        '--ttl',
        '2m',
        '--label',
        label,
        '--json',
      ],
      { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
    );
    const issued = JSON.parse(stdout || '{}');
    const token = typeof issued?.token === 'string' ? issued.token.trim() : '';
    const sessionIdToRevoke =
      typeof issued?.sessionId === 'string' ? issued.sessionId.trim() : '';
    if (!token) {
      throw new Error('Failed to issue short-lived T3 MCP session token');
    }

    const endpoint = `${origin}/mcp`;
    let mcpSessionId = null;
    let nextId = 1;
    const postMcp = async (payload) => {
      const res = await fetchImpl(endpoint, {
        body: JSON.stringify(payload),
        headers: {
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(mcpSessionId ? { 'mcp-session-id': mcpSessionId } : {}),
        },
        method: 'POST',
      });
      const headerSession = res.headers?.get?.('mcp-session-id');
      if (headerSession) mcpSessionId = headerSession;
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`T3 MCP endpoint returned HTTP ${res.status}`);
      }
      return parseMcpResponsePayloads(text);
    };

    try {
      const initId = nextId;
      nextId += 1;
      const initReplies = await postMcp({
        id: initId,
        jsonrpc: '2.0',
        method: 'initialize',
        params: {
          capabilities: {},
          clientInfo: { name: 'plate-local-ci', version: '1.0.0' },
          protocolVersion: MCP_PROTOCOL_VERSION,
        },
      });
      const initEnv = initReplies.find((entry) => entry?.id === initId);
      if (initEnv?.error) {
        throw new Error(
          `T3 MCP initialize failed: ${initEnv.error.message ?? JSON.stringify(initEnv.error)}`
        );
      }
      await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });

      for (const entry of mcpEntries) {
        const reqId = nextId;
        nextId += 1;
        try {
          const replies = await postMcp({
            id: reqId,
            jsonrpc: '2.0',
            method: 'tools/call',
            params: { arguments: entry.args, name: entry.tool },
          });
          const envReply = replies.find((item) => item?.id === reqId);
          const ok = Boolean(
            envReply && !envReply.error && envReply.result?.isError !== true
          );
          const error = ok
            ? null
            : envReply?.error
              ? (envReply.error.message ?? JSON.stringify(envReply.error))
              : envReply?.result?.isError === true
                ? extractMcpToolError(envReply.result)
                : 'Missing MCP tool response';
          ordered[entry.index] = {
            args: entry.args,
            error,
            ok,
            result: envReply?.result ?? null,
            tool: entry.tool,
          };
        } catch (error) {
          ordered[entry.index] = {
            args: entry.args,
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            result: null,
            tool: entry.tool,
          };
        }
      }
    } finally {
      if (mcpSessionId) {
        await fetchImpl(endpoint, {
          headers: {
            authorization: `Bearer ${token}`,
            'mcp-session-id': mcpSessionId,
          },
          method: 'DELETE',
        }).catch(() => {});
      }
      if (sessionIdToRevoke) {
        await runT3(
          [
            'auth',
            'session',
            'revoke',
            '--base-dir',
            baseDir,
            sessionIdToRevoke,
          ],
          { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
        ).catch(() => {});
      }
    }
  }

  return ordered;
}
