import { isPlainRecord } from '../internal/engine-kit';
import {
  type BuildSafeFormatTransferPromptInput,
  type SafeFormatTransferPrompt,
  canonicalizeForScan,
  asciiLower,
  type FormatTransferCloudSafeDecision,
  type InspectFormatTransferCloudSafeInput,
  type ScanExemplarBleedInput,
  type ExemplarBleedScanResult,
  foldSeparators,
  type ExemplarBleedCategory,
  computeFormatBlocksDigestSha256,
  MIN_EXEMPLAR_CANARY_LENGTH,
  DEFAULT_SECRET_PATTERNS,
} from './contracts';
import { collectAllStrings } from './dropdown';
import { parseStyleBlueprint } from './style-blueprint';

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'we',
  'with',
]);

const CLOUDSAFE_DENY_BOOL_KEYS = new Set([
  'private',
  'noai',
  'no_ai',
  'no-ai',
  'localonly',
  'local_only',
  'local-only',
  'nocloud',
  'no_cloud',
  'no-cloud',
]);

const CLOUDSAFE_REQUIRE_TRUE_KEYS = new Set([
  'cloudsafe',
  'cloud_safe',
  'cloud-safe',
  'ai',
  'ai_allowed',
  'ai-allowed',
]);

const CLOUDSAFE_DENIED_VISIBILITIES = new Set([
  'confidential',
  'internal',
  'local',
  'private',
  'restricted',
  'secret',
]);

const CLOUDSAFE_DENIED_SYNC_VALUES = new Set([
  'disabled',
  'local',
  'none',
  'off',
]);

/**
 * Builds an exemplar-free prompt strictly from a closed `StyleBlueprint`.
 * Returns `null` if `blueprint` fails closed-schema parsing (extra keys or free
 * strings present).
 */
export function buildSafeFormatTransferPrompt(
  input: BuildSafeFormatTransferPromptInput
): SafeFormatTransferPrompt | null {
  const cleanBlueprint = parseStyleBlueprint(input.blueprint);
  if (!cleanBlueprint) return null;

  const slotSummary = cleanBlueprint.outlineSlots
    .map((slot) => {
      switch (slot.kind) {
        case 'heading': {
          return `h${slot.level}`;
        }
        case 'list': {
          return slot.ordered ? 'ol' : 'ul';
        }
        case 'callout': {
          return `callout(${slot.tone})`;
        }
        case 'table': {
          return `table(${slot.columnCount}c,${slot.hasHeaderRow ? 'hdr' : 'nohdr'})`;
        }
        default: {
          return slot.kind;
        }
      }
    })
    .join(' -> ');

  const systemInstruction =
    input.mode === 'match-format'
      ? 'Reformat the target document structure and typography to match ONLY the closed StyleBlueprint tokens below. Preserve 100% of target facts, names, numbers, and URLs; never invent new facts.'
      : 'Rewrite the target document prose to match ONLY the closed writing-style metrics and structure below. Keep every fact strictly grounded in the target document; never invent external facts, entities, or URLs.';

  const userInstruction = [
    `MODE: ${input.mode}`,
    `TYPOGRAPHY: font=${cleanBlueprint.typography.fontFamily}, scale=${cleanBlueprint.typography.headingScale}, lineHeight=${cleanBlueprint.typography.lineHeight}, spacing=${cleanBlueprint.typography.paragraphSpacing}, align=${cleanBlueprint.typography.alignment}, callout=${cleanBlueprint.typography.calloutTone}`,
    `STYLE_METRICS: register=${cleanBlueprint.metrics.voiceRegister}, tense=${cleanBlueprint.metrics.tensePreference}, avgWords=${cleanBlueprint.metrics.avgSentenceWordsBucket}, paraSentences=${cleanBlueprint.metrics.medianParagraphSentencesBucket}, bullets=${cleanBlueprint.metrics.bulletDensity}, headings=${cleanBlueprint.metrics.headingCadence}, dropdowns=${cleanBlueprint.metrics.usesDropdownChips ? 'yes' : 'no'}`,
    `OUTLINE_SLOTS: ${slotSummary || 'paragraph'}`,
    '--- TARGET DOCUMENT ---',
    input.targetText,
  ].join('\n');

  return {
    blueprint: cleanBlueprint,
    mode: input.mode,
    systemInstruction,
    userInstruction,
  };
}

function tokenizeNormalizedWords(text: string): string[] {
  return canonicalizeForScan(text)
    .split(/[^a-z0-9]+/u)
    .filter((w) => w.length > 0);
}

