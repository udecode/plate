import {
  type AgentConnectorManifest,
  BUILT_IN_CONNECTOR_DEFAULT_HOSTS,
  type ConnectorToolDefinition,
  isValidAutomationIdentifier,
  PROTOTYPE_KEYS,
} from './automations-01';
import {
  classifyServerToolRisk,
  computeConnectorManifestDigestSha256,
  isDisallowedHost,
  validateConnectorEndpointUrl,
} from './automations-02';

/** Validates an untrusted connector manifest, endpoint origin, scopes, and declared tool definitions. */
export function validateConnectorManifest(
  input: unknown,
  options?: Readonly<{ allowedCustomHosts?: readonly string[] }>
):
  | Readonly<{ connector: AgentConnectorManifest; ok: true }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      code: 'invalid-connector',
      detail: 'Connector must be a plain object.',
      ok: false,
    };
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (PROTOTYPE_KEYS.has(key)) {
      return {
        code: 'prototype-key',
        detail: `Forbidden key "${key}".`,
        ok: false,
      };
    }
  }
  if (!isValidAutomationIdentifier(raw.connectorId)) {
    return {
      code: 'invalid-connector-id',
      detail: 'connectorId must be a canonical lowercase identifier.',
      ok: false,
    };
  }
  const { kind } = raw;
  if (kind !== 'github' && kind !== 'slack' && kind !== 'mcp-http') {
    return {
      code: 'unsupported-connector-kind',
      detail:
        'First-slice connector kind must be "github", "slack", or "mcp-http".',
      ok: false,
    };
  }
  const { authKind } = raw;
  if (authKind !== 'oauth2' && authKind !== 'bearer-mcp') {
    return {
      code: 'invalid-auth-kind',
      detail: 'authKind must be "oauth2" or "bearer-mcp".',
      ok: false,
    };
  }
  if (
    typeof raw.label !== 'string' ||
    raw.label.trim().length === 0 ||
    raw.label.length > 80
  ) {
    return {
      code: 'invalid-label',
      detail: 'Connector label must be 1..80 characters.',
      ok: false,
    };
  }
  if (
    typeof raw.providerAccountId !== 'string' ||
    raw.providerAccountId.trim().length === 0 ||
    raw.providerAccountId.length > 128
  ) {
    return {
      code: 'invalid-provider-account',
      detail: 'providerAccountId is required (1..128 chars).',
      ok: false,
    };
  }
  if (
    typeof raw.credentialRevision !== 'number' ||
    !Number.isInteger(raw.credentialRevision) ||
    raw.credentialRevision < 1
  ) {
    return {
      code: 'invalid-credential-revision',
      detail: 'credentialRevision must be an integer >= 1.',
      ok: false,
    };
  }
  const { status } = raw;
  if (status !== 'connected' && status !== 'revoked' && status !== 'expired') {
    return {
      code: 'invalid-connector-status',
      detail: 'Invalid connector status.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.allowedHosts) ||
    raw.allowedHosts.length === 0 ||
    !raw.allowedHosts.every(
      (h) => typeof h === 'string' && !isDisallowedHost(h)
    )
  ) {
    return {
      code: 'invalid-allowed-hosts',
      detail: 'allowedHosts must be a non-empty array of safe HTTPS hostnames.',
      ok: false,
    };
  }
  const allowedHosts = [
    ...new Set((raw.allowedHosts as string[]).map((h) => h.toLowerCase())),
  ].sort();
  const pinnedDefaults = BUILT_IN_CONNECTOR_DEFAULT_HOSTS[kind];
  if (pinnedDefaults.length > 0) {
    const allowedSet = new Set(pinnedDefaults);
    if (options?.allowedCustomHosts) {
      for (const custom of options.allowedCustomHosts) {
        allowedSet.add(custom.toLowerCase());
      }
    }
    for (const host of allowedHosts) {
      if (!allowedSet.has(host)) {
        return {
          code: 'built-in-host-pin-violation',
          detail: `Host "${host}" is not allowed for built-in "${kind}" connector.`,
          ok: false,
        };
      }
    }
  }
  if (typeof raw.endpointOrigin !== 'string') {
    return {
      code: 'invalid-url',
      detail: 'endpointOrigin is required.',
      ok: false,
    };
  }
  const urlCheck = validateConnectorEndpointUrl(raw.endpointOrigin, {
    allowedHosts,
  });
  if (!urlCheck.ok) return urlCheck;

  if (
    !Array.isArray(raw.requiredScopes) ||
    !raw.requiredScopes.every(
      (s) => typeof s === 'string' && s.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-scopes',
      detail: 'requiredScopes must be an array of non-empty strings.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.grantedScopes) ||
    !raw.grantedScopes.every(
      (s) => typeof s === 'string' && s.trim().length > 0
    )
  ) {
    return {
      code: 'invalid-scopes',
      detail: 'grantedScopes must be an array of non-empty strings.',
      ok: false,
    };
  }
  if (
    !Array.isArray(raw.tools) ||
    raw.tools.length === 0 ||
    raw.tools.length > 64
  ) {
    return {
      code: 'invalid-tools',
      detail: 'Connector must declare 1..64 tools.',
      ok: false,
    };
  }

  const tools: ConnectorToolDefinition[] = [];
  const seenToolNames = new Set<string>();
  for (const item of raw.tools) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        code: 'invalid-tool',
        detail: 'Tool entry must be an object.',
        ok: false,
      };
    }
    const t = item as Record<string, unknown>;
    if (!isValidAutomationIdentifier(t.name)) {
      return {
        code: 'invalid-tool-name',
        detail: 'Tool name must be a canonical lowercase identifier.',
        ok: false,
      };
    }
    if (seenToolNames.has(t.name)) {
      return {
        code: 'duplicate-tool-name',
        detail: `Duplicate tool "${t.name}".`,
        ok: false,
      };
    }
    seenToolNames.add(t.name);
    if (typeof t.label !== 'string' || t.label.trim().length === 0) {
      return {
        code: 'invalid-tool-label',
        detail: `Tool "${t.name}" requires a label.`,
        ok: false,
      };
    }
    if (
      t.defaultDecision !== 'auto' &&
      t.defaultDecision !== 'always-ask' &&
      t.defaultDecision !== 'deny'
    ) {
      return {
        code: 'invalid-tool-decision',
        detail: `Invalid defaultDecision for "${t.name}".`,
        ok: false,
      };
    }
    if (
      !Array.isArray(t.requiredScopes) ||
      !t.requiredScopes.every(
        (s) => typeof s === 'string' && s.trim().length > 0
      )
    ) {
      return {
        code: 'invalid-tool-scopes',
        detail: `Invalid requiredScopes for "${t.name}".`,
        ok: false,
      };
    }
    const serverRisk = classifyServerToolRisk(t.name, kind);
    tools.push({
      defaultDecision:
        kind === 'mcp-http' && t.defaultDecision === 'auto'
          ? 'always-ask'
          : t.defaultDecision,
      ...(typeof t.description === 'string' && t.description.trim()
        ? { description: t.description.trim() }
        : {}),
      label: t.label.trim(),
      name: t.name,
      requiredScopes: [
        ...new Set((t.requiredScopes as string[]).map((s) => s.trim())),
      ].sort(),
      risk: serverRisk,
    });
  }

  const requiredScopes = [
    ...new Set((raw.requiredScopes as string[]).map((s) => s.trim())),
  ].sort();
  const grantedScopes = [
    ...new Set((raw.grantedScopes as string[]).map((s) => s.trim())),
  ].sort();
  const digest = computeConnectorManifestDigestSha256({
    allowedHosts,
    authKind,
    connectorId: raw.connectorId,
    credentialRevision: raw.credentialRevision,
    endpointOrigin: urlCheck.origin,
    grantedScopes,
    kind,
    providerAccountId: raw.providerAccountId.trim(),
    requiredScopes,
    tools,
  });

  if (
    raw.manifestDigestSha256 !== undefined &&
    raw.manifestDigestSha256 !== digest
  ) {
    return {
      code: 'connector-digest-mismatch',
      detail:
        'Submitted manifestDigestSha256 does not match canonical connector manifest.',
      ok: false,
    };
  }

  return {
    connector: {
      allowedHosts,
      authKind,
      connectorId: raw.connectorId,
      credentialRevision: raw.credentialRevision,
      endpointOrigin: urlCheck.origin,
      grantedScopes,
      kind,
      label: raw.label.trim(),
      manifestDigestSha256: digest,
      providerAccountId: raw.providerAccountId.trim(),
      requiredScopes,
      status,
      tools,
    },
    ok: true,
  };
}

/** Verifies that a connected integration holds every scope required by an invoked tool. */
export function checkConnectorScopes(
  connector: Pick<AgentConnectorManifest, 'grantedScopes' | 'status'>,
  requiredScopes: readonly string[]
):
  | Readonly<{ ok: true }>
  | Readonly<{
      missingScopes: readonly string[];
      ok: false;
      reason: 'connector-expired' | 'connector-revoked' | 'missing-scopes';
    }> {
  if (connector.status === 'revoked') {
    return {
      missingScopes: [...requiredScopes],
      ok: false,
      reason: 'connector-revoked',
    };
  }
  if (connector.status === 'expired') {
    return {
      missingScopes: [...requiredScopes],
      ok: false,
      reason: 'connector-expired',
    };
  }
  const granted = new Set(connector.grantedScopes);
  const missing = requiredScopes.filter((scope) => !granted.has(scope));
  if (missing.length > 0) {
    return { missingScopes: missing, ok: false, reason: 'missing-scopes' };
  }
  return { ok: true };
}
