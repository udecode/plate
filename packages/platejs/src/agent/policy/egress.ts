import {
  decodeUrlLayers,
  hasMalformedPercent,
  matchesHost,
  readAgentUrl,
} from '../../safety/untrusted';
import { sanitizeUntrustedContextText } from './context';

type EgressUrlDenialCode =
  | 'egress-host-not-allowlisted'
  | 'egress-invalid-url'
  | 'egress-private-host'
  | 'egress-scheme-not-https'
  | 'egress-secret-taint'
  | 'egress-userinfo-forbidden';

/** Whether an agent may call an address, with its clean form or the reason against it. */
export type EgressUrlDecision =
  | Readonly<{ code: EgressUrlDenialCode; detail: string; ok: false }>
  | Readonly<{ host: string; ok: true; url: string }>;

const SECRETS_IN_URL: readonly RegExp[] = [
  /\bsk-(?:live|proj|test)?-?[A-Za-z0-9_-]{16,}/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:xox[baprs])-[A-Za-z0-9-]{10,}/,
  /-----BEGIN\s+[A-Z ]+PRIVATE\s+KEY-----/i,
  /\b(?:api[_-]?key|access[_-]?token|secret|password|bearer|token)=[^&#\s]{8,}/i,
];

const deny = (code: EgressUrlDenialCode, detail: string) =>
  ({ code, detail, ok: false }) as const;

/** Decides whether an agent may call an address. After it read untrusted text, only a listed host is allowed. */
export function evaluateUntrustedEgressUrl(
  rawUrl: string,
  {
    allowedEgressHosts,
    hasUntrustedContext = true,
    secretPatterns = [],
  }: Readonly<{
    allowedEgressHosts?: readonly string[] | null;
    hasUntrustedContext?: boolean;
    secretPatterns?: readonly RegExp[];
  }>
): EgressUrlDecision {
  const raw = sanitizeUntrustedContextText(rawUrl, {
    mode: 'identifier',
  }).text.trim();
  const views = decodeUrlLayers(raw);

  if (!views) {
    return deny(
      'egress-invalid-url',
      'Outbound URL is percent-encoded too many times.'
    );
  }
  const holds = (patterns: readonly RegExp[]) =>
    patterns.some((pattern) => views.some((view) => view.search(pattern) >= 0));

  if (holds(SECRETS_IN_URL)) {
    return deny(
      'egress-secret-taint',
      'Outbound URL contains secret or credential material.'
    );
  }
  if (holds(secretPatterns)) {
    return deny(
      'egress-secret-taint',
      'Outbound URL matches a restricted secret pattern.'
    );
  }
  const { fault, url } = readAgentUrl(raw, { anyPort: true });

  if (!url || hasMalformedPercent(raw)) {
    return deny('egress-invalid-url', 'Outbound URL is malformed.');
  }
  if (fault === 'scheme') {
    return deny(
      'egress-scheme-not-https',
      'Only https: egress URLs are permitted.'
    );
  }
  if (fault === 'userinfo') {
    return deny(
      'egress-userinfo-forbidden',
      'URLs with embedded userinfo are forbidden.'
    );
  }
  if (fault) {
    return deny(
      'egress-private-host',
      'Private, loopback, and raw IP egress hosts are forbidden.'
    );
  }
  const host = url.hostname;
  const allowed = allowedEgressHosts ?? (hasUntrustedContext ? [] : null);

  return allowed && !allowed.some((pattern) => matchesHost(host, pattern))
    ? deny(
        'egress-host-not-allowlisted',
        `Egress host "${host}" is not allowlisted ${hasUntrustedContext ? 'for turns with untrusted context' : 'by Managed Policy'}.`
      )
    : { host, ok: true, url: url.toString() };
}
