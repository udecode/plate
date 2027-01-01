import { sha256HexSync } from '../../internal/edge-crypto';
import { inspectFrontmatterVisibility } from './frontmatter';
import { githubSlug } from './link-extract';
import { countLinesBefore, decodePercent, findFencedLines } from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  GitDialect,
  GitSourceDocument,
  MarkdownSectionSlice,
  ParseGitSourceOptions,
  SecretFinding,
  SecretFindingEncoding,
  SecretFindingLocation,
  SecretScanOptions,
  SecretScanResult,
  SourceRedactionPolicy,
  SourceRedactionViolation,
} from './types';

const SECRET_RULES: ReadonlyArray<readonly [SecretFinding['ruleId'], RegExp]> =
  [
    ['github-pat', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g],
    ['github-pat', /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g],
    ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
    ['stripe-live', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,128}\b/g],
    ['openai-anthropic', /\bsk-(?:proj|ant)-[A-Za-z0-9_-]{20,200}\b/g],
    [
      'slack-token',
      /\bxox[baprs]-[0-9]{8,16}-[0-9]{8,16}-[A-Za-z0-9]{16,64}\b/g,
    ],
    ['private-key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g],
    [
      'jwt-bearer',
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g,
    ],
  ];
const SECRET_ASSIGNMENT =
  /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9_-]*?(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token))["']?[ \t]*[:=][ \t]*["']?([A-Za-z0-9/+_=.-]{20,160})["']?/gi;
const HASH_OR_UUID =
  /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const PLACEHOLDERS: readonly RegExp[] = [
  /^\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}$/,
  /^\{\{[^}]+\}\}$/,
  /^(?:EXAMPLE|YOUR|DUMMY|FAKE|PLACEHOLDER|REDACTED|TEST)_[A-Z0-9_-]*$/i,
  /^<REDACTED>$/i,
];
/** Unlike `test`, this ignores where a global pattern of a caller stopped. */
const matchesAny = (text: string, patterns: readonly RegExp[]): boolean =>
  patterns.some((pattern) => text.search(pattern) >= 0);

/** How many bits each character holds (Shannon entropy). Random text has 4 or more. */
function measureEntropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    entropy -= (count / text.length) * Math.log2(count / text.length);
  }
  return entropy;
}

function* findSecrets(
  text: string
): Generator<readonly [SecretFinding['ruleId'], string]> {
  for (const [ruleId, pattern] of SECRET_RULES) {
    for (const [secret] of text.matchAll(pattern)) yield [ruleId, secret];
  }
  for (const [, value] of text.matchAll(SECRET_ASSIGNMENT)) {
    const isKnown =
      HASH_OR_UUID.test(value) || /^(?:http|sha(?:256|384|512)-)/.test(value);
    if (!isKnown && measureEntropy(value) >= 4) {
      yield ['generic-high-entropy-secret', value];
    }
  }
}

/** Plain text, which can start with a byte order mark. Every character stands for one byte. */
const READABLE = /^(?:\u00EF\u00BB\u00BF)?([\t\n\r -~]+)$/;
const BASE64_TOKEN =
  /(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{20,4096})={0,2}(?=$|[^A-Za-z0-9+/_=-])/g;
/** Finds the text behind percent codes, Base64 (also the kind for URLs, or without its padding) and hex. */
function* decodeSpans(
  text: string
): Generator<readonly [SecretFindingEncoding, string]> {
  const plain = text.replaceAll(/(?:%[0-9a-f]{2})+/gi, decodePercent);
  if (plain !== text) yield ['percent', plain];
  for (const [, token] of text.matchAll(BASE64_TOKEN)) {
    if (HASH_OR_UUID.test(token) || token.length % 4 === 1) continue;
    const bytes = atob(token.replaceAll('-', '+').replaceAll('_', '/'));
    const readable = READABLE.exec(bytes)?.[1];
    if (readable) yield ['base64', readable];
  }
  for (const [hex] of text.matchAll(/\b[0-9a-f]{32,256}\b/gi)) {
    const bytes = hex.replaceAll(/../g, (pair) =>
      String.fromCharCode(Number.parseInt(pair, 16))
    );
    const readable = hex.length % 2 === 0 && READABLE.exec(bytes)?.[1];
    if (readable) yield ['hex', readable];
  }
}

