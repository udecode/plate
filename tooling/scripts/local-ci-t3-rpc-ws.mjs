// Local T3 Code WebSocket RPC command mapping and session dispatch.
import { randomUUID } from 'node:crypto';

import { T3_AUTH_TIMEOUT_MS } from './local-ci-t3-env.mjs';

const T3_WS_COMMAND_TIMEOUT_MS = 15_000;

export const mapLocalMcpCallToWsCommand = (tool, args) => {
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
export async function dispatchLocalT3WsCommands(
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
