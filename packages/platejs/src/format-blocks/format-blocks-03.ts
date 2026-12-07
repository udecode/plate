import {
  asciiLower,
  type BuildSafeFormatTransferPromptInput,
  canonicalizeForScan,
  FORMAT_BLOCKS_ENGINE_VERSION,
  hasExactKeys,
  isPlainRecord,
  MAX_STYLE_BLUEPRINT_SLOTS,
  type SafeFormatTransferPrompt,
  STOP_WORDS,
  type StyleBlueprint,
  type StyleBlueprintSlot,
  type StyleCalloutTone,
  type StyleTensePreference,
  type StyleTypographyTokens,
  type StyleVoiceRegister,
  type StyleWritingMetrics,
  VALID_ALIGNMENTS,
  VALID_AVG_WORD_BUCKETS,
  VALID_CADENCES,
  VALID_CALLOUT_TONES,
  VALID_DENSITIES,
  VALID_FONT_FAMILIES,
  VALID_HEADING_SCALES,
  VALID_LINE_HEIGHTS,
  VALID_MEDIAN_PARAGRAPH_BUCKETS,
  VALID_PARAGRAPH_SPACINGS,
  VALID_TENSE_PREFERENCES,
  VALID_VOICE_REGISTERS,
} from './format-blocks-01';
import {
  clampColumnCount,
  classifyHeadingLevel,
  containsDropdownChip,
  extractNodePlainText,
  quantizeAvgSentenceWords,
  quantizeMedianParagraphSentences,
  resolveCalloutTone,
} from './format-blocks-02';

/**
 * Extracts a strictly structural `StyleBlueprint` from already-authorized,
 * redacted exemplar nodes. Zero free text, zero titles, zero IDs, and zero
 * hashes enter the returned object.
 */
