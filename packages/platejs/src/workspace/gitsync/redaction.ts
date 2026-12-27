import { sha256HexSync } from '../../internal/edge-crypto';
import { decodeBase64ToBytes } from '../values';
import { inspectFrontmatterVisibility } from './frontmatter';
import { githubSlug } from './link-extract';
import { matchFenceClose, matchFenceOpen } from './markdown';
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

function shannonEntropy(str: string): number {
  if (str.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const DEFAULT_SECRET_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}$/,
  /^\{\{[^}]+\}\}$/,
  /^(?:EXAMPLE|YOUR|DUMMY|FAKE|PLACEHOLDER|REDACTED|TEST)_[A-Z0-9_-]*$/i,
  /^<REDACTED>$/i,
];

const PURE_HEX_OR_UUID =
  /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const PREFIX_SECRET_RULES: ReadonlyArray<{
  pattern: RegExp;
  ruleId: SecretFinding['ruleId'];
}> = [
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g,
    ruleId: 'github-pat',
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g,
    ruleId: 'github-pat',
  },
  {
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    ruleId: 'aws-access-key',
  },
  {
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,128}\b/g,
    ruleId: 'stripe-live',
  },
  {
    pattern: /\bsk-(?:proj|ant)-[A-Za-z0-9_-]{20,200}\b/g,
    ruleId: 'openai-anthropic',
  },
  {
    pattern: /\bxox[baprs]-[0-9]{8,16}-[0-9]{8,16}-[A-Za-z0-9]{16,64}\b/g,
    ruleId: 'slack-token',
  },
  {
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    ruleId: 'private-key',
  },
  {
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g,
    ruleId: 'jwt-bearer',
  },
];

const GENERIC_ASSIGNMENT_RE =
  /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9_-]*?(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token))["']?[ \t]*[:=][ \t]*["']?([A-Za-z0-9/+_=.-]{20,160})["']?/gi;

function maskSecretPreview(raw: string): string {
  if (raw.length <= 8) return '****';
  return `${raw.slice(0, 4)}...${raw.slice(-2)}`;
}

function classifyLineLocations(
  source: string,
  dialect: GitDialect
): Map<number, SecretFindingLocation> {
  const parsed = parseGitSourceDocument(source, { dialect });
  const map = new Map<number, SecretFindingLocation>();
  for (const unit of parsed.units) {
    if (unit.kind === 'frontmatter') {
      for (let l = unit.startLine; l <= unit.endLine; l += 1) {
        map.set(l, 'frontmatter');
      }
    } else if (unit.kind === 'html-comment') {
      for (let l = unit.startLine; l <= unit.endLine; l += 1) {
        map.set(l, 'comment');
      }
    } else if (unit.kind === 'mdx-esm' || unit.kind === 'mdx-jsx') {
      const unitLines = unit.raw.split(/\r?\n/);
      for (let i = 0; i < unitLines.length; i += 1) {
        const isComment =
          unitLines[i].includes('{/*') || unitLines[i].includes('<!--');
        map.set(unit.startLine + i, isComment ? 'comment' : 'mdx');
      }
    } else {
      const unitLines = unit.raw.split(/\r?\n/);
      let fence: { char: '`' | '~'; length: number } | null = null;
      for (let i = 0; i < unitLines.length; i += 1) {
        const line = unitLines[i];
        const lineNo = unit.startLine + i;
        if (fence) {
          map.set(lineNo, 'code');
          if (matchFenceClose(line.trimStart(), fence)) fence = null;
          continue;
        }
        const opened = matchFenceOpen(line.trimStart());
        if (opened) {
          fence = opened;
          map.set(lineNo, 'code');
          continue;
        }
        if (unit.editabilityReason === 'indented-code-block') {
          map.set(lineNo, 'code');
        } else if (line.includes('<!--') || line.includes('{/*')) {
          map.set(lineNo, 'comment');
        } else {
          map.set(lineNo, 'prose');
        }
      }
    }
  }
  return map;
}

function normalizeForEvasion(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
}

/**
 * Multi-pass deterministic secret scanner (raw, NFKC/zero-width normalized, plus bounded
 * base64/percent/hex decoded spans) returning only masked previews and SHA-256 digests.
 */