function locateLines(
  source: string,
  dialect: GitDialect
): ReadonlyMap<number, SecretFindingLocation> {
  const locations = new Map<number, SecretFindingLocation>();
  const { units } = parseGitSourceDocument(source, { dialect });
  for (const { editabilityReason, kind, raw, startLine } of units) {
    const lines = raw.split(/\r?\n/);
    const isMdx = kind === 'mdx-esm' || kind === 'mdx-jsx';
    const isFenced = findFencedLines(lines, true);
    const isIndented = editabilityReason === 'indented-code-block';
    const locate = (line: string, index: number): SecretFindingLocation => {
      if (kind === 'frontmatter') return 'frontmatter';
      if (kind === 'html-comment') return 'comment';
      if (!isMdx && (isIndented || isFenced[index])) return 'code';
      if (/<!--|\{\/\*/.test(line)) return 'comment';
      return isMdx ? 'mdx' : 'prose';
    };
    for (const [index, line] of lines.entries()) {
      locations.set(startLine + index, locate(line, index));
    }
  }
  return locations;
}

/**
 * Multi-pass deterministic secret scanner (raw, NFKC/zero-width normalized, plus bounded
 * base64/percent/hex decoded spans) returning only masked previews and SHA-256 digests.
 */
export function scanGitContentSecrets(
  content: string,
  options: SecretScanOptions = {}
): SecretScanResult {
  const { allowlistPatterns = [], dialect = 'mdx' } = options;
  const maxDepth = Math.min(options.maxDecodeDepth ?? 2, 2);
  /** How many decoded characters the whole scan can still read. */
  let budget = Math.min(options.maxDecodeBytes ?? 65_536, 262_144);
  const allowed = [...PLACEHOLDERS, ...allowlistPatterns];
  const locations = locateLines(content, dialect);
  const findings = new Map<string, SecretFinding>();

  const scan = (
    text: string,
    line: number,
    encoding: SecretFindingEncoding,
    depth: number
  ): void => {
    for (const [ruleId, secret] of findSecrets(text)) {
      if (matchesAny(secret, allowed)) continue;
      const digestSha256 = sha256HexSync(secret);
      const key = `${ruleId}:${line}:${digestSha256}`;
      const isShort = secret.length <= 8;
      if (findings.has(key)) continue;
      findings.set(key, {
        digestSha256,
        encoding,
        line,
        location: locations.get(line) ?? 'prose',
        maskedPreview: isShort
          ? '****'
          : `${secret.slice(0, 4)}...${secret.slice(-2)}`,
        ruleId,
      });
    }
    if (depth >= maxDepth || budget <= 0) return;
    for (const [nextEncoding, decoded] of decodeSpans(text)) {
      if (decoded.length > budget) continue;
      budget -= decoded.length;
      scan(decoded, line, nextEncoding, depth + 1);
    }
  };
  for (const [index, text] of content.split(/\r?\n/).entries()) {
    scan(text, index + 1, 'raw', 0);
    // Invisible and lookalike characters can split a secret.
    const normalized = text
      .normalize('NFKC')
      .replaceAll(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
    if (normalized !== text) scan(normalized, index + 1, 'normalized', 0);
  }
  return { findings: [...findings.values()], ok: findings.size === 0 };
}

/**
 * Extracts heading-scoped sections from a parsed `GitSourceDocument` for source-space redaction checks.
 */
export function extractMarkdownSections({
  units,
}: GitSourceDocument): readonly MarkdownSectionSlice[] {
  const usedSlugs = new Set<string>();
  return units.flatMap(({ headingLevel, headingText, startLine }, index) => {
    if (headingLevel === undefined || headingText === undefined) return [];
    const next = units.findIndex(
      (unit, at) => at > index && (unit.headingLevel ?? 7) <= headingLevel
    );
    const inside = units.slice(index, next === -1 ? undefined : next);
    return {
      endLine: inside.at(-1)?.endLine ?? startLine,
      headingLevel,
      headingText,
      raw: inside.map(({ raw }) => raw).join('\n\n'),
      slug: githubSlug(headingText, usedSlugs),
      startLine,
      unitIds: inside.map(({ id }) => id),
    };
  });
}

const RESTRICTED_HEADINGS: readonly RegExp[] = [
  /\[(?:RESTRICTED|INTERNAL|CONFIDENTIAL|PRIVATE)\]/i,
];
/** These are searched in the whole text, because a comment can go on for some lines. */
const INTERNAL_MARKERS: readonly RegExp[] = [
  /<!--[\s\S]*?\bplate:internal\b[\s\S]*?-->/gi,
  /<InternalOnly\b/g,
];

/**
 * Evaluates source-space redaction & public-visibility rules directly on `.md`/`.mdx` bytes.
 */
export function detectSourceRedactionViolations(
  source: string,
  policy: SourceRedactionPolicy,
  options?: ParseGitSourceOptions
): readonly SourceRedactionViolation[] {
  const violations: SourceRedactionViolation[] = [];
  const report = (
    code: SourceRedactionViolation['code'],
    detail: string,
    line: number
  ) => violations.push({ code, detail, line });
  const parsed = parseGitSourceDocument(source, options);
  const { canReadSection, publicTarget } = policy;

  if (publicTarget) {
    const visibility = inspectFrontmatterVisibility(source, options);
    const { hasVisibilityKey, isAmbiguous, resolvedValue } = visibility;
    const line = parsed.frontmatter?.startLine ?? 1;
    if (isAmbiguous) {
      const detail =
        'Ambiguous, duplicate, or multiline frontmatter visibility cannot publish to a public target';
      report('ambiguous-visibility', detail, line);
    } else if (hasVisibilityKey && !visibility.resolvedPublic) {
      const detail = `Frontmatter visibility "${resolvedValue ?? 'unknown'}" is not allowed on a public target`;
      report('internal-visibility', detail, line);
    } else if (!hasVisibilityKey && policy.requireExplicitPublicVisibility) {
      const detail =
        'Public target requires explicit frontmatter "visibility: public"';
      report('internal-visibility', detail, 1);
    }
    for (const marker of INTERNAL_MARKERS) {
      for (const { index } of source.matchAll(marker)) {
        const detail =
          'Internal-only marker cannot appear in public Git export';
        report('internal-marker', detail, countLinesBefore(source, index) + 1);
      }
    }
  }

  const patterns =
    policy.restrictedHeadingPatterns ??
    (publicTarget ? RESTRICTED_HEADINGS : []);
  for (const section of extractMarkdownSections(parsed)) {
    const isReadable = canReadSection?.(section) ?? true;
    if (isReadable && !matchesAny(section.headingText, patterns)) continue;
    const detail = `Restricted section "${section.headingText}" cannot be exported`;
    report('restricted-section', detail, section.startLine);
  }
  return violations;
}
