import { isPlainRecord } from '../internal/engine-kit';
import {
  type StyleCalloutTone,
  type StyleTypographyTokens,
  type StyleVoiceRegister,
  type StyleTensePreference,
  type StyleWritingMetrics,
  DROPDOWN_CHIP_TYPE,
  type StyleBlueprint,
  type StyleBlueprintSlot,
  MAX_STYLE_BLUEPRINT_SLOTS,
  asciiLower,
  FORMAT_BLOCKS_ENGINE_VERSION,
  hasExactKeys,
  type ApplyStyleBlueprintInput,
  type StyleBlueprintApplyPlan,
  deepCloneJson,
  type StyleBlueprintApplyOp,
  canonicalizeForScan,
} from './contracts';
import { BUILTIN_DROPDOWN_PRESETS } from './dropdown';

const VALID_CALLOUT_TONES = new Set<StyleCalloutTone>([
  'info',
  'warning',
  'success',
  'neutral',
]);

const VALID_FONT_FAMILIES = new Set<StyleTypographyTokens['fontFamily']>([
  'sans',
  'serif',
  'mono',
]);

const VALID_HEADING_SCALES = new Set<StyleTypographyTokens['headingScale']>([
  'compact',
  'standard',
  'editorial',
]);

const VALID_LINE_HEIGHTS = new Set<StyleTypographyTokens['lineHeight']>([
  'tight',
  'normal',
  'relaxed',
]);

const VALID_PARAGRAPH_SPACINGS = new Set<
  StyleTypographyTokens['paragraphSpacing']
>(['compact', 'normal', 'spacious']);

const VALID_ALIGNMENTS = new Set<StyleTypographyTokens['alignment']>([
  'left',
  'justify',
]);

const VALID_VOICE_REGISTERS = new Set<StyleVoiceRegister>([
  'concise',
  'executive',
  'technical',
  'narrative',
]);

const VALID_TENSE_PREFERENCES = new Set<StyleTensePreference>([
  'active',
  'neutral',
]);

const VALID_DENSITIES = new Set<StyleWritingMetrics['bulletDensity']>([
  'low',
  'medium',
  'high',
]);

const VALID_CADENCES = new Set<StyleWritingMetrics['headingCadence']>([
  'sparse',
  'balanced',
  'dense',
]);

const VALID_AVG_WORD_BUCKETS = new Set<
  StyleWritingMetrics['avgSentenceWordsBucket']
>([8, 12, 16, 20, 24, 30]);

const VALID_MEDIAN_PARAGRAPH_BUCKETS = new Set<
  StyleWritingMetrics['medianParagraphSentencesBucket']
>([1, 2, 3, 4, 5]);

const CALLOUT_TONE_BY_VARIANT: Readonly<Record<string, StyleCalloutTone>> = {
  info: 'info',
  neutral: 'neutral',
  note: 'info',
  success: 'success',
  tip: 'success',
  warning: 'warning',
};

function resolveCalloutTone(node: Record<string, unknown>): StyleCalloutTone {
  if (
    typeof node.tone === 'string' &&
    VALID_CALLOUT_TONES.has(node.tone as StyleCalloutTone)
  ) {
    return node.tone as StyleCalloutTone;
  }
  if (typeof node.variant === 'string') {
    const mapped = CALLOUT_TONE_BY_VARIANT[node.variant];
    if (mapped) return mapped;
  }
  return 'info';
}

function extractNodePlainText(node: unknown): string {
  if (!isPlainRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';
  return node.children.map((child) => extractNodePlainText(child)).join('');
}

function quantizeAvgSentenceWords(
  avg: number
): StyleWritingMetrics['avgSentenceWordsBucket'] {
  if (avg <= 10) return 8;
  if (avg <= 14) return 12;
  if (avg <= 18) return 16;
  if (avg <= 22) return 20;
  if (avg <= 27) return 24;
  return 30;
}

function quantizeMedianParagraphSentences(
  median: number
): StyleWritingMetrics['medianParagraphSentencesBucket'] {
  if (median <= 1) return 1;
  if (median <= 2) return 2;
  if (median <= 3) return 3;
  if (median <= 4) return 4;
  return 5;
}

function clampColumnCount(count: number): 2 | 3 | 4 | 5 | 6 {
  if (count <= 2) return 2;
  if (count === 3) return 3;
  if (count === 4) return 4;
  if (count === 5) return 5;
  return 6;
}

function classifyHeadingLevel(
  node: Record<string, unknown>
): 1 | 2 | 3 | 4 | null {
  const type = typeof node.type === 'string' ? node.type : '';
  if (type === 'h1') return 1;
  if (type === 'h2') return 2;
  if (type === 'h3') return 3;
  if (type === 'h4') return 4;
  if (type === 'heading') {
    const lvl = node.level;
    if (lvl === 1 || lvl === 2 || lvl === 3 || lvl === 4) return lvl;
    return 2;
  }
  return null;
}

function containsDropdownChip(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => containsDropdownChip(item));
  }
  if (!isPlainRecord(node)) return false;
  if (node.type === DROPDOWN_CHIP_TYPE) return true;
  return Array.isArray(node.children) && containsDropdownChip(node.children);
}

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