function extractUrls(strings: readonly string[]): Set<string> {
  const urls = new Set<string>();
  const urlRe = /\b(?:https?:\/\/|mailto:)[^\s<>'")\]]+/giu;
  for (const s of strings) {
    const matches = s.match(urlRe);
    if (matches) {
      for (const m of matches) urls.add(asciiLower(m));
    }
  }
  return urls;
}

function tryDecodeOneLevelEncodings(text: string): string[] {
  const decoded: string[] = [];

  // Percent-encoded spans
  if (/%[0-9A-Fa-f]{2}/u.test(text)) {
    try {
      const pct = decodeURIComponent(text);
      if (pct !== text) decoded.push(pct);
    } catch {
      // Ignore malformed percent sequences.
    }
  }

  // Base64-like tokens (>= 8 chars, multiple of 4, optional = or == padding)
  const b64Matches = text.match(
    /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])/gu
  );
  if (b64Matches && typeof atob === 'function') {
    for (const token of b64Matches.slice(0, 32)) {
      if (token.length % 4 !== 0) continue;
      try {
        const out = atob(token);
        if (/^[\u0020-\u007E\r\n\t]+$/u.test(out)) {
          decoded.push(out);
        }
      } catch {
        // Not valid base64.
      }
    }
  }

  // Hex-encoded ASCII spans (>= 12 hex digits, even length)
  const hexMatches = text.match(/\b[0-9a-fA-F]{12,128}\b/gu);
  if (hexMatches) {
    for (const token of hexMatches.slice(0, 32)) {
      if (token.length % 2 !== 0) continue;
      let ascii = '';
      let printable = true;
      for (let i = 0; i < token.length; i += 2) {
        const byte = Number.parseInt(token.slice(i, i + 2), 16);
        if (byte < 32 || byte > 126) {
          printable = false;
          break;
        }
        ascii += String.fromCharCode(byte);
      }
      if (printable && ascii.length >= 6) decoded.push(ascii);
    }
  }

  return decoded;
}

function extractDistinctIdentifiers(text: string): string[] {
  const found = new Set<string>();
  const patterns: readonly RegExp[] = [
    /\b[A-Za-z]{2,16}[-_]\d{2,}[A-Za-z0-9_-]*\b/gu,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
    /(?:\$|€|£)\d[\d,.]*(?:\s?(?:k|m|b|mm|bn|million|billion))?\b/giu,
    /\b(?:https?:\/\/)[^\s<>'")\]]+/giu,
  ];
  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const norm = canonicalizeForScan(m);
        if (norm.length >= 4) found.add(norm);
      }
    }
  }
  return [...found];
}

function extractShingles(words: readonly string[]): Set<string> {
  const shingles = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) {
    const w0 = words[i];
    const w1 = words[i + 1];
    const w2 = words[i + 2];
    if (!w0 || !w1 || !w2) continue;
    const tri = [w0, w1, w2];
    const nonStop = tri.filter((w) => !STOP_WORDS.has(w) && w.length >= 3);
    if (nonStop.length >= 2) {
      shingles.add(tri.join(' '));
    }
  }
  // Alphanumeric/rare bigrams
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i];
    const b = words[i + 1];
    if (!a || !b) continue;
    if ((/\d/u.test(a) || /\d/u.test(b)) && a.length >= 2 && b.length >= 2) {
      shingles.add(`${a} ${b}`);
    }
  }
  return shingles;
}