export function extractStyleBlueprint(
  nodes: readonly unknown[]
): StyleBlueprint {
  const slots: StyleBlueprintSlot[] = [];
  const sentenceWordCounts: number[] = [];
  const paragraphSentenceCounts: number[] = [];
  let headingCount = 0;
  let listCount = 0;
  let totalBlocks = 0;
  let usesDropdownChips = false;
  let activeVerbs = 0;
  let passiveMatches = 0;
  let serifVotes = 0;
  let monoVotes = 0;
  let justifyVotes = 0;
  let calloutTone: StyleCalloutTone = 'info';
  let sawCalloutTone = false;

  const pushSlot = (slot: StyleBlueprintSlot): void => {
    if (slots.length < MAX_STYLE_BLUEPRINT_SLOTS) {
      slots.push(slot);
    }
  };

  for (const raw of nodes) {
    if (!isPlainRecord(raw)) continue;
    const type = typeof raw.type === 'string' ? raw.type : 'paragraph';
    totalBlocks += 1;

    if (raw.fontFamily === 'serif') serifVotes += 1;
    if (raw.fontFamily === 'mono' || type === 'code_block') monoVotes += 1;
    if (raw.align === 'justify') justifyVotes += 1;

    if (containsDropdownChip(raw)) {
      usesDropdownChips = true;
    }

    const headingLevel = classifyHeadingLevel(raw);
    if (headingLevel !== null) {
      headingCount += 1;
      pushSlot({ kind: 'heading', level: headingLevel });
      continue;
    }

    if (type === 'callout') {
      const tone = resolveCalloutTone(raw);
      if (!sawCalloutTone) {
        calloutTone = tone;
        sawCalloutTone = true;
      }
      pushSlot({ kind: 'callout', tone });
      continue;
    }

    if (type === 'table') {
      const rows = Array.isArray(raw.children) ? raw.children : [];
      const firstRow = isPlainRecord(rows[0]) ? rows[0] : null;
      const firstCells =
        firstRow && Array.isArray(firstRow.children) ? firstRow.children : [];
      const hasHeaderRow = firstCells.some(
        (c) =>
          isPlainRecord(c) &&
          (c.type === 'th' || c.type === 'table_header_cell')
      );
      pushSlot({
        columnCount: clampColumnCount(firstCells.length),
        hasHeaderRow,
        kind: 'table',
      });
      continue;
    }

    if (type === 'hr' || type === 'divider') {
      pushSlot({ kind: 'divider' });
      continue;
    }

    if (
      type === 'ul' ||
      type === 'ol' ||
      type === 'list' ||
      raw.listStyleType !== undefined
    ) {
      listCount += 1;
      const ordered =
        type === 'ol' ||
        raw.ordered === true ||
        raw.listStyleType === 'decimal';
      pushSlot({ kind: 'list', ordered });
      continue;
    }

    if (containsDropdownChip(raw)) {
      pushSlot({ kind: 'dropdown-row' });
      continue;
    }

    pushSlot({ kind: 'paragraph' });
    const text = extractNodePlainText(raw).trim();
    if (text.length > 0) {
      const sentences = text
        .split(/[.!?]+/u)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      paragraphSentenceCounts.push(Math.max(1, sentences.length));
      for (const sentence of sentences) {
        const words = sentence.split(/\s+/u).filter((w) => w.length > 0);
        if (words.length > 0) sentenceWordCounts.push(words.length);
        const lower = asciiLower(sentence);
        if (/\b(?:was|were|been|being|is|are)\s+[a-z]+ed\b/u.test(lower)) {
          passiveMatches += 1;
        } else if (words.length >= 3) {
          activeVerbs += 1;
        }
      }
    }
  }

  const avgWords =
    sentenceWordCounts.length > 0
      ? sentenceWordCounts.reduce((sum, n) => sum + n, 0) /
        sentenceWordCounts.length
      : 14;
  const sortedParaCounts = [...paragraphSentenceCounts].sort((a, b) => a - b);
  const medianPara =
    sortedParaCounts.length > 0
      ? (sortedParaCounts[Math.floor(sortedParaCounts.length / 2)] ?? 2)
      : 2;

  const safeBlocks = Math.max(1, totalBlocks);
  const listRatio = listCount / safeBlocks;
  const headingRatio = headingCount / safeBlocks;

  const bulletDensity: StyleWritingMetrics['bulletDensity'] =
    listRatio >= 0.35 ? 'high' : listRatio >= 0.15 ? 'medium' : 'low';
  const headingCadence: StyleWritingMetrics['headingCadence'] =
    headingRatio >= 0.3
      ? 'dense'
      : headingRatio >= 0.12
        ? 'balanced'
        : 'sparse';

  const avgSentenceWordsBucket = quantizeAvgSentenceWords(avgWords);
  const medianParagraphSentencesBucket =
    quantizeMedianParagraphSentences(medianPara);

  let voiceRegister: StyleVoiceRegister = 'executive';
  if (monoVotes > 0) {
    voiceRegister = 'technical';
  } else if (avgSentenceWordsBucket <= 12 && bulletDensity !== 'low') {
    voiceRegister = 'concise';
  } else if (avgSentenceWordsBucket >= 20 && bulletDensity === 'low') {
    voiceRegister = 'narrative';
  }

  const fontFamily: StyleTypographyTokens['fontFamily'] =
    serifVotes > monoVotes && serifVotes > 0
      ? 'serif'
      : monoVotes > 0
        ? 'mono'
        : 'sans';

  const headingScale: StyleTypographyTokens['headingScale'] =
    fontFamily === 'serif'
      ? 'editorial'
      : avgSentenceWordsBucket <= 12
        ? 'compact'
        : 'standard';

  const lineHeight: StyleTypographyTokens['lineHeight'] =
    fontFamily === 'serif'
      ? 'relaxed'
      : avgSentenceWordsBucket <= 12
        ? 'tight'
        : 'normal';

  const paragraphSpacing: StyleTypographyTokens['paragraphSpacing'] =
    medianParagraphSentencesBucket >= 4
      ? 'spacious'
      : bulletDensity === 'high'
        ? 'compact'
        : 'normal';

  return {
    metrics: {
      avgSentenceWordsBucket,
      bulletDensity,
      headingCadence,
      medianParagraphSentencesBucket,
      tensePreference: activeVerbs >= passiveMatches ? 'active' : 'neutral',
      usesDropdownChips,
      voiceRegister,
    },
    outlineSlots: slots,
    schemaVersion: FORMAT_BLOCKS_ENGINE_VERSION,
    typography: {
      alignment: justifyVotes > 0 ? 'justify' : 'left',
      calloutTone,
      fontFamily,
      headingScale,
      lineHeight,
      paragraphSpacing,
    },
  };
}