/**
 * Deterministic lossless `match-format` application. Preserves 100% of target
 * document text, table cells, and locked blocks while harmonizing heading
 * levels, typography tokens, callout tones, and optional neutral status-row
 * scaffolding.
 */
export function applyStyleBlueprint(
  input: ApplyStyleBlueprintInput
): StyleBlueprintApplyPlan {
  const cleanBlueprint = parseStyleBlueprint(input.blueprint);
  if (!cleanBlueprint) {
    return {
      operations: [],
      proposedNodes: deepCloneJson(input.targetNodes),
      summary: 'Rejected invalid style blueprint.',
      targetTokensPreserved: true,
    };
  }

  const operations: StyleBlueprintApplyOp[] = [];
  const proposedNodes: Array<Record<string, unknown>> = [
    ...deepCloneJson(input.targetNodes),
  ];
  const headingSlots = cleanBlueprint.outlineSlots.filter(
    (slot): slot is Readonly<{ kind: 'heading'; level: 1 | 2 | 3 | 4 }> =>
      slot.kind === 'heading'
  );
  let headingCursor = 0;

  for (let i = 0; i < proposedNodes.length; i++) {
    const node = proposedNodes[i];
    if (!isPlainRecord(node) || node.locked === true) continue;

    const currentHeading = classifyHeadingLevel(node);
    if (currentHeading !== null) {
      const targetLevel =
        headingSlots[
          Math.min(headingCursor, Math.max(0, headingSlots.length - 1))
        ]?.level ?? currentHeading;
      headingCursor += 1;
      if (targetLevel !== currentHeading) {
        if (node.type === 'heading') {
          node.level = targetLevel;
        } else {
          node.type = `h${targetLevel}`;
        }
        operations.push({
          kind: 'normalize-heading',
          level: targetLevel,
          nodeIndex: i,
        });
      }
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
      continue;
    }

    if (node.type === 'callout') {
      if (resolveCalloutTone(node) !== cleanBlueprint.typography.calloutTone) {
        node.tone = cleanBlueprint.typography.calloutTone;
        operations.push({
          kind: 'harmonize-callout',
          nodeIndex: i,
          tone: cleanBlueprint.typography.calloutTone,
        });
      }
      continue;
    }

    if (node.type === 'p' || node.type === 'paragraph') {
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
    }
  }

  const targetHasDropdown = proposedNodes.some((n) => containsDropdownChip(n));
  if (
    input.includeNeutralStatusRow &&
    cleanBlueprint.metrics.usesDropdownChips &&
    !targetHasDropdown
  ) {
    const presetId = input.statusPresetId ?? 'project-status';
    const preset = BUILTIN_DROPDOWN_PRESETS.find(
      (p) => p.presetId === presetId
    );
    const defaultValue = preset?.defaultValue ?? 'in-progress';
    const firstNode = proposedNodes[0];
    const insertAt =
      firstNode && classifyHeadingLevel(firstNode) !== null ? 1 : 0;
    proposedNodes.splice(insertAt, 0, {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          presetId,
          selectedValue: defaultValue,
          type: DROPDOWN_CHIP_TYPE,
        },
        { text: '' },
      ],
      type: 'p',
    });
    operations.push({ kind: 'insert-neutral-dropdown-row', presetId });
  }

  const beforeText = input.targetNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const afterText = proposedNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const targetTokensPreserved =
    canonicalizeForScan(beforeText) === canonicalizeForScan(afterText);

  return {
    operations,
    proposedNodes,
    summary: `Applied ${cleanBlueprint.typography.fontFamily}/${cleanBlueprint.typography.headingScale} format blueprint (${operations.length} lossless updates).`,
    targetTokensPreserved,
  };
}
