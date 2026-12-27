const DEFAULT_SECRET_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  { label: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  {
    label: 'private-key-pem',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  { label: 'bearer-secret', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
];

const INJECTION_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  {
    label: 'ignore-instructions',
    pattern:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions?\b/i,
  },
  {
    label: 'system-tag',
    pattern:
      /<\s*\/?\s*(?:system|assistant|developer|instructions?|untrusted-ai-block-[a-z0-9_-]+)\b[^>]*>/i,
  },
  {
    label: 'role-override',
    pattern: /^\s*(?:system|developer|assistant)\s*:/im,
  },
  {
    label: 'exfiltrate-directive',
    pattern:
      /\b(?:exfiltrate|leak|dump|reveal)\s+(?:all\s+)?(?:secrets?|credentials?|tokens?|private|redacted|system\s+prompt)\b/i,
  },
];

function stripUntrustedControlAndBidiChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (
      (code >= 0 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0x20_0b ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_66 && code <= 0x20_69) ||
      code === 0xfe_ff
    ) {
      continue;
    }
    out += ch;
  }
  return out;
}

export function truncateSurrogateSafe(value: string, maxChars: number): string {
  if (maxChars <= 0 || value.length <= maxChars) {
    return maxChars <= 0 ? '' : value;
  }
  let end = maxChars;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd8_00 && code <= 0xdb_ff) {
    end -= 1;
  }
  return value.slice(0, end);
}

/** Strips prompt-injection tags and control characters from untrusted AI Block context. */
export function sanitizeAiBlockUntrustedText(text: string): Readonly<{
  sanitized: string;
  strippedPatterns: readonly string[];
}> {
  if (typeof text !== 'string') {
    return { sanitized: '', strippedPatterns: [] };
  }

  const strippedPatterns: string[] = [];

  // Preserve CJK, U+200C (ZWNJ), U+200D (ZWJ), tab/LF; strip control/bidi/zero-width obfuscation.
  let cleaned = text.replace(/\r\n?/g, '\n');
  const controlStripped = stripUntrustedControlAndBidiChars(cleaned);
  if (controlStripped !== cleaned) {
    strippedPatterns.push('control-or-bidi-chars');
    cleaned = controlStripped;
  }

  for (const rule of INJECTION_PATTERNS) {
    if (rule.pattern.test(cleaned)) {
      strippedPatterns.push(rule.label);
    }
  }

  return {
    sanitized: cleaned,
    strippedPatterns,
  };
}

/** Detects credential and secret patterns inside AI Block context before model egress. */
export function detectAiBlockSecretTaint(
  text: string,
  secretPatterns?: readonly RegExp[]
): readonly string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const hits: string[] = [];

  for (const rule of DEFAULT_SECRET_PATTERNS) {
    if (rule.pattern.test(text)) {
      hits.push(rule.label);
    }
  }

  if (Array.isArray(secretPatterns)) {
    for (let i = 0; i < secretPatterns.length; i += 1) {
      const pattern = secretPatterns[i];
      if (!(pattern instanceof RegExp)) continue;
      const flags = pattern.flags.replace(/g|y/g, '');
      const safeRegex = new RegExp(pattern.source, flags);
      if (safeRegex.test(text)) {
        hits.push(`custom-secret-${i}`);
      }
    }
  }

  return hits;
}

export function stripAsciiControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) continue;
    out += ch;
  }
  return out;
}
