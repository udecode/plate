import { isRecord } from '../../internal/engine-kit';
import { isPrototypeKey } from '../canonical-json';
import { defined } from '../shared';
import { automationSha256HexSync, MAX_JSON_DEPTH } from './validation';

/** One argument that differs from the last approved call. */
export type ToolArgumentDiffEntry = Readonly<{
  after?: string;
  before?: string;
  change: 'added' | 'changed' | 'removed';
  path: string;
}>;

const SECRET_KEY_RE =
  /apikey|auth|bearer|cookie|credential|passw(?:or)?d|privatekey|secret|token/;

const SECRET_VALUES = [
  [
    'github-token',
    /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  ],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['openai-or-api-key', /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private-key-pem', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['bearer-or-basic-header', /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
] as const;

type SecretFinding = Readonly<{
  kind: (typeof SECRET_VALUES)[number][0] | 'secret-key-name';
  path: string;
}>;

const isSecretKey = (key: string): boolean =>
  SECRET_KEY_RE.test(key.toLowerCase().replace(/[-_\s]/g, ''));

const secretKindOf = (text: string) =>
  SECRET_VALUES.find(([, pattern]) => pattern.test(text))?.[0];

/** Finds credentials in the arguments of a call before a person sees it. */
export function detectSecretsInToolArguments(args: unknown): Readonly<{
  findings: readonly SecretFinding[];
  hasSecrets: boolean;
}> {
  const findings: SecretFinding[] = [];
  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > MAX_JSON_DEPTH) return;
    if (typeof node === 'string') {
      const kind = secretKindOf(node);
      if (kind) findings.push({ kind, path: path || '$' });
    } else if (Array.isArray(node)) {
      node.forEach((item, index) => {
        walk(item, `${path}[${index}]`, depth + 1);
      });
    } else if (isRecord(node)) {
      for (const [key, value] of Object.entries(node)) {
        const at = path ? `${path}.${key}` : key;
        const isEmpty = value === null || value === undefined || value === '';
        const isEmptyList = Array.isArray(value) && value.length === 0;
        if (isSecretKey(key) && !isEmpty && !isEmptyList) {
          findings.push({ kind: 'secret-key-name', path: at });
        } else {
          walk(value, at, depth + 1);
        }
      }
    }
  };
  walk(args, '', 0);

  return { findings, hasSecrets: findings.length > 0 };
}

/** The length and a short digest let a person tell two hidden values apart. */
const redact = (text: string): string =>
  `[REDACTED len=${text.length} sha256=${automationSha256HexSync(text).slice(0, 8)}]`;

function scrub(node: unknown, depth: number): unknown {
  if (depth > MAX_JSON_DEPTH) return '[TRUNCATED]';
  if (typeof node === 'string') return secretKindOf(node) ? redact(node) : node;
  if (Array.isArray(node)) return node.map((item) => scrub(item, depth + 1));
  if (!isRecord(node)) {
    return ['bigint', 'function', 'symbol'].includes(typeof node)
      ? '[UNSUPPORTED]'
      : node;
  }

  return Object.fromEntries(
    Object.keys(node)
      .filter((key) => !isPrototypeKey(key))
      .sort()
      .map((key) => {
        const value = node[key];
        if (!isSecretKey(key) || value === null || value === undefined) {
          return [key, scrub(value, depth + 1)];
        }
        const text = typeof value === 'string' ? value : JSON.stringify(value);

        return [key, redact(text ?? '')];
      })
  );
}

/** Hides credentials in the arguments of a call that a person has to approve. */
export const scrubSensitiveToolArguments = (
  args: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> =>
  scrub(args, 0) as Readonly<Record<string, unknown>>;

const flatten = (
  fields: Readonly<Record<string, unknown>>,
  prefix = ''
): Array<readonly [path: string, text: string]> =>
  Object.keys(fields)
    .sort()
    .flatMap((key) => {
      const value = fields[key];
      const path = prefix + key;
      if (isRecord(value)) {
        return flatten(value, `${path}.`);
      }

      return [
        [path, typeof value === 'string' ? value : JSON.stringify(value)],
      ];
    });

/** Lists what changed since the last approved arguments, with credentials hidden. */
export function computeToolArgumentDiff(
  baselineArgs: Readonly<Record<string, unknown>> | null | undefined,
  proposedArgs: Readonly<Record<string, unknown>>
): readonly ToolArgumentDiffEntry[] {
  const before = new Map(
    baselineArgs ? flatten(scrubSensitiveToolArguments(baselineArgs)) : []
  );
  const after = new Map(flatten(scrubSensitiveToolArguments(proposedArgs)));

  return [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .filter(
      (path) =>
        before.has(path) !== after.has(path) ||
        before.get(path) !== after.get(path)
    )
    .map((path) =>
      defined({
        after: after.get(path),
        before: before.get(path),
        change: before.has(path)
          ? after.has(path)
            ? 'changed'
            : 'removed'
          : 'added',
        path,
      })
    );
}
