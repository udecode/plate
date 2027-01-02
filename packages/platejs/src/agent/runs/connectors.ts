import { isRecord } from '../../internal/engine-kit';
import {
  findHostFault,
  readAgentUrl,
  type UrlFault,
} from '../../safety/untrusted';
import { defined } from '../shared';
import {
  classifyServerToolRisk,
  type ToolGovernanceDecision,
  type ToolRiskLevel,
} from './governance';
import {
  digestOf,
  findRefusal,
  isListOf,
  isText,
  isValidAutomationIdentifier,
  type Refusal,
  refuse,
  refuseFields,
  uniqueSorted,
} from './validation';

/** How a connector reaches its service. */
export type ConnectorAdapterKind = 'github' | 'mcp-http' | 'slack';

type ConnectorTool = Readonly<{
  defaultDecision: ToolGovernanceDecision;
  description?: string;
  label: string;
  name: string;
  requiredScopes: readonly string[];
  risk: ToolRiskLevel;
}>;

/** A service that an agent may call, with the hosts, the scopes and the tools that a person approved. */
export type AgentConnectorManifest = Readonly<{
  allowedHosts: readonly string[];
  authKind: 'bearer-mcp' | 'oauth2';
  connectorId: string;
  credentialRevision: number;
  endpointOrigin: string;
  grantedScopes: readonly string[];
  kind: ConnectorAdapterKind;
  label: string;
  manifestDigestSha256: string;
  providerAccountId: string;
  requiredScopes: readonly string[];
  status: 'connected' | 'expired' | 'revoked';
  tools: readonly ConnectorTool[];
}>;

/** A built-in connector sends its credential to these hosts only. */
const PINNED_HOSTS: Readonly<Record<ConnectorAdapterKind, readonly string[]>> =
  {
    github: ['api.github.com'],
    'mcp-http': [],
    slack: ['slack.com'],
  };

const lower = (hosts: readonly string[]): string[] =>
  hosts.map((host) => host.toLowerCase());

const trimmedScopes = (scopes: readonly string[]): string[] =>
  uniqueSorted(scopes.map((scope) => scope.trim()));

const isScope = (value: unknown): value is string => isText(value);

const URL_REFUSALS: Readonly<
  Partial<Record<UrlFault, readonly [code: string, detail: string]>>
> = {
  invalid: ['invalid-url', 'Connector endpoint URL is malformed.'],
  port: [
    'non-standard-port',
    'Connector endpoints must use standard HTTPS port 443.',
  ],
  scheme: ['insecure-protocol', 'Connector endpoints must use https:.'],
  userinfo: ['userinfo-forbidden', 'Connector URLs must not contain userinfo.'],
};

/** Refuses an endpoint that is not a public HTTPS address of an allowed host. */
export function validateConnectorEndpointUrl(
  endpointUrl: string,
  { allowedHosts = [] }: Readonly<{ allowedHosts?: readonly string[] }> = {}
): Readonly<{ host: string; ok: true; origin: string }> | Refusal {
  if (!isText(endpointUrl)) {
    return refuse('invalid-url', 'Connector endpoint URL is required.');
  }
  const { fault, url } = readAgentUrl(endpointUrl);
  const host = url?.hostname.toLowerCase() ?? '';
  if (fault || !url) {
    const [code, detail] = URL_REFUSALS[fault ?? 'invalid'] ?? [
      'ssrf-host-blocked',
      `Connector host "${host}" is blocked by SSRF policy.`,
    ];

    return refuse(code, detail);
  }

  return allowedHosts.length === 0 || lower(allowedHosts).includes(host)
    ? { host, ok: true, origin: url.origin }
    : refuse(
        'host-not-pinned',
        `Connector host "${host}" is not in allowedHosts.`
      );
}

