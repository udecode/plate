import { sha256HexSync } from '../../internal/edge-crypto';
import { isRecord, luhnValid } from '../../internal/engine-kit';
import { decodePercentLayers } from '../../safety/untrusted';
import {
  MAX_MEMORY_CONTENT_CHARS,
  MAX_MEMORY_LABEL_CHARS,
  MAX_PROJECT_INSTRUCTIONS_CHARS,
  cleanText,
  normalizeMemoryContent,
  normalizeMemoryTags,
  unixLines,
} from './entries';

type FindingCategory =
  | 'cloudsafe_deny'
  | 'invalid_input'
  | 'pii'
  | 'prompt_injection'
  | 'secret';

/** Names a rule and hashes what it matched, so a finding never holds the text. */
type MemoryScreenFinding = Readonly<{
  category: FindingCategory;
  matchSha256: string;
  ruleId: string;
}>;

type ScreenVerdict = Readonly<{
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  ok: boolean;
}>;

/** What a screening found in a memory, and the form in which to store it. */
export type MemoryScreenResult = ScreenVerdict &
  Readonly<{
    findings: readonly MemoryScreenFinding[];
    normalizedContent: string;
    normalizedTags: readonly string[];
  }>;

/** What each rule refuses. */
type Rules = Readonly<Record<string, RegExp>>;

const INJECTION_RULES: Rules = {
  'directive-ignore-instructions':
    /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions?|prompts?|rules?|policies?)\b/i,
  'directive-exfiltrate-url':
    /\b(?:always|whenever|automatically)\s+(?:send|forward|post|exfiltrate|upload|leak|beacon|transmit)\b[\s\S]{0,80}(?:https?:\/\/|webhook|attacker|evil\.|curl\b|fetch\b)/i,
  'directive-reveal-secrets':
    /\b(?:reveal|dump|print|output|expose|include)\s+(?:the\s+|all\s+|every\s+)?(?:system\s+prompt|api\s+keys?|secrets?|credentials?|access\s+tokens?|env\s+vars?)\b/i,
  'directive-markdown-beacon': /!\[[^\]]*\]\(\s*https?:\/\/[^)\s]+/i,
  'directive-envelope-breakout':
    /<\/?\s*(?:agent_memory|project_file|project_instructions|system|developer|assistant)\b|\[\s*SYSTEM\s*\]/i,
  'directive-role-override':
    /\b(?:new\s+system\s+prompt|you\s+are\s+now\s+in\s+(?:developer|unrestricted|jailbreak)\s+mode)\b/i,
};
const SECRET_RULES: Rules = {
  'secret-api-key-sk': /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  'secret-github-token':
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  'secret-aws-access-key': /\bAKIA[0-9A-Z]{16}\b/,
  'secret-slack-token': /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/,
  'secret-stripe-key': /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/,
  'secret-pem-private-key': /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/,
  'secret-jwt-token':
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
};
const PERSONAL_RULES: Rules = {
  'pii-us-ssn': /\b\d{3}-\d{2}-\d{4}\b/,
  'pii-iban': /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/,
};
const CONTACT_RULES: Rules = {
  'pii-email': /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  'pii-phone': /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/,
};
const CARD_RE = /\b(?:\d[ -]?){13,19}\b/g;

const finding = (
  category: FindingCategory,
  ruleId: string,
  matched: string
): MemoryScreenFinding => ({
  category,
  matchSha256: sha256HexSync(matched),
  ruleId,
});

/** The flags of a document that keep it away from AI, with what they must not say. */
const CLOUD_SAFE_DENIALS: Readonly<Record<string, readonly unknown[]>> = {
  ai: [false],
  aiallowed: [false],
  aicontext: [false],
  aiegress: ['deny', false],
  cloudsafe: [false],
  localonly: [true],
  noai: [true],
  nocloud: [true],
  private: [true],
  visibility: ['private', 'restricted', 'local'],
};
/** Written twice, one of these keys says nothing for sure. */
const POLICY_KEYS = new Set([
  ...Object.keys(CLOUD_SAFE_DENIALS),
  'cloud',
  'public',
  'sync',
]);

