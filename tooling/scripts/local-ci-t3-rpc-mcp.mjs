// Local T3 Code /mcp HTTP/SSE JSON-RPC protocol and tool payload helpers.
import { T3_AUTH_TIMEOUT_MS } from './local-ci-t3-env.mjs';

const MCP_PROTOCOL_VERSION = '2025-06-18';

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

export async function dispatchLocalT3McpCalls(
  entries,
  { baseDir, cwd, env, fetchImpl, homeDir, label, origin, runT3, t3Home }
) {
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

  const out = new Map();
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

    for (const entry of entries) {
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
        out.set(entry.index, {
          args: entry.args,
          error,
          ok,
          result: envReply?.result ?? null,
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
        ['auth', 'session', 'revoke', '--base-dir', baseDir, sessionIdToRevoke],
        { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
      ).catch(() => {});
    }
  }
}