const BLUEPRINT_TOP_KEYS = new Set([
  'schemaVersion',
  'typography',
  'metrics',
  'outlineSlots',
]);

const BLUEPRINT_TYPOGRAPHY_KEYS = new Set([
  'alignment',
  'calloutTone',
  'fontFamily',
  'headingScale',
  'lineHeight',
  'paragraphSpacing',
]);

const BLUEPRINT_METRICS_KEYS = new Set([
  'avgSentenceWordsBucket',
  'bulletDensity',
  'headingCadence',
  'medianParagraphSentencesBucket',
  'tensePreference',
  'usesDropdownChips',
  'voiceRegister',
]);

const SLOT_HEADING_KEYS = new Set(['kind', 'level']);

const SLOT_KIND_ONLY_KEYS = new Set(['kind']);

const SLOT_LIST_KEYS = new Set(['kind', 'ordered']);

const SLOT_CALLOUT_KEYS = new Set(['kind', 'tone']);

const SLOT_TABLE_KEYS = new Set(['kind', 'columnCount', 'hasHeaderRow']);

/**
 * Recursively closed runtime validator & reconstructor for `StyleBlueprint`.
 * Rejects any unknown extra property, free string, out-of-range bucket, or
 * invalid slot shape so exemplar text cannot sneak through structural typing.
 */