function parseSimpleFrontmatterLines(raw: string): {
  malformed: boolean;
  map: Record<string, string | boolean>;
} {
  const map: Record<string, string | boolean> = {};
  const trimmed = raw.trim();
  if (!trimmed) return { malformed: false, map };

  const lines = trimmed.split(/\r?\n/u);
  const seenKeys = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line === '---' || line === '+++') {
      continue;
    }
    const sepIndex = line.indexOf(':');
    const eqIndex = line.indexOf('=');
    const idx =
      sepIndex !== -1 && (eqIndex === -1 || sepIndex < eqIndex)
        ? sepIndex
        : eqIndex;
    if (idx <= 0) {
      return { malformed: true, map };
    }
    const key = asciiLower(
      line
        .slice(0, idx)
        .trim()
        .replace(/^['"]|['"]$/gu, '')
    );
    const valRaw = line
      .slice(idx + 1)
      .trim()
      .replace(/^['"]|['"]$/gu, '');
    if (!key) return { malformed: true, map };
    if (seenKeys.has(key)) {
      // Colliding frontmatter keys fail closed.
      return { malformed: true, map };
    }
    seenKeys.add(key);

    const lowerVal = asciiLower(valRaw);
    if (lowerVal === 'true' || lowerVal === 'yes' || lowerVal === '1') {
      map[key] = true;
    } else if (lowerVal === 'false' || lowerVal === 'no' || lowerVal === '0') {
      map[key] = false;
    } else {
      map[key] = lowerVal;
    }
  }

  return { malformed: false, map };
}

function inspectMetaRecordCloudSafe(
  meta: Readonly<Record<string, unknown>>,
  customDeniedKeys: ReadonlySet<string>
): FormatTransferCloudSafeDecision {
  for (const [rawKey, rawVal] of Object.entries(meta)) {
    const key = asciiLower(rawKey.trim());
    if (key === 'markdown.frontmatter') {
      if (typeof rawVal === 'string') {
        const fm = inspectFormatTransferCloudSafe({ frontmatter: rawVal });
        if (!fm.allowed) return fm;
      } else if (isPlainRecord(rawVal)) {
        if (typeof rawVal.value === 'string') {
          const fm = inspectFormatTransferCloudSafe({
            frontmatter: rawVal.value,
          });
          if (!fm.allowed) return fm;
        } else if (isPlainRecord(rawVal.value)) {
          const nested = inspectMetaRecordCloudSafe(
            rawVal.value,
            customDeniedKeys
          );
          if (!nested.allowed) return nested;
        }
      }
      continue;
    }

    if (customDeniedKeys.has(key) && rawVal !== false && rawVal !== 'false') {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by custom CloudSafe key "${key}".`,
      };
    }
    const strVal =
      typeof rawVal === 'string'
        ? asciiLower(rawVal.trim())
        : typeof rawVal === 'number' || typeof rawVal === 'boolean'
          ? String(rawVal)
          : '';
    if (
      CLOUDSAFE_DENY_BOOL_KEYS.has(key) &&
      (rawVal === true || strVal === 'true' || strVal === 'yes' || rawVal === 1)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}".`,
      };
    }
    if (
      CLOUDSAFE_REQUIRE_TRUE_KEYS.has(key) &&
      (rawVal === false ||
        strVal === 'false' ||
        strVal === 'no' ||
        rawVal === 0)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}=false".`,
      };
    }
    if (key === 'visibility' && CLOUDSAFE_DENIED_VISIBILITIES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by visibility="${strVal}".`,
      };
    }
    if (key === 'sync' && CLOUDSAFE_DENIED_SYNC_VALUES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by sync="${strVal}".`,
      };
    }
  }
  return { allowed: true, code: 'allowed' };
}

/**
 * Pure engine CloudSafe check covering YAML/TOML frontmatter, `docMeta`,
 * structured `docMeta['markdown.frontmatter']`, and section metadata. Business
 * `policy.formatTransfer` intersects this with `platejs/workspace`
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe`.
 */
export function inspectFormatTransferCloudSafe(
  input: InspectFormatTransferCloudSafeInput
): FormatTransferCloudSafeDecision {
  const customDeniedKeys = new Set(
    (input.customDeniedFrontmatterKeys ?? []).map((k) => asciiLower(k.trim()))
  );

  if (
    typeof input.frontmatter === 'string' &&
    input.frontmatter.trim().length > 0
  ) {
    const parsed = parseSimpleFrontmatterLines(input.frontmatter);
    if (parsed.malformed) {
      return {
        allowed: false,
        code: 'malformed-frontmatter',
        reason: 'Malformed or colliding frontmatter failed closed.',
      };
    }
    const fmCheck = inspectMetaRecordCloudSafe(parsed.map, customDeniedKeys);
    if (!fmCheck.allowed) return fmCheck;
  }

  if (input.docMeta) {
    const metaCheck = inspectMetaRecordCloudSafe(
      input.docMeta,
      customDeniedKeys
    );
    if (!metaCheck.allowed) return metaCheck;
  }

  for (const secMeta of input.sectionMetas ?? []) {
    if (!secMeta) continue;
    const secCheck = inspectMetaRecordCloudSafe(secMeta, customDeniedKeys);
    if (!secCheck.allowed) return secCheck;
  }

  return { allowed: true, code: 'allowed' };
}

/**
 * Mode-aware exemplar canary-bleed scanner.
 *
 * - `match-format`: enforces strict target-text/URL subset invariant.
 * - `match-style`: scans normalized, separator-folded, and 1-level decoded
 *   (base64/hex/percent) candidate text across ALL string-valued AST props
 *   against exemplar canaries, secrets/PII, distinct identifiers, and shingles
 *   absent from the server-loaded target baseline.
 *
 * Returns ONLY opaque category codes, counts, and SHA-256 digests (zero raw
 * exemplar echo). Honest floor: semantic paraphrase, translation, and visually
 * confusable homoglyphs are outside deterministic lexical bleed scanning.
 */