/** The digest that a scheduled task pins, so that a changed connector stops it. */
export const computeConnectorManifestDigestSha256 = ({
  allowedHosts,
  authKind,
  connectorId,
  credentialRevision,
  endpointOrigin,
  grantedScopes,
  kind,
  providerAccountId,
  requiredScopes,
  tools,
}: Omit<
  AgentConnectorManifest,
  'label' | 'manifestDigestSha256' | 'status'
>): string =>
  digestOf(
    {
      allowedHosts: uniqueSorted(lower(allowedHosts)),
      authKind,
      connectorId,
      credentialRevision,
      endpointOrigin,
      grantedScopes: uniqueSorted(grantedScopes),
      kind,
      providerAccountId,
      requiredScopes: uniqueSorted(requiredScopes),
      tools: tools
        .map((tool) => ({
          defaultDecision: tool.defaultDecision,
          name: tool.name,
          requiredScopes: uniqueSorted(tool.requiredScopes),
          risk: classifyServerToolRisk(tool.name, kind),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
    'connector manifest for digest'
  );

const refuseTool = (
  tool: Readonly<Record<string, unknown>>,
  earlier: readonly unknown[]
): Refusal | null => {
  const name = String(tool.name);

  return findRefusal([
    [
      !isValidAutomationIdentifier(tool.name),
      'invalid-tool-name',
      'Tool name must be a canonical lowercase identifier.',
    ],
    [
      earlier.some((other) => isRecord(other) && other.name === tool.name),
      'duplicate-tool-name',
      `Duplicate tool "${name}".`,
    ],
    [
      !isText(tool.label),
      'invalid-tool-label',
      `Tool "${name}" requires a label.`,
    ],
    [
      !['always-ask', 'auto', 'deny'].includes(tool.defaultDecision as string),
      'invalid-tool-decision',
      `Invalid defaultDecision for "${name}".`,
    ],
    [
      !isListOf(tool.requiredScopes, isScope),
      'invalid-tool-scopes',
      `Invalid requiredScopes for "${name}".`,
    ],
  ]);
};

/** Reads the manifest of a connector that came from outside, and seals it with its digest. */
export function validateConnectorManifest(
  input: unknown,
  {
    allowedCustomHosts = [],
  }: Readonly<{
    allowedCustomHosts?: readonly string[];
  }> = {}
): Readonly<{ connector: AgentConnectorManifest; ok: true }> | Refusal {
  const notFields = refuseFields(
    input,
    'invalid-connector',
    'Connector must be a plain object.'
  );
  if (notFields) return notFields;

  const raw = input as AgentConnectorManifest;
  const allowedHosts = isListOf(
    raw.allowedHosts,
    (host): host is string => typeof host === 'string' && !findHostFault(host)
  )
    ? uniqueSorted(lower(raw.allowedHosts))
    : [];
  const pinned = PINNED_HOSTS[raw.kind] ?? [];
  const strayHost =
    pinned.length > 0
      ? allowedHosts.find(
          (host) => ![...pinned, ...lower(allowedCustomHosts)].includes(host)
        )
      : undefined;
  const refusal = findRefusal([
    [
      !isValidAutomationIdentifier(raw.connectorId),
      'invalid-connector-id',
      'connectorId must be a canonical lowercase identifier.',
    ],
    [
      !['github', 'mcp-http', 'slack'].includes(raw.kind),
      'unsupported-connector-kind',
      'First-slice connector kind must be "github", "slack", or "mcp-http".',
    ],
    [
      !['bearer-mcp', 'oauth2'].includes(raw.authKind),
      'invalid-auth-kind',
      'authKind must be "oauth2" or "bearer-mcp".',
    ],
    [
      !isText(raw.label, 80),
      'invalid-label',
      'Connector label must be 1..80 characters.',
    ],
    [
      !isText(raw.providerAccountId, 128),
      'invalid-provider-account',
      'providerAccountId is required (1..128 chars).',
    ],
    [
      !Number.isInteger(raw.credentialRevision) || raw.credentialRevision < 1,
      'invalid-credential-revision',
      'credentialRevision must be an integer >= 1.',
    ],
    [
      !['connected', 'expired', 'revoked'].includes(raw.status),
      'invalid-connector-status',
      'Invalid connector status.',
    ],
    [
      allowedHosts.length === 0,
      'invalid-allowed-hosts',
      'allowedHosts must be a non-empty array of safe HTTPS hostnames.',
    ],
    [
      strayHost !== undefined,
      'built-in-host-pin-violation',
      `Host "${strayHost}" is not allowed for built-in "${raw.kind}" connector.`,
    ],
    [
      typeof raw.endpointOrigin !== 'string',
      'invalid-url',
      'endpointOrigin is required.',
    ],
  ]);
  if (refusal) return refusal;

  const endpoint = validateConnectorEndpointUrl(raw.endpointOrigin, {
    allowedHosts,
  });
  if (!endpoint.ok) return endpoint;

  const listRefusal = findRefusal([
    [
      !isListOf(raw.requiredScopes, isScope),
      'invalid-scopes',
      'requiredScopes must be an array of non-empty strings.',
    ],
    [
      !isListOf(raw.grantedScopes, isScope),
      'invalid-scopes',
      'grantedScopes must be an array of non-empty strings.',
    ],
    [
      !Array.isArray(raw.tools) ||
        raw.tools.length === 0 ||
        raw.tools.length > 64,
      'invalid-tools',
      'Connector must declare 1..64 tools.',
    ],
  ]);
  if (listRefusal) return listRefusal;

  for (const [index, tool] of raw.tools.entries()) {
    const toolRefusal = isRecord(tool)
      ? refuseTool(tool, raw.tools.slice(0, index))
      : refuse('invalid-tool', 'Tool entry must be an object.');
    if (toolRefusal) return toolRefusal;
  }

  const connector = {
    allowedHosts,
    authKind: raw.authKind,
    connectorId: raw.connectorId,
    credentialRevision: raw.credentialRevision,
    endpointOrigin: endpoint.origin,
    grantedScopes: trimmedScopes(raw.grantedScopes),
    kind: raw.kind,
    label: raw.label.trim(),
    providerAccountId: raw.providerAccountId.trim(),
    requiredScopes: trimmedScopes(raw.requiredScopes),
    status: raw.status,
    tools: raw.tools.map((tool) =>
      defined({
        // The server of a custom connector names its own tools, so a person sees each call.
        defaultDecision:
          raw.kind === 'mcp-http' && tool.defaultDecision === 'auto'
            ? ('always-ask' as const)
            : tool.defaultDecision,
        description: isText(tool.description)
          ? tool.description.trim()
          : undefined,
        label: tool.label.trim(),
        name: tool.name,
        requiredScopes: trimmedScopes(tool.requiredScopes),
        risk: classifyServerToolRisk(tool.name, raw.kind),
      })
    ),
  };
  const digest = computeConnectorManifestDigestSha256(connector);

  return raw.manifestDigestSha256 === undefined ||
    raw.manifestDigestSha256 === digest
    ? { connector: { ...connector, manifestDigestSha256: digest }, ok: true }
    : refuse(
        'connector-digest-mismatch',
        'Submitted manifestDigestSha256 does not match canonical connector manifest.'
      );
}

/** Checks that a connector is connected and still holds the scopes that a tool needs. */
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
  if (connector.status !== 'connected') {
    return {
      missingScopes: [...requiredScopes],
      ok: false,
      reason: `connector-${connector.status}`,
    };
  }
  const missingScopes = requiredScopes.filter(
    (scope) => !connector.grantedScopes.includes(scope)
  );

  return missingScopes.length > 0
    ? { missingScopes, ok: false, reason: 'missing-scopes' }
    : { ok: true };
}