export function scanGitContentSecrets(
  content: string,
  options?: SecretScanOptions
): SecretScanResult {
  const dialect = options?.dialect ?? 'mdx';
  const maxDecodeDepth = Math.min(options?.maxDecodeDepth ?? 2, 2);
  const maxDecodeBytes = Math.min(options?.maxDecodeBytes ?? 65_536, 262_144);
  const allowlist = [
    ...DEFAULT_SECRET_PLACEHOLDER_PATTERNS,
    ...(options?.allowlistPatterns ?? []),
  ];

  const locations = classifyLineLocations(content, dialect);
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();
  let decodedBudget = maxDecodeBytes;

  const isAllowlisted = (candidate: string): boolean =>
    allowlist.some((re) => re.test(candidate));

  const record = (
    ruleId: SecretFinding['ruleId'],
    rawMatch: string,
    line: number,
    encoding: SecretFindingEncoding
  ): void => {
    if (isAllowlisted(rawMatch)) return;
    const digestSha256 = sha256HexSync(rawMatch);
    const dedupeKey = `${ruleId}:${line}:${digestSha256}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    findings.push({
      digestSha256,
      encoding,
      line,
      location: locations.get(line) ?? 'prose',
      maskedPreview: maskSecretPreview(rawMatch),
      ruleId,
    });
  };

  const scanTextAtLine = (
    text: string,
    line: number,
    encoding: SecretFindingEncoding,
    depth: number
  ): void => {
    for (const rule of PREFIX_SECRET_RULES) {
      rule.pattern.lastIndex = 0;
      let match = rule.pattern.exec(text);
      while (match) {
        record(rule.ruleId, match[0], line, encoding);
        match = rule.pattern.exec(text);
      }
    }

    GENERIC_ASSIGNMENT_RE.lastIndex = 0;
    let generic = GENERIC_ASSIGNMENT_RE.exec(text);
    while (generic) {
      const candidate = generic[1];
      if (
        !PURE_HEX_OR_UUID.test(candidate) &&
        !candidate.startsWith('http') &&
        !candidate.startsWith('sha256-') &&
        !candidate.startsWith('sha384-') &&
        !candidate.startsWith('sha512-') &&
        shannonEntropy(candidate) >= 4
      ) {
        record('generic-high-entropy-secret', candidate, line, encoding);
      }
      generic = GENERIC_ASSIGNMENT_RE.exec(text);
    }

    if (depth >= maxDecodeDepth || decodedBudget <= 0) return;

    // 1. Percent-encoded spans (decode each valid %XX run independently so stray '%' never skips the line)
    if (text.includes('%')) {
      const decoded = text.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
        try {
          return decodeURIComponent(seq);
        } catch {
          return seq;
        }
      });
      if (decoded !== text && decoded.length <= decodedBudget) {
        decodedBudget -= decoded.length;
        scanTextAtLine(decoded, line, 'percent', depth + 1);
      }
    }

    // 2. Base64 & Base64URL tokens (padded or unpadded, >= 20 chars up to 4096 chars for encoded PEM blocks)
    for (const m of text.matchAll(
      /(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{20,4096}={0,2})(?=$|[^A-Za-z0-9+/_=-])/g
    )) {
      const rawToken = m[1];
      if (PURE_HEX_OR_UUID.test(rawToken)) continue;
      const unpadded = rawToken.replace(/=+$/, '');
      const rem = unpadded.length % 4;
      if (rem === 1) continue;
      const standardB64 =
        unpadded.replace(/-/g, '+').replace(/_/g, '/') +
        (rem === 2 ? '==' : rem === 3 ? '=' : '');
      if (standardB64.length > decodedBudget) continue;
      try {
        const bytes = decodeBase64ToBytes(standardB64);
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/^[\t\n\r\u0020-\u007E]+$/.test(decoded)) {
          decodedBudget -= decoded.length;
          scanTextAtLine(decoded, line, 'base64', depth + 1);
        }
      } catch {
        // Not valid UTF-8 base64
      }
    }

    // 3. Even-length hex strings (>= 32 hex chars, e.g., hex-encoded token)
    for (const m of text.matchAll(/\b([0-9a-fA-F]{32,256})\b/g)) {
      const hex = m[1];
      if (hex.length % 2 !== 0 || hex.length / 2 > decodedBudget) continue;
      const bytes = new Uint8Array(hex.length / 2);
      for (let k = 0; k < bytes.length; k += 1) {
        bytes[k] = Number.parseInt(hex.slice(k * 2, k * 2 + 2), 16);
      }
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/^[\t\n\r\u0020-\u007E]+$/.test(decoded)) {
          decodedBudget -= decoded.length;
          scanTextAtLine(decoded, line, 'hex', depth + 1);
        }
      } catch {
        // Random commit/SHA digest — ignore
      }
    }
  };

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    scanTextAtLine(rawLine, lineNo, 'raw', 0);
    const normalized = normalizeForEvasion(rawLine);
    if (normalized !== rawLine) {
      scanTextAtLine(normalized, lineNo, 'normalized', 0);
    }
  }

  return {
    findings,
    ok: findings.length === 0,
  };
}

/**
 * Extracts heading-scoped sections from a parsed `GitSourceDocument` for source-space redaction checks.
 */
export function extractMarkdownSections(
  parsed: GitSourceDocument
): readonly MarkdownSectionSlice[] {
  const sections: MarkdownSectionSlice[] = [];
  const usedSlugs = new Set<string>();

  for (let i = 0; i < parsed.units.length; i += 1) {
    const u = parsed.units[i];
    if (u.headingLevel === undefined || u.headingText === undefined) continue;
    const unitIds: string[] = [u.id];
    const rawParts: string[] = [u.raw];
    let { endLine } = u;
    let j = i + 1;
    while (j < parsed.units.length) {
      const next = parsed.units[j];
      if (
        next.headingLevel !== undefined &&
        next.headingLevel <= u.headingLevel
      ) {
        break;
      }
      unitIds.push(next.id);
      rawParts.push(next.raw);
      ({ endLine } = next);
      j += 1;
    }
    sections.push({
      endLine,
      headingLevel: u.headingLevel,
      headingText: u.headingText,
      raw: rawParts.join('\n\n'),
      slug: githubSlug(u.headingText, usedSlugs),
      startLine: u.startLine,
      unitIds,
    });
  }
  return sections;
}

const DEFAULT_RESTRICTED_HEADINGS: readonly RegExp[] = [
  /\[(?:RESTRICTED|INTERNAL|CONFIDENTIAL|PRIVATE)\]/i,
];

const INTERNAL_MARKERS: readonly RegExp[] = [
  /<!--[\s\S]*?\bplate:internal\b[\s\S]*?-->/gi,
  /<InternalOnly\b/g,
];

function lineNumberAtIndex(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Evaluates source-space redaction & public-visibility rules directly on `.md`/`.mdx` bytes.
 */
export function detectSourceRedactionViolations(
  source: string,
  policy: SourceRedactionPolicy,
  options?: ParseGitSourceOptions
): readonly SourceRedactionViolation[] {
  const violations: SourceRedactionViolation[] = [];
  const parsed = parseGitSourceDocument(source, options);

  if (policy.publicTarget) {
    const vis = inspectFrontmatterVisibility(source, options);
    if (vis.isAmbiguous) {
      violations.push({
        code: 'ambiguous-visibility',
        detail:
          'Ambiguous, duplicate, or multiline frontmatter visibility cannot publish to a public target',
        line: parsed.frontmatter?.startLine ?? 1,
      });
    } else if (vis.hasVisibilityKey && !vis.resolvedPublic) {
      violations.push({
        code: 'internal-visibility',
        detail: `Frontmatter visibility "${vis.resolvedValue ?? 'unknown'}" is not allowed on a public target`,
        line: parsed.frontmatter?.startLine ?? 1,
      });
    } else if (
      !vis.hasVisibilityKey &&
      policy.requireExplicitPublicVisibility
    ) {
      violations.push({
        code: 'internal-visibility',
        detail:
          'Public target requires explicit frontmatter "visibility: public"',
        line: 1,
      });
    }

    // Raw internal markers (whole-document scan so multiline `<!--\nplate:internal\n-->` cannot evade)
    for (const marker of INTERNAL_MARKERS) {
      marker.lastIndex = 0;
      let match = marker.exec(source);
      while (match) {
        violations.push({
          code: 'internal-marker',
          detail: 'Internal-only marker cannot appear in public Git export',
          line: lineNumberAtIndex(source, match.index),
        });
        match = marker.exec(source);
      }
    }
  }

  // Heading-based section predicates & restricted heading patterns (default restricted patterns apply to public targets; explicit patterns/predicates always apply)
  const headingPatterns =
    policy.restrictedHeadingPatterns ??
    (policy.publicTarget ? DEFAULT_RESTRICTED_HEADINGS : []);
  const sections = extractMarkdownSections(parsed);
  for (const section of sections) {
    const patternBlocked = headingPatterns.some((re) =>
      re.test(section.headingText)
    );
    const predicateBlocked =
      policy.canReadSection !== undefined && !policy.canReadSection(section);
    if (patternBlocked || predicateBlocked) {
      violations.push({
        code: 'restricted-section',
        detail: `Restricted section "${section.headingText}" cannot be exported`,
        line: section.startLine,
      });
    }
  }

  return violations;
}