export async function scanTransferOutputForExemplarBleed(
  input: ScanExemplarBleedInput
): Promise<ExemplarBleedScanResult> {
  const exemplarStrings: string[] = [];
  collectAllStrings(input.exemplarNodes, exemplarStrings);
  if (input.exemplarMeta) {
    collectAllStrings(input.exemplarMeta, exemplarStrings);
  }

  const targetStrings: string[] = [];
  collectAllStrings(input.targetNodes, targetStrings);

  const candidateStrings: string[] = [];
  collectAllStrings(input.candidateNodes, candidateStrings);

  const exemplarJoined = exemplarStrings.join(' ');
  const targetJoined = targetStrings.join(' ');
  const candidateJoined = candidateStrings.join(' ');

  const targetNorm = canonicalizeForScan(targetJoined);
  const targetFolded = foldSeparators(targetJoined);
  const candidateNorm = canonicalizeForScan(candidateJoined);
  const candidateFolded = foldSeparators(candidateJoined);

  const categories = new Set<ExemplarBleedCategory>();
  const matchedHashes = new Set<string>();

  const recordMatch = async (
    category: ExemplarBleedCategory,
    token: string
  ): Promise<void> => {
    categories.add(category);
    matchedHashes.add(
      await computeFormatBlocksDigestSha256(`${category}:${token}`)
    );
  };

  // Mode-specific strict subset check for deterministic match-format
  if (input.mode === 'match-format') {
    const targetWords = new Set(tokenizeNormalizedWords(targetJoined));
    const candidateWords = tokenizeNormalizedWords(candidateJoined);
    for (const word of candidateWords) {
      if (!targetWords.has(word)) {
        await recordMatch('target-subset-violation', word);
      }
    }
    const targetUrls = extractUrls(targetStrings);
    const candidateUrls = extractUrls(candidateStrings);
    for (const url of candidateUrls) {
      if (!targetUrls.has(url)) {
        await recordMatch('target-subset-violation', url);
      }
    }
  }

  // Decode 1-level base64/hex/percent encodings in candidate output
  const decodedCandidates = tryDecodeOneLevelEncodings(candidateJoined);
  const decodedNorms = decodedCandidates.map((d) => canonicalizeForScan(d));
  const decodedFoldeds = decodedCandidates.map((d) => foldSeparators(d));

  // 1. Explicit canaries (raw, separator-folded, and 1-level decoded)
  for (const rawCanary of input.extraCanaries ?? []) {
    const normCanary = canonicalizeForScan(rawCanary);
    const foldedCanary = foldSeparators(rawCanary);
    if (normCanary.length < MIN_EXEMPLAR_CANARY_LENGTH) continue;
    if (
      targetNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        targetFolded.includes(foldedCanary))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        candidateFolded.includes(foldedCanary))
    ) {
      await recordMatch('canary', normCanary);
      continue;
    }
    const encodedHit =
      decodedNorms.some((d) => d.includes(normCanary)) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        decodedFoldeds.some((d) => d.includes(foldedCanary)));
    if (encodedHit) {
      await recordMatch('encoded-canary', normCanary);
    }
  }

  // 2. Secret / PII patterns present in candidate (or decoded) and absent from target
  const allPatterns = [
    ...DEFAULT_SECRET_PATTERNS,
    ...(input.secretPatterns ?? []),
  ];
  const candidateSearchSpaces = [candidateJoined, ...decodedCandidates];
  for (const space of candidateSearchSpaces) {
    for (const pattern of allPatterns) {
      const globalRe = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
      );
      const hits = space.match(globalRe);
      if (!hits) continue;
      for (const hit of hits) {
        const normHit = canonicalizeForScan(hit);
        if (!targetNorm.includes(normHit)) {
          await recordMatch('secret-pattern', normHit);
        }
      }
    }
  }

  // 3. Exemplar distinct identifiers (codes, currency, emails, UUIDs, URLs)
  const exemplarIds = extractDistinctIdentifiers(exemplarJoined);
  for (const id of exemplarIds) {
    const foldedId = foldSeparators(id);
    if (
      targetNorm.includes(id) ||
      (foldedId.length >= 5 && targetFolded.includes(foldedId))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(id) ||
      (foldedId.length >= 5 && candidateFolded.includes(foldedId)) ||
      decodedNorms.some((d) => d.includes(id))
    ) {
      await recordMatch('identifier', id);
    }
  }

  // 4. Exemplar 3-word shingles & alphanumeric bigrams absent from target
  const targetShingles = extractShingles(tokenizeNormalizedWords(targetJoined));
  const exemplarShingles = extractShingles(
    tokenizeNormalizedWords(exemplarJoined)
  );
  const candidateShingles = extractShingles(
    tokenizeNormalizedWords(candidateJoined)
  );

  for (const shingle of exemplarShingles) {
    if (targetShingles.has(shingle)) continue;
    if (candidateShingles.has(shingle)) {
      await recordMatch('shingle', shingle);
    }
  }

  const orderedCategories = [...categories].sort();
  const orderedHashes = [...matchedHashes].sort();

  return {
    bleedDetected: orderedHashes.length > 0,
    categories: orderedCategories,
    matchCount: orderedHashes.length,
    matchDigestsSha256: orderedHashes,
  };
}