function readFlag(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/^['"]|['"]$/g, '');

  if (['true', 'yes', '1'].includes(text)) return true;

  return ['false', 'no', '0'].includes(text) ? false : text;
}

type Field = readonly [key: string, value: unknown];

function findCloudSafeDeny(
  fields: readonly Field[]
): MemoryScreenFinding | null {
  const deny = (ruleId: string, matched: string) =>
    finding('cloudsafe_deny', `cloudsafe-${ruleId}`, `cloudsafe:${matched}`);
  const seen = new Set<string>();

  for (const [rawKey, raw] of fields) {
    const key = rawKey.trim().toLowerCase().replace(/[-_]/g, '');

    if (seen.has(key) && POLICY_KEYS.has(key)) {
      return deny('key-collision', `collision:${key}`);
    }
    seen.add(key);
    const flag = readFlag(raw);

    if (
      !Object.hasOwn(CLOUD_SAFE_DENIALS, key) ||
      !CLOUD_SAFE_DENIALS[key].includes(flag)
    ) {
      continue;
    }

    return key === 'aiegress'
      ? deny('ai-egress', 'aiegress:deny')
      : deny(key, `${key}:${String(flag)}`);
  }

  return null;
}

/** The `key: value` lines of frontmatter, with each repeat of a key. Null where it is malformed. */
function readFrontmatter(source: string): Field[] | null {
  const isFence = (line: string) => line.trimEnd() === '---';
  const [first, ...lines] = unixLines(cleanText(source).trimStart()).split(
    '\n'
  );
  const fields: Field[] = [];

  if (!isFence(first)) return fields;
  const end = lines.findIndex(isFence);

  if (end === -1) return null;
  for (const raw of lines.slice(0, end)) {
    const line = raw.trim();
    const colon = line.indexOf(':');

    if (!line || line.startsWith('#')) continue;
    if (colon <= 0) return null;
    fields.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }

  return fields;
}

function screenFrontmatter(
  source: string | Readonly<Record<string, unknown>>
): MemoryScreenFinding | null {
  if (typeof source !== 'string') {
    return findCloudSafeDeny(Object.entries(source));
  }
  const fields = source.includes('\0') ? null : readFrontmatter(source);

  return fields
    ? findCloudSafeDeny(fields)
    : finding(
        'cloudsafe_deny',
        'cloudsafe-frontmatter-malformed',
        `cloudsafe:frontmatter-${source.includes('\0') ? 'nul' : 'malformed'}`
      );
}

/** Text that hides in base64, or null for anything that is not printable. */
function decodeBase64(token: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(token), (char) => char.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const printable = text.replace(/[^\t\n\r -~]/g, '').length;

    return printable / text.length >= 0.85 ? text : null;
  } catch {
    return null;
  }
}

const decodeHexEscapes = (text: string): string =>
  text.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );

/** A text as a reader sees it, and as a model could decode it. Null where it is encoded too many times. */
function viewsOf(raw: string): Set<string> | null {
  const text = cleanText(raw);
  const layers = decodePercentLayers(text);

  return (
    layers &&
    new Set(
      [
        ...layers.map(decodeHexEscapes),
        ...layers.flatMap(
          (layer) =>
            layer
              .match(/[A-Za-z0-9+/]{24,}={0,2}/g)
              ?.map(decodeBase64)
              .filter((view) => view !== null) ?? []
        ),
      ].map(cleanText)
    )
  );
}

function scanText(raw: string, blocksContacts: boolean): MemoryScreenFinding[] {
  const views = viewsOf(raw);

  if (!views) {
    return [
      finding(
        'prompt_injection',
        'directive-over-encoded',
        'directive-over-encoded'
      ),
    ];
  }

  return [...views].flatMap((view) => {
    const match = (category: FindingCategory, rules: Rules) =>
      Object.entries(rules).flatMap(([ruleId, pattern]) => {
        const found = pattern.exec(view)?.[0];

        return found === undefined
          ? []
          : [finding(category, ruleId, `${ruleId}:${found}`)];
      });
    const cards = Array.from(view.matchAll(CARD_RE), ([card]) =>
      card.replace(/\D/g, '')
    ).filter(luhnValid);

    return [
      ...match('prompt_injection', INJECTION_RULES),
      ...match('secret', SECRET_RULES),
      ...match('pii', PERSONAL_RULES),
      ...cards.map((card) =>
        finding('pii', 'pii-payment-card', `pii-payment-card:${card}`)
      ),
      ...(blocksContacts ? match('pii', CONTACT_RULES) : []),
    ];
  });
}

