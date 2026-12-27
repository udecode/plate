import {
  automationSha256HexSync,
  MAX_AUTOMATION_JSON_DEPTH,
  PROTOTYPE_KEYS,
} from './canonical-json';

/** Detected credential or secret token found inside proposed tool arguments before approval. */
export type ToolArgumentSecretFinding = Readonly<{
  kind:
    | 'aws-access-key'
    | 'bearer-or-basic-header'
    | 'github-token'
    | 'jwt'
    | 'openai-or-api-key'
    | 'private-key-pem'
    | 'secret-key-name'
    | 'slack-token';
  path: string;
}>;

/** Field-level change between baseline and proposed tool arguments shown on approval cards. */
export type ToolArgumentDiffEntry = Readonly<{
  after?: string;
  before?: string;
  change: 'added' | 'changed' | 'removed';
  path: string;
}>;

const SECRET_KEY_TOKENS = [
  'accesstoken',
  'apikey',
  'auth',
  'authorization',
  'bearer',
  'clientsecret',
  'cookie',
  'credential',
  'oauth',
  'passwd',
  'password',
  'privatekey',
  'refreshtoken',
  'secret',
  'token',
];

const SECRET_VALUE_PATTERNS: ReadonlyArray<
  Readonly<{
    kind: ToolArgumentSecretFinding['kind'];
    pattern: RegExp;
  }>
> = [
  {
    kind: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { kind: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  {
    kind: 'openai-or-api-key',
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'private-key-pem', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    kind: 'bearer-or-basic-header',
    pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i,
  },
  {
    kind: 'jwt',
    pattern:
      /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  },
];

function isSecretKeyName(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
  return SECRET_KEY_TOKENS.some((token) => normalized.includes(token));
}

function detectSecretValueKind(
  value: string
): ToolArgumentSecretFinding['kind'] | null {
  for (const entry of SECRET_VALUE_PATTERNS) {
    if (entry.pattern.test(value)) return entry.kind;
  }
  return null;
}

function formatRedactedToken(raw: string): string {
  const digest = automationSha256HexSync(raw).slice(0, 8);
  return `[REDACTED len=${raw.length} sha256=${digest}]`;
}

/** Scans proposed tool arguments for bearer tokens, API keys, and private key material. */
export function detectSecretsInToolArguments(args: unknown): Readonly<{
  findings: readonly ToolArgumentSecretFinding[];
  hasSecrets: boolean;
}> {
  const findings: ToolArgumentSecretFinding[] = [];
  const walk = (node: unknown, path: string, depth: number) => {
    if (
      depth > MAX_AUTOMATION_JSON_DEPTH ||
      node === null ||
      node === undefined
    ) {
      return;
    }
    if (typeof node === 'string') {
      const kind = detectSecretValueKind(node);
      if (kind) findings.push({ kind, path: path || '$' });
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = path ? `${path}.${k}` : k;
        if (
          isSecretKeyName(k) &&
          v !== null &&
          v !== undefined &&
          (typeof v === 'string'
            ? v.length > 0
            : Array.isArray(v)
              ? v.length > 0
              : true)
        ) {
          findings.push({ kind: 'secret-key-name', path: nextPath });
        } else {
          walk(v, nextPath, depth + 1);
        }
      }
    }
  };
  walk(args, '', 0);
  return { findings, hasSecrets: findings.length > 0 };
}

/** Redacts secret-bearing values in tool arguments before rendering human approval previews. */
export function scrubSensitiveToolArguments(
  args: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  const scrub = (node: unknown, depth: number): unknown => {
    if (depth > MAX_AUTOMATION_JSON_DEPTH) return '[TRUNCATED]';
    if (
      node === null ||
      node === undefined ||
      typeof node === 'boolean' ||
      typeof node === 'number'
    ) {
      return node;
    }
    if (typeof node === 'string') {
      const kind = detectSecretValueKind(node);
      return kind ? formatRedactedToken(node) : node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => scrub(item, depth + 1));
    }
    if (typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node).sort()) {
        if (PROTOTYPE_KEYS.has(key)) continue;
        const val = (node as Record<string, unknown>)[key];
        if (isSecretKeyName(key) && val !== null && val !== undefined) {
          const text = typeof val === 'string' ? val : JSON.stringify(val);
          out[key] = formatRedactedToken(text ?? '');
        } else {
          out[key] = scrub(val, depth + 1);
        }
      }
      return out;
    }
    return '[UNSUPPORTED]';
  };
  return scrub(args, 0) as Readonly<Record<string, unknown>>;
}

function flattenScrubbedArgs(
  value: Readonly<Record<string, unknown>>,
  prefix = '',
  depth = 0
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  if (depth > MAX_AUTOMATION_JSON_DEPTH) {
    out[prefix || '$'] = '[TRUNCATED]';
    return out;
  }
  for (const key of Object.keys(value).sort()) {
    const path = prefix ? `${prefix}.${key}` : key;
    const item = value[key];
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const nested = flattenScrubbedArgs(
        item as Readonly<Record<string, unknown>>,
        path,
        depth + 1
      );
      for (const [nk, nv] of Object.entries(nested)) {
        out[nk] = nv;
      }
    } else {
      out[path] = typeof item === 'string' ? item : JSON.stringify(item);
    }
  }
  return out;
}

/** Builds a secret-scrubbed field diff between baseline and proposed tool arguments. */
export function computeToolArgumentDiff(
  baselineArgs: Readonly<Record<string, unknown>> | null | undefined,
  proposedArgs: Readonly<Record<string, unknown>>
): readonly ToolArgumentDiffEntry[] {
  const beforeFlat = baselineArgs
    ? flattenScrubbedArgs(scrubSensitiveToolArguments(baselineArgs))
    : {};
  const afterFlat = flattenScrubbedArgs(
    scrubSensitiveToolArguments(proposedArgs)
  );
  const keys = [
    ...new Set([...Object.keys(beforeFlat), ...Object.keys(afterFlat)]),
  ].sort();
  const entries: ToolArgumentDiffEntry[] = [];
  for (const path of keys) {
    const hasBefore = Object.hasOwn(beforeFlat, path);
    const hasAfter = Object.hasOwn(afterFlat, path);
    if (!hasBefore && hasAfter) {
      entries.push({ after: afterFlat[path], change: 'added', path });
    } else if (hasBefore && !hasAfter) {
      entries.push({ before: beforeFlat[path], change: 'removed', path });
    } else if (beforeFlat[path] !== afterFlat[path]) {
      entries.push({
        after: afterFlat[path],
        before: beforeFlat[path],
        change: 'changed',
        path,
      });
    }
  }
  return entries;
}
