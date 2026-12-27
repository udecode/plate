import { isPlainRecord } from '../internal/engine-kit';
import { parseMcpUiUri } from './network-policy';
import {
  type McpUiRpcMethod,
  type McpUiContentBlock,
  type ParseMcpUiRpcResult,
  stripUnsafeLabelChars,
  type ArtifactSandboxTabContract,
} from './sandbox';

const REQUEST_ONLY_METHODS = new Set<McpUiRpcMethod>([
  'ping',
  'resources/read',
  'tools/call',
  'ui/initialize',
  'ui/message',
  'ui/open-link',
  'ui/request-display-mode',
  'ui/resource-teardown',
  'ui/update-model-context',
]);

const NOTIFICATION_ONLY_METHODS = new Set<McpUiRpcMethod>([
  'notifications/message',
  'ui/notifications/host-context-changed',
  'ui/notifications/initialized',
  'ui/notifications/sandbox-proxy-ready',
  'ui/notifications/sandbox-resource-ready',
  'ui/notifications/size-changed',
  'ui/notifications/tool-cancelled',
  'ui/notifications/tool-input',
  'ui/notifications/tool-input-partial',
  'ui/notifications/tool-result',
]);

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function validateValueShape(
  value: unknown,
  seen: Set<object>,
  depth: number,
  maxDepth: number,
  budget: { remaining: number }
): string | null {
  if (depth > maxDepth) {
    return 'Payload exceeds maximum nesting depth.';
  }

  if (value === null || typeof value === 'boolean') {
    budget.remaining -= 5;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return 'Non-finite numbers are forbidden in JSON-RPC payloads.';
    }
    budget.remaining -= 12;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (typeof value === 'string') {
    budget.remaining -= value.length * 2 + 2;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (value === undefined) {
    return null;
  }

  if (typeof value !== 'object') {
    return `Unsupported JSON-RPC value type: ${typeof value}`;
  }

  if (seen.has(value)) {
    return 'Circular references are forbidden in JSON-RPC payloads.';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    budget.remaining -= 2;
    for (const item of value) {
      const err = validateValueShape(item, seen, depth + 1, maxDepth, budget);
      if (err) return err;
    }
    seen.delete(value);

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (!isPlainRecord(value)) {
    return 'Non-plain objects are forbidden in JSON-RPC payloads.';
  }

  budget.remaining -= 2;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return `Forbidden prototype key in JSON-RPC payload: ${key}`;
    }
    budget.remaining -= key.length * 2 + 4;
    if (budget.remaining < 0) {
      return 'Payload exceeds maximum byte size.';
    }
    const err = validateValueShape(
      value[key],
      seen,
      depth + 1,
      maxDepth,
      budget
    );
    if (err) return err;
  }
  seen.delete(value);

  return null;
}

function isValidContentBlock(block: unknown): block is McpUiContentBlock {
  if (!isPlainRecord(block)) return false;
  if (block.type === 'text') {
    return typeof block.text === 'string';
  }
  if (block.type === 'image') {
    return typeof block.data === 'string' && typeof block.mimeType === 'string';
  }
  if (block.type === 'resource') {
    if (!isPlainRecord(block.resource)) return false;

    return typeof block.resource.uri === 'string';
  }

  return false;
}