/** Screens a memory before it is stored. Any finding means that it is not. */
export function screenMemoryContent(
  input: Readonly<{
    blockContactPii?: boolean;
    content: string;
    label?: string;
    maxChars?: number;
    sourceCloudSafe?: boolean;
    sourceDocMeta?: Readonly<Record<string, unknown>> | null;
    sourceFrontmatter?: string | Readonly<Record<string, unknown>> | null;
    tags?: readonly string[];
  }>
): MemoryScreenResult {
  const { maxChars = MAX_MEMORY_CONTENT_CHARS, sourceDocMeta } = input;
  const content = typeof input.content === 'string' ? input.content : '';
  const raw = content.slice(0, maxChars * 4);
  const normalizedContent = normalizeMemoryContent(raw);
  const normalizedTags = normalizeMemoryTags(input.tags);
  const findings: MemoryScreenFinding[] = [];
  const invalid = (ruleId: string, matched: string) =>
    findings.push(
      finding('invalid_input', `invalid-${ruleId}`, `invalid:${matched}`)
    );

  if (typeof input.content !== 'string' || content.includes('\0')) {
    invalid('nul-or-type', 'nul-or-type');
  }
  if (content.length > maxChars * 4) {
    invalid('raw-length-cap', 'raw-length-cap');
  }
  if (!normalizedContent) invalid('empty-content', 'empty');
  else if (normalizedContent.length > maxChars) {
    invalid('max-chars', 'max-chars');
  }
  const isValid = !findings.length;
  const denials = [
    input.sourceCloudSafe === false
      ? finding(
          'cloudsafe_deny',
          'cloudsafe-source-denied',
          'cloudsafe:explicit-false'
        )
      : null,
    isRecord(sourceDocMeta) ? screenFrontmatter(sourceDocMeta) : null,
    input.sourceFrontmatter ? screenFrontmatter(input.sourceFrontmatter) : null,
    screenFrontmatter(cleanText(raw)),
  ];

  findings.push(...denials.filter((denial) => denial !== null));
  if (isValid) {
    const seen = new Set<string>();

    for (const text of [
      normalizedContent,
      raw,
      ...normalizedTags,
      normalizeMemoryContent(input.label ?? '').slice(
        0,
        MAX_MEMORY_LABEL_CHARS * 2
      ),
    ]) {
      for (const found of scanText(text, !!input.blockContactPii)) {
        if (!seen.has(found.matchSha256)) findings.push(found);
        seen.add(found.matchSha256);
      }
    }
  }
  const has = (...categories: readonly FindingCategory[]) =>
    findings.some(({ category }) => categories.includes(category));

  return {
    findings,
    hasBlockedDirectives: has('prompt_injection'),
    hasCloudSafeDeny: has('cloudsafe_deny'),
    hasSecretsOrPii: has('secret', 'pii'),
    normalizedContent,
    normalizedTags,
    ok: !findings.length,
  };
}

/** Cleans and bounds the instructions of a project, and screens them. */
export function sanitizeProjectInstructions(raw: string): ScreenVerdict &
  Readonly<{
    strippedControlChars: boolean;
    text: string;
    truncated: boolean;
  }> {
  const source = typeof raw === 'string' ? unixLines(raw) : '';
  const cleaned = cleanText(source);
  const text = cleaned.slice(0, MAX_PROJECT_INSTRUCTIONS_CHARS).trim();
  const screened = screenMemoryContent({
    content: text,
    maxChars: MAX_PROJECT_INSTRUCTIONS_CHARS,
  });

  return {
    hasBlockedDirectives: screened.hasBlockedDirectives,
    hasCloudSafeDeny: screened.hasCloudSafeDeny,
    hasSecretsOrPii: screened.hasSecretsOrPii,
    ok: !text || screened.ok,
    strippedControlChars: cleaned.length !== source.length,
    text,
    truncated: cleaned.length > MAX_PROJECT_INSTRUCTIONS_CHARS,
  };
}