export function parseStyleBlueprint(value: unknown): StyleBlueprint | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, BLUEPRINT_TOP_KEYS)) {
    return null;
  }
  if (value.schemaVersion !== FORMAT_BLOCKS_ENGINE_VERSION) return null;

  const rawTypo = value.typography;
  if (
    !isPlainRecord(rawTypo) ||
    !hasExactKeys(rawTypo, BLUEPRINT_TYPOGRAPHY_KEYS)
  ) {
    return null;
  }
  if (
    !VALID_ALIGNMENTS.has(
      rawTypo.alignment as StyleTypographyTokens['alignment']
    ) ||
    !VALID_CALLOUT_TONES.has(rawTypo.calloutTone as StyleCalloutTone) ||
    !VALID_FONT_FAMILIES.has(
      rawTypo.fontFamily as StyleTypographyTokens['fontFamily']
    ) ||
    !VALID_HEADING_SCALES.has(
      rawTypo.headingScale as StyleTypographyTokens['headingScale']
    ) ||
    !VALID_LINE_HEIGHTS.has(
      rawTypo.lineHeight as StyleTypographyTokens['lineHeight']
    ) ||
    !VALID_PARAGRAPH_SPACINGS.has(
      rawTypo.paragraphSpacing as StyleTypographyTokens['paragraphSpacing']
    )
  ) {
    return null;
  }

  const rawMetrics = value.metrics;
  if (
    !isPlainRecord(rawMetrics) ||
    !hasExactKeys(rawMetrics, BLUEPRINT_METRICS_KEYS)
  ) {
    return null;
  }
  if (
    !VALID_AVG_WORD_BUCKETS.has(
      rawMetrics.avgSentenceWordsBucket as StyleWritingMetrics['avgSentenceWordsBucket']
    ) ||
    !VALID_DENSITIES.has(
      rawMetrics.bulletDensity as StyleWritingMetrics['bulletDensity']
    ) ||
    !VALID_CADENCES.has(
      rawMetrics.headingCadence as StyleWritingMetrics['headingCadence']
    ) ||
    !VALID_MEDIAN_PARAGRAPH_BUCKETS.has(
      rawMetrics.medianParagraphSentencesBucket as StyleWritingMetrics['medianParagraphSentencesBucket']
    ) ||
    !VALID_TENSE_PREFERENCES.has(
      rawMetrics.tensePreference as StyleTensePreference
    ) ||
    typeof rawMetrics.usesDropdownChips !== 'boolean' ||
    !VALID_VOICE_REGISTERS.has(rawMetrics.voiceRegister as StyleVoiceRegister)
  ) {
    return null;
  }

  if (
    !Array.isArray(value.outlineSlots) ||
    value.outlineSlots.length > MAX_STYLE_BLUEPRINT_SLOTS
  ) {
    return null;
  }

  const cleanSlots: StyleBlueprintSlot[] = [];
  for (const rawSlot of value.outlineSlots) {
    if (!isPlainRecord(rawSlot)) return null;
    switch (rawSlot.kind) {
      case 'heading': {
        if (
          !hasExactKeys(rawSlot, SLOT_HEADING_KEYS) ||
          (rawSlot.level !== 1 &&
            rawSlot.level !== 2 &&
            rawSlot.level !== 3 &&
            rawSlot.level !== 4)
        ) {
          return null;
        }
        cleanSlots.push({ kind: 'heading', level: rawSlot.level });
        break;
      }
      case 'paragraph':
      case 'dropdown-row':
      case 'divider': {
        if (!hasExactKeys(rawSlot, SLOT_KIND_ONLY_KEYS)) return null;
        cleanSlots.push({ kind: rawSlot.kind });
        break;
      }
      case 'list': {
        if (
          !hasExactKeys(rawSlot, SLOT_LIST_KEYS) ||
          typeof rawSlot.ordered !== 'boolean'
        ) {
          return null;
        }
        cleanSlots.push({ kind: 'list', ordered: rawSlot.ordered });
        break;
      }
      case 'callout': {
        if (
          !hasExactKeys(rawSlot, SLOT_CALLOUT_KEYS) ||
          !VALID_CALLOUT_TONES.has(rawSlot.tone as StyleCalloutTone)
        ) {
          return null;
        }
        cleanSlots.push({
          kind: 'callout',
          tone: rawSlot.tone as StyleCalloutTone,
        });
        break;
      }
      case 'table': {
        if (
          !hasExactKeys(rawSlot, SLOT_TABLE_KEYS) ||
          typeof rawSlot.hasHeaderRow !== 'boolean' ||
          (rawSlot.columnCount !== 2 &&
            rawSlot.columnCount !== 3 &&
            rawSlot.columnCount !== 4 &&
            rawSlot.columnCount !== 5 &&
            rawSlot.columnCount !== 6)
        ) {
          return null;
        }
        cleanSlots.push({
          columnCount: rawSlot.columnCount,
          hasHeaderRow: rawSlot.hasHeaderRow,
          kind: 'table',
        });
        break;
      }
      default: {
        return null;
      }
    }
  }

  return {
    metrics: {
      avgSentenceWordsBucket:
        rawMetrics.avgSentenceWordsBucket as StyleWritingMetrics['avgSentenceWordsBucket'],
      bulletDensity:
        rawMetrics.bulletDensity as StyleWritingMetrics['bulletDensity'],
      headingCadence:
        rawMetrics.headingCadence as StyleWritingMetrics['headingCadence'],
      medianParagraphSentencesBucket:
        rawMetrics.medianParagraphSentencesBucket as StyleWritingMetrics['medianParagraphSentencesBucket'],
      tensePreference: rawMetrics.tensePreference as StyleTensePreference,
      usesDropdownChips: rawMetrics.usesDropdownChips,
      voiceRegister: rawMetrics.voiceRegister as StyleVoiceRegister,
    },
    outlineSlots: cleanSlots,
    schemaVersion: FORMAT_BLOCKS_ENGINE_VERSION,
    typography: {
      alignment: rawTypo.alignment as StyleTypographyTokens['alignment'],
      calloutTone: rawTypo.calloutTone as StyleCalloutTone,
      fontFamily: rawTypo.fontFamily as StyleTypographyTokens['fontFamily'],
      headingScale:
        rawTypo.headingScale as StyleTypographyTokens['headingScale'],
      lineHeight: rawTypo.lineHeight as StyleTypographyTokens['lineHeight'],
      paragraphSpacing:
        rawTypo.paragraphSpacing as StyleTypographyTokens['paragraphSpacing'],
    },
  };
}

export function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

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

export function tokenizeNormalizedWords(text: string): string[] {
  return canonicalizeForScan(text)
    .split(/[^a-z0-9]+/u)
    .filter((w) => w.length > 0);
}

export function extractUrls(strings: readonly string[]): Set<string> {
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

export function tryDecodeOneLevelEncodings(text: string): string[] {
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

export function extractDistinctIdentifiers(text: string): string[] {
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

export function extractShingles(words: readonly string[]): Set<string> {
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

export function parseSimpleFrontmatterLines(raw: string): {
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