function validateMethodParams(
  method: McpUiRpcMethod,
  params: Readonly<Record<string, unknown>>
):
  | Readonly<{ normalizedParams: Readonly<Record<string, unknown>>; ok: true }>
  | Readonly<{ ok: false; reason: string }> {
  switch (method) {
    case 'ui/initialize': {
      if (
        typeof params.protocolVersion !== 'string' ||
        !params.protocolVersion
      ) {
        return { ok: false, reason: 'ui/initialize requires protocolVersion.' };
      }
      if (
        !isPlainRecord(params.appInfo) ||
        typeof params.appInfo.name !== 'string' ||
        typeof params.appInfo.version !== 'string'
      ) {
        return {
          ok: false,
          reason: 'ui/initialize requires appInfo.{name,version}.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'tools/call': {
      if (typeof params.name !== 'string' || !params.name.trim()) {
        return { ok: false, reason: 'tools/call requires non-empty name.' };
      }
      if (params.arguments !== undefined && !isPlainRecord(params.arguments)) {
        return { ok: false, reason: 'tools/call arguments must be an object.' };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'resources/read': {
      if (typeof params.uri !== 'string' || !parseMcpUiUri(params.uri)) {
        return {
          ok: false,
          reason: 'resources/read requires a valid ui:// URI.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/open-link': {
      if (typeof params.url !== 'string' || !params.url.trim()) {
        return { ok: false, reason: 'ui/open-link requires url string.' };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/message': {
      if (params.role !== 'user') {
        return { ok: false, reason: 'ui/message requires role: "user".' };
      }
      const rawContent = params.content;
      if (Array.isArray(rawContent)) {
        if (
          rawContent.length === 0 ||
          !rawContent.every((item) => isValidContentBlock(item))
        ) {
          return {
            ok: false,
            reason:
              'ui/message content array must contain valid ContentBlocks.',
          };
        }

        return { normalizedParams: params, ok: true };
      }
      if (isValidContentBlock(rawContent)) {
        return {
          normalizedParams: { ...params, content: [rawContent] },
          ok: true,
        };
      }

      return {
        ok: false,
        reason: 'ui/message requires a valid ContentBlock or ContentBlock[].',
      };
    }
    case 'ui/request-display-mode': {
      if (
        params.mode !== 'inline' &&
        params.mode !== 'fullscreen' &&
        params.mode !== 'pip'
      ) {
        return {
          ok: false,
          reason:
            'ui/request-display-mode requires inline, fullscreen, or pip.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/update-model-context': {
      const hasContent = params.content !== undefined;
      const hasStructured = params.structuredContent !== undefined;
      if (!hasContent && !hasStructured) {
        return {
          ok: false,
          reason:
            'ui/update-model-context requires content or structuredContent.',
        };
      }
      if (
        hasContent &&
        (!Array.isArray(params.content) ||
          !params.content.every((item) => isValidContentBlock(item)))
      ) {
        return {
          ok: false,
          reason: 'ui/update-model-context content must be ContentBlock[].',
        };
      }
      if (hasStructured && !isPlainRecord(params.structuredContent)) {
        return {
          ok: false,
          reason:
            'ui/update-model-context structuredContent must be a plain object.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/notifications/sandbox-resource-ready': {
      if (typeof params.html !== 'string') {
        return {
          ok: false,
          reason: 'sandbox-resource-ready requires html string.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/notifications/size-changed': {
      if (
        (params.width !== undefined &&
          (typeof params.width !== 'number' || params.width < 0)) ||
        (params.height !== undefined &&
          (typeof params.height !== 'number' || params.height < 0))
      ) {
        return {
          ok: false,
          reason: 'size-changed width/height must be non-negative numbers.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ping':
    case 'ui/resource-teardown':
    case 'notifications/message':
    case 'ui/notifications/host-context-changed':
    case 'ui/notifications/initialized':
    case 'ui/notifications/sandbox-proxy-ready':
    case 'ui/notifications/tool-cancelled':
    case 'ui/notifications/tool-input':
    case 'ui/notifications/tool-input-partial':
    case 'ui/notifications/tool-result': {
      return { normalizedParams: params, ok: true };
    }
    default: {
      return { ok: false, reason: `Unsupported method: ${String(method)}` };
    }
  }
}

/** Parses and validates an untrusted MCP App JSON-RPC message within byte, depth, and method bounds. */
export function parseMcpUiRpcMessage(
  raw: unknown,
  options?: Readonly<{ maxBytes?: number; maxDepth?: number }>
): ParseMcpUiRpcResult {
  if (!isPlainRecord(raw)) {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC message must be a plain object.',
    };
  }

  const shapeErr = validateValueShape(
    raw,
    new Set<object>(),
    0,
    options?.maxDepth ?? 12,
    { remaining: options?.maxBytes ?? 65_536 }
  );
  if (shapeErr) {
    return { code: -32_600, ok: false, reason: shapeErr };
  }

  if (raw.jsonrpc !== '2.0') {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC version must be "2.0".',
    };
  }

  const hasId = 'id' in raw && raw.id !== undefined;
  const hasMethod = 'method' in raw && raw.method !== undefined;
  const hasResult = 'result' in raw && raw.result !== undefined;
  const hasError = 'error' in raw && raw.error !== undefined;

  if (hasMethod) {
    if (hasResult || hasError) {
      return {
        code: -32_600,
        ok: false,
        reason: 'Request/notification cannot include result or error.',
      };
    }
    if (typeof raw.method !== 'string') {
      return {
        code: -32_600,
        ok: false,
        reason: 'JSON-RPC method must be a string.',
      };
    }

    const method = raw.method as McpUiRpcMethod;
    const isReqMethod = REQUEST_ONLY_METHODS.has(method);
    const isNotifMethod = NOTIFICATION_ONLY_METHODS.has(method);
    if (!isReqMethod && !isNotifMethod) {
      return {
        code: -32_601,
        ok: false,
        reason: `Unknown MCP Apps method: ${raw.method}`,
      };
    }

    if (isReqMethod && !hasId) {
      return {
        code: -32_600,
        ok: false,
        reason: `Request method ${method} requires an id.`,
      };
    }
    if (isNotifMethod && hasId) {
      return {
        code: -32_600,
        ok: false,
        reason: `Notification method ${method} must not include an id.`,
      };
    }

    let id: number | string | undefined;
    if (hasId) {
      if (
        (typeof raw.id !== 'string' || raw.id.length === 0) &&
        (typeof raw.id !== 'number' || !Number.isFinite(raw.id))
      ) {
        return {
          code: -32_600,
          ok: false,
          reason: 'JSON-RPC id must be a non-empty string or finite number.',
        };
      }
      const { id: rawId } = raw;
      id = rawId;
    }

    const rawParams = raw.params === undefined ? {} : raw.params;
    if (!isPlainRecord(rawParams)) {
      return {
        code: -32_602,
        ok: false,
        reason: 'JSON-RPC params must be a plain object.',
      };
    }

    const paramCheck = validateMethodParams(method, rawParams);
    if (!paramCheck.ok) {
      return { code: -32_602, ok: false, reason: paramCheck.reason };
    }

    return {
      message: {
        ...(id !== undefined ? { id } : {}),
        kind: isReqMethod ? 'request' : 'notification',
        method,
        params: paramCheck.normalizedParams,
      },
      ok: true,
    };
  }

  // Response message
  if (!hasId || (hasResult && hasError) || (!hasResult && !hasError)) {
    return {
      code: -32_600,
      ok: false,
      reason:
        'JSON-RPC response must include id and exactly one of result or error.',
    };
  }
  if (
    (typeof raw.id !== 'string' || raw.id.length === 0) &&
    (typeof raw.id !== 'number' || !Number.isFinite(raw.id))
  ) {
    return {
      code: -32_600,
      ok: false,
      reason:
        'JSON-RPC response id must be a non-empty string or finite number.',
    };
  }

  if (hasError) {
    if (
      !isPlainRecord(raw.error) ||
      typeof raw.error.code !== 'number' ||
      !Number.isInteger(raw.error.code) ||
      typeof raw.error.message !== 'string'
    ) {
      return {
        code: -32_600,
        ok: false,
        reason: 'JSON-RPC error requires integer code and string message.',
      };
    }

    return {
      message: {
        error: {
          code: raw.error.code,
          ...(raw.error.data !== undefined ? { data: raw.error.data } : {}),
          message: raw.error.message,
        },
        id: raw.id,
        kind: 'response',
      },
      ok: true,
    };
  }

  if (!isPlainRecord(raw.result)) {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC result must be a plain object.',
    };
  }

  return {
    message: {
      id: raw.id,
      kind: 'response',
      result: raw.result,
    },
    ok: true,
  };
}

/**
 * Maps an untrusted MCP App widget action to a host-namespaced PromptEditor
 * mention reference (`mcp-app:<serverId>/<slug>`), preventing a widget from
 * forging refs pointing at privileged workspace context sources.
 */
export function buildMcpAppChipRef(
  input: Readonly<{
    label: string;
    serverId: string;
    slug: string;
  }>
): Readonly<{ label: string; ref: string }> {
  const safeServer = input.serverId
    .toLowerCase()
    .replace(/[^a-z0-9._-]/gu, '-')
    .slice(0, 48);
  const safeSlug = input.slug
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/gu, '-')
    .replace(/\.{2,}/gu, '-')
    .slice(0, 64);
  const safeLabel = stripUnsafeLabelChars(input.label).trim().slice(0, 80);

  return {
    label: safeLabel || 'Widget action',
    ref: `mcp-app:${safeServer || 'local'}/${safeSlug || 'action'}`,
  };
}

/**
 * Deterministic UTF-16 key-sorted JSON serializer matching
 * `business/src/registry/security-kernel/canonical.ts`.
 */
export function canonicalizeMcpAppsJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeMcpAppsJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];

  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalizeMcpAppsJson(entry)}`);
  }

  return `{${parts.join(',')}}`;
}

/** Normalizes an artifact sandbox tab contract with safe defaults and stripped untrusted fields. */
export function createArtifactSandboxTab(
  input: ArtifactSandboxTabContract
): ArtifactSandboxTabContract {
  return {
    ...(input.csp ? { csp: input.csp } : {}),
    html: input.html,
    id: input.id,
    kind: input.kind,
    ...(input.previousHtml !== undefined
      ? { previousHtml: input.previousHtml }
      : {}),
    ...(input.resourceUri ? { resourceUri: input.resourceUri } : {}),
    ...(input.sandboxProxyUrl
      ? { sandboxProxyUrl: input.sandboxProxyUrl }
      : {}),
    title: input.title,
  };
}
